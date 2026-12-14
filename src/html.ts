export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const SAFE_HREF = /^(https?:|mailto:|#|\/)/i;

// Returns the URL when its scheme is web-safe, otherwise null so callers can
// fall back to rendering the label without a link.
export function safeHref(url: string | null | undefined): string | null {
  if (!url) return null;
  return SAFE_HREF.test(url) ? url : null;
}
