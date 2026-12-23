import { createHash } from "node:crypto";
import { mdToText } from "./markdown.ts";
import {
  CATEGORY_VALUES,
  type Category,
  type MarkdownDigestInput,
  type ItemInput,
  type Kind,
  type Period,
  type MarkdownTopicInput,
  type TopicSource,
  type TopicTriageInput,
} from "./schema.ts";

export type OutlineDocRef = {
  id: string;
  title: string;
  text: string;
  updatedAt?: string | undefined;
};

export type ParsedDigest = Omit<MarkdownDigestInput, "id" | "source" | "outline_doc_id"> & {
  outline_doc_id: string;
  // The 管理データ "次回の起点" crawl cursor, when the doc carries one. The
  // publish pipeline stores it as the feed's cursor setting.
  next_since?: string | undefined;
};

export type ParseOutcome =
  | { kind: "digest"; digest: ParsedDigest }
  | { kind: "skip"; reason: string };

type Format = "standard" | "foryou-raw" | "x-digest" | "x-weekly" | "weekly-items";

const CATEGORY_RE = /対応検討|導入検討|導入を検討|新しい知識|知識として持っておく/;
const TRIAGE_LABELS = ["良い", "知ってる", "タスクにする"] as const;
type TriageLabel = (typeof TRIAGE_LABELS)[number];

function asCategory(value: string | null): Category | null {
  if (value === null) return null;
  return CATEGORY_VALUES.find((c) => c === value) ?? null;
}

// Digest docs spell the same three buckets a few ways (e.g. the curated
// Google ニュース variant uses すぐ導入を検討する / 知識として持っておく);
// fold every variant onto the canonical category values.
function canonicalCategory(raw: string): Category | null {
  if (raw.includes("対応検討")) return "対応検討";
  if (raw.includes("導入")) return "導入検討";
  if (raw.includes("知識")) return "新しい知識";
  return null;
}

function triageLabel(value: string | undefined): TriageLabel | null {
  if (value === "良い" || value === "知ってる" || value === "タスクにする") return value;
  return null;
}

// Old Outline checkboxes mapped onto the 1-5 interest scale: 良い is the
// strongest positive verdict (4, leaving 5 for explicit top ratings),
// 知ってる is acknowledged-but-no-action (2), 要らない is the reject mark (1).
function standardTriage(
  marks: Partial<Record<TriageLabel, boolean>>,
): TopicTriageInput | undefined {
  const out: TopicTriageInput = {};
  if (marks["タスクにする"]) out.task_flag = true;
  if (marks["良い"]) out.interest = 4;
  else if (marks["知ってる"]) out.interest = 2;
  return out.interest !== undefined || out.task_flag ? out : undefined;
}

function detectKind(url: string | undefined): Kind {
  if (!url) return "other";
  if (/x\.com|twitter\.com|threads\.net/.test(url)) return "post";
  if (/github\.com/.test(url)) return "repo";
  return "article";
}

function kindFromSection(section: string): Kind {
  if (/github|repo/i.test(section)) return "repo";
  if (/ツール|サービス|アプリ/.test(section)) return "tool";
  if (/記事|ニュース/.test(section)) return "article";
  return "other";
}

function topicKeyFor(heading: string, salt = ""): string {
  return `h_${createHash("sha256").update(`${salt}${heading}`).digest("hex").slice(0, 16)}`;
}

export function detectFormat(text: string): Format | null {
  if (/^#{2,3}\s*拾ったもの|^#{2,3}\s*拾わなかったもの/m.test(text)) return "weekly-items";
  if (/^##\s*横断まとめ/m.test(text)) return "x-weekly";
  if (/^##\s*\d+〜\d+\s*件目/m.test(text)) return "foryou-raw";
  if (/^##\s*.+（関連 約\d+件）/m.test(text)) return "x-digest";
  if (
    new RegExp(`^##\\s*[^\\n]*(?:${CATEGORY_RE.source})`, "m").test(text) ||
    /^##\s*🗂️\s*見かけたもの/m.test(text) ||
    /^##\s*⚙️\s*管理データ/m.test(text)
  ) {
    return "standard";
  }
  return null;
}

const FEED_TITLE_PATTERNS: [RegExp, string][] = [
  [/^X ダイジェスト/, "x-digest"],
  [/^X おすすめ 抽出/, "x-osusume"],
  [/Google ニュース おすすめ 抽出 \(.*時点の/, "google-foryou"],
  [/Google ニュース おすすめ 抽出/, "google-news"],
  [/Discover 抽出/, "discover"],
  [/はてブ 人気 テクノロジー 抽出/, "hatebu-tech"],
  [/GitHub Trending 抽出/, "github-trending"],
];

function detectFeed(title: string, text: string, children: OutlineDocRef[]): string {
  for (const [re, feed] of FEED_TITLE_PATTERNS) {
    if (re.test(title)) return feed;
  }
  for (const child of children) {
    const m = child.title.match(/^見かけたもの \(([^\s)]+)/);
    if (m?.[1]) return m[1];
  }
  if (/Google Discover/.test(text)) return "discover";
  if (/X おすすめ/.test(text)) return "x-osusume";
  if (/Google ニュース/.test(text)) return "google-news";
  return "unknown";
}

function extractPeriod(title: string): Period | undefined {
  const pad = (y: string, m: string, d: string) =>
    `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  let m = title.match(/(\d{4})-(\d{2})-(\d{2})\s*〜\s*(\d{4})-(\d{2})-(\d{2})/);
  if (m) {
    const start = pad(m[1]!, m[2]!, m[3]!);
    const end = pad(m[4]!, m[5]!, m[6]!);
    return { label: `${start} 〜 ${end}`, start, end };
  }
  m = title.match(/(\d{4})-(\d{2})-(\d{2})\s*〜\s*(\d{2})-(\d{2})/);
  if (m) {
    const start = pad(m[1]!, m[2]!, m[3]!);
    const sm = Number(m[2]);
    const sd = Number(m[3]);
    const em = Number(m[4]);
    const ed = Number(m[5]);
    const endYear = em * 100 + ed < sm * 100 + sd ? Number(m[1]) + 1 : Number(m[1]);
    const end = `${endYear}-${String(em).padStart(2, "0")}-${String(ed).padStart(2, "0")}`;
    return { label: `${start} 〜 ${end}`, start, end };
  }
  m = title.match(/(\d{4})-(\d{2})-(\d{2})[^\d]{0,12}(\d{2})-(\d{2})\s*〜\s*(\d{2})-(\d{2})/);
  if (m) {
    const year = m[1]!;
    const start = `${year}-${m[4]}-${m[5]}`;
    const em = Number(m[6]);
    const ed = Number(m[7]);
    const sm = Number(m[4]);
    const sd = Number(m[5]);
    const endYear = em * 100 + ed < sm * 100 + sd ? Number(year) + 1 : Number(year);
    const end = `${endYear}-${String(em).padStart(2, "0")}-${String(ed).padStart(2, "0")}`;
    return { label: `${start} 〜 ${end}`, start, end };
  }
  m = title.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (m) {
    const d = pad(m[1]!, m[2]!, m[3]!);
    return { label: d, start: d, end: d };
  }
  m = title.match(/(\d{4})-(\d{2})(?!-\d)/);
  if (m) {
    const y = m[1]!;
    const mo = Number(m[2]);
    const last = new Date(Date.UTC(Number(y), mo, 0)).getUTCDate();
    const start = `${y}-${String(mo).padStart(2, "0")}-01`;
    const end = `${y}-${String(mo).padStart(2, "0")}-${String(last).padStart(2, "0")}`;
    return { label: `${y}-${String(mo).padStart(2, "0")}`, start, end };
  }
  return undefined;
}

function extractNextSince(text: string): string | undefined {
  const meta = text.split(/^##\s*[^\n]*管理データ[^\n]*$/m).pop() ?? text;
  return meta.match(/次回の起点[^\n:：]*[:：]\s*(\S+)/)?.[1];
}

function extractMarkdownLinks(text: string): { title: string; url: string }[] {
  const out: { title: string; url: string }[] = [];
  const re = /\[([^\]]*)\]\(([^)\s]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    out.push({ title: m[1] ?? "", url: m[2] ?? "" });
  }
  return out;
}

function sourcesFromSection(sectionText: string): TopicSource[] {
  return extractMarkdownLinks(sectionText).map((l) => ({
    title: l.title || l.url,
    url: l.url,
    kind: detectKind(l.url),
  }));
}

// Splits a standard-format topic body into the 概要 (summary) and 出典
// (sources) H4 sections; everything else stays in body_md verbatim.
function splitTopicBody(body: string): { summary: string | null; sources: TopicSource[] } {
  const lines = body.split("\n");
  let summary: string | null = null;
  let sources: TopicSource[] = [];
  let mode: "none" | "summary" | "sources" = "none";
  const summaryLines: string[] = [];
  const sourceLines: string[] = [];
  for (const line of lines) {
    const h4 = line.match(/^####\s+(.+)$/);
    if (h4) {
      const head = h4[1] ?? "";
      if (/概要|要点/.test(head)) mode = "summary";
      else if (/出典/.test(head)) mode = "sources";
      else mode = "none";
      continue;
    }
    if (mode === "summary") summaryLines.push(line);
    else if (mode === "sources") sourceLines.push(line);
  }
  const summaryText = mdToText(summaryLines.join("\n"));
  if (summaryText) summary = summaryText;
  sources = sourcesFromSection(sourceLines.join("\n"));
  return { summary, sources };
}

function parseStandard(text: string): { topics: MarkdownTopicInput[] } {
  const topics: MarkdownTopicInput[] = [];
  let category: Category | null = null;
  let skipSection = false;
  let current: {
    heading: string;
    category: Category | null;
    marks: Partial<Record<TriageLabel, boolean>>;
    body: string[];
  } | null = null;

  const flush = () => {
    if (!current) return;
    const body = current.body.join("\n").trim();
    // A "→ kaneo <project>#<n>" line is the user's record that a task was
    // already filed; treat it as task_flag even if the checkbox is unticked.
    if (/^→\s*kaneo\s+\S+#\d+/m.test(body)) current.marks["タスクにする"] = true;
    const { summary, sources } = splitTopicBody(body);
    const topic: MarkdownTopicInput = {
      topic_key: topicKeyFor(current.heading),
      heading: current.heading,
      category: current.category,
      summary,
      body_md: body || null,
      sources,
    };
    const triage = standardTriage(current.marks);
    if (triage) topic.triage = triage;
    topics.push(topic);
    current = null;
  };

  for (const line of text.split("\n")) {
    const h2 = line.match(/^##\s+(.+)$/);
    if (h2) {
      flush();
      const head = h2[1] ?? "";
      const cat = head.match(CATEGORY_RE);
      category = cat ? canonicalCategory(cat[0]!) : null;
      skipSection = /見かけたもの|管理データ/.test(head);
      continue;
    }
    const h3 = line.match(/^###\s+(.+)$/);
    if (h3) {
      flush();
      if (skipSection) continue;
      current = { heading: (h3[1] ?? "").trim(), category, marks: {}, body: [] };
      continue;
    }
    if (!current || skipSection) continue;
    const check = line.match(/^-\s*\[( |x|X)\]\s*(良い|知ってる|タスクにする)\s*$/);
    if (check) {
      const label = triageLabel(check[2]);
      if (label) current.marks[label] = check[1] !== " ";
      continue;
    }
    current.body.push(line);
  }
  flush();
  return { topics };
}

const FORYOU_CATEGORY: [RegExp, string][] = [
  [/直接効く|セキュリティ/, "対応検討"],
  [/参考/, "新しい知識"],
];

function parseForyouRaw(text: string): { topics: MarkdownTopicInput[]; skippedLines: number } {
  const topics: MarkdownTopicInput[] = [];
  let category: string | null = null;
  let inBatches = false;
  let skippedLines = 0;
  const itemRe =
    /^-\s*\[( |x|X)\]\s*((?:#\d+\s*)+)\s*\[([^\]]+)\]\(([^)\s]+)\)\s*(?:\(([^)]*)\))?\s*(?:—\s*(.*))?\s*$/;

  for (const line of text.split("\n")) {
    if (/^##\s*\d+〜\d+\s*件目/.test(line)) {
      inBatches = true;
      continue;
    }
    if (!inBatches) continue;
    const h3 = line.match(/^###\s+(.+)$/);
    if (h3) {
      const head = h3[1] ?? "";
      category = FORYOU_CATEGORY.find(([re]) => re.test(head))?.[1] ?? null;
      continue;
    }
    const m = line.match(itemRe);
    if (m) {
      const nums = m[2] ?? "";
      const firstNum = nums.match(/#(\d+)/)?.[1] ?? "";
      const title = (m[3] ?? "").trim();
      const url = m[4] ?? "";
      const sourceName = (m[5] ?? "").trim();
      const note = (m[6] ?? "").trim();
      const topic: MarkdownTopicInput = {
        topic_key: `n${firstNum || topics.length}`,
        heading: title,
        category: asCategory(category),
        summary: note ? mdToText(note) : null,
        body_md: line.trim(),
        sources: [{ title: sourceName || title, url, kind: "article" }],
      };
      if (m[1] !== " ") topic.triage = { interest: 4 };
      topics.push(topic);
      continue;
    }
    if (/^-\s*\[/.test(line) || /^###\s/.test(line)) skippedLines += 1;
  }
  return { topics, skippedLines };
}

function parseXDigest(text: string): { topics: MarkdownTopicInput[] } {
  const topics: MarkdownTopicInput[] = [];
  let current: { heading: string; lines: string[] } | null = null;

  const flush = () => {
    if (!current) return;
    const body = current.lines.join("\n").trim();
    const urls = [...new Set(body.match(/https?:\/\/[^\s)、」]+/g) ?? [])];
    const firstBullet = current.lines.find((l) => /^\s*[*-]\s/.test(l));
    const summary = firstBullet
      ? mdToText(firstBullet.replace(/^\s*[*-]\s*/, "")).slice(0, 200)
      : null;
    const bulletText = firstBullet ? mdToText(firstBullet) : "";
    topics.push({
      topic_key: topicKeyFor(current.heading, "xd-"),
      heading: current.heading,
      category: "新しい知識",
      summary: summary || null,
      body_md: body || null,
      sources: urls.map((url) => ({
        title: bulletText.slice(0, 80) || url,
        url,
        kind: detectKind(url),
      })),
    });
    current = null;
  };

  for (const line of text.split("\n")) {
    const h2 = line.match(/^##\s+(.+?)(?:（関連 約\d+件）)?\s*$/);
    if (h2 && /（関連 約\d+件）/.test(line)) {
      flush();
      current = { heading: (h2[1] ?? "").trim(), lines: [] };
      continue;
    }
    if (/^##\s/.test(line)) {
      flush();
      continue;
    }
    if (current) current.lines.push(line);
  }
  flush();
  return { topics };
}

const XWEEKLY_CATEGORY: [RegExp, string][] = [
  [/確かめたい/, "対応検討"],
  [/試せる/, "導入検討"],
  [/情報/, "新しい知識"],
];

function parseXWeeklyItem(line: string): { title: string; detail: string } | null {
  const m = line.match(/^\s*\d+\.\s+(.+)$/);
  if (!m) return null;
  const text = (m[1] ?? "").trim();
  const batchIdx = text.indexOf(" (バッチ");
  if (batchIdx >= 0) {
    const closeIdx = text.indexOf("):", batchIdx);
    if (closeIdx > batchIdx) {
      return {
        title: text.slice(0, batchIdx).trim(),
        detail: text.slice(closeIdx + 2).trim(),
      };
    }
  }
  const colonIdx = text.indexOf(": ");
  if (colonIdx > 0) {
    return { title: text.slice(0, colonIdx).trim(), detail: text.slice(colonIdx + 2).trim() };
  }
  return { title: text, detail: "" };
}

function parseXWeekly(text: string): { topics: MarkdownTopicInput[] } {
  const topics: MarkdownTopicInput[] = [];
  let inSummary = false;
  let section = "";
  let sectionIdx = -1;

  for (const line of text.split("\n")) {
    if (/^##\s+横断まとめ/.test(line)) {
      inSummary = true;
      continue;
    }
    if (/^##\s/.test(line)) {
      inSummary = false;
      continue;
    }
    if (!inSummary) continue;
    const h3 = line.match(/^###\s+(.+)$/);
    if (h3) {
      section = (h3[1] ?? "").trim();
      sectionIdx += 1;
      continue;
    }
    const item = parseXWeeklyItem(line);
    if (!item || !item.title) continue;
    const category = XWEEKLY_CATEGORY.find(([re]) => re.test(section))?.[1] ?? null;
    const urls = [
      ...new Set((item.detail + " " + item.title).match(/https?:\/\/[^\s)、」]+/g) ?? []),
    ];
    topics.push({
      topic_key: `xw-s${sectionIdx}-n${topics.length}`,
      heading: item.title,
      category: asCategory(category),
      summary: item.detail ? mdToText(item.detail).slice(0, 300) : null,
      body_md: line.trim(),
      sources: urls.map((url) => ({ title: item.title.slice(0, 80), url, kind: detectKind(url) })),
    });
  }
  return { topics };
}

type WeeklyAccum = {
  topics: MarkdownTopicInput[];
  items: ItemInput[];
};

function parseWeeklyItems(text: string): WeeklyAccum {
  const acc: WeeklyAccum = { topics: [], items: [] };
  let mode: "none" | "picked" | "rejected" = "none";
  let current: {
    heading: string;
    url: string;
    body: string[];
    good: boolean;
    bad: boolean;
  } | null = null;

  const flushPicked = () => {
    if (!current) return;
    const body = current.body.join("\n").trim();
    const summary = body
      ? mdToText(body.split("\n").find((l) => /^\s*\*\s/.test(l)) ?? body).slice(0, 200)
      : null;
    const topic: MarkdownTopicInput = {
      topic_key: topicKeyFor(current.heading, "wk-"),
      heading: current.heading,
      category: null,
      summary,
      body_md: body || null,
      sources: [
        { title: current.heading.slice(0, 80), url: current.url, kind: detectKind(current.url) },
      ],
    };
    if (current.bad) topic.triage = { interest: 1 };
    else if (current.good) topic.triage = { interest: 4 };
    acc.topics.push(topic);
    current = null;
  };

  for (const line of text.split("\n")) {
    const h3 = line.match(/^###\s+(.+)$/);
    if (h3) {
      flushPicked();
      const head = (h3[1] ?? "").trim();
      if (/拾ったもの/.test(head)) mode = "picked";
      else if (/拾わなかったもの/.test(head)) mode = "rejected";
      else mode = "none";
      continue;
    }
    if (/^##\s/.test(line)) {
      flushPicked();
      mode = "none";
      continue;
    }
    if (mode === "picked") {
      const h4 = line.match(/^####\s+\[([^\]]+)\]\(([^)\s]+)\)/);
      if (h4) {
        flushPicked();
        current = {
          heading: (h4[1] ?? "").trim(),
          url: h4[2] ?? "",
          body: [],
          good: false,
          bad: false,
        };
        continue;
      }
      if (current) {
        const check = line.match(/^-\s*\[( |x|X)\]\s*(良い|要らない)\s*$/);
        if (check) {
          if (check[2] === "良い") current.good = check[1] !== " ";
          else current.bad = check[1] !== " ";
          continue;
        }
        current.body.push(line);
      }
      continue;
    }
    if (mode === "rejected") {
      const m = line.match(/^-\s*\[( |x|X)\]\s*\[([^\]]+)\]\(([^)\s]+)\)/);
      if (m) {
        const title = (m[2] ?? "").trim();
        const url = m[3] ?? "";
        if (m[1] !== " ") {
          // Marked as "should have been picked": promote to a topic.
          acc.topics.push({
            topic_key: topicKeyFor(title, "wk-miss-"),
            heading: title,
            category: null,
            summary: null,
            body_md: null,
            sources: [{ title: title.slice(0, 80), url, kind: detectKind(url) }],
            triage: { interest: 4 },
          });
        } else {
          acc.items.push({
            name: title,
            url,
            description: null,
            kind: detectKind(url),
            section: "拾わなかったもの",
          });
        }
        continue;
      }
    }
  }
  flushPicked();
  return acc;
}

function cleanSectionName(heading: string): string {
  return heading.replace(/^[^\p{L}\p{N}]+/u, "").trim();
}

function parseItemsMarkdown(text: string): ItemInput[] {
  const items: ItemInput[] = [];
  let section: string | null = null;
  let kind: Kind = "other";
  // The first table row after a ### heading is the header; blank lines and
  // paragraphs between the heading and the table do not cancel that.
  let expectHeader = false;

  for (const line of text.split("\n")) {
    const h3 = line.match(/^###\s+(.+)$/);
    if (h3) {
      section = cleanSectionName(h3[1] ?? "");
      kind = kindFromSection(section);
      expectHeader = true;
      continue;
    }
    if (!line.trim().startsWith("|")) continue;
    const cells = line
      .split("|")
      .slice(1, -1)
      .map((c) => c.trim());
    if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
    if (expectHeader) {
      expectHeader = false;
      continue;
    }
    const nameCell = cells[0] ?? "";
    const descCell = cells[1] ?? "";
    const link = nameCell.match(/\[([^\]]*)\]\(([^)\s]+)\)/);
    const name = mdToText(link ? (link[1] ?? "") : nameCell);
    if (!name) continue;
    items.push({
      name,
      url: link?.[2] || undefined,
      description: descCell ? mdToText(descCell) || null : null,
      kind,
      section: section ?? undefined,
    });
  }
  return items;
}

export function parseOutlineDocument(
  parent: OutlineDocRef,
  children: OutlineDocRef[],
): ParseOutcome {
  const format = detectFormat(parent.text);

  if (format === "standard") {
    const { topics } = parseStandard(parent.text);
    const itemsChildren = children.filter((ch) => ch.title.startsWith("見かけたもの"));
    const items = itemsChildren.flatMap((ch) => parseItemsMarkdown(ch.text));
    const digest: ParsedDigest = {
      outline_doc_id: parent.id,
      feed: detectFeed(parent.title, parent.text, children),
      title: parent.title,
      period: extractPeriod(parent.title),
      generated_at: parent.updatedAt,
      next_since: extractNextSince(parent.text),
      topics,
      items,
    };
    return { kind: "digest", digest };
  }

  if (format === "foryou-raw") {
    const { topics } = parseForyouRaw(parent.text);
    return {
      kind: "digest",
      digest: {
        outline_doc_id: parent.id,
        feed: detectFeed(parent.title, parent.text, children),
        title: parent.title,
        period: extractPeriod(parent.title),
        generated_at: parent.updatedAt,
        next_since: extractNextSince(parent.text),
        topics,
        items: [],
      },
    };
  }

  if (format === "x-digest") {
    const { topics } = parseXDigest(parent.text);
    return {
      kind: "digest",
      digest: {
        outline_doc_id: parent.id,
        feed: detectFeed(parent.title, parent.text, children),
        title: parent.title,
        period: extractPeriod(parent.title),
        generated_at: parent.updatedAt,
        next_since: extractNextSince(parent.text),
        topics,
        items: [],
      },
    };
  }

  if (format === "x-weekly") {
    const { topics } = parseXWeekly(parent.text);
    return {
      kind: "digest",
      digest: {
        outline_doc_id: parent.id,
        feed: detectFeed(parent.title, parent.text, children),
        title: parent.title,
        period: extractPeriod(parent.title),
        generated_at: parent.updatedAt,
        next_since: extractNextSince(parent.text),
        topics,
        items: [],
      },
    };
  }

  // Parent itself is not a digest; its children may be weekly-items batches
  // (e.g. the "YYYY-MM-DD 回" review docs). Merge them into one document.
  const weeklyChildren = children
    .map((ch) => ({ ch, parsed: parseWeeklyItems(ch.text) }))
    .filter(({ parsed }) => parsed.topics.length > 0 || parsed.items.length > 0)
    .sort((a, b) => batchOrder(a.ch) - batchOrder(b.ch));
  if (weeklyChildren.length > 0) {
    const topics: MarkdownTopicInput[] = [];
    const items: ItemInput[] = [];
    const usedKeys = new Set<string>();
    for (const { parsed } of weeklyChildren) {
      for (const t of parsed.topics) {
        let key = t.topic_key;
        let n = 2;
        while (usedKeys.has(key)) {
          key = `${t.topic_key}-${n}`;
          n += 1;
        }
        usedKeys.add(key);
        topics.push({ ...t, topic_key: key });
      }
      items.push(...parsed.items);
    }
    return {
      kind: "digest",
      digest: {
        outline_doc_id: parent.id,
        feed: detectFeed(parent.title, parent.text, children),
        title: parent.title,
        period: extractPeriod(parent.title),
        generated_at: parent.updatedAt,
        next_since: extractNextSince(parent.text),
        topics,
        items,
      },
    };
  }

  return { kind: "skip", reason: `unrecognized format (title: ${parent.title})` };
}

function batchOrder(doc: OutlineDocRef): number {
  const m = doc.text.match(/^##\s*(\d+)/m) ?? doc.title.match(/(\d+)/);
  return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
}
