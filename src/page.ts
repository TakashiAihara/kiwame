import { z } from "zod";

// One sentence on one line, so headings and bullet lists cannot get in.
const line = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[^\r\n]*$/, "must be a single line");
const lines = z.tuple([line], line);

const question = z.strictObject({
  question: line,
  answer: z.string().trim().min(1).max(200).optional(),
});
const source = z.strictObject({
  title: z.string().trim().min(1),
  url: z.url({ protocol: /^https?$/ }),
});

const tag = line.max(20);

const base = {
  heading: line,
  tags: z.tuple([tag], tag),
  summary: z.tuple([line, line], line),
  why: lines,
  next: lines,
  detail: z.array(line),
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
