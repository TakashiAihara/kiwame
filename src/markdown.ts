import { marked, Renderer, type Tokens } from "marked";
import { escapeHtml, safeHref } from "./html.ts";

marked.setOptions({ gfm: true, breaks: false });

// Digest markdown comes from feed-derived text, so raw HTML is escaped and
// link/image targets are restricted to web-safe schemes.
class SafeRenderer extends Renderer {
  override html({ text }: Tokens.HTML | Tokens.Tag): string {
    return escapeHtml(text);
  }

  override link(token: Tokens.Link): string {
    return safeHref(token.href) !== null
      ? super.link(token)
      : this.parser.parseInline(token.tokens);
  }

  override image(token: Tokens.Image): string {
    return safeHref(token.href) !== null ? super.image(token) : escapeHtml(token.text);
  }
}

export function renderMarkdown(md: string): string {
  return marked.parse(md, { async: false, renderer: new SafeRenderer() }) as string;
}

// Flattens markdown to plain text for one-line summaries: links keep their
// text, list markers and emphasis marks are dropped, blocks join with spaces.
export function mdToText(md: string): string {
  return md
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/[*_~]{1,3}([^*_~]+)[*_~]{1,3}/g, "$1")
    .replace(/^#{1,6}\s*/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/\|/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function hasHeading(md: string): boolean {
  return marked.lexer(md).some((token) => token.type === "heading");
}

export type MdSection = { title: string; body: string };

// Splits body text at its headings so the UI can place each part by role.
// Titles lose their leading emoji; text before the first heading has title "".
export function splitSections(md: string): MdSection[] {
  const sections: MdSection[] = [{ title: "", body: "" }];
  for (const token of marked.lexer(md)) {
    if (token.type === "heading") {
      sections.push({ title: token.text.replace(/^[^\p{L}\p{N}]+/u, "").trim(), body: "" });
    } else {
      sections.at(-1)!.body += token.raw;
    }
  }
  return sections.filter((s) => s.body.trim() !== "");
}
