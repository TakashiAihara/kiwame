import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.ts";
import { upsertDigest } from "../src/ingest.ts";
import { digestInputSchema } from "../src/schema.ts";
import { getDocument, search, setTopicTags } from "../src/store.ts";
import { renderRadar } from "../src/radar.ts";
import { renderTopic } from "../src/web.ts";
import { publishedOn, totalScore } from "../src/page.ts";
import { page } from "./page.ts";

const digest = (topic: unknown) => ({ feed: "f", title: "t", topics: [topic] });
const parse = (topic: unknown) => digestInputSchema.parse(digest(topic));
const errorsOf = (value: unknown) =>
  digestInputSchema
    .safeParse(digest({ topic_key: "k", page: value }))
    .error?.issues.map((i) => i.path.join("."));

test("a page that breaks the type is refused at the field that is wrong", () => {
  expect(errorsOf(page())).toBeUndefined();
  const { why: _, ...withoutWhy } = page();
  expect(errorsOf(withoutWhy)).toEqual(["topics.0.page.why"]);
  expect(errorsOf({ ...page(), summary: ["only one"] })).toEqual(["topics.0.page.summary.1"]);
  expect(errorsOf({ ...page(), body_md: "#### x" })).toEqual(["topics.0.page"]);
  expect(errorsOf({ ...page(), next: ["a\n* b"] })).toEqual(["topics.0.page.next.0"]);
  expect(errorsOf({ ...page(), next: ["a".repeat(101)] })).toEqual(["topics.0.page.next.0"]);
  expect(
    errorsOf({ ...page(), sources: [{ via: ["x"], title: "s", url: "javascript:1" }] }),
  ).toEqual(["topics.0.page.sources.0.url"]);
});

test("the author's tags have one spelling", () => {
  for (const tag of ["Claude Code", "claude_code", "脆弱性", "-x", "a--b", ""]) {
    expect(errorsOf({ ...page(), tags: [tag] })).toEqual(["topics.0.page.tags.0"]);
  }
  expect(errorsOf(page({ tags: ["claude-code", "k8s", "opus-5-6"] }))).toBeUndefined();
});

test("caution belongs to 導入検討 only", () => {
  expect(errorsOf({ ...page(), caution: [] })).toEqual(["topics.0.page"]);
  expect(errorsOf(page({ category: "導入検討" }))).toEqual(["topics.0.page.caution"]);
  expect(errorsOf({ ...page({ category: "導入検討" }), caution: ["c"] })).toBeUndefined();
});

test("a page cannot be mixed with the markdown fields", () => {
  const mixed = digest({ topic_key: "k", page: page(), body_md: "x" });
  expect(digestInputSchema.safeParse(mixed).success).toBe(false);
});

test("a page replaces the markdown of the same topic and stays searchable", () => {
  const db = openDb(":memory:");
  upsertDigest(db, parse({ topic_key: "k", heading: "old", body_md: "old text" }));
  const { documentId } = upsertDigest(db, parse({ topic_key: "k", page: page() }));

  const topic = getDocument(db, documentId)?.topics[0];
  expect(topic).toMatchObject({ page: page(), body_md: null, heading: "heading" });
  expect(topic?.suggestions.map((s) => s.title)).toEqual(["do it", "why?"]);
  expect(search(db, "deep detail")).toHaveLength(1);
  expect(search(db, "questions")).toHaveLength(0);
});

test("a page renders its fields as text under the label of its category", () => {
  const db = openDb(":memory:");
  const input = { ...page({ category: "導入検討" }), next: ["run `x` <b>"], caution: ["careful"] };
  const { documentId } = upsertDigest(db, parse({ topic_key: "k", page: input }));
  const html = renderTopic(getDocument(db, documentId)!.topics[0]!);
  expect(html).toMatch(/<h3>.*試し方<\/h3>/);
  expect(html).toContain("<li>run `x` &lt;b&gt;</li>");
  expect(html).toContain("careful");
});

test("a database from before pages opens and keeps its topics", () => {
  const dir = mkdtempSync(join(tmpdir(), "kiwame-"));
  const path = join(dir, "old.db");
  try {
    const { documentId } = upsertDigest(
      openDb(path),
      parse({ topic_key: "k", heading: "old", body_md: "text" }),
    );
    new Database(path).exec("ALTER TABLE topics DROP COLUMN page");
    expect(getDocument(openDb(path), documentId)?.topics[0]).toMatchObject({
      heading: "old",
      page: null,
    });
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("the author's tags and the person's stay apart across a republish and are both searchable", () => {
  const db = openDb(":memory:");
  const register = (tags: [string, ...string[]]) =>
    upsertDigest(db, parse({ topic_key: "k", page: page({ tags }) })).documentId;
  const topicId = getDocument(db, register(["before"]))!.topics[0]!.id;
  setTopicTags(db, topicId, ["mine"]);

  const topic = getDocument(db, register(["after"]))!.topics[0]!;
  expect([topic.page?.tags, topic.tags]).toEqual([["after"], ["mine"]]);
  expect(
    [search(db, "after"), search(db, "mine"), search(db, "before")].map((h) => h.length),
  ).toEqual([1, 1, 0]);
  const html = renderTopic(topic);
  expect(html).toMatch(/class="tag by-ai".*?<\/svg>after</);
  expect(html).toMatch(/class="tag by-me".*?<\/svg>mine</);
});

test("the total is the sum of the five scores", () => {
  const scores = { urgency: 20, importance: 19, relevance: 18, learning: 7, improvement: 0 };
  expect(totalScore(scores)).toBe(64);
  expect(totalScore({ ...scores, improvement: 5 })).toBe(69);
  expect(errorsOf({ ...page(), scores })).toBeUndefined();
  for (const urgency of [21, -1]) {
    expect(errorsOf({ ...page(), scores: { ...scores, urgency } })).toEqual([
      "topics.0.page.scores.urgency",
    ]);
  }
});

test("answers and tags have a length limit, and answers get their spaces too", () => {
  const answered = (answer: string) => page({ questions: [{ question: "q", answer }] });
  expect(errorsOf(answered("a".repeat(200)))).toBeUndefined();
  expect(errorsOf(answered("a".repeat(201)))).toEqual(["topics.0.page.questions.0.answer"]);
  expect(errorsOf(page({ tags: ["a".repeat(30)] }))).toBeUndefined();
  expect(errorsOf(page({ tags: ["a".repeat(31)] }))).toEqual(["topics.0.page.tags.0"]);

  const [topic] = parse({ topic_key: "k", page: answered("GitHubで") }).topics;
  expect(topic && "page" in topic && topic.page.questions[0].answer).toBe("GitHub で");
});

test("the publication date is that of the oldest source", () => {
  const source = page().sources[0];
  const dated = ["2026-12-09", "2026-12-02", "2026-12-05"].map((d) => ({
    ...source,
    published_on: d,
  }));
  expect(publishedOn({ ...page(), sources: [source, ...dated] })).toBe("2026-12-02");
  expect(publishedOn(page())).toBeNull();
});

test("the chart puts a full score on the outer ring", () => {
  const html = renderRadar({
    urgency: 20,
    importance: 0,
    relevance: 0,
    learning: 0,
    improvement: 0,
  });
  expect(html).toContain('class="area" points="130,32 130,96 130,96 130,96 130,96"');
});
