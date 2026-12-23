const rows = [...document.querySelectorAll(".row")];
const topicOf = (row) => document.getElementById(row.id.replace("row-", "topic-"));
const isUntriaged = (row) => row.querySelector(".mark").dataset.untriaged === "true";
const current = () => rows.find((row) => row.getAttribute("aria-current") === "true");

// ---- picking a topic ----

// Marks without an htmx swap: a swap here could replace a star button while
// its own request is in flight and drop the answer.
async function markRead(row) {
  if (!isUntriaged(row)) return;

  const mark = row.querySelector(".mark");
  const button = topicOf(row).querySelector('[id^="read-"]');
  const response = await fetch(button.getAttribute("hx-patch"), {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ read: true }),
  }).catch(() => null);
  if (!response?.ok) {
    showSaveError("既読を保存できませんでした。ページを再読み込みしてください。");
    return;
  }

  mark.dataset.untriaged = "false";
  button.classList.add("on");
  button.setAttribute("aria-pressed", "true");
  button.setAttribute("hx-vals", '{"read":false}');
  updateCounts();
}

// The first topic appears without being picked, so it counts as read only
// once the reader moves on from it.
let shownUnpicked = null;

function show(row, picked = true) {
  const previous = current();
  if (shownUnpicked && picked) markRead(shownUnpicked);
  shownUnpicked = picked ? null : row;
  if (picked && previous !== row) markRead(row);
  if (previous && previous !== row) {
    previous.removeAttribute("aria-current");
    topicOf(previous).hidden = true;
  }
  row.setAttribute("aria-current", "true");
  topicOf(row).hidden = false;
  row.scrollIntoView({ block: "nearest" });
}

// The hash is the selection, so the phone's back button returns to the list.
function showFromHash() {
  const row = rows.find((r) => r.hash === location.hash);
  document.body.classList.toggle("reading", row !== undefined);
  if (row) show(row);
  else if (rows[0] && !current()) show(rows[0], false);
}

function step(delta) {
  const visible = rows.filter((row) => !row.hidden);
  const index = visible.indexOf(current());
  const next = index < 0 ? visible[0] : visible[index + delta];
  if (!next) return;

  history.replaceState(null, "", next.hash);
  showFromHash();
  topicOf(next).focus({ preventScroll: true });
}

window.addEventListener("hashchange", showFromHash);

for (const button of document.querySelectorAll("[data-step]")) {
  button.addEventListener("click", () => step(Number(button.dataset.step)));
}

// ---- counts and filters ----

function updateCounts() {
  if (rows.length === 0) return;

  const untriaged = rows.filter(isUntriaged).length;
  for (const left of document.querySelectorAll("[data-left]")) left.textContent = String(untriaged);
  document.getElementById("done-bar").value = rows.length - untriaged;
}
updateCounts();

// Runs only when a filter is clicked, so a topic that has just been triaged
// stays in the list instead of vanishing.
function applyFilters() {
  const untriagedOnly =
    document.querySelector("[data-filter-untriaged]").getAttribute("aria-pressed") === "true";
  const category = document.querySelector('[data-filter-category][aria-pressed="true"]');
  for (const row of rows) {
    row.hidden =
      (untriagedOnly && !isUntriaged(row)) ||
      (category !== null && row.dataset.category !== category.dataset.filterCategory);
  }
  const first = rows.find((row) => !row.hidden);
  document.getElementById("no-match").hidden = first !== undefined;
  if (first && current().hidden) show(first, false);
}

for (const chip of document.querySelectorAll(".chip")) {
  chip.addEventListener("click", () => {
    const pressed = chip.getAttribute("aria-pressed") === "true";
    if ("filterCategory" in chip.dataset) {
      for (const other of document.querySelectorAll("[data-filter-category]")) {
        other.setAttribute("aria-pressed", "false");
      }
    }
    chip.setAttribute("aria-pressed", String(!pressed));
    applyFilters();
  });
}

// ---- sorting ----

const sortSelect = document.getElementById("sort");

function applySort() {
  const key = sortSelect.value;
  const scores = new Map(rows.map((row) => [row, JSON.parse(row.dataset.scores)]));
  const value = (row, name) => scores.get(row)[name] ?? 0;
  rows.sort(
    (a, b) =>
      (key === "position" ? 0 : value(b, key) - value(a, key)) ||
      (key === "position" ? 0 : value(b, "total") - value(a, "total")) ||
      a.dataset.position - b.dataset.position,
  );
  for (const row of rows) {
    row.querySelector(".score").textContent = scores.get(row)[key] ?? "";
    document.getElementById("no-match").before(row);
  }
}

if (sortSelect) {
  const saved = localStorage.getItem("sort");
  if (saved) sortSelect.value = saved;
  if (sortSelect.selectedIndex < 0) sortSelect.selectedIndex = 0;
  applySort();
  sortSelect.addEventListener("change", () => {
    localStorage.setItem("sort", sortSelect.value);
    applySort();
    const first = rows.find((row) => !row.hidden);
    if (first) show(first, false);
  });
}

// ---- keyboard ----

document.addEventListener("keydown", (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
  const row = current();
  if (!row) return;

  const topic = topicOf(row);
  if (event.target.closest("input, select, textarea")) {
    if (event.key === "Escape") topic.focus({ preventScroll: true });
    return;
  }

  const press = (name) => topic.querySelector(`[id^="${name}-"]`);
  // Clicking an active control clears it; a key press only confirms it.
  const confirm = (button) => {
    if (button.getAttribute("aria-pressed") !== "true") button.click();
    step(1);
  };
  if (event.key === "j") step(1);
  else if (event.key === "k") step(-1);
  else if (/^[1-5]$/.test(event.key)) confirm(press(`star${event.key}`));
  else if (event.key === "r") press("read").click();
  else if (event.key === "t") press("task").click();
  else if (event.key === "c") {
    event.preventDefault();
    topic.querySelector('input[name="comment"]').focus();
  } else if (event.key === "q") {
    event.preventDefault();
    topic.querySelector('input[name="title"]').focus();
  } else if (event.key === "Enter" && !event.target.closest("a, button, summary")) {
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

document.addEventListener("htmx:afterSettle", updateCounts);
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
showFromHash();
