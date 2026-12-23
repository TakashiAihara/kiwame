import type { Database } from "bun:sqlite";
import { viasOf } from "./via.ts";
import { nowIso } from "./db.ts";
import { mdToText } from "./markdown.ts";
import type { Page } from "./page.ts";
import type { SuggestionFilter, SuggestionResult, TriagePatch } from "./schema.ts";

export type DocumentRow = {
  id: string;
  feed: string;
  title: string;
  period_label: string | null;
  period_start: string | null;
  period_end: string | null;
  source: string;
  outline_doc_id: string | null;
  generated_at: string | null;
  created_at: string;
  updated_at: string;
};

export type TopicRow = {
  id: number;
  document_id: string;
  topic_key: string;
  heading: string;
  category: string | null;
  summary: string | null;
  // Set only on the older markdown topics; the others have a page.
  body_md: string | null;
  page: Page | null;
  position: number;
  created_at: string;
  // YYYY-MM-DD in Japan.
  registered_on: string;
};

type StoredTopicRow = Omit<TopicRow, "page"> & { page: string | null };

// The column holds what pageSchema accepted at registration.
function parsePage(json: string | null): Page | null {
  return json === null ? null : (JSON.parse(json) as Page);
}

export type TriageRow = {
  topic_id: number;
  interest: number | null;
  task_flag: number;
  comment: string | null;
  read_at: string | null;
  updated_at: string;
};

export type TopicSourceRow = {
  id: number;
  topic_id: number;
  title: string | null;
  url: string | null;
  kind: string | null;
  position: number;
};

export type ItemRow = {
  id: number;
  document_id: string;
  name: string;
  url: string | null;
  description: string | null;
  kind: string | null;
  section: string | null;
  position: number;
};

export type SuggestionRow = {
  id: number;
  topic_id: number;
  kind: "task" | "question";
  title: string;
  answer: string | null;
  status: "candidate" | "dispatched" | "done" | "dismissed";
  by_user: number;
  created_at: string;
  updated_at: string;
};

const SUGGESTION_COLUMNS = `s.id, s.topic_id, s.kind, s.title, s.answer, s.status,
  COALESCE(json_extract(s.payload, '$.by') = 'user', 0) AS by_user, s.created_at, s.updated_at`;

export type DocumentListItem = DocumentRow & {
  topic_count: number;
  item_count: number;
  untriaged_count: number;
};

// The Outline import registered months of topics in one day; for those the
// digest's own date says when they came in.
export const registeredOn = (createdAt: string): string => `CASE
  WHEN d.source = 'outline-import' AND d.period_end IS NOT NULL THEN d.period_end
  ELSE date(${createdAt}, '+9 hours')
END`;
export const REGISTERED_ON = registeredOn("t.created_at");

export type TopicFull = TopicRow & {
  feed: string;
  document_title: string;
  triage: TriageRow | null;
  tags: string[];
  sources: TopicSourceRow[];
  suggestions: SuggestionRow[];
};

export type DocumentDetail = DocumentRow & {
  topics: TopicFull[];
  items: ItemRow[];
};

export const UNTRIAGED_COND = `(
  tr.topic_id IS NULL OR (
    tr.interest IS NULL AND tr.task_flag = 0 AND tr.read_at IS NULL
    AND (tr.comment IS NULL OR tr.comment = '')
  )
)`;

export function listDocuments(
  db: Database,
  opts: { feed?: string | undefined; untriaged?: boolean; limit?: number; offset?: number } = {},
): { documents: DocumentListItem[]; total: number } {
  const limit = opts.limit ?? 50;
  const offset = opts.offset ?? 0;
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (opts.feed) {
    where.push("d.feed = ?");
    params.push(opts.feed);
  }
  if (opts.untriaged) {
    where.push(`EXISTS (
      SELECT 1 FROM topics t2
      LEFT JOIN triage tr2 ON tr2.topic_id = t2.id
      WHERE t2.document_id = d.id AND ${UNTRIAGED_COND.replaceAll("tr.", "tr2.")}
    )`);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const from = `
    FROM documents d
    LEFT JOIN topics t ON t.document_id = d.id
    LEFT JOIN triage tr ON tr.topic_id = t.id
    ${whereSql}
  `;
  const total = (
    db
      .query<{ n: number }, (string | number)[]>(`SELECT COUNT(DISTINCT d.id) AS n ${from}`)
      .get(...params) as { n: number }
  ).n;
  const documents = db
    .query<DocumentListItem, (string | number)[]>(
      `SELECT d.*,
        COUNT(DISTINCT t.id) AS topic_count,
        (SELECT COUNT(*) FROM items i WHERE i.document_id = d.id) AS item_count,
        SUM(CASE WHEN t.id IS NOT NULL AND ${UNTRIAGED_COND} THEN 1 ELSE 0 END) AS untriaged_count
      ${from}
      GROUP BY d.id
      ORDER BY COALESCE(d.period_end, d.generated_at, d.created_at) DESC, d.id DESC
      LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, offset);
  return { documents, total };
}

export function getDocument(db: Database, id: string): DocumentDetail | null {
  const doc = db.query<DocumentRow, [string]>("SELECT * FROM documents WHERE id = ?").get(id);
  if (!doc) return null;
  const topicIds = db
    .query<{ id: number }, [string]>(
      "SELECT id FROM topics WHERE document_id = ? ORDER BY position, id",
    )
    .all(id)
    .map((t) => t.id);
  const items = db
    .query<ItemRow, [string]>("SELECT * FROM items WHERE document_id = ? ORDER BY position, id")
    .all(id);
  return { ...doc, topics: getTopics(db, topicIds), items };
}

// In the order of the given ids; unknown ids are left out.
export function getTopics(db: Database, topicIds: number[]): TopicFull[] {
  const rows = new Map<number, StoredTopicRow & { feed: string; document_title: string }>();
  const triages = new Map<number, TriageRow>();
  const tagsByTopic = new Map<number, string[]>();
  const sourcesByTopic = new Map<number, TopicSourceRow[]>();
  const suggestionsByTopic = new Map<number, SuggestionRow[]>();
  if (topicIds.length > 0) {
    const marks = topicIds.map(() => "?").join(",");
    for (const t of db
      .query<StoredTopicRow & { feed: string; document_title: string }, number[]>(
        `SELECT t.*, ${REGISTERED_ON} AS registered_on, d.feed, d.title AS document_title
         FROM topics t JOIN documents d ON d.id = t.document_id WHERE t.id IN (${marks})`,
      )
      .all(...topicIds)) {
      rows.set(t.id, t);
    }
    for (const t of db
      .query<TriageRow, number[]>(`SELECT * FROM triage WHERE topic_id IN (${marks})`)
      .all(...topicIds)) {
      triages.set(t.topic_id, t);
    }
    for (const row of db
      .query<{ topic_id: number; tag: string }, number[]>(
        `SELECT topic_id, tag FROM topic_tags WHERE topic_id IN (${marks}) ORDER BY tag`,
      )
      .all(...topicIds)) {
      const list = tagsByTopic.get(row.topic_id) ?? [];
      list.push(row.tag);
      tagsByTopic.set(row.topic_id, list);
    }
    for (const s of db
      .query<TopicSourceRow, number[]>(
        `SELECT * FROM topic_sources WHERE topic_id IN (${marks}) ORDER BY position, id`,
      )
      .all(...topicIds)) {
      const list = sourcesByTopic.get(s.topic_id) ?? [];
      list.push(s);
      sourcesByTopic.set(s.topic_id, list);
    }
    for (const s of db
      .query<SuggestionRow, number[]>(
        `SELECT ${SUGGESTION_COLUMNS} FROM suggestions s WHERE s.topic_id IN (${marks}) ORDER BY s.id`,
      )
      .all(...topicIds)) {
      const list = suggestionsByTopic.get(s.topic_id) ?? [];
      list.push(s);
      suggestionsByTopic.set(s.topic_id, list);
    }
  }
  return topicIds
    .flatMap((id) => rows.get(id) ?? [])
    .map((t) => ({
      ...t,
      page: parsePage(t.page),
      triage: triages.get(t.id) ?? null,
      tags: tagsByTopic.get(t.id) ?? [],
      sources: sourcesByTopic.get(t.id) ?? [],
      suggestions: suggestionsByTopic.get(t.id) ?? [],
    }));
}

export function listFeeds(db: Database): string[] {
  return db
    .query<{ feed: string }, []>("SELECT DISTINCT feed FROM documents ORDER BY feed")
    .all()
    .map((r) => r.feed);
}

export type TopicDetail = TopicRow & {
  document_title: string;
  document_id: string;
  feed: string;
  triage: TriageRow | null;
  tags: string[];
};

export function getTopicDetail(db: Database, topicId: number): TopicDetail | null {
  const row = db
    .query<StoredTopicRow & { document_title: string; feed: string }, [number]>(
      `SELECT t.*, ${REGISTERED_ON} AS registered_on, d.title AS document_title, d.feed
       FROM topics t JOIN documents d ON d.id = t.document_id
       WHERE t.id = ?`,
    )
    .get(topicId);
  if (!row) return null;
  const triage =
    db.query<TriageRow, [number]>("SELECT * FROM triage WHERE topic_id = ?").get(topicId) ?? null;
  const tags = db
    .query<{ tag: string }, [number]>("SELECT tag FROM topic_tags WHERE topic_id = ? ORDER BY tag")
    .all(topicId)
    .map((r) => r.tag);
  return { ...row, page: parsePage(row.page), triage, tags };
}

function likeEscape(q: string): string {
  return q.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export type SearchHit = {
  kind: "topic" | "item";
  topic_id: number | null;
  item_id: number | null;
  document_id: string;
  document_title: string;
  feed: string;
  period_end: string | null;
  heading: string;
  // Only for items; a topic opens in the reader.
  url: string | null;
  snippet: string;
  vias: string[];
};

// The page's own texts, minus the author's model and the tasks and questions:
// those are shown from the suggestions, where answers change later.
const SHOWN_TEXT = `j.type = 'text' AND j.fullkey != '$.model' AND j.fullkey NOT LIKE '$.tasks%' AND j.fullkey NOT LIKE '$.questions%'`;

type TopicMatch = {
  summary: string | null;
  body_md: string | null;
  page: string | null;
  page_match: string | null;
  suggestion_match: string | null;
};

const isTableRule = (l: string) => /^[-:|\s]+$/.test(l) && l.includes("-") && /\||---/.test(l);

// The text the words were found in, so that the snippet can show them.
function matchedText(r: TopicMatch): string {
  if (r.page) {
    // Only the lines that open or close code or rule a table go: other marks may
    // be the words sought.
    return (r.page_match ?? r.suggestion_match ?? r.summary ?? "")
      .split("\n")
      .filter((l) => !/^ *(`{3,}[^`]*|~{3,}[\w-]*)\r?$/.test(l) && !isTableRule(l))
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
  }
  // A question and its answer are plain text already.
  return r.suggestion_match ?? mdToText(r.summary ?? r.body_md ?? "");
}

export function search(db: Database, q: string, limit = 50): SearchHit[] {
  const like = `%${likeEscape(q)}%`;
  const topicRows = db
    .query<
      TopicMatch & {
        topic_id: number;
        document_id: string;
        document_title: string;
        feed: string;
        period_end: string | null;
        heading: string;
      },
      [string, number]
    >(
      `SELECT * FROM (
         SELECT t.id AS topic_id, t.document_id, d.title AS document_title, d.feed, d.period_end,
           t.heading, t.summary, t.body_md, t.page, d.created_at,
           (SELECT j.atom FROM json_tree(t.page) j
             WHERE ${SHOWN_TEXT} AND j.atom LIKE ?1 ESCAPE '\\' LIMIT 1) AS page_match,
           (SELECT CASE WHEN s.answer LIKE ?1 ESCAPE '\\' THEN s.answer ELSE s.title END
             FROM suggestions s
             WHERE s.topic_id = t.id AND s.status != 'dismissed'
               AND (s.title LIKE ?1 ESCAPE '\\' OR s.answer LIKE ?1 ESCAPE '\\')
             LIMIT 1) AS suggestion_match
         FROM topics t JOIN documents d ON d.id = t.document_id
       ) m
       WHERE heading LIKE ?1 ESCAPE '\\' OR body_md LIKE ?1 ESCAPE '\\'
         OR (page IS NULL AND summary LIKE ?1 ESCAPE '\\')
         OR page_match IS NOT NULL OR suggestion_match IS NOT NULL
         OR EXISTS (SELECT 1 FROM topic_tags g WHERE g.topic_id = m.topic_id AND g.tag LIKE ?1 ESCAPE '\\')
       ORDER BY COALESCE(period_end, created_at) DESC
       LIMIT ?2`,
    )
    .all(like, limit);
  const itemRows = db
    .query<
      {
        item_id: number;
        document_id: string;
        document_title: string;
        feed: string;
        period_end: string | null;
        name: string;
        url: string | null;
        description: string | null;
        via: string | null;
      },
      [string, string, string, number]
    >(
      `SELECT i.id AS item_id, i.document_id, d.title AS document_title, d.feed, d.period_end,
         i.name, i.url, i.description, i.via
       FROM items i JOIN documents d ON d.id = i.document_id
       WHERE i.name LIKE ? ESCAPE '\\' OR i.description LIKE ? ESCAPE '\\' OR i.url LIKE ? ESCAPE '\\'
       ORDER BY COALESCE(d.period_end, d.created_at) DESC
       LIMIT ?`,
    )
    .all(like, like, like, limit);
  const needle = q.toLowerCase();
  const snippetOf = (flat: string): string => {
    const idx = flat.toLowerCase().indexOf(needle);
    if (idx < 0) return flat.slice(0, 160);
    const start = Math.max(0, idx - 60);
    return `${start > 0 ? "…" : ""}${flat.slice(start, start + 200)}${start + 200 < flat.length ? "…" : ""}`;
  };
  const hits: SearchHit[] = [
    ...topicRows.map((r) => ({
      kind: "topic" as const,
      topic_id: r.topic_id,
      item_id: null,
      document_id: r.document_id,
      document_title: r.document_title,
      feed: r.feed,
      period_end: r.period_end,
      heading: r.heading,
      url: null,
      snippet: snippetOf(matchedText(r)),
      vias: viasOf(r.feed, parsePage(r.page)),
    })),
    ...itemRows.map((r) => ({
      kind: "item" as const,
      topic_id: null,
      item_id: r.item_id,
      document_id: r.document_id,
      document_title: r.document_title,
      feed: r.feed,
      period_end: r.period_end,
      heading: r.name,
      url: r.url,
      snippet: snippetOf(r.description ?? ""),
      vias: r.via ? (JSON.parse(r.via) as string[]) : viasOf(r.feed, null),
    })),
  ];
  return hits;
}

export function updateTriage(db: Database, topicId: number, patch: TriagePatch): TriageRow | null {
  const topicExists = db
    .query<{ id: number }, [number]>("SELECT id FROM topics WHERE id = ?")
    .get(topicId);
  if (!topicExists) return null;
  const now = nowIso();
  const existing = db
    .query<TriageRow, [number]>("SELECT * FROM triage WHERE topic_id = ?")
    .get(topicId);
  if (!existing) {
    db.query(
      `INSERT INTO triage (topic_id, interest, task_flag, comment, read_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      topicId,
      patch.interest ?? null,
      patch.task_flag ? 1 : 0,
      patch.comment ?? null,
      patch.read ? now : null,
      now,
    );
  } else {
    const sets: string[] = [];
    const params: (string | number | null)[] = [];
    if (patch.interest !== undefined) {
      sets.push("interest = ?");
      params.push(patch.interest);
    }
    if (patch.task_flag !== undefined) {
      sets.push("task_flag = ?");
      params.push(patch.task_flag ? 1 : 0);
    }
    if (patch.comment !== undefined) {
      sets.push("comment = ?");
      params.push(patch.comment);
    }
    if (patch.read !== undefined) {
      sets.push("read_at = ?");
      params.push(patch.read ? now : null);
    }
    if (sets.length === 0) return existing;
    sets.push("updated_at = ?");
    params.push(now, topicId);
    db.query(`UPDATE triage SET ${sets.join(", ")} WHERE topic_id = ?`).run(...params);
  }
  return (
    db.query<TriageRow, [number]>("SELECT * FROM triage WHERE topic_id = ?").get(topicId) ?? null
  );
}

export function setTopicTags(db: Database, topicId: number, tags: string[]): void {
  db.transaction(() => {
    db.query("DELETE FROM topic_tags WHERE topic_id = ?").run(topicId);
    const insert = db.query("INSERT INTO topic_tags (topic_id, tag) VALUES (?, ?)");
    for (const tag of tags) {
      insert.run(topicId, tag);
    }
  })();
}

export function topicSuggestions(db: Database, topicId: number): SuggestionRow[] | null {
  if (!db.query("SELECT 1 FROM topics WHERE id = ?").get(topicId)) return null;
  return db
    .query<SuggestionRow, [number]>(
      `SELECT ${SUGGESTION_COLUMNS} FROM suggestions s WHERE s.topic_id = ? ORDER BY s.id`,
    )
    .all(topicId);
}

export function addUserQuestion(db: Database, topicId: number, title: string): void {
  const now = nowIso();
  db.query(
    `INSERT INTO suggestions (topic_id, kind, title, payload, created_at, updated_at)
     VALUES (?, 'question', ?, '{"by":"user"}', ?, ?)`,
  ).run(topicId, title, now, now);
}

// An answer alone also closes the question, which keeps it across a republish.
export function setSuggestionResult(
  db: Database,
  id: number,
  result: SuggestionResult,
): SuggestionRow | null {
  db.query(
    `UPDATE suggestions SET answer = COALESCE(?, answer), status = COALESCE(?, status), updated_at = ?
     WHERE id = ?`,
  ).run(result.answer ?? null, result.status ?? (result.answer ? "done" : null), nowIso(), id);
  return (
    db
      .query<SuggestionRow, [number]>(
        `SELECT ${SUGGESTION_COLUMNS} FROM suggestions s WHERE s.id = ?`,
      )
      .get(id) ?? null
  );
}

export type SuggestionListRow = SuggestionRow & {
  document_id: string;
  heading: string;
  body_md: string | null;
  page: Page | null;
  source_urls: string[];
};

// Carries the topic along so whoever answers needs no second request.
export function listSuggestions(db: Database, filter: SuggestionFilter): SuggestionListRow[] {
  const where: string[] = [];
  const params: string[] = [];
  if (filter.kind) {
    where.push("s.kind = ?");
    params.push(filter.kind);
  }
  if (filter.status) {
    where.push("s.status = ?");
    params.push(filter.status);
  }
  if (filter.unanswered) {
    where.push("s.kind = 'question' AND s.answer IS NULL AND s.status != 'dismissed'");
  }
  const urls = db.query<{ url: string }, [number]>(
    "SELECT url FROM topic_sources WHERE topic_id = ? AND url IS NOT NULL ORDER BY position",
  );
  return db
    .query<Omit<SuggestionListRow, "source_urls" | "page"> & { page: string | null }, string[]>(
      `SELECT ${SUGGESTION_COLUMNS}, t.document_id, t.heading, t.body_md, t.page
       FROM suggestions s JOIN topics t ON t.id = s.topic_id
       ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY s.id`,
    )
    .all(...params)
    .map((row) => ({
      ...row,
      page: parsePage(row.page),
      source_urls: urls.all(row.topic_id).map((u) => u.url),
    }));
}

export function getSettings(db: Database): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const row of db
    .query<{ key: string; value: string }, []>("SELECT key, value FROM settings")
    .all()) {
    try {
      out[row.key] = JSON.parse(row.value);
    } catch {
      out[row.key] = row.value;
    }
  }
  return out;
}

export function setSetting(db: Database, key: string, value: unknown): void {
  db.query(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(key, JSON.stringify(value));
}

export type IngestRunRow = {
  id: number;
  source: string;
  document_id: string | null;
  status: string;
  detail: string | null;
  created_at: string;
};

export function recordIngestRun(
  db: Database,
  run: { source: string; document_id: string | null; status: string; detail?: unknown },
): void {
  db.query(
    "INSERT INTO ingest_runs (source, document_id, status, detail, created_at) VALUES (?, ?, ?, ?, ?)",
  ).run(
    run.source,
    run.document_id,
    run.status,
    run.detail === undefined ? null : JSON.stringify(run.detail),
    nowIso(),
  );
}

export function listIngestRuns(db: Database, limit = 100): IngestRunRow[] {
  return db
    .query<IngestRunRow, [number]>("SELECT * FROM ingest_runs ORDER BY id DESC LIMIT ?")
    .all(limit);
}

export type TriageExportRow = {
  document_id: string;
  feed: string;
  title: string;
  period_label: string | null;
  period_start: string | null;
  period_end: string | null;
  topic_id: number;
  topic_key: string;
  heading: string;
  category: string | null;
  interest: number | null;
  task_flag: number;
  comment: string | null;
  read_at: string | null;
  updated_at: string;
  tags: string[];
};

export function exportTriage(
  db: Database,
  opts: { since?: string | undefined; feed?: string | undefined } = {},
): TriageExportRow[] {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (opts.since) {
    where.push("tr.updated_at >= ?");
    params.push(opts.since);
  }
  if (opts.feed) {
    where.push("d.feed = ?");
    params.push(opts.feed);
  }
  const rows = db
    .query<Omit<TriageExportRow, "tags">, (string | number)[]>(
      `SELECT d.id AS document_id, d.feed, d.title, d.period_label, d.period_start, d.period_end,
         t.id AS topic_id, t.topic_key, t.heading, t.category,
         tr.interest, tr.task_flag, tr.comment, tr.read_at, tr.updated_at
       FROM triage tr
       JOIN topics t ON t.id = tr.topic_id
       JOIN documents d ON d.id = t.document_id
       ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY d.period_end DESC, t.position`,
    )
    .all(...params);
  const tagStmt = db.query<{ tag: string }, [number]>(
    "SELECT tag FROM topic_tags WHERE topic_id = ? ORDER BY tag",
  );
  return rows.map((r) => ({ ...r, tags: tagStmt.all(r.topic_id).map((t) => t.tag) }));
}

export function exportDigests(
  db: Database,
  opts: { since?: string | undefined } = {},
): DocumentDetail[] {
  const where = opts.since ? "WHERE COALESCE(d.period_end, substr(d.created_at, 1, 10)) >= ?" : "";
  const ids = db
    .query<{ id: string }, (string | number)[]>(
      `SELECT d.id FROM documents d ${where} ORDER BY COALESCE(d.period_end, d.created_at) DESC`,
    )
    .all(...(opts.since ? [opts.since] : []));
  return ids.map((r) => getDocument(db, r.id)).filter((d): d is DocumentDetail => d !== null);
}
