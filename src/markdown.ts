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

// Body text without its section headings, for a one-line preview.
export function mdExcerpt(md: string, max = 160): string {
  return mdToText(md.replace(/^#{1,6}\s.*$/gm, "")).slice(0, max);
}
