import { expect, test } from "bun:test";
import { Hono } from "hono";
import { createApi, type ApiEnv } from "../src/api.ts";
import { coverage } from "../src/coverage.ts";
import { openDb } from "../src/db.ts";
import { upsertDigest } from "../src/ingest.ts";
import { digestInputSchema } from "../src/schema.ts";

function setup() {
  const db = openDb(":memory:");
  const run = (feed: string, start: string, end: string, fetched?: object[]) =>
    upsertDigest(
      db,
      digestInputSchema.parse({ feed, title: end, period: { start, end }, topics: [], fetched }),
    );
  return { db, run };
}

const short = (rows: ReturnType<typeof coverage>) =>
  rows.map((r) => `${r.date.slice(8)} ${r.via} ${r.done ? (r.fetched ?? "?") : "-"}`);

test("a place that failed shows as missing, one that gave nothing as done", () => {
  const { db, run } = setup();
  run("daily-picks", "2026-12-21", "2026-12-21", [
    { via: "x", count: 42 },
    { via: "zenn", count: 0 },
  ]);
  run("daily-picks", "2026-12-22", "2026-12-22", [{ via: "zenn", count: 46 }]);
  expect(short(coverage(db, "2026-12-21", "2026-12-23"))).toEqual([
    "21 x 42",
    "21 zenn 0",
    "22 x -",
    "22 zenn 46",
    "23 x -",
    "23 zenn -",
  ]);
});

test("older digests count by their feed, on every day of their period", () => {
  const { db, run } = setup();
  run("hatebu-tech", "2026-12-01", "2026-12-02");
  expect(short(coverage(db, "2026-12-02", "2026-12-03"))).toEqual(["02 hatebu ?", "03 hatebu -"]);
});

test("the range is checked", async () => {
  const { db } = setup();
  const app = new Hono<ApiEnv>();
  app.use("*", async (c, next) => {
    c.set("db", db);
    await next();
  });
  app.route("/", createApi());
  const status = async (query: string) => (await app.request(`/coverage?${query}`)).status;
  expect(await status("from=2026-12-01&to=2026-12-02")).toBe(200);
  expect(await status("from=2026-12-02&to=2026-12-01")).toBe(400);
  expect(await status("from=2020-01-01&to=2026-12-01")).toBe(400);
  expect(await status("from=yesterday")).toBe(400);
});
