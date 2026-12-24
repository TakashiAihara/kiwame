import { z } from "zod";
import { line, slug } from "./page.ts";

const via = z.tuple([slug], slug);
const url = z.url({ protocol: /^https?$/ });

// An article or a post. The place it was published shows from the address.
const article = z.strictObject({
  via,
  title: z.string().trim().min(1),
  url,
  about: line,
  published_on: z.iso.date().optional(),
});

const repo = z.strictObject({
  via,
  // owner/name on GitHub; the address follows from it.
  name: z.string().regex(/^[\w.-]+\/[\w.-]+$/, "must be owner/name"),
  about: line,
  language: z.string().min(1).optional(),
  stars: z.int().min(0).optional(),
  // The articles that mention it; none when found on GitHub itself.
  seen_in: z.array(url).optional(),
});

const tool = z.strictObject({
  via,
  name: line,
  about: line,
  // Its own site, when known.
  url: url.optional(),
  // The articles that mention it.
  seen_in: z.tuple([url], url),
});

const term = z.strictObject({ via, name: line, about: line, seen_in: z.tuple([url], url) });

// Everything that turned up, a topic or not, each kind with its own fields.
export const seenSchema = z.strictObject({
  articles: z.array(article).default([]),
  repos: z.array(repo).default([]),
  tools: z.array(tool).default([]),
  terms: z.array(term).default([]),
});
export type Seen = z.infer<typeof seenSchema>;

export type SeenEntry =
  | ({ kind: "article" } & Seen["articles"][number])
  | ({ kind: "repo" } & Seen["repos"][number])
  | ({ kind: "tool" } & Seen["tools"][number])
  | ({ kind: "term" } & Seen["terms"][number]);

export function seenEntries(seen: Seen): SeenEntry[] {
  return [
    ...seen.articles.map((e) => ({ kind: "article" as const, ...e })),
    ...seen.repos.map((e) => ({ kind: "repo" as const, ...e })),
    ...seen.tools.map((e) => ({ kind: "tool" as const, ...e })),
    ...seen.terms.map((e) => ({ kind: "term" as const, ...e })),
  ];
}

export function entryUrl(entry: SeenEntry): string | null {
  switch (entry.kind) {
    case "article":
      return entry.url;
    case "repo":
      return `https://github.com/${entry.name}`;
    case "tool":
      return entry.url ?? null;
    case "term":
      return null;
  }
}

// One spelling per thing, to match an entry with the pages written about it: a
// repository whichever of its files is linked, anything else (its releases and
// issues included) without the parts that differ between two links to it.
export function linkKey(link: string): string {
  const parsed = URL.parse(link);
  if (!parsed) return link;

  const host = parsed.hostname.replace(/^www\./, "");
  const [owner, name, below] = parsed.pathname.split("/").filter(Boolean);
  if (host === "github.com" && owner && name && (!below || below === "tree" || below === "blob")) {
    return `github.com/${owner}/${name.replace(/\.git$/, "")}`.toLowerCase();
  }
  const query = new URLSearchParams(
    [...parsed.searchParams].filter(([key]) => !/^(utm_.*|fbclid|gclid)$/.test(key)),
  ).toString();
  return `${host}${parsed.pathname.replace(/\/$/, "")}${query ? `?${query}` : ""}`;
}
