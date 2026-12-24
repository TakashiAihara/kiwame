import { createHash } from "node:crypto";
import type { Database } from "bun:sqlite";
import { nowIso } from "./db.ts";
import type { DigestInput, TopicInput, ItemInput } from "./schema.ts";
import { entryUrl, seenEntries } from "./seen.ts";

export type UpsertResult = {
  documentId: string;
  created: boolean;
  topicsUpserted: number;
  topicsRemoved: number;
  itemsUpserted: number;
};

function naturalDocumentId(input: DigestInput): string {
  const key = [input.feed, input.period?.start ?? "", input.period?.end ?? "", input.title].join(
    "|",
  );
  return `d_${createHash("sha256").update(key).digest("hex").slice(0, 16)}`;
}

function topicHasUserState(db: Database, topicId: number): boolean {
  const row = db
    .query<{ n: number }, [number, number, number]>(
      `SELECT
        (SELECT COUNT(*) FROM triage WHERE topic_id = ? AND (
          interest IS NOT NULL OR task_flag != 0 OR comment IS NOT NULL OR read_at IS NOT NULL
        )) +
        (SELECT COUNT(*) FROM topic_tags WHERE topic_id = ?) +
        (SELECT COUNT(*) FROM suggestions WHERE topic_id = ? AND (
          status != 'candidate' OR json_extract(payload, '$.by') = 'user'
        )) AS n`,
    )
    .get(topicId, topicId, topicId) as { n: number };
  return row.n > 0;
}

export function upsertDigest(db: Database, input: DigestInput): UpsertResult {
  const now = nowIso();
  const source = input.source ?? "cli";
  const naturalId = naturalDocumentId(input);
  const byId = input.id
    ? db.query<{ id: string }, [string]>("SELECT id FROM documents WHERE id = ?").get(input.id)
    : null;
  const byNatural = db
    .query<{ id: string }, [string]>("SELECT id FROM documents WHERE id = ?")
    .get(naturalId);
  const documentId = byId?.id ?? byNatural?.id ?? input.id ?? naturalId;

  // One transaction, so that a failed registration leaves no trace: a day whose
  // `fetched` is stored counts as researched.
  return db.transaction(() => {
    const created = !(byId ?? byNatural);
    db.query(
      `INSERT INTO documents
        (id, feed, title, period_label, period_start, period_end, source, outline_doc_id, generated_at, fetched, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11)
       ON CONFLICT(id) DO UPDATE SET
         feed = excluded.feed, title = excluded.title, period_label = excluded.period_label,
         period_start = excluded.period_start, period_end = excluded.period_end,
         source = excluded.source, outline_doc_id = excluded.outline_doc_id,
         generated_at = excluded.generated_at,
         fetched = COALESCE(excluded.fetched, fetched), updated_at = excluded.updated_at`,
    ).run(
      documentId,
      input.feed,
      input.title,
      input.period?.label ?? null,
      input.period?.start ?? null,
      input.period?.end ?? null,
      source,
      input.outline_doc_id ?? null,
      input.generated_at ?? null,
      input.fetched ? JSON.stringify(input.fetched) : null,
      now,
    );

    const existingTopics = new Map<string, number>(
      db
        .query<{ topic_key: string; id: number }, [string]>(
          "SELECT topic_key, id FROM topics WHERE document_id = ?",
        )
        .all(documentId)
        .map((r) => [r.topic_key, r.id]),
    );

    const upsertTopic = db.query(
      `INSERT INTO topics (document_id, topic_key, heading, category, summary, body_md, page, position, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(document_id, topic_key) DO UPDATE SET
         heading = excluded.heading,
         category = excluded.category,
         summary = excluded.summary,
         body_md = excluded.body_md,
         page = excluded.page,
         position = excluded.position,
         updated_at = excluded.updated_at`,
    );
    const topicIdOf = db.query<{ id: number }, [string, string]>(
      "SELECT id FROM topics WHERE document_id = ? AND topic_key = ?",
    );
    const replaceSources = db.query("DELETE FROM topic_sources WHERE topic_id = ?");
    const insertSource = db.query(
      "INSERT INTO topic_sources (topic_id, title, url, kind, position) VALUES (?, ?, ?, ?, ?)",
    );
    const insertTriage = db.query(
      `INSERT INTO triage (topic_id, interest, task_flag, comment, read_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );

    // Republishing replaces the author's suggestions but never one the person
    // or a later answer has touched: those have left the status "candidate".
    const untouched = `topic_id = ?1 AND status = 'candidate'
      AND json_extract(payload, '$.by') IS NOT 'user'`;
    const dropSuggestions = db.query(
      `DELETE FROM suggestions WHERE ${untouched}
       AND NOT EXISTS (
         SELECT 1 FROM json_each(?2) n
         WHERE n.value ->> 'kind' = suggestions.kind AND n.value ->> 'title' = suggestions.title
       )`,
    );
    const answerSuggestion = db.query(
      `UPDATE suggestions SET answer = ?4, updated_at = ?5
       WHERE topic_id = ?1 AND kind = ?2 AND title = ?3 AND status = 'candidate' AND ?4 IS NOT NULL`,
    );
    const insertSuggestion = db.query(
      `INSERT INTO suggestions (topic_id, kind, title, answer, created_at, updated_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?5
       WHERE NOT EXISTS (
         SELECT 1 FROM suggestions WHERE topic_id = ?1 AND kind = ?2 AND title = ?3
       )`,
    );

    let topicsUpserted = 0;
    const seenKeys = new Set<string>();
    input.topics.forEach((topic: TopicInput, position: number) => {
      const isNew = !existingTopics.has(topic.topic_key);
      seenKeys.add(topic.topic_key);
      const page = "page" in topic ? topic.page : null;
      const markdown = "page" in topic ? null : topic;
      upsertTopic.run(
        documentId,
        topic.topic_key,
        page?.heading ?? markdown?.heading ?? "",
        page?.category ?? markdown?.category ?? null,
        page?.summary.join(" ") ?? markdown?.summary ?? null,
        markdown?.body_md ?? null,
        page && JSON.stringify(page),
        position,
        now,
        now,
      );
      const topicId = topicIdOf.get(documentId, topic.topic_key)?.id;
      if (topicId === undefined) throw new Error(`topic insert failed: ${topic.topic_key}`);
      replaceSources.run(topicId);
      page?.sources.forEach((s, i) => insertSource.run(topicId, s.title, s.url, null, i));
      markdown?.sources?.forEach((s, i) => {
        insertSource.run(topicId, s.title, s.url, s.kind ?? null, i);
      });
      const suggestions = [
        ...(page?.tasks ?? []).map((title) => ({ kind: "task", title, answer: null })),
        ...(page?.questions ?? []).map((q) => ({
          kind: "question",
          title: q.question,
          answer: q.answer ?? null,
        })),
      ];
      dropSuggestions.run(topicId, JSON.stringify(suggestions));
      for (const { kind, title, answer } of suggestions) {
        answerSuggestion.run(topicId, kind, title, answer, now);
        insertSuggestion.run(topicId, kind, title, answer, now);
      }
      if (isNew && markdown?.triage) {
        insertTriage.run(
          topicId,
          markdown.triage.interest ?? null,
          markdown.triage.task_flag ? 1 : 0,
          markdown.triage.comment ?? null,
          markdown.triage.read ? now : null,
          now,
        );
      }
      topicsUpserted += 1;
    });

    // Topics absent from the new payload are dropped only when the user has
    // not attached triage/tags/questions to them; otherwise they stay so
    // user state is never lost on republish.
    let topicsRemoved = 0;
    const removeTopic = db.query("DELETE FROM topics WHERE id = ?");
    for (const [key, topicId] of existingTopics) {
      if (seenKeys.has(key)) continue;
      if (topicHasUserState(db, topicId)) continue;
      removeTopic.run(topicId);
      topicsRemoved += 1;
    }

    // Like `fetched`: a registration that leaves them out keeps the earlier ones.
    if (input.seen || input.items.length > 0) {
      db.query("DELETE FROM items WHERE document_id = ?").run(documentId);
    }
    const insertItem = db.query(
      `INSERT INTO items (document_id, name, url, description, kind, section, via, entry, position)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    input.items.forEach((item: ItemInput, position: number) => {
      insertItem.run(
        documentId,
        item.name,
        item.url ?? null,
        item.description ?? null,
        item.kind ?? null,
        item.section ?? null,
        null,
        null,
        position,
      );
    });
    const entries = input.seen ? seenEntries(input.seen) : [];
    entries.forEach((entry, i) => {
      insertItem.run(
        documentId,
        entry.kind === "article" ? entry.title : entry.name,
        entryUrl(entry),
        entry.about,
        entry.kind,
        null,
        JSON.stringify(entry.via),
        JSON.stringify(entry),
        input.items.length + i,
      );
    });

    return {
      documentId,
      created,
      topicsUpserted,
      topicsRemoved,
      itemsUpserted: input.items.length + entries.length,
    };
  })();
}
