import { Hono } from "hono";
import type { Context } from "hono";
import type { Database } from "bun:sqlite";
import {
  digestInputSchema,
  triagePatchSchema,
  tagsPutSchema,
  settingsPutSchema,
  coverageRangeSchema,
  pageRequestSchema,
  suggestionFilterSchema,
  questionInputSchema,
  suggestionResultSchema,
} from "./schema.ts";
import { coverage } from "./coverage.ts";
import { openPageRequests, setPageRequest } from "./page-requests.ts";
import { todayInJapan } from "./db.ts";
import { upsertDigest } from "./ingest.ts";
import {
  listDocuments,
  getDocument,
  getTopicDetail,
  search,
  updateTriage,
  setTopicTags,
  getSettings,
  setSetting,
  listIngestRuns,
  exportTriage,
  exportDigests,
  recordIngestRun,
  listFeeds,
  addUserQuestion,
  listSuggestions,
  setSuggestionResult,
  topicSuggestions,
} from "./store.ts";
import { renderPageRequest, renderSearchResults, renderSuggestions, renderTriage } from "./web.ts";

export type ApiEnv = { Variables: { db: Database } };

function dbOf(c: Context<ApiEnv>): Database {
  return c.get("db");
}

// htmx sends HX-Request: true; those callers get an HTML fragment to swap
// instead of the JSON document the CLI and agents consume.
function wantsHtml(c: Context<ApiEnv>): boolean {
  return c.req.header("hx-request") === "true";
}

// The CLI and agents send JSON, htmx sends a form.
async function readBody(c: Context<ApiEnv>): Promise<unknown> {
  const json = (c.req.header("content-type") ?? "").includes("application/json");
  try {
    return json ? await c.req.json() : await c.req.parseBody();
  } catch {
    return undefined;
  }
}

export function createApi(): Hono<ApiEnv> {
  const api = new Hono<ApiEnv>();

  api.post("/digests", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "body must be JSON" }, 400);
    }
    const parsed = digestInputSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "invalid digest", issues: parsed.error.issues }, 400);
    }
    const db = dbOf(c);
    try {
      const result = upsertDigest(db, parsed.data);
      recordIngestRun(db, {
        source: parsed.data.source ?? "cli",
        document_id: result.documentId,
        status: "ok",
        detail: {
          created: result.created,
          topics: result.topicsUpserted,
          topics_removed: result.topicsRemoved,
          items: result.itemsUpserted,
        },
      });
      return c.json({ document_id: result.documentId, ...result }, result.created ? 201 : 200);
    } catch (err) {
      recordIngestRun(db, {
        source: parsed.data.source ?? "cli",
        document_id: null,
        status: "error",
        detail: { error: err instanceof Error ? err.message : String(err) },
      });
      throw err;
    }
  });

  api.get("/ingest-runs", (c) => {
    return c.json({ runs: listIngestRuns(dbOf(c)) });
  });

  api.get("/digests", (c) => {
    const feed = c.req.query("feed") || undefined;
    const untriaged = c.req.query("untriaged") === "1" || c.req.query("untriaged") === "true";
    const whole = (name: string) => Math.trunc(Number(c.req.query(name))) || 0;
    const limit = Math.min(Math.max(whole("limit"), 0) || 50, 200);
    const offset = Math.min(Math.max(whole("offset"), 0), 1e9);
    const db = dbOf(c);
    const { documents, total } = listDocuments(db, { feed, untriaged, limit, offset });
    return c.json({ documents, total, limit, offset });
  });

  api.get("/digests/:id", (c) => {
    const doc = getDocument(dbOf(c), c.req.param("id"));
    if (!doc) return c.json({ error: "not found" }, 404);
    return c.json({ document: doc });
  });

  api.get("/search", (c) => {
    const q = c.req.query("q") ?? "";
    if (!q.trim()) {
      return wantsHtml(c)
        ? c.html(`<p class="empty">キーワードを入力してください</p>`)
        : c.json({ hits: [] });
    }
    const hits = search(dbOf(c), q.trim());
    if (wantsHtml(c)) return c.html(renderSearchResults(hits));
    return c.json({ hits });
  });

  api.patch("/topics/:id/triage", async (c) => {
    const topicId = Number(c.req.param("id"));
    if (!Number.isInteger(topicId)) return c.json({ error: "invalid topic id" }, 400);
    const contentType = c.req.header("content-type") ?? "";
    let body: unknown;
    if (contentType.includes("application/json")) {
      try {
        body = await c.req.json();
      } catch {
        return c.json({ error: "body must be JSON" }, 400);
      }
    } else {
      const form = await c.req.parseBody().catch(() => null);
      if (!form) return c.json({ error: "body must be a form" }, 400);
      body = formToPatch(form);
    }
    const parsed = triagePatchSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "invalid triage patch", issues: parsed.error.issues }, 400);
    }
    const db = dbOf(c);
    const triage = updateTriage(db, topicId, parsed.data);
    if (!triage) return c.json({ error: "topic not found" }, 404);
    if (wantsHtml(c)) {
      const detail = getTopicDetail(db, topicId);
      if (!detail) return c.json({ error: "topic not found" }, 404);
      return c.html(renderTriage(detail));
    }
    return c.json({ triage });
  });

  api.put("/topics/:id/tags", async (c) => {
    const topicId = Number(c.req.param("id"));
    if (!Number.isInteger(topicId)) return c.json({ error: "invalid topic id" }, 400);
    const contentType = c.req.header("content-type") ?? "";
    let body: unknown;
    if (contentType.includes("application/json")) {
      try {
        body = await c.req.json();
      } catch {
        return c.json({ error: "body must be JSON" }, 400);
      }
    } else {
      const form = await c.req.parseBody().catch(() => null);
      if (!form) return c.json({ error: "body must be a form" }, 400);
      const raw = form.tags;
      const value = Array.isArray(raw) ? raw[0] : raw;
      body = {
        tags:
          typeof value === "string"
            ? value
                .split(/[,、]/)
                .map((s) => s.trim())
                .filter(Boolean)
            : [],
      };
    }
    const parsed = tagsPutSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "invalid tags", issues: parsed.error.issues }, 400);
    }
    const db = dbOf(c);
    const detail = getTopicDetail(db, topicId);
    if (!detail) return c.json({ error: "topic not found" }, 404);
    setTopicTags(db, topicId, parsed.data.tags);
    if (wantsHtml(c)) {
      return c.html(renderTriage({ ...detail, tags: parsed.data.tags }));
    }
    return c.json({ tags: parsed.data.tags });
  });

  api.get("/topics/:id/suggestions", (c) => {
    const suggestions = topicSuggestions(dbOf(c), Number(c.req.param("id")));
    return suggestions ? c.json({ suggestions }) : c.json({ error: "topic not found" }, 404);
  });

  // The person's own question; the digest's suggestions arrive with POST /digests.
  api.post("/topics/:id/suggestions", async (c) => {
    const topicId = Number(c.req.param("id"));
    const parsed = questionInputSchema.safeParse(await readBody(c));
    if (!parsed.success) {
      return c.json({ error: "invalid question", issues: parsed.error.issues }, 400);
    }
    const db = dbOf(c);
    if (!topicSuggestions(db, topicId)) return c.json({ error: "topic not found" }, 404);
    addUserQuestion(db, topicId, parsed.data.title);
    const suggestions = topicSuggestions(db, topicId) ?? [];
    if (wantsHtml(c)) return c.html(renderSuggestions(topicId, "question", suggestions));
    return c.json({ suggestions }, 201);
  });

  api.get("/page-requests", (c) => c.json({ requests: openPageRequests(dbOf(c), todayInJapan()) }));

  api.post("/page-requests", async (c) => {
    const parsed = pageRequestSchema.safeParse(await readBody(c));
    if (!parsed.success) {
      return c.json({ error: "invalid page request", issues: parsed.error.issues }, 400);
    }
    const { url, title, item = 0 } = parsed.data;
    const status = parsed.data.status || null;
    setPageRequest(dbOf(c), { url, title, status });
    if (wantsHtml(c)) {
      return c.html(renderPageRequest({ id: item, url, title }, status ?? undefined));
    }
    return c.json({ url, status });
  });

  api.get("/coverage", (c) => {
    const parsed = coverageRangeSchema.safeParse(c.req.query());
    if (!parsed.success) {
      return c.json({ error: "invalid range", issues: parsed.error.issues }, 400);
    }
    return c.json({
      coverage: coverage(dbOf(c), parsed.data.from, parsed.data.to, todayInJapan()),
    });
  });

  api.get("/suggestions", (c) => {
    const parsed = suggestionFilterSchema.safeParse(c.req.query());
    if (!parsed.success) {
      return c.json({ error: "invalid filter", issues: parsed.error.issues }, 400);
    }
    return c.json({ suggestions: listSuggestions(dbOf(c), parsed.data) });
  });

  api.post("/suggestions/:id/result", async (c) => {
    const parsed = suggestionResultSchema.safeParse(await readBody(c));
    if (!parsed.success) {
      return c.json({ error: "invalid result", issues: parsed.error.issues }, 400);
    }
    const db = dbOf(c);
    const suggestion = setSuggestionResult(db, Number(c.req.param("id")), parsed.data);
    if (!suggestion) return c.json({ error: "suggestion not found" }, 404);
    if (wantsHtml(c)) {
      const all = topicSuggestions(db, suggestion.topic_id) ?? [];
      return c.html(renderSuggestions(suggestion.topic_id, suggestion.kind, all));
    }
    return c.json({ suggestion });
  });

  api.get("/export/triage", (c) => {
    const since = c.req.query("since") || undefined;
    const feed = c.req.query("feed") || undefined;
    return c.json({ rows: exportTriage(dbOf(c), { since, feed }) });
  });

  api.get("/export/digests", (c) => {
    const since = c.req.query("since") || undefined;
    return c.json({ documents: exportDigests(dbOf(c), { since }) });
  });

  api.get("/settings", (c) => {
    return c.json({ settings: getSettings(dbOf(c)) });
  });

  api.put("/settings", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "body must be JSON" }, 400);
    }
    const parsed = settingsPutSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "invalid settings", issues: parsed.error.issues }, 400);
    }
    setSetting(dbOf(c), parsed.data.key, parsed.data.value);
    return c.json({ key: parsed.data.key, value: parsed.data.value });
  });

  api.get("/feeds", (c) => {
    return c.json({ feeds: listFeeds(dbOf(c)) });
  });

  return api;
}

// htmx sends form-encoded fields; map them onto the triage patch shape.
// Empty string clears interest/comment; "true"/"false"/"1"/"0" become booleans.
function formToPatch(form: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(form)) {
    if (raw === undefined) continue;
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (key === "interest") {
      if (value === "" || value === "null") out.interest = null;
      else {
        const n = Number(value);
        if (Number.isInteger(n)) out.interest = n;
      }
    } else if (key === "task_flag" || key === "read") {
      out[key] = value === true || value === "true" || value === "1";
    } else if (key === "comment") {
      out.comment = typeof value === "string" && value !== "" ? value : null;
    }
  }
  return out;
}
