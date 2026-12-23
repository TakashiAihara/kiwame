import { z } from "zod";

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
  start: z.string().optional(),
  end: z.string().optional(),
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

export const suggestionInputSchema = z.object({
  kind: z.enum(SUGGESTION_KINDS),
  title: suggestionTitle,
  answer: z.string().trim().min(1).optional(),
});
export type SuggestionInput = z.infer<typeof suggestionInputSchema>;

export const suggestionResultSchema = z
  .object({
    answer: z.string().trim().min(1).optional(),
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

export const topicInputSchema = z.object({
  topic_key: z.string().min(1),
  heading: z.string().min(1),
  category: categorySchema.nullable().optional(),
  summary: z.string().nullable().optional(),
  body_md: z.string().nullable().optional(),
  sources: z.array(topicSourceSchema).optional(),
  suggestions: z.array(suggestionInputSchema).optional(),
  // Initial triage applied only when the topic row is first created; upserts
  // never touch existing triage. Used by import-outline to carry over marks.
  triage: topicTriageInputSchema.optional(),
});
export type TopicInput = z.infer<typeof topicInputSchema>;

export const itemInputSchema = z.object({
  name: z.string().min(1),
  url: z.string().optional(),
  description: z.string().nullable().optional(),
  kind: kindSchema.optional(),
  section: z.string().optional(),
});
export type ItemInput = z.infer<typeof itemInputSchema>;

export const digestInputSchema = z.object({
  id: z.string().min(1).optional(),
  feed: z.string().min(1),
  title: z.string().min(1),
  period: periodSchema.optional(),
  generated_at: z.string().optional(),
  source: sourceSchema.optional(),
  outline_doc_id: z.string().optional(),
  topics: z.array(topicInputSchema).default([]),
  items: z.array(itemInputSchema).default([]),
});
export type DigestInput = z.infer<typeof digestInputSchema>;

export const triagePatchSchema = z.object({
  interest: z.number().int().min(1).max(5).nullable().optional(),
  task_flag: z.boolean().optional(),
  comment: z.string().nullable().optional(),
  read: z.boolean().optional(),
});
export type TriagePatch = z.infer<typeof triagePatchSchema>;

export const tagsPutSchema = z.object({
  tags: z.array(z.string().min(1)).max(50),
});
export type TagsPut = z.infer<typeof tagsPutSchema>;

export const settingsPutSchema = z.object({
  key: z.string().min(1),
  value: z.unknown(),
});
export type SettingsPut = z.infer<typeof settingsPutSchema>;
