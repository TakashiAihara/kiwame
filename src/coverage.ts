import type { Database } from "bun:sqlite";
import { listVias } from "./topic-list.ts";
import { FEED_VIA } from "./via.ts";

export type CoverageRow = {
  date: string;
  via: string;
  done: boolean;
  // null when done by an older digest that did not record the count.
  fetched: number | null;
  digests: string[];
};

const DAY_MS = 24 * 60 * 60 * 1000;

function daysBetween(from: string, to: string): string[] {
  const days: string[] = [];
  for (let t = Date.parse(from); t <= Date.parse(to); t += DAY_MS) {
    days.push(new Date(t).toISOString().slice(0, 10));
  }
  return days;
}

// One row per day and place, the missing ones included, so that whoever plans
// the next research sees what is left. A digest over several days marks each
// of them; its count is for the whole period.
export function coverage(db: Database, from: string, to: string): CoverageRow[] {
  const digests = db
    .query<
      { id: string; feed: string; start: string; end: string; fetched: string | null },
      [string, string]
    >(
      `SELECT id, feed, COALESCE(period_start, period_end) AS start, period_end AS end, fetched
       FROM documents WHERE period_end >= ? AND COALESCE(period_start, period_end) <= ?`,
    )
    .all(from, to)
    .map((d) => {
      const via = FEED_VIA[d.feed];
      const recorded = d.fetched
        ? (JSON.parse(d.fetched) as { via: string; count: number | null }[])
        : via
          ? [{ via, count: null }]
          : [];
      return { ...d, recorded };
    });

  const vias = new Set([...listVias(db), ...digests.flatMap((d) => d.recorded.map((r) => r.via))]);
  return daysBetween(from, to).flatMap((date) =>
    [...vias].toSorted().map((via) => {
      const hits = digests
        .filter((d) => d.start <= date && date <= d.end)
        .flatMap((d) =>
          d.recorded.filter((r) => r.via === via).map((r) => ({ id: d.id, count: r.count })),
        );
      const counts = hits.flatMap((h) => h.count ?? []);
      return {
        date,
        via,
        done: hits.length > 0,
        fetched: counts.length ? counts.reduce((a, b) => a + b, 0) : null,
        digests: hits.map((h) => h.id),
      };
    }),
  );
}
