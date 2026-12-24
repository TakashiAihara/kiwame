import type { Database } from "bun:sqlite";
import { nowIso } from "./db.ts";
import { slug } from "./page.ts";
import { linkKey } from "./seen.ts";
import { registeredOn } from "./store.ts";
import { FEED_VIA } from "./via.ts";

export type PageRequest = {
  url: string;
  title: string;
  // asked = by the person, recurring = seen on several days
  reason: "asked" | "recurring";
  // Where the newest record of this address was found; "unknown" when there is none.
  via: string[];
  published_on?: string;
};

// A repository seen on this many days within the window is worth a look.
const RECURRING_DAYS = 3;
const WINDOW_DAYS = 14;

// Which topic is about each address. Built per request: a few thousand sources
// take milliseconds.
export function pagesByLink(db: Database): Map<string, number> {
  const pages = new Map<string, number>();
  for (const { url, topic_id } of db
    .query<{ url: string; topic_id: number }, []>(
      "SELECT url, topic_id FROM topic_sources WHERE url IS NOT NULL ORDER BY topic_id",
    )
    .all()) {
    pages.set(linkKey(url), topic_id);
  }
  return pages;
}

export type RequestStatus = "asked" | "declined";

export function requestStatuses(db: Database): Map<string, RequestStatus> {
  return new Map(
    db
      .query<{ link: string; status: RequestStatus }, []>("SELECT link, status FROM page_requests")
      .all()
      .map((r) => [r.link, r.status]),
  );
}

// null takes the request back.
export function setPageRequest(
  db: Database,
  { url, title, status }: { url: string; title: string; status: RequestStatus | null },
): void {
  if (status === null) {
    db.query("DELETE FROM page_requests WHERE link = ?").run(linkKey(url));
    return;
  }
  db.query(
    `INSERT INTO page_requests (link, url, title, status, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(link) DO UPDATE SET url = excluded.url, title = excluded.title,
       status = excluded.status, updated_at = excluded.updated_at`,
  ).run(linkKey(url), url, title, status, nowIso());
}

// From the newest entry with this address; the older entries carry no via, but
// the feed of their digest says the same.
function foundAt(db: Database, url: string): Pick<PageRequest, "via" | "published_on"> {
  const row = db
    .query<{ via: string | null; feed: string; published_on: string | null }, [string]>(
      `SELECT i.via, d.feed, json_extract(i.entry, '$.published_on') AS published_on
       FROM items i JOIN documents d ON d.id = i.document_id
       WHERE i.url = ? ORDER BY i.id DESC LIMIT 1`,
    )
    .get(url);
  if (!row) return { via: ["unknown"] };

  // A feed may have any name, but a page takes only a slug as its place.
  const place = slug.safeParse(FEED_VIA[row.feed] ?? row.feed).data ?? "unknown";
  return {
    via: row.via ? (JSON.parse(row.via) as string[]) : [place],
    ...(row.published_on && { published_on: row.published_on }),
  };
}

// What still needs a page: writing one with the address among its sources
// takes it off the list, and so does declining it.
export function openPageRequests(db: Database, today: string): PageRequest[] {
  const pages = pagesByLink(db);
  const statuses = requestStatuses(db);
  const asked = db
    .query<{ link: string; url: string; title: string }, []>(
      "SELECT link, url, title FROM page_requests WHERE status = 'asked' ORDER BY updated_at",
    )
    .all()
    .filter((r) => !pages.has(r.link))
    .map(({ url, title }) => ({ url, title, reason: "asked" as const }));

  const repos = new Map<string, { url: string; title: string; days: Set<string> }>();
  for (const { url, title, day } of db
    .query<{ url: string; title: string; day: string }, [string, string]>(
      `SELECT * FROM (
         SELECT i.url, i.name AS title, ${registeredOn("d.created_at")} AS day
         FROM items i JOIN documents d ON d.id = i.document_id
         WHERE i.kind = 'repo' AND i.url IS NOT NULL
       ) WHERE day > date(?1, ?2) AND day <= ?1 ORDER BY day`,
    )
    .all(today, `-${WINDOW_DAYS} days`)) {
    const link = linkKey(url);
    const repo = repos.get(link) ?? { url, title, days: new Set() };
    repo.days.add(day);
    repos.set(link, repo);
  }
  const recurring = [...repos]
    .filter(
      ([link, repo]) => repo.days.size >= RECURRING_DAYS && !pages.has(link) && !statuses.has(link),
    )
    .map(([, { url, title }]) => ({ url, title, reason: "recurring" as const }));
  return [...asked, ...recurring].map((r) => ({ ...r, ...foundAt(db, r.url) }));
}
