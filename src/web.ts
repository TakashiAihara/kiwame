import { escapeHtml, safeHref } from "./html.ts";
import { renderMarkdown } from "./markdown.ts";
import type { DocumentDetail, DocumentListItem, ItemRow, SearchHit, TopicDetail } from "./store.ts";

type TopicView = DocumentDetail["topics"][number];

const FEED_LABELS: Record<string, string> = {
  "x-osusume": "X おすすめ",
  "x-digest": "X ダイジェスト",
  "google-foryou": "Google おすすめ",
  "google-news": "Google ニュース",
  "hatebu-tech": "はてブ",
  "github-trending": "GitHub Trending",
  discover: "Discover",
};

export function feedLabel(feed: string): string {
  return FEED_LABELS[feed] ?? feed;
}

function layout(title: string, body: string): string {
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} — kiwame</title>
<script src="/static/htmx.min.js" defer></script>
<link rel="stylesheet" href="/static/app.css">
</head>
<body>
<header class="site-header">
  <a class="brand" href="/">kiwame</a>
  <form class="header-search" action="/search" method="get" role="search">
    <input type="search" name="q" placeholder="話題・項目を検索" aria-label="検索">
  </form>
</header>
<main class="container">
${body}
</main>
</body>
</html>`;
}

function periodText(doc: {
  period_label: string | null;
  period_start: string | null;
  period_end: string | null;
}): string {
  if (doc.period_label) return doc.period_label;
  if (doc.period_start && doc.period_end) return `${doc.period_start} 〜 ${doc.period_end}`;
  return doc.period_end ?? doc.period_start ?? "";
}

// ---- digest list ----

export type ListView = {
  documents: DocumentListItem[];
  total: number;
  limit: number;
  offset: number;
  feeds: string[];
  feed: string;
  untriaged: boolean;
};

export function renderListInner(view: ListView): string {
  const { documents, total, limit, offset } = view;
  const rows = documents
    .map(
      (d) => `<tr>
  <td class="period">${escapeHtml(periodText(d))}</td>
  <td><span class="feed">${escapeHtml(feedLabel(d.feed))}</span></td>
  <td><a href="/digest/${encodeURIComponent(d.id)}">${escapeHtml(d.title)}</a></td>
  <td class="num">${d.topic_count}</td>
  <td class="num${d.untriaged_count > 0 ? " untriaged" : ""}">${d.untriaged_count}</td>
</tr>`,
    )
    .join("\n");
  const from = total === 0 ? 0 : offset + 1;
  const to = Math.min(offset + documents.length, total);
  const prevOffset = Math.max(0, offset - limit);
  const nextOffset = offset + limit;
  return `<table class="digest-table">
<thead><tr><th>期間</th><th>feed</th><th>タイトル</th><th class="num">話題</th><th class="num">未仕分け</th></tr></thead>
<tbody>
${rows || `<tr><td colspan="5" class="empty">ダイジェストがありません</td></tr>`}
</tbody>
</table>
<div class="list-footer">
  <span class="list-count">${from}–${to} / ${total} 件</span>
  <span class="pager">
    <button type="button" hx-get="/api/v1/digests" hx-include="#digest-filters" hx-vals='{"offset":0}' hx-target="#digest-list" hx-swap="innerHTML" ${offset === 0 ? "disabled" : ""}>« 最初</button>
    <button type="button" hx-get="/api/v1/digests" hx-include="#digest-filters" hx-vals='{"offset":${prevOffset}}' hx-target="#digest-list" hx-swap="innerHTML" ${offset === 0 ? "disabled" : ""}>‹ 前へ</button>
    <button type="button" hx-get="/api/v1/digests" hx-include="#digest-filters" hx-vals='{"offset":${nextOffset}}' hx-target="#digest-list" hx-swap="innerHTML" ${nextOffset >= total ? "disabled" : ""}>次へ ›</button>
  </span>
</div>`;
}

export function renderListPage(view: ListView): string {
  const feedOptions = view.feeds
    .map(
      (f) =>
        `<option value="${escapeHtml(f)}"${f === view.feed ? " selected" : ""}>${escapeHtml(feedLabel(f))}</option>`,
    )
    .join("");
  const body = `<div class="page-head">
  <h1>ダイジェスト</h1>
  <form id="digest-filters" class="filters" hx-get="/api/v1/digests" hx-trigger="change" hx-target="#digest-list" hx-swap="innerHTML">
    <label>feed
      <select name="feed">
        <option value="">すべて</option>
        ${feedOptions}
      </select>
    </label>
    <label class="check">
      <input type="checkbox" name="untriaged" value="1"${view.untriaged ? " checked" : ""}>
      未仕分けあり
    </label>
  </form>
</div>
<div id="digest-list">
${renderListInner(view)}
</div>`;
  return layout("ダイジェスト一覧", body);
}

// ---- digest detail ----

function renderSourceList(sources: TopicView["sources"]): string {
  if (sources.length === 0) return "";
  const items = sources
    .map((s) => {
      const url = safeHref(s.url);
      const label = escapeHtml(s.title || s.url || "");
      const link = url
        ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${label}</a>`
        : label;
      return `<li>${link}${s.kind ? ` <span class="kind">${escapeHtml(s.kind)}</span>` : ""}</li>`;
    })
    .join("\n");
  return `<ul class="sources">${items}</ul>`;
}

function triageState(t: TopicView | TopicDetail): {
  interest: number | null;
  task: boolean;
  read: boolean;
  comment: string;
  tags: string[];
} {
  return {
    interest: t.triage?.interest ?? null,
    task: (t.triage?.task_flag ?? 0) !== 0,
    read: t.triage?.read_at != null,
    comment: t.triage?.comment ?? "",
    tags: t.tags,
  };
}

// The triage controls for one topic. Returned both inside the detail page and
// as the swap fragment for htmx mutations (hx-swap="outerHTML" on #triage-N).
export function renderTriage(t: TopicView | TopicDetail): string {
  const s = triageState(t);
  const id = t.id;
  const stars = [1, 2, 3, 4, 5]
    .map(
      (i) =>
        `<button type="button" class="star${s.interest !== null && i <= s.interest ? " on" : ""}" hx-patch="/api/v1/topics/${id}/triage" hx-vals='{"interest":${i}}' hx-target="#triage-${id}" hx-swap="outerHTML" title="関心度 ${i}">★</button>`,
    )
    .join("");
  const clear =
    s.interest !== null
      ? `<button type="button" class="star-clear" hx-patch="/api/v1/topics/${id}/triage" hx-vals='{"interest":""}' hx-target="#triage-${id}" hx-swap="outerHTML" title="未評価に戻す">×</button>`
      : "";
  const taskBtn = s.task
    ? `<button type="button" class="triage-btn on" hx-patch="/api/v1/topics/${id}/triage" hx-vals='{"task_flag":false}' hx-target="#triage-${id}" hx-swap="outerHTML">✓ タスク</button>`
    : `<button type="button" class="triage-btn" hx-patch="/api/v1/topics/${id}/triage" hx-vals='{"task_flag":true}' hx-target="#triage-${id}" hx-swap="outerHTML">タスクにする</button>`;
  const readBtn = s.read
    ? `<button type="button" class="triage-btn on" hx-patch="/api/v1/topics/${id}/triage" hx-vals='{"read":false}' hx-target="#triage-${id}" hx-swap="outerHTML">既読</button>`
    : `<button type="button" class="triage-btn" hx-patch="/api/v1/topics/${id}/triage" hx-vals='{"read":true}' hx-target="#triage-${id}" hx-swap="outerHTML">未読</button>`;
  return `<div id="triage-${id}" class="triage">
  <div class="triage-row">
    <span class="triage-label">関心度</span>
    <span class="stars">${stars}${clear}</span>
    ${taskBtn}
    ${readBtn}
  </div>
  <div class="triage-row">
    <form class="inline-form" hx-patch="/api/v1/topics/${id}/triage" hx-target="#triage-${id}" hx-swap="outerHTML">
      <input type="text" name="comment" placeholder="コメント" value="${escapeHtml(s.comment)}">
      <button type="submit">コメント保存</button>
    </form>
    <form class="inline-form" hx-put="/api/v1/topics/${id}/tags" hx-target="#triage-${id}" hx-swap="outerHTML">
      <input type="text" name="tags" placeholder="タグ (カンマ区切り)" value="${escapeHtml(s.tags.join(", "))}">
      <button type="submit">タグ保存</button>
    </form>
  </div>
</div>`;
}

function categoryClass(category: string | null): string {
  if (category === "対応検討") return "cat-correspond";
  if (category === "導入検討") return "cat-adopt";
  if (category === "新しい知識") return "cat-knowledge";
  return "cat-none";
}

export function renderTopic(t: TopicView): string {
  const tags = t.tags.length
    ? `<span class="tags">${t.tags.map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join("")}</span>`
    : "";
  const cat = t.category
    ? `<span class="cat ${categoryClass(t.category)}">${escapeHtml(t.category)}</span>`
    : "";
  const summary = t.summary ? `<p class="summary">${escapeHtml(t.summary)}</p>` : "";
  const body = t.body_md
    ? `<details class="topic-body"><summary>詳細</summary><div class="md">${renderMarkdown(t.body_md)}</div></details>`
    : "";
  const sources = renderSourceList(t.sources);
  return `<article class="topic" id="topic-${t.id}">
  <header class="topic-head">
    ${cat}
    <h3>${escapeHtml(t.heading)}</h3>
    ${tags}
  </header>
  ${summary}
  ${renderTriage(t)}
  ${body}
  ${sources}
</article>`;
}

function renderItems(doc: DocumentDetail): string {
  if (doc.items.length === 0) return "";
  const groups = new Map<string, ItemRow[]>();
  for (const item of doc.items) {
    const key = item.section ?? "";
    const list = groups.get(key) ?? [];
    list.push(item);
    groups.set(key, list);
  }
  const sections = [...groups.entries()]
    .map(([section, items]) => {
      const rows = items
        .map((item) => {
          const url = safeHref(item.url);
          const name = url
            ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.name)}</a>`
            : escapeHtml(item.name);
          return `<tr>
  <td>${name}</td>
  <td>${escapeHtml(item.description ?? "")}</td>
  <td><span class="kind">${escapeHtml(item.kind ?? "")}</span></td>
</tr>`;
        })
        .join("\n");
      const heading = section
        ? `<h3 class="item-section">${escapeHtml(section)} (${items.length})</h3>`
        : "";
      return `${heading}
<table class="item-table">
<tbody>
${rows}
</tbody>
</table>`;
    })
    .join("\n");
  return `<section class="doc-items">
  <h2>見かけたもの (${doc.items.length})</h2>
  <details><summary>一覧を表示</summary>
${sections}
  </details>
</section>`;
}

export function renderDetailPage(doc: DocumentDetail, outlineWebUrl: string | null): string {
  const meta = [
    `<span class="feed">${escapeHtml(feedLabel(doc.feed))}</span>`,
    `<span>${escapeHtml(periodText(doc))}</span>`,
    doc.generated_at ? `<span>生成 ${escapeHtml(doc.generated_at.slice(0, 10))}</span>` : "",
    `<span>source: ${escapeHtml(doc.source)}</span>`,
    doc.outline_doc_id && outlineWebUrl
      ? `<a href="${escapeHtml(outlineWebUrl)}/doc/${encodeURIComponent(doc.outline_doc_id)}" target="_blank" rel="noopener noreferrer">Outline</a>`
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const body = `<nav class="crumb"><a href="/">← ダイジェスト一覧</a></nav>
<header class="doc-header">
  <h1>${escapeHtml(doc.title)}</h1>
  <div class="doc-meta">${meta}</div>
</header>
<section class="topics">
${doc.topics.map(renderTopic).join("\n")}
</section>
${renderItems(doc)}`;
  return layout(doc.title, body);
}

// ---- search ----

export function renderSearchResults(hits: SearchHit[]): string {
  if (hits.length === 0) {
    return `<p class="empty">該当なし</p>`;
  }
  return `<ul class="hits">
${hits
  .map((h) => {
    const kindLabel = h.kind === "topic" ? "話題" : "項目";
    const anchor = h.topic_id !== null ? `#topic-${h.topic_id}` : "";
    const period = h.period_end ? ` / ${escapeHtml(h.period_end)}` : "";
    return `<li class="hit">
  <span class="hit-kind kind-${h.kind}">${kindLabel}</span>
  <div class="hit-body">
    <a href="/digest/${encodeURIComponent(h.document_id)}${anchor}">${escapeHtml(h.heading)}</a>
    <div class="hit-meta">${escapeHtml(feedLabel(h.feed))} · ${escapeHtml(h.document_title)}${period}</div>
    ${h.snippet ? `<p class="snippet">${escapeHtml(h.snippet)}</p>` : ""}
  </div>
</li>`;
  })
  .join("\n")}
</ul>`;
}

export function renderSearchPage(q: string, hits: SearchHit[]): string {
  const body = `<div class="page-head"><h1>検索</h1></div>
<form class="search-box" action="/search" method="get">
  ${searchInputHtml(q)}
</form>
<div id="search-results">
${q.trim() ? renderSearchResults(hits) : `<p class="empty">キーワードを入力してください</p>`}
</div>`;
  return layout(`検索: ${q}`, body);
}

// Live htmx search: typing swaps #search-results without a page reload; the
// plain GET form still works when JS is off.
export function searchInputHtml(q: string): string {
  return `<input type="search" name="q" value="${escapeHtml(q)}" placeholder="話題・項目を検索"
  hx-get="/api/v1/search" hx-trigger="input changed delay:400ms" hx-target="#search-results" hx-swap="innerHTML">`;
}
