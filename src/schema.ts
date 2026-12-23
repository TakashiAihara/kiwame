import { z } from "zod";
import { pageSchema, slug } from "./page.ts";
import { seenSchema } from "./seen.ts";
import { spaceWords } from "./spacing.ts";

export const KIND_VALUES = ["post", "article", "repo", "tool", "other"] as const;
export const kindSchema = z.enum(KIND_VALUES);
export type Kind = z.infer<typeof kindSchema>;

export const CATEGORY_VALUES = ["対応検討", "導入検討", "新しい知識"] as const;
export const categorySchema = z.enum(CATEGORY_VALUES);
export type Category = z.infer<typeof categorySchema>;

export const SOURCE_VALUES = ["cli", "outline-import"] as const;
export const sourceSchema = z.enum(SOURCE_VALUES);
export type Source = z.infer<typeof sourceSchema>;

export const periodSchema = z.object({
  label: z.string().optional(),
  start: z.iso.date().optional(),
  end: z.iso.date().optional(),
});
export type Period = z.infer<typeof periodSchema>;

export const topicSourceSchema = z.object({
  title: z.string(),
  url: z.string(),
  kind: kindSchema.optional(),
});
export type TopicSource = z.infer<typeof topicSourceSchema>;

export const topicTriageInputSchema = z.object({
  interest: z.number().int().min(1).max(5).nullable().optional(),
  task_flag: z.boolean().optional(),
  comment: z.string().nullable().optional(),
  read: z.boolean().optional(),
});
export type TopicTriageInput = z.infer<typeof topicTriageInputSchema>;

export const SUGGESTION_KINDS = ["task", "question"] as const;
export const SUGGESTION_STATUSES = ["candidate", "dispatched", "done", "dismissed"] as const;
const suggestionTitle = z.string().trim().min(1).max(500);

export const questionInputSchema = z.object({ title: suggestionTitle });

export const suggestionResultSchema = z
  .object({
    answer: z.string().trim().min(1).transform(spaceWords).optional(),
    status: z.enum(SUGGESTION_STATUSES).optional(),
  })
  .refine((r) => r.answer !== undefined || r.status !== undefined, "answer or status is required");
export type SuggestionResult = z.infer<typeof suggestionResultSchema>;

export const suggestionFilterSchema = z.object({
  kind: z.enum(SUGGESTION_KINDS).optional(),
  status: z.enum(SUGGESTION_STATUSES).optional(),
  unanswered: z.enum(["1", "true"]).optional(),
});
export type SuggestionFilter = z.infer<typeof suggestionFilterSchema>;

// The older form, still sent by publish-md and import-outline.
export const markdownTopicSchema = z.object({
  topic_key: z.string().min(1),
  heading: z.string().min(1),
  category: categorySchema.nullable().optional(),
  summary: z.string().nullable().optional(),
  body_md: z.string().nullable().optional(),
  sources: z.array(topicSourceSchema).optional(),

  // Initial triage applied only when the topic row is first created; upserts
  // never touch existing triage. Used by import-outline to carry over marks.
  triage: topicTriageInputSchema.optional(),
});
export type MarkdownTopicInput = z.infer<typeof markdownTopicSchema>;

export const pageTopicSchema = z.strictObject({
  topic_key: z.string().min(1),
  page: pageSchema,
});

// Picks the form by the presence of `page`: a plain z.union would report only
// "Invalid input" instead of the field that is wrong.
export const topicInputSchema = z.looseObject({}).transform((raw, ctx) => {
  const parsed = ("page" in raw ? pageTopicSchema : markdownTopicSchema).safeParse(raw);
  if (parsed.success) return parsed.data;
  for (const { path, message } of parsed.error.issues) {
    ctx.addIssue({ code: "custom", path, message });
  }
  return z.NEVER;
});
export type TopicInput = z.infer<typeof topicInputSchema>;

export const itemInputSchema = z.strictObject({
  name: z.string().min(1),
  url: z.string().optional(),
  description: z.string().transform(spaceWords).nullable().optional(),
  kind: kindSchema.optional(),
  section: z.string().optional(),
});
export type ItemInput = z.infer<typeof itemInputSchema>;

export const digestInputSchema = z
  .strictObject({
    id: z.string().min(1).optional(),
    feed: z.string().min(1),
    title: z.string().min(1),
    period: periodSchema.optional(),
    generated_at: z.string().optional(),
    source: sourceSchema.optional(),
    outline_doc_id: z.string().optional(),
    // How many entries each place gave in this period, 0 included. A place that
    // failed is left out, so that coverage shows it as not done. Without the
    // field, a digest registered before keeps its counts.
    fetched: z.array(z.strictObject({ via: slug, count: z.int().min(0) })).optional(),
    // Required: topics left out are removed from a digest registered before.
    topics: z.array(topicInputSchema),
    seen: seenSchema.optional(),
    // The older form of `seen`, still sent by publish-md and import-outline.
    items: z.array(itemInputSchema).default([]),
  })
  .refine((d) => !d.fetched || (d.period?.start && d.period.end), {
    path: ["period"],
    message: "fetched needs the start and end of the period",
  })
  .refine((d) => new Set(d.fetched?.map((f) => f.via)).size === (d.fetched?.length ?? 0), {
    path: ["fetched"],
    message: "each via may appear once",
  });
export type DigestInput = z.infer<typeof digestInputSchema>;
export type MarkdownDigestInput = Omit<DigestInput, "topics"> & { topics: MarkdownTopicInput[] };

export const coverageRangeSchema = z
  .object({ from: z.iso.date(), to: z.iso.date() })
  .refine((r) => r.from <= r.to, "from must not be after to")
  .refine(
    (r) => Date.parse(r.to) - Date.parse(r.from) < 366 * 24 * 60 * 60 * 1000,
    "at most 366 days",
  );

export const pageRequestSchema = z.strictObject({
  url: z.url({ protocol: /^https?$/ }),
  title: z.string().trim().min(1),
  // Empty takes the request back.
  status: z.enum(["asked", "declined", ""]).default("asked"),
  // The row whose button was pressed, to answer with its button.
  item: z.coerce.number().int().optional(),
});

export const triagePatchSchema = z.object({
  interest: z.number().int().min(1).max(5).nullable().optional(),
  task_flag: z.boolean().optional(),
  comment: z.string().nullable().optional(),
  read: z.boolean().optional(),
});
export type TriagePatch = z.infer<typeof triagePatchSchema>;

export const tagsPutSchema = z.object({
  tags: z
    .array(z.string().min(1))
    .max(50)
    .transform((tags) => [...new Set(tags)]),
});
export type TagsPut = z.infer<typeof tagsPutSchema>;

export const settingsPutSchema = z.object({
  key: z.string().min(1),
  value: z.unknown(),
});
export type SettingsPut = z.infer<typeof settingsPutSchema>;
