import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { openDb } from "../src/db.ts";
import { createApi, type ApiEnv } from "../src/api.ts";
import type { DigestInput } from "../src/schema.ts";
import type { Database } from "bun:sqlite";

function makeApp(db: Database) {
  const app = new Hono<ApiEnv>();
  app.use("*", async (c, next) => {
    c.set("db", db);
    await next();
  });
  app.route("/api/v1", createApi());
  return app;
}

function digest(overrides: Partial<DigestInput> = {}): DigestInput {
  return {
    feed: "hatebu-tech",
    title: "はてブ 人気 テクノロジー 抽出 2026-12-08",
    period: { start: "2026-12-08", end: "2026-12-08" },
    topics: [
      {
        topic_key: "alpha",
        heading: "Alpha Topic",
        category: "導入検討",
        summary: "alpha summary",
        body_md: "alpha body",
        triage: { interest: 3 },
      },
      { topic_key: "beta", heading: "Beta Topic" },
    ],
    items: [{ name: "Alpha Tool", url: "https://a.example.com", kind: "tool" }],
    ...overrides,
  };
}

async function postDigest(app: ReturnType<typeof makeApp>, body: unknown) {
  return app.request("/api/v1/digests", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /digests", () => {
  test("registers a digest and is idempotent on re-post", async () => {
    const app = makeApp(openDb(":memory:"));
    const first = await postDigest(app, digest());
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as { document_id: string; created: boolean };
    expect(firstBody.created).toBe(true);

    const second = await postDigest(app, digest());
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as { document_id: string; created: boolean };
    expect(secondBody.document_id).toBe(firstBody.document_id);
    expect(secondBody.created).toBe(false);
  });

  test("rejects invalid payloads", async () => {
    const app = makeApp(openDb(":memory:"));
    const res = await postDigest(app, { feed: "" });
    expect(res.status).toBe(400);
  });
});

describe("read endpoints", () => {
  test("lists, gets detail, searches, exports", async () => {
    const app = makeApp(openDb(":memory:"));
    const posted = await postDigest(app, digest());
    const { document_id } = (await posted.json()) as { document_id: string };

    const list = await app.request("/api/v1/digests");
    const listBody = (await list.json()) as { documents: { id: string }[]; total: number };
    expect(listBody.total).toBe(1);
    expect(listBody.documents[0]?.id).toBe(document_id);

    const detail = await app.request(`/api/v1/digests/${document_id}`);
    const detailBody = (await detail.json()) as {
      document: {
        topics: { topic_key: string; triage: { interest: number } | null }[];
        items: unknown[];
      };
    };
    expect(detailBody.document.topics).toHaveLength(2);
    expect(detailBody.document.topics[0]?.triage?.interest).toBe(3);
    expect(detailBody.document.topics[1]?.triage).toBeNull();
    expect(detailBody.document.items).toHaveLength(1);

    const searchRes = await app.request("/api/v1/search?q=Alpha");
    const searchBody = (await searchRes.json()) as { hits: { kind: string; heading: string }[] };
    expect(searchBody.hits.some((h) => h.kind === "topic" && h.heading === "Alpha Topic")).toBe(
      true,
    );
    expect(searchBody.hits.some((h) => h.kind === "item" && h.heading === "Alpha Tool")).toBe(true);

    const exportRes = await app.request("/api/v1/export/triage");
    const exportBody = (await exportRes.json()) as {
      rows: { heading: string; interest: number | null }[];
    };
    expect(exportBody.rows).toHaveLength(1);
    expect(exportBody.rows[0]?.heading).toBe("Alpha Topic");
    expect(exportBody.rows[0]?.interest).toBe(3);

    const runs = await app.request("/api/v1/ingest-runs");
    const runsBody = (await runs.json()) as { runs: { status: string }[] };
    expect(runsBody.runs.some((r) => r.status === "ok")).toBe(true);
  });
});

describe("triage and tags", () => {
  test("PATCH triage updates fields and survives republish", async () => {
    const app = makeApp(openDb(":memory:"));
    await postDigest(app, digest());
    const detailRes = await app.request("/api/v1/digests");
    const { documents } = (await detailRes.json()) as { documents: { id: string }[] };
    const docId = documents[0]!.id;
    const detail = await app.request(`/api/v1/digests/${docId}`);
    const { document } = (await detail.json()) as {
      document: { topics: { id: number; topic_key: string }[] };
    };
    const beta = document.topics.find((t) => t.topic_key === "beta")!;

    const patch = await app.request(`/api/v1/topics/${beta.id}/triage`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ interest: 5, task_flag: true, comment: "あとで" }),
    });
    expect(patch.status).toBe(200);

    // Republish must not reset user triage.
    await postDigest(app, digest());
    const after = await app.request(`/api/v1/digests/${docId}`);
    const afterBody = (await after.json()) as {
      document: {
        topics: {
          topic_key: string;
          triage: { interest: number; task_flag: number; comment: string } | null;
        }[];
      };
    };
    const betaAfter = afterBody.document.topics.find((t) => t.topic_key === "beta")!;
    expect(betaAfter.triage?.interest).toBe(5);
    expect(betaAfter.triage?.task_flag).toBe(1);
    expect(betaAfter.triage?.comment).toBe("あとで");
  });

  test("PUT tags replaces the tag set; form-encoded input works", async () => {
    const app = makeApp(openDb(":memory:"));
    await postDigest(app, digest());
    const list = await app.request("/api/v1/digests");
    const { documents } = (await list.json()) as { documents: { id: string }[] };
    const detail = await app.request(`/api/v1/digests/${documents[0]!.id}`);
    const { document } = (await detail.json()) as {
      document: { topics: { id: number; topic_key: string }[] };
    };
    const alpha = document.topics.find((t) => t.topic_key === "alpha")!;

    const put = await app.request(`/api/v1/topics/${alpha.id}/tags`, {
      method: "PUT",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "tags=ai,%20%E3%83%84%E3%83%BC%E3%83%AB",
    });
    expect(put.status).toBe(200);

    const detail2 = await app.request(`/api/v1/digests/${documents[0]!.id}`);
    const body2 = (await detail2.json()) as {
      document: { topics: { topic_key: string; tags: string[] }[] };
    };
    expect(body2.document.topics.find((t) => t.topic_key === "alpha")?.tags).toEqual([
      "ai",
      "ツール",
    ]);
  });

  test("404 for unknown topic", async () => {
    const app = makeApp(openDb(":memory:"));
    const res = await app.request("/api/v1/topics/999/triage", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ interest: 1 }),
    });
    expect(res.status).toBe(404);
  });
});

test("a digest without topics has nothing left to triage", async () => {
  const app = makeApp(openDb(":memory:"));
  await postDigest(app, digest({ topics: [] }));
  const res = await app.request("/api/v1/digests");
  const { documents } = (await res.json()) as { documents: { untriaged_count: number }[] };
  expect(documents[0]?.untriaged_count).toBe(0);
});

describe("htmx fragments", () => {
  test("GET /digests with HX-Request returns HTML rows", async () => {
    const app = makeApp(openDb(":memory:"));
    await postDigest(app, digest());
    const res = await app.request("/api/v1/digests", { headers: { "hx-request": "true" } });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("2026-12-08 (火)");
    // alpha carries an initial rating, so only beta is left.
    expect(html).toContain("残り <b>1</b> / 2");
  });

  test("PATCH triage with HX-Request returns the triage fragment", async () => {
    const app = makeApp(openDb(":memory:"));
    await postDigest(app, digest());
    const list = await app.request("/api/v1/digests");
    const { documents } = (await list.json()) as { documents: { id: string }[] };
    const detail = await app.request(`/api/v1/digests/${documents[0]!.id}`);
    const { document } = (await detail.json()) as { document: { topics: { id: number }[] } };
    const topicId = document.topics[0]!.id;

    const res = await app.request(`/api/v1/topics/${topicId}/triage`, {
      method: "PATCH",
      headers: { "hx-request": "true", "content-type": "application/x-www-form-urlencoded" },
      body: "interest=5",
    });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain(`id="triage-${topicId}"`);
    expect(html).toContain('data-untriaged="false"');
    expect(html.match(/class="star on"/g)).toHaveLength(5);

    // The current star sends an empty value, which clears the rating.
    expect(html).toContain(`hx-vals='{"interest":""}'`);
    const cleared = await app.request(`/api/v1/topics/${topicId}/triage`, {
      method: "PATCH",
      headers: { "hx-request": "true", "content-type": "application/x-www-form-urlencoded" },
      body: "interest=",
    });
    expect(await cleared.text()).toContain('data-untriaged="true"');
  });
});
