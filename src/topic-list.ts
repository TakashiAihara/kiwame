import type { Database } from "bun:sqlite";
import { SCORE_LABEL, URGENT_FROM, type Scores } from "./page.ts";
import { getTopics, REGISTERED_ON, UNTRIAGED_COND, type TopicFull } from "./store.ts";
import { FEED_VIA, feedsOf } from "./via.ts";

export const TOPIC_SORTS = {
  total: "総合",
  ...SCORE_LABEL,
  published: "公開日",
  registered: "登録日",
} as const;
export type TopicSort = keyof typeof TOPIC_SORTS;

export function isTopicSort(value: string | undefined): value is TopicSort {
  return value !== undefined && Object.hasOwn(TOPIC_SORTS, value);
}

const axis = (name: keyof Scores): string => `json_extract(t.page, '$.scores.${name}')`;
const AXES = Object.keys(SCORE_LABEL) as (keyof Scores)[];
const TOTAL = `(${AXES.map(axis).join(" + ")})`;

// Topics without the value come last: SQLite sorts NULL lowest.
const ORDER: Record<TopicSort, string> = {
  total: `${axis("urgency")} >= ${URGENT_FROM} DESC, ${TOTAL} DESC`,
  ...(Object.fromEntries(AXES.map((a) => [a, `${axis(a)} DESC, ${TOTAL} DESC`])) as Record<
    keyof Scores,
    string
  >),
  published: `(SELECT MIN(json_extract(s.value, '$.published_on'))
    FROM json_each(t.page, '$.sources') s) DESC`,
  registered: `${REGISTERED_ON} DESC, t.created_at DESC`,
};

const PAGE_VIAS = `SELECT v.value FROM json_each(t.page, '$.sources') s
  JOIN json_each(s.value, '$.via') v`;

// Every via that has a topic or an item, for the filter's choices.
export function listVias(db: Database): string[] {
  const feeds = db
    .query<{ feed: string }, []>(
      `SELECT DISTINCT feed FROM documents d
       WHERE EXISTS (SELECT 1 FROM topics WHERE document_id = d.id AND page IS NULL)
          OR EXISTS (SELECT 1 FROM items WHERE document_id = d.id AND via IS NULL)`,
    )
    .all()
    .flatMap((r) => FEED_VIA[r.feed] ?? []);
  const vias = db
    .query<{ value: string }, []>(
      `SELECT DISTINCT v.value FROM topics t, json_each(t.page, '$.sources') s, json_each(s.value, '$.via') v
       UNION SELECT v.value FROM items i, json_each(i.via) v`,
    )
    .all()
    .map((r) => r.value);
  return [...new Set([...feeds, ...vias])].toSorted();
}

const CATEGORY_ORDER = ["対応検討", "導入検討", "新しい知識", ""];

export type TopicFilter = {
  via?: string | undefined;
  // Registration dates, both inclusive.
  from?: string | undefined;
  to?: string | undefined;
  categories: string[];
  unread: boolean;
  // When the reader opened the list. What they handle after that stays in the
  // unread list, or the next page would skip as many topics as they had read.
  since?: string | undefined;
  sort: TopicSort;
  limit: number;
  offset: number;
};

export type TopicList = {
  topics: TopicFull[];
  hasMore: boolean;
  // Both ignore the category filter; total and unread also ignore "unread only".
  total: number;
  unread: number;
  categories: { category: string; count: number }[];
};

export function listTopics(db: Database, filter: TopicFilter): TopicList {
  const scope: string[] = ["1"];
  const scopeParams: string[] = [];
  if (filter.via) {
    const feeds = feedsOf(filter.via);
    scope.push(`(
      EXISTS (${PAGE_VIAS} WHERE v.value = ?)
      OR (t.page IS NULL AND d.feed IN (${feeds.map(() => "?").join(",")}))
    )`);
    scopeParams.push(filter.via, ...feeds);
  }
  if (filter.from) {
    scope.push(`${REGISTERED_ON} >= ?`);
    scopeParams.push(filter.from);
  }
  if (filter.to) {
    scope.push(`${REGISTERED_ON} <= ?`);
    scopeParams.push(filter.to);
  }
  const from = `FROM topics t JOIN documents d ON d.id = t.document_id
    LEFT JOIN triage tr ON tr.topic_id = t.id WHERE ${scope.join(" AND ")}`;
  const unreadOnly = filter.unread ? `AND (${UNTRIAGED_COND} OR tr.updated_at >= ?)` : "";
  const since = filter.unread ? [filter.since ?? "9999"] : [];

  const counts = db
    .query<{ total: number; unread: number }, string[]>(
      `SELECT COUNT(*) AS total, COALESCE(SUM(${UNTRIAGED_COND}), 0) AS unread ${from}`,
    )
    .get(...scopeParams)!;
  const counted = db
    .query<{ category: string; count: number }, string[]>(
      `SELECT COALESCE(t.category, '') AS category, COUNT(*) AS count ${from} ${unreadOnly}
       GROUP BY 1`,
    )
    .all(...scopeParams, ...since);
  // A chosen category stays listed at zero: its chip is the way to unchoose it.
  const chosen = filter.categories
    .filter((name) => !counted.some((c) => c.category === name))
    .map((category) => ({ category, count: 0 }));
  const categories = [...counted, ...chosen].toSorted(
    (a, b) => CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category),
  );
  const inCategories = filter.categories.length
    ? `AND COALESCE(t.category, '') IN (${filter.categories.map(() => "?").join(",")})`
    : "";
  const ids = db
    .query<{ id: number }, (string | number)[]>(
      `SELECT t.id ${from} ${unreadOnly} ${inCategories}
       ORDER BY ${ORDER[filter.sort]}, COALESCE(d.period_end, t.created_at) DESC, t.position, t.id
       LIMIT ? OFFSET ?`,
    )
    .all(...scopeParams, ...since, ...filter.categories, filter.limit + 1, filter.offset)
    .map((r) => r.id);
  return {
    ...counts,
    categories,
    topics: getTopics(db, ids.slice(0, filter.limit)),
    hasMore: ids.length > filter.limit,
  };
}
