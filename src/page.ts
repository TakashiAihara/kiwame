import { z } from "zod";
import { hasHeading } from "./markdown.ts";
import { spaceWords } from "./spacing.ts";

// Spaces do not count: kiwame adds some itself, and a text it has stored must
// stay valid when it is registered again.
const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .refine((s) => s.replaceAll(" ", "").length <= max, `at most ${max} characters`)
    .transform(spaceWords);

// One sentence on one line, so headings and bullet lists cannot get in.
export const line = z
  .string()
  .regex(/^[^\r\n]*$/, "must be a single line")
  .pipe(text(100));
const lines = z.tuple([line], line);

// The one part that is free markdown, for the code and tables a sentence cannot
// show. Headings stay out: the frame has its title, and with them it would grow
// into a document of its own. The limit is about two screens, kept as sent.
const detail = z
  .string()
  .max(4000)
  .regex(/\S/, "must not be blank")
  .refine(
    (s) => !hasHeading(s),
    "must not contain headings (text right above a line of --- or === is one too)",
  );

const question = z.strictObject({
  question: line,
  answer: text(200).optional(),
});
export const slug = z
  .string()
  .max(30)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "must be lowercase words joined by hyphens");

const source = z.strictObject({
  // Where it was found, not who published it: the same article can turn up in
  // several places.
  via: z.tuple([slug], slug),
  title: z.string().trim().min(1),
  url: z.url({ protocol: /^https?$/ }),
  published_on: z.iso.date().optional(),
});

// Lowercase English words joined by hyphens: one spelling per thing, so the
// same subject cannot split into several tags.
const tag = slug;

export const SCORE_MAX = 20;
const score = z.int().min(0).max(SCORE_MAX);

// How the author rates a topic for this reader; the list is sorted by it.
const scores = z.strictObject({
  urgency: score,
  importance: score,
  relevance: score,
  learning: score,
  improvement: score,
});
export type Scores = z.infer<typeof scores>;

export const SCORE_LABEL: Record<keyof Scores, string> = {
  urgency: "緊急度",
  importance: "重要度",
  relevance: "関連度",
  learning: "学び",
  improvement: "改善",
};

// From this urgency on, a topic comes before the rest whatever its total.
export const URGENT_FROM = 12;

// A plain sum out of 100, so the numbers on the chart add up to the total.
export function totalScore(s: Scores): number {
  return s.urgency + s.importance + s.relevance + s.learning + s.improvement;
}

const base = {
  // The model that wrote the page.
  model: z.string().trim().min(1).max(60),
  scores,
  heading: line,
  tags: z.tuple([tag], tag),
  summary: z.tuple([line, line], line),
  why: lines,
  next: lines,
  detail: detail.optional(),
  tasks: lines,
  questions: z.tuple([question], question),
  sources: z.tuple([source], source),
};

export const pageSchema = z.discriminatedUnion("category", [
  z.strictObject({ category: z.literal("対応検討"), ...base }),
  z.strictObject({ category: z.literal("導入検討"), ...base, caution: z.array(line) }),
  z.strictObject({ category: z.literal("新しい知識"), ...base }),
]);

// What the author of the digest wrote about one topic, tags included. What the
// person did with it (rating, read mark, comment, own tags) lives on the topic.
export type Page = z.infer<typeof pageSchema>;

export const NEXT_LABEL: Record<Page["category"], string> = {
  対応検討: "対応方針",
  導入検討: "試し方",
  新しい知識: "自分との関係",
};

// The day the news first came out: the oldest of its sources.
export function publishedOn(page: Page): string | null {
  return page.sources.flatMap((s) => s.published_on ?? []).toSorted()[0] ?? null;
}
