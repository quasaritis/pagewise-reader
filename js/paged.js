// Reader engine for fixed pages: PDFs, comics, manga, image folders.
// Two layouts: "paged" (one page or a two-page spread, with a real page-turn) and "scroll" (continuous, webtoon style).
import { clamp, reducedMotion } from './util.js';
import { paintInk } from './ink.js';
import { ocrLayer, hasText } from './ocr.js';

const DPR = () => Math.min(window.devicePixelRatio || 1, 2);
const MAX_PIXELS = 12e6;

export class PagedEngine {
  constructor(doc, book, settings, host) {
    this.doc = doc;
    this.book = book;
    this.host = host; // { onLocation(loc), onRendered(pageEl, i) }
    this.count = doc.count;
    this.page = 0;
    this.zoom = 1;
    this.fit = book.view?.fit || (doc.type === 'comic' ? 'page' : 'page');
    this.rtl = !!(book.rtl ?? doc.rtl);
    this.layout = book.view?.layout || (book.format === 'comic' && book.view?.webtoon ? 'scroll' : settings.pdfMode);
    this.spreadSetting = book.view?.spread || settings.spread;
    this.flipOn = settings.flip;
    this.gapless = !!book.view?.webtoon;
    this.trim = !!book.view?.trim;
    this.crop = book.view?.crop || null; // the page's white edge as shares of its size: { t, r, b, l }
    this.annotations = [];
    this.renderTasks = new Map();
    this.textCache = new Map();
    this.token = 0;
    this.busy = false;
  }

  /* ---------- lifecycle ---------- */
  async mount(stage) {
    this.stage = stage;
    stage.classList.add('pv');
    this.ro = new ResizeObserver(() => this.onResize());
    this.ro.observe(stage);
    if (this.doc.type === 'comic') await this.doc.size(0).catch(() => {});
    else await this.doc.size(0);
    if (this.trim && !this.crop) await this.measureCrop();
    this.build();
  }

  destroy() {
    this.dead = true;
    this.token++;
    clearTimeout(this.cropT);
    clearTimeout(this.resizeT);
    this.ro?.disconnect();
    this.io?.disconnect();
    for (const t of this.renderTasks.values()) try { t.cancel(); } catch {}
    this.stage.innerHTML = '';
    this.stage.classList.remove('pv', 'pv-scroll', 'pv-zoomed');
  }

  onResize() {
    const w = this.stage.clientWidth, h = this.stage.clientHeight;
    if (!w || !h || (w === this.lastW && h === this.lastH)) return;
    this.lastW = w; this.lastH = h;
    clearTimeout(this.resizeT);
    this.resizeT = setTimeout(() => this.build(), this.built ? 120 : 0);
  }

  setOptions({ layout, spread, fit, rtl, flip, webtoon } = {}) {
    if (layout) this.layout = layout;
    if (spread) this.spreadSetting = spread;
    if (fit) { this.fit = fit; this.zoom = 1; }
    if (rtl != null) this.rtl = rtl;
    if (flip != null) this.flipOn = flip;
    if (webtoon != null) this.gapless = webtoon;
    this.build();
  }

  /* ---------- trimming the white edge ---------- */
  // Looks at pages from all over the book and keeps the widest print area, so no page loses text.
  // A page found later with print outside it widens the area again (see renderPage).
  async measureCrop() {
    const n = Math.min(9, this.count);
    let box = null;
    for (let k = 0; k < n; k++) {
      const i = Math.min(this.count - 1, Math.round(((k + 0.5) / n) * this.count - 0.5));
      try {
        const t = await this.thumb(i, 240);
        if (t.tagName === 'IMG') await t.decode();
        box = widen(box, inkBox(t));
      } catch {}
    }
    this.crop = box || { t: 0, r: 0, b: 0, l: 0 };
  }
  async setTrim(on) {
    if (on && !this.crop) await this.measureCrop();
    this.trim = on;
    this.zoom = 1;
    this.build();
    const { t, r, b, l } = this.crop || {};
    return !on || t + b > 0.02 || l + r > 0.02;
  }
  get cut() { return (this.trim && this.crop) || { t: 0, r: 0, b: 0, l: 0 }; }

  get double() {
    if (this.layout !== 'paged' || this.count < 3) return false;
    if (this.spreadSetting === 'double') return true;
    if (this.spreadSetting === 'single') return false;
    const s = this.doc.sizes[0] || { w: 3, h: 4 };
    const portrait = s.h >= s.w;
    return portrait && this.stage.clientWidth > 900 && this.stage.clientWidth / this.stage.clientHeight > 1.15;
  }

  spreadOf(i) {
    if (!this.double) return [i];
    if (i === 0) return [0];
    const start = i % 2 === 1 ? i : i - 1;
    return start + 1 < this.count ? [start, start + 1] : [start];
  }

  /* ---------- building the view ---------- */
  build() {
    this.built = true;
    this.token++;
    for (const t of this.renderTasks.values()) try { t.cancel(); } catch {}
    this.renderTasks.clear();
    this.io?.disconnect();
    this.cache = new Map();
    // Emptying the stage scrolls it; left listening, the old layout would read that as "last page" and finish the book.
    this.stage.onscroll = null;
    cancelAnimationFrame(this.scrollRaf);
    this.scrollRaf = 0;
    this.stage.innerHTML = '';
    this.stage.classList.toggle('pv-scroll', this.layout === 'scroll');
    this.stage.classList.toggle('pv-gapless', this.layout === 'scroll' && this.gapless);
    this.stage.classList.toggle('pv-zoomed', this.zoom > 1.001);
    if (this.layout === 'scroll') this.buildScroll();
    else this.showSpread(this.page, 0, true);
  }

  fitScale(pages) {
    const pad = this.layout === 'scroll' ? 0 : (window.innerWidth < 600 ? 6 : 28);
    const W = Math.max(100, this.stage.clientWidth - pad * 2);
    const H = Math.max(100, this.stage.clientHeight - pad * 2);
    const c = this.cut;
    const sizes = pages.map((i) => this.doc.sizes[i] || this.doc.sizes[0] || { w: 600, h: 850 }).map((s) => ({ w: s.w * (1 - c.l - c.r), h: s.h * (1 - c.t - c.b) }));
    const totalW = sizes.reduce((s, x) => s + x.w, 0);
    const maxH = Math.max(...sizes.map((x) => x.h));
    if (this.layout === 'scroll') return (Math.min(W, this.gapless ? 820 : 980) / sizes[0].w) * this.zoom;
    const base = this.fit === 'width' ? W / totalW : Math.min(W / totalW, H / maxH);
    return base * this.zoom;
  }

  makePage(i, scale) {
    const s = this.doc.sizes[i] || this.doc.sizes[0] || { w: 600, h: 850 };
    const el = document.createElement('div');
    el.className = 'pv-page';
    el.dataset.page = i;
    this.sizePage(el, s, scale);
    el.innerHTML = '<div class="pv-ink"></div><div class="pv-hl"></div><div class="pv-pins"></div>';
    el._scale = scale;
    return el;
  }

  // A trimmed page keeps its full size, so highlights, pins and drawings stay where they are; its edge is clipped and tucked away.
  sizePage(el, s, scale) {
    const w = Math.floor(s.w * scale), ht = Math.floor(s.h * scale);
    el.style.width = `${w}px`;
    el.style.height = `${ht}px`;
    if (!this.trim) return;
    const c = this.cut;
    el.style.margin = `${-c.t * ht}px ${-c.r * w}px ${-c.b * ht}px ${-c.l * w}px`;
    el.style.clipPath = `inset(${c.t * 100}% ${c.r * 100}% ${c.b * 100}% ${c.l * 100}%)`;
    el.style.setProperty('--cut-t', `${c.t * 100}%`);
    el.style.setProperty('--cut-r', `${c.r * 100}%`);
  }

  async renderPage(el, i) {
    if (this.dead) return; // the book was closed while its next pages were still being prepared
    const token = this.token;
    const scale = el._scale;
    const ink = el.querySelector('.pv-ink');
    if (el._rendered === scale) return;
    el._rendered = scale;
    if (this.doc.type === 'pdf') {
      const page = await this.doc.doc.getPage(i + 1);
      if (token !== this.token) return;
      const real = page.getViewport({ scale: 1 });
      if (!this.doc.sizes[i] || this.doc.sizes[i].w !== real.width || this.doc.sizes[i].h !== real.height) {
        this.doc.sizes[i] = { w: real.width, h: real.height };
        this.sizePage(el, this.doc.sizes[i], scale);
      }
      const vp = page.getViewport({ scale });
      let ratio = DPR();
      if (vp.width * vp.height * ratio * ratio > MAX_PIXELS) ratio = Math.sqrt(MAX_PIXELS / (vp.width * vp.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(vp.width * ratio);
      canvas.height = Math.floor(vp.height * ratio);
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      const prev = this.renderTasks.get(el);
      if (prev) try { prev.cancel(); } catch {}
      const task = page.render({ canvasContext: canvas.getContext('2d', { alpha: false }), viewport: vp, transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : null });
      this.renderTasks.set(el, task);
      try { await task.promise; } catch { el._rendered = 0; return; }
      this.renderTasks.delete(el);
      if (token !== this.token) return;
      ink.replaceChildren(canvas);
      // Selectable text on top of the picture, so highlights and search work.
      let tc = this.textCache.get(i);
      if (!tc) { tc = await page.getTextContent(); this.textCache.set(i, tc); }
      if (token !== this.token) return;
      el.querySelector('.textLayer')?.remove();
      const tl = document.createElement('div');
      tl.className = 'textLayer';
      tl.style.setProperty('--scale-factor', vp.scale);
      el.appendChild(tl);
      try { await this.doc.lib.renderTextLayer({ textContentSource: tc, container: tl, viewport: vp }).promise; } catch {}
      if (this.searchQuery) markSearch(tl, this.searchQuery);
    } else {
      const url = await this.doc.url(i);
      if (token !== this.token) return;
      const img = new Image();
      img.decoding = 'async';
      img.draggable = false;
      img.alt = `Page ${i + 1}`;
      img.src = url;
      try { await img.decode(); } catch {}
      if (token !== this.token) return;
      const s = { w: img.naturalWidth, h: img.naturalHeight };
      const known = this.doc.sizes[i];
      this.doc.sizes[i] = s;
      if (!known || known.w !== s.w || known.h !== s.h) {
        this.sizePage(el, s, scale);
      }
      ink.replaceChildren(img);
    }
    el.classList.add('ready');
    this.textOver(el, i);
    if (this.trim) {
      const c = this.crop, wide = widen(c, inkBox(ink.firstElementChild));
      if (wide.t < c.t || wide.r < c.r || wide.b < c.b || wide.l < c.l) {
        this.crop = wide;
        this.host.onCrop?.(wide);
        clearTimeout(this.cropT);
        const frac = this.scrollFrac || 0;
        this.cropT = setTimeout(() => { if (this.stage.isConnected) { this.pendingFrac = frac; this.build(); } }, 60);
      }
    }
    this.paintAnnotations(el);
    this.host.onRendered?.(el, i);
  }

  // A picture whose words were read (see ocr.js) gets them laid over it.
  textOver(el, i) {
    const lines = this.doc.ocr?.[i];
    if (!lines?.length || (this.doc.type === 'pdf' && this.textCache.get(i)?.items.some((x) => x.str.trim()))) return;
    el.querySelector('.textLayer')?.remove();
    const tl = ocrLayer(lines, parseFloat(el.style.width), parseFloat(el.style.height));
    el.appendChild(tl);
    if (this.searchQuery) markSearch(tl, this.searchQuery);
  }
  refreshText(i) {
    const all = [...this.stage.querySelectorAll('.pv-page'), ...[...this.cache.values()].flatMap((w) => [...w.children])];
    for (const el of new Set(all)) if (+el.dataset.page === i && el.classList.contains('ready')) this.textOver(el, i);
  }

  /* ---------- paged layout ---------- */
  spreadEl(pages) {
    const key = pages.join('-');
    const scale = this.fitScale(pages);
    let wrap = this.cache.get(key);
    if (wrap && wrap._scale === scale) return wrap;
    wrap = document.createElement('div');
    wrap.className = 'pv-spread' + (pages.length === 2 ? ' two' : '') + (this.rtl ? ' rtl' : '');
    wrap._scale = scale;
    wrap._pages = pages;
    for (const i of pages) wrap.appendChild(this.makePage(i, scale));
    wrap._ready = Promise.all([...wrap.children].map((el) => this.renderPage(el, +el.dataset.page)));
    this.cache.set(key, wrap);
    if (this.cache.size > 7) {
      for (const k of this.cache.keys()) {
        if (this.cache.size <= 7) break;
        if (k !== key && this.cache.get(k) !== this.current) this.cache.delete(k);
      }
    }
    return wrap;
  }

  async showSpread(page, dir = 0, instant = false) {
    page = clamp(page, 0, this.count - 1);
    const pages = this.spreadOf(page);
    this.page = pages[0];
    const next = this.spreadEl(pages);
    const prev = this.current;
    this.current = next;
    const animate = !instant && dir !== 0 && prev && this.flipOn && !this.trim && !reducedMotion() && this.zoom <= 1.001;
    if (animate) {
      await Promise.race([next._ready, new Promise((r) => setTimeout(r, 700))]);
      if (this.current !== next) return;
      await this.flip(prev, next, dir);
    } else {
      this.stage.replaceChildren(next);
      this.stage.scrollTo(0, 0);
    }
    this.emitLocation();
    // Warm the neighbours so the next turn is instant.
    const ahead = this.spreadOf(Math.min(this.count - 1, pages[pages.length - 1] + 1));
    const behind = this.spreadOf(Math.max(0, pages[0] - 1));
    (window.requestIdleCallback || ((f) => setTimeout(f, 120)))(() => { if (this.current === next) { this.spreadEl(ahead); this.spreadEl(behind); } });
  }

  // A page leaf that turns around the spine, like paper.
  async flip(prev, next, dir) {
    const forward = this.rtl ? dir < 0 : dir > 0;
    const stage = this.stage;
    const double = prev.children.length === 2 && next.children.length === 2;
    const leftOf = (w) => (this.rtl ? w.lastElementChild : w.firstElementChild);
    const rightOf = (w) => (this.rtl ? w.firstElementChild : w.lastElementChild);

    stage.replaceChildren(next);
    const nr = next.getBoundingClientRect();
    const sr = stage.getBoundingClientRect();
    let frontSrc, backSrc, box;
    if (double) {
      // Turning the right page over (forward) or the left page back.
      const turning = forward ? rightOf(prev) : leftOf(prev);
      const landing = forward ? leftOf(next) : rightOf(next);
      frontSrc = turning; backSrc = landing;
      const half = forward ? rightOf(next) : leftOf(next);
      const r = half.getBoundingClientRect();
      box = { left: r.left - sr.left + stage.scrollLeft, top: r.top - sr.top + stage.scrollTop, width: r.width, height: r.height };
      // Keep the side that has not turned yet showing the old page underneath the leaf.
      const keep = snapshot(forward ? leftOf(prev) : rightOf(prev));
      const kept = forward ? leftOf(next) : rightOf(next);
      const kr = kept.getBoundingClientRect();
      Object.assign(keep.style, { position: 'absolute', left: `${kr.left - sr.left + stage.scrollLeft}px`, top: `${kr.top - sr.top + stage.scrollTop}px`, width: `${kr.width}px`, height: `${kr.height}px`, zIndex: 3 });
      keep.className = 'pv-under';
      stage.appendChild(keep);
      this._under = keep;
    } else {
      frontSrc = prev.firstElementChild;
      backSrc = null;
      box = { left: nr.left - sr.left + stage.scrollLeft, top: nr.top - sr.top + stage.scrollTop, width: nr.width, height: nr.height };
    }
    const leaf = document.createElement('div');
    leaf.className = 'pv-leaf';
    Object.assign(leaf.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px`, transformOrigin: forward ? 'left center' : 'right center' });
    if (double && !forward) leaf.style.transformOrigin = 'right center';
    const front = snapshot(frontSrc);
    front.classList.add('face', 'front');
    const back = backSrc ? snapshot(backSrc) : document.createElement('div');
    back.classList.add('face', 'back');
    const shade = document.createElement('div');
    shade.className = 'pv-shade';
    leaf.append(front, back, shade);
    stage.appendChild(leaf);

    // Single page: the old page lifts away and reveals the new one underneath.
    const angle = forward ? -180 : 180;
    const dur = 460;
    const ease = 'cubic-bezier(0.645, 0.045, 0.355, 1)';
    const anims = [
      leaf.animate([{ transform: 'perspective(2200px) rotateY(0deg)' }, { transform: `perspective(2200px) rotateY(${angle}deg)` }], { duration: dur, easing: ease, fill: 'forwards' }),
      shade.animate([{ opacity: 0 }, { opacity: 0.38, offset: 0.5 }, { opacity: 0 }], { duration: dur, easing: 'linear' }),
    ];
    if (!double) {
      leaf.style.transformOrigin = forward ? 'left center' : 'right center';
      if (!forward) {
        // Going back in single-page mode: the previous page swings in from the left.
        leaf.remove();
        const incoming = snapshot(next.firstElementChild);
        const l2 = document.createElement('div');
        l2.className = 'pv-leaf';
        Object.assign(l2.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px`, transformOrigin: 'left center' });
        const under = snapshot(prev.firstElementChild);
        Object.assign(under.style, { position: 'absolute', left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px`, zIndex: 3 });
        under.className = 'pv-under';
        incoming.classList.add('face', 'front');
        const sh = document.createElement('div'); sh.className = 'pv-shade';
        l2.append(incoming, sh);
        stage.append(under, l2);
        const a = l2.animate([{ transform: 'perspective(2200px) rotateY(-180deg)' }, { transform: 'perspective(2200px) rotateY(0deg)' }], { duration: dur, easing: ease, fill: 'forwards' });
        sh.animate([{ opacity: 0.38 }, { opacity: 0 }], { duration: dur });
        await a.finished.catch(() => {});
        under.remove(); l2.remove();
        return;
      }
    }
    this._leaf = leaf;
    await Promise.all(anims.map((a) => a.finished.catch(() => {})));
    leaf.remove();
    this._under?.remove();
    this._under = null;
    this._leaf = null;
  }

  finishAnimations() {
    for (const el of this.stage.querySelectorAll('.pv-leaf,.pv-under')) {
      el.getAnimations().forEach((a) => a.finish());
      el.remove();
    }
  }

  /* ---------- scroll layout ---------- */
  buildScroll() {
    const col = document.createElement('div');
    col.className = 'pv-column';
    const scale = this.fitScale([0]);
    this.pagesEls = [];
    for (let i = 0; i < this.count; i++) {
      const el = this.makePage(i, scale);
      col.appendChild(el);
      this.pagesEls.push(el);
    }
    this.stage.appendChild(col);
    this.io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const el = e.target;
        if (e.isIntersecting) this.renderPage(el, +el.dataset.page);
        else if (el._rendered && Math.abs(+el.dataset.page - this.page) > 6) {
          el._rendered = 0;
          el.classList.remove('ready');
          el.querySelector('.pv-ink').replaceChildren();
          el.querySelector('.textLayer')?.remove();
        }
      }
    }, { root: this.stage, rootMargin: '120% 0px' });
    this.pagesEls.forEach((el) => this.io.observe(el));
    this.stage.onscroll = () => {
      if (this.scrollRaf) return;
      this.scrollRaf = requestAnimationFrame(() => {
        this.scrollRaf = 0;
        const mid = this.stage.scrollTop + this.stage.clientHeight * 0.35;
        let lo = 0, hi = this.count - 1;
        while (lo < hi) { const m = (lo + hi + 1) >> 1; if (this.pagesEls[m].offsetTop <= mid) lo = m; else hi = m - 1; }
        const el = this.pagesEls[lo];
        const frac = clamp((this.stage.scrollTop - el.offsetTop) / Math.max(1, el.offsetHeight), 0, 1);
        this.scrollFrac = frac;
        if (lo !== this.page) { this.page = lo; }
        this.emitLocation();
      });
    };
    requestAnimationFrame(() => this.scrollToPage(this.page, this.pendingFrac || 0));
  }

  scrollToPage(i, frac = 0, smooth = false) {
    const el = this.pagesEls?.[i];
    if (!el) return;
    this.stage.scrollTo({ top: el.offsetTop + el.offsetHeight * Math.max(frac, this.cut.t), behavior: smooth && !reducedMotion() ? 'smooth' : 'auto' });
  }

  /* ---------- navigation ---------- */
  get location() { return { page: this.page, frac: this.layout === 'scroll' ? (this.scrollFrac || 0) : 0 }; }
  get progress() {
    if (this.count <= 1) return 1;
    const last = this.layout === 'paged' ? this.spreadOf(this.page).slice(-1)[0] : this.page + (this.scrollFrac || 0);
    return clamp(last / (this.count - 1), 0, 1);
  }
  get atEnd() { return this.layout === 'paged' ? this.spreadOf(this.page).includes(this.count - 1) : this.page >= this.count - 1 && (this.scrollFrac || 0) > 0.5; }
  get pageLabel() {
    const p = this.spreadOf(this.page);
    const shown = this.layout === 'paged' && p.length === 2 ? `${p[0] + 1}–${p[1] + 1}` : `${this.page + 1}`;
    return { short: shown, total: this.count };
  }
  visiblePages() { return this.layout === 'paged' ? this.spreadOf(this.page) : [this.page]; }

  goTo(loc, { animate = false } = {}) {
    const page = clamp(loc?.page ?? 0, 0, this.count - 1);
    if (this.layout === 'scroll') {
      this.page = page;
      this.pendingFrac = loc?.frac || 0;
      this.scrollToPage(page, loc?.frac || 0, animate);
      this.emitLocation();
    } else {
      const dir = animate ? Math.sign(page - this.page) : 0;
      this.finishAnimations();
      this.showSpread(page, dir, !animate);
    }
  }

  next(opts = {}) { return this.turn(1, opts); }
  prev(opts = {}) { return this.turn(-1, opts); }
  turn(d, { instant = false } = {}) {
    if (this.layout === 'scroll') {
      const step = this.stage.clientHeight * 0.88;
      this.stage.scrollBy({ top: d * step, behavior: instant || reducedMotion() ? 'auto' : 'smooth' });
      return true;
    }
    const pages = this.spreadOf(this.page);
    const target = d > 0 ? pages[pages.length - 1] + 1 : pages[0] - 1;
    if (target < 0 || target >= this.count) return false;
    this.finishAnimations();
    this.showSpread(target, instant ? 0 : d, instant);
    this.host.onTurn?.(d);
    return true;
  }

  emitLocation() { this.host.onLocation?.(this.location); }

  /* ---------- zoom ---------- */
  setZoom(z, anchor) {
    z = clamp(z, 1, 5);
    if (Math.abs(z - this.zoom) < 0.01) return;
    const st = this.stage;
    const ax = anchor ? anchor.x - st.getBoundingClientRect().left : st.clientWidth / 2;
    const ay = anchor ? anchor.y - st.getBoundingClientRect().top : st.clientHeight / 2;
    const fx = (st.scrollLeft + ax) / Math.max(1, st.scrollWidth);
    const fy = (st.scrollTop + ay) / Math.max(1, st.scrollHeight);
    const keepPage = this.page;
    const keepFrac = this.scrollFrac || 0;
    this.zoom = z;
    this.build();
    if (this.layout === 'scroll') { this.page = keepPage; requestAnimationFrame(() => this.scrollToPage(keepPage, keepFrac)); }
    requestAnimationFrame(() => {
      if (this.layout === 'paged') {
        st.scrollLeft = fx * st.scrollWidth - ax;
        st.scrollTop = fy * st.scrollHeight - ay;
      }
    });
    this.host.onZoom?.(z);
  }

  /* ---------- annotations ---------- */
  setAnnotations(list) {
    this.annotations = list;
    for (const el of this.stage.querySelectorAll('.pv-page.ready')) this.paintAnnotations(el);
  }

  paintAnnotations(el) {
    const i = +el.dataset.page;
    const hl = el.querySelector('.pv-hl');
    const pins = el.querySelector('.pv-pins');
    if (!hl) return;
    let html = '';
    let pinHtml = '';
    let marked = false;
    for (const a of this.annotations) {
      if (a.type === 'highlight' || a.type === 'word') {
        for (const part of a.parts || []) {
          if (part.page !== i) continue;
          for (const [x, y, w, h] of part.rects) {
            html += `<i class="hl c-${a.color}${a.note ? ' has-note' : ''}" data-id="${a.id}" style="left:${x * 100}%;top:${y * 100}%;width:${w * 100}%;height:${h * 100}%"></i>`;
          }
        }
      } else if (a.type === 'pin' && a.page === i) {
        pinHtml += `<button class="pin c-${a.color || 'pink'}" data-id="${a.id}" style="left:${a.x * 100}%;top:${a.y * 100}%" aria-label="Pinned note"><svg viewBox="0 0 24 24"><path d="M12 2a6 6 0 0 0-6 6c0 4.5 6 12 6 12s6-7.5 6-12a6 6 0 0 0-6-6z"/><circle cx="12" cy="8" r="2.2"/></svg></button>`;
      } else if (a.type === 'bookmark' && a.page === i) marked = true;
    }
    hl.innerHTML = html;
    pins.innerHTML = pinHtml;
    paintInk(el, this.annotations);
    el.classList.toggle('marked', marked);
  }

  // Turn the current text selection into page-relative rectangles.
  selectionAnchor() {
    const sel = getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    const text = sel.toString().replace(/\s+/g, ' ').trim();
    if (!text) return null;
    const pageEls = [...this.stage.querySelectorAll('.pv-page')].filter((el) => range.intersectsNode(el));
    if (!pageEls.length) return null;
    // Only the boxes of the selected text itself (not whole layers the range happens to contain).
    const rects = [];
    for (const el of pageEls) {
      const walker = document.createTreeWalker(el.querySelector('.textLayer') || el, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!range.intersectsNode(n) || !n.nodeValue.trim()) continue;
        const r = document.createRange();
        r.selectNodeContents(n);
        if (n === range.startContainer) r.setStart(n, range.startOffset);
        if (n === range.endContainer) r.setEnd(n, range.endOffset);
        for (const cr of r.getClientRects()) if (cr.width > 1 && cr.height > 1) rects.push(cr);
      }
    }
    if (!rects.length) return null;
    const parts = [];
    for (const el of pageEls) {
      const box = el.getBoundingClientRect();
      const mine = rects.filter((r) => r.top < box.bottom && r.bottom > box.top && r.left < box.right && r.right > box.left);
      const merged = mergeRects(mine).map((r) => [
        (r.left - box.left) / box.width, (r.top - box.top) / box.height, r.width / box.width, r.height / box.height,
      ].map((v) => Math.round(v * 10000) / 10000));
      if (merged.length) parts.push({ page: +el.dataset.page, rects: merged });
    }
    if (!parts.length) return null;
    const last = rects[rects.length - 1];
    const first = rects[0];
    return { kind: 'paged', parts, page: parts[0].page, text, box: { top: first.top, bottom: last.bottom, left: Math.min(first.left, last.left), right: Math.max(first.right, last.right) } };
  }

  pointAnchor(clientX, clientY) {
    const el = document.elementsFromPoint(clientX, clientY).find((n) => n.classList?.contains('pv-page'));
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { page: +el.dataset.page, x: clamp((clientX - b.left) / b.width, 0.02, 0.98), y: clamp((clientY - b.top) / b.height, 0.02, 0.98) };
  }

  hitHighlight(clientX, clientY) {
    const el = document.elementsFromPoint(clientX, clientY).find((n) => n.classList?.contains('pv-page'));
    if (!el) return null;
    for (const h of el.querySelectorAll('.pv-hl .hl')) {
      const r = h.getBoundingClientRect();
      if (clientX >= r.left - 2 && clientX <= r.right + 2 && clientY >= r.top - 2 && clientY <= r.bottom + 2) return { id: h.dataset.id, rect: r };
    }
    return null;
  }

  async pageText(i) {
    return hasText(this.doc) ? this.doc.text(i) : '';
  }

  async visibleText() {
    const parts = [];
    for (const i of this.visiblePages()) parts.push(await this.pageText(i));
    return parts.join('\n');
  }

  /* ---------- search ---------- */
  async search(q, onResult, signal) {
    this.searchQuery = q;
    if (!hasText(this.doc) || !q) return;
    const needle = q.toLowerCase();
    for (let i = 0; i < this.count; i++) {
      if (signal?.aborted) return;
      const t = await this.doc.text(i);
      const low = t.toLowerCase();
      let at = low.indexOf(needle);
      let n = 0;
      while (at >= 0 && n < 20) {
        const s = Math.max(0, at - 50);
        onResult({ loc: { page: i }, label: `Page ${i + 1}`, before: t.slice(s, at), match: t.slice(at, at + q.length), after: t.slice(at + q.length, at + q.length + 70) });
        at = low.indexOf(needle, at + needle.length);
        n++;
      }
      if (i % 20 === 19) await new Promise((r) => setTimeout(r, 0));
    }
    for (const tl of this.stage.querySelectorAll('.textLayer')) markSearch(tl, q);
  }
  clearSearch() {
    this.searchQuery = '';
    for (const s of this.stage.querySelectorAll('.textLayer .found')) s.classList.remove('found');
  }

  get toc() { return (this.doc.outline || []).map((o) => ({ title: o.title, loc: { page: o.page - 1 }, depth: o.depth, page: o.page })); }

  locLabel(loc) { return `Page ${(loc?.page ?? 0) + 1}`; }
  locProgress(loc) { return this.count <= 1 ? 0 : (loc?.page ?? 0) / (this.count - 1); }
  locFromProgress(p) { return { page: Math.round(clamp(p, 0, 1) * (this.count - 1)) }; }

  async thumb(i, w = 120) {
    if (this.doc.type === 'pdf') {
      const page = await this.doc.doc.getPage(i + 1);
      const v = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: (w * DPR()) / v.width });
      const c = document.createElement('canvas');
      c.width = vp.width; c.height = vp.height;
      await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
      return c;
    }
    const img = new Image();
    img.src = await this.doc.url(i);
    return img;
  }
}

// The white edge around what is printed on a page picture, as shares of its size.
function inkBox(src) {
  const W = src.naturalWidth || src.width, H = src.naturalHeight || src.height;
  if (!W || !H) return null;
  const w = 300, h = Math.max(1, Math.round((300 * H) / W));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);
  g.drawImage(src, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data;
  const bg = [d[0], d[1], d[2]];
  let t = h, b = -1, l = w, r = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const k = (y * w + x) * 4;
    if (Math.abs(d[k] - bg[0]) + Math.abs(d[k + 1] - bg[1]) + Math.abs(d[k + 2] - bg[2]) < 60) continue;
    if (y < t) t = y;
    if (y > b) b = y;
    if (x < l) l = x;
    if (x > r) r = x;
  }
  if (b < 0) return null; // an empty page says nothing
  const pad = 0.018, side = (v) => clamp(Math.floor((v - pad) * 1000) / 1000, 0, 0.35);
  return { t: side(t / h), r: side(1 - (r + 1) / w), b: side(1 - (b + 1) / h), l: side(l / w) };
}
const widen = (a, b) => (!a || !b ? a || b : { t: Math.min(a.t, b.t), r: Math.min(a.r, b.r), b: Math.min(a.b, b.b), l: Math.min(a.l, b.l) });

function snapshot(pageEl) {
  const out = document.createElement('div');
  out.className = 'pv-snap';
  if (!pageEl) return out;
  const src = pageEl.querySelector('.pv-ink canvas, .pv-ink img');
  if (src?.tagName === 'CANVAS') {
    const c = document.createElement('canvas');
    c.width = src.width; c.height = src.height;
    c.getContext('2d').drawImage(src, 0, 0);
    out.appendChild(c);
  } else if (src) out.appendChild(src.cloneNode());
  const hl = pageEl.querySelector('.pv-hl');
  if (hl) out.appendChild(hl.cloneNode(true));
  const draw = pageEl.querySelector('.pv-draw');
  if (draw) out.appendChild(draw.cloneNode(true));
  return out;
}

function mergeRects(rects) {
  const sorted = [...rects].sort((a, b) => a.top - b.top || a.left - b.left);
  const out = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    const sameLine = last && Math.abs(last.top - r.top) < Math.max(3, r.height * 0.5) && Math.abs(last.bottom - r.bottom) < Math.max(4, r.height * 0.6);
    if (sameLine && r.left <= last.right + 6) {
      last.right = Math.max(last.right, r.right);
      last.left = Math.min(last.left, r.left);
      last.top = Math.min(last.top, r.top);
      last.bottom = Math.max(last.bottom, r.bottom);
    } else out.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
  }
  return out.map((r) => ({ left: r.left, top: r.top, width: r.right - r.left, height: r.bottom - r.top }));
}

function markSearch(tl, q) {
  const needle = q.toLowerCase();
  for (const s of tl.querySelectorAll('span')) s.classList.toggle('found', !!needle && s.textContent.toLowerCase().includes(needle));
}
