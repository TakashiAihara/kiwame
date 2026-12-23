import { expect, test } from "bun:test";
import { Hono } from "hono";
import { createApi, type ApiEnv } from "../src/api.ts";
import { openDb } from "../src/db.ts";
import type { Page } from "../src/page.ts";
import { page } from "./page.ts";

function setup() {
  const db = openDb(":memory:");
  const app = new Hono<ApiEnv>();
  app.use("*", async (c, next) => {
    c.set("db", db);
    await next();
  });
  app.route("/", createApi());
  const send = async (path: string, body: unknown) => {
    const res = await app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  const list = async (query = "") =>
    ((await (await app.request(`/suggestions${query}`)).json()) as Record<string, any>).suggestions;
  return { app, send, list };
}

const topic = (key: string, overrides: Partial<Page> = {}) => ({
  topic_key: key,
  page: page({ heading: key, ...overrides }),
});
const digest = (...topics: unknown[]) => ({ feed: "f", title: "t", topics });

test("republishing keeps the status and answer already stored and adds only new ones", async () => {
  const { send, list } = setup();
  await send("/digests", digest(topic("a")));
  const [task, question] = await list();
  await send(`/suggestions/${task.id}/result`, { status: "dispatched" });
  await send(`/suggestions/${question.id}/result`, { answer: "better" });

  await send("/digests", digest(topic("a", { tasks: ["do it", "more"] })));
  const after = await list();
  expect(after.map((s: any) => [s.title, s.status, s.answer])).toEqual([
    ["do it", "dispatched", null],
    ["why?", "candidate", "better"],
    ["more", "candidate", null],
  ]);
});

test("the person's question waits, with its topic, until an answer is written back", async () => {
  const { send, list } = setup();
  await send("/digests", digest(topic("a")));
  const topicId = (await list())[0].topic_id;
  expect((await send(`/topics/${topicId}/suggestions`, { title: "  and then? " })).status).toBe(
    201,
  );

  const waiting = await list("?unanswered=1");
  expect(waiting).toHaveLength(1);
  expect(waiting[0]).toMatchObject({
    title: "and then?",
    by_user: 1,
    body_md: null,
    source_urls: ["https://a.example.com"],
  });

  await send(`/suggestions/${waiting[0].id}/result`, { answer: "later" });
  expect(await list("?unanswered=1")).toHaveLength(0);
});

test("a topic dropped from a republish stays only when the person used it", async () => {
  const { app, send, list } = setup();
  await send("/digests", digest(topic("keep"), topic("asked"), topic("picked"), topic("unused")));
  const picked = (await list()).find((s: any) => s.heading === "picked");
  await send(`/suggestions/${picked.id}/result`, { status: "dispatched" });
  const asked = (await list()).find((s: any) => s.heading === "asked");
  await send(`/topics/${asked.topic_id}/suggestions`, { title: "mine" });

  const { body } = await send("/digests", digest(topic("keep")));
  const res = await app.request(`/digests/${body.document_id}`);
  const { document } = (await res.json()) as { document: { topics: { topic_key: string }[] } };
  expect(document.topics.map((t) => t.topic_key).sort()).toEqual(["asked", "keep", "picked"]);
});

test("bad input is refused and unknown ids are 404", async () => {
  const { app, send, list } = setup();
  await send("/digests", digest(topic("a")));
  const [question] = await list();
  expect((await send(`/topics/${question.topic_id}/suggestions`, { title: "  " })).status).toBe(
    400,
  );
  expect((await send(`/suggestions/${question.id}/result`, {})).status).toBe(400);
  expect((await send(`/suggestions/${question.id}/result`, { status: "x" })).status).toBe(400);
  expect((await send("/suggestions/999/result", { status: "done" })).status).toBe(404);
  expect((await send("/topics/999/suggestions", { title: "q" })).status).toBe(404);
  expect((await app.request("/suggestions?kind=x")).status).toBe(400);
});

test("htmx gets the refreshed section back, with the text escaped", async () => {
  const { app, send, list } = setup();
  await send("/digests", digest(topic("a")));
  const topicId = (await list())[0].topic_id;
  const res = await app.request(`/topics/${topicId}/suggestions`, {
    method: "POST",
    headers: { "hx-request": "true", "content-type": "application/x-www-form-urlencoded" },
    body: "title=%3Cb%3Ehi",
  });
  const html = await res.text();
  expect(html).toContain(`id="questions-${topicId}"`);
  expect(html).toContain("&lt;b&gt;hi");
  expect(html).toContain("回答待ち");
});
