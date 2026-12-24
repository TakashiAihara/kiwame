#!/usr/bin/env bun
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { apiFetch, ApiError, resolveApiOptions, type ApiClientOptions } from "./api-client.ts";
import type { PageRequest } from "./page-requests.ts";
import type { SuggestionListRow } from "./store.ts";

const USAGE = "usage: worker.ts --ask <command> --model <name> --reader <file>";
const JOBS_AT_ONCE = 3;
const PAGE_LIMIT = 6;
const ANSWER_ATTEMPTS = 2;
const PAGE_ATTEMPTS = 3;
const MAX_TEXT = 12000;
const MODEL_TIMEOUT_MS = 10 * 60 * 1000;
const PAGE_TEXT_TIMEOUT_MS = 3 * 60 * 1000;

// Children read text written by strangers, so they never see the API token.
const CHILD_ENV = (() => {
  const env = { ...process.env };
  delete env.KIWAME_API_TOKEN;
  return env;
})();

type Prompts = { answer: string; page: string; reader: string };
type Ctx = { api: ApiClientOptions; ask: string; model: string; prompts: Prompts };

function cli(): { ask: string; model: string; reader: string } {
  let values: { ask?: string; model?: string; reader?: string };
  try {
    ({ values } = parseArgs({
      args: process.argv.slice(2),
      options: {
        ask: { type: "string" },
        model: { type: "string" },
        reader: { type: "string" },
      },
      strict: true,
    }));
  } catch (err) {
    console.error(`${USAGE}\n${err instanceof Error ? err.message : err}`);
    process.exit(2);
  }
  if (!values.ask || !values.model || !values.reader) {
    console.error(USAGE);
    process.exit(2);
  }
  return { ask: values.ask, model: values.model, reader: values.reader };
}

function readPrompts(reader: string): Prompts {
  try {
    return {
      answer: readFileSync(join(import.meta.dir, "../prompts/answer.md"), "utf8"),
      page: readFileSync(join(import.meta.dir, "../prompts/page.md"), "utf8"),
      reader: readFileSync(reader, "utf8"),
    };
  } catch (err) {
    console.error(
      `cannot read a prompt or the reader file: ${err instanceof Error ? err.message : err}`,
    );
    process.exit(2);
  }
}

type ChildResult = { code: number | null; stdout: string; stderr: string; error: Error | null };

// Both pipes are drained as the child runs, so a chatty one cannot deadlock it.
function runChild(
  command: string,
  args: string[],
  input: string | undefined,
  timeoutMs: number,
): Promise<ChildResult> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { env: CHILD_ENV, stdio: "pipe" });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (result: ChildResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({ code: null, stdout, stderr, error: new Error(`${command} timed out`) });
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => finish({ code: null, stdout, stderr, error }));
    child.on("close", (code) => finish({ code, stdout, stderr, error: null }));
    child.stdin.on("error", () => {});
    if (input !== undefined) child.stdin.write(input);
    child.stdin.end();
  });
}

async function askModel(ctx: Ctx, prompt: string): Promise<string> {
  const res = await runChild(ctx.ask, [ctx.model], prompt, MODEL_TIMEOUT_MS);
  if (res.error) throw res.error;
  if (res.code !== 0) {
    const detail = (res.stderr || res.stdout).trim().slice(0, 200);
    throw new Error(`ask exited with ${res.code}${detail ? `: ${detail}` : ""}`);
  }
  return res.stdout;
}

function pageText(url: string, render: boolean): Promise<ChildResult> {
  return runChild("page-text", render ? [url, "--render"] : [url], undefined, PAGE_TEXT_TIMEOUT_MS);
}

const UNREADABLE_STATUS = /returned error: (401|403|404|410|451)\b/;

function isXHost(url: string): boolean {
  const host = URL.parse(url)?.hostname.replace(/^(www\.|mobile\.)+/, "") ?? "";
  return host === "x.com" || host === "twitter.com";
}

async function readPage(
  url: string,
): Promise<{ kind: "text"; text: string } | { kind: "unreadable" }> {
  const plain = await pageText(url, false);
  if (plain.error) throw plain.error;
  if (plain.code === 0) return { kind: "text", text: plain.stdout };
  if (plain.code === 1) {
    if (UNREADABLE_STATUS.test(plain.stderr)) return { kind: "unreadable" };
    throw new Error(`page-text failed: ${plain.stderr.trim().slice(0, 200)}`);
  }
  if (plain.code === 2) {
    // A rendered X page shows only its login screen, so it is never readable.
    if (isXHost(url)) return { kind: "unreadable" };
    const rendered = await pageText(url, true);
    if (rendered.error) throw rendered.error;
    if (rendered.code === 0) return { kind: "text", text: rendered.stdout };
    if (rendered.code === 2) return { kind: "unreadable" };
    throw new Error(`page-text --render failed: ${rendered.stderr.trim().slice(0, 200)}`);
  }
  throw new Error(`page-text exited with ${plain.code}: ${plain.stderr.trim().slice(0, 200)}`);
}

// A source that cannot be read is left out of the prompt.
async function sourceTexts(urls: string[]): Promise<string> {
  const texts = await Promise.all(
    urls.slice(0, 3).map(async (url) => {
      const res = await pageText(url, false);
      return res.error || res.code !== 0 ? null : `${url}\n${res.stdout.slice(0, MAX_TEXT)}`;
    }),
  );
  return texts.filter((t) => t !== null).join("\n\n") || "(読めた出典は無い)";
}

// The reply is JSON inside whatever the model wrapped around it; the texts it
// carries may hold code fences, so the span runs to the last brace.
function jsonSpan(text: string): string | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  return start >= 0 && end > start ? text.slice(start, end + 1) : null;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function answerText(value: unknown): string | null {
  const answer = asObject(value)?.["answer"];
  return typeof answer === "string" && answer.trim() !== "" ? answer : null;
}

function questionPrompt(ctx: Ctx, s: SuggestionListRow, sources: string): string {
  const topic = s.page
    ? JSON.stringify(s.page)
    : JSON.stringify({ heading: s.heading, body_md: s.body_md });
  return [
    ctx.prompts.answer,
    "## 読者",
    ctx.prompts.reader,
    "## 質問",
    s.title,
    "## 話題",
    topic,
    "## 出典の本文",
    sources,
  ].join("\n\n");
}

function pagePrompt(ctx: Ctx, req: PageRequest, text: string): string {
  return [
    ctx.prompts.page,
    "## 読者",
    ctx.prompts.reader,
    "## 材料",
    `title: ${req.title}`,
    `url: ${req.url}`,
    text.slice(0, MAX_TEXT),
  ].join("\n\n");
}

// The model fixes only what the reason names and writes the whole reply again.
function retryPrompt(base: string, reason: string, previous: string): string {
  return `${base}\n\n## 前の答えの誤り\n${reason}\n\n前の答え:\n${previous}\n\n間違っている所だけを直し、全体をもう一度出力する。`;
}

async function stillWaiting(api: ApiClientOptions, id: number): Promise<boolean> {
  const { suggestions } = await apiFetch<{ suggestions: { id: number }[] }>(
    api,
    "/suggestions?unanswered=1",
  );
  return suggestions.some((s) => s.id === id);
}

async function stillRequested(api: ApiClientOptions, url: string): Promise<boolean> {
  const { requests } = await apiFetch<{ requests: PageRequest[] }>(api, "/page-requests");
  return requests.some((r) => r.url === url);
}

function sourceOf(req: PageRequest): Record<string, unknown> {
  const source: Record<string, unknown> = { via: req.via, title: req.title, url: req.url };
  if (req.published_on !== undefined) source["published_on"] = req.published_on;
  return source;
}

function todayInJapan(): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(new Date());
}

async function declinePage(api: ApiClientOptions, req: PageRequest): Promise<void> {
  await apiFetch(api, "/page-requests", {
    method: "POST",
    body: { url: req.url, title: req.title, status: "declined" },
  });
  console.log(`declined ${req.title} ${req.url}`);
}

async function answerQuestion(ctx: Ctx, s: SuggestionListRow): Promise<void> {
  const sources = await sourceTexts(s.source_urls);
  const base = questionPrompt(ctx, s, sources);
  let prompt = base;

  for (let attempt = 1; attempt <= ANSWER_ATTEMPTS; attempt++) {
    const reply = await askModel(ctx, prompt);
    const span = jsonSpan(reply);
    const parsed = span === null ? undefined : parseJson(span);
    const answer = parsed === undefined ? null : answerText(parsed);
    if (answer !== null) {
      if (!(await stillWaiting(ctx.api, s.id))) return;
      await apiFetch(ctx.api, `/suggestions/${s.id}/result`, {
        method: "POST",
        body: { answer },
      });
      console.log(`answered ${s.title}`);
      return;
    }
    if (attempt === ANSWER_ATTEMPTS) break;
    const reason =
      parsed === undefined
        ? "出力が JSON として読み取れませんでした"
        : '{"answer": string} の形ではないか、answer が空です';
    prompt = retryPrompt(base, reason, reply);
  }
  throw new Error(`no usable answer for "${s.title}"`);
}

async function writePage(ctx: Ctx, req: PageRequest): Promise<void> {
  const read = await readPage(req.url);
  if (read.kind === "unreadable") {
    await declinePage(ctx.api, req);
    return;
  }

  const base = pagePrompt(ctx, req, read.text);
  let prompt = base;

  for (let attempt = 1; attempt <= PAGE_ATTEMPTS; attempt++) {
    const reply = await askModel(ctx, prompt);
    const span = jsonSpan(reply);
    const parsed = span === null ? undefined : parseJson(span);

    if (asObject(parsed)?.["unreadable"] === true) {
      await declinePage(ctx.api, req);
      return;
    }
    if (parsed === undefined) {
      if (attempt === PAGE_ATTEMPTS) break;
      prompt = retryPrompt(base, "出力が JSON として読み取れませんでした", reply);
      continue;
    }

    const page: Record<string, unknown> = {
      ...asObject(parsed),
      model: ctx.model,
      sources: [sourceOf(req)],
    };
    if (page["category"] !== "導入検討") delete page["caution"];

    if (!(await stillRequested(ctx.api, req.url))) return;

    try {
      const today = todayInJapan();
      await apiFetch(ctx.api, "/digests", {
        method: "POST",
        body: {
          feed: "requested",
          title: req.url,
          period: { start: today, end: today },
          topics: [{ topic_key: req.url, page }],
        },
      });
      console.log(`written ${req.title} ${req.url}`);
      return;
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 400) || attempt === PAGE_ATTEMPTS) {
        throw err;
      }
      prompt = retryPrompt(base, err.message, reply);
    }
  }
  throw new Error(`no usable page for "${req.title}"`);
}

let failed = false;

function reportFailure(label: string, err: unknown): void {
  failed = true;
  const reason = err instanceof Error ? err.message : String(err);
  console.error(`failed ${label}: ${reason.slice(0, 300)}`);
}

async function runJobs<T>(
  items: readonly T[],
  label: (item: T) => string,
  job: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const lanes = Array.from({ length: Math.min(JOBS_AT_ONCE, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++]!;
      try {
        await job(item);
      } catch (err) {
        reportFailure(label(item), err);
      }
    }
  });
  await Promise.all(lanes);
}

async function main(ctx: Ctx): Promise<void> {
  try {
    const { suggestions } = await apiFetch<{ suggestions: SuggestionListRow[] }>(
      ctx.api,
      "/suggestions?unanswered=1",
    );
    await runJobs(
      suggestions,
      (s) => s.title,
      (s) => answerQuestion(ctx, s),
    );
  } catch (err) {
    reportFailure("questions", err);
  }
  try {
    const { requests } = await apiFetch<{ requests: PageRequest[] }>(ctx.api, "/page-requests");
    await runJobs(
      requests.slice(0, PAGE_LIMIT),
      (r) => `${r.title} ${r.url}`,
      (r) => writePage(ctx, r),
    );
  } catch (err) {
    reportFailure("page-requests", err);
  }
}

const options = cli();
const ctx: Ctx = {
  api: resolveApiOptions({}),
  ask: options.ask,
  model: options.model,
  prompts: readPrompts(options.reader),
};

try {
  await main(ctx);
} catch (err) {
  reportFailure("worker", err);
}
process.exitCode = failed ? 1 : 0;
