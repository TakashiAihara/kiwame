import type { Page } from "../src/page.ts";

export function page(overrides: Partial<Page> = {}): Page {
  return {
    category: "対応検討",
    heading: "heading",
    tags: ["ai-tag"],
    summary: ["first", "second"],
    why: ["reason"],
    next: ["step"],
    detail: ["deep detail"],
    tasks: ["do it"],
    questions: [{ question: "why?", answer: "because" }],
    sources: [{ title: "s", url: "https://a.example.com" }],
    ...overrides,
  } as Page;
}
