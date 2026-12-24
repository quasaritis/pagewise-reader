// Reader engine for flowing text: EPUB, TXT, Markdown, HTML, FB2.
// Text is poured into CSS columns so it turns like pages, or shown as one long scroll.
import { clamp, reducedMotion } from './util.js';

export class FlowEngine {
  constructor(doc, book, settings, host) {
    this.doc = doc;
    this.book = book;
    this.host = host;
    this.settings = settings;
    this.layout = book.view?.layout || settings.pdfMode;
    this.chapter = 0;
    this.cpage = 0;
    this.cpages = 1;
    this.annotations = [];
    this.flipOn = settings.flip;
    this.chars = doc.chapters.map((c) => Math.max(1, c.chars ?? c.html.replace(/<[^>]+>/g, '').length));
    this.total = this.chars.reduce((a, b) => a + b, 0);
    this.prefix = [];
    let s = 0;
    for (const c of this.chars) { this.prefix.push(s); s += c; }
    this.plainCache = new Map();
  }

  async mount(stage) {
    this.stage = stage;
    stage.classList.add('fv-stage');
    stage.innerHTML = '<div class="fv"><div class="fv-page"><div class="fv-content" lang=""></div></div><div class="fv-ribbon" hidden></div></div>';
    this.view = stage.querySelector('.fv');
    this.box = stage.querySelector('.fv-page');
    this.content = stage.querySelector('.fv-content');
    if (this.doc.lang) this.content.setAttribute('lang', this.doc.lang);
    this.applyTypography(this.settings);
    this.ro = new ResizeObserver(() => {
      const w = stage.clientWidth, h = stage.clientHeight;
      if (w === this.lw && h === this.lh) return;
      this.lw = w; this.lh = h;
      clearTimeout(this.rt);
      this.rt = setTimeout(() => this.relayout(), this.mounted ? 140 : 0);
    });
    this.view.addEventListener('scroll', () => this.onScroll(), { passive: true });
    this.content.addEventListener('click', (e) => {
      const a = e.target.closest('[data-link]');
      if (!a) return;
      e.preventDefault();
      e.stopPropagation();
      const to = this.doc.resolveLink?.(a.dataset.link);
      if (to) { this.host.onLeave?.(); this.jumpToAnchor(to.chapter, to.anchor); }
    });
    await document.fonts?.ready;
    this.mounted = true;
    this.ro.observe(stage);
  }

  destroy() {
    this.ro?.disconnect();
    this.stage.innerHTML = '';
    this.stage.classList.remove('fv-stage', 'fv-scroll', 'fv-two');
  }

  applyTypography(s) {
    this.settings = s;
    const fonts = {
      literata: "'Literata', Georgia, serif",
      grotesk: "'Schibsted Grotesk', system-ui, sans-serif",
      atkinson: "'Atkinson Hyperlegible', system-ui, sans-serif",
      system: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
    };
    const st = this.stage.style;
    st.setProperty('--fv-font', fonts[s.font] || fonts.literata);
    st.setProperty('--fv-size', `${s.fontSize}px`);
    st.setProperty('--fv-lh', s.lineHeight);
    const m = { narrow: 0.6, normal: 1, wide: 1.6 }[s.margins] || 1;
    st.setProperty('--fv-margin', m);
  }

  setOptions({ layout, flip, typography } = {}) {
    if (layout) this.layout = layout;
    if (flip != null) this.flipOn = flip;
    if (typography) this.applyTypography(typography);
    this.relayout();
  }

  get scrollMode() { return this.layout === 'scroll'; }

  async relayout() {
    const keep = this.loaded ? this.location : this.pending || { chapter: 0, frac: 0 };
    this.stage.classList.toggle('fv-scroll', this.scrollMode);
    await this.renderChapter(keep.chapter, keep.frac, true);
  }

  async renderChapter(index, frac = 0, force = false) {
    index = clamp(index, 0, this.doc.chapters.length - 1);
    if (!force && this.loaded && index === this.chapter) { this.goToFrac(frac); return; }
    const token = (this.rtoken = (this.rtoken || 0) + 1);
    this.chapter = index;
    const ch = this.doc.chapters[index];
    this.content.style.transition = 'none';
    this.content.style.transform = 'none';
    this.content.innerHTML = ch.html;
    this.content.querySelectorAll('img').forEach((img) => { img.loading = 'eager'; img.decoding = 'async'; });
    this.paintAll();
    this.layoutColumns();
    // Pictures change the page count once they arrive.
    const imgs = [...this.content.querySelectorAll('img')].filter((i) => !i.complete);
    if (imgs.length) await Promise.race([Promise.all(imgs.map((i) => new Promise((r) => { i.onload = i.onerror = r; }))), new Promise((r) => setTimeout(r, 1500))]);
    if (token !== this.rtoken) return;
    this.layoutColumns();
    this.loaded = true;
    this.goToFrac(frac === 'end' ? 1 : frac);
  }

  layoutColumns() {
    const W = this.box.clientWidth;
    const H = this.box.clientHeight;
    const c = this.content;
    if (this.scrollMode) {
      c.style.columnWidth = c.style.height = c.style.columnGap = '';
      this.stage.classList.remove('fv-two');
      this.cpages = 1;
      return;
    }
    const two = W > 980 && W / H > 1.25;
    this.stage.classList.toggle('fv-two', two);
    this.gap = two ? Math.round(W * 0.08) : Math.round(Math.min(64, W * 0.12));
    const colW = two ? (W - this.gap) / 2 : W;
    c.style.height = `${H}px`;
    c.style.columnWidth = `${colW}px`;
    c.style.columnGap = `${this.gap}px`;
    this.step = W + this.gap;
    // Measure how many screens the chapter fills.
    const end = document.createElement('span');
    end.className = 'fv-end';
    c.appendChild(end);
    const rect = end.getBoundingClientRect();
    const base = c.getBoundingClientRect();
    end.remove();
    const offset = rect.left - base.left + (parseFloat(c.style.transform?.match(/-?[\d.]+/)?.[0]) || 0) * 0;
    this.cpages = Math.max(1, Math.floor((offset + 1) / this.step) + 1);
    if (Math.abs(c.scrollWidth - this.step * this.cpages) > this.step) this.cpages = Math.max(this.cpages, Math.round((c.scrollWidth + this.gap) / this.step));
  }

  goToFrac(frac) {
    if (this.scrollMode) {
      const v = this.view;
      v.scrollTop = clamp(frac, 0, 1) * Math.max(0, v.scrollHeight - v.clientHeight);
      this.emit();
      return;
    }
    this.cpage = clamp(Math.round(frac * (this.cpages - 1)), 0, this.cpages - 1);
    if (frac >= 1) this.cpage = this.cpages - 1;
    this.applyPage(false);
    this.emit();
  }

  applyPage(animate, dir = 0) {
    const x = -this.cpage * this.step;
    const c = this.content;
    if (animate && this.flipOn && !reducedMotion()) {
      const from = x + dir * this.step;
      c.style.transition = 'none';
      c.style.transform = `translateX(${from}px)`;
      c.getBoundingClientRect();
      c.style.transition = 'transform 300ms cubic-bezier(0.23, 1, 0.32, 1)';
    } else c.style.transition = 'none';
    c.style.transform = `translateX(${x}px)`;
    this.updateRibbon();
  }

  onScroll() {
    if (!this.scrollMode || !this.loaded) return;
    if (this.sraf) return;
    this.sraf = requestAnimationFrame(() => { this.sraf = 0; this.emit(); });
  }

  emit() { this.host.onLocation?.(this.location); this.updateRibbon(); }

  get frac() {
    if (this.scrollMode) {
      const v = this.view;
      const max = v.scrollHeight - v.clientHeight;
      return max > 0 ? clamp(v.scrollTop / max, 0, 1) : 1;
    }
    return this.cpages > 1 ? this.cpage / (this.cpages - 1) : 0;
  }
  get location() { return { chapter: this.chapter, frac: Math.round(this.frac * 10000) / 10000 }; }
  get progress() {
    if (!this.total) return 0;
    const f = this.scrollMode ? this.frac : (this.cpage + 1) / this.cpages;
    return clamp((this.prefix[this.chapter] + f * this.chars[this.chapter]) / this.total, 0, 1);
  }
  get atEnd() { return this.chapter === this.doc.chapters.length - 1 && (this.scrollMode ? this.frac > 0.97 : this.cpage >= this.cpages - 1); }
  get pageLabel() {
    const title = this.doc.chapters[this.chapter]?.title || '';
    if (this.scrollMode) return { short: `${Math.round(this.frac * 100)}%`, total: null, chapter: title, chapterIndex: this.chapter };
    return { short: `${this.cpage + 1}`, total: this.cpages, chapter: title, chapterIndex: this.chapter, inChapter: true };
  }

  goTo(loc) {
    this.pending = loc;
    if (!this.mounted) return;
    if (loc?.offset != null) return this.jumpToOffset(loc.chapter, loc.offset);
    return this.renderChapter(loc?.chapter ?? 0, loc?.frac ?? 0, !this.loaded);
  }

  async next(opts = {}) { return this.turn(1, opts); }
  async prev(opts = {}) { return this.turn(-1, opts); }
  async turn(d, { instant = false } = {}) {
    if (this.scrollMode) {
      const v = this.view;
      const atBottom = v.scrollTop + v.clientHeight >= v.scrollHeight - 4;
      const atTop = v.scrollTop <= 2;
      if (d > 0 && atBottom) { if (this.chapter < this.doc.chapters.length - 1) { await this.renderChapter(this.chapter + 1, 0); this.host.onTurn?.(d); return true; } return false; }
      if (d < 0 && atTop) { if (this.chapter > 0) { await this.renderChapter(this.chapter - 1, 'end'); return true; } return false; }
      v.scrollBy({ top: d * v.clientHeight * 0.88, behavior: instant || reducedMotion() ? 'auto' : 'smooth' });
      return true;
    }
    if (d > 0) {
      if (this.cpage < this.cpages - 1) { this.cpage++; this.applyPage(!instant, 1); this.emit(); this.host.onTurn?.(d); return true; }
      if (this.chapter < this.doc.chapters.length - 1) { await this.renderChapter(this.chapter + 1, 0); this.host.onTurn?.(d); return true; }
      return false;
    }
    if (this.cpage > 0) { this.cpage--; this.applyPage(!instant, -1); this.emit(); return true; }
    if (this.chapter > 0) { await this.renderChapter(this.chapter - 1, 'end'); return true; }
    return false;
  }

  /* ---------- text offsets ---------- */
  textNodes() {
    const out = [];
    const w = document.createTreeWalker(this.content, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.parentElement?.closest('.pin-inline') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    let n;
    while ((n = w.nextNode())) out.push(n);
    return out;
  }

  offsetOf(node, off) {
    let total = 0;
    for (const t of this.textNodes()) {
      if (t === node) return total + off;
      if (node.nodeType === 1 && node.contains(t)) {
        // Range boundary given as an element + child index.
        return total;
      }
      total += t.data.length;
    }
    return total;
  }

  rangeFor(start, end) {
    const nodes = this.textNodes();
    let pos = 0;
    const r = document.createRange();
    let started = false;
    for (const t of nodes) {
      const len = t.data.length;
      if (!started && start <= pos + len) { r.setStart(t, Math.max(0, start - pos)); started = true; }
      if (started && end <= pos + len) { r.setEnd(t, Math.max(0, end - pos)); return r; }
      pos += len;
    }
    if (started && nodes.length) { const last = nodes[nodes.length - 1]; r.setEnd(last, last.data.length); return r; }
    return null;
  }

  pageOfRange(range) {
    const rects = range.getClientRects();
    const r = rects[0] || range.getBoundingClientRect();
    if (this.scrollMode) return null;
    const base = this.content.getBoundingClientRect();
    const x = r.left - base.left;
    return clamp(Math.floor((x + 2) / this.step), 0, this.cpages - 1);
  }

  async jumpToOffset(chapter, offset) {
    await this.renderChapter(chapter, 0, chapter !== this.chapter || !this.loaded);
    const r = this.rangeFor(offset, offset + 1);
    if (!r) return;
    if (this.scrollMode) {
      const rect = r.getBoundingClientRect();
      const v = this.view;
      v.scrollTop += rect.top - v.getBoundingClientRect().top - v.clientHeight * 0.3;
      this.emit();
    } else {
      this.cpage = this.pageOfRange(r);
      this.applyPage(false);
      this.emit();
    }
    this.flashRange(r);
  }

  async jumpToAnchor(chapter, anchor) {
    await this.renderChapter(chapter, 0, chapter !== this.chapter);
    if (!anchor) return;
    const el = this.content.querySelector(`[id="${CSS.escape(anchor)}"], [name="${CSS.escape(anchor)}"]`);
    if (!el) return;
    if (this.scrollMode) { el.scrollIntoView({ block: 'start' }); this.emit(); return; }
    const base = this.content.getBoundingClientRect();
    const x = el.getBoundingClientRect().left - base.left;
    this.cpage = clamp(Math.floor((x + 2) / this.step), 0, this.cpages - 1);
    this.applyPage(false);
    this.emit();
  }

  flashRange(r) {
    const rects = [...r.getClientRects()];
    if (!rects.length || reducedMotion()) return;
    const box = this.stage.getBoundingClientRect();
    for (const rc of rects.slice(0, 1)) {
      const f = document.createElement('i');
      f.className = 'fv-flash';
      Object.assign(f.style, { left: `${rc.left - box.left - 4}px`, top: `${rc.top - box.top - 2}px`, width: '120px', height: `${rc.height + 4}px` });
      this.stage.appendChild(f);
      setTimeout(() => f.remove(), 1300);
    }
  }

  /* ---------- annotations ---------- */
  setAnnotations(list) {
    this.annotations = list;
    if (!this.loaded) return;
    const keep = this.scrollMode ? this.view.scrollTop : null;
    this.paintAll();
    if (this.scrollMode) this.view.scrollTop = keep;
    else { const p = this.cpage; this.layoutColumns(); this.cpage = Math.min(p, this.cpages - 1); this.applyPage(false); }
    this.updateRibbon();
  }

  paintAll() {
    // Remove old marks.
    for (const m of this.content.querySelectorAll('mark.hl')) m.replaceWith(...m.childNodes);
    this.content.querySelectorAll('.pin-inline').forEach((p) => p.remove());
    this.content.normalize();
    const mine = this.annotations.filter((a) => a.chapter === this.chapter);
    for (const a of mine.filter((x) => x.type === 'highlight' || x.type === 'word').sort((x, y) => y.start - x.start)) this.wrap(a);
    for (const a of mine.filter((x) => x.type === 'pin').sort((x, y) => y.start - x.start)) {
      const r = this.rangeFor(a.start, a.start);
      if (!r) continue;
      const b = document.createElement('button');
      b.className = `pin-inline c-${a.color || 'pink'}`;
      b.dataset.id = a.id;
      b.setAttribute('aria-label', 'Pinned note');
      b.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 2a6 6 0 0 0-6 6c0 4.5 6 12 6 12s6-7.5 6-12a6 6 0 0 0-6-6z"/><circle cx="12" cy="8" r="2.2"/></svg>';
      r.insertNode(b);
    }
  }

  wrap(a) {
    const r = this.rangeFor(a.start, a.end);
    if (!r) return;
    const nodes = this.textNodes().filter((t) => r.intersectsNode(t));
    for (const t of nodes) {
      let s = 0, e = t.data.length;
      if (t === r.startContainer) s = r.startOffset;
      if (t === r.endContainer) e = r.endOffset;
      if (e <= s) continue;
      let target = t;
      if (s > 0) target = target.splitText(s);
      if (e - s < target.data.length) target.splitText(e - s);
      const m = document.createElement('mark');
      m.className = `hl c-${a.color}${a.note ? ' has-note' : ''}`;
      m.dataset.id = a.id;
      target.replaceWith(m);
      m.appendChild(target);
    }
  }

  selectionAnchor() {
    const sel = getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    if (!this.content.contains(range.commonAncestorContainer)) return null;
    const text = sel.toString().replace(/\s+/g, ' ').trim();
    if (!text) return null;
    const pre = document.createRange();
    pre.setStart(this.content, 0);
    pre.setEnd(range.startContainer, range.startOffset);
    const start = this.lenOf(pre);
    const end = start + this.lenOf(range);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0);
    const first = rects[0] || range.getBoundingClientRect();
    const last = rects[rects.length - 1] || first;
    return { kind: 'flow', chapter: this.chapter, start, end, text, frac: this.frac, box: { top: first.top, bottom: last.bottom, left: Math.min(first.left, last.left), right: Math.max(first.right, last.right) } };
  }

  // Length of a range counted the same way as textNodes() (pins excluded).
  lenOf(range) {
    const frag = range.cloneContents();
    frag.querySelectorAll?.('.pin-inline').forEach((p) => p.remove());
    return (frag.textContent || '').length;
  }

  pointAnchor(clientX, clientY) {
    let range = null;
    if (document.caretRangeFromPoint) range = document.caretRangeFromPoint(clientX, clientY);
    else if (document.caretPositionFromPoint) {
      const p = document.caretPositionFromPoint(clientX, clientY);
      if (p) { range = document.createRange(); range.setStart(p.offsetNode, p.offset); }
    }
    if (!range || !this.content.contains(range.startContainer)) return null;
    const pre = document.createRange();
    pre.setStart(this.content, 0);
    pre.setEnd(range.startContainer, range.startOffset);
    return { chapter: this.chapter, start: this.lenOf(pre), frac: this.frac };
  }

  hitHighlight() { return null; }

  visibleTextNodes() {
    const vb = this.view.getBoundingClientRect();
    return this.textNodes().filter((t) => {
      const r = document.createRange();
      r.selectNodeContents(t);
      const b = r.getBoundingClientRect();
      return b.width > 0 && b.right > vb.left + 2 && b.left < vb.right - 2 && b.bottom > vb.top && b.top < vb.bottom;
    });
  }
  async visibleText() { return this.visibleTextNodes().map((t) => t.data).join(' ').replace(/\s+/g, ' ').trim(); }

  updateRibbon() {
    const rib = this.stage.querySelector('.fv-ribbon');
    if (!rib) return;
    const f = this.frac;
    const span = this.scrollMode ? 0.06 : 0.5 / Math.max(1, this.cpages - 1);
    const on = this.annotations.some((a) => a.type === 'bookmark' && a.chapter === this.chapter && Math.abs(a.frac - f) <= span + 0.0001);
    rib.hidden = !on;
  }

  /* ---------- search ---------- */
  plain(i) {
    if (!this.plainCache.has(i)) {
      const d = new DOMParser().parseFromString(`<div>${this.doc.chapters[i].html}</div>`, 'text/html');
      this.plainCache.set(i, d.body.textContent || '');
    }
    return this.plainCache.get(i);
  }

  async search(q, onResult, signal) {
    if (!q) return;
    const needle = q.toLowerCase();
    for (let i = 0; i < this.doc.chapters.length; i++) {
      if (signal?.aborted) return;
      const t = this.plain(i);
      const low = t.toLowerCase();
      let at = low.indexOf(needle);
      let n = 0;
      while (at >= 0 && n < 30) {
        const s = Math.max(0, at - 50);
        onResult({ loc: { chapter: i, offset: at }, label: this.doc.chapters[i].title || `Chapter ${i + 1}`, before: t.slice(s, at), match: t.slice(at, at + q.length), after: t.slice(at + q.length, at + q.length + 70) });
        at = low.indexOf(needle, at + needle.length);
        n++;
      }
      await new Promise((r) => setTimeout(r, 0));
    }
  }
  clearSearch() {}

  get toc() {
    const t = this.doc.toc?.length ? this.doc.toc : this.doc.chapters.map((c, i) => ({ title: c.title || `Section ${i + 1}`, chapter: i, depth: 0 }));
    return t.map((x) => ({ title: x.title, loc: { chapter: x.chapter, frac: 0 }, anchor: x.anchor, depth: x.depth || 0 }));
  }

  locLabel(loc) {
    const t = this.doc.chapters[loc?.chapter ?? 0]?.title || `Chapter ${(loc?.chapter ?? 0) + 1}`;
    return `${t}`;
  }
  locProgress(loc) {
    const c = loc?.chapter ?? 0;
    return this.total ? (this.prefix[c] + (loc?.frac ?? 0) * this.chars[c]) / this.total : 0;
  }
  locFromProgress(p) {
    const target = clamp(p, 0, 1) * this.total;
    let c = 0;
    while (c < this.chars.length - 1 && this.prefix[c + 1] <= target) c++;
    return { chapter: c, frac: clamp((target - this.prefix[c]) / this.chars[c], 0, 1) };
  }
}
