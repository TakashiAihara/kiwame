import { expect, test } from "bun:test";
import { favicon } from "../src/favicon.ts";

const reply =
  (type: string, status = 200) =>
  async () =>
    new Response("x", { status, headers: { "content-type": type } });

test("passes an image through and lets the browser cache it", async () => {
  const asked: string[] = [];
  const res = await favicon("example.com", (url) => {
    asked.push(url);
    return reply("image/png", 404)();
  });
  expect(asked).toEqual(["https://www.google.com/s2/favicons?domain=example.com&sz=32"]);
  expect([res.status, res.headers.get("content-type"), await res.text()]).toEqual([
    200,
    "image/png",
    "x",
  ]);
  expect(res.headers.get("cache-control")).toContain("max-age=2592000");
});

test("rejects anything that is not a plain host name without a request", async () => {
  for (const host of ["192.168.0.1", "a.com&x=1", "localhost", "a.com/x", ""]) {
    const res = await favicon(host, () => {
      throw new Error("must not be called");
    });
    expect(res.status).toBe(400);
  }
});

test("answers 502 for non-images and network errors", async () => {
  expect((await favicon("example.com", reply("text/html"))).status).toBe(502);
  expect((await favicon("example.com", () => Promise.reject(new Error("down")))).status).toBe(502);
});
