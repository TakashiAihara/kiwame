const reader = document.getElementById("reader");
const listPane = document.querySelector(".topic-list");
const rows = () => [...document.querySelectorAll(".row")];
const rowOf = (id) => document.getElementById(`row-${id}`);
const topicOf = (id) => document.getElementById(`topic-${id}`);
const idOf = (row) => row.id.slice("row-".length);
const idInHash = () => location.hash.match(/^#topic-(\d+)$/)?.[1] ?? null;

let currentId = null;

// ---- loading topics ----

const loading = new Map();

// Resolves to the topic's article, fetched once and then kept in the page.
function load(id) {
  const existing = topicOf(id);
  if (existing) return Promise.resolve(existing);
  if (loading.has(id)) return loading.get(id);

  const request = fetch(`/topics/${id}`)
    .then(async (response) => {
      // An expired session answers with the login page.
      if (!response.ok || response.redirected) throw new Error(String(response.status));
      reader.insertAdjacentHTML("beforeend", await response.text());
      const topic = topicOf(id);
      topic.hidden = id !== currentId;
      unread.set(id, isUnread(topic.querySelector(".triage")));
      window.htmx.process(topic);
      updateCounts();
      return topic;
    })
    .catch(() => {
      showSaveError("話題を読み込めませんでした。ページを再読み込みしてください。");
      return null;
    })
    .finally(() => loading.delete(id));
  loading.set(id, request);
  return request;
}

// ---- unread count ----

// Topics seen so far in this page, so that each change moves the server's
// count by one instead of counting rows that may not be loaded.
const unread = new Map();
const isUnread = (element) => element.dataset.untriaged === "true";

function noteUnread(id, value) {
  const before = unread.get(id);
  unread.set(id, value);
  if (before === undefined || before === value) return;

  const count = document.querySelector("#left-count [data-left]");
  count.textContent = String(Number(count.textContent) + (value ? 1 : -1));
  updateCounts();
}

function updateCounts() {
  const count = document.querySelector("#left-count [data-left]");
  if (!count) return;

  const bar = document.getElementById("done-bar");
  bar.value = bar.max - Number(count.textContent);
  for (const left of document.querySelectorAll(".back [data-left]")) {
    left.textContent = count.textContent;
  }
}

// ---- picking a topic ----

// Marks without an htmx swap: a swap here could replace a star button while
// its own request is in flight and drop the answer.
async function markRead(id) {
  const topic = await load(id);
  if (!topic || !isUnread(topic.querySelector(".triage"))) return;

  const response = await fetch(`/api/v1/topics/${id}/triage`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ read: true }),
  }).catch(() => null);
  if (!response?.ok) {
    showSaveError("既読を保存できませんでした。ページを再読み込みしてください。");
    return;
  }

  topic.querySelector(".triage").dataset.untriaged = "false";
  const mark = rowOf(id)?.querySelector(".mark");
  if (mark) mark.dataset.untriaged = "false";
  const button = topic.querySelector('[id^="read-"]');
  button.classList.add("on");
  button.setAttribute("aria-pressed", "true");
  button.setAttribute("hx-vals", '{"read":false}');
  noteUnread(id, false);
}

// The first topic appears without being picked, so it counts as read only
// once the reader moves on from it.
let shownUnpicked = null;

function show(id, picked = true) {
  const previous = currentId;
  currentId = id;
  if (shownUnpicked && picked) markRead(shownUnpicked);
  shownUnpicked = picked ? null : id;
  if (picked && previous !== id) markRead(id);

  if (previous && previous !== id) {
    rowOf(previous)?.removeAttribute("aria-current");
    if (topicOf(previous)) topicOf(previous).hidden = true;
  }
  const row = rowOf(id);
  row?.setAttribute("aria-current", "true");
  row?.scrollIntoView({ block: "nearest" });
  load(id).then((topic) => {
    if (topic) topic.hidden = id !== currentId;
  });
  const next = row?.nextElementSibling;
  if (next?.matches(".row")) load(idOf(next));
}

// The hash is the selection, so the phone's back button returns to the list.
function showFromHash() {
  if (!reader) return;

  const id = idInHash();
  document.body.classList.toggle("reading", id !== null);
  const first = rows()[0];
  if (id) show(id);
  else if (first && !currentId) show(idOf(first), false);
}

function step(delta) {
  const all = rows();
  const index = all.findIndex((row) => idOf(row) === currentId);
  const next = index < 0 ? all[0] : all[index + delta];
  if (!next) return;

  history.replaceState(history.state, "", next.hash);
  showFromHash();
  load(idOf(next)).then((topic) => {
    if (idOf(next) === currentId) topic?.focus({ preventScroll: true });
  });
}

window.addEventListener("hashchange", showFromHash);
document.addEventListener("click", (event) => {
  const button = event.target.closest("[data-step]");
  if (button) step(Number(button.dataset.step));
});

// A new filter or order: start again from the top of the new list.
function onNewList() {
  listPane.scrollTop = 0;
  if (currentId && topicOf(currentId)) topicOf(currentId).hidden = true;
  currentId = null;
  shownUnpicked = null;
  const first = rows()[0];
  if (first) show(idOf(first), false);
}

document.addEventListener("htmx:afterSettle", (event) => {
  const triage = event.target.closest?.(".triage");
  if (triage) noteUnread(triage.id.slice("triage-".length), isUnread(triage));
  if (event.target.id === "topic-rows") onNewList();
});

// ---- keyboard ----

document.addEventListener("keydown", async (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
  if (!currentId) return;

  const id = currentId;
  if (event.target.closest("input, select, textarea")) {
    if (event.key === "Escape") topicOf(id)?.focus({ preventScroll: true });
    return;
  }
  if (event.key === "j" || event.key === "k") {
    step(event.key === "j" ? 1 : -1);
    return;
  }
  const opensMore = event.key === "Enter" && !event.target.closest("a, button, summary");
  if (!/^[1-5rtcq]$/.test(event.key) && !opensMore) return;

  event.preventDefault();
  const rates = /^[1-5]$/.test(event.key);
  // Move on at once; the rating goes to the topic that was open.
  if (rates) step(1);
  const topic = await load(id);
  if (!topic) return;

  const press = (name) => topic.querySelector(`[id^="${name}-"]`);
  if (rates) {
    // Clicking the current star clears it; a key press only confirms it.
    const star = press(`star${event.key}`);
    if (star.getAttribute("aria-pressed") !== "true") star.click();
  } else if (event.key === "r") press("read").click();
  else if (event.key === "t") press("task").click();
  else if (event.key === "c") topic.querySelector('input[name="comment"]').focus();
  else if (event.key === "q") topic.querySelector('input[name="title"]').focus();
  else {
    const more = topic.querySelector(".more");
    if (more) more.open = !more.open;
  }
});

// ---- theme ----

const themeToggle = document.getElementById("theme-toggle");
const systemDark = matchMedia("(prefers-color-scheme: dark)");
const isDark = () =>
  (document.documentElement.dataset.theme ?? (systemDark.matches ? "dark" : "light")) === "dark";

function labelTheme() {
  themeToggle.title = isDark() ? "明るくする" : "暗くする";
  themeToggle.setAttribute("aria-label", themeToggle.title);
}

themeToggle.addEventListener("click", () => {
  const theme = isDark() ? "light" : "dark";
  document.documentElement.dataset.theme = theme;
  localStorage.setItem("theme", theme);
  labelTheme();
});
systemDark.addEventListener("change", labelTheme);
labelTheme();

// ---- saving ----

const saveError = document.getElementById("save-error");

function showSaveError(message) {
  saveError.textContent = message;
  saveError.hidden = false;
}

document.addEventListener("htmx:afterRequest", (event) => {
  if (event.detail.successful) saveError.hidden = true;
});
document.addEventListener("htmx:sendError", () => {
  showSaveError("サーバーに届きませんでした。直前の操作は保存されていません。");
});
document.addEventListener("htmx:responseError", (event) => {
  showSaveError(
    event.detail.xhr.status === 401
      ? "ログインが切れています。直前の操作は保存されていません。ページを再読み込みしてください。"
      : `エラー (${event.detail.xhr.status}) のため、直前の操作は反映されていません。`,
  );
});

// Last, because opening a topic from a link already saves its read mark.
updateCounts();
showFromHash();
