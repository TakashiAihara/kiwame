// Where a topic was found. New places need only a label here; an unknown slug
// is shown as it is.
const VIA_LABEL: Record<string, string> = {
  hatebu: "はてブ",
  x: "X",
  qiita: "Qiita",
  zenn: "Zenn",
  "google-news": "Google ニュース",
  discover: "Discover",
  "github-trending": "GitHub Trending",
  unknown: "不明",
};

const VIA_SITE: Record<string, string> = {
  hatebu: "b.hatena.ne.jp",
  x: "x.com",
  qiita: "qiita.com",
  zenn: "zenn.dev",
  "google-news": "news.google.com",
  discover: "www.google.com",
  "github-trending": "github.com",
};

// The older topics carry no via; the feed of their digest says the same.
export const FEED_VIA: Record<string, string> = {
  "hatebu-tech": "hatebu",
  "x-osusume": "x",
  "x-digest": "x",
  "google-news": "google-news",
  "google-foryou": "google-news",
  discover: "discover",
  "github-trending": "github-trending",
};

export const viaLabel = (via: string): string => VIA_LABEL[via] ?? via;
export const viaSite = (via: string): string => VIA_SITE[via] ?? "";

export function feedsOf(via: string): string[] {
  const feeds = Object.keys(FEED_VIA).filter((feed) => FEED_VIA[feed] === via);
  return FEED_VIA[via] ? feeds : [...feeds, via];
}

export function viasOf(
  feed: string,
  page: { sources: readonly { via: readonly string[] }[] } | null,
): string[] {
  return page ? [...new Set(page.sources.flatMap((s) => s.via))] : [FEED_VIA[feed] ?? feed];
}
