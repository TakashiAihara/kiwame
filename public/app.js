const rows = [...document.querySelectorAll(".topic")];
const triageOf = (row) => row.querySelector(".triage");
const isUntriaged = (row) => triageOf(row).dataset.untriaged === "true";

// ---- counts and filters ----

function updateCounts() {
  const left = document.querySelector("#left-count b");
  if (!left) return;

  const untriaged = rows.filter(isUntriaged).length;
  left.textContent = String(untriaged);
  document.getElementById("done-bar").value = rows.length - untriaged;
}

// Runs only when a filter is clicked, so a row that has just been triaged
// stays where it is instead of vanishing under the pointer.
function applyFilters() {
  const untriagedOnly =
    document.querySelector("[data-filter-untriaged]").getAttribute("aria-pressed") === "true";
  const category = document.querySelector('[data-filter-category][aria-pressed="true"]');
  for (const row of rows) {
    row.hidden =
      (untriagedOnly && !isUntriaged(row)) ||
      (category !== null && row.dataset.category !== category.dataset.filterCategory);
  }
  document.getElementById("no-match").hidden = rows.some((row) => !row.hidden);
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

// ---- keyboard ----

function focusRow(row) {
  row.querySelector("summary").focus({ preventScroll: true });
  row.scrollIntoView({ block: "nearest" });
}

function moveFrom(row, step) {
  const visible = rows.filter((r) => !r.hidden);
  const next = row ? visible[visible.indexOf(row) + step] : visible[0];
  if (next) focusRow(next);
  return next;
}

// Reading with the body open continues with the next body open.
function advance(row) {
  const details = row.querySelector("details");
  const next = moveFrom(row, 1);
  if (next && details.open) {
    details.open = false;
    next.querySelector("details").open = true;
    focusRow(next);
  }
}

document.addEventListener("keydown", (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
  if (event.target.closest("input, select, textarea")) {
    if (event.key === "Escape") event.target.closest(".topic")?.querySelector("summary").focus();
    return;
  }

  const row = document.activeElement.closest(".topic");
  if (event.key === "j" || event.key === "k") {
    moveFrom(row, event.key === "j" ? 1 : -1);
    return;
  }
  if (!row) return;

  if (/^[1-5]$/.test(event.key)) {
    const star = row.querySelector(`#star${event.key}-${row.id.slice("topic-".length)}`);
    // Clicking the current star clears it; a key press only confirms it.
    if (star.getAttribute("aria-pressed") !== "true") star.click();
    advance(row);
  } else if (event.key === "t") {
    triageOf(row).querySelector('[id^="task-"]').click();
  } else if (event.key === "r") {
    const read = triageOf(row).querySelector('[id^="read-"]');
    if (read.getAttribute("aria-pressed") !== "true") read.click();
    advance(row);
  } else if (event.key === "c") {
    event.preventDefault();
    row.querySelector("details").open = true;
    row.querySelector('input[name="comment"]').focus();
  }
});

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

// Search results link to #topic-N, whose body starts collapsed.
const linked = rows.find((row) => `#${row.id}` === location.hash);
if (linked) {
  linked.querySelector("details").open = true;
  focusRow(linked);
}
