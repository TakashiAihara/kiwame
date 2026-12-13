import { describe, expect, test } from "bun:test";
import { openDb } from "../src/db.ts";
import { upsertDigest } from "../src/ingest.ts";
import { getDocument, listDocuments, search, updateTriage } from "../src/store.ts";
import type { DigestInput } from "../src/schema.ts";

function makeDigest(overrides: Partial<DigestInput> = {}): DigestInput {
  return {
    feed: "hatebu-tech",
    title: "はてブ 人気 テクノロジー 抽出 2026-12-08",
    period: { label: "2026-12-08", start: "2026-12-08", end: "2026-12-08" },
    topics: [
      {
        topic_key: "topic-a",
        heading: "Topic A",
        category: "導入検討",
        summary: "summary a",
        body_md: "body a",
        sources: [{ title: "src", url: "https://example.com/a", kind: "article" }],
        triage: { interest: 4, task_flag: true },
      },
      { topic_key: "topic-b", heading: "Topic B", category: "新しい知識" },
    ],
    items: [
      {
        name: "Tool A",
        url: "https://tool.example.com",
        description: "a tool",
        kind: "tool",
        section: "ツール",
      },
    ],
    ...overrides,
  };
}

describe("upsertDigest", () => {
  test("creates a document with topics, sources, items, and initial triage", () => {
    const db = openDb(":memory:");
    const result = upsertDigest(db, makeDigest());
    expect(result.created).toBe(true);

    const doc = getDocument(db, result.documentId);
    expect(doc?.feed).toBe("hatebu-tech");
    expect(doc?.topics).toHaveLength(2);
    expect(doc?.topics[0]?.triage?.interest).toBe(4);
    expect(doc?.topics[0]?.triage?.task_flag).toBe(1);
    expect(doc?.topics[0]?.sources[0]?.url).toBe("https://example.com/a");
    expect(doc?.topics[1]?.triage).toBeNull();
    expect(doc?.items[0]?.name).toBe("Tool A");
    expect(doc?.items[0]?.section).toBe("ツール");
  });

  test("re-registering the same digest is idempotent and keeps user triage", () => {
    const db = openDb(":memory:");
    const first = upsertDigest(db, makeDigest());
    const doc = getDocument(db, first.documentId);
    const topicId = doc!.topics[0]!.id;
    updateTriage(db, topicId, { interest: 5, comment: "mine" });

    const second = upsertDigest(db, makeDigest());
    expect(second.documentId).toBe(first.documentId);
    expect(second.created).toBe(false);

    const after = getDocument(db, first.documentId);
    expect(after?.topics).toHaveLength(2);
    expect(after?.topics[0]?.triage?.interest).toBe(5);
    expect(after?.topics[0]?.triage?.comment).toBe("mine");
    expect(after?.items).toHaveLength(1);
  });

  test("drops topics missing from the payload only when they have no user state", () => {
    const db = openDb(":memory:");
    const first = upsertDigest(db, {
      feed: "hatebu-tech",
      title: "Test Digest",
      topics: [
        { topic_key: "keep", heading: "Keep" },
        { topic_key: "drop", heading: "Drop" },
      ],
      items: [],
    });
    const doc = getDocument(db, first.documentId);
    const keepId = doc!.topics.find((t) => t.topic_key === "keep")!.id;
    updateTriage(db, keepId, { read: true });

    // Republish with only a new topic: "keep" is absent but has user state,
    // "drop" is absent and stateless.
    const second = upsertDigest(db, {
      feed: "hatebu-tech",
      title: "Test Digest",
      topics: [{ topic_key: "new", heading: "New" }],
      items: [],
    });
    expect(second.topicsRemoved).toBe(1);

    const after = getDocument(db, first.documentId);
    expect(after?.topics.map((t) => t.topic_key).sort()).toEqual(["keep", "new"]);
    expect(after?.topics.find((t) => t.id === keepId)?.triage?.read_at).not.toBeNull();
  });

  test("explicit id wins over the natural key", () => {
    const db = openDb(":memory:");
    const a = upsertDigest(db, makeDigest({ id: "doc-fixed" }));
    const b = upsertDigest(db, makeDigest());
    expect(a.documentId).toBe("doc-fixed");
    expect(b.documentId).not.toBe("doc-fixed");
  });
});

describe("store queries", () => {
  test("listDocuments filters by feed and untriaged", () => {
    const db = openDb(":memory:");
    upsertDigest(db, makeDigest());
    upsertDigest(
      db,
      makeDigest({
        feed: "discover",
        title: "Discover 抽出 (2026-12-09)",
        topics: [{ topic_key: "x", heading: "X topic" }],
        items: [],
      }),
    );

    const all = listDocuments(db, {});
    expect(all.total).toBe(2);

    const hatebu = listDocuments(db, { feed: "hatebu-tech" });
    expect(hatebu.total).toBe(1);
    expect(hatebu.documents[0]?.untriaged_count).toBe(1);

    const untriaged = listDocuments(db, { untriaged: true });
    expect(untriaged.documents.map((d) => d.feed).sort()).toEqual(["discover", "hatebu-tech"]);
  });

  test("search finds topics and items", () => {
    const db = openDb(":memory:");
    upsertDigest(db, makeDigest());
    const topicHits = search(db, "Topic A");
    expect(topicHits.some((h) => h.kind === "topic" && h.heading === "Topic A")).toBe(true);
    const itemHits = search(db, "Tool A");
    expect(itemHits.some((h) => h.kind === "item" && h.heading === "Tool A")).toBe(true);
    expect(search(db, "存在しない語zz")).toHaveLength(0);
  });
});
