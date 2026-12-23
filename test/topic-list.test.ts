import { expect, test } from "bun:test";
import { openDb } from "../src/db.ts";
import { upsertDigest } from "../src/ingest.ts";
import type { Page } from "../src/page.ts";
import { digestInputSchema } from "../src/schema.ts";
import { updateTriage } from "../src/store.ts";
import { listTopics, listVias, type TopicFilter } from "../src/topic-list.ts";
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
    unread: "1",
    sort: "learning",
    offset: "1",
    category: "対応検討",
  });
});
