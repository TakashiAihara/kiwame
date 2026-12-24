import type { Database } from "bun:sqlite";
import { linkKey, type SeenEntry } from "./seen.ts";
import { registeredOn } from "./store.ts";
import { feedsOf, viasOf } from "./via.ts";

export type SeenKind = SeenEntry["kind"];

// The older form called a post "post" and a term "other".
const KINDS: Record<SeenKind, string> = {
  article: "'article', 'post'",
  repo: "'repo'",
  tool: "'tool'",
  term: "'term', 'other'",
};

// What makes two rows the same thing: shown once, however often it turned up.
const SAME: Record<SeenKind, string> = {
  article: "COALESCE(i.url, i.id)",
  repo: "lower(i.name)",
  tool: "lower(i.name)",
  term: "lower(i.name)",
};

const DAY = registeredOn("d.created_at");
// Ids grow when an old day is registered again, so the day decides first.
const LAST = `${DAY} || printf('%012d', i.id)`;

export type ItemFilter = {
  kind: SeenKind;
  via?: string | undefined;
  // Registration dates, both inclusive.
  from?: string | undefined;
  to?: string | undefined;
  // One thing by its name, whatever the case.
  name?: string | undefined;
  limit: number;
  offset: number;
};

export type SeenItem = {
  id: number;
  name: string;
  url: string | null;
  description: string | null;
  // The last day it turned up, and on how many days it did.
  day: string;
  days: number;
  vias: string[];
  // The fields of its own kind; null for the older form, which had none.
  entry: SeenEntry | null;
};

export type ItemList = {
  items: SeenItem[];
  // The item just before this page, so that a page can continue its day.
  previous: SeenItem | null;
  hasMore: boolean;
  total: number;
};

export function listItems(db: Database, filter: ItemFilter): ItemList {
  const scope = [`i.kind IN (${KINDS[filter.kind]})`];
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
  if (filter.name) {
    scope.push("lower(i.name) = lower(?)");
    params.push(filter.name);
  }
  const from = `FROM items i JOIN documents d ON d.id = i.document_id WHERE ${scope.join(" AND ")}`;
  const same = SAME[filter.kind];

  const { total } = db
    .query<{ total: number }, string[]>(`SELECT COUNT(DISTINCT ${same}) AS total ${from}`)
    .get(...params)!;
  const before = filter.offset > 0 ? 1 : 0;
  // SQLite takes the plain columns from the row that holds the MAX.
  const rows = db
    .query<
      Omit<SeenItem, "vias" | "entry"> & {
        via: string | null;
        entry: string | null;
        feed: string;
        last: string;
      },
      (string | number)[]
    >(
      `SELECT i.id, i.name, i.url, i.description, i.via, i.entry, i.position, d.feed,
         ${DAY} AS day, COUNT(DISTINCT ${DAY}) AS days,
         MAX(${LAST}) AS last
       ${from} GROUP BY ${same}
       ORDER BY day DESC, ${filter.kind === "article" ? "" : "days DESC,"} d.feed, i.position, i.id
       LIMIT ? OFFSET ?`,
    )
    .all(...params, filter.limit + before + 1, filter.offset - before)
    .map(({ id, name, url, description, day, days, via, entry, feed }) => ({
      id,
      name,
      url,
      description,
      day,
      days,
      entry: entry ? (JSON.parse(entry) as SeenEntry) : null,
      vias: via ? (JSON.parse(via) as string[]) : viasOf(feed, null),
    }));
  return {
    items: rows.slice(before, before + filter.limit),
    previous: before ? (rows[0] ?? null) : null,
    hasMore: rows.length > before + filter.limit,
    total,
  };
}

export type Mention = { kind: "repo" | "tool" | "term"; name: string; about: string };

// What the given articles mention, repositories first and terms last.
export function mentionedIn(db: Database, urls: string[]): Mention[] {
  return db
    .query<Mention & { last: string }, [string]>(
      `SELECT i.kind, i.name, i.description AS about, MAX(${LAST}) AS last
       FROM items i JOIN documents d ON d.id = i.document_id, json_each(i.entry, '$.seen_in') a
       WHERE i.kind IN ('repo', 'tool', 'term') AND a.value IN (SELECT value FROM json_each(?))
       GROUP BY i.kind, lower(i.name)
       ORDER BY i.kind = 'term', i.kind = 'tool', last`,
    )
    .all(JSON.stringify(urls))
    .map(({ kind, name, about }) => ({ kind, name, about }));
}

// What was last recorded about a repository, for the pages written about it.
export function repoFacts(db: Database, url: string): (SeenEntry & { kind: "repo" }) | null {
  const link = linkKey(url);
  if (!link.startsWith("github.com/")) return null;
  const row = db
    .query<{ entry: string }, [string]>(
      `SELECT i.entry FROM items i JOIN documents d ON d.id = i.document_id
       WHERE i.kind = 'repo' AND i.entry IS NOT NULL AND 'github.com/' || lower(i.name) = ?
       ORDER BY ${LAST} DESC LIMIT 1`,
    )
    .get(link);
  return row && (JSON.parse(row.entry) as SeenEntry & { kind: "repo" });
}
