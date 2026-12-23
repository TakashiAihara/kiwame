import type { Database } from "bun:sqlite";
import { FEED_VIA } from "./via.ts";

export type CoverageRow = {
  date: string;
  via: string;
  done: boolean;
  // Entries the place gave, for the whole period of the digest; null when done
  // by an older digest that did not record it.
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

type Run = { id: string; start: string; end: string; via: string; count: number | null };

function runs(db: Database): Run[] {
  return db
    .query<{ id: string; feed: string; start: string; end: string; fetched: string | null }, []>(
      `SELECT id, feed, COALESCE(period_start, period_end) AS start, period_end AS end, fetched
       FROM documents WHERE period_end IS NOT NULL`,
    )
    .all()
    .flatMap(({ id, feed, start, end, fetched }) => {
      const via = FEED_VIA[feed];
      const places = fetched
        ? (JSON.parse(fetched) as { via: string; count: number }[])
        : via
          ? [{ via, count: null }]
          : [];
      return places.map((place) => ({ id, start, end, ...place }));
    });
}

// One row per day and place, the missing ones included, so that whoever plans
// the next research sees what is left. A place counts from the first day it was
// researched, and no day after `today` is due.
export function coverage(db: Database, from: string, to: string, today: string): CoverageRow[] {
  const all = runs(db);
  const firstDay = new Map<string, string>();
  for (const { via, start } of all) {
    if (start < (firstDay.get(via) ?? "9999")) firstDay.set(via, start);
  }

  return daysBetween(from, to < today ? to : today).flatMap((date) =>
    [...firstDay]
      .filter(([, first]) => first <= date)
      .map(([via]) => via)
      .toSorted()
      .map((via) => {
        const hits = all.filter((r) => r.via === via && r.start <= date && date <= r.end);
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
