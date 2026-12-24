import { expect, test } from "bun:test";
import { Hono } from "hono";
import { createApi, type ApiEnv } from "../src/api.ts";
import { openDb } from "../src/db.ts";
import { upsertDigest } from "../src/ingest.ts";
import { listItems, mentionedIn, repoFacts, type SeenKind } from "../src/item-list.ts";
import {
  openPageRequests,
  pagesByLink,
  requestStatuses,
  setPageRequest,
} from "../src/page-requests.ts";
import { digestInputSchema } from "../src/schema.ts";
import { linkKey } from "../src/seen.ts";
import { getDocument } from "../src/store.ts";
import { renderItemsPage, renderPageRequest, renderTopic } from "../src/web.ts";
import { page } from "./page.ts";

const via = ["x"];
const URL_A = "https://a.example.com/post";
const repo = (name: string, more: object = {}) => ({ via, name, about: "does it", ...more });
const digest = (day: string, value: object) =>
  digestInputSchema.safeParse({
    feed: "daily-picks",
    title: day,
    source: "outline-import",
    period: { start: day, end: day },
    topics: [],
    ...value,
  });

function setup() {
  const db = openDb(":memory:");
  const register = (day: string, value: object) => {
    const parsed = digest(day, value);
    if (!parsed.success) throw parsed.error;
    return upsertDigest(db, parsed.data).documentId;
  };
  const html = (kind: SeenKind) => {
    const filter = { kind, limit: 50, offset: 0 };
    return renderItemsPage({
      filter,
      list: listItems(db, filter),
      vias: [],
      pages: pagesByLink(db),
      requests: requestStatuses(db),
    });
  };
  return { db, register, html };
}

test("each kind takes its own fields and no other's", () => {
  const issues = (seen: object) =>
    digest("2026-12-22", { seen }).error?.issues.map((i) => i.path.join("."));
  const tool = { via, name: "t", about: "a", seen_in: [URL_A] };
  expect(
    issues({
      articles: [{ via, title: "t", url: URL_A, about: "a", published_on: "2026-12-21" }],
      repos: [repo("owner/name", { language: "Rust", stars: 0 })],
      tools: [tool, { ...tool, url: "https://t.example.com" }],
      terms: [tool],
    }),
  ).toBeUndefined();
  expect(issues({ articles: [{ via, title: "t", about: "a" }] })).toEqual(["seen.articles.0.url"]);
  expect(issues({ repos: [repo("name")] })).toEqual(["seen.repos.0.name"]);
  expect(issues({ repos: [repo("o/n", { published_on: "2026-12-21" })] })).toEqual([
    "seen.repos.0",
  ]);
  expect(issues({ tools: [{ ...tool, stars: 1 }] })).toEqual(["seen.tools.0"]);
  expect(issues({ terms: [{ ...tool, seen_in: [] }] })).toEqual(["seen.terms.0.seen_in.0"]);
  expect(issues({ terms: [{ ...tool, url: URL_A }] })).toEqual(["seen.terms.0"]);
});

test("a row shows the fields of its kind", () => {
  const { register, html } = setup();
  register("2026-12-22", {
    seen: {
      articles: [{ via, title: "art", url: URL_A, about: "a", published_on: "2026-12-21" }],
      repos: [repo("owner/name", { language: "Rust", stars: 12345 })],
      terms: [{ via, name: "word", about: "a", seen_in: [URL_A] }],
    },
  });
  expect(html("article")).toContain(`href="${URL_A}"`);
  expect(html("article")).toContain('<time title="公開日">2026-12-21</time>');
  expect(html("repo")).toContain('href="https://github.com/owner/name"');
  expect(html("repo")).toContain("<span>Rust</span>");
  expect(html("repo")).toContain("12,345");
  expect(html("term")).toContain(`<a href="${URL_A}"`);
  expect(html("term")).not.toContain("ページにする");
});

test("links to the same thing share a key", () => {
  const same = (a: string, b: string) => linkKey(a) === linkKey(b);
  expect(same("https://github.com/Owner/Name", "https://github.com/owner/name/tree/main#x")).toBe(
    true,
  );
  expect(same("https://github.com/o/n.git", "https://github.com/o/n")).toBe(true);
  expect(same("https://www.a.com/p/?utm_source=x", "http://a.com/p")).toBe(true);
  expect(same("https://a.com/p?id=1", "https://a.com/p?id=2")).toBe(false);
  expect(same("https://github.com/o", "https://github.com/o/n")).toBe(false);
});

test("a page about an entry replaces its button, and shows what is known of the repository", () => {
  const { db, register, html } = setup();
  register("2026-12-21", { seen: { repos: [repo("o/n", { language: "Go", stars: 10 })] } });
  expect(html("repo")).toContain("ページにする");

  const source = { via: ["x"], title: "s", url: "https://github.com/O/n#readme" } as const;
  const id = register("2026-12-22", {
    topics: [{ topic_key: "k", page: page({ sources: [source as never] }) }],
    seen: { repos: [repo("o/n", { language: "Go", stars: 20 })] },
  });
  const topic = getDocument(db, id)!.topics[0]!;
  expect(html("repo")).toContain(`href="/#topic-${topic.id}"`);
  expect(html("repo")).not.toContain("ページにする");

  const facts = repoFacts(db, source.url);
  expect(facts).toMatchObject({ language: "Go", stars: 20 });
  expect(renderTopic(topic, { repos: new Map([[source.url, facts!]]), mentions: [] })).toContain(
    "<span>Go</span>",
  );
  expect(repoFacts(db, "https://github.com/o/other")).toBeNull();
});

test("asking puts an entry on the list until its page exists or the request is taken back", async () => {
  const { db, register } = setup();
  const app = new Hono<ApiEnv>();
  app.use("*", async (c, next) => {
    c.set("db", db);
    await next();
  });
  app.route("/", createApi());
  const post = (body: object) =>
    app.request("/page-requests", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const open = async () =>
    ((await (await app.request("/page-requests")).json()) as { requests: object[] }).requests;

  expect((await post({ url: "javascript:1", title: "t" })).status).toBe(400);
  await post({ url: URL_A, title: "t" });
  expect(await open()).toEqual([{ url: URL_A, title: "t", reason: "asked", via: ["unknown"] }]);
  await post({ url: URL_A, title: "t", status: "declined" });
  expect(await open()).toEqual([]);
  await post({ url: URL_A, title: "t" });
  expect(await open()).toHaveLength(1);
  await post({ url: URL_A, title: "t", status: "" });
  expect(await open()).toEqual([]);
  await post({ url: URL_A, title: "t" });
  register("2026-12-22", {
    topics: [{ topic_key: "k", page: page({ sources: [{ via: ["x"], title: "s", url: URL_A }] }) }],
  });
  expect(await open()).toEqual([]);
});

test("a topic lists what its sources mention, each once and leading to its own entry", () => {
  const { db, register } = setup();
  const URL_B = "https://b.example.com/post";
  const named = (name: string, about: string, seen_in: string[]) => ({ via, name, about, seen_in });
  register("2026-12-20", {
    seen: { terms: [named("word", "old", [URL_A]), named("early", "e", [URL_A])] },
  });
  const id = register("2026-12-21", {
    topics: [{ topic_key: "k", page: page({ sources: [{ via: ["x"], title: "s", url: URL_A }] }) }],
    seen: {
      terms: [named("Word", "new", [URL_B, URL_A])],
      tools: [named("A & B", "<b>", [URL_A]), named("elsewhere", "no", [URL_B])],
      repos: [repo("o/n", { seen_in: [URL_A] }), repo("o/found-on-github")],
    },
  });
  const mentions = mentionedIn(db, [URL_A]);
  expect(mentions).toEqual([
    { kind: "repo", name: "o/n", about: "does it" },
    { kind: "tool", name: "A & B", about: "<b>" },
    { kind: "term", name: "early", about: "e" },
    { kind: "term", name: "Word", about: "new" },
  ]);
  const html = renderTopic(getDocument(db, id)!.topics[0]!, { repos: new Map(), mentions });
  expect(html).toContain('href="/tools?name=A%20%26%20B"');
  expect(html).toContain("&lt;b&gt;");
  expect(renderTopic(getDocument(db, id)!.topics[0]!)).not.toContain("出てきたもの");

  const one = listItems(db, { kind: "term", name: "WORD", limit: 9, offset: 0 });
  expect([one.total, one.items[0]?.description, one.items[0]?.days]).toEqual([1, "new", 2]);
});

test("the button says whether a page was asked for, and pressing it again takes that back", () => {
  const entry = { id: 7, url: URL_A, title: 'a "b"' };
  const vals = (html: string) =>
    JSON.parse(html.match(/hx-vals="([^"]*)"/)![1]!.replaceAll("&quot;", '"'));
  expect(vals(renderPageRequest(entry, undefined))).toEqual({
    item: 7,
    url: URL_A,
    title: 'a "b"',
    status: "asked",
  });
  expect(vals(renderPageRequest(entry, "asked")).status).toBe("declined");
  expect(renderPageRequest(entry, "asked")).toContain("ページ待ち");
  expect(renderPageRequest(entry, "declined")).toContain("ページにする");
});

test("releases and issues of a repository are things of their own", () => {
  const own = "https://github.com/O/n";
  expect(
    ["", ".git", "/", "/tree/main/a", "/blob/main/README.md"].map((p) => linkKey(own + p)),
  ).toEqual(Array(5).fill("github.com/o/n"));
  const others = ["/issues/1", "/issues/2", "/releases/tag/v1", "/releases/tag/v2"];
  expect(new Set(others.map((p) => linkKey(own + p))).size).toBe(4);
  expect(linkKey("https://a.jp/?q=a%26b%3Dc")).not.toBe(linkKey("https://a.jp/?q=a&b=c"));
  expect(linkKey("https://a.jp/p?fbclid=1&gclid=2&utm_source=x&id=3")).toBe("a.jp/p?id=3");
});

test("asking again under the same key takes the newer address and title", () => {
  const { db } = setup();
  const ask = (url: string, title: string) => setPageRequest(db, { url, title, status: "asked" });
  ask("https://a.jp/p", "old");
  ask("https://a.jp/p?utm_source=x", "new");
  expect(openPageRequests(db, "2026-12-21")).toEqual([
    { url: "https://a.jp/p?utm_source=x", title: "new", reason: "asked", via: ["unknown"] },
  ]);
});

test("a registration without the seen entries keeps them, an empty one clears them", () => {
  const { db, register } = setup();
  const count = () => listItems(db, { kind: "repo", limit: 9, offset: 0 }).total;
  register("2026-12-20", { seen: { repos: [repo("o/n")] } });
  register("2026-12-20", {});
  expect(count()).toBe(1);
  register("2026-12-20", { seen: {} });
  expect(count()).toBe(0);
});

test("registering an old day again does not bring its words back", () => {
  const { db, register } = setup();
  const day = (d: string, about: string, stars: number) =>
    register(d, { seen: { repos: [{ ...repo("o/n", { stars, seen_in: [URL_A] }), about }] } });
  day("2026-12-19", "old", 1);
  day("2026-12-20", "new", 2);
  day("2026-12-19", "old", 1);
  expect(mentionedIn(db, [URL_A])).toEqual([{ kind: "repo", name: "o/n", about: "new" }]);
  expect(repoFacts(db, "https://github.com/o/n")?.stars).toBe(2);
});

test("a typed article keeps a title that starts with its site's name", () => {
  const { register, html } = setup();
  const title = "a.example.com の書き方";
  register("2026-12-20", { seen: { articles: [{ via, title, url: URL_A, about: "about it" }] } });
  expect(html("article")).toContain(`${title}</a></h3>`);
  expect(html("article")).toContain("<p>about it</p>");
});

test("a repository seen on three days in two weeks is listed until declined", () => {
  const { db, register } = setup();
  const days = ["2026-12-08", "2026-12-15", "2026-12-20"];
  for (const day of days) register(day, { seen: { repos: [repo("o/often")] } });
  for (const day of days.slice(1)) register(`${day}`, { seen: { repos: [repo("o/twice")] } });
  register("2026-12-08", { seen: { repos: [repo("o/often"), repo("o/twice")] } });
  register("2026-12-15", { seen: { repos: [repo("o/often"), repo("o/twice")] } });
  register("2026-12-20", { seen: { repos: [repo("o/often")] } });

  const titles = (today: string) => openPageRequests(db, today).map((r) => [r.title, r.reason]);
  expect(titles("2026-12-21")).toEqual([["o/often", "recurring"]]);
  expect(titles("2026-12-22")).toEqual([]);
  // Days still to come do not count.
  expect(titles("2026-12-19")).toEqual([]);

  const source = { via: ["x"], title: "s", url: "https://github.com/o/often" } as never;
  const other = setup();
  for (const day of days) other.register(day, { seen: { repos: [repo("o/often")] } });
  other.register("2026-12-19", {
    topics: [{ topic_key: "k", page: page({ sources: [source] }) }],
  });
  expect(openPageRequests(other.db, "2026-12-21")).toEqual([]);

  db.exec(
    "INSERT INTO page_requests VALUES ('github.com/o/often', 'https://github.com/o/often', 'o/often', 'declined', '')",
  );
  expect(titles("2026-12-21")).toEqual([]);
});

test("what needs a page tells where and when it was last found", () => {
  const { db, register } = setup();
  const article = (more: object) => ({
    articles: [{ via, title: "t", url: URL_A, about: "a", ...more }],
  });
  register("2026-12-18", { seen: article({ via: ["qiita"], published_on: "2026-12-01" }) });
  register("2026-12-19", {
    seen: article({ via: ["zenn", "hatebu"], published_on: "2026-12-02" }),
  });
  register("2026-12-20", { seen: { repos: [repo("o/n")] } });
  setPageRequest(db, { url: URL_A, title: "t", status: "asked" });
  expect(openPageRequests(db, "2026-12-21")).toEqual([
    {
      url: URL_A,
      title: "t",
      reason: "asked",
      via: ["zenn", "hatebu"],
      published_on: "2026-12-02",
    },
  ]);
});

test("an older entry names no place, so the feed of its digest does", () => {
  const { db, register } = setup();
  const OLD = "https://old.example.com/post";
  const items = [{ name: "t", url: OLD, kind: "article" }];
  register("2026-12-18", { feed: "hatebu-tech", items });
  setPageRequest(db, { url: OLD, title: "t", status: "asked" });
  expect(openPageRequests(db, "2026-12-21")).toEqual([
    { url: OLD, title: "t", reason: "asked", via: ["hatebu"] },
  ]);
  register("2026-12-19", { feed: "Daily Picks", items });
  expect(openPageRequests(db, "2026-12-21")[0]?.via).toEqual(["unknown"]);
  register("2026-12-20", { feed: "own-feed", items });
  expect(openPageRequests(db, "2026-12-21")[0]?.via).toEqual(["own-feed"]);
});
