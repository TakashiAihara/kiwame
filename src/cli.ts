#!/usr/bin/env bun
import { Command } from "commander";
import { readFileSync } from "node:fs";
import { apiFetch, resolveApiOptions, ApiError, type ApiClientOptions } from "./api-client.ts";
import { OutlineApi } from "./outline.ts";
import { buildImportPlan } from "./import-outline.ts";
import { parseOutlineDocument, type OutlineDocRef } from "./parse-outline.ts";
import { loadConfig } from "./config.ts";
import type { MarkdownDigestInput } from "./schema.ts";

const program = new Command();
program
  .name("kiwame")
  .description("Feed digest CLI — publish, export, settings, Outline import")
  .option("--api-url <url>", "kiwame API base URL (env KIWAME_API_URL)")
  .option("--token <token>", "API token (env KIWAME_API_TOKEN)")
  .showHelpAfterError();

function opts(c: Command): ApiClientOptions {
  const o = c.optsWithGlobals() as { apiUrl?: string; token?: string };
  return resolveApiOptions({ apiUrl: o.apiUrl, token: o.token });
}

function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

program
  .command("publish")
  .description("Register an ingest-format JSON file via POST /digests")
  .argument("<file>", "path to ingest JSON")
  .action(async (file: string, _o: unknown, cmd: Command) => {
    let body: unknown;
    try {
      body = JSON.parse(readFileSync(file, "utf8"));
    } catch (err) {
      console.error(`cannot read ${file}: ${err instanceof Error ? err.message : err}`);
      process.exit(1);
    }
    try {
      const result = await apiFetch(opts(cmd), "/digests", { method: "POST", body });
      printJson(result);
    } catch (err) {
      if (err instanceof ApiError) {
        console.error(err.message);
        process.exit(1);
      }
      throw err;
    }
  });

program
  .command("publish-md <file>")
  .description("Register a digest from pipeline markdown (doc.md, optional seen list)")
  .requiredOption("--feed <feed>", "feed identifier")
  .requiredOption("--title <title>", "digest title")
  .option("--seen <file>", "markdown file with the 見かけたもの items table")
  .option("--period-start <date>", "override period start (YYYY-MM-DD)")
  .option("--period-end <date>", "override period end (YYYY-MM-DD)")
  .action(
    async (
      file: string,
      o: {
        feed: string;
        title: string;
        seen?: string;
        periodStart?: string;
        periodEnd?: string;
      },
      cmd: Command,
    ) => {
      const read = (path: string): string => {
        try {
          return readFileSync(path, "utf8");
        } catch (err) {
          console.error(`cannot read ${path}: ${err instanceof Error ? err.message : err}`);
          process.exit(1);
        }
      };
      const text = read(file);
      const seenText = o.seen === undefined ? undefined : read(o.seen);
      const parent: OutlineDocRef = {
        id: "publish-md",
        title: o.title,
        text,
        updatedAt: new Date().toISOString(),
      };
      const children: OutlineDocRef[] =
        seenText === undefined ? [] : [{ id: "seen", title: "見かけたもの", text: seenText }];
      const outcome = parseOutlineDocument(parent, children);
      if (outcome.kind === "skip") {
        console.error(`publish-md: ${outcome.reason}`);
        process.exit(1);
      }
      const d = outcome.digest;
      const payload: MarkdownDigestInput = {
        feed: o.feed,
        title: o.title,
        topics: d.topics,
        items: d.items,
      };
      if (o.periodStart !== undefined && o.periodEnd !== undefined) {
        payload.period = {
          label: `${o.periodStart} 〜 ${o.periodEnd}`,
          start: o.periodStart,
          end: o.periodEnd,
        };
      } else if (d.period !== undefined) {
        payload.period = d.period;
      }
      if (d.generated_at !== undefined) payload.generated_at = d.generated_at;
      try {
        const client = opts(cmd);
        const result = await apiFetch<{ document_id: string }>(client, "/digests", {
          method: "POST",
          body: payload,
        });
        // The 管理データ "次回の起点" is the feed's crawl cursor; publishing a
        // digest advances it, mirroring how the Outline doc used to carry it.
        let cursor: string | null = null;
        if (d.next_since !== undefined) {
          await apiFetch(client, "/settings", {
            method: "PUT",
            body: { key: `cursor.${o.feed}`, value: d.next_since },
          });
          cursor = d.next_since;
        }
        printJson({
          document_id: result.document_id,
          topics: d.topics.length,
          items: d.items.length,
          cursor,
        });
      } catch (err) {
        if (err instanceof ApiError) {
          console.error(err.message);
          process.exit(1);
        }
        throw err;
      }
    },
  );

const exportCmd = program.command("export").description("Export data from the API");

exportCmd
  .command("triage")
  .description("Export triage rows (interest / task / comment / read)")
  .option("--since <iso>", "only rows updated at or after this timestamp")
  .option("--feed <feed>", "limit to one feed")
  .action(async (o: { since?: string; feed?: string }, cmd: Command) => {
    const params = new URLSearchParams();
    if (o.since) params.set("since", o.since);
    if (o.feed) params.set("feed", o.feed);
    const qs = params.size ? `?${params}` : "";
    const result = await apiFetch<{ rows: unknown[] }>(opts(cmd), `/export/triage${qs}`);
    printJson(result.rows);
  });

exportCmd
  .command("digest")
  .description("Export one digest's full content")
  .requiredOption("--id <id>", "document id")
  .action(async (o: { id: string }, cmd: Command) => {
    const result = await apiFetch<{ document: unknown }>(
      opts(cmd),
      `/digests/${encodeURIComponent(o.id)}`,
    );
    printJson(result.document);
  });

exportCmd
  .command("digests")
  .description("Export digest contents, optionally since a date")
  .option("--since <date>", "only digests whose period ends at or after this date")
  .action(async (o: { since?: string }, cmd: Command) => {
    const qs = o.since ? `?since=${encodeURIComponent(o.since)}` : "";
    const result = await apiFetch<{ documents: unknown[] }>(opts(cmd), `/export/digests${qs}`);
    printJson(result.documents);
  });

program
  .command("suggestions")
  .description("List task candidates and questions, each with its topic body and source URLs")
  .option("--kind <kind>", "task or question")
  .option("--status <status>", "candidate, dispatched, done or dismissed")
  .option("--unanswered", "only questions waiting for an answer")
  .action(async (o: { kind?: string; status?: string; unanswered?: boolean }, cmd: Command) => {
    const params = new URLSearchParams();
    if (o.kind) params.set("kind", o.kind);
    if (o.status) params.set("status", o.status);
    if (o.unanswered) params.set("unanswered", "1");
    const result = await apiFetch<{ suggestions: unknown[] }>(opts(cmd), `/suggestions?${params}`);
    printJson(result.suggestions);
  });

program
  .command("page-requests")
  .description("List what still needs a page: asked for, or seen on several days")
  .action(async (_o: unknown, cmd: Command) => {
    printJson((await apiFetch<{ requests: unknown[] }>(opts(cmd), "/page-requests")).requests);
  });

program
  .command("decline-page")
  .description("Record that something needs no page, so that it is not listed again")
  .argument("<url>", "its address")
  .argument("<title>", "its name")
  .action(async (url: string, title: string, _o: unknown, cmd: Command) => {
    printJson(
      await apiFetch(opts(cmd), "/page-requests", {
        method: "POST",
        body: { url, title, status: "declined" },
      }),
    );
  });

program
  .command("coverage")
  .description("Show which places were researched on which days")
  .requiredOption("--from <date>", "first day (YYYY-MM-DD)")
  .requiredOption("--to <date>", "last day (YYYY-MM-DD)")
  .option("--missing", "only the days and places not done yet")
  .action(async (o: { from: string; to: string; missing?: boolean }, cmd: Command) => {
    const params = new URLSearchParams({ from: o.from, to: o.to });
    const result = await apiFetch<{ coverage: { done: boolean }[] }>(
      opts(cmd),
      `/coverage?${params}`,
    );
    printJson(o.missing ? result.coverage.filter((row) => !row.done) : result.coverage);
  });

program
  .command("result")
  .description("Write back an answer or a new status for one suggestion")
  .argument("<id>", "suggestion id")
  .option("--answer <text>", "answer as plain text")
  .option("--status <status>", "candidate, dispatched, done or dismissed")
  .action(async (id: string, o: { answer?: string; status?: string }, cmd: Command) => {
    const result = await apiFetch(opts(cmd), `/suggestions/${encodeURIComponent(id)}/result`, {
      method: "POST",
      body: o,
    });
    printJson(result);
  });

const settingsCmd = program.command("settings").description("Read and write user settings");

settingsCmd
  .command("get")
  .description("Print a setting value (or all settings)")
  .argument("[key]", "setting key")
  .action(async (key: string | undefined, _o: unknown, cmd: Command) => {
    const result = await apiFetch<{ settings: Record<string, unknown> }>(opts(cmd), "/settings");
    if (key === undefined) {
      printJson(result.settings);
    } else if (key in result.settings) {
      printJson(result.settings[key]);
    } else {
      console.error(`setting not found: ${key}`);
      process.exit(1);
    }
  });

settingsCmd
  .command("set")
  .description("Set a setting to a JSON value")
  .argument("<key>", "setting key")
  .argument("<json>", "JSON value")
  .action(async (key: string, json: string, _o: unknown, cmd: Command) => {
    let value: unknown;
    try {
      value = JSON.parse(json);
    } catch {
      console.error(`not valid JSON: ${json}`);
      process.exit(1);
    }
    const result = await apiFetch(opts(cmd), "/settings", { method: "PUT", body: { key, value } });
    printJson(result);
  });

program
  .command("import-outline")
  .description("One-shot migration: parse Outline digest docs and register them via the API")
  .option("--dry-run", "build the import plan without posting")
  .option("--collection <id>", "limit to one Outline collection id (repeatable)", collect, [])
  .option("--limit <n>", "process at most N parent documents", Number)
  .action(async (o: { dryRun?: boolean; collection: string[]; limit?: number }, cmd: Command) => {
    const config = loadConfig();
    if (!config.outlineApiKey) {
      console.error("OUTLINE_API_KEY or OUTLINE_HOME_API_KEY is required for import-outline");
      process.exit(1);
    }
    const api = new OutlineApi(config.outlineApiUrl, config.outlineApiKey);
    const planOpts: { collections?: readonly string[]; limit?: number } = {};
    if (o.collection.length) planOpts.collections = o.collection;
    if (o.limit !== undefined) planOpts.limit = o.limit;
    const plan = await buildImportPlan(api, planOpts);
    const summary = plan.candidates.map((c) => ({
      outline_doc_id: c.outlineDocId,
      title: c.title,
      collection: c.collection,
      feed: c.digest.feed,
      period: c.digest.period ?? null,
      topics: c.digest.topics.length,
      items: c.digest.items.length,
      triaged: c.digest.topics.filter((t) => t.triage).length,
    }));
    if (o.dryRun) {
      printJson({ mode: "dry-run", candidates: summary, skipped: plan.skipped });
      return;
    }
    const client = opts(cmd);
    const results: {
      outline_doc_id: string;
      title: string;
      ok: boolean;
      detail?: unknown;
      error?: string;
    }[] = [];
    for (const candidate of plan.candidates) {
      try {
        const res = await apiFetch<{ document_id: string }>(client, "/digests", {
          method: "POST",
          body: candidate.digest,
        });
        results.push({
          outline_doc_id: candidate.outlineDocId,
          title: candidate.title,
          ok: true,
          detail: res,
        });
      } catch (err) {
        results.push({
          outline_doc_id: candidate.outlineDocId,
          title: candidate.title,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    const failed = results.filter((r) => !r.ok);
    const okIds = new Set(results.filter((r) => r.ok).map((r) => r.outline_doc_id));
    // Carry over each feed's crawl cursor: the newest 次回の起点 among the
    // docs that actually imported becomes settings cursor.<feed>, so the
    // publish skills can resume where Outline left off.
    const cursors = new Map<string, string>();
    for (const c of plan.candidates) {
      if (c.next_since === undefined || !okIds.has(c.outlineDocId)) continue;
      const feed = c.digest.feed;
      const current = cursors.get(feed);
      if (current === undefined || c.next_since > current) {
        cursors.set(feed, c.next_since);
      }
    }
    const cursorResults: Record<string, string> = {};
    for (const [feed, value] of cursors) {
      await apiFetch(client, "/settings", {
        method: "PUT",
        body: { key: `cursor.${feed}`, value },
      });
      cursorResults[feed] = value;
    }
    printJson({
      imported: results.length - failed.length,
      failed: failed.length,
      skipped: plan.skipped,
      failures: failed,
      cursors: cursorResults,
    });
    if (failed.length > 0) process.exit(1);
  });

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

await program.parseAsync();
