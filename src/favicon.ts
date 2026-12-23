// The last part starts with a letter: 192.168.0.1 is not looked up.
const HOST = /^(?=.{1,253}$)([a-z0-9-]+\.)+[a-z][a-z0-9-]*$/i;

// Asks one fixed service, so a host taken from feed data cannot aim the request.
// Google learns the names of the sites in the feeds, but not who reads them: the
// browser asks only this server.
export async function favicon(
  host: string,
  get: (url: string) => Promise<Response> = (url) =>
    fetch(url, { signal: AbortSignal.timeout(5000) }),
): Promise<Response> {
  if (!HOST.test(host)) return new Response("invalid host", { status: 400 });

  try {
    const icon = await get(`https://www.google.com/s2/favicons?domain=${host}&sz=32`);
    const type = icon.headers.get("content-type") ?? "";
    // An unknown site answers 404 with a generic globe, which is worth showing.
    if (/^image\/(png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon)\b/.test(type)) {
      return new Response(await icon.arrayBuffer(), {
        headers: { "content-type": type, "cache-control": "private, max-age=2592000" },
      });
    }
  } catch {
    // Unreachable or too slow: the page still works without the icon.
  }
  return new Response("no icon", {
    status: 502,
    headers: { "cache-control": "private, max-age=3600" },
  });
}
