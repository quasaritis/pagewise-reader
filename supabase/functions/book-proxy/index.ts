// Fetches free public-domain book files and catalogue results for the reader app, when browsers cannot fetch them directly (no CORS).
// Only a fixed list of free-library hosts is allowed, so this is not an open proxy.
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Expose-Headers": "content-length, content-type, x-final-url",
};
const ALLOWED = [
  "gutenberg.org", "www.gutenberg.org", "gutenberg.pglaf.org", "aleph.gutenberg.org",
  "archive.org", "openlibrary.org", "covers.openlibrary.org", "gutendex.com",
];
const allowedHost = (h: string) => ALLOWED.includes(h) || h.endsWith(".archive.org") || h.endsWith(".gutenberg.org");
const MAX = 120 * 1024 * 1024;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const target = new URL(req.url).searchParams.get("url") || "";
  let u: URL;
  try { u = new URL(target); } catch { return new Response("Bad url", { status: 400, headers: cors }); }
  if (u.protocol !== "https:" && u.protocol !== "http:") return new Response("Bad url", { status: 400, headers: cors });
  if (!allowedHost(u.hostname)) return new Response("Host not allowed", { status: 403, headers: cors });
  let res: Response | null = null;
  let url = u.toString();
  for (let i = 0; i < 6; i++) {
    res = await fetch(url, { redirect: "manual", headers: { "User-Agent": "MarginReader/1.0 (free reading app)" } });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      const next = new URL(res.headers.get("location")!, url);
      if (!allowedHost(next.hostname)) return new Response("Redirect not allowed", { status: 403, headers: cors });
      url = next.toString();
      continue;
    }
    break;
  }
  if (!res || !res.ok) return new Response("Upstream error " + (res ? res.status : ""), { status: 502, headers: cors });
  const len = Number(res.headers.get("content-length") || 0);
  if (len > MAX) return new Response("File too large", { status: 413, headers: cors });
  const headers = new Headers(cors);
  headers.set("Content-Type", res.headers.get("content-type") || "application/octet-stream");
  if (len) headers.set("Content-Length", String(len));
  headers.set("x-final-url", url);
  headers.set("Cache-Control", "public, max-age=3600");
  return new Response(res.body, { status: 200, headers });
});
