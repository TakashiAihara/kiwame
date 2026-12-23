import { Hono } from "hono";
import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { loadConfig, type Config } from "./config.ts";
import { nowIso, openDb } from "./db.ts";
import { createApi, type ApiEnv } from "./api.ts";
import { getTopics, search } from "./store.ts";
import { listItems, mentionedIn, repoFacts, type ItemFilter, type SeenKind } from "./item-list.ts";
import { pagesByLink, requestStatuses } from "./page-requests.ts";
import { isTopicSort, listTopics, listVias, type TopicFilter } from "./topic-list.ts";
import {
  renderItemsPage,
  renderSearchPage,
  renderTopic,
  renderTopicsPage,
  SEEN_PAGES,
  HEAD_COMMON,
  type RepoFacts,
} from "./web.ts";
import { escapeHtml } from "./html.ts";
import { favicon } from "./favicon.ts";
import htmxJsPath from "../public/htmx.min.js" with { type: "file" };
import appJsPath from "../public/app.js" with { type: "file" };
import appCssPath from "../public/app.css" with { type: "file" };

const STATIC_FILES: Record<string, string> = {
  "/static/htmx.min.js": htmxJsPath,
  "/static/app.js": appJsPath,
  "/static/app.css": appCssPath,
};

const config = loadConfig();
const db = openDb(config.databasePath);

const app = new Hono<ApiEnv>();

app.use("*", async (c, next) => {
  c.set("db", db);
  await next();
});

// Shared-token auth: API callers send Authorization: Bearer, browsers get a
// cookie after logging in at /login. No token configured = open (dev).
function authorized(c: Context<ApiEnv>, config: Config): boolean {
  if (!config.apiToken) return true;
  if (c.req.header("authorization") === `Bearer ${config.apiToken}`) return true;
  return getCookie(c, "kiwame_token") === config.apiToken;
}

app.use("*", async (c, next) => {
  if (authorized(c, config)) return next();
  if (
    c.req.path === "/login" ||
    c.req.path === "/static/htmx.min.js" ||
    c.req.path === "/static/app.css"
  ) {
    return next();
  }
  // htmx would follow a redirect and put nothing where the list was.
  if (c.req.path.startsWith("/api/") || c.req.header("hx-request") === "true") {
    return c.json({ error: "unauthorized" }, 401);
  }
  return c.redirect("/login");
});

app.get("/login", (c) => {
  const error = c.req.query("error");
  return c.html(`<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>kiwame — login</title>
${HEAD_COMMON}
<link rel="stylesheet" href="/static/app.css">
</head><body class="login-body">
<main class="login-box">
  <h1>kiwame</h1>
  ${error ? `<p class="login-error">${escapeHtml(error)}</p>` : ""}
  <form method="post" action="/login">
    <label for="token">アクセスキー</label>
    <input type="password" id="token" name="token" autocomplete="current-password" aria-describedby="token-help" required autofocus>
    <p id="token-help" class="login-help">この画面を開くための共通の鍵です。サーバーに <code>KIWAME_API_TOKEN</code> として設定した値を入れます。一度入れると 30 日間は聞かれません。</p>
    <button type="submit">ログイン</button>
  </form>
</main></body></html>`);
});

app.post("/login", async (c) => {
  const body = await c.req.parseBody().catch(() => null);
  const token = typeof body?.token === "string" ? body.token : "";
  if (config.apiToken && token !== config.apiToken) {
    return c.redirect("/login?error=" + encodeURIComponent("アクセスキーが違います"));
  }
  if (config.apiToken) {
    setCookie(c, "kiwame_token", config.apiToken, {
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
      maxAge: 60 * 60 * 24 * 30,
    });
  }
  return c.redirect("/");
});

app.get("/static/*", (c) => {
  const path = STATIC_FILES[c.req.path];
  if (!path) return c.notFound();
  const file = Bun.file(path);
  const type = c.req.path.endsWith(".css") ? "text/css" : "text/javascript";
  return new Response(file, { headers: { "content-type": `${type}; charset=utf-8` } });
});

app.get("/favicon/:host", (c) => favicon(c.req.param("host")));

app.route("/api/v1", createApi());

const TOPICS_PER_PAGE = 100;
const ITEMS_PER_PAGE = 100;
const SORT_COOKIE = "kiwame_sort";
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

// What both lists take from the address.
function rangeOf(c: Context<ApiEnv>) {
  const date = (name: string) => c.req.queries(name)?.find((v) => DATE.test(v));
  return {
    via: c.req.query("via") || undefined,
    from: date("from"),
    to: date("to"),
    offset: Math.min(Math.max(Math.trunc(Number(c.req.query("offset"))) || 0, 0), 1e9),
  };
}

app.get("/", (c) => {
  const asked = c.req.query("sort");
  if (isTopicSort(asked)) {
    setCookie(c, SORT_COOKIE, asked, { path: "/", sameSite: "Lax", maxAge: 60 * 60 * 24 * 365 });
  }
  const filter: TopicFilter = {
    ...rangeOf(c),
    categories: c.req.queries("category") ?? [],
    // The form sends a hidden 0 before the checkbox's 1, so the last one counts.
    unread: (c.req.queries("unread")?.at(-1) ?? "1") === "1",
    since: c.req.queries("since")?.find((v) => TIME.test(v)) ?? nowIso(),
    sort: [asked, getCookie(c, SORT_COOKIE)].find(isTopicSort) ?? "total",
    limit: TOPICS_PER_PAGE,
  };
  return c.html(renderTopicsPage({ filter, list: listTopics(db, filter), vias: listVias(db) }));
});

for (const [kind, { path }] of Object.entries(SEEN_PAGES) as [SeenKind, { path: string }][]) {
  app.get(path, (c) => {
    const filter: ItemFilter = {
      kind,
      ...rangeOf(c),
      name: c.req.query("name") || undefined,
      limit: ITEMS_PER_PAGE,
    };
    return c.html(
      renderItemsPage({
        filter,
        list: listItems(db, filter),
        vias: listVias(db),
        pages: pagesByLink(db),
        requests: requestStatuses(db),
      }),
    );
  });
}

// Addresses from when topics were grouped by digest; the browser keeps #topic-<id>.
app.get("/digest/:id", (c) => c.redirect("/"));

// The reader pane's content; the list pages link to it by #topic-<id>.
app.get("/topics/:id", (c) => {
  const [topic] = getTopics(db, [Number(c.req.param("id"))]);
  if (!topic) return c.notFound();
  const repos = new Map<string, RepoFacts>();
  for (const { url } of topic.sources) {
    const facts = url && repoFacts(db, url);
    if (facts) repos.set(url, facts);
  }
  const urls = topic.sources.flatMap((s) => s.url ?? []);
  return c.html(renderTopic(topic, { repos, mentions: mentionedIn(db, urls) }));
});

app.get("/search", (c) => {
  const q = c.req.query("q") ?? "";
  const hits = q.trim() ? search(db, q.trim()) : [];
  return c.html(renderSearchPage(q, hits));
});

const server = Bun.serve({
  port: config.port,
  hostname: "0.0.0.0",
  fetch: app.fetch,
});

console.log(`kiwame listening on http://0.0.0.0:${server.port} (db: ${config.databasePath})`);
