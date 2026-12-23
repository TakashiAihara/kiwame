import { escapeHtml, safeHref } from "./html.ts";
import { renderMarkdown, splitSections, type MdSection } from "./markdown.ts";
import { NEXT_LABEL, type Page } from "./page.ts";
import type {
  DocumentDetail,
  DocumentListItem,
  ItemRow,
  SearchHit,
  SuggestionRow,
  TopicDetail,
} from "./store.ts";

type TopicView = DocumentDetail["topics"][number];

const FEED_LABELS: Record<string, string> = {
  "daily-picks": "今日の記事",
  "x-osusume": "X おすすめ",
  "x-digest": "X ダイジェスト",
  "google-foryou": "Google おすすめ",
  "google-news": "Google ニュース",
  "hatebu-tech": "はてブ",
  "github-trending": "GitHub Trending",
  discover: "Discover",
};

const FEED_SITES: Record<string, string> = {
  "x-osusume": "x.com",
  "x-digest": "x.com",
  "google-foryou": "news.google.com",
  "google-news": "news.google.com",
  "hatebu-tech": "b.hatena.ne.jp",
  "github-trending": "github.com",
  discover: "www.google.com",
};

function siteIcon(host: string): string {
  return host
    ? `<img class="site-icon" src="/favicon/${encodeURIComponent(host)}" alt="" width="16" height="16" loading="lazy">`
    : "";
}

export function feedLabel(feed: string): string {
  return FEED_LABELS[feed] ?? feed;
}

// Inline so the chosen theme applies before the first paint.
export const THEME_SCRIPT = `<script>{const t=localStorage.getItem("theme");if(t)document.documentElement.dataset.theme=t}</script>`;

const HEADER_SEARCH = `<input type="search" name="q" placeholder="話題・項目を検索" aria-label="検索">`;

function layout(
  title: string,
  body: string,
  { searchInput = HEADER_SEARCH, bodyClass = "" } = {},
): string {
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} — kiwame</title>
${THEME_SCRIPT}
<script src="/static/htmx.min.js" defer></script>
<script src="/static/app.js" defer></script>
<link rel="stylesheet" href="/static/app.css">
</head>
<body class="${bodyClass}">
<header class="site-header">
  <a class="brand" href="/">kiwame</a>
  <form class="header-search" action="/search" method="get" role="search">
    ${searchInput}
  </form>
  <button type="button" class="theme-toggle" id="theme-toggle">明暗</button>
</header>
<main class="container">
${body}
</main>
<div id="save-error" role="alert" hidden></div>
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

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

function dayLabel(date: string): string {
  const weekday = WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()];
  return weekday ? `${date} (${weekday})` : date;
}

function renderDigestTile(d: DocumentListItem, showTitle: boolean): string {
  const done = d.topic_count - d.untriaged_count;
  const state =
    d.untriaged_count > 0
      ? `<span class="tile-left">未読 <b>${d.untriaged_count}</b> / ${d.topic_count}</span>`
      : `<span class="tile-left">✓ ${d.topic_count} 件</span>`;
  return `<a class="tile${d.untriaged_count === 0 ? " done" : ""}" href="/digest/${encodeURIComponent(d.id)}" title="${escapeHtml(d.title)}">
  <span class="tile-name">${siteIcon(FEED_SITES[d.feed] ?? "")}${escapeHtml(feedLabel(d.feed))}</span>
  ${state}
  <progress max="${Math.max(d.topic_count, 1)}" value="${done}" aria-label="既読 ${done} / ${d.topic_count}"></progress>
  ${showTitle ? `<span class="tile-title">${escapeHtml(d.title)}</span>` : ""}
</a>`;
}

export function renderListInner(view: ListView): string {
  const { documents, total, limit, offset } = view;
  const days = new Map<string, DocumentListItem[]>();
  for (const d of documents) {
    const key = (d.period_end ?? d.generated_at ?? d.created_at).slice(0, 10);
    days.set(key, [...(days.get(key) ?? []), d]);
  }
  const rows = [...days]
    .map(([day, docs]) => {
      const tiles = docs.map((d) => {
        // The feed name alone is ambiguous for multi-day digests and same-day repeats.
        const ambiguous =
          d.period_start !== d.period_end || docs.filter((o) => o.feed === d.feed).length > 1;
        return renderDigestTile(d, ambiguous);
      });
      return `<section class="day">
  <h2>${escapeHtml(dayLabel(day))}</h2>
  <div class="tiles">${tiles.join("\n")}</div>
</section>`;
    })
    .join("\n");
  const from = total === 0 ? 0 : offset + 1;
  const to = Math.min(offset + documents.length, total);
  const pageButton = (label: string, target: number, disabled: boolean): string =>
    `<button type="button" hx-get="/api/v1/digests" hx-include="#digest-filters" hx-vals='{"offset":${target}}' hx-target="#digest-list" hx-swap="innerHTML show:window:top"${disabled ? " disabled" : ""}>${label}</button>`;
  return `${rows || `<p class="empty">ダイジェストがありません</p>`}
<div class="list-footer">
  <span class="list-count">${from}–${to} / ${total} 件</span>
  <span class="pager">
    ${pageButton("« 最初", 0, offset === 0)}
    ${pageButton("‹ 前へ", Math.max(0, offset - limit), offset === 0)}
    ${pageButton("次へ ›", offset + limit, offset + limit >= total)}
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
    <label>種類
      <select name="feed">
        <option value="">すべて</option>
        ${feedOptions}
      </select>
    </label>
    <label class="check">
      <input type="checkbox" name="untriaged" value="1"${view.untriaged ? " checked" : ""}>
      未読があるものだけ
    </label>
  </form>
</div>
<div id="digest-list">
${renderListInner(view)}
</div>`;
  return layout("ダイジェスト一覧", body);
}

// ---- digest detail ----

function hostOf(url: string): string {
  return URL.canParse(url) ? new URL(url).hostname : "";
}

function renderSources(sources: TopicView["sources"]): string {
  if (sources.length === 0) return "";
  const cards = sources
    .map((s) => {
      const url = safeHref(s.url);
      const label = escapeHtml(s.title || s.url || "");
      const host = url
        ? `<span class="source-host">${siteIcon(hostOf(url))}${escapeHtml(hostOf(url).replace(/^www\./, ""))}</span>`
        : "";
      return url
        ? `<a class="source" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer"><span>${label}</span>${host}</a>`
        : `<div class="source"><span>${label}</span></div>`;
    })
    .join("\n");
  return `<section class="part"><h3>元の記事 ${sources.length}</h3><div class="sources">${cards}</div></section>`;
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

export function isUntriaged(t: TopicView | TopicDetail): boolean {
  const s = triageState(t);
  return s.interest === null && !s.task && !s.read && !s.comment;
}

// The list row's copy of the triage state; mutations refresh it out of band.
function renderMark(t: TopicView | TopicDetail, oob: boolean): string {
  const s = triageState(t);
  const text = [
    s.interest === null ? "" : `★${s.interest}`,
    s.task ? "タスク" : "",
    s.comment ? "💬" : "",
  ]
    .filter(Boolean)
    .join(" ");
  return `<span id="mark-${t.id}" class="mark" data-untriaged="${isUntriaged(t)}"${oob ? ' hx-swap-oob="true"' : ""}>${text}</span>`;
}

// The author's tags and the person's own, told apart; both lead to a search.
function renderTags(t: TopicView | TopicDetail, oob: boolean): string {
  const chip = (tag: string, cls: string, label: string) =>
    `<a class="tag ${cls}" href="/search?q=${encodeURIComponent(tag)}" title="${label}">${escapeHtml(tag)}</a>`;
  const chips = [
    ...(t.page?.tags ?? []).map((tag) => chip(tag, "by-ai", "AI が付けたタグ")),
    ...t.tags.map((tag) => chip(tag, "by-me", "自分で付けたタグ")),
  ];
  return `<div id="tags-${t.id}" class="tags"${oob ? ' hx-swap-oob="true"' : ""}>${chips.join("")}</div>`;
}

// The triage controls for one topic. Returned both inside the detail page and
// as the swap fragment for htmx mutations (hx-swap="outerHTML" on #triage-N).
// Every button has an id because htmx restores focus after a swap by id.
export function renderTriage(t: TopicView | TopicDetail, oob = true): string {
  const s = triageState(t);
  const id = t.id;
  const button = (
    name: string,
    cls: string,
    on: boolean,
    vals: Record<string, unknown>,
    label: string,
    title: string,
  ): string =>
    `<button type="button" id="${name}-${id}" class="${cls}${on ? " on" : ""}" aria-pressed="${on}" aria-label="${title}" title="${title}" hx-patch="/api/v1/topics/${id}/triage" hx-vals='${JSON.stringify(vals)}' hx-target="#triage-${id}" hx-swap="outerHTML">${label}</button>`;
  const stars = [1, 2, 3, 4, 5]
    .map((i) => {
      const current = s.interest === i;
      const filled = s.interest !== null && i <= s.interest;
      return `<button type="button" id="star${i}-${id}" class="star${filled ? " on" : ""}" aria-pressed="${current}" aria-label="関心度 ${i}" title="${current ? "もう一度押すと未評価に戻す" : `関心度 ${i}`}" hx-patch="/api/v1/topics/${id}/triage" hx-vals='{"interest":${current ? '""' : i}}' hx-target="#triage-${id}" hx-swap="outerHTML">${filled ? "★" : "☆"}</button>`;
    })
    .join("");

  return `<div id="triage-${id}" class="triage">
  <span class="stars" role="group" aria-label="関心度">${stars}</span>
  ${button("task", "triage-btn", s.task, { task_flag: !s.task }, "タスク", s.task ? "タスクから外す" : "タスクにする")}
  ${button("read", "triage-btn", s.read, { read: !s.read }, "既読", s.read ? "未読に戻す" : "既読にする")}
</div>${oob ? renderMark(t, true) + renderTags(t, true) : ""}`;
}

function renderNoteForms(t: TopicView): string {
  const s = triageState(t);
  const autosave = `hx-trigger="input changed delay:800ms, change" hx-target="#triage-${t.id}" hx-swap="outerHTML"`;
  return `<div class="note-forms">
  <input type="text" name="comment" placeholder="コメント (自動で保存)" aria-label="コメント" value="${escapeHtml(s.comment)}" hx-patch="/api/v1/topics/${t.id}/triage" ${autosave}>
  <input type="text" name="tags" placeholder="自分のタグ (カンマ区切り、自動で保存)" aria-label="自分のタグ" value="${escapeHtml(s.tags.join(", "))}" hx-put="/api/v1/topics/${t.id}/tags" ${autosave}>
</div>`;
}

// Swapped as a whole after every change, by the id of its section.
export function renderSuggestions(
  topicId: number,
  kind: SuggestionRow["kind"],
  all: SuggestionRow[],
): string {
  const shown = all.filter((s) => s.kind === kind && s.status !== "dismissed");
  const id = `${kind}s-${topicId}`;
  const target = `hx-target="#${id}" hx-swap="outerHTML"`;
  const statusButton = (
    s: SuggestionRow,
    status: string,
    cls: string,
    label: string,
    title: string,
  ) =>
    `<button type="button" id="${cls}-${s.id}" class="${cls}" aria-label="${title}" title="${title}" hx-post="/api/v1/suggestions/${s.id}/result" hx-vals='{"status":"${status}"}' ${target}>${label}</button>`;
  const dismiss = (s: SuggestionRow) => statusButton(s, "dismissed", "dismiss", "×", "消す");

  if (kind === "task") {
    if (shown.length === 0) return `<section id="${id}" hidden></section>`;
    const rows = shown
      .map((s) => {
        const picked = s.status !== "candidate";
        const pick = picked
          ? statusButton(s, "candidate", "pick on", "✓ やる", "選ぶのをやめる")
          : statusButton(s, "dispatched", "pick", "やる", "タスクとして選ぶ");
        return `<li><span>${escapeHtml(s.title)}</span>${pick}${dismiss(s)}</li>`;
      })
      .join("\n");
    return `<section id="${id}" class="part tasks"><h3>タスク候補</h3><ul>${rows}</ul></section>`;
  }

  const rows = shown
    .map((s) => {
      const answer = s.answer
        ? `<dd>${escapeHtml(s.answer)}</dd>`
        : `<dd class="waiting">回答待ち</dd>`;
      return `<div class="qa${s.by_user ? " mine" : ""}"><dt><span>${escapeHtml(s.title)}</span>${dismiss(s)}</dt>${answer}</div>`;
    })
    .join("\n");
  return `<section id="${id}" class="part questions"><h3>Q&amp;A</h3>
  ${rows ? `<dl>${rows}</dl>` : ""}
  <form class="inline-form" hx-post="/api/v1/topics/${topicId}/suggestions" ${target}>
    <input type="text" id="ask-${topicId}" name="title" placeholder="聞きたいことを書く" aria-label="質問" maxlength="500" required>
    <button type="submit">質問する</button>
  </form>
</section>`;
}

function categoryClass(category: string | null): string {
  if (category === "対応検討") return "cat-correspond";
  if (category === "導入検討") return "cat-adopt";
  if (category === "新しい知識") return "cat-knowledge";
  return "cat-none";
}

const LEAD = new Set([
  "",
  "概要",
  "要点",
  "何ができるか",
  "何が変わったか",
  "何ができるか・今との違い",
]);
const REASON = new Set(["記載した理由", "自分との関係"]);
const ACTION = new Set(["対応方針", "試し方", "自分の環境での入れ方"]);

function renderPart(section: MdSection, cls = ""): string {
  return `<section class="part ${cls}"><h3>${escapeHtml(section.title)}</h3><div class="md">${renderMarkdown(section.body)}</div></section>`;
}

function renderRow(t: TopicView): string {
  return `<a class="row" id="row-${t.id}" href="#topic-${t.id}" data-category="${escapeHtml(t.category ?? "")}">
  <span class="row-top"><span class="cat ${categoryClass(t.category)}">${escapeHtml(t.category ?? "区分なし")}</span>${renderMark(t, false)}</span>
  <span class="heading">${siteIcon(hostOf(t.sources.find((s) => s.url)?.url ?? ""))}${escapeHtml(t.heading)}</span>
</a>`;
}

function linesHtml(lines: readonly string[]): string {
  return `<ul class="lines">${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</ul>`;
}

function renderLines(title: string, lines: readonly string[], cls = ""): string {
  if (lines.length === 0) return "";
  return `<section class="part ${cls}"><h3>${title}</h3>${linesHtml(lines)}</section>`;
}

function renderMore(html: string): string {
  return `<details class="part more"><summary>くわしく</summary>${html}</details>`;
}

type TopicParts = { main: string; action: string; reason: string };

function pageParts(page: Page): TopicParts {
  return {
    main: [
      renderLines("概要", page.summary, "lead"),
      "caution" in page ? renderLines("気になる点", page.caution) : "",
      page.detail.length ? renderMore(linesHtml(page.detail)) : "",
    ].join(""),
    action: renderLines(NEXT_LABEL[page.category], page.next, "action"),
    reason: renderLines("記載した理由", page.why, "reason"),
  };
}

// The older topics: put each heading's text where the typed field would go.
function markdownParts(t: TopicView): TopicParts {
  // Imported digests repeat their sources in the body; keep that section only
  // when it holds a link the structured sources lack.
  const known = new Set(t.sources.map((s) => s.url));
  const sections = splitSections(t.body_md ?? "").filter(
    (s) =>
      s.title !== "出典" ||
      [...s.body.matchAll(/\]\((https?:[^\s)]+)\)/g)].some((m) => !known.has(m[1] ?? "")),
  );
  const lead = sections.filter((s) => LEAD.has(s.title));
  const reason = sections.filter((s) => REASON.has(s.title));
  const action = sections.filter((s) => ACTION.has(s.title));
  const detail = sections.filter((s) => s.title === "詳細");
  const rest = sections.filter((s) => ![lead, reason, action, detail].some((g) => g.includes(s)));
  return {
    main: [
      ...(lead.length
        ? lead.map((s) => renderPart({ ...s, title: s.title || "概要" }, "lead"))
        : [renderLines("概要", t.summary ? [t.summary] : [], "lead")]),
      ...rest.map((s) => renderPart(s)),
      ...detail.map((s) => renderMore(`<div class="md">${renderMarkdown(s.body)}</div>`)),
    ].join(""),
    action: action.map((s) => renderPart(s, "action")).join(""),
    reason: reason.map((s) => renderPart(s, "reason")).join(""),
  };
}

export function renderTopic(t: TopicView): string {
  const parts = t.page ? pageParts(t.page) : markdownParts(t);
  return `<article class="topic" id="topic-${t.id}" tabindex="-1" hidden>
  <div class="topic-scroll">
    <a class="back" href="#">← 話題の一覧 (未読 <b data-left></b>)</a>
    <span class="cat ${categoryClass(t.category)}">${escapeHtml(t.category ?? "区分なし")}</span>
    <h2>${escapeHtml(t.heading)}</h2>
    ${renderTags(t, false)}
    <div class="topic-grid">
      <div class="topic-main">
        ${parts.main}
        ${renderSuggestions(t.id, "question", t.suggestions)}
      </div>
      <div class="topic-side">
        ${parts.action}
        ${renderSuggestions(t.id, "task", t.suggestions)}
        ${parts.reason}
        ${renderSources(t.sources)}
      </div>
    </div>
  </div>
  <footer class="topic-bar">
    ${renderTriage(t, false)}
    <span class="steps"><button type="button" data-step="-1">‹ 前</button><button type="button" class="next" data-step="1">次 ›</button></span>
    ${renderNoteForms(t)}
  </footer>
</article>`;
}

// Filters and counts run in public/app.js over the rows already on the page.
function renderTopicToolbar(topics: TopicView[]): string {
  const untriaged = topics.filter(isUntriaged).length;
  const categories = new Map<string, number>();
  for (const t of topics) {
    categories.set(t.category ?? "", (categories.get(t.category ?? "") ?? 0) + 1);
  }
  const chips = [...categories]
    .map(
      ([name, n]) =>
        `<button type="button" class="chip" data-filter-category="${escapeHtml(name)}" aria-pressed="false">${escapeHtml(name || "区分なし")} ${n}</button>`,
    )
    .join("\n");
  return `<div class="toolbar">
  <span class="toolbar-progress"><span id="left-count">未読 <b data-left>${untriaged}</b> / ${topics.length}</span>
    <progress id="done-bar" max="${Math.max(topics.length, 1)}" value="${topics.length - untriaged}" aria-label="既読"></progress></span>
  <span class="chips">
    <button type="button" class="chip" data-filter-untriaged aria-pressed="false">未読だけ</button>
    ${categories.size > 1 ? chips : ""}
  </span>
  <span class="keys"><kbd>j</kbd><kbd>k</kbd> 移動 <kbd>Enter</kbd> くわしく <kbd>1</kbd>–<kbd>5</kbd> 評価して次へ <kbd>t</kbd> タスク <kbd>r</kbd> 未読に戻す <kbd>c</kbd> コメント <kbd>q</kbd> 質問</span>
</div>`;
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
  <details><summary>見かけたもの (${doc.items.length})</summary>
${sections}
  </details>
</section>`;
}

export function renderDetailPage(doc: DocumentDetail, outlineWebUrl: string | null): string {
  const meta = [
    `<span class="feed">${escapeHtml(feedLabel(doc.feed))}</span>`,
    `<span>${escapeHtml(periodText(doc))}</span>`,
    doc.generated_at ? `<span>生成 ${escapeHtml(doc.generated_at.slice(0, 10))}</span>` : "",
    doc.outline_doc_id && outlineWebUrl
      ? `<a href="${escapeHtml(outlineWebUrl)}/doc/${encodeURIComponent(doc.outline_doc_id)}" target="_blank" rel="noopener noreferrer">Outline</a>`
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const body = `<div class="doc-head">
  <a class="crumb" href="/">← 一覧</a>
  <h1>${escapeHtml(doc.title)}</h1>
  <span class="doc-meta">${meta}</span>
  ${doc.topics.length ? renderTopicToolbar(doc.topics) : ""}
</div>
<div class="panes">
  <nav class="topic-list" aria-label="話題">
    ${doc.topics.map(renderRow).join("\n")}
    <p id="no-match" class="empty"${doc.topics.length ? " hidden" : ""}>${doc.topics.length ? "条件に合う話題がありません" : "話題がありません"}</p>
    ${renderItems(doc)}
  </nav>
  <div class="reader">
    ${doc.topics.map(renderTopic).join("\n")}
  </div>
</div>`;
  return layout(doc.title, body, { bodyClass: "app" });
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
    return `<li class="hit">
  <span class="hit-kind kind-${h.kind}">${kindLabel}</span>
  <div class="hit-body">
    <a href="/digest/${encodeURIComponent(h.document_id)}${anchor}">${escapeHtml(h.heading)}</a>
    <div class="hit-meta">${escapeHtml(feedLabel(h.feed))} · ${escapeHtml(h.document_title)}</div>
    ${h.snippet ? `<p class="snippet">${escapeHtml(h.snippet)}</p>` : ""}
  </div>
</li>`;
  })
  .join("\n")}
</ul>`;
}

export function renderSearchPage(q: string, hits: SearchHit[]): string {
  const body = `<div class="page-head"><h1>検索</h1></div>
<div id="search-results">
${q.trim() ? renderSearchResults(hits) : `<p class="empty">キーワードを入力してください</p>`}
</div>`;
  return layout(`検索: ${q}`, body, { searchInput: searchInputHtml(q) });
}

// Live htmx search: typing swaps #search-results without a page reload; the
// plain GET form still works when JS is off.
export function searchInputHtml(q: string): string {
  return `<input type="search" name="q" value="${escapeHtml(q)}" placeholder="話題・項目を検索" aria-label="検索"
  hx-get="/api/v1/search" hx-trigger="input changed delay:400ms" hx-target="#search-results" hx-swap="innerHTML">`;
}
