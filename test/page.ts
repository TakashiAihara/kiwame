import type { Page } from "../src/page.ts";

export function page(overrides: Partial<Page> = {}): Page {
  return {
    category: "対応検討",
    heading: "heading",
    model: "some-model",
    tags: ["ai-tag"],
    scores: { urgency: 3, importance: 3, relevance: 3, learning: 3, improvement: 3 },
    summary: ["first", "second"],
    why: ["reason"],
    next: ["step"],
    detail: ["deep detail"],
    tasks: ["do it"],
    questions: [{ question: "why?", answer: "because" }],
    sources: [{ via: ["zenn"], title: "s", url: "https://a.example.com" }],
    ...overrides,
  } as Page;
}
