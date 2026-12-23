import { expect, test } from "bun:test";
import { openDb } from "../src/db.ts";
import { upsertDigest } from "../src/ingest.ts";
import type { Page } from "../src/page.ts";
import { digestInputSchema } from "../src/schema.ts";
import { updateTriage } from "../src/store.ts";
import { isTopicSort, listTopics, listVias, type TopicFilter } from "../src/topic-list.ts";
import { renderTopicsPage } from "../src/web.ts";
import { page } from "./page.ts";

const typed = (
  key: string,
  scores: Partial<Page["scores"]>,
  published_on?: string,
  via: [string, ...string[]] = ["zenn"],
) => ({
  topic_key: key,
  page: page({
    heading: key,
    scores: { urgency: 0, importance: 0, relevance: 0, learning: 0, improvement: 0, ...scores },
    sources: [{ via, title: "s", url: "https://a.example.com", published_on }],
  }),
});
const old = (key: string) => ({ topic_key: key, heading: key, category: "新しい知識" });

function setup() {
  const db = openDb(":memory:");
  const register = (input: object, ...topics: unknown[]) =>
    upsertDigest(db, digestInputSchema.parse({ title: "t", topics, ...input }));
  register(
    { feed: "a" },
    typed("useful", { importance: 20, relevance: 20 }, "2026-12-01"),
    typed("urgent", { urgency: 12 }, "2026-12-19", ["x", "qiita"]),
  );
  register(
    { feed: "x-osusume", source: "outline-import", period: { end: "2026-11-05" } },
    old("old"),
  );
  register({ feed: "b" }, typed("better", { importance: 20, learning: 20, relevance: 5 }));
  const list = (filter: Partial<TopicFilter> = {}) =>
    listTopics(db, {
      categories: [],
      unread: false,
      sort: "total",
      limit: 10,
      offset: 0,
      ...filter,
    });
  const names = (filter: Partial<TopicFilter> = {}) => list(filter).topics.map((t) => t.heading);
  return { db, list, names };
}

test("topics of every digest share one order: urgent, then total, then the unscored", () => {
  const { names } = setup();
  expect(names()).toEqual(["urgent", "better", "useful", "old"]);
  expect(names({ sort: "relevance" })).toEqual(["useful", "better", "urgent", "old"]);
  expect(names({ sort: "published" }).slice(0, 2)).toEqual(["urgent", "useful"]);
});

test("filters narrow the list and the counts say what is left", () => {
  const { db, list, names } = setup();
  updateTriage(db, list().topics[0]!.id, { read: true });

  expect(names({ unread: true })).toEqual(["better", "useful", "old"]);
  expect(list({ unread: true })).toMatchObject({ total: 4, unread: 3 });
  expect(list({ unread: true }).categories).toEqual([
    { category: "対応検討", count: 2 },
    { category: "新しい知識", count: 1 },
  ]);
  expect(names({ categories: ["新しい知識"] })).toEqual(["old"]);
});

test("a topic is found by any place it came from, the older ones by their feed", () => {
  const { db, names } = setup();
  expect(names({ via: "x" })).toEqual(["urgent", "old"]);
  expect(names({ via: "qiita" })).toEqual(["urgent"]);
  expect(names({ via: "zenn" })).toEqual(["better", "useful"]);
  expect(listVias(db)).toEqual(["qiita", "x", "zenn"]);

  // A feed without a place of its own goes by its name.
  const topics = [old("lone")];
  upsertDigest(db, digestInputSchema.parse({ feed: "my-feed", title: "t", topics }));
  expect(listVias(db)).toContain("my-feed");
  expect(names({ via: "my-feed" })).toEqual(["lone"]);
  expect(names({ via: "x-osusume" })).toEqual([]);
});

test("registration dates are Japan's, and an imported topic keeps its original date", () => {
  const { db, list, names } = setup();
  db.exec("UPDATE topics SET created_at = '2026-12-21T15:00:00.000Z' WHERE heading = 'better'");
  db.exec("UPDATE topics SET created_at = '2026-12-21T14:59:59.000Z' WHERE heading != 'better'");
  expect(list({ sort: "registered" }).topics.map((t) => [t.heading, t.registered_on])).toEqual([
    ["better", "2026-12-22"],
    ["useful", "2026-12-21"],
    ["urgent", "2026-12-21"],
    ["old", "2026-11-05"],
  ]);
  expect(names({ from: "2026-12-22" })).toEqual(["better"]);
  expect(names({ from: "2026-11-05", to: "2026-12-21" })).toEqual(["urgent", "useful", "old"]);
});

test("pages follow each other without gaps, and the link keeps the filter", () => {
  const { list, names } = setup();
  expect([...names({ limit: 3 }), ...names({ limit: 3, offset: 3 })]).toEqual(names());
  expect([list({ limit: 3 }).hasMore, list({ limit: 3, offset: 3 }).hasMore]).toEqual([
    true,
    false,
  ]);

  const filter: TopicFilter = {
    via: "zenn",
    from: "2026-12-01",
    to: "2099-01-01",
    since: "2026-12-01T00:00:00.000Z",
    categories: ["対応検討"],
    unread: true,
    sort: "learning",
    limit: 1,
    offset: 0,
  };
  const html = renderTopicsPage({ filter, list: list(filter), vias: ["zenn"] });
  const next = html
    .match(/class="more-rows" hx-get="([^"]+)"/)![1]!
    .split("&amp;")
    .join("&");
  expect(Object.fromEntries(new URL(next, "http://x").searchParams)).toEqual({
    via: "zenn",
    from: "2026-12-01",
    to: "2099-01-01",
    since: "2026-12-01T00:00:00.000Z",
    unread: "1",
    sort: "learning",
    offset: "1",
    category: "対応検討",
  });
});

test("each order breaks its ties by the total, dates by the oldest source and the time", () => {
  const db = openDb(":memory:");
  const scored = (key: string, scores: Partial<Page["scores"]>, dates: string[]) => {
    const topic = typed(key, scores);
    const sources = dates.map((published_on) => ({ ...topic.page.sources[0], published_on }));
    return { ...topic, page: { ...topic.page, sources } };
  };
  upsertDigest(
    db,
    digestInputSchema.parse({
      feed: "a",
      title: "t",
      topics: [
        scored("low", { urgency: 11, learning: 5 }, ["2026-12-03"]),
        scored("high", { importance: 20, learning: 5 }, ["2026-12-09", "2026-12-02"]),
        scored("middle", { relevance: 13, learning: 5 }, ["2026-12-01"]),
      ],
    }),
  );
  const names = (sort: TopicFilter["sort"]) =>
    listTopics(db, { categories: [], unread: false, sort, limit: 9, offset: 0 }).topics.map(
      (t) => t.heading,
    );
  expect(names("total")).toEqual(["high", "middle", "low"]);
  expect(names("learning")).toEqual(["high", "middle", "low"]);
  expect(names("published")).toEqual(["low", "high", "middle"]);
});

test("an imported topic sorts by its own date, not by the day of the import", () => {
  const { db, names } = setup();
  db.exec("UPDATE topics SET created_at = '2026-12-01T00:00:00.000Z'");
  db.exec("UPDATE topics SET created_at = '2026-12-20T00:00:00.000Z' WHERE heading = 'old'");
  expect(names({ sort: "registered" }).at(-1)).toBe("old");
});

test("a page's own places win over the feed of its digest", () => {
  const db = openDb(":memory:");
  upsertDigest(
    db,
    digestInputSchema.parse({ feed: "hatebu-tech", title: "t", topics: [typed("page", {})] }),
  );
  const count = (via: string) =>
    listTopics(db, { via, categories: [], unread: false, sort: "total", limit: 9, offset: 0 })
      .total;
  expect([count("zenn"), count("hatebu")]).toEqual([1, 0]);
  expect(listVias(db)).toEqual(["zenn"]);
});

test("reading topics while going down the unread list skips none", () => {
  const { db, names, list } = setup();
  const since = new Date().toISOString();
  const seen: string[] = [];
  for (let offset = 0; offset < 4; offset += 2) {
    const page = list({ unread: true, since, limit: 2, offset });
    for (const topic of page.topics) {
      seen.push(topic.heading);
      updateTriage(db, topic.id, { read: true });
    }
  }
  expect(seen).toEqual(["urgent", "better", "useful", "old"]);
  expect(names({ unread: true, since: "9999-01-01T00:00:00.000Z" })).toEqual([]);
});

test("a chosen category stays in the list of categories at zero", () => {
  const { list } = setup();
  expect(list({ categories: ["導入検討"] }).categories).toEqual([
    { category: "対応検討", count: 3 },
    { category: "導入検討", count: 0 },
    { category: "新しい知識", count: 1 },
  ]);
});

test("only the listed orders are accepted", () => {
  expect(["total", "published", "toString", "", undefined].map(isTopicSort)).toEqual([
    true,
    true,
    false,
    false,
    false,
  ]);
});
