// A PDF to keep or send: the pages with highlights, notes, pins and drawings as real PDF annotations.
// Comics, scans and picture folders become a PDF too.
import { loadScript, download } from './util.js';
import { toast } from './ui.js';
import { getFile, annotationsFor } from './store.js';
import { pdfjs, pdfOptions, openDocument } from './formats.js';

const HL = { yellow: [1, 0.84, 0.21], green: [0.53, 0.89, 0.65], blue: [0.59, 0.8, 1], pink: [1, 0.61, 0.78], orange: [1, 0.72, 0.4] };
const INK = { black: [0.09, 0.09, 0.11], red: [0.85, 0.17, 0.17], blue: [0.12, 0.37, 0.84], green: [0.11, 0.54, 0.29], marker: [1, 0.84, 0.21] };
const n = (v) => (Math.round(v * 100) / 100).toString();

export async function savePdf(book) {
  const wait = toast('Preparing your PDF', { duration: 120000 });
  try {
    const [file, anns] = await Promise.all([getFile(book.id), annotationsFor(book.id)]);
    if (!file) throw new Error('Download this book to the device first.');
    await loadScript(new URL('../lib/pdf-lib.min.js', import.meta.url).href);
    const L = window.PDFLib;
    let pdf;
    try { pdf = book.format === 'pdf' ? await L.PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false }) : await fromPictures(L, book, file); } catch (e) {
      if (/encrypt/i.test(e.message)) throw new Error('This PDF is locked by its maker, so notes cannot be added to a copy.');
      throw e;
    }
    // The reader stores places as shares of the page as shown; this turns them back into the PDF's own points.
    let point, src = null;
    if (book.format === 'pdf') {
      const lib = await pdfjs();
      src = await lib.getDocument({ data: await file.arrayBuffer(), ...pdfOptions() }).promise;
      const views = new Map();
      point = async (i) => {
        if (!views.has(i)) views.set(i, (await src.getPage(i + 1)).getViewport({ scale: 1 }));
        const v = views.get(i);
        return { w: v.width, h: v.height, at: (x, y) => v.convertToPdfPoint(x * v.width, y * v.height) };
      };
    } else point = async (i) => { const { width: w, height: h } = pdf.getPage(i).getSize(); return { w, h, at: (x, y) => [x * w, h - y * h] }; };

    let count = 0;
    for (const a of anns) {
      if (a.type === 'highlight') {
        let first = true;
        for (const part of a.parts || []) {
          const p = await point(part.page);
          const quads = part.rects.map(([x, y, w, h]) => [p.at(x, y), p.at(x + w, y), p.at(x, y + h), p.at(x + w, y + h)]);
          const col = HL[a.color] || HL.yellow;
          const ops = `${col.join(' ')} rg ${quads.map(([a1, b1, c1, d1]) => `${[a1, b1, d1, c1].map((q, k) => `${n(q[0])} ${n(q[1])} ${k ? 'l' : 'm'}`).join(' ')} h`).join(' ')} f`;
          annotate(L, pdf, part.page, 'Highlight', quads.flat(), ops, { note: first ? a.note : '', color: col, multiply: true, extra: { QuadPoints: quads.flat(2) } });
          first = false;
        }
        count++;
      } else if (a.type === 'pin') {
        const p = await point(a.page), [x, y] = p.at(a.x, a.y);
        const col = HL[a.color] || HL.pink;
        const k = 9 * 0.5523;
        const c = `${n(x + 9)} ${n(y)} m ${n(x + 9)} ${n(y + k)} ${n(x + k)} ${n(y + 9)} ${n(x)} ${n(y + 9)} c ${n(x - k)} ${n(y + 9)} ${n(x - 9)} ${n(y + k)} ${n(x - 9)} ${n(y)} c ${n(x - 9)} ${n(y - k)} ${n(x - k)} ${n(y - 9)} ${n(x)} ${n(y - 9)} c ${n(x + k)} ${n(y - 9)} ${n(x + 9)} ${n(y - k)} ${n(x + 9)} ${n(y)} c h`;
        annotate(L, pdf, a.page, 'Text', [[x - 9.5, y - 9.5], [x + 9.5, y + 9.5]], `${col.join(' ')} rg 0.09 0.09 0.11 RG 1 w ${c} B`, { note: a.note || 'Pinned here', color: col, extra: { Name: 'Comment' } });
        count++;
      } else if (a.type === 'ink') {
        const p = await point(a.page);
        for (const s of a.strokes || []) {
          const pts = [];
          for (let i = 0; i < s.p.length; i += 2) pts.push(p.at(s.p[i] / 10000, (s.p[i + 1] / 10000) * (p.w / p.h)));
          if (pts.length === 1) pts.push([pts[0][0] + 0.1, pts[0][1]]);
          const col = INK[s.c] || INK.black, w = (s.w / 10000) * p.w;
          let ops = `${col.join(' ')} RG ${n(w)} w 1 J 1 j ${n(pts[0][0])} ${n(pts[0][1])} m`;
          // The same rounded path the reader draws, as cubic curves.
          let from = pts[0];
          for (let i = 1; i < pts.length - 1; i++) {
            const q = pts[i], to = [(q[0] + pts[i + 1][0]) / 2, (q[1] + pts[i + 1][1]) / 2];
            ops += ` ${[from[0] + ((q[0] - from[0]) * 2) / 3, from[1] + ((q[1] - from[1]) * 2) / 3, to[0] + ((q[0] - to[0]) * 2) / 3, to[1] + ((q[1] - to[1]) * 2) / 3, to[0], to[1]].map(n).join(' ')} c`;
            from = to;
          }
          const end = pts[pts.length - 1];
          ops += ` ${n(end[0])} ${n(end[1])} l S`;
          annotate(L, pdf, a.page, 'Ink', pts, ops, { color: col, multiply: s.c === 'marker', grow: w, extra: { InkList: [pts.flat()], BS: { W: w } } });
        }
        count++;
      }
    }
    src?.destroy();
    const bytes = await pdf.save();
    const name = book.title.replace(/[\\/:*?"<>|]+/g, '').trim() || 'book';
    download(new Blob([bytes], { type: 'application/pdf' }), `${name}${count ? ' - with notes' : ''}.pdf`);
    wait();
    toast(count ? 'PDF saved with your notes in it' : 'PDF saved');
  } catch (e) {
    console.error(e);
    wait();
    toast(e.message || 'The PDF could not be made.', { tone: 'error', duration: 6000 });
  }
}

function annotate(L, pdf, page, kind, points, ops, { note = '', color, multiply = false, grow = 1, extra = {} }) {
  const { context: c } = pdf, pg = pdf.getPage(page);
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
  const box = [Math.min(...xs) - grow, Math.min(...ys) - grow, Math.max(...xs) + grow, Math.max(...ys) + grow];
  const look = c.register(c.stream(`${multiply ? '/G gs ' : ''}${ops}`, {
    Type: 'XObject', Subtype: 'Form', BBox: box, Group: { S: 'Transparency' },
    Resources: multiply ? { ExtGState: { G: { Type: 'ExtGState', BM: 'Multiply', ca: kind === 'Ink' ? 0.55 : 1, CA: kind === 'Ink' ? 0.55 : 1 } } } : {},
  }));
  const d = c.obj({ Type: 'Annot', Subtype: kind, Rect: box, F: 4, C: color, ...extra, AP: { N: look } });
  d.set(L.PDFName.of('T'), L.PDFHexString.fromText('Margin'));
  if (note) d.set(L.PDFName.of('Contents'), L.PDFHexString.fromText(note));
  pg.node.addAnnot(c.register(d));
}

async function fromPictures(L, book, file) {
  const doc = await openDocument(book, file);
  const pdf = await L.PDFDocument.create();
  pdf.setTitle(book.title);
  if (book.author) pdf.setAuthor(book.author);
  try {
    for (let i = 0; i < doc.count; i++) {
      const url = await doc.url(i);
      const blob = await (await fetch(url)).blob();
      const b = new Uint8Array(await blob.arrayBuffer());
      let img = null;
      try { if (b[0] === 0xff && b[1] === 0xd8) img = await pdf.embedJpg(b); else if (b[0] === 0x89 && b[1] === 0x50) img = await pdf.embedPng(b); } catch {}
      if (!img) {
        const pic = new Image();
        pic.src = url;
        await pic.decode();
        const c = document.createElement('canvas');
        c.width = pic.naturalWidth; c.height = pic.naturalHeight;
        const g = c.getContext('2d');
        g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(pic, 0, 0);
        img = await pdf.embedJpg(await (await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9))).arrayBuffer());
      }
      const w = 595, h = (595 * img.height) / img.width;
      pdf.addPage([w, h]).drawImage(img, { x: 0, y: 0, width: w, height: h });
    }
  } finally { doc.destroy(); }
  return pdf;
}
