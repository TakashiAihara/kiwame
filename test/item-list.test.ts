import { expect, test } from "bun:test";
import { openDb } from "../src/db.ts";
import { upsertDigest } from "../src/ingest.ts";
import { listItems, type ItemFilter, type SeenKind } from "../src/item-list.ts";
import { digestInputSchema } from "../src/schema.ts";
import { listVias } from "../src/topic-list.ts";
import { renderItemsPage } from "../src/web.ts";

function setup() {
  const db = openDb(":memory:");
  const register = (feed: string, end: string, content: object) =>
    upsertDigest(
      db,
      digestInputSchema.parse({
        feed,
        title: end,
        source: "outline-import",
        period: { end },
        topics: [],
        ...content,
      }),
    );
  const article = (name: string, kind = "article") => ({
    name,
    kind,
    url: `https://a.example.com/${name}`,
  });
  register("hatebu-tech", "2026-12-11", {
    items: [
      article("first"),
      article("second"),
      { name: "Tool", kind: "tool", description: "GitHubの道具" },
      { name: "word", kind: "other" },
      { name: "O/Often", kind: "repo", description: "old" },
    ],
  });
  register("discover", "2026-12-12", {
    items: [article("post", "post"), { name: "o/once", kind: "repo" }],
  });
  register("daily-picks", "2026-12-13", {
    seen: {
      articles: [
        { via: ["x", "zenn"], title: "again", url: "https://a.example.com/first", about: "a" },
      ],
      repos: [
        { via: ["x"], name: "a/new", about: "a" },
        { via: ["x"], name: "o/often", about: "new" },
      ],
      terms: [{ via: ["x"], name: "Word", about: "a", seen_in: ["https://a.example.com/first"] }],
    },
  });
  const list = (kind: SeenKind, filter: Partial<ItemFilter> = {}) =>
    listItems(db, { kind, limit: 20, offset: 0, ...filter });
  const names = (kind: SeenKind, filter: Partial<ItemFilter> = {}) =>
    list(kind, filter).items.map((i) => i.name);
  const html = (kind: SeenKind, filter: Partial<ItemFilter> = {}) =>
    renderItemsPage({
      filter: { kind, limit: 20, offset: 0, ...filter },
      list: list(kind, filter),
      vias: [],
      pages: new Map(),
      requests: new Map(),
    });
  return { db, list, names, html };
}

test("each kind has its own list, the older names of a kind included", () => {
  const { names } = setup();
  expect(names("article")).toEqual(["again", "post", "second"]);
  expect(names("repo")).toEqual(["o/often", "a/new", "o/once"]);
  expect(names("tool")).toEqual(["Tool"]);
  expect(names("term")).toEqual(["Word"]);
});

test("a thing seen on several days is listed once, as last described", () => {
  const { list } = setup();
  const repos = list("repo");
  expect(repos.total).toBe(3);
  expect(repos.items[0]).toMatchObject({ description: "new", day: "2026-12-13", days: 2 });
  expect(repos.items[1]).toMatchObject({ days: 1 });
});

test("the older terms, and entries without a link or a unique name, are not lost", () => {
  const { db, names, html } = setup();
  expect(names("term", { to: "2026-12-11" })).toEqual(["word"]);
  db.exec("UPDATE items SET url = NULL WHERE name IN ('first', 'second', 'post')");
  expect(names("article")).toEqual(["again", "post", "first", "second"]);
  expect(html("repo")).toContain("2 日</span>");
  expect(html("repo").match(/日<\/span>/g)).toHaveLength(1);
});

test("names and descriptions from feeds are escaped on every page", () => {
  const { db, html } = setup();
  db.exec("UPDATE items SET name = '<i>' || name, description = '<u>x', entry = NULL");
  for (const kind of ["article", "repo", "tool", "term"] as const) {
    expect(html(kind)).toContain("&lt;i&gt;");
    expect(html(kind)).toContain("&lt;u&gt;");
    expect(html(kind)).not.toMatch(/<[iu]>/);
  }
});

test("a list narrows by place and day", () => {
  const { db, list, names } = setup();
  expect(names("article", { via: "hatebu" })).toEqual(["first", "second"]);
  expect(names("article", { via: "zenn" })).toEqual(["again"]);
  expect(names("article", { from: "2026-12-12", to: "2026-12-12" })).toEqual(["post"]);
  expect(list("article", { to: "2026-12-11" })).toMatchObject({ total: 2 });
  expect(list("article").items.map((i) => i.vias)).toEqual([
    ["x", "zenn"],
    ["discover"],
    ["hatebu"],
  ]);
  expect(listVias(db)).toEqual(["discover", "hatebu", "x", "zenn"]);
});

test("the next page goes on under the date it stopped in, and keeps the filter", () => {
  const { html, list } = setup();
  const filter = { via: "hatebu", from: "2026-12-01", to: "2026-12-31" };
  const first = html("article", { ...filter, limit: 1 });
  expect(first).toContain(
    'hx-get="/articles?offset=1&amp;via=hatebu&amp;from=2026-12-01&amp;to=2026-12-31"',
  );
  expect(first).toContain('class="seen-day"');
  const next = html("article", { ...filter, limit: 1, offset: 1 });
  expect(next).toContain("second");
  expect(next).not.toContain('class="seen-day"');
  expect(next).not.toContain("more-rows");
  expect(list("article", { limit: 2, offset: 1 }).items.map((i) => i.name)).toEqual([
    "post",
    "second",
  ]);
  expect(html("article", { offset: 9 })).not.toContain("条件に合うものがありません");
  expect(html("article", { via: "qiita" })).toContain("条件に合うものがありません");
});

test("an article named by a cut-off address goes by its description", () => {
  const { db, html } = setup();
  db.exec(
    "UPDATE items SET name = 'a.example.com/seco', description = 'What it says' WHERE name = 'second'",
  );
  expect(html("article")).toContain("What it says</a></h3>");
  expect(html("article")).not.toContain("a.example.com/seco<");
  expect(html("article").match(/What it says/g)).toHaveLength(1);
});

test("a description gets its spaces, and a name without a link is plain text", () => {
  const html = setup().html("tool");
  expect(html).toContain("<h3>Tool</h3>");
  expect(html).toContain("GitHub の道具");
});
