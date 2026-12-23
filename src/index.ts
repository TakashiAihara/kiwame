import { Hono } from "hono";
import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { loadConfig, type Config } from "./config.ts";
import { openDb } from "./db.ts";
import { createApi, type ApiEnv } from "./api.ts";
import { getDocument, listDocuments, listFeeds, search } from "./store.ts";
import {
  renderDetailPage,
  renderListPage,
  renderSearchPage,
  THEME_SCRIPT,
  type ListView,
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
  if (c.req.path.startsWith("/api/")) {
    return c.json({ error: "unauthorized" }, 401);
  }
  return c.redirect("/login");
});

app.get("/login", (c) => {
  const error = c.req.query("error");
  return c.html(`<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>kiwame — login</title>
${THEME_SCRIPT}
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
  const body = await c.req.parseBody();
  const token = typeof body.token === "string" ? body.token : "";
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

const PAGE_SIZE = 50;

app.get("/", (c) => {
  const feed = c.req.query("feed") || "";
  const untriaged = c.req.query("untriaged") === "1" || c.req.query("untriaged") === "true";
  const offset = Math.max(Number(c.req.query("offset") ?? "0") || 0, 0);
  const { documents, total } = listDocuments(db, {
    feed: feed || undefined,
    untriaged,
    limit: PAGE_SIZE,
    offset,
  });
  const view: ListView = {
    documents,
    total,
    limit: PAGE_SIZE,
    offset,
    feeds: listFeeds(db),
    feed,
    untriaged,
  };
  return c.html(renderListPage(view));
});

app.get("/digest/:id", (c) => {
  const doc = getDocument(db, c.req.param("id"));
  if (!doc) return c.notFound();
  return c.html(renderDetailPage(doc, config.outlineWebUrl));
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
