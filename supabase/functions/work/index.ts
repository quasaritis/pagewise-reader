// Adds books to the shared catalogue (public.works) from the real catalogues, so every book page
// carries the catalogue's own title, authors and cover. Clients can read works but never write them.
// POST { ids: ["ol:OL66554W", "pg:1342", "ia:alicesadventures00carr"] } -> { works: [...] }
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const ID = /^(ol|pg|ia):([A-Za-z0-9._-]{1,120})$/;
type Work = { id: string; title: string; authors: string[]; year: number | null; cover_url: string; description: string; subjects: string[] };

const clip = (s: unknown, n: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const unxml = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, "&");
const flipName = (n: string) => n.replace(/,\s*\d{3,4}.*$/, "").split(", ").reverse().join(" ").trim();
const uniq = (a: string[]) => [...new Set(a.filter(Boolean))];

async function get(url: string, type: "json" | "text" = "json") {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 8000);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { "User-Agent": "MarginReader/1.0 (book catalogue)" } });
    if (!r.ok) throw new Error(`${r.status}`);
    return type === "json" ? await r.json() : await r.text();
  } finally { clearTimeout(t); }
}

async function fromOpenLibrary(key: string): Promise<Work | null> {
  if (!/^OL\d+W$/.test(key)) return null;
  const fields = "key,title,author_name,first_publish_year,cover_i,subject";
  const [search, work] = await Promise.all([
    get(`https://openlibrary.org/search.json?q=key:/works/${key}&fields=${fields}&limit=1`).catch(() => null),
    get(`https://openlibrary.org/works/${key}.json`).catch(() => null),
  ]);
  const d = search?.docs?.[0];
  if (!d && !work?.title) return null;
  const desc = typeof work?.description === "string" ? work.description : work?.description?.value || "";
  const cover = d?.cover_i || work?.covers?.find((c: number) => c > 0);
  return {
    id: `ol:${key}`,
    title: clip(d?.title || work?.title, 500),
    authors: uniq((d?.author_name || []).slice(0, 6).map((a: string) => clip(a, 120))),
    year: Number.isFinite(d?.first_publish_year) ? d.first_publish_year : null,
    cover_url: cover ? `https://covers.openlibrary.org/b/id/${cover}-L.jpg` : "",
    description: clip(desc.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/-{3,}[\s\S]*$/, ""), 4000),
    subjects: uniq((d?.subject || work?.subjects || []).slice(0, 20).map((s: string) => clip(s, 80))),
  };
}

async function fromGutenberg(id: string): Promise<Work | null> {
  if (!/^\d{1,7}$/.test(id)) return null;
  const xml: string = await get(`https://www.gutenberg.org/ebooks/${id}.opds`, "text");
  const entry = xml.slice(xml.indexOf("<entry>"));
  if (!entry || entry.length < 10) return null;
  const title = unxml(entry.match(/<title>([\s\S]*?)<\/title>/)?.[1] || "");
  if (!title) return null;
  const authors = uniq([...entry.matchAll(/<name>([\s\S]*?)<\/name>/g)].map((m) => flipName(unxml(m[1]))).slice(0, 6));
  const subjects = uniq([...entry.matchAll(/scheme="http:\/\/purl\.org\/dc\/terms\/LCSH" term="([^"]+)"/g)].map((m) => clip(unxml(m[1]).replace(/ -- Fiction$/, ""), 80))).slice(0, 20);
  return {
    id: `pg:${id}`, title: clip(title, 500), authors, year: null,
    cover_url: `https://www.gutenberg.org/cache/epub/${id}/pg${id}.cover.medium.jpg`,
    description: "", subjects,
  };
}

async function fromArchive(id: string): Promise<Work | null> {
  const m = (await get(`https://archive.org/metadata/${encodeURIComponent(id)}/metadata`))?.result;
  if (!m?.title) return null;
  const arr = (v: unknown) => (Array.isArray(v) ? v : v ? [v] : []) as string[];
  const year = parseInt(String(m.year || m.date || "").slice(0, 4), 10);
  return {
    id: `ia:${id}`,
    title: clip(arr(m.title)[0], 500),
    authors: uniq(arr(m.creator).slice(0, 6).map((a) => clip(flipName(a), 120))),
    year: Number.isFinite(year) && year > 0 && year < 2100 ? year : null,
    cover_url: `https://archive.org/services/img/${encodeURIComponent(id)}`,
    description: clip(arr(m.description).join(" ").replace(/<[^>]+>/g, " "), 4000),
    subjects: uniq(arr(m.subject).flatMap((s) => String(s).split(";")).map((s) => clip(s, 80))).slice(0, 20),
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  let body: { ids?: unknown };
  try { body = await req.json(); } catch { return json({ error: "Invalid request" }, 400); }
  const ids = uniq((Array.isArray(body.ids) ? body.ids : []).map(String)).filter((x) => ID.test(x)).slice(0, 20);
  if (!ids.length) return json({ error: "No valid book ids" }, 400);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const { data: have, error } = await admin.from("works").select("*").in("id", ids);
  if (error) return json({ error: "Catalogue unavailable" }, 500);
  const known = new Map((have || []).map((w) => [w.id, w]));
  const missing = ids.filter((x) => !known.has(x));

  const fetched = await Promise.all(missing.map(async (x) => {
    const [, src, key] = x.match(ID)!;
    try {
      const w = src === "ol" ? await fromOpenLibrary(key) : src === "pg" ? await fromGutenberg(key) : await fromArchive(key);
      return w && w.title ? w : null;
    } catch { return null; }
  }));
  const fresh = fetched.filter(Boolean) as Work[];
  if (fresh.length) {
    await admin.from("works").upsert(fresh, { onConflict: "id", ignoreDuplicates: true });
    for (const w of fresh) known.set(w.id, w);
  }
  return json({ works: ids.map((x) => known.get(x)).filter(Boolean), missing: ids.filter((x) => !known.has(x)) });
});
