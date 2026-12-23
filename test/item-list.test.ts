import { expect, test } from "bun:test";
import { openDb } from "../src/db.ts";
import { upsertDigest } from "../src/ingest.ts";
import { listItems, type ItemFilter } from "../src/item-list.ts";
import { digestInputSchema } from "../src/schema.ts";
import { listVias } from "../src/topic-list.ts";
import { renderItemsPage } from "../src/web.ts";

const NO_PAGES = { vias: [], pages: new Map(), requests: new Map() };

function setup() {
  const db = openDb(":memory:");
  const register = (feed: string, end: string, ...items: object[]) =>
    upsertDigest(
      db,
      digestInputSchema.parse({
        feed,
        title: end,
        source: "outline-import",
        period: { end },
        topics: [],
        items,
      }),
    );
  register(
    "hatebu-tech",
    "2026-12-11",
    { name: "article", url: "https://a.example.com", kind: "article", section: "記事" },
    { name: "dropped", kind: "article", section: "拾わなかったもの" },
    { name: "tool", kind: "tool", section: "ツール・サービス", description: "GitHubの道具" },
  );
  register(
    "discover",
    "2026-12-12",
    { name: "repo", kind: "repo" },
    { name: "term", kind: "other" },
  );
  upsertDigest(
    db,
    digestInputSchema.parse({
      feed: "daily-picks",
      title: "t",
      source: "outline-import",
      period: { end: "2026-12-10" },
      topics: [],
      seen: {
        articles: [{ via: ["x", "zenn"], title: "both", url: "https://b.example.com", about: "a" }],
      },
    }),
  );
  const list = (filter: Partial<ItemFilter> = {}) =>
    listItems(db, { sections: [], limit: 20, offset: 0, ...filter });
  const names = (filter: Partial<ItemFilter> = {}) => list(filter).items.map((i) => i.name);
  return { db, list, names };
}

test("items come newest day first, tools and terms before articles, the dropped ones last", () => {
  expect(setup().names()).toEqual(["term", "repo", "tool", "article", "dropped", "both"]);
});

test("items are found by place, day and section; counts ignore the section", () => {
  const { db, list, names } = setup();
  expect(names({ via: "hatebu" })).toEqual(["tool", "article", "dropped"]);
  expect(names({ via: "zenn" })).toEqual(["both"]);
  expect(names({ from: "2026-12-11", to: "2026-12-11", sections: ["記事"] })).toEqual(["article"]);
  expect(list({ sections: ["用語"] }).sections).toEqual([
    { section: "ツール・サービス", count: 1 },
    { section: "用語", count: 1 },
    { section: "GitHub repo", count: 1 },
    { section: "記事", count: 2 },
    { section: "拾わなかったもの", count: 1 },
  ]);
  expect(list().items.at(-1)?.vias).toEqual(["x", "zenn"]);
  expect(list().items[0]?.vias).toEqual(["discover"]);
  expect(listVias(db)).toEqual(["discover", "hatebu", "x", "zenn"]);
});

test("the next page goes on under the heading it stopped in", () => {
  const { list } = setup();
  const html = (offset: number, limit: number) => {
    const filter: ItemFilter = { sections: [], limit, offset, via: "hatebu" };
    return renderItemsPage({ filter, list: list(filter), ...NO_PAGES });
  };
  expect(html(0, 1)).toContain("offset=1&amp;via=hatebu");
  expect(html(0, 3).match(/class="seen-day"/g)).toHaveLength(1);
  const next = html(1, 2);
  expect(next).not.toContain('class="seen-day"');
  expect(next.match(/class="seen-section"/g)).toHaveLength(2);
  expect(next).not.toContain("more-rows");
});

test("a description gets its spaces, and a name without a link is plain text", () => {
  const { list } = setup();
  const filter: ItemFilter = { sections: ["ツール・サービス"], limit: 9, offset: 0 };
  const html = renderItemsPage({ filter, list: list(filter), ...NO_PAGES });
  expect(html).toContain("<b>tool</b>");
  expect(html).toContain("GitHub の道具");
});
