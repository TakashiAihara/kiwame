import { expect, test } from "bun:test";
import { splitSections } from "../src/markdown.ts";
import { renderTopic } from "../src/web.ts";

const URL_A = "https://a.example.com/post";

function topic(body: string): string {
  return renderTopic({
    id: 1,
    document_id: "d",
    topic_key: "k",
    heading: "H",
    category: null,
    summary: null,
    body_md: body,
    page: null,
    position: 0,
    created_at: "2026-12-22T00:00:00.000Z",
    registered_on: "2026-12-22",
    feed: "f",
    document_title: "t",
    triage: null,
    tags: [],
    suggestions: [],
    sources: [{ id: 1, topic_id: 1, title: "A", url: URL_A, kind: null, position: 0 }],
  });
}

test("splitSections drops heading emoji and keeps text before the first heading", () => {
  const md =
    "* intro\n\n#### 📝 概要\n\n* a\n\n```\n# not a heading\n```\n\n#### ✅ 対応方針\n\n* b\n";
  const sections = splitSections(md);
  expect(sections.map((s) => s.title)).toEqual(["", "概要", "対応方針"]);
  expect(sections[1]?.body).toContain("# not a heading");
});

test("a source section is dropped only when every link is a structured source", () => {
  expect(topic(`#### 📎 出典\n\n* [A](${URL_A})\n`)).not.toContain("<h3>出典</h3>");
  expect(topic("#### 📎 出典\n\n* [B](https://b.example.com)\n")).toContain(
    "https://b.example.com",
  );
});

test("a section with an unknown title is still shown", () => {
  expect(topic("#### 補足\n\n* only here\n")).toContain("only here");
});
