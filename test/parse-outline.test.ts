import { describe, expect, test } from "bun:test";
import { detectFormat, parseOutlineDocument, type OutlineDocRef } from "../src/parse-outline.ts";

function doc(id: string, title: string, text: string, updatedAt?: string): OutlineDocRef {
  return { id, title, text, updatedAt };
}

const STANDARD_PARENT = `前書き

## 導入検討

### ツール X の導入検討

- [x] 良い
- [ ] 知ってる
- [x] タスクにする

#### 📝 概要

これはツール X の要約です。

#### 🔎 詳細

詳細な **markdown** です。

#### 📎 出典

- [記事タイトル](https://example.com/article)

## 🗂️ 見かけたもの

子文書へのリンク

## ⚙️ 管理データ

* 次回の起点: 2026-12-14T05:00:00Z
`;

const STANDARD_CHILD = `### 🛠️ ツール・サービス

| name | description |
| --- | --- |
| [Tool X](https://tool.example.com) | ツールの説明 |
| [Tool Y](https://y.example.com) | 別の説明 |

### 📰 記事

| name | description |
| --- | --- |
| [Some Article](https://news.example.com/a) | ニュースの説明 |
`;

const CURATED_PARENT = `FreshRSS からまとめた話題集

## すぐ導入を検討する

### 話題 A のタイトル

- [ ] 良い

#### 要点

* 要点の箇条書きです

#### 出典

- [記事 A](https://example.com/a)

## 知識として持っておく

### 話題 B のタイトル

- [x] 良い

#### 要点

* 別の要点

## 管理データ

* 次回の起点
`;

describe("detectFormat", () => {
  test("recognizes each format", () => {
    expect(detectFormat("## 導入検討\n\n### t")).toBe("standard");
    expect(detectFormat("## すぐ導入を検討する\n\n### t")).toBe("standard");
    expect(detectFormat("## 知識として持っておく\n\n### t")).toBe("standard");
    expect(detectFormat("## 🗂️ 見かけたもの")).toBe("standard");
    expect(detectFormat("## 1〜50 件目\n")).toBe("foryou-raw");
    expect(detectFormat("## 何か（関連 約3件）\n")).toBe("x-digest");
    expect(detectFormat("## 横断まとめ\n")).toBe("x-weekly");
    expect(detectFormat("### 拾ったもの\n")).toBe("weekly-items");
    expect(detectFormat("random text\n")).toBeNull();
  });
});

describe("parseOutlineDocument — standard", () => {
  test("parses topics with triage, summary, sources, and child items", () => {
    const outcome = parseOutlineDocument(
      doc(
        "p1",
        "はてブ 人気 テクノロジー 抽出 2026-12-08 〜 2026-12-14",
        STANDARD_PARENT,
        "2026-12-14T01:00:00Z",
      ),
      [doc("c1", "見かけたもの (hatebu-tech)", STANDARD_CHILD)],
    );
    expect(outcome.kind).toBe("digest");
    if (outcome.kind !== "digest") return;
    const d = outcome.digest;
    expect(d.feed).toBe("hatebu-tech");
    expect(d.outline_doc_id).toBe("p1");
    expect(d.generated_at).toBe("2026-12-14T01:00:00Z");
    expect(d.period?.start).toBe("2026-12-08");
    expect(d.period?.end).toBe("2026-12-14");
    expect(d.next_since).toBe("2026-12-14T05:00:00Z");
    expect(d.topics).toHaveLength(1);
    const t = d.topics[0]!;
    expect(t.heading).toBe("ツール X の導入検討");
    expect(t.category).toBe("導入検討");
    expect(t.summary).toBe("これはツール X の要約です。");
    expect(t.triage).toEqual({ interest: 4, task_flag: true });
    expect(t.sources?.[0]?.url).toBe("https://example.com/article");
    expect(t.body_md).toContain("詳細な **markdown** です。");
    expect(d.items).toHaveLength(3);
    expect(d.items[0]?.name).toBe("Tool X");
    expect(d.items[0]?.kind).toBe("tool");
    expect(d.items[0]?.section).toBe("ツール・サービス");
    expect(d.items[2]?.kind).toBe("article");
  });

  test("parses the curated variant with 要点 sections and variant categories", () => {
    const outcome = parseOutlineDocument(
      doc("p2", "Google ニュース おすすめ 抽出 (2026-11-01 取得分)", CURATED_PARENT),
      [],
    );
    expect(outcome.kind).toBe("digest");
    if (outcome.kind !== "digest") return;
    const d = outcome.digest;
    expect(d.feed).toBe("google-news");
    expect(d.topics).toHaveLength(2);
    const [a, b] = d.topics;
    expect(a?.category).toBe("導入検討");
    expect(a?.summary).toBe("要点の箇条書きです");
    expect(a?.triage).toBeUndefined();
    expect(a?.sources?.[0]?.url).toBe("https://example.com/a");
    expect(b?.category).toBe("新しい知識");
    expect(b?.triage).toEqual({ interest: 4 });
  });
});

describe("parseOutlineDocument — foryou-raw", () => {
  const FORYOU = `Google ニュース おすすめ 抽出 (2026-12-14 時点の 2 件)

## 1〜2 件目

### 直接効く（セキュリティ）

- [x] #3 #7 [Checked Title](https://a.example.com) (Source A) — a note
- [ ] #4 [Unchecked Title](https://b.example.com)

## 管理データ

* 次回の起点 (crawl-until): 2026-12-14T00:50:00Z
`;

  test("parses numbered items and marks checked ones", () => {
    const outcome = parseOutlineDocument(
      doc("f1", "Google ニュース おすすめ 抽出 (2026-12-14 時点の 2 件)", FORYOU),
      [],
    );
    expect(outcome.kind).toBe("digest");
    if (outcome.kind !== "digest") return;
    expect(outcome.digest.feed).toBe("google-foryou");
    expect(outcome.digest.topics).toHaveLength(2);
    const [checked, unchecked] = outcome.digest.topics;
    expect(checked?.topic_key).toBe("n3");
    expect(checked?.heading).toBe("Checked Title");
    expect(checked?.category).toBe("対応検討");
    expect(checked?.triage).toEqual({ interest: 4 });
    expect(checked?.summary).toBe("a note");
    expect(unchecked?.triage).toBeUndefined();
    expect(outcome.digest.next_since).toBe("2026-12-14T00:50:00Z");
  });
});

describe("parseOutlineDocument — x-digest", () => {
  const XD = `X ダイジェスト 2026-12-08

## First Topic（関連 約2件）

- point one https://x.com/a/1
- point two

## Second Topic（関連 約1件）

- only point
`;

  test("parses h2 topics and extracts urls as sources", () => {
    const outcome = parseOutlineDocument(doc("x1", "X ダイジェスト 2026-12-08", XD), []);
    expect(outcome.kind).toBe("digest");
    if (outcome.kind !== "digest") return;
    expect(outcome.digest.feed).toBe("x-digest");
    expect(outcome.digest.topics).toHaveLength(2);
    expect(outcome.digest.topics[0]?.heading).toBe("First Topic");
    expect(outcome.digest.topics[0]?.category).toBe("新しい知識");
    expect(outcome.digest.topics[0]?.sources?.[0]?.url).toBe("https://x.com/a/1");
  });
});

describe("parseOutlineDocument — x-weekly", () => {
  const XW = `X おすすめ 抽出 週次

## 横断まとめ

### 確かめたいこと

1. Verify this thing: details here https://x.com/a
2. Other item (バッチ2): batch detail

### 試せること

1. Try this: https://b.example.com
`;

  test("parses numbered items under 横断まとめ only", () => {
    const outcome = parseOutlineDocument(doc("xw1", "X おすすめ 抽出 週次", XW), []);
    expect(outcome.kind).toBe("digest");
    if (outcome.kind !== "digest") return;
    expect(outcome.digest.topics).toHaveLength(3);
    expect(outcome.digest.topics[0]?.category).toBe("対応検討");
    expect(outcome.digest.topics[2]?.category).toBe("導入検討");
    expect(outcome.digest.topics[0]?.heading).toBe("Verify this thing");
  });
});

describe("parseOutlineDocument — weekly batch children", () => {
  const WEEKLY_CHILD = `### 拾ったもの

#### [Picked Item](https://a.example.com)

* a summary bullet
- [x] 良い
- [ ] 要らない

### 拾わなかったもの

- [ ] [Rejected Item](https://b.example.com)
- [x] [Missed Item](https://c.example.com)
`;

  test("merges weekly-items children of an unrecognized parent", () => {
    const outcome = parseOutlineDocument(
      doc("w1", "2026-11-01 回", "週次レビューの親文書\nテキストのみ"),
      [doc("w1c", "バッチ 1", WEEKLY_CHILD)],
    );
    expect(outcome.kind).toBe("digest");
    if (outcome.kind !== "digest") return;
    const headings = outcome.digest.topics.map((t) => t.heading);
    expect(headings).toContain("Picked Item");
    expect(headings).toContain("Missed Item");
    expect(headings).not.toContain("Rejected Item");
    const picked = outcome.digest.topics.find((t) => t.heading === "Picked Item");
    expect(picked?.triage).toEqual({ interest: 4 });
    const missed = outcome.digest.topics.find((t) => t.heading === "Missed Item");
    expect(missed?.triage).toEqual({ interest: 4 });
    expect(outcome.digest.items.map((i) => i.name)).toEqual(["Rejected Item"]);
    expect(outcome.digest.items[0]?.section).toBe("拾わなかったもの");
  });

  test("skips documents that match no format", () => {
    const outcome = parseOutlineDocument(doc("s1", "雑多な文書", "ただのテキスト"), []);
    expect(outcome.kind).toBe("skip");
  });
});
