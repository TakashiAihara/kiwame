import type { Database } from "bun:sqlite";
import { linkKey, type SeenEntry } from "./seen.ts";
import { registeredOn } from "./store.ts";
import { feedsOf, viasOf } from "./via.ts";

// In the order they appear within a day.
export const ITEM_SECTIONS = [
  "ツール・サービス",
  "用語",
  "GitHub repo",
  "記事",
  "拾わなかったもの",
] as const;

const SECTION = `COALESCE(i.section, CASE i.kind
  WHEN 'tool' THEN 'ツール・サービス' WHEN 'term' THEN '用語' WHEN 'other' THEN '用語' WHEN 'repo' THEN 'GitHub repo'
  ELSE '記事' END)`;
const SECTION_ORDER = `CASE ${SECTION} ${ITEM_SECTIONS.map((s, i) => `WHEN '${s}' THEN ${i}`).join(" ")} ELSE ${ITEM_SECTIONS.length} END`;
const DAY = registeredOn("d.created_at");

export type ItemFilter = {
  via?: string | undefined;
  // Registration dates, both inclusive.
  from?: string | undefined;
  to?: string | undefined;
  sections: string[];
  limit: number;
  offset: number;
};

export type SeenItem = {
  id: number;
  name: string;
  url: string | null;
  description: string | null;
  section: string;
  day: string;
  vias: string[];
  // The fields of its own kind; null for the older form, which had none.
  entry: SeenEntry | null;
};

export type ItemList = {
  items: SeenItem[];
  // The item just before this page, so that a page can continue its group.
  previous: SeenItem | null;
  hasMore: boolean;
  // Ignores the section filter.
  sections: { section: string; count: number }[];
};

export function listItems(db: Database, filter: ItemFilter): ItemList {
  const scope = ["1"];
  const params: string[] = [];
  if (filter.via) {
    const feeds = feedsOf(filter.via);
    scope.push(`(
      EXISTS (SELECT 1 FROM json_each(i.via) v WHERE v.value = ?)
      OR (i.via IS NULL AND d.feed IN (${feeds.map(() => "?").join(",")}))
    )`);
    params.push(filter.via, ...feeds);
  }
  if (filter.from) {
    scope.push(`${DAY} >= ?`);
    params.push(filter.from);
  }
  if (filter.to) {
    scope.push(`${DAY} <= ?`);
    params.push(filter.to);
  }
  const from = `FROM items i JOIN documents d ON d.id = i.document_id WHERE ${scope.join(" AND ")}`;

  const counts = new Map(
    db
      .query<{ section: string; count: number }, string[]>(
        `SELECT ${SECTION} AS section, COUNT(*) AS count ${from} GROUP BY 1`,
      )
      .all(...params)
      .map((r) => [r.section, r.count]),
  );
  const inSections = filter.sections.length
    ? `AND ${SECTION} IN (${filter.sections.map(() => "?").join(",")})`
    : "";
  const before = filter.offset > 0 ? 1 : 0;
  const rows = db
    .query<
      Omit<SeenItem, "vias" | "entry"> & { via: string | null; entry: string | null; feed: string },
      (string | number)[]
    >(
      `SELECT i.id, i.name, i.url, i.description, i.via, i.entry, d.feed, ${SECTION} AS section, ${DAY} AS day
       ${from} ${inSections}
       ORDER BY day DESC, ${SECTION_ORDER}, d.feed, i.position, i.id
       LIMIT ? OFFSET ?`,
    )
    .all(...params, ...filter.sections, filter.limit + before + 1, filter.offset - before)
    .map(({ via, entry, feed, ...row }) => ({
      ...row,
      entry: entry ? (JSON.parse(entry) as SeenEntry) : null,
      vias: via ? (JSON.parse(via) as string[]) : viasOf(feed, null),
    }));
  return {
    items: rows.slice(before, before + filter.limit),
    previous: before ? (rows[0] ?? null) : null,
    hasMore: rows.length > before + filter.limit,
    sections: ITEM_SECTIONS.flatMap((section) => {
      const count = counts.get(section);
      // A chosen section stays listed at zero: its chip is the way to unchoose it.
      return count || filter.sections.includes(section) ? [{ section, count: count ?? 0 }] : [];
    }),
  };
}

// What was last recorded about a repository, for the pages written about it.
export function repoFacts(db: Database, url: string): (SeenEntry & { kind: "repo" }) | null {
  const link = linkKey(url);
  if (!link.startsWith("github.com/")) return null;
  const row = db
    .query<{ entry: string }, [string]>(
      `SELECT entry FROM items WHERE kind = 'repo' AND entry IS NOT NULL
         AND 'github.com/' || lower(name) = ? ORDER BY id DESC LIMIT 1`,
    )
    .get(link);
  return row && (JSON.parse(row.entry) as SeenEntry & { kind: "repo" });
}
