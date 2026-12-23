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
import { listItems } from "../src/item-list.ts";
import { listTopics } from "../src/topic-list.ts";
import { renderItemsPage, renderSearchResults, renderTopic, renderTopicsPage } from "../src/web.ts";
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
  expect(search(db, "some-model")).toHaveLength(0);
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

test("text and links from feeds cannot become markup or scripts", () => {
  const bad = '<img src=x onerror="x">';
  const db = openDb(":memory:");
  const { documentId } = upsertDigest(
    db,
    parse({
      topic_key: "k",
      heading: bad,
      summary: bad,
      body_md: bad,
      sources: [{ title: bad, url: "javascript:alert(1)" }],
      triage: { comment: bad },
    }),
  );
  const filter = { categories: [], unread: false, sort: "total", limit: 9, offset: 0 } as const;
  const topicsPage = renderTopicsPage({
    filter: { ...filter, categories: [] },
    list: listTopics(db, { ...filter, categories: [] }),
    vias: [bad],
  });
  const item = { document_id: documentId, name: bad, url: "javascript:alert(1)", description: bad };
  db.query(
    "INSERT INTO items (kind, document_id, name, url, description) VALUES ('article', ?, ?, ?, ?)",
  ).run(...(Object.values(item) as [string, string, string, string]));
  const itemsFilter = { kind: "article", limit: 9, offset: 0 } as const;
  const pages = [
    renderTopic(getDocument(db, documentId)!.topics[0]!),
    topicsPage,
    renderSearchResults(search(db, "onerror")),
    renderItemsPage({
      filter: itemsFilter,
      list: listItems(db, itemsFilter),
      vias: [],
      pages: new Map(),
      requests: new Map(),
    }),
  ];
  for (const html of pages) {
    expect(html).toContain("&lt;img");
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("javascript:");
  }
  expect(search(db, "onerror")).toHaveLength(2);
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

  // 100 characters that grow to 199 with spaces, and can be registered again.
  const long = "漢A".repeat(33) + "漢A字";
  const spaced = parse({ topic_key: "k", page: page({ heading: "のAA".repeat(33) }) }).topics[0];
  const heading = spaced && "page" in spaced ? spaced.page.heading : "";
  expect(heading.length).toBeGreaterThan(100);
  expect(errorsOf(page({ heading }))).toBeUndefined();
  expect(errorsOf(page({ heading: long + "x" }))).toBeUndefined();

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

const withDetail = (detail: string) => {
  const db = openDb(":memory:");
  const { documentId } = upsertDigest(db, parse({ topic_key: "k", page: page({ detail }) }));
  return { db, html: renderTopic(getDocument(db, documentId)!.topics[0]!) };
};

test("the detail is markdown: prose gets its spaces, code is left as it was sent", () => {
  const detail =
    "    OAuthの字下げ\n\nOAuthの要求 `OAuthの印`\n\n```http\nOAuthの値 <b>\n# not a `heading\n```\n\n~~~\nRFCの番号\n~~~\n\n| OAuthの列 | b |\n|---|--:|\n| 1 | 2 |";
  const { html } = withDetail(detail);
  expect(html).toContain("<pre><code>OAuthの字下げ");
  expect(html).toContain("OAuth の要求 <code>OAuthの印</code>");
  expect(html).toContain('<code class="language-http">OAuthの値 &lt;b&gt;');
  expect(html).toContain("RFCの番号");
  expect(html).toContain("<th>OAuth の列</th>");
});

test("the detail links out in a new tab, loads nothing from elsewhere and runs nothing", () => {
  const { html } = withDetail(
    '[site](https://a.example.com/?a=1&b=2 "a \\" b") [bad](javascript:1) ![shot](https://b.example.com/i.png) ![no](data:1) <script>',
  );
  expect(html).toContain(
    '<a href="https://a.example.com/?a=1&amp;b=2" title="a &quot; b" target="_blank" rel="noopener noreferrer">site</a> bad',
  );
  expect(html).toContain('<a href="https://b.example.com/i.png" target="_blank"');
  expect(html).toContain("&lt;script&gt;");
  expect(html).not.toMatch(
    /b\.example\.com[^>]*<img|<img[^>]*b\.example|javascript:|data:1|<script/,
  );
});

test("a detail's pictures and links keep their own address and text", () => {
  const { html } = withDetail(
    "[![shot <b>](https://b.example.com/i.png) after](https://c.example.com) ![OAuthの図](https://d.example.com/?a=1&amp;b=2) ![](data:2) ![<u>](data:3) [![](https://e.example.com/i.png)](https://f.example.com) ![](https://g.example.com/?a=1&amp;b=2)",
  );
  const out = 'target="_blank" rel="noopener noreferrer">';
  expect(html).toContain(`<a href="https://c.example.com" ${out}shot &lt;b&gt; after</a>`);
  expect(html).toContain(`<a href="https://d.example.com/?a=1&amp;b=2" ${out}OAuth の図</a>`);
  expect(html).not.toMatch(/data:[23]/);
  expect(html).toContain(`<a href="https://f.example.com" ${out}https://e.example.com/i.png</a>`);
  expect(html).toContain(`${out}https://g.example.com/?a=1&amp;b=2</a>`);
  expect(html).toContain("&lt;u&gt;");
});

test("a detail is stored as it was sent, its spaces counted", () => {
  const detail = "OAuthの要求\n";
  const parsed = parse({ topic_key: "k", page: page({ detail }) }).topics[0];
  expect(parsed && "page" in parsed && parsed.page.detail).toBe(detail);
  expect(errorsOf(page({ detail: "a".repeat(3000) + " ".repeat(1001) }))).toEqual([
    "topics.0.page.detail",
  ]);
});

test("the detail has no headings, wherever they hide, and a limit", () => {
  for (const heading of ["# a", "a\n\n### b", "a\n===", "> # a", "- ## a"]) {
    expect(errorsOf(page({ detail: heading }))).toEqual(["topics.0.page.detail"]);
  }
  expect(errorsOf(page({ detail: "a\n\n---\n\n```\n# a\n```" }))).toBeUndefined();
  expect(errorsOf(page({ detail: "a".repeat(4000) }))).toBeUndefined();
  expect(errorsOf(page({ detail: "a".repeat(4001) }))).toEqual(["topics.0.page.detail"]);
  expect(errorsOf(page({ detail: " \n" }))).toEqual(["topics.0.page.detail"]);
  expect(errorsOf(page({ detail: undefined }))).toBeUndefined();
});

test("a snippet shows the words sought as they were written", () => {
  const { db } = withDetail(
    "before\n\n````c++ x\r\ngrant_type=`x`\n~~~ kept\n--\n````\n\n~~~\ny\n~~~\r\n\n| a | b |\n|-|:-:|\n| 1 | 2 |",
  );
  expect(search(db, "grant_type").map((h) => h.snippet)).toEqual([
    "before grant_type=`x` ~~~ kept -- y | a | b | | 1 | 2 |",
  ]);

  const other = openDb(":memory:");
  upsertDigest(other, parse({ topic_key: "k", page: page({ why: ["set MAX_THINKING_TOKENS"] }) }));
  expect(search(other, "max_thinking")[0]?.snippet).toBe("set MAX_THINKING_TOKENS");
});
