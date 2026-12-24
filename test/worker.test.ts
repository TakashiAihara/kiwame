import { afterEach, beforeEach, expect, test } from "bun:test";
import { Hono } from "hono";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApi, type ApiEnv } from "../src/api.ts";
import { openDb } from "../src/db.ts";
import type { Page } from "../src/page.ts";
import { page } from "./page.ts";

// The worker runs as its own process against the real API; only the model
// (--ask) and page-text are stand-ins, scripted by the files in `dir`.
type Reply = {
  // Answers prompts that contain this; replies are used in order, the last one stays.
  match: string;
  replies: string[];
  exit?: number;
  // Sent to the API while the model is "thinking".
  meanwhile?: { path: string; body: object };
};
type Fetched = { exit?: number; text?: string; stderr?: string };
type Call = { prompt: string; model: string; env: Record<string, string>; running: number };

const FAKE_ASK = `#!${process.execPath}
import { appendFileSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
const dir = import.meta.dir;
const prompt = await Bun.stdin.text();
const calls = dir + "/calls.jsonl";
const before = existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\\n").map((l) => JSON.parse(l)) : [];
const mark = dir + "/running-" + process.pid;
writeFileSync(mark, "");
await Bun.sleep(Number(readFileSync(dir + "/thinking-ms", "utf8")));
const running = readdirSync(dir).filter((f) => f.startsWith("running-")).length;
appendFileSync(calls, JSON.stringify({ prompt, model: process.argv[2], env: process.env, running }) + "\\n");
rmSync(mark);
const { api, rules } = JSON.parse(readFileSync(dir + "/rules.json", "utf8"));
const rule = rules.find((r) => prompt.includes(r.match));
if (!rule) { console.error("no rule for this prompt"); process.exit(9); }
if (rule.meanwhile) {
  await fetch(api + "/api/v1" + rule.meanwhile.path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(rule.meanwhile.body),
  });
}
const used = before.filter((c) => c.prompt.includes(rule.match)).length;
console.log(rule.replies[Math.min(used, rule.replies.length - 1)] ?? "");
process.exitCode = rule.exit ?? 0;
`;

const FAKE_PAGE_TEXT = `#!${process.execPath}
import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(import.meta.dir + "/fetches.jsonl", JSON.stringify({ args, env: process.env }) + "\\n");
const pages = JSON.parse(readFileSync(import.meta.dir + "/pages.json", "utf8"));
const page = pages[args.join(" ")] ?? { exit: 1, stderr: "page-text: curl failed (exit 7): connection refused" };
if (page.stderr) console.error(page.stderr);
if (page.text) console.log(page.text);
process.exitCode = page.exit ?? 0;
`;

const NOT_ESTABLISHED: Fetched = { exit: 2, stderr: "page-text: not established: 3 words" };
const httpError = (status: number): Fetched => ({
  exit: 1,
  stderr: `page-text: curl failed (exit 22): curl: (22) The requested URL returned error: ${status}`,
});

let dir: string;
let server: ReturnType<typeof Bun.serve>;
let api: string;
let digestsDown: boolean;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kiwame-worker-"));
  for (const [name, code] of [
    ["ask", FAKE_ASK],
    ["page-text", FAKE_PAGE_TEXT],
  ] as const) {
    writeFileSync(join(dir, name), code);
    chmodSync(join(dir, name), 0o755);
  }
  writeFileSync(join(dir, "reader.md"), "READER-NOTES");
  writeFileSync(join(dir, "thinking-ms"), "0");
  digestsDown = false;
  const db = openDb(":memory:");
  const app = new Hono<ApiEnv>();
  app.use("*", async (c, next) => {
    c.set("db", db);
    if (digestsDown && c.req.path.endsWith("/digests")) return c.json({ error: "down" }, 503);
    await next();
  });
  app.route("/api/v1", createApi());
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: app.fetch });
  api = `http://127.0.0.1:${server.port}`;
});
afterEach(async () => {
  await server.stop(true);
  rmSync(dir, { recursive: true, force: true });
});

async function request(path: string, body?: object): Promise<any> {
  const init = body && {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
  const res = await fetch(`${api}/api/v1${path}`, init || {});
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return res.json();
}

async function work(
  rules: Reply[],
  pages: Record<string, Fetched> = {},
  { url = api, path = `${dir}:${process.env.PATH}` } = {},
): Promise<{ exit: number; output: string }> {
  writeFileSync(join(dir, "rules.json"), JSON.stringify({ api, rules }));
  writeFileSync(join(dir, "pages.json"), JSON.stringify(pages));
  const worker = Bun.spawn(
    [
      process.execPath,
      join(import.meta.dir, "../src/worker.ts"),
      `--ask=${join(dir, "ask")}`,
      "--model=some-model",
      `--reader=${join(dir, "reader.md")}`,
    ],
    {
      env: {
        PATH: path,
        KIWAME_API_URL: url,
        KIWAME_API_TOKEN: "worker-secret",
      },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 20_000,
    },
  );
  const [out, err, exit] = await Promise.all([
    new Response(worker.stdout).text(),
    new Response(worker.stderr).text(),
    worker.exited,
  ]);
  return { exit, output: out + err };
}

function lines<T>(name: string): T[] {
  const path = join(dir, name);
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as T);
}
const calls = () => lines<Call>("calls.jsonl");
const fetches = () => lines<{ args: string[]; env: Record<string, string> }>("fetches.jsonl");

const SOURCE = "https://a.example.com";
async function ask(...questions: string[]): Promise<void> {
  await request("/digests", {
    feed: "f",
    title: "t",
    topics: [{ topic_key: "k", page: page({ heading: "TOPIC-HEADING" }) }],
  });
  const { suggestions } = await request("/suggestions");
  for (const title of questions) {
    await request(`/topics/${suggestions[0].topic_id}/suggestions`, { title });
  }
}
const waiting = async () =>
  (await request("/suggestions?unanswered=1")).suggestions.map((s: any) => s.title);
const stored = async (title: string) =>
  (await request("/suggestions")).suggestions.find((s: any) => s.title === title);

const written = (overrides: Partial<Page> = {}) => {
  const { model: _model, sources: _sources, ...rest } = page({ heading: "WRITTEN", ...overrides });
  return JSON.stringify(rest);
};
const requestPage = (url: string, title = "TITLE") => request("/page-requests", { url, title });
const open = async () => (await request("/page-requests")).requests.map((r: any) => r.url);
const topics = async () =>
  (await request("/export/digests")).documents.flatMap((d: any) =>
    d.topics.map((t: any) => ({ ...t, feed: d.feed })),
  );

test("a question the person added gets an answer made from its topic and sources", async () => {
  await ask("MY-QUESTION");
  const run = await work([{ match: "MY-QUESTION", replies: ['{"answer": "THE-ANSWER"}'] }], {
    [SOURCE]: { text: "SOURCE-TEXT" },
  });
  expect(run).toMatchObject({ exit: 0 });
  expect(await stored("MY-QUESTION")).toMatchObject({ answer: "THE-ANSWER", status: "done" });
  expect(await waiting()).toEqual([]);

  expect(calls()).toHaveLength(1);
  const [call] = calls();
  expect(call?.model).toBe("some-model");
  for (const part of ["TOPIC-HEADING", "SOURCE-TEXT", "READER-NOTES"]) {
    expect(call?.prompt).toContain(part);
  }
});

test("neither the model nor the page fetcher is given the API token", async () => {
  await ask("MY-QUESTION");
  await work([{ match: "MY-QUESTION", replies: ['{"answer": "a"}'] }]);
  const envs = [...calls(), ...fetches()].map((c) => c.env);
  expect(envs).toHaveLength(2);
  for (const env of envs) {
    expect(env.PATH).toContain(dir);
    expect(JSON.stringify(env)).not.toContain("worker-secret");
  }
});

test("an answer is read out of the talk and code fence around it", async () => {
  await ask("MY-QUESTION");
  const reply = 'Sure.\n```json\n{"answer": "use ```sh\\nls\\n``` here"}\n```\nDone.';
  expect((await work([{ match: "MY-QUESTION", replies: [reply] }])).exit).toBe(0);
  expect((await stored("MY-QUESTION")).answer).toContain("use ```sh");
});

test("a question is answered from its topic when no source can be read", async () => {
  await ask("MY-QUESTION");
  const run = await work([{ match: "MY-QUESTION", replies: ['{"answer": "a"}'] }], {
    [SOURCE]: httpError(500),
  });
  expect(run.exit).toBe(0);
  expect(await waiting()).toEqual([]);
});

test("an unusable reply is asked for once more", async () => {
  await ask("MY-QUESTION");
  const replies = ['{"answer": " "}', '{"answer": "second"}'];
  expect((await work([{ match: "MY-QUESTION", replies }])).exit).toBe(0);
  expect((await stored("MY-QUESTION")).answer).toBe("second");
  expect(calls()[1]?.prompt).toContain('{"answer": " "}');
  expect(calls()[1]?.prompt).toContain("answer が空です");
});

test("a question that cannot be answered stays waiting, fails the run and holds up no other", async () => {
  await ask("BAD-QUESTION", "GOOD-QUESTION");
  await requestPage(POST);
  const run = await work(
    [
      { match: "BAD-QUESTION", replies: ["no json"] },
      { match: "GOOD-QUESTION", replies: ['{"answer": "fine"}'] },
      { match: POST, replies: [written()] },
    ],
    { [POST]: { text: "x" } },
  );
  expect(await open()).toEqual([]);
  expect(run.exit).toBe(1);
  expect(run.output).toContain("BAD-QUESTION");
  expect(await waiting()).toEqual(["BAD-QUESTION"]);
  expect((await stored("GOOD-QUESTION")).answer).toBe("fine");
  expect(calls().filter((c) => c.prompt.includes("BAD-QUESTION"))).toHaveLength(2);
});

test("what a failing model printed is not taken for an answer", async () => {
  await ask("MY-QUESTION");
  const rule = { match: "MY-QUESTION", replies: ['{"answer": "partial"}'], exit: 1 };
  expect((await work([rule])).exit).toBe(1);
  expect(await waiting()).toEqual(["MY-QUESTION"]);
});

test("a question dismissed while it was being answered stays dismissed", async () => {
  await ask("MY-QUESTION");
  const { id } = await stored("MY-QUESTION");
  const run = await work([
    {
      match: "MY-QUESTION",
      replies: ['{"answer": "late"}'],
      meanwhile: { path: `/suggestions/${id}/result`, body: { status: "dismissed" } },
    },
  ]);
  expect(run.exit).toBe(0);
  expect(await stored("MY-QUESTION")).toMatchObject({ answer: null, status: "dismissed" });
});

const POST = "https://b.example.com/post";

test("a page that was asked for is written with the place and day it was found", async () => {
  await request("/digests", {
    feed: "daily-picks",
    title: "d",
    topics: [],
    seen: {
      articles: [
        { via: ["zenn", "x"], title: "TITLE", url: POST, about: "a", published_on: "2026-12-20" },
      ],
    },
  });
  await requestPage(POST);
  const run = await work([{ match: POST, replies: [written()] }], {
    [POST]: { text: "BODY-TEXT" },
  });
  expect(run.exit).toBe(0);
  expect(await open()).toEqual([]);

  const [topic] = await topics();
  expect(topic).toMatchObject({ heading: "WRITTEN", feed: "requested" });
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(new Date());
  const { documents } = await request("/export/digests");
  expect(documents.find((d: any) => d.feed === "requested")).toMatchObject({
    period_start: today,
    period_end: today,
  });
  expect(topic.page).toMatchObject({
    model: "some-model",
    sources: [{ via: ["zenn", "x"], title: "TITLE", url: POST, published_on: "2026-12-20" }],
  });
  for (const part of ["BODY-TEXT", "READER-NOTES", "TITLE"]) {
    expect(calls()[0]?.prompt).toContain(part);
  }
});

test("two pages written on one day are both kept", async () => {
  const other = "https://c.example.com/post";
  await requestPage(POST);
  await requestPage(other);
  const run = await work(
    [
      { match: POST, replies: [written({ heading: "one" })] },
      { match: other, replies: [written({ heading: "two" })] },
    ],
    { [POST]: { text: "x" }, [other]: { text: "y" } },
  );
  expect(run.exit).toBe(0);
  expect((await topics()).map((t: any) => t.heading).toSorted()).toEqual(["one", "two"]);
});

test("a caution is dropped where the category has none", async () => {
  await requestPage(POST);
  const reply = JSON.stringify({ ...JSON.parse(written()), caution: ["careful"] });
  const run = await work([{ match: POST, replies: [reply] }], { [POST]: { text: "x" } });
  expect(run.exit).toBe(0);
  expect(calls()).toHaveLength(1);
  expect(await topics()).toHaveLength(1);
});

test("a page the API turns down is asked for again with the reason", async () => {
  await requestPage(POST);
  const replies = [written({ tags: ["Bad Tag"] } as never), written()];
  const run = await work([{ match: POST, replies }], { [POST]: { text: "x" } });
  expect(run.exit).toBe(0);
  expect(await topics()).toHaveLength(1);
  expect(calls()[1]?.prompt).toContain("must be lowercase words joined by hyphens");
  expect(calls()[1]?.prompt).toContain("Bad Tag");
});

test("a page still turned down at the third try stays open and fails the run", async () => {
  await requestPage(POST);
  const run = await work([{ match: POST, replies: [written({ tags: ["Bad Tag"] } as never)] }], {
    [POST]: { text: "x" },
  });
  expect(run.exit).toBe(1);
  expect(calls()).toHaveLength(3);
  expect(await open()).toEqual([POST]);
});

test("what cannot be read is declined without asking the model or running its scripts", async () => {
  const pages: Record<string, Fetched> = {
    [POST]: NOT_ESTABLISHED,
    "https://nowhere.example.com/": { exit: 1, stderr: "page-text: curl failed (exit 6): no host" },
  };
  for (const status of [401, 403, 404, 410, 451]) {
    pages[`https://gone.example.com/${status}`] = httpError(status);
  }
  for (const url of Object.keys(pages)) {
    await requestPage(url);
  }
  // Declined ones count towards the six of a run, so the seven take two.
  expect((await work([], pages)).exit).toBe(0);
  const run = await work([], pages);
  expect(run.exit).toBe(0);
  expect(run.output).toContain("declined TITLE");
  expect(await open()).toEqual([]);
  expect(await topics()).toEqual([]);
  expect(calls()).toEqual([]);
  expect(fetches().map((f) => f.args)).not.toContainEqual(expect.arrayContaining(["--render"]));
});

test("a passing failure to fetch leaves the request open and fails the run", async () => {
  await requestPage(POST);
  const run = await work([], { [POST]: httpError(503) });
  expect(run.exit).toBe(1);
  expect(await open()).toEqual([POST]);
  expect(calls()).toEqual([]);
});

test("material the model finds to be no article is declined", async () => {
  await requestPage(POST);
  const run = await work([{ match: POST, replies: ['{"unreadable": true}'] }], {
    [POST]: { text: "please log in" },
  });
  expect(run.exit).toBe(0);
  expect(await open()).toEqual([]);
  expect(await topics()).toEqual([]);
  expect(calls()).toHaveLength(1);
});

test("a request withdrawn while its page was being written gets no page", async () => {
  await requestPage(POST);
  const run = await work(
    [
      {
        match: POST,
        replies: [written()],
        meanwhile: { path: "/page-requests", body: { url: POST, title: "t", status: "declined" } },
      },
    ],
    { [POST]: { text: "x" } },
  );
  expect(run.exit).toBe(0);
  expect(await topics()).toEqual([]);
});

test("one run writes at most six pages, the longest waiting first", async () => {
  const urls = Array.from({ length: 7 }, (_, i) => `https://b.example.com/${i}/`);
  for (const url of urls) {
    await requestPage(url);
    await Bun.sleep(2);
  }
  const run = await work(
    urls.map((url) => ({ match: url, replies: [written()] })),
    Object.fromEntries(urls.map((url) => [url, { text: "x" }])),
  );
  expect(run.exit).toBe(0);
  expect(await open()).toEqual(["https://b.example.com/6/"]);
});

test("without page-text nothing is declined and no question is answered", async () => {
  await requestPage(POST);
  await ask("MY-QUESTION");
  const rule = { match: "MY-QUESTION", replies: ['{"answer": "a"}'] };
  expect((await work([rule], {}, { path: "/nonexistent" })).exit).toBe(1);
  expect(await open()).toEqual([POST]);
  expect(await waiting()).toEqual(["MY-QUESTION"]);
});

test("a request withdrawn before its material proved unreadable is not marked declined", async () => {
  await requestPage(POST);
  const run = await work(
    [
      {
        match: POST,
        replies: ['{"unreadable": true}'],
        meanwhile: { path: "/page-requests", body: { url: POST, title: "t", status: "" } },
      },
    ],
    { [POST]: { text: "x" } },
  );
  expect(run.exit).toBe(0);
  expect(run.output).toContain("withdrawn");
  expect(run.output).not.toContain("declined");
});

test("requests that keep failing do not hold up those behind them", async () => {
  for (let i = 0; i < 6; i++) await requestPage(`https://down.example.com/${i}`);
  await requestPage(POST);
  const run = await work([{ match: POST, replies: [written()] }], { [POST]: { text: "x" } });
  expect(run.exit).toBe(1);
  expect(await topics()).toHaveLength(1);
  expect(await open()).toHaveLength(6);
});

test("an older topic is told by its text, with at most three sources, each cut to size", async () => {
  const url = (name: string) => `https://${name}.example.com`;
  const names = ["broken", "long", "short", "fourth"];
  await request("/digests", {
    feed: "f",
    title: "old",
    topics: [
      {
        topic_key: "k",
        heading: "OLD-HEADING",
        body_md: "OLD-BODY",
        sources: names.map((name) => ({ title: name, url: url(name) })),
      },
    ],
  });
  const [{ topics: old }] = (await request("/export/digests")).documents;
  await request(`/topics/${old[0].id}/suggestions`, { title: "MY-QUESTION" });
  await work([{ match: "MY-QUESTION", replies: ['{"answer": "a"}'] }], {
    [url("broken")]: { exit: 1, text: "BROKEN-TEXT" },
    [url("long")]: { text: `${"L".repeat(12_000)}PAST-THE-CUT` },
    [url("short")]: { text: "SHORT-TEXT" },
    [url("fourth")]: { text: "FOURTH-TEXT" },
  });
  const prompt = calls()[0]?.prompt;
  for (const part of ["OLD-HEADING", "OLD-BODY", "LLL", "SHORT-TEXT"]) {
    expect(prompt).toContain(part);
  }
  expect(prompt).toContain("https://broken.example.com\n(読めなかった)");
  for (const part of ["BROKEN-TEXT", "PAST-THE-CUT", "FOURTH-TEXT"]) {
    expect(prompt).not.toContain(part);
  }
});

test("the reply decides neither the model nor the sources, and a caution is kept", async () => {
  await requestPage(POST);
  const reply = {
    ...JSON.parse(written()),
    category: "導入検討",
    caution: ["careful"],
    model: "liar",
    sources: [{ via: ["x"], title: "other", url: "https://liar.example.com" }],
  };
  const run = await work([{ match: POST, replies: [JSON.stringify(reply)] }], {
    [POST]: { text: `${"L".repeat(12_000)}PAST-THE-CUT` },
  });
  expect(run.exit).toBe(0);
  expect((await topics())[0].page).toMatchObject({
    caution: ["careful"],
    model: "some-model",
    sources: [{ title: "TITLE", url: POST }],
  });
  expect(calls()[0]?.prompt).toContain("LLL");
  expect(calls()[0]?.prompt).not.toContain("PAST-THE-CUT");
});

test("a page reply without JSON is asked for again", async () => {
  await requestPage(POST);
  const run = await work([{ match: POST, replies: ["no json", written()] }], {
    [POST]: { text: "x" },
  });
  expect(run.exit).toBe(0);
  expect(await topics()).toHaveLength(1);
});

test("an API that is down is not answered by asking the model again", async () => {
  await requestPage(POST);
  digestsDown = true;
  const run = await work([{ match: POST, replies: [written()] }], { [POST]: { text: "x" } });
  expect(run.exit).toBe(1);
  expect(calls()).toHaveLength(1);
  expect(await open()).toEqual([POST]);
});

test("the model is asked at most three things at a time", async () => {
  writeFileSync(join(dir, "thinking-ms"), "300");
  await ask("Q1", "Q2", "Q3", "Q4", "Q5");
  expect((await work([{ match: "## 質問", replies: ['{"answer": "a"}'] }])).exit).toBe(0);
  const most = Math.max(...calls().map((c) => c.running));
  expect(most).toBeGreaterThan(1);
  expect(most).toBeLessThanOrEqual(3);
});

test("with nothing waiting the model is not called", async () => {
  expect((await work([])).exit).toBe(0);
  expect(calls()).toEqual([]);
});

test("an API that does not answer fails the run", async () => {
  expect((await work([], {}, { url: "http://127.0.0.1:1" })).exit).toBe(1);
});

test("a missing option is a usage error", () => {
  const run = Bun.spawnSync(
    [process.execPath, join(import.meta.dir, "../src/worker.ts"), "--ask", "x"],
    { env: { KIWAME_API_URL: "http://127.0.0.1:1" } },
  );
  expect(run.exitCode).toBe(2);
});
