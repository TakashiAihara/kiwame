import { marked, Renderer, type Token, type Tokens } from "marked";
import { escapeHtml, safeHref } from "./html.ts";
import { spaceWords } from "./spacing.ts";

marked.setOptions({ gfm: true, breaks: false });

// Digest markdown comes from feed-derived text, so raw HTML is escaped and
// link/image targets are restricted to web-safe schemes.
class SafeRenderer extends Renderer {
  override html({ text }: Tokens.HTML | Tokens.Tag): string {
    return escapeHtml(text);
  }

  private inLink = false;

  override link({ href, title, tokens }: Tokens.Link): string {
    const url = safeHref(href);
    this.inLink = url !== null;
    const text = this.parser.parseInline(tokens);
    this.inLink = false;
    return url === null ? text : outLink(url, text, title);
  }

  // As a link: showing it would tell its host what is being read.
  override image({ href, text }: Tokens.Image): string {
    const url = safeHref(href);
    const label = escapeHtml(spaceWords(text));
    if (url === null) return label;
    return this.inLink ? label || escapeUrl(url) : outLink(url, label || escapeUrl(url));
  }
}

// The parser leaves an address's "&amp;" as it was written.
const escapeUrl = (value: string) => escapeHtml(value.replaceAll("&amp;", "&"));

function outLink(url: string, html: string, title?: string | null): string {
  const tip = title ? ` title="${escapeUrl(title)}"` : "";
  return `<a href="${escapeUrl(url)}"${tip} target="_blank" rel="noopener noreferrer">${html}</a>`;
}

// Words get their spaces here, not when stored: only the parsed text says what
// is prose and what is code.
function spaceProse(token: Token): void {
  if (token.type === "text") token.text = spaceWords(token.text);
}

export function renderMarkdown(md: string): string {
  return marked.parse(md, {
    async: false,
    renderer: new SafeRenderer(),
    walkTokens: spaceProse,
  }) as string;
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
  let found = false;
  marked.walkTokens(marked.lexer(md), (token) => {
    found ||= token.type === "heading";
  });
  return found;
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
