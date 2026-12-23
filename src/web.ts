import { escapeHtml, safeHref } from "./html.ts";
import { renderMarkdown, splitSections, type MdSection } from "./markdown.ts";
import faviconSvg from "../public/favicon.svg" with { type: "text" };
import { icon, ICON_SPRITE, type IconName } from "./icons.ts";
import { NEXT_LABEL, publishedOn, totalScore, type Page } from "./page.ts";
import { TOPIC_SORTS, type TopicFilter, type TopicList, type TopicSort } from "./topic-list.ts";
import type { ItemFilter, ItemList, Mention, SeenItem, SeenKind } from "./item-list.ts";
import type { RequestStatus } from "./page-requests.ts";
import { linkKey, type SeenEntry } from "./seen.ts";
import { viaLabel, viasOf, viaSite } from "./via.ts";
import { renderRadar } from "./radar.ts";
import type { DocumentDetail, SearchHit, SuggestionRow, TopicDetail } from "./store.ts";

type TopicView = DocumentDetail["topics"][number];

function siteIcon(host: string): string {
  return host
    ? `<img class="site-icon" src="/favicon/${encodeURIComponent(host)}" alt="" width="16" height="16" loading="lazy">`
    : "";
}

// Inline: the login page can show it without a session, and the theme applies
// before the first paint.
export const HEAD_COMMON = `<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(faviconSvg)}"><script>{const t=localStorage.getItem("theme");if(t)document.documentElement.dataset.theme=t}</script>`;

const HEADER_SEARCH = `<input type="search" name="q" placeholder="話題・項目を検索" aria-label="検索">`;

// Going back reloads the page: app.js holds elements that a restored copy of
// the body would replace.
const HTMX_CONFIG = JSON.stringify({ historyCacheSize: 0, refreshOnHistoryMiss: true });

function navLink(href: string, name: IconName, label: string, current: string): string {
  return `<a href="${href}" title="${label}"${href === current ? ' aria-current="page"' : ""}>${icon(name)}<span>${label}</span></a>`;
}

function layout(
  title: string,
  body: string,
  { searchInput = HEADER_SEARCH, bodyClass = "", current = "" } = {},
): string {
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} — kiwame</title>
<meta name="htmx-config" content='${HTMX_CONFIG}'>
${HEAD_COMMON}
<script src="/static/htmx.min.js" defer></script>
<script src="/static/app.js" defer></script>
<link rel="stylesheet" href="/static/app.css">
</head>
<body class="${bodyClass}">
${ICON_SPRITE}
<header class="site-header">
  <a class="brand" href="/">kiwame</a>
  <nav class="site-nav" aria-label="画面">
    ${navLink("/", "inbox", "話題", current)}
    ${Object.values(SEEN_PAGES)
      .map((p) => navLink(p.path, p.icon, p.label, current))
      .join("")}
  </nav>
  <form class="header-search" action="/search" method="get" role="search">
    ${searchInput}
  </form>
  <button type="button" class="icon-btn" id="theme-toggle" aria-label="明暗を切り替える">${icon("sun", "when-dark")}${icon("moon", "when-light")}</button>
</header>
<main class="container">
${body}
</main>
<div id="save-error" role="alert" hidden></div>
</body>
</html>`;
}

// ---- digest detail ----

function hostOf(url: string): string {
  return URL.canParse(url) ? new URL(url).hostname : "";
}

function renderSources({ sources, page }: TopicView, repos: Map<string, RepoFacts>): string {
  if (sources.length === 0) return "";
  const dates = new Map<string | null, string | undefined>(
    page?.sources.map((s) => [s.url, s.published_on]),
  );
  const cards = sources
    .map((s) => {
      const url = safeHref(s.url);
      const label = escapeHtml(s.title || s.url || "");
      const host = url
        ? `<span class="source-host">${siteIcon(hostOf(url))}${escapeHtml([hostOf(url).replace(/^www\./, ""), dates.get(s.url)].filter(Boolean).join(" · "))}</span>`
        : "";
      const facts = url ? repos.get(url) : undefined;
      const repo = facts ? `<span class="seen-facts">${repoFactsHtml(facts)}</span>` : "";
      return url
        ? `<a class="source" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer"><span>${label}</span>${host}${repo}</a>`
        : `<div class="source"><span>${label}</span></div>`;
    })
    .join("\n");
  return `<section class="part">${partTitle(`元の記事 ${sources.length}`)}<div class="sources">${cards}</div></section>`;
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
    s.interest === null ? "" : `${icon("star", "fill")}${s.interest}`,
    s.task ? icon("list-todo") : "",
    s.comment ? icon("message-circle") : "",
  ].join("");
  return `<span id="mark-${t.id}" class="mark" data-untriaged="${isUntriaged(t)}"${oob ? ' hx-swap-oob="true"' : ""}>${text}</span>`;
}

// The author's tags and the person's own, told apart; both lead to a search.
function renderTags(t: TopicView | TopicDetail, oob: boolean): string {
  const chip = (tag: string, cls: string, label: string) =>
    `<a class="tag ${cls}" href="/search?q=${encodeURIComponent(tag)}" title="${label}">${icon(cls === "by-ai" ? "bot" : "user")}${escapeHtml(tag)}</a>`;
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
      return `<button type="button" id="star${i}-${id}" class="star${filled ? " on" : ""}" aria-pressed="${current}" aria-label="関心度 ${i}" title="${current ? "もう一度押すと未評価に戻す" : `関心度 ${i}`}" hx-patch="/api/v1/topics/${id}/triage" hx-vals='{"interest":${current ? '""' : i}}' hx-target="#triage-${id}" hx-swap="outerHTML">${icon("star", filled ? "fill" : "")}</button>`;
    })
    .join("");

  return `<div id="triage-${id}" class="triage" data-untriaged="${isUntriaged(t)}">
  <span class="stars" role="group" aria-label="関心度">${stars}</span>
  ${button("task", "triage-btn", s.task, { task_flag: !s.task }, icon("list-todo"), s.task ? "タスクから外す" : "タスクにする")}
  ${button("read", "triage-btn", s.read, { read: !s.read }, icon("mail", "when-off") + icon("mail-open", "when-on"), s.read ? "未読に戻す" : "既読にする")}
</div>${oob ? renderMark(t, true) + renderTags(t, true) : ""}`;
}

function renderNoteForms(t: TopicView): string {
  const s = triageState(t);
  // Swaps only the mark and tags sent along out of band: replacing the buttons
  // could drop a click made while the text was being saved.
  const autosave = `hx-trigger="input changed delay:800ms, change" hx-swap="none"`;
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
    name: string,
    cls: string,
    label: string,
    title: string,
  ) =>
    `<button type="button" id="${name}-${s.id}" class="${cls}" aria-label="${title}" title="${title}" hx-post="/api/v1/suggestions/${s.id}/result" hx-vals='{"status":"${status}"}' ${target}>${label}</button>`;
  const dismiss = (s: SuggestionRow) =>
    statusButton(s, "dismissed", "dismiss", "dismiss", icon("x"), "消す");

  if (kind === "task") {
    if (shown.length === 0) return `<section id="${id}" hidden></section>`;
    const rows = shown
      .map((s) => {
        const picked = s.status !== "candidate";
        const pick = picked
          ? statusButton(s, "candidate", "pick", "pick on", icon("check"), "選ぶのをやめる")
          : statusButton(s, "dispatched", "pick", "pick", icon("plus"), "タスクとして選ぶ");
        return `<li><span>${escapeHtml(s.title)}</span>${pick}${dismiss(s)}</li>`;
      })
      .join("\n");
    return `<section id="${id}" class="part tasks">${partTitle("タスク候補")}<ul>${rows}</ul></section>`;
  }

  const rows = shown
    .map((s) => {
      const answer = s.answer
        ? `<dd>${escapeHtml(s.answer)}</dd>`
        : `<dd class="waiting" title="回答待ち">${icon("clock")}<span class="sr-only">回答待ち</span></dd>`;
      return `<div class="qa${s.by_user ? " mine" : ""}"><dt>${s.by_user ? icon("user") : ""}<span>${escapeHtml(s.title)}</span>${dismiss(s)}</dt>${answer}</div>`;
    })
    .join("\n");
  return `<section id="${id}" class="part questions">${partTitle("Q&A")}
  ${rows ? `<dl>${rows}</dl>` : ""}
  <form class="inline-form" hx-post="/api/v1/topics/${topicId}/suggestions" ${target}>
    <input type="text" id="ask-${topicId}" name="title" placeholder="聞きたいことを書く" aria-label="質問" maxlength="500" required>
    <button type="submit" class="icon-btn" aria-label="質問する" title="質問する">${icon("send")}</button>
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

const PART_ICONS: Record<string, IconName> = {
  概要: "file-text",
  出てきたもの: "eye",
  気になる点: "triangle-alert",
  記載した理由: "target",
  自分との関係: "user",
  対応方針: "shield-alert",
  試し方: "flask-conical",
  タスク候補: "list-todo",
  "Q&A": "circle-question-mark",
};

function partTitle(title: string): string {
  const name = title.startsWith("元の記事") ? "newspaper" : (PART_ICONS[title] ?? "info");
  return `<h3>${icon(name)}${escapeHtml(title)}</h3>`;
}

const CATEGORY_ICONS: Record<string, IconName> = {
  対応検討: "shield-alert",
  導入検討: "flask-conical",
  新しい知識: "lightbulb",
};

function categoryIcon(category: string | null): string {
  const label = category || "区分なし";
  return `<span class="cat ${categoryClass(category)}" title="${escapeHtml(label)}">${icon(CATEGORY_ICONS[label] ?? "info")}<span class="sr-only">${escapeHtml(label)}</span></span>`;
}

function renderPart(section: MdSection, cls = ""): string {
  return `<section class="part ${cls}">${partTitle(section.title)}<div class="md">${renderMarkdown(section.body)}</div></section>`;
}

function renderRow(t: TopicView, sort: TopicSort): string {
  const scores = t.page?.scores;
  const axis = sort === "published" || sort === "registered" ? "total" : sort;
  const score = scores ? (axis === "total" ? totalScore(scores) : scores[axis]) : "";
  const published = t.page ? publishedOn(t.page) : null;
  const [dateName, date] =
    sort === "registered" || !published
      ? ["登録日", t.registered_on]
      : (["公開日", published] as const);
  return `<a class="row" id="row-${t.id}" href="#topic-${t.id}">
  <span class="row-side">${categoryIcon(t.category)}<b class="score" title="${TOPIC_SORTS[axis]}">${score}</b></span>
  <span class="heading">${siteIcon(hostOf(t.sources.find((s) => s.url)?.url ?? ""))}${escapeHtml(t.heading)}</span>
  <span class="row-end"><time datetime="${date}" title="${dateName} ${date}">${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}</time>${renderMark(t, false)}</span>
</a>`;
}

function viaBadge(via: string): string {
  return `<span class="via">${siteIcon(viaSite(via))}${escapeHtml(viaLabel(via))}</span>`;
}

function renderOrigin(t: TopicView): string {
  const published = t.page ? publishedOn(t.page) : null;
  return [
    published ? `<span>公開日 <time>${published}</time></span>` : "",
    `<span>登録日 <time>${t.registered_on}</time></span>`,
    t.page ? `<span title="登録モデル">${icon("bot")} ${escapeHtml(t.page.model)}</span>` : "",
    ...viasOf(t.feed, t.page).map(viaBadge),
  ].join("");
}

function linesHtml(lines: readonly string[]): string {
  return `<ul class="lines">${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</ul>`;
}

function renderLines(title: string, lines: readonly string[], cls = ""): string {
  if (lines.length === 0) return "";
  return `<section class="part ${cls}">${partTitle(title)}${linesHtml(lines)}</section>`;
}

function renderMore(html: string): string {
  return `<details class="part more"><summary>${icon("layers")}くわしく${icon("chevron-right", "turn")}</summary>${html}</details>`;
}

type TopicParts = { main: string; score: string; action: string; reason: string };

function pageParts(page: Page): TopicParts {
  return {
    main: [
      renderLines("概要", page.summary, "lead"),
      "caution" in page ? renderLines("気になる点", page.caution) : "",
      page.detail ? renderMore(`<div class="md">${renderMarkdown(page.detail)}</div>`) : "",
    ].join(""),
    score: `<section class="part"><h3>${icon("radar")}総合 <b class="total">${totalScore(page.scores)}</b> / 100</h3>${renderRadar(page.scores)}</section>`,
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
    score: "",
    action: action.map((s) => renderPart(s, "action")).join(""),
    reason: reason.map((s) => renderPart(s, "reason")).join(""),
  };
}

export type RepoFacts = { language?: string | undefined; stars?: number | undefined };

// What the seen entries know about a topic's sources.
export type Related = { repos: Map<string, RepoFacts>; mentions: Mention[] };

function renderMentions(mentions: Mention[]): string {
  if (mentions.length === 0) return "";

  const rows = mentions.map(({ kind, name, about }) => {
    const { path, label, icon: mark } = SEEN_PAGES[kind];
    return `<li><a href="${path}?name=${encodeURIComponent(name)}" title="${label}">${icon(mark)}${escapeHtml(name)}</a><span>${escapeHtml(about)}</span></li>`;
  });
  return `<section class="part mentions">${partTitle("出てきたもの")}<ul>${rows.join("\n")}</ul></section>`;
}

export function renderTopic(
  t: TopicView,
  { repos, mentions }: Related = { repos: new Map(), mentions: [] },
): string {
  const parts = t.page ? pageParts(t.page) : markdownParts(t);
  return `<article class="topic" id="topic-${t.id}" tabindex="-1">
  <div class="topic-scroll">
    <a class="back" href="#" aria-label="話題の一覧へ戻る">${icon("arrow-left")}${icon("mail")}<b data-left></b></a>
    <span class="cat ${categoryClass(t.category)}">${icon(CATEGORY_ICONS[t.category ?? ""] ?? "info")} ${escapeHtml(t.category ?? "区分なし")}</span>
    <h2>${escapeHtml(t.heading)}</h2>
    <div class="topic-meta">${renderOrigin(t)}${renderTags(t, false)}</div>
    <div class="topic-grid">
      <div class="topic-main">
        ${parts.main}
        ${renderSuggestions(t.id, "question", t.suggestions)}
      </div>
      <div class="topic-side">
        ${parts.score}
        ${parts.action}
        ${renderSuggestions(t.id, "task", t.suggestions)}
        ${parts.reason}
        ${renderSources(t, repos)}
      ${renderMentions(mentions)}
      </div>
    </div>
  </div>
  <footer class="topic-bar">
    ${renderTriage(t, false)}
    <span class="steps"><button type="button" class="icon-btn" data-step="-1" aria-label="前の話題" title="前の話題">${icon("chevron-left")}</button><button type="button" class="icon-btn next" data-step="1" aria-label="次の話題" title="次の話題">${icon("chevron-right")}</button></span>
    ${renderNoteForms(t)}
  </footer>
</article>`;
}

// app.js marks a date field while it is being typed in.
const FILTER_TRIGGER = "change[!event.target.dataset.typing]";

function renderOption(value: string, label: string, selected: boolean): string {
  return `<option value="${escapeHtml(value)}"${selected ? " selected" : ""}>${escapeHtml(label)}</option>`;
}

function renderViaSelect(vias: string[], selected: string | undefined): string {
  return `<label class="sort" title="出典で絞る">${icon("funnel")}<select id="via" name="via" aria-label="出典で絞る">${renderOption("", "すべての出典", !selected)}${vias.map((v) => renderOption(v, viaLabel(v), v === selected)).join("")}</select></label>`;
}

function renderDateRange({
  from,
  to,
}: {
  from?: string | undefined;
  to?: string | undefined;
}): string {
  return `<span class="sort" title="登録日で絞る">${icon("calendar-days")}<input type="date" id="from" name="from" aria-label="登録日の始まり" value="${escapeHtml(from ?? "")}">–<input type="date" id="to" name="to" aria-label="登録日の終わり" value="${escapeHtml(to ?? "")}"></span>`;
}

// The whole view is one form: a change reloads this page and swaps the list
// and the toolbar out of it, so the address always holds the current filter.
function renderTopicToolbar(view: TopicsView): string {
  const { list, filter, vias } = view;
  const chips = list.categories.map(
    ({ category, count }, i) =>
      `<label class="chip check"><input type="checkbox" id="category-${i}" name="category" value="${escapeHtml(category)}" aria-label="${escapeHtml(category || "区分なし")}"${filter.categories.includes(category) ? " checked" : ""}>${categoryIcon(category)}${count}</label>`,
  );
  return `<form class="toolbar" id="topic-toolbar" action="/" hx-get="/" hx-sync="this:replace" hx-trigger="${FILTER_TRIGGER}" hx-target="#topic-rows" hx-select="#topic-rows" hx-swap="outerHTML" hx-select-oob="#topic-toolbar" hx-push-url="true">
  <span class="toolbar-progress"><span id="left-count" title="未読 / 全部">${icon("mail")}<b data-left>${list.unread}</b> / ${list.total}</span>
    <progress id="done-bar" max="${Math.max(list.total, 1)}" value="${list.total - list.unread}" aria-label="既読"></progress></span>
  <span class="chips">
    <input type="hidden" name="unread" value="0">
    <label class="chip check" title="未読だけ"><input type="checkbox" id="unread-only" name="unread" value="1" aria-label="未読だけ"${filter.unread ? " checked" : ""}>${icon("mail")}</label>
    ${chips.join("\n")}
  </span>
  ${renderViaSelect(vias, filter.via)}
  ${renderDateRange(filter)}
  <label class="sort" title="並べ替え">${icon("arrow-down-wide-narrow")}<select id="sort" name="sort" aria-label="並べ替え">${Object.entries(
    TOPIC_SORTS,
  )
    .map(([value, label]) => renderOption(value, label, value === filter.sort))
    .join("")}</select></label>
  <details class="keys"><summary class="icon-btn" aria-label="キー操作" title="キー操作">${icon("keyboard")}</summary>
    <ul>
      <li><kbd>j</kbd><kbd>k</kbd> 移動</li>
      <li><kbd>Enter</kbd> くわしく</li>
      <li><kbd>1</kbd>–<kbd>5</kbd> 評価して次へ</li>
      <li><kbd>t</kbd> タスク</li>
      <li><kbd>r</kbd> 既読 / 未読</li>
      <li><kbd>c</kbd> コメント</li>
      <li><kbd>q</kbd> 質問</li>
    </ul>
  </details>
</form>`;
}

// Loads the next page when it scrolls into view and replaces itself with it.
function renderMoreRows({ list, filter }: TopicsView): string {
  if (!list.hasMore) return "";
  const query = new URLSearchParams({
    unread: filter.unread ? "1" : "0",
    sort: filter.sort,
    offset: String(filter.offset + filter.limit),
  });
  if (filter.since) query.set("since", filter.since);
  if (filter.via) query.set("via", filter.via);
  if (filter.from) query.set("from", filter.from);
  if (filter.to) query.set("to", filter.to);
  for (const category of filter.categories) query.append("category", category);
  return `<div class="more-rows" hx-get="/?${escapeHtml(query.toString())}" hx-trigger="intersect once" hx-select="#topic-rows > *" hx-swap="outerHTML"></div>`;
}

export type TopicsView = {
  filter: TopicFilter;
  list: TopicList;
  vias: string[];
};

export function renderTopicsPage(view: TopicsView): string {
  const { list, filter } = view;
  const body = `<h1 class="sr-only">話題</h1>
<div class="doc-head">
  ${renderTopicToolbar(view)}
</div>
<div class="panes">
  <nav class="topic-list" aria-label="話題">
    <div id="topic-rows">${list.topics.map((t) => renderRow(t, filter.sort)).join("\n") || (filter.offset > 0 ? "" : `<p class="empty">条件に合う話題がありません</p>`)}${renderMoreRows(view)}</div>
  </nav>
  <div class="reader" id="reader"></div>
</div>`;
  return layout("話題", body, { bodyClass: "app", current: "/" });
}

// ---- seen items ----

export type ItemsView = {
  filter: ItemFilter;
  list: ItemList;
  vias: string[];
  // By link: the topic written about it, and what became of a request for one.
  pages: Map<string, number>;
  requests: Map<string, RequestStatus>;
};

const NUMBER = new Intl.NumberFormat("en-US");

function repoFactsHtml({
  language,
  stars,
}: {
  language?: string | undefined;
  stars?: number | undefined;
}): string {
  return [
    language ? `<span>${escapeHtml(language)}</span>` : "",
    stars === undefined ? "" : `<span title="スター">${icon("star")}${NUMBER.format(stars)}</span>`,
  ].join("");
}

// The column that differs by kind.
function renderFacts(entry: SeenEntry | null): string {
  switch (entry?.kind) {
    case "article":
      return entry.published_on ? `<time title="公開日">${entry.published_on}</time>` : "";
    case "repo":
      return repoFactsHtml(entry) + seenInHtml(entry.seen_in ?? []);
    case "tool":
    case "term":
      return seenInHtml(entry.seen_in);
    default:
      return "";
  }
}

function seenInHtml(urls: readonly string[]): string {
  if (urls.length === 0) return "";
  return `<span title="見かけた記事">${icon("newspaper")}${urls
    .map((url) => {
      const host = hostOf(url).replace(/^www\./, "");
      return `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" title="見かけた記事 (${escapeHtml(host)})" aria-label="見かけた記事 (${escapeHtml(host)})">${siteIcon(hostOf(url))}</a>`;
    })
    .join("")}</span>`;
}

export function renderPageRequest(
  { id, url, title }: { id: number; url: string; title: string },
  status: RequestStatus | undefined,
): string {
  const asked = status === "asked";
  const label = asked ? "ページ待ち (押すと取り消す)" : "ページにする";
  // Taking it back is a no: a repository seen on many days would return by itself.
  const vals = JSON.stringify({ item: id, url, title, status: asked ? "declined" : "asked" });
  return `<button type="button" id="page-${id}" class="promote${asked ? " on" : ""}" aria-label="${label}" title="${label}" hx-post="/api/v1/page-requests" hx-vals="${escapeHtml(vals)}" hx-swap="outerHTML">${icon(asked ? "clock" : "file-plus")}</button>`;
}

function renderPromotion(item: SeenItem, view: ItemsView): string {
  const url = safeHref(item.url);
  if (!url) return "";

  const link = linkKey(url);
  const topicId = view.pages.get(link);
  return topicId === undefined
    ? renderPageRequest({ id: item.id, url, title: item.name }, view.requests.get(link))
    : `<a class="has-page" href="/#topic-${topicId}">${icon("file-text")}ページを読む</a>`;
}

function outLink(url: string | null, html: string): string {
  const href = safeHref(url);
  return href
    ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${html}</a>`
    : html;
}

function seenMeta(item: SeenItem): string {
  const days =
    item.days > 1
      ? `<span title="見かけた日数">${icon("calendar-days")}${item.days} 日</span>`
      : "";
  return `<div class="seen-meta">${renderFacts(item.entry)}${days}${item.vias.map(viaBadge).join("")}<time title="最後に見かけた日">${item.day}</time></div>`;
}

function renderArticle(item: SeenItem, view: ItemsView): string {
  const facts = renderFacts(item.entry);
  const host = hostOf(item.url ?? "").replace(/^www\./, "");
  // Many of the older articles were stored with a cut-off address as the name.
  const unnamed =
    !item.entry && host !== "" && item.name.startsWith(host) ? item.description : null;
  const title = unnamed || item.name;
  const about = unnamed ? "" : item.description;
  return `<li class="seen-article">
  <div><h3>${outLink(item.url, `${siteIcon(hostOf(item.url ?? ""))}${escapeHtml(title)}`)}</h3>
  ${about ? `<p>${escapeHtml(about)}</p>` : ""}
  <div class="seen-meta">${escapeHtml(host)}${facts}${item.vias.map(viaBadge).join("")}</div></div>
  ${renderPromotion(item, view)}
</li>`;
}

function renderCard(item: SeenItem, view: ItemsView): string {
  return `<li class="seen-card">
  <div class="seen-card-head"><h3>${outLink(item.url, escapeHtml(item.name))}</h3>${renderPromotion(item, view)}</div>
  <p>${escapeHtml(item.description ?? "")}</p>
  ${seenMeta(item)}
</li>`;
}

function renderTerm(item: SeenItem): string {
  return `<div class="seen-term"><dt>${escapeHtml(item.name)}</dt><dd>${escapeHtml(item.description ?? "")}${seenMeta(item)}</dd></div>`;
}

// A page that starts in the middle of a day goes on without repeating the date.
function renderArticles(view: ItemsView): string {
  const html: string[] = [];
  let day = view.list.previous?.day;
  let rows: string[] = [];
  const flush = () => {
    if (rows.length) html.push(`<ul class="seen-articles">${rows.join("\n")}</ul>`);
    rows = [];
  };
  for (const item of view.list.items) {
    if (item.day !== day) {
      flush();
      html.push(`<h2 class="seen-day"><time>${item.day}</time></h2>`);
      day = item.day;
    }
    rows.push(renderArticle(item, view));
  }
  flush();
  return html.join("\n");
}

export const SEEN_PAGES: Record<SeenKind, { path: string; label: string; icon: IconName }> = {
  article: { path: "/articles", label: "記事", icon: "newspaper" },
  repo: { path: "/repos", label: "リポジトリ", icon: "git-fork" },
  tool: { path: "/tools", label: "ツール", icon: "wrench" },
  term: { path: "/terms", label: "用語", icon: "book-open" },
};

function renderItemRows(view: ItemsView): string {
  const { list, filter } = view;
  const { items } = list;
  if (items.length === 0) {
    return filter.offset > 0 ? "" : `<p class="empty">条件に合うものがありません</p>`;
  }
  const rows =
    filter.kind === "article"
      ? renderArticles(view)
      : filter.kind === "term"
        ? `<dl class="seen-terms">${items.map(renderTerm).join("\n")}</dl>`
        : `<ul class="seen-cards">${items.map((item) => renderCard(item, view)).join("\n")}</ul>`;
  if (!list.hasMore) return rows;

  const query = new URLSearchParams({ offset: String(filter.offset + filter.limit) });
  if (filter.via) query.set("via", filter.via);
  if (filter.from) query.set("from", filter.from);
  if (filter.to) query.set("to", filter.to);
  return `${rows}
<div class="more-rows" hx-get="${SEEN_PAGES[filter.kind].path}?${escapeHtml(query.toString())}" hx-trigger="intersect once" hx-select="#item-rows > *" hx-swap="outerHTML"></div>`;
}

export function renderItemsPage(view: ItemsView): string {
  const { list, filter, vias } = view;
  const { path, label, icon: name } = SEEN_PAGES[filter.kind];
  const body = `<h1 class="sr-only">${label}</h1>
<form class="toolbar" id="item-toolbar" action="${path}" hx-get="${path}" hx-sync="this:replace" hx-trigger="${FILTER_TRIGGER}" hx-target="#item-rows" hx-select="#item-rows" hx-swap="outerHTML" hx-select-oob="#item-toolbar" hx-push-url="true">
  <span class="seen-total" title="件数">${icon(name)}<b>${NUMBER.format(list.total)}</b></span>
  ${renderViaSelect(vias, filter.via)}
  ${renderDateRange(filter)}
</form>
<div id="item-rows">${renderItemRows(view)}</div>`;
  return layout(label, body, { current: path });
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
    const url = safeHref(h.url);
    const link =
      h.topic_id !== null
        ? `<a href="/#topic-${h.topic_id}">${escapeHtml(h.heading)}</a>`
        : url
          ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(h.heading)}</a>`
          : escapeHtml(h.heading);
    const meta = [h.vias.map(viaLabel).join("、"), h.period_end ?? ""].filter(Boolean).join(" · ");
    return `<li class="hit">
  <span class="hit-kind kind-${h.kind}" title="${kindLabel}">${icon(h.kind === "topic" ? "file-text" : "link")}<span class="sr-only">${kindLabel}</span></span>
  <div class="hit-body">
    ${link}
    <div class="hit-meta">${escapeHtml(meta)}</div>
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
