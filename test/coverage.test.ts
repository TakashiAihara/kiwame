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
  expect(short(coverage(db, "2026-12-21", "2026-12-23", "2026-12-31"))).toEqual([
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
  expect(short(coverage(db, "2026-12-02", "2026-12-03", "2026-12-31"))).toEqual([
    "02 hatebu ?",
    "03 hatebu -",
  ]);
});

test("two runs of one day add up and are both named; a digest may give only its end", () => {
  const { db, run } = setup();
  const first = run("morning", "2026-12-21", "2026-12-21", [{ via: "x", count: 5 }]);
  const second = run("evening", "2026-12-21", "2026-12-21", [{ via: "x", count: 2 }]);
  upsertDigest(
    db,
    digestInputSchema.parse({
      feed: "discover",
      title: "t",
      period: { end: "2026-12-22" },
      topics: [],
    }),
  );
  const rows = coverage(db, "2026-12-21", "2026-12-22", "2026-12-31");
  expect(short(rows)).toEqual(["21 x 7", "22 discover ?", "22 x -"]);
  expect(rows[0]?.digests.toSorted()).toEqual([first.documentId, second.documentId].toSorted());
});

test("a place known from another month is listed as missing", () => {
  const { db, run } = setup();
  run("github-trending", "2026-11-01", "2026-11-01");
  expect(short(coverage(db, "2026-12-01", "2026-12-01", "2026-12-31"))).toEqual([
    "01 github-trending -",
  ]);
});

test("a place is due from its first day until today, also when it only ever gave nothing", () => {
  const { db, run } = setup();
  run("daily-picks", "2026-12-02", "2026-12-02", [{ via: "x", count: 0 }]);
  expect(short(coverage(db, "2026-12-01", "2026-12-09", "2026-12-04"))).toEqual([
    "02 x 0",
    "03 x -",
    "04 x -",
  ]);
});

test("a republish without the counts keeps them, a failed one stores none", () => {
  const { db, run } = setup();
  run("daily-picks", "2026-12-02", "2026-12-02", [{ via: "x", count: 5 }]);
  run("daily-picks", "2026-12-02", "2026-12-02");
  expect(short(coverage(db, "2026-12-02", "2026-12-02", "2026-12-31"))).toEqual(["02 x 5"]);

  db.exec("CREATE TRIGGER broken BEFORE INSERT ON items BEGIN SELECT RAISE(ABORT, 'broken'); END");
  const again = digestInputSchema.parse({
    feed: "daily-picks",
    title: "2026-12-02",
    period: { start: "2026-12-02", end: "2026-12-02" },
    topics: [],
    items: [{ name: "i" }],
    fetched: [{ via: "x", count: 9 }],
  });
  expect(() => upsertDigest(db, again)).toThrow("broken");
  expect(short(coverage(db, "2026-12-02", "2026-12-02", "2026-12-31"))).toEqual(["02 x 5"]);
});

test("a digest with a misspelt or missing field is refused", () => {
  const issues = (value: object) =>
    digestInputSchema
      .safeParse({ feed: "f", title: "t", topics: [], ...value })
      .error?.issues.map((i) => i.path.join(".") || i.message);
  const period = { start: "2026-12-01", end: "2026-12-01" };
  const x = { via: "x", count: 1 };
  expect(issues({ period, fetched: [x] })).toBeUndefined();
  expect(issues({ fetchd: [] })).toHaveLength(1);
  expect(issues({ topics: undefined })).toEqual(["topics"]);
  expect(issues({ fetched: [x] })).toEqual(["period"]);
  expect(issues({ fetched: [x], period: { end: "2026-12-01" } })).toEqual(["period"]);
  expect(issues({ period: { end: "2026/12/01" } })).toEqual(["period.end"]);
  expect(issues({ period, fetched: [x, x] })).toEqual(["fetched"]);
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
  expect(await status("from=2026-01-01&to=2027-01-01")).toBe(200);
  expect(await status("from=2026-01-01&to=2027-01-02")).toBe(400);
  expect(await status("from=yesterday")).toBe(400);
});
