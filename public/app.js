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
      clearSaveError(`load-${id}`);
      return topic;
    })
    .catch(() => {
      // The next topic is loaded ahead; its failure matters once it is opened.
      if (id === currentId) {
        showSaveError(
          "話題を読み込めませんでした。別の話題を開いてから戻るか、ページを再読み込みしてください。",
          `load-${id}`,
        );
      }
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

// How often the reader has rated or marked each topic by hand, so that an
// automatic mark answered late does not paint over what they chose since.
const handled = new Map();
const marking = new Set();

// Marks without an htmx swap: a swap here could replace a star button while
// its own request is in flight and drop the answer.
async function markRead(id) {
  const topic = await load(id);
  if (!topic || marking.has(id) || !isUnread(topic.querySelector(".triage"))) return;

  marking.add(id);
  const before = handled.get(id);
  const response = await fetch(`/api/v1/topics/${id}/triage`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ read: true }),
  }).catch(() => null);
  marking.delete(id);
  if (!response?.ok) {
    showSaveError("既読を保存できませんでした。ページを再読み込みしてください。", `mark-${id}`);
    return;
  }
  clearSaveError(`mark-${id}`);

  if (handled.get(id) !== before) return;

  topic.querySelector(".triage").dataset.untriaged = "false";
  const mark = rowOf(id)?.querySelector(".mark");
  if (mark) mark.dataset.untriaged = "false";
  const button = topic.querySelector('[id^="read-"]');
  button.classList.add("on");
  button.setAttribute("aria-pressed", "true");
  button.setAttribute("hx-vals", '{"read":false}');
  button.title = "未読に戻す";
  button.setAttribute("aria-label", button.title);
  noteUnread(id, false);
}

// The first topic appears without being picked, so it counts as read only when
// the reader steps on from it. Picking another row says nothing about it, and
// on a phone it is not even on the screen.
let shownUnpicked = null;

function show(id, picked = true) {
  const previous = currentId;
  currentId = id;
  if (picked && (previous !== id || shownUnpicked === id)) markRead(id);
  shownUnpicked = picked ? null : id;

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

  // Moving by key can stop short of the element that loads more rows.
  const more = document.querySelector(".more-rows");
  if (more && row && rows().indexOf(row) >= rows().length - 10) {
    window.htmx.trigger(more, "intersect");
  }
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

  if (shownUnpicked && !handled.has(shownUnpicked)) markRead(shownUnpicked);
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
  updateCounts();
  const first = rows()[0];
  if (first) show(idOf(first), false);
}

document.addEventListener("htmx:beforeRequest", (event) => {
  const id = event.detail.requestConfig.path.match(/\/topics\/(\d+)\/triage$/)?.[1];
  if (id) handled.set(id, (handled.get(id) ?? 0) + 1);
});

// A saved comment sends back only the mark, which says whether the topic counts
// as read now.
document.addEventListener("htmx:oobAfterSwap", (event) => {
  const [, id] = event.detail.elt?.id?.match(/^mark-(\d+)$/) ?? [];
  if (!id) return;

  const value = isUnread(document.getElementById(`mark-${id}`));
  const triage = topicOf(id)?.querySelector(".triage");
  if (triage) triage.dataset.untriaged = String(value);
  noteUnread(id, value);
});

document.addEventListener("htmx:afterSettle", (event) => {
  const triage = event.target.closest?.(".triage");
  if (triage) {
    const id = triage.id.slice("triage-".length);
    noteUnread(id, isUnread(triage));
    if (!isUnread(triage)) clearSaveError(`mark-${id}`);
  }
  if (event.target.id === "topic-rows") onNewList();

  // A topic that joined the list meanwhile pushes rows already here onto the next page.
  for (const row of rows()) if (rowOf(idOf(row)) !== row) row.remove();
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
  // The rating itself takes the topic off the unread list.
  if (rates) handled.set(id, (handled.get(id) ?? 0) + 1);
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

// What failed and has not succeeded since, the latest last: one success must
// not hide another loss.
const failures = new Map();

function showSaveError(message, what) {
  failures.delete(what);
  failures.set(what, message);
  renderSaveError();
}
function clearSaveError(what) {
  if (failures.delete(what)) renderSaveError();
}
function renderSaveError() {
  saveError.textContent = [...failures.values()].at(-1) ?? "";
  saveError.hidden = failures.size === 0;
}

// Which control sent a request, the five stars being one. After a swap the
// event's own element is no longer the sender.
function senderOf({ requestConfig: { path, elt } }) {
  return `${path} ${elt.id.replace(/^star\d/, "star") || elt.name || ""}`;
}

// The element that loads more rows fires once, so a failed one is put back.
function retryMoreRows(element) {
  if (!element.matches(".more-rows")) return false;

  showSaveError("続きを読み込めませんでした。5 秒後にもう一度試します。", "more-rows");
  setTimeout(() => {
    clearSaveError("more-rows");
    // Another filter was chosen meanwhile.
    if (!element.isConnected) return;
    const again = element.cloneNode(true);
    element.replaceWith(again);
    window.htmx.process(again);
  }, 5000);
  return true;
}

document.addEventListener("htmx:afterRequest", ({ detail }) => {
  if (detail.successful) clearSaveError(senderOf(detail));
});
document.addEventListener("htmx:sendError", ({ detail }) => {
  if (retryMoreRows(detail.elt)) return;
  showSaveError("サーバーに届きませんでした。直前の操作は保存されていません。", senderOf(detail));
});
document.addEventListener("htmx:responseError", (event) => {
  if (event.detail.xhr.status !== 401 && retryMoreRows(event.detail.elt)) return;
  showSaveError(
    event.detail.xhr.status === 401
      ? "ログインが切れています。直前の操作は保存されていません。ページを再読み込みしてください。"
      : `エラー (${event.detail.xhr.status}) のため、直前の操作は反映されていません。`,
    senderOf(event.detail),
  );
});

// ---- date filter ----

// While a date is typed, the browser reports a change for every digit that
// makes some valid date. Wait until the field is left; a date picked from the
// calendar applies at once.
function applyDates(form) {
  const typed = [...form.querySelectorAll("[data-typing]")];
  for (const field of typed) delete field.dataset.typing;
  typed
    .find((field) => field.value !== field.defaultValue)
    ?.dispatchEvent(new Event("change", { bubbles: true }));
}
document.addEventListener("keydown", (event) => {
  if (event.target.type !== "date" || event.key === "Tab") return;
  if (event.key === "Enter") {
    event.preventDefault();
    applyDates(event.target.form);
  } else event.target.dataset.typing = "true";
});
// Going on to the other date, the two apply together: an answer to the first
// alone would replace the second while it is typed.
document.addEventListener("focusout", ({ target, relatedTarget }) => {
  if (target.type === "date" && relatedTarget?.type !== "date") applyDates(target.form);
});

// Last, because opening a topic from a link already saves its read mark.
updateCounts();
showFromHash();
