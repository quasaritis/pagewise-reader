// Every supported file type is turned into one of two shapes:
//   paged  - fixed pages (PDF, comics, image folders, picture-only EPUBs)
//   reflow - text that flows into pages (EPUB, TXT, Markdown, HTML)
import { loadScript, naturalCompare, makeThumb, loadImage, esc } from './util.js';

const IMG_RE = /\.(jpe?g|png|webp|gif|avif|bmp|jfif)$/i;
const SKIP_RE = /(^|\/)(__MACOSX|\.)|thumbs\.db$/i;
const BASE = new URL('../', import.meta.url).href;

export const ACCEPT = '.pdf,.epub,.cbz,.cbr,.cb7,.cbt,.zip,.rar,.7z,.tar,.txt,.md,.markdown,.html,.htm,.xhtml,.fb2,.jpg,.jpeg,.png,.webp,.gif,.avif,.bmp,application/pdf,application/epub+zip,image/*,text/plain';

export const FORMAT_LABEL = { pdf: 'PDF', epub: 'EPUB', comic: 'Comic', txt: 'Text', md: 'Markdown', html: 'HTML', fb2: 'FB2', images: 'Images' };

const extOf = (name = '') => (name.match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
const baseName = (name = '') => name.split('/').pop().replace(/\.[a-z0-9]+$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();

async function sniff(file) {
  const b = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  const s = String.fromCharCode(...b);
  if (s.startsWith('%PDF')) return 'pdf';
  if (b[0] === 0x50 && b[1] === 0x4b) return 'zip';
  if (s.startsWith('Rar!')) return 'rar';
  if (b[0] === 0x37 && b[1] === 0x7a && b[2] === 0xbc && b[3] === 0xaf) return '7z';
  const t = new Uint8Array(await file.slice(257, 262).arrayBuffer());
  if (String.fromCharCode(...t) === 'ustar') return 'tar';
  return '';
}

/* ---------------- libraries ---------------- */
let pdfReady;
export function pdfjs() {
  return (pdfReady ||= loadScript(BASE + 'lib/pdfjs/pdf.min.js').then(() => {
    const lib = window.pdfjsLib;
    lib.GlobalWorkerOptions.workerSrc = BASE + 'lib/pdfjs/pdf.worker.min.js';
    return lib;
  }));
}
const jszip = () => loadScript(BASE + 'lib/jszip.min.js').then(() => window.JSZip);
let archiveReady;
const libarchive = () => (archiveReady ||= import(BASE + 'lib/libarchive/libarchive.js').then((m) => {
  m.Archive.init({ workerUrl: BASE + 'lib/libarchive/worker-bundle.js' });
  return m.Archive;
}));

/* ---------------- archives -> list of entries {name, blob()} ---------------- */
async function zipEntries(file) {
  const JSZip = await jszip();
  const zip = await JSZip.loadAsync(file);
  const out = [];
  zip.forEach((path, entry) => {
    if (entry.dir || SKIP_RE.test(path)) return;
    out.push({ name: path, blob: () => entry.async('blob') });
  });
  return { entries: out, zip };
}

function tarEntries(buf) {
  const u8 = new Uint8Array(buf);
  const out = [];
  let off = 0;
  const str = (a, b) => { let s = ''; for (let i = a; i < b && u8[i]; i++) s += String.fromCharCode(u8[i]); return s; };
  let longName = null;
  while (off + 512 <= u8.length) {
    const name = str(off, off + 100);
    if (!name) break;
    const size = parseInt(str(off + 124, off + 136).trim() || '0', 8);
    const type = String.fromCharCode(u8[off + 156] || 48);
    const prefix = str(off + 345, off + 500);
    const start = off + 512;
    if (type === 'L') longName = str(start, start + size);
    else if (type === '0' || type === '\0') {
      const full = longName || (prefix ? prefix + '/' + name : name);
      longName = null;
      const data = u8.subarray(start, start + size);
      if (!SKIP_RE.test(full)) out.push({ name: full, blob: async () => new Blob([data]) });
    }
    off = start + Math.ceil(size / 512) * 512;
  }
  return out;
}

async function libarchiveEntries(file, onProgress) {
  const Archive = await libarchive();
  const arc = await Archive.open(file);
  if (await arc.hasEncryptedData()) throw new Error('This archive is password protected.');
  let n = 0;
  await arc.extractFiles(() => { n++; onProgress?.(`Unpacking page ${n}`); });
  const list = await arc.getFilesArray();
  return list
    .filter((x) => x.file && !SKIP_RE.test(x.path + x.file.name))
    .map((x) => { const f = x.file; return { name: x.path + f.name, blob: async () => f }; });
}

async function archiveEntries(file, kind, onProgress) {
  if (kind === 'zip') return (await zipEntries(file)).entries;
  if (kind === 'tar') return tarEntries(await file.arrayBuffer());
  return libarchiveEntries(file, onProgress);
}

/* ---------------- import: work out what a file is, its title, cover, page count ---------------- */
export async function inspectFile(file, onProgress = () => {}) {
  const ext = extOf(file.name);
  const magic = await sniff(file);
  const title = baseName(file.name);

  if (magic === 'pdf' || ext === 'pdf') return inspectPdf(file, title);
  if (IMG_RE.test(file.name) && !magic) return inspectImages([file], title);
  if (ext === 'epub' || (magic === 'zip' && ext !== 'cbz' && (await isEpub(file)))) return inspectEpub(file, title);
  if (['txt', 'md', 'markdown', 'html', 'htm', 'xhtml', 'fb2'].includes(ext) && !magic) {
    const kind = ext === 'markdown' ? 'md' : ['htm', 'xhtml'].includes(ext) ? 'html' : ext;
    return { title, author: '', format: kind, kind: 'reflow', ext, pages: 0, cover: null };
  }
  const kind = magic || ({ cbz: 'zip', zip: 'zip', cbr: 'rar', rar: 'rar', cb7: '7z', '7z': '7z', cbt: 'tar', tar: 'tar' }[ext]);
  if (kind) {
    onProgress('Opening archive');
    const entries = await archiveEntries(file, kind, onProgress);
    const images = entries.filter((e) => IMG_RE.test(e.name)).sort((a, b) => naturalCompare(a.name, b.name));
    if (!images.length) {
      // An archive that wraps a single PDF or EPUB: unwrap it.
      const inner = entries.find((e) => /\.(pdf|epub)$/i.test(e.name));
      if (inner) {
        const blob = await inner.blob();
        const f = new File([blob], inner.name.split('/').pop(), { type: blob.type });
        return { ...(await inspectFile(f, onProgress)), unwrapped: f };
      }
      throw new Error('No pages found inside this archive.');
    }
    const cover = await thumbFromBlob(await images[0].blob());
    const comicInfo = entries.find((e) => /comicinfo\.xml$/i.test(e.name));
    let meta = {};
    if (comicInfo) meta = parseComicInfo(await (await comicInfo.blob()).text());
    return { title: meta.title || title, author: meta.author || '', format: 'comic', kind: 'paged', ext: ext || kind, pages: images.length, cover, rtl: meta.rtl };
  }
  throw new Error(`“.${ext || 'unknown'}” files are not supported yet.`);
}

function parseComicInfo(xml) {
  try {
    const d = new DOMParser().parseFromString(xml, 'application/xml');
    const g = (t) => d.querySelector(t)?.textContent?.trim() || '';
    const series = g('Series');
    const num = g('Number');
    const title = g('Title') || (series ? `${series}${num ? ' ' + num : ''}` : '');
    return { title, author: g('Writer'), rtl: /yes/i.test(g('Manga')) && /right/i.test(g('Manga') + 'right') };
  } catch { return {}; }
}

async function isEpub(file) {
  try {
    const head = await file.slice(30, 70).text();
    return head.includes('mimetypeapplication/epub+zip');
  } catch { return false; }
}

async function thumbFromBlob(blob) {
  const url = URL.createObjectURL(blob);
  try { return await makeThumb(await loadImage(url)); } catch { return null; } finally { URL.revokeObjectURL(url); }
}

async function inspectPdf(file, title) {
  const lib = await pdfjs();
  const doc = await lib.getDocument({ data: await file.arrayBuffer(), ...pdfOptions() }).promise;
  let meta = {};
  try { meta = (await doc.getMetadata()).info || {}; } catch {}
  let cover = null;
  try {
    const page = await doc.getPage(1);
    const vp0 = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: 420 / vp0.width });
    const c = document.createElement('canvas');
    c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    cover = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.84));
  } catch {}
  const pages = doc.numPages;
  doc.destroy();
  const cleanTitle = (meta.Title || '').trim();
  return {
    title: cleanTitle && cleanTitle.length > 2 && !/^(untitled|microsoft word|document\d*)/i.test(cleanTitle) ? cleanTitle : title,
    author: (meta.Author || '').trim(),
    format: 'pdf', kind: 'paged', ext: 'pdf', pages, cover,
  };
}

async function inspectImages(files, title) {
  const sorted = [...files].sort((a, b) => naturalCompare(a.webkitRelativePath || a.name, b.webkitRelativePath || b.name));
  const cover = await thumbFromBlob(sorted[0]);
  return { title, author: '', format: 'comic', kind: 'paged', ext: 'images', pages: sorted.length, cover };
}

// A folder of images, or several images picked at once, becomes one comic stored as a ZIP.
export async function packImages(files, title) {
  const JSZip = await jszip();
  const zip = new JSZip();
  const sorted = [...files].filter((f) => IMG_RE.test(f.name)).sort((a, b) => naturalCompare(a.webkitRelativePath || a.name, b.webkitRelativePath || b.name));
  sorted.forEach((f, i) => zip.file(`${String(i + 1).padStart(4, '0')}-${f.name}`, f));
  const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
  const file = new File([blob], `${title}.cbz`, { type: 'application/vnd.comicbook+zip' });
  const info = await inspectImages(sorted, title);
  return { file, info: { ...info, ext: 'cbz' } };
}

/* ---------------- EPUB ---------------- */
const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '');
function resolvePath(base, rel) {
  if (/^[a-z]+:/i.test(rel)) return rel;
  const parts = (dirOf(base) + rel.split('#')[0]).split('/');
  const out = [];
  for (const p of parts) { if (p === '..') out.pop(); else if (p !== '.' && p !== '') out.push(p); }
  return decodeURIComponent(out.join('/'));
}
const parseXml = (text, type = 'application/xml') => new DOMParser().parseFromString(text, type);

async function epubPackage(file) {
  const JSZip = await jszip();
  const zip = await JSZip.loadAsync(file);
  const find = (p) => zip.file(p) || zip.file(decodeURIComponent(p)) || Object.values(zip.files).find((f) => f.name.toLowerCase() === p.toLowerCase());
  const container = parseXml(await find('META-INF/container.xml').async('text'));
  const opfPath = container.querySelector('rootfile')?.getAttribute('full-path');
  if (!opfPath) throw new Error('This EPUB is missing its table of contents.');
  const opf = parseXml(await find(opfPath).async('text'));
  const meta = (tag) => opf.getElementsByTagNameNS('*', tag)[0]?.textContent?.trim() || '';
  const manifest = {};
  for (const item of opf.getElementsByTagNameNS('*', 'item')) {
    manifest[item.getAttribute('id')] = { href: resolvePath(opfPath, item.getAttribute('href')), type: item.getAttribute('media-type') || '', props: item.getAttribute('properties') || '' };
  }
  const spineEl = opf.getElementsByTagNameNS('*', 'spine')[0];
  const spine = [...opf.getElementsByTagNameNS('*', 'itemref')].map((r) => manifest[r.getAttribute('idref')]).filter((x) => x && /html|xml/.test(x.type));
  let coverHref = Object.values(manifest).find((m) => m.props.includes('cover-image'))?.href;
  if (!coverHref) {
    const cid = [...opf.getElementsByTagNameNS('*', 'meta')].find((m) => m.getAttribute('name') === 'cover')?.getAttribute('content');
    if (cid && manifest[cid]) coverHref = manifest[cid].href;
  }
  if (!coverHref) coverHref = Object.values(manifest).find((m) => /image/.test(m.type) && /cover/i.test(m.href))?.href;
  const fixed = /pre-paginated/.test(opf.querySelector('meta[property="rendition:layout"]')?.textContent || '');
  const rtl = spineEl?.getAttribute('page-progression-direction') === 'rtl';
  return { zip, find, opfPath, manifest, spine, coverHref, title: meta('title'), author: meta('creator'), lang: meta('language'), fixed, rtl };
}

async function inspectEpub(file, title) {
  const pkg = await epubPackage(file);
  let cover = null;
  if (pkg.coverHref && pkg.find(pkg.coverHref)) cover = await thumbFromBlob(await pkg.find(pkg.coverHref).async('blob'));
  return { title: pkg.title || title, author: pkg.author || '', format: 'epub', kind: 'reflow', ext: 'epub', pages: 0, cover, rtl: pkg.rtl };
}

const ALLOWED_ATTR = /^(href|src|alt|title|id|colspan|rowspan|lang|dir|epub:type|xlink:href|width|height|viewbox|xmlns|xmlns:xlink|d|x|y|preserveaspectratio)$/i;
function sanitize(root) {
  root.querySelectorAll('script,style,link,meta,iframe,object,embed,form,input,button,audio,video,noscript,base').forEach((n) => n.remove());
  root.querySelectorAll('*').forEach((el) => {
    for (const at of [...el.attributes]) {
      if (!ALLOWED_ATTR.test(at.name) || /^\s*javascript:/i.test(at.value)) el.removeAttribute(at.name);
    }
  });
}

/* ---------------- opening a book for reading ---------------- */
export async function openDocument(book, file, onProgress = () => {}) {
  if (book.format === 'pdf') return openPdf(file);
  if (book.format === 'comic') return openComic(file, book, onProgress);
  if (book.format === 'epub') return openEpub(file, onProgress);
  return openText(file, book);
}

export function pdfOptions() {
  return { cMapUrl: BASE + 'lib/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: BASE + 'lib/pdfjs/standard_fonts/', isEvalSupported: false };
}

async function openPdf(file) {
  const lib = await pdfjs();
  const doc = await lib.getDocument({ data: await file.arrayBuffer(), ...pdfOptions() }).promise;
  const sizes = [];
  const first = await doc.getPage(1);
  const v1 = first.getViewport({ scale: 1 });
  for (let i = 0; i < doc.numPages; i++) sizes.push({ w: v1.width, h: v1.height });
  const textCache = new Map();
  let outline = [];
  try {
    const raw = (await doc.getOutline()) || [];
    const walk = async (items, depth) => {
      for (const it of items) {
        let page = null;
        try {
          let dest = it.dest;
          if (typeof dest === 'string') dest = await doc.getDestination(dest);
          if (dest) page = (await doc.getPageIndex(dest[0])) + 1;
        } catch {}
        if (page) outline.push({ title: it.title, page, depth });
        if (it.items?.length && depth < 3) await walk(it.items, depth + 1);
      }
    };
    await walk(raw, 0);
  } catch { outline = []; }
  return {
    kind: 'paged', type: 'pdf', count: doc.numPages, sizes, outline, lib, doc,
    async size(i) {
      const p = await doc.getPage(i + 1);
      const v = p.getViewport({ scale: 1 });
      sizes[i] = { w: v.width, h: v.height };
      return sizes[i];
    },
    async text(i) {
      if (textCache.has(i)) return textCache.get(i);
      const p = await doc.getPage(i + 1);
      const tc = await p.getTextContent();
      const t = tc.items.map((x) => x.str + (x.hasEOL ? '\n' : '')).join('').replace(/[ \t]+/g, ' ');
      textCache.set(i, t);
      return t;
    },
    destroy() { try { doc.destroy(); } catch {} },
  };
}

async function openComic(file, book, onProgress) {
  let entries;
  const ext = (book.ext || '').toLowerCase();
  const magic = await sniff(file);
  const kind = magic || ({ cbz: 'zip', zip: 'zip', images: 'zip', cbr: 'rar', rar: 'rar', cb7: '7z', '7z': '7z', cbt: 'tar', tar: 'tar' }[ext]);
  if (!kind && IMG_RE.test(file.name || '')) entries = [{ name: file.name, blob: async () => file }];
  else entries = await archiveEntries(file, kind || 'zip', onProgress);
  const images = entries.filter((e) => IMG_RE.test(e.name)).sort((a, b) => naturalCompare(a.name, b.name));
  return comicFromEntries(images);
}

function comicFromEntries(images) {
  const urls = new Map();
  const sizes = images.map(() => null);
  return {
    kind: 'paged', type: 'comic', count: images.length, sizes, outline: [],
    async url(i) {
      if (!urls.has(i)) urls.set(i, images[i].blob().then((b) => URL.createObjectURL(b)));
      return urls.get(i);
    },
    async size(i) {
      if (sizes[i]) return sizes[i];
      const img = await loadImage(await this.url(i));
      sizes[i] = { w: img.naturalWidth, h: img.naturalHeight };
      return sizes[i];
    },
    async text() { return ''; },
    destroy() { for (const p of urls.values()) p.then((u) => URL.revokeObjectURL(u)); },
  };
}

async function openEpub(file, onProgress) {
  const pkg = await epubPackage(file);
  const resourceUrls = new Map();
  const resUrl = async (path) => {
    if (resourceUrls.has(path)) return resourceUrls.get(path);
    const f = pkg.find(path);
    if (!f) return '';
    const url = URL.createObjectURL(await f.async('blob'));
    resourceUrls.set(path, url);
    return url;
  };
  const chapters = [];
  const idToChapter = new Map();
  let imageOnly = 0;
  for (let i = 0; i < pkg.spine.length; i++) {
    const item = pkg.spine[i];
    onProgress(`Preparing chapter ${i + 1} of ${pkg.spine.length}`);
    const f = pkg.find(item.href);
    if (!f) continue;
    const text = await f.async('text');
    let d = parseXml(text, 'application/xhtml+xml');
    if (d.querySelector('parsererror')) d = parseXml(text, 'text/html');
    const body = d.body || d.querySelector('body') || d.documentElement;
    sanitize(body);
    for (const img of body.querySelectorAll('img[src]')) img.setAttribute('src', await resUrl(resolvePath(item.href, img.getAttribute('src'))));
    for (const im of body.querySelectorAll('image')) {
      const href = im.getAttribute('xlink:href') || im.getAttribute('href');
      if (href) { const u = await resUrl(resolvePath(item.href, href)); im.setAttribute('href', u); im.setAttribute('xlink:href', u); }
    }
    for (const a of body.querySelectorAll('a[href]')) {
      const href = a.getAttribute('href');
      if (/^[a-z]+:/i.test(href)) { a.setAttribute('target', '_blank'); a.setAttribute('rel', 'noopener'); continue; }
      const [p, hash] = href.split('#');
      a.setAttribute('data-link', (p ? resolvePath(item.href, p) : item.href) + (hash ? '#' + hash : ''));
      a.removeAttribute('href');
    }
    const plain = (body.textContent || '').replace(/\s+/g, '');
    const imgs = body.querySelectorAll('img,image').length;
    if (plain.length < 12 && imgs === 1) imageOnly++;
    const heading = body.querySelector('h1,h2,h3')?.textContent?.trim();
    idToChapter.set(item.href, chapters.length);
    const html = (new XMLSerializer().serializeToString(body)).replace(/^<body[^>]*>|<\/body>$/g, '');
    chapters.push({ href: item.href, title: heading || '', html, chars: plain.length });
  }
  if (!chapters.length) throw new Error('This EPUB has no readable chapters.');

  // Picture-only EPUBs (most manga EPUBs) read better as pages.
  if (imageOnly >= Math.max(2, chapters.length * 0.8)) {
    const images = [];
    for (const ch of chapters) {
      const m = ch.html.match(/(?:src|href)="(blob:[^"]+)"/);
      if (m) images.push({ name: ch.href, blob: async () => (await fetch(m[1])).blob() });
    }
    const comic = comicFromEntries(images);
    comic.rtl = pkg.rtl;
    return comic;
  }

  const toc = await epubToc(pkg, idToChapter);
  for (const t of toc) if (chapters[t.chapter] && !chapters[t.chapter].title) chapters[t.chapter].title = t.title;
  return {
    kind: 'reflow', type: 'epub', chapters, toc, lang: pkg.lang,
    resolveLink(ref) {
      const [p, hash] = ref.split('#');
      const idx = idToChapter.get(p);
      return idx == null ? null : { chapter: idx, anchor: hash || '' };
    },
    destroy() { for (const u of resourceUrls.values()) URL.revokeObjectURL(u); },
  };
}

async function epubToc(pkg, idToChapter) {
  const out = [];
  const add = (title, href, depth) => {
    const path = href.split('#')[0];
    const idx = idToChapter.get(path);
    if (idx != null && title) out.push({ title: title.trim().replace(/\s+/g, ' '), chapter: idx, anchor: href.split('#')[1] || '', depth });
  };
  try {
    const nav = Object.values(pkg.manifest).find((m) => m.props.includes('nav'));
    if (nav && pkg.find(nav.href)) {
      const d = parseXml(await pkg.find(nav.href).async('text'), 'application/xhtml+xml');
      const tocNav = [...d.getElementsByTagName('nav')].find((n) => /toc/.test(n.getAttribute('epub:type') || n.getAttributeNS?.('http://www.idpf.org/2007/ops', 'type') || '')) || d.getElementsByTagName('nav')[0];
      const walk = (ol, depth) => {
        for (const li of ol?.children || []) {
          const a = li.querySelector(':scope > a, :scope > span > a') || li.getElementsByTagName('a')[0];
          if (a?.getAttribute('href')) add(a.textContent, resolvePath(nav.href, a.getAttribute('href')), depth);
          const sub = li.getElementsByTagName('ol')[0];
          if (sub && depth < 2) walk(sub, depth + 1);
        }
      };
      if (tocNav) walk(tocNav.getElementsByTagName('ol')[0], 0);
    }
    if (!out.length) {
      const ncx = Object.values(pkg.manifest).find((m) => /dtbncx/.test(m.type));
      if (ncx && pkg.find(ncx.href)) {
        const d = parseXml(await pkg.find(ncx.href).async('text'));
        const walk = (parent, depth) => {
          for (const np of parent.children) {
            if (np.localName !== 'navPoint') continue;
            const label = np.getElementsByTagNameNS('*', 'text')[0]?.textContent || '';
            const src = np.getElementsByTagNameNS('*', 'content')[0]?.getAttribute('src') || '';
            add(label, resolvePath(ncx.href, src), depth);
            if (depth < 2) walk(np, depth + 1);
          }
        };
        const map = d.getElementsByTagNameNS('*', 'navMap')[0];
        if (map) walk(map, 0);
      }
    }
  } catch {}
  return out;
}

async function openText(file, book) {
  let text = await file.text();
  let chapters = [];
  if (book.format === 'html') {
    const d = parseXml(text, 'text/html');
    sanitize(d.body);
    d.body.querySelectorAll('img').forEach((i) => { if (!/^(data|blob):/.test(i.getAttribute('src') || '')) i.remove(); });
    chapters = [{ title: d.title || book.title, html: d.body.innerHTML }];
  } else if (book.format === 'fb2') {
    const d = parseXml(text);
    const sections = [...d.getElementsByTagNameNS('*', 'section')].filter((s) => s.parentElement?.localName === 'body');
    chapters = sections.map((s, i) => {
      const title = s.getElementsByTagNameNS('*', 'title')[0]?.textContent?.trim() || `Part ${i + 1}`;
      const paras = [...s.getElementsByTagNameNS('*', 'p')].map((p) => `<p>${esc(p.textContent)}</p>`).join('');
      return { title, html: `<h2>${esc(title)}</h2>${paras}` };
    });
  } else {
    text = text.replace(/\r\n?/g, '\n');
    // Split long texts at chapter headings so the table of contents works.
    const re = /^(?:#{1,2}\s+.+|(?:chapter|chapitre|kapitel|capítulo|part|book|अध्याय|भाग)\s+[\divxlc]+.*|[IVXLC]{1,6}\.?\s*$)/gim;
    const marks = [];
    let m;
    while ((m = re.exec(text))) marks.push(m.index);
    const pieces = [];
    if (marks.length >= 2) {
      if (marks[0] > 0) pieces.push(text.slice(0, marks[0]));
      marks.forEach((s, i) => pieces.push(text.slice(s, marks[i + 1] ?? text.length)));
    } else {
      const size = 40000;
      for (let i = 0; i < text.length; i += size) {
        let end = Math.min(text.length, i + size);
        const nl = text.indexOf('\n\n', end);
        if (nl > 0 && nl - end < 4000) end = nl;
        pieces.push(text.slice(i, end));
        i = end - size;
      }
    }
    chapters = pieces.filter((p) => p.trim()).map((p, i) => {
      const lines = p.trim().split('\n');
      const first = lines[0].replace(/^#+\s*/, '').trim();
      const isHead = marks.length >= 2 && first.length < 90;
      const body = (isHead ? lines.slice(1).join('\n') : p).trim();
      const paras = body.split(/\n\s*\n/).map((para) => {
        const t = para.trim();
        if (!t) return '';
        if (book.format === 'md' && /^#{3,6}\s/.test(t)) return `<h3>${esc(t.replace(/^#+\s*/, ''))}</h3>`;
        let html = esc(t).replace(/\n/g, ' ');
        if (book.format === 'md') html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\*(.+?)\*/g, '<em>$1</em>');
        return `<p>${html}</p>`;
      }).join('');
      return { title: isHead ? first : (pieces.length > 1 ? `Part ${i + 1}` : book.title), html: (isHead ? `<h2>${esc(first)}</h2>` : '') + paras };
    });
  }
  if (!chapters.length) chapters = [{ title: book.title, html: '<p>This file is empty.</p>' }];
  return {
    kind: 'reflow', type: book.format, chapters,
    toc: chapters.length > 1 ? chapters.map((c, i) => ({ title: c.title, chapter: i, anchor: '', depth: 0 })) : [],
    resolveLink: () => null,
    destroy() {},
  };
}
