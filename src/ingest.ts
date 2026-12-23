import { createHash } from "node:crypto";
import type { Database } from "bun:sqlite";
import { nowIso } from "./db.ts";
import type { DigestInput, TopicInput, ItemInput } from "./schema.ts";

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

  let created = false;
  const existing = db
    .query<{ id: string }, [string]>("SELECT id FROM documents WHERE id = ?")
    .get(documentId);
  if (existing) {
    db.query(
      `UPDATE documents SET
        feed = ?, title = ?, period_label = ?, period_start = ?, period_end = ?,
        source = ?, outline_doc_id = ?, generated_at = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      input.feed,
      input.title,
      input.period?.label ?? null,
      input.period?.start ?? null,
      input.period?.end ?? null,
      source,
      input.outline_doc_id ?? null,
      input.generated_at ?? null,
      now,
      documentId,
    );
  } else {
    db.query(
      `INSERT INTO documents
        (id, feed, title, period_label, period_start, period_end, source, outline_doc_id, generated_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      now,
      now,
    );
    created = true;
  }

  db.query("UPDATE documents SET fetched = ? WHERE id = ?").run(
    input.fetched ? JSON.stringify(input.fetched) : null,
    documentId,
  );

  const result = db.transaction(() => {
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

    // Republishing only adds suggestions, so statuses the user set and answers
    // written later survive.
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
      page?.tasks.forEach((task) => insertSuggestion.run(topicId, "task", task, null, now));
      page?.questions.forEach((q) => {
        insertSuggestion.run(topicId, "question", q.question, q.answer ?? null, now);
      });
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

    db.query("DELETE FROM items WHERE document_id = ?").run(documentId);
    const insertItem = db.query(
      `INSERT INTO items (document_id, name, url, description, kind, section, via, position)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    input.items.forEach((item: ItemInput, position: number) => {
      insertItem.run(
        documentId,
        item.name,
        item.url ?? null,
        item.description ?? null,
        item.kind ?? null,
        item.section ?? null,
        item.via ? JSON.stringify(item.via) : null,
        position,
      );
    });

    return { topicsUpserted, topicsRemoved, itemsUpserted: input.items.length };
  })();

  return { documentId, created, ...result };
}
