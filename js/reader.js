// The reading room: one screen that hosts either engine plus every reading tool.
import { $, esc, clamp, debounce, fmtDuration, copyText, reducedMotion, isTouch, uid, download } from './util.js';
import { icon } from './icons.js';
import { toast, sheet, promptBox, placeNear, closeTopSheet, trackOverlay } from './ui.js';
import { ambientSheet, ambientOn, stopAmbient } from './ambient.js';
import { rollPlan, planReached } from './plan.js';
import { quoteSheet } from './share.js';
import { practise } from './practice.js';
import { state, getBook, updateBook, getFile, annotationsFor, saveAnnotation, deleteAnnotation, logReading, setSettings, on } from './store.js';
import { openDocument } from './formats.js';
import { PagedEngine } from './paged.js';
import { FlowEngine } from './flow.js';
import { ensureBookFile } from './cloud.js';
import { celebrate } from './celebrate.js';
import { Listener, openVoices, canStart } from './listen.js';
import { bindInk, penBar, penClick, startInk } from './ink.js';
import { translateSheet } from './translate.js';
import { joinText, hasText, textSheet } from './ocr.js';
import { recap } from './recap.js';
import { setFocus } from './focus.js';
import { lookup, cachedMeaning, cleanWord, isWordChar, sentenceAround, sayWord, MEANING_LANGS, langName } from './dict.js';

const COLORS = [
  { id: 'yellow', name: 'Yellow' },
  { id: 'green', name: 'Green' },
  { id: 'blue', name: 'Blue' },
  { id: 'pink', name: 'Pink' },
  { id: 'orange', name: 'Orange' },
];

let active = null;
export const readerOpen = () => !!active;

export async function openReader(bookId, root, { onExit, annId } = {}) {
  if (active) await active.close(true);
  const r = new Reader(bookId, root, onExit);
  active = r;
  await r.start();
  if (r.engine && !annId && state.settings.recap) recap(r, r.lastRead);
  if (annId && r.engine) { const a = r.anns.find((x) => x.id === annId); if (a) r.jumpTo(a); }
  return r;
}
// Closing because the route changed: do not call onExit (that would navigate twice).
export async function closeReader() { if (active) await active.close(true); }

class Reader {
  constructor(bookId, root, onExit) {
    this.id = bookId;
    this.root = root;
    this.onExit = onExit;
    this.book = getBook(bookId);
    this.anns = [];
    this.tool = null; // 'pin' when placing pins
    this.session = { start: Date.now(), seconds: 0, pages: 0, lastActive: Date.now(), turns: 0 };
    this.unsub = [];
  }

  /* ---------------- start ---------------- */
  async start() {
    const b = this.book;
    this.lastRead = b.lastOpened;
    this.root.innerHTML = this.template();
    this.el = this.root.firstElementChild;
    this.stage = $('.r-stage', this.el);
    this.applyReaderTheme();
    this.setLoading('Opening your book');
    let file;
    try {
      file = await getFile(b.id);
      if (!file) {
        this.setLoading('Downloading from your cloud library');
        file = await ensureBookFile(b, (p) => this.setLoading(p));
      }
      if (!file) throw new Error('The file for this book is not on this device yet.');
      this.doc = await openDocument(b, file, (p) => this.setLoading(p));
      await joinText(this.doc, b.id);
    } catch (err) {
      console.error(err);
      this.setLoading(null);
      this.stage.innerHTML = `<div class="r-error"><h2>This book could not be opened</h2><p>${esc(err.message || 'The file may be damaged or in a format we cannot read.')}</p><button class="btn solid" data-act="exit">Back to library</button></div>`;
      this.bindChrome();
      return;
    }
    const settings = state.settings;
    const host = {
      onLocation: (loc) => this.onLocation(loc),
      onTurn: () => { this.session.turns++; this.session.pages++; this.touch(); },
      onRendered: () => {},
      onLeave: () => this.leave(),
      onCrop: (crop) => { b.view = { ...(b.view || {}), crop }; updateBook(b.id, { view: b.view }, { silent: true }); },
      onZoom: (z) => { const zl = $('.r-zoom-level', this.el); if (zl) zl.textContent = `${Math.round(z * 100)}%`; },
    };
    this.engine = this.doc.kind === 'paged' ? new PagedEngine(this.doc, b, settings, host) : new FlowEngine(this.doc, b, settings, host);
    this.el.dataset.kind = this.doc.kind;
    this.el.dataset.format = b.format;
    this.setLoading(null);
    await this.engine.mount(this.stage);
    this.anns = await annotationsFor(b.id);
    await rollPlan(b);
    this.paintAnns();
    const startLoc = b.location || (this.doc.kind === 'paged' ? { page: 0 } : { chapter: 0, frac: 0 });
    this.engine.goTo(startLoc);
    this.bindChrome();
    this.bindStage();
    if (this.doc.kind === 'paged') bindInk(this);
    this.startClock();
    this.keepAwake();
    this.renderToolbar();
    if (!b.lastOpened && !isTouch()) this.hintOnce();
    await updateBook(b.id, { lastOpened: Date.now(), status: b.status === 'new' || b.status === 'want' ? 'reading' : b.status }, { silent: true });
    this.unsub.push(on('settings', () => this.applyReaderTheme()));
    import('./together.js').then((m) => { const room = m.takePendingRoom(); if (room && !this.closed) m.attach(this, room); });
  }

  // Your annotations, plus a reading partner's highlights while reading together.
  paintAnns() { this.engine?.setAnnotations(this.together ? this.anns.concat(this.together.remote) : this.anns); }

  template() {
    const b = this.book;
    return `<div class="reader chrome-on" data-rtheme="">
      <header class="r-top">
        <button class="icon-btn" data-act="exit" aria-label="Back to library">${icon('back')}</button>
        <div class="r-title"><strong>${esc(b.title)}</strong><span class="r-sub"></span></div>
        <div class="r-actions">
          ${state.user ? `<button class="icon-btn" data-act="together" aria-label="Read together">${icon('people')}</button>` : ''}
          <button class="icon-btn" data-act="search" aria-label="Search in book">${icon('search')}</button>
          <button class="icon-btn" data-act="panel" aria-label="Contents and notes">${icon('list')}</button>
          <button class="icon-btn" data-act="bookmark" aria-label="Bookmark this page">${icon('bookmark')}</button>
          <button class="icon-btn" data-act="settings" aria-label="Reading settings">${icon('type')}</button>
        </div>
      </header>
      <div class="r-body">
        <div class="r-stage" tabindex="0" aria-label="Book pages"></div>
        <div class="r-filter" aria-hidden="true"></div>
        <div class="r-ruler" hidden aria-hidden="true"><div class="r-ruler-band"></div></div>
        <button class="r-back" data-act="goback" hidden></button>
        <div class="r-job" role="status" hidden></div>
        <div class="r-loading" hidden><span class="r-loading-mark"></span><p></p></div>
      </div>
      <footer class="r-bottom">
        <div class="r-scrub">
          <div class="r-track"><div class="r-fill"></div><div class="r-ticks"></div></div>
          <input class="r-range" type="range" min="0" max="1000" step="1" value="0" aria-label="Position in book">
          <div class="r-tip" hidden><div class="r-tip-thumb"></div><span></span></div>
        </div>
        <div class="r-meta"><span class="r-pos"></span><button class="r-focus" data-act="focus" aria-label="Reading timer" hidden></button><span class="r-left"></span></div>
        <div class="r-tools"></div>
      </footer>
      <div class="r-pop" hidden role="toolbar" aria-label="Selection tools"></div>
    </div>`;
  }

  setLoading(text) {
    const l = $('.r-loading', this.el);
    if (!l) return;
    l.hidden = !text;
    if (text) l.querySelector('p').textContent = text;
  }

  applyReaderTheme() {
    const s = state.settings;
    let t = s.readerTheme;
    if (t === 'match') t = document.documentElement.dataset.mode === 'dark' ? 'night' : 'paper';
    this.el.dataset.rtheme = t;
    const f = $('.r-filter', this.el);
    if (f) {
      f.style.setProperty('--warm', (s.warmth || 0) / 100);
      f.style.setProperty('--dim', (s.dim || 0) / 100);
      f.hidden = !s.warmth && !s.dim;
    }
  }

  /* ---------------- toolbar ---------------- */
  renderToolbar() {
    const tools = $('.r-tools', this.el);
    if (this.tool === 'draw') { tools.innerHTML = penBar(this); return; }
    const c = state.settings.highlightColor;
    const paged = this.doc?.kind === 'paged';
    const canText = this.doc && hasText(this.doc);
    tools.innerHTML = `
      ${canText ? `<button class="tool${this.tool === 'marker' ? ' on' : ''}" data-act="marker" aria-pressed="${this.tool === 'marker'}"><span class="swatch c-${c}"></span>${icon('marker')}<span>Highlight</span></button>` : ''}
      ${canText ? `<button class="tool tool-meaning${this.tool === 'meaning' ? ' on' : ''}" data-act="meaning" aria-pressed="${this.tool === 'meaning'}">${icon('dict')}<span>Meaning</span></button>` : ''}
      ${this.doc?.type === 'comic' ? `<button class="tool" data-act="panels">${icon('panels')}<span>Panels</span></button>` : ''}
      ${this.doc?.type === 'comic' || this.pictures ? `<button class="tool" data-act="ocr">${icon('textscan')}<span>Get text</span></button>` : ''}
      ${paged ? `<button class="tool" data-act="draw">${icon('pen')}<span>Draw</span></button>` : ''}
      <button class="tool${this.tool === 'pin' ? ' on' : ''}" data-act="pin" aria-pressed="${this.tool === 'pin'}">${icon('pin')}<span>Pin note</span></button>
      ${canText ? `<button class="tool${this.speaking ? ' on' : ''}" data-act="speak">${icon(this.speaking ? 'stop' : 'speak')}<span>${this.speaking ? 'Stop' : 'Listen'}</span></button>` : ''}
      <button class="tool${ambientOn() ? ' on' : ''}" data-act="ambient">${icon('rain')}<span>Sounds</span></button>
      ${canText ? `<button class="tool${this.ruler ? ' on' : ''}" data-act="ruler" aria-pressed="${!!this.ruler}">${icon('ruler')}<span>Ruler</span></button>` : ''}
      ${paged ? `<span class="tool-zoom"><button class="icon-btn sm" data-act="zoom-out" aria-label="Zoom out">${icon('zoomOut')}</button><span class="r-zoom-level">${Math.round((this.engine?.zoom || 1) * 100)}%</span><button class="icon-btn sm" data-act="zoom-in" aria-label="Zoom in">${icon('zoomIn')}</button></span>` : ''}
      <button class="tool" data-act="fullscreen" aria-label="Full screen">${icon(document.fullscreenElement ? 'shrink' : 'expand')}<span>${document.fullscreenElement ? 'Exit full screen' : 'Full screen'}</span></button>`;
  }

  /* ---------------- chrome events ---------------- */
  bindChrome() {
    this.el.addEventListener('click', (e) => {
      if (e.target.closest('.pen-bar')) { e.stopPropagation(); penClick(this, e); return; }
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const a = btn.dataset.act;
      e.stopPropagation();
      ({
        exit: () => this.close(),
        together: () => import('./together.js').then((m) => m.startTogether(this)),
        search: () => this.openPanel('search'),
        panel: () => this.openPanel('contents'),
        bookmark: () => this.toggleBookmark(),
        settings: () => this.openSettings(),
        marker: () => this.setTool(this.tool === 'marker' ? null : 'marker'),
        pin: () => this.setTool(this.tool === 'pin' ? null : 'pin'),
        draw: () => this.setTool('draw'),
        panels: () => this.openPanels(),
        ocr: () => { this.hidePop(); textSheet(this); },
        'ocr-stop': () => this.ocrJob?.stop(),
        focus: () => this.askFocus(),
        goback: () => this.goBack(),
        meaning: () => this.setTool(this.tool === 'meaning' ? null : 'meaning'),
        speak: () => (this.speaking ? this.stopSpeaking() : this.speak()),
        ambient: () => ambientSheet(() => { if (!this.closed) this.renderToolbar(); }),
        ruler: () => this.toggleRuler(),
        'zoom-in': () => this.engine?.setZoom?.(this.engine.zoom * 1.25),
        'zoom-out': () => this.engine?.setZoom?.(this.engine.zoom / 1.25),
        fullscreen: () => this.toggleFullscreen(),
      })[a]?.();
    });
    const range = $('.r-range', this.el);
    const tip = $('.r-tip', this.el);
    const showTip = (v) => {
      if (!this.engine) return;
      const loc = this.engine.locFromProgress(v / 1000);
      tip.hidden = false;
      tip.querySelector('span').textContent = this.doc.kind === 'paged' ? `Page ${loc.page + 1}` : this.engine.locLabel(loc);
      const pct = v / 1000;
      tip.style.left = `calc(${pct * 100}% + ${(0.5 - pct) * 20}px)`;
      if (this.doc.kind === 'paged' && !isTouch()) this.tipThumb(loc.page);
    };
    range.addEventListener('input', () => { this.scrubbing = true; showTip(+range.value); $('.r-fill', this.el).style.transform = `scaleX(${range.value / 1000})`; });
    range.addEventListener('change', () => {
      this.scrubbing = false;
      tip.hidden = true;
      this.leave();
      this.engine?.goTo(this.engine.locFromProgress(+range.value / 1000));
      this.touch();
    });
    range.addEventListener('pointermove', (e) => {
      if (isTouch() || this.scrubbing) return;
      const r = range.getBoundingClientRect();
      showTip(clamp((e.clientX - r.left) / r.width, 0, 1) * 1000);
    });
    range.addEventListener('pointerleave', () => { if (!this.scrubbing) tip.hidden = true; });
    this.onKey = (e) => this.key(e);
    document.addEventListener('keydown', this.onKey);
    this.onFs = () => this.renderToolbar();
    document.addEventListener('fullscreenchange', this.onFs);
  }

  tipThumb = debounce(async (page) => {
    const host = $('.r-tip-thumb', this.el);
    if (!host || !this.engine?.thumb) return;
    this.thumbCache ||= new Map();
    let t = this.thumbCache.get(page);
    if (!t) {
      try { t = await this.engine.thumb(page, 96); } catch { return; }
      this.thumbCache.set(page, t);
      if (this.thumbCache.size > 40) this.thumbCache.delete(this.thumbCache.keys().next().value);
    }
    host.replaceChildren(t);
  }, 90);

  key(e) {
    if (this.speed) { this.speed.key(e); return; }
    if (e.target.closest?.('input, textarea, [contenteditable]') && e.key !== 'Escape') return;
    if (document.querySelector('.sheet-wrap.open') && e.key !== 'Escape') return;
    const k = e.key;
    if (k === ' ' && this.listener && !e.shiftKey) { e.preventDefault(); this.listener.toggle(); return; }
    const rtl = this.engine?.rtl;
    const map = {
      ArrowRight: () => (rtl ? this.prev(true) : this.next(true)),
      ArrowLeft: () => (rtl ? this.next(true) : this.prev(true)),
      PageDown: () => this.next(true), PageUp: () => this.prev(true),
      ' ': () => (e.shiftKey ? this.prev(true) : this.next(true)),
      ArrowDown: () => { if (this.engine?.layout !== 'scroll' && this.engine?.zoom <= 1.001) this.next(true); else return 'skip'; },
      ArrowUp: () => { if (this.engine?.layout !== 'scroll' && this.engine?.zoom <= 1.001) this.prev(true); else return 'skip'; },
      Home: () => { this.leave(); this.engine?.goTo(this.engine.locFromProgress(0)); },
      End: () => { this.leave(); this.engine?.goTo(this.engine.locFromProgress(1)); },
      d: () => (this.doc.kind === 'paged' ? this.setTool(this.tool === 'draw' ? null : 'draw') : 'skip'),
      b: () => this.toggleBookmark(), h: () => this.highlightSelection(), f: () => this.toggleFullscreen(),
      t: () => this.openPanel('contents'), '/': () => this.openPanel('search'),
      '+': () => this.engine?.setZoom?.(this.engine.zoom * 1.25), '=': () => this.engine?.setZoom?.(this.engine.zoom * 1.25), '-': () => this.engine?.setZoom?.(this.engine.zoom / 1.25),
      Escape: () => { if (closeTopSheet()) return; if (this.wordCardOpen()) return this.hideWordCard(); if (!$('.r-pop', this.el).hidden) return this.hidePop(); if (this.tool) return this.setTool(null); this.close(); },
    };
    const fn = map[k] || (e.ctrlKey || e.metaKey || e.altKey ? null : map[k.toLowerCase?.()]);
    if (!fn) return;
    if (fn() !== 'skip') e.preventDefault();
  }

  /* ---------------- stage events: taps, swipes, pinch, selection ---------------- */
  bindStage() {
    const st = this.stage;
    const pointers = new Map();
    let swipe = null;
    let pinch = null;
    let lastTap = 0;

    st.addEventListener('pointerdown', (e) => {
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.touch();
      if (pointers.size === 2 && this.doc.kind === 'paged') {
        const [a, b] = [...pointers.values()];
        pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y), z0: this.engine.zoom, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
        swipe = null;
        return;
      }
      // Swipes are for fingers and pens; a mouse drag selects text.
      if (pointers.size === 1 && e.pointerType !== 'mouse' && (this.tool !== 'draw' || (this.stylus && e.pointerType === 'touch'))) swipe = { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId };
    });
    st.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const ratio = Math.hypot(a.x - b.x, a.y - b.y) / pinch.d0;
        pinch.ratio = ratio;
        const target = st.firstElementChild;
        if (target) { target.style.transformOrigin = `${pinch.cx - st.getBoundingClientRect().left + st.scrollLeft}px ${pinch.cy - st.getBoundingClientRect().top + st.scrollTop}px`; target.style.transform = `scale(${clamp(pinch.z0 * ratio, 1, 5) / pinch.z0})`; }
      }
    });
    const end = (e) => {
      const had = pointers.has(e.pointerId);
      pointers.delete(e.pointerId);
      if (pinch && pointers.size < 2) {
        const z = clamp(pinch.z0 * (pinch.ratio || 1), 1, 5);
        const at = { x: pinch.cx, y: pinch.cy };
        const still = pointers.values().next().value;
        const slid = still && Math.abs((pinch.ratio || 1) - 1) < 0.16 ? (e.clientX + still.x) / 2 - pinch.cx : 0;
        pinch = null;
        swipe = null;
        this.suppressClick = performance.now();
        const t = st.firstElementChild; if (t) t.style.transform = '';
        // Two fingers sliding together turn the page while one finger is busy drawing.
        if (this.tool === 'draw' && this.engine.layout !== 'scroll' && z < 1.2 && Math.abs(slid) > 50) { if ((slid < 0) !== !!this.engine.rtl) this.next(); else this.prev(); return; }
        this.engine.setZoom(z, at);
        return;
      }
      if (!had || !swipe || swipe.id !== e.pointerId || e.type === 'pointercancel') { swipe = null; return; }
      const dx = e.clientX - swipe.x, dy = e.clientY - swipe.y;
      const dt = performance.now() - swipe.t;
      swipe = null;
      const zoomed = this.engine?.zoom > 1.001;
      const selecting = getSelection() && !getSelection().isCollapsed;
      if (this.engine?.layout !== 'scroll' && !zoomed && !selecting && Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4 && dt < 650) {
        this.suppressClick = performance.now();
        const forward = dx < 0;
        if (this.engine.rtl ? !forward : forward) this.next(); else this.prev();
      }
    };
    st.addEventListener('pointerup', end);
    st.addEventListener('pointercancel', end);

    st.addEventListener('click', (e) => {
      if (performance.now() - (this.suppressClick || 0) < 350) return;
      if (this.tool === 'draw' && !e.target.closest('.pin')) return;
      const sel = getSelection();
      if (sel && !sel.isCollapsed) return;
      if (this.tool === 'meaning' && !e.target.closest('.pin, .pin-inline')) { this.lookupAt(e.clientX, e.clientY); return; }
      if (this.wordCardOpen()) { this.hideWordCard(); return; }
      // Existing pins and highlights.
      const pinBtn = e.target.closest('.pin, .pin-inline');
      if (pinBtn) { this.openAnnotation(pinBtn.dataset.id, pinBtn.getBoundingClientRect()); return; }
      const mark = e.target.closest('mark.hl');
      if (mark) { this.openAnnotation(mark.dataset.id, mark.getBoundingClientRect()); return; }
      const hit = this.engine?.hitHighlight?.(e.clientX, e.clientY);
      if (hit) { this.openAnnotation(hit.id, hit.rect); return; }
      if (!$('.r-pop', this.el).hidden) { this.hidePop(); return; }
      if (this.tool === 'pin') { this.placePin(e.clientX, e.clientY); return; }
      // Double tap zooms pictures.
      const now = performance.now();
      if (this.doc.kind === 'paged' && isTouch() && now - lastTap < 280) {
        clearTimeout(this.tapTimer);
        lastTap = 0;
        this.engine.setZoom(this.engine.zoom > 1.01 ? 1 : 2.2, { x: e.clientX, y: e.clientY });
        return;
      }
      lastTap = now;
      const w = st.clientWidth;
      const x = e.clientX - st.getBoundingClientRect().left;
      const zone = x < w * 0.28 ? 'left' : x > w * 0.72 ? 'right' : 'middle';
      const act = () => {
        if (zone === 'middle' || !state.settings.tapZones || (this.engine?.zoom > 1.001)) return this.toggleChrome();
        const rtl = this.engine?.rtl;
        if ((zone === 'right') !== !!rtl) this.next(); else this.prev();
      };
      if (this.doc.kind === 'paged' && isTouch()) this.tapTimer = setTimeout(act, 240); else act();
    });

    st.addEventListener('wheel', (e) => {
      if ((e.ctrlKey || e.metaKey) && this.doc.kind === 'paged') {
        e.preventDefault();
        this.engine.setZoom(this.engine.zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12), { x: e.clientX, y: e.clientY });
        return;
      }
      this.touch();
      if (this.engine?.layout === 'paged' && this.engine?.zoom <= 1.001 && this.doc.kind === 'paged' || (this.doc.kind === 'reflow' && this.engine?.layout !== 'scroll')) {
        if (Math.abs(e.deltaY) < 12 && Math.abs(e.deltaX) < 12) return;
        const now = performance.now();
        if (now - (this.lastWheel || 0) < 420) return;
        this.lastWheel = now;
        const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        if (d > 0) this.next(); else this.prev();
      }
    }, { passive: false });

    // Mouse selection over PDF text is driven by hand: Chrome's native drag selection
    // loses its anchor over pdf.js text layers inside this layout. Touch keeps the native long-press.
    // Find the character under a point by measuring the text itself.
    const spanText = (span) => [...span.childNodes].find((n) => n.nodeType === 3);
    const offsetIn = (node, x) => {
      const r = document.createRange();
      let lo = 0, hi = node.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        r.setStart(node, mid); r.setEnd(node, mid + 1);
        const b = r.getBoundingClientRect();
        if (x > b.left + b.width / 2) lo = mid + 1; else hi = mid;
      }
      return lo;
    };
    const caretAt = (x, y, layerHint) => {
      let span = document.elementsFromPoint(x, y).find((n) => n.tagName === 'SPAN' && n.parentElement?.classList.contains('textLayer'));
      if (!span) {
        // Between lines: the nearest line in this page's text.
        const layer = layerHint || document.elementsFromPoint(x, y).map((n) => n.closest?.('.pv-page')?.querySelector('.textLayer')).find(Boolean);
        if (!layer) return null;
        let best = null, bestD = Infinity;
        for (const sp of layer.querySelectorAll(':scope > span')) {
          const b = sp.getBoundingClientRect();
          if (!b.width) continue;
          const dy = y < b.top ? b.top - y : y > b.bottom ? y - b.bottom : 0;
          const dx = x < b.left ? b.left - x : x > b.right ? x - b.right : 0;
          const d = dy * 4 + dx;
          if (d < bestD) { bestD = d; best = sp; }
        }
        span = best;
      }
      const node = span && spanText(span);
      if (!node || !st.contains(node)) return null;
      return { node, offset: offsetIn(node, x), layer: span.parentElement };
    };
    this.caretAt = caretAt;
    st.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || this.doc.kind !== 'paged' || this.tool === 'pin' || this.tool === 'meaning' || this.tool === 'draw' || this.engine?.zoom > 1.001 && e.altKey) return;
      if (!e.target.closest?.('.textLayer')) return;
      const start = caretAt(e.clientX, e.clientY);
      if (!start) return;
      e.preventDefault();
      st.focus({ preventScroll: true });
      const sel = getSelection();
      if (e.detail === 2) {
        // Double-click selects a word.
        const t = start.node.nodeValue;
        let a = start.offset, b = start.offset;
        while (a > 0 && /[\p{L}\p{N}'’-]/u.test(t[a - 1])) a--;
        while (b < t.length && /[\p{L}\p{N}'’-]/u.test(t[b])) b++;
        if (b > a) sel.setBaseAndExtent(start.node, a, start.node, b);
        return;
      }
      if (e.shiftKey && !sel.isCollapsed) { sel.extend(start.node, start.offset); return; }
      sel.collapse(start.node, start.offset);
      const move = (ev) => {
        const end = caretAt(ev.clientX, ev.clientY, start.layer);
        if (end) sel.setBaseAndExtent(start.node, start.offset, end.node, end.offset);
      };
      const up = () => { document.removeEventListener('mousemove', move); };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up, { once: true });
    });

    // Selecting text opens the highlighter.
    const onSel = debounce(() => this.onSelection(), isTouch() ? 380 : 60);
    document.addEventListener('selectionchange', this.onSelChange = () => {
      const s = getSelection();
      if (!s || s.isCollapsed) { if (this.popMode === 'select') this.hidePop(); return; }
      if (isTouch()) onSel();
    });
    st.addEventListener('pointerup', () => { if (!isTouch()) setTimeout(() => this.onSelection(), 10); });
    st.addEventListener('keyup', (e) => { if (e.shiftKey) this.onSelection(); });
    st.addEventListener('contextmenu', (e) => { if (isTouch() && getSelection()?.toString()) e.preventDefault(); });
  }

  toggleChrome(force) {
    const on = force ?? !this.el.classList.contains('chrome-on');
    this.el.classList.toggle('chrome-on', on);
    if (!on) this.hidePop();
  }

  next(instant = false) { this.touch(); return this.engine?.next({ instant }); }
  prev(instant = false) { this.touch(); return this.engine?.prev({ instant }); }

  setTool(t) {
    this.tool = t;
    this.el.dataset.tool = t || '';
    this.renderToolbar();
    this.toolToast?.();
    this.toolToast = null;
    if (t === 'draw') { this.hidePop(); this.hideWordCard(); getSelection()?.removeAllRanges(); this.toolToast = startInk(this); }
    if (t === 'pin') this.toolToast = toast('Tap anywhere on the page to pin a note.', { duration: 6000 });
    if (t === 'meaning') this.toolToast = toast('Tap any word to see what it means.', { duration: 5000 });
    if (t === 'marker') this.toolToast = toast('Highlighter on: select text and it is marked straight away.');
  }

  /* ---------------- location + progress ---------------- */
  onLocation(loc) {
    const e = this.engine;
    if (!e) return;
    this.loc = loc;
    if (this.wordCardOpen() && !$('.r-word', this.el).classList.contains('docked')) this.hideWordCard();
    const p = e.progress;
    const pl = e.pageLabel;
    const sub = $('.r-sub', this.el);
    const pos = $('.r-pos', this.el);
    if (this.doc.kind === 'paged') {
      pos.textContent = `Page ${pl.short} of ${pl.total}`;
      sub.textContent = this.currentTocTitle(loc) || `${Math.round(p * 100)}% read`;
    } else {
      pos.textContent = pl.inChapter ? `${pl.short} of ${pl.total} in this chapter` : `${pl.short} of this chapter`;
      sub.textContent = pl.chapter || `${Math.round(p * 100)}% read`;
    }
    $('.r-left', this.el).textContent = `${Math.round(p * 100)}%  ·  ${this.timeLeft(p)}`;
    if (!this.scrubbing) {
      $('.r-range', this.el).value = Math.round(p * 1000);
      $('.r-fill', this.el).style.transform = `scaleX(${p})`;
    }
    this.updateBookmarkButton();
    if (this.autoSec) this.autoLeft = this.autoSec;
    this.saveProgress(loc, p);
    this.checkPictures();
    if (this.recapEl && Math.abs(this.recapAt - p) > 0.0001) this.hideRecap();
    this.together?.local(loc, p);
    this.listener?.moved();
    if (planReached(this.book, p)) toast('Today’s part of your plan is done.');
    if (e.atEnd && p >= 0.985 && this.book.status !== 'finished') this.finish();
  }

  // A scanned PDF has pages without words: offer to read them from the picture.
  checkPictures = debounce(async () => {
    if (this.closed || this.doc.type !== 'pdf') return;
    const i = this.engine.visiblePages()[0];
    let own = 'x';
    try { own = await this.doc.ownText(i); } catch {}
    const pictures = !own.trim();
    if (this.closed || pictures === !!this.pictures) return;
    this.pictures = pictures;
    this.renderToolbar();
  }, 200);

  openPanels() {
    this.stopSpeaking();
    this.setTool(null);
    this.hidePop();
    import('./panels.js').then((m) => { if (!this.closed && !this.speed) m.panelView(this); });
  }

  hideRecap() {
    const el = this.recapEl;
    if (!el) return;
    this.recapEl = null;
    el.classList.add('out');
    setTimeout(() => el.remove(), 200);
  }

  askFocus() {
    const { min, rest } = this.focus || {};
    if (!min) return;
    const s = sheet({ title: rest ? 'You are on a break' : `Reading timer, ${min} minutes`, body: `<p>${rest ? 'Margin tells you when it is over.' : 'Only time with the book on screen counts.'}</p><div class="row-end"><button class="btn ghost" data-f="stop">${rest ? 'End the break' : 'Stop the timer'}</button><button class="btn solid" data-f="go">Keep going</button></div>` });
    s.body.addEventListener('click', (e) => { const f = e.target.closest('[data-f]')?.dataset.f; if (!f) return; s.close(); if (f === 'stop') setFocus(this, 0); });
  }

  currentTocTitle(loc) {
    const toc = this.engine?.toc || [];
    if (!toc.length || loc.page == null) return '';
    let t = '';
    for (const x of toc) if (x.loc.page <= loc.page) t = x.title;
    return t;
  }

  timeLeft(p) {
    const s = this.session;
    if (this.doc.kind === 'paged') {
      const remaining = this.engine.count * (1 - p);
      const pace = s.pages >= 4 && s.seconds > 30 ? s.seconds / s.pages : (this.doc.type === 'pdf' ? 70 : 14);
      const sec = remaining * pace;
      return sec < 60 ? 'under a minute left' : `about ${fmtDuration(sec)} left`;
    }
    const chars = this.engine.total * (1 - p);
    const sec = (chars / 1050) * 60;
    return sec < 60 ? 'under a minute left' : `about ${fmtDuration(sec)} left`;
  }

  saveProgress = debounce((loc, p) => {
    const patch = { location: loc, progress: Math.round(p * 10000) / 10000, lastOpened: Date.now() };
    if (this.book.status !== 'finished' && this.book.status !== 'reading') patch.status = 'reading';
    if (this.doc?.kind === 'paged' && this.book.pages !== this.engine.count) patch.pages = this.engine.count;
    updateBook(this.id, patch, { silent: true });
  }, 700);

  async finish() {
    await updateBook(this.id, { status: 'finished', finishedAt: Date.now(), progress: 1 }, { silent: true });
    const hl = this.anns.filter((a) => a.type === 'highlight').length;
    celebrate(this.el, { title: this.book.title, seconds: (this.book.readSeconds || 0) + this.session.seconds, highlights: hl, onLibrary: () => this.close(), onRate: () => import('./books.js').then((m) => m.rateLibraryBook(this.book)) });
  }

  /* ---------------- reading clock ---------------- */
  touch() { this.session.lastActive = Date.now(); }
  startClock() {
    let pending = 0, pendingPages = 0;
    this.clock = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - this.session.lastActive > (this.speaking ? 3600e3 : 150e3)) return;
      this.session.seconds += 5;
      pending += 5;
      if (pending >= 30) {
        const pages = this.session.pages - pendingPages;
        pendingPages = this.session.pages;
        logReading(pending, pages);
        updateBook(this.id, { readSeconds: (this.book.readSeconds || 0) + pending }, { silent: true });
        pending = 0;
      }
    }, 5000);
    this.flushClock = () => {
      if (pending > 0) {
        logReading(pending, this.session.pages - pendingPages);
        updateBook(this.id, { readSeconds: (this.book.readSeconds || 0) + pending }, { silent: true });
        pending = 0;
      }
    };
    this.onVis = () => { if (document.visibilityState === 'hidden') this.flushClock(); else { this.touch(); this.keepAwake(); } };
    document.addEventListener('visibilitychange', this.onVis);
    for (const t of ['pointermove', 'keydown']) this.el.addEventListener(t, () => this.touch(), { passive: true });
  }

  async keepAwake() {
    try { if ('wakeLock' in navigator && document.visibilityState === 'visible') this.wake = await navigator.wakeLock.request('screen'); } catch {}
  }

  /* ---------------- selection + highlighter ---------------- */
  onSelection() {
    if (!this.engine) return;
    const a = this.engine.selectionAnchor();
    if (!a) return;
    this.selAnchor = a;
    if (this.tool === 'marker') { this.createHighlight(state.settings.highlightColor); return; }
    this.showPop('select', a.box);
  }

  showPop(mode, box, ann = null) {
    const pop = $('.r-pop', this.el);
    this.popMode = mode;
    this.popAnn = ann;
    const current = ann?.color;
    const dots = COLORS.map((c) => `<button class="dot c-${c.id}${current === c.id ? ' on' : ''}" data-color="${c.id}" aria-label="${c.name} highlight"></button>`).join('');
    const isPin = ann?.type === 'pin';
    pop.innerHTML = `
      ${mode === 'note' ? '' : `<div class="pop-dots">${dots}</div>`}
      <div class="pop-acts">
        ${mode === 'select' ? `<button data-pop="note">${icon('note')}<span>Note</span></button><button data-pop="copy">${icon('copy')}<span>Copy</span></button><button data-pop="share">${icon('share')}<span>Share</span></button>${/\s/.test(this.selAnchor?.text || '') ? `<button data-pop="translate">${icon('translate')}<span>Translate</span></button>` : `<button data-pop="define">${icon('dict')}<span>Define</span></button>`}<button data-pop="web">${icon('globe')}<span>Search</span></button>` : ''}
        ${mode === 'ann' ? `<button data-pop="note">${icon('note')}<span>${ann.note ? 'Edit note' : 'Add note'}</span></button>${isPin ? '' : `<button data-pop="copy">${icon('copy')}<span>Copy</span></button><button data-pop="share">${icon('share')}<span>Share</span></button>`}<button data-pop="delete">${icon('trash')}<span>Remove</span></button>` : ''}
      </div>
      ${mode === 'ann' && ann.note ? `<p class="pop-note">${esc(ann.note)}</p>` : ''}
      <div class="pop-define" hidden></div>`;
    pop.hidden = false;
    placeNear(pop, box, { prefer: isTouch() && mode === 'select' ? 'below' : 'above', gap: isTouch() && mode === 'select' ? 28 : 12 });
    pop.onclick = (e) => this.popAction(e);
  }

  hidePop() {
    const pop = $('.r-pop', this.el);
    if (pop) pop.hidden = true;
    this.popMode = null;
    this.popAnn = null;
  }

  async popAction(e) {
    e.stopPropagation();
    const color = e.target.closest('[data-color]')?.dataset.color;
    const act = e.target.closest('[data-pop]')?.dataset.pop;
    if (color) {
      setSettings({ highlightColor: color });
      if (this.popMode === 'select') await this.createHighlight(color);
      else if (this.popAnn) { await this.updateAnn(this.popAnn.id, { color }); this.hidePop(); }
      this.renderToolbar();
      return;
    }
    if (!act) return;
    if (this.popMode === 'select') {
      const a = this.selAnchor;
      if (act === 'copy') { await copyText(a.text); toast('Copied'); getSelection().removeAllRanges(); this.hidePop(); }
      if (act === 'note') { const h = await this.createHighlight(state.settings.highlightColor, { quiet: true }); if (h) this.editNote(h); }
      if (act === 'share') { this.hidePop(); getSelection().removeAllRanges(); quoteSheet({ text: a.text, color: state.settings.highlightColor, book: this.book }); }
      if (act === 'translate') { this.hidePop(); getSelection().removeAllRanges(); translateSheet(a.text); }
      if (act === 'define') {
        const single = !/\s/.test(a.text.trim());
        const sel = getSelection();
        const context = sel.rangeCount ? this.contextFor(sel.getRangeAt(0).startContainer, sel.getRangeAt(0).startOffset, cleanWord(a.text)) : null;
        this.hidePop();
        sel.removeAllRanges();
        this.showMeaning(a.text, a.box, { anchor: single ? a : null, context });
      }
      if (act === 'web') { window.open(`https://www.google.com/search?q=${encodeURIComponent(a.text.slice(0, 200))}`, '_blank', 'noopener'); }
    } else if (this.popAnn) {
      const ann = this.popAnn;
      if (act === 'note') { this.hidePop(); this.editNote(ann); }
      if (act === 'copy') { await copyText(ann.text || ''); toast('Copied'); this.hidePop(); }
      if (act === 'share') { this.hidePop(); quoteSheet({ text: ann.text, color: ann.color, book: this.book }); }
      if (act === 'delete') { this.hidePop(); this.removeAnn(ann); }
    }
  }

  /* ---------------- word meanings ---------------- */
  wordCardOpen() { const c = $('.r-word', this.el); return !!c && !c.hidden; }

  hideWordCard() {
    const c = $('.r-word', this.el);
    if (!c || c.hidden) return;
    c.hidden = true;
    const release = this.wordBack;
    this.wordBack = null;
    release?.();
    this.wordReq = (this.wordReq || 0) + 1;
    this.el.querySelectorAll('.word-live').forEach((n) => n.classList.remove('word-live'));
  }

  // The word under a point, as a range inside the book's own text.
  wordAt(x, y) {
    let node = null, offset = 0;
    if (this.doc.kind === 'paged') {
      const c = this.caretAt?.(x, y);
      if (!c) return null;
      ({ node, offset } = c);
    } else {
      let r = null;
      if (document.caretRangeFromPoint) r = document.caretRangeFromPoint(x, y);
      else if (document.caretPositionFromPoint) {
        const p = document.caretPositionFromPoint(x, y);
        if (p) { r = document.createRange(); r.setStart(p.offsetNode, p.offset); }
      }
      if (!r) return null;
      node = r.startContainer; offset = r.startOffset;
      if (node.nodeType !== 3 || !$('.r-stage', this.el).contains(node)) return null;
    }
    const t = node.nodeValue || '';
    let a = offset;
    if (!isWordChar(t[a]) && isWordChar(t[a - 1])) a--;
    if (!isWordChar(t[a])) return null;
    let b = a;
    while (a > 0 && isWordChar(t[a - 1])) a--;
    while (b < t.length && isWordChar(t[b])) b++;
    while (a < b && /['’-]/.test(t[a])) a++;
    while (b > a && /['’-]/.test(t[b - 1])) b--;
    if (b <= a) return null;
    const range = document.createRange();
    range.setStart(node, a);
    range.setEnd(node, b);
    const rect = range.getBoundingClientRect();
    if (x < rect.left - 14 || x > rect.right + 14 || y < rect.top - 16 || y > rect.bottom + 16) return null;
    return { node, a, b, range, rect, text: t.slice(a, b) };
  }

  // The sentence a word sits in, read from the page's own text.
  contextFor(node, offset, word) {
    if (!node || !word) return null;
    const el = node.nodeType === 3 ? node.parentElement : node;
    const root = el?.closest('.textLayer') || el?.closest('p, li, blockquote, dd, dt, td, h1, h2, h3, h4, h5, h6, pre') || el?.closest('div');
    if (!root) return null;
    const paged = root.classList.contains('textLayer');
    let text = '', index = 0;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.parentElement?.closest('.pin-inline')) continue;
      if (n === node) index = text.length + offset;
      text += n.nodeValue + (paged ? ' ' : '');
    }
    return sentenceAround(text, index, word);
  }

  lookupAt(x, y) {
    const w = this.wordAt(x, y);
    if (!w) { if (this.wordCardOpen()) this.hideWordCard(); else this.toggleChrome(); return; }
    const context = this.contextFor(w.node, w.a, w.text);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(w.range);
    const anchor = this.engine.selectionAnchor();
    sel.removeAllRanges();
    this.showMeaning(w.text, w.rect, { anchor, context });
  }

  // Keep a looked-up word marked in the book, so its meaning is one tap away next time.
  async markWord(anchor, word, context) {
    const same = (x) => x.type === 'word' && (anchor.kind === 'paged'
      ? x.page === anchor.page && Math.abs((x.parts?.[0]?.rects?.[0]?.[0] ?? -1) - anchor.parts[0].rects[0][0]) < 0.004 && Math.abs((x.parts?.[0]?.rects?.[0]?.[1] ?? -1) - anchor.parts[0].rects[0][1]) < 0.004
      : x.chapter === anchor.chapter && x.start === anchor.start);
    const existing = this.anns.find(same);
    if (existing) return existing;
    const base = { bookId: this.id, type: 'word', color: 'word', text: word, note: '', context: context ? `${context.before}${context.word}${context.after}` : '' };
    const item = anchor.kind === 'paged'
      ? { ...base, parts: anchor.parts, page: anchor.page, order: anchor.page * 10 + (anchor.parts[0].rects[0]?.[1] || 0) }
      : { ...base, chapter: anchor.chapter, start: anchor.start, end: anchor.end, frac: anchor.frac, order: anchor.chapter * 1e7 + anchor.start };
    const saved = await saveAnnotation(item);
    this.anns.push(saved);
    this.paintAnns();
    return saved;
  }

  async showMeaning(raw, box, { anchor = null, context = null, ann = null, history = [] } = {}) {
    const word = cleanWord(raw);
    if (!word) { toast('Pick a single word to see its meaning.'); return; }
    let card = $('.r-word', this.el);
    if (!card) {
      card = document.createElement('section');
      card.className = 'r-word';
      card.setAttribute('role', 'dialog');
      card.setAttribute('aria-label', 'Word meaning');
      this.el.appendChild(card);
      card.addEventListener('click', (e) => e.stopPropagation());
      card.addEventListener('pointerdown', (e) => e.stopPropagation());
    }
    const req = this.wordReq = (this.wordReq || 0) + 1;
    const lang = state.settings.meaningLang || 'hi';
    this.toolToast?.();
    this.toolToast = null;
    this.wordState = { word, box, anchor, context: context || (ann?.context ? { before: '', word: '', after: ann.context } : null), ann, history };
    if (ann?.context && !context) {
      const s = sentenceAround(ann.context, 0, ann.text);
      if (s) this.wordState.context = s;
    }
    this.renderWordCard({ loading: true });
    if (card.hidden || !this.wordBack) this.wordBack = trackOverlay(() => this.hideWordCard());
    card.hidden = false;
    this.placeWordCard();
    let entry = null, error = null;
    try { entry = await lookup(word, { lang }); } catch (e) { error = e; }
    if (req !== this.wordReq) return;
    if (entry && !entry.missing && anchor && !ann) {
      try { this.wordState.ann = await this.markWord(anchor, word, this.wordState.context); } catch {}
      const g = gloss(entry);
      if (this.wordState.ann && g && this.wordState.ann.gloss !== g) this.updateAnn(this.wordState.ann.id, { gloss: g });
    }
    if (req !== this.wordReq) return;
    this.renderWordCard({ entry, error });
    this.placeWordCard();
  }

  placeWordCard() {
    const card = $('.r-word', this.el);
    if (!card || card.hidden) return;
    const docked = innerWidth < 720;
    card.classList.toggle('docked', docked);
    const b = this.wordState.box;
    card.classList.toggle('dock-top', docked && b && (b.top + b.bottom) / 2 > innerHeight * 0.52);
    if (docked) { card.style.left = card.style.top = ''; return; }
    placeNear(card, this.wordState.box, { prefer: 'below', gap: 12 });
  }

  renderWordCard({ loading = false, entry = null, error = null } = {}) {
    const card = $('.r-word', this.el);
    const st = this.wordState;
    const lang = state.settings.meaningLang || 'hi';
    const head = (w, phon) => `
      <header class="w-head">
        ${st.history.length ? `<button class="icon-btn sm" data-w="back" aria-label="Back to ${esc(st.history[st.history.length - 1])}">${icon('back')}</button>` : ''}
        <div class="w-title"><h3 class="w-word">${esc(w)}</h3>${phon ? `<span class="w-phon">${esc(phon)}</span>` : ''}</div>
        <button class="icon-btn sm" data-w="say" aria-label="Say it aloud"${loading ? ' disabled' : ''}>${icon('speak')}</button>
        <button class="icon-btn sm" data-w="close" aria-label="Close">${icon('close')}</button>
      </header>`;
    const ctx = st.context && st.context.word ? `<blockquote class="w-ctx"><span class="w-ctx-label">In this book</span>${esc(st.context.before)}<mark>${esc(st.context.word)}</mark>${esc(st.context.after)}</blockquote>` : '';
    const langPick = `<label class="w-lang">${icon('globe')}<span class="sr-only">Meaning in</span><select data-w="lang" aria-label="Second meaning in">${MEANING_LANGS.map(([c, n]) => `<option value="${c}"${c === lang ? ' selected' : ''}>${c === 'off' ? 'No translation' : n}</option>`).join('')}</select></label>`;
    const web = `<a class="btn ghost sm" href="https://www.google.com/search?q=${encodeURIComponent((st.word) + ' meaning')}" target="_blank" rel="noopener">${icon('search')}Web</a>`;
    if (loading) {
      card.innerHTML = `${head(st.word, '')}<div class="w-body" aria-busy="true"><div class="w-skel"><i></i><i></i><i style="width:62%"></i></div>${ctx}</div>`;
    } else if (error || !entry || entry.missing) {
      const msg = error?.offline
        ? 'You are offline, and this word has not been looked up on this device before. It will work once you are back online.'
        : error ? 'The dictionary did not answer. Check your connection and try again.' : `No meaning found for “${esc(st.word)}”. It may be a name or a rare spelling.`;
      card.innerHTML = `${head(st.word, '')}<div class="w-body"><p class="w-empty">${msg}</p>${ctx}</div>
        <footer class="w-foot">${error ? `<button class="btn solid sm" data-w="retry">${icon('sync')}Try again</button>` : ''}${web}</footer>`;
    } else {
      const tr = entry.translation;
      const trLine = tr ? `<p class="w-tr"><span class="w-tr-label">${esc(entry.native !== 'en' ? 'English' : langName(tr.lang))}</span><span class="w-tr-words" lang="${esc(tr.lang)}">${tr.words.map(esc).join(', ')}</span></p>` : '';
      const means = entry.meanings.map((m) => `
        <div class="w-pos">${m.pos ? `<h4>${esc(m.pos)}</h4>` : ''}
          <ol>${m.defs.map((d) => `<li>${esc(d.d)}${d.ex ? `<q>${esc(d.ex)}</q>` : ''}</li>`).join('')}</ol>
        </div>`).join('');
      const syn = entry.synonyms?.length ? `<div class="w-syn"><span>Similar</span>${entry.synonyms.map((x) => `<button class="chip" data-syn="${esc(x)}">${esc(x)}</button>`).join('')}</div>` : '';
      const marked = st.ann ? `<button class="btn ghost sm" data-w="unmark">${icon('trash')}Unmark</button>` : '';
      card.innerHTML = `${head(entry.word || st.word, entry.phonetic)}
        <div class="w-body">${trLine}${means || ''}${ctx}${syn}</div>
        <footer class="w-foot">${langPick}<button class="btn ghost sm" data-w="copy">${icon('copy')}Copy</button>${marked}${web}</footer>`;
      this.wordEntry = entry;
    }
    card.onclick = async (e) => {
      e.stopPropagation();
      const act = e.target.closest('[data-w]')?.dataset.w;
      const syn = e.target.closest('[data-syn]')?.dataset.syn;
      if (syn) { this.showMeaning(syn, st.box, { history: [...st.history, st.word] }); return; }
      if (act === 'close') this.hideWordCard();
      if (act === 'say' && this.wordEntry) sayWord(this.wordEntry);
      if (act === 'retry') this.showMeaning(st.word, st.box, { anchor: st.anchor, context: st.context, ann: st.ann, history: st.history });
      if (act === 'back') { const h = [...st.history]; const prev = h.pop(); this.showMeaning(prev, st.box, { history: h }); }
      if (act === 'copy' && this.wordEntry) {
        const en = this.wordEntry;
        const txt = [en.word, en.translation ? `${langName(en.translation.lang)}: ${en.translation.words.join(', ')}` : '', ...en.meanings.map((m) => `${m.pos}: ${m.defs[0]?.d || ''}`)].filter(Boolean).join('\n');
        await copyText(txt);
        toast('Meaning copied');
      }
      if (act === 'unmark' && st.ann) {
        const a = st.ann;
        st.ann = null;
        await deleteAnnotation(a.id);
        this.anns = this.anns.filter((x) => x.id !== a.id);
        this.paintAnns();
        this.hideWordCard();
        toast('Word unmarked');
      }
    };
    const sel = card.querySelector('[data-w="lang"]');
    if (sel) sel.onchange = () => {
      setSettings({ meaningLang: sel.value });
      this.showMeaning(st.word, st.box, { anchor: null, context: st.context, ann: st.ann, history: st.history });
    };
  }

  async createHighlight(color, { quiet = false } = {}) {
    const a = this.selAnchor || this.engine.selectionAnchor();
    if (!a) return null;
    const base = { bookId: this.id, type: 'highlight', color, text: a.text.slice(0, 4000), note: '' };
    const item = a.kind === 'paged'
      ? { ...base, parts: a.parts, page: a.page, order: a.page * 10 + (a.parts[0].rects[0]?.[1] || 0) }
      : { ...base, chapter: a.chapter, start: a.start, end: a.end, frac: a.frac, order: a.chapter * 1e7 + a.start };
    const saved = await saveAnnotation(item);
    this.anns.push(saved);
    this.together?.highlight(saved);
    this.paintAnns();
    getSelection()?.removeAllRanges();
    this.selAnchor = null;
    this.hidePop();
    if (!quiet) toast('Highlighted', { action: 'Undo', onAction: () => this.removeAnn(saved, true) });
    return saved;
  }

  async updateAnn(id, patch) {
    const i = this.anns.findIndex((x) => x.id === id);
    if (i < 0) return;
    const saved = await saveAnnotation({ ...this.anns[i], ...patch });
    this.anns[i] = saved;
    this.paintAnns();
    this.refreshPanel();
    return saved;
  }

  async removeAnn(ann, silent = false) {
    await deleteAnnotation(ann.id);
    if (ann.type === 'highlight') this.together?.unhighlight(ann);
    this.anns = this.anns.filter((x) => x.id !== ann.id);
    this.paintAnns();
    this.refreshPanel();
    this.updateBookmarkButton();
    if (!silent) {
      const label = { highlight: 'Highlight removed', pin: 'Pin removed', bookmark: 'Bookmark removed', ink: 'Drawing removed' }[ann.type] || 'Removed';
      toast(label, { action: 'Undo', onAction: async () => { const back = await saveAnnotation(ann); this.anns.push(back); this.paintAnns(); this.refreshPanel(); this.updateBookmarkButton(); } });
    }
  }

  openAnnotation(id, rect) {
    const ann = this.anns.find((a) => a.id === id);
    if (!ann) return;
    if (ann.type === 'word') { this.showMeaning(ann.text, rect, { ann }); return; }
    this.showPop('ann', { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right }, ann);
  }

  async editNote(ann) {
    const quote = ann.text ? `<blockquote class="note-quote"><span class="hlq c-${ann.color || 'yellow'}">${esc(ann.text.slice(0, 280))}${ann.text.length > 280 ? '…' : ''}</span></blockquote>` : '';
    const v = await promptBox({ title: ann.type === 'pin' ? 'Pinned note' : 'Note', label: 'Your note', value: ann.note || '', placeholder: 'What do you want to remember about this?', multiline: true, extra: quote });
    if (v == null) {
      if (ann.type === 'pin' && !ann.note) await this.removeAnn(ann, true);
      return;
    }
    await this.updateAnn(ann.id, { note: v.trim() });
    toast(v.trim() ? 'Note saved' : 'Note cleared');
  }

  /* ---------------- pins + bookmarks ---------------- */
  async placePin(x, y) {
    const p = this.engine.pointAnchor(x, y);
    if (!p) return;
    const base = { bookId: this.id, type: 'pin', color: 'pink', note: '' };
    const item = this.doc.kind === 'paged'
      ? { ...base, page: p.page, x: p.x, y: p.y, order: p.page * 10 + p.y }
      : { ...base, chapter: p.chapter, start: p.start, frac: p.frac, order: p.chapter * 1e7 + p.start };
    const saved = await saveAnnotation(item);
    this.anns.push(saved);
    this.paintAnns();
    this.setTool(null);
    this.editNote(saved);
  }

  currentBookmark() {
    const loc = this.engine?.location;
    if (!loc) return null;
    if (this.doc.kind === 'paged') {
      const vis = this.engine.visiblePages();
      return this.anns.find((a) => a.type === 'bookmark' && vis.includes(a.page));
    }
    const span = this.engine.scrollMode ? 0.06 : 0.5 / Math.max(1, this.engine.cpages - 1);
    return this.anns.find((a) => a.type === 'bookmark' && a.chapter === loc.chapter && Math.abs(a.frac - loc.frac) <= span + 0.0001);
  }

  updateBookmarkButton() {
    const btn = $('[data-act="bookmark"]', this.el);
    if (!btn) return;
    const on = !!this.currentBookmark();
    btn.innerHTML = icon(on ? 'bookmarkFill' : 'bookmark');
    btn.classList.toggle('lit', on);
    btn.setAttribute('aria-label', on ? 'Remove bookmark' : 'Bookmark this page');
  }

  async toggleBookmark() {
    if (!this.engine) return;
    const existing = this.currentBookmark();
    if (existing) { await this.removeAnn(existing); return; }
    const loc = this.engine.location;
    let text = '';
    try { text = (await this.engine.visibleText()).slice(0, 140); } catch {}
    const item = this.doc.kind === 'paged'
      ? { bookId: this.id, type: 'bookmark', page: this.engine.visiblePages()[0], text, order: this.engine.visiblePages()[0] * 10 }
      : { bookId: this.id, type: 'bookmark', chapter: loc.chapter, frac: loc.frac, text, order: loc.chapter * 1e7 + loc.frac * 1e6 };
    const saved = await saveAnnotation(item);
    this.anns.push(saved);
    this.paintAnns();
    this.updateBookmarkButton();
    this.refreshPanel();
    toast('Page bookmarked');
  }

  /* ---------------- side panel: contents, notes, search ---------------- */
  openPanel(tab = 'contents') {
    this.hidePop();
    const s = sheet({ title: this.book.title, className: 'r-panel-sheet side', body: `
      <div class="seg" role="tablist">
        <button role="tab" data-tab="contents">Contents</button>
        <button role="tab" data-tab="notes">Notes</button>
        <button role="tab" data-tab="search">Search</button>
        <button role="tab" data-tab="words">Words</button>
      </div>
      <div class="panel-body"></div>`, onClose: () => { this.panel = null; this.searchAbort?.abort(); this.engine?.clearSearch?.(); } });
    this.panel = s;
    s.body.addEventListener('click', (e) => {
      const t = e.target.closest('[data-tab]')?.dataset.tab;
      if (t) { this.panelTab = t; this.refreshPanel(); }
    });
    this.panelTab = tab;
    this.refreshPanel();
  }

  refreshPanel() {
    const s = this.panel;
    if (!s) return;
    for (const b of s.body.querySelectorAll('[data-tab]')) b.setAttribute('aria-selected', b.dataset.tab === this.panelTab);
    const body = s.body.querySelector('.panel-body');
    if (this.panelTab === 'contents') this.renderContents(body);
    else if (this.panelTab === 'notes') this.renderNotes(body);
    else if (this.panelTab === 'words') this.renderWords(body);
    else this.renderSearch(body);
  }

  renderContents(body) {
    const toc = this.engine?.toc || [];
    const loc = this.engine?.location || {};
    const paged = this.doc?.kind === 'paged';
    this.thumbIO?.disconnect();
    if (paged && (!toc.length || this.showPages)) {
      this.renderPages(body, toc.length > 0);
    } else if (!toc.length) {
      body.innerHTML = '<p class="empty-line">This book has no chapter list.</p>';
    } else {
      let currentIdx = -1;
      toc.forEach((t, i) => {
        if (this.doc.kind === 'paged' ? t.loc.page <= (loc.page ?? 0) : t.loc.chapter <= (loc.chapter ?? 0)) currentIdx = i;
      });
      body.innerHTML = `${paged ? pageChips(false) : ''}<ol class="toc">${toc.map((t, i) => `<li><button class="toc-item d${Math.min(t.depth, 2)}${i === currentIdx ? ' on' : ''}" data-toc="${i}"><span>${esc(t.title)}</span>${t.page ? `<em>${t.page}</em>` : ''}</button></li>`).join('')}</ol>`;
      requestAnimationFrame(() => body.querySelector('.toc-item.on')?.scrollIntoView({ block: 'center' }));
    }
    body.onclick = (e) => {
      const view = e.target.closest('[data-cview]')?.dataset.cview;
      if (view) { this.showPages = view === 'pages'; this.renderContents(body); return; }
      const i = e.target.closest('[data-toc]')?.dataset.toc;
      const pg = e.target.closest('[data-page]')?.dataset.page;
      if (i != null || pg != null) this.leave();
      if (i != null) {
        const t = toc[+i];
        if (t.anchor && this.engine.jumpToAnchor) this.engine.jumpToAnchor(t.loc.chapter, t.anchor);
        else this.engine.goTo(t.loc, { animate: false });
        this.panel?.close();
      } else if (pg != null) { this.engine.goTo({ page: +pg }); this.panel?.close(); }
    };
  }

  // Every page as a small picture, drawn as it scrolls into view.
  renderPages(body, chapters) {
    const n = this.engine.count, here = new Set(this.engine.visiblePages());
    const marks = new Map();
    for (const a of this.anns) {
      const p = a.page ?? a.parts?.[0]?.page;
      const k = { bookmark: 'bookmarkFill', ink: 'pen', highlight: 'marker', pin: 'pin' }[a.type];
      if (p != null && k) marks.set(p, (marks.get(p) || new Set()).add(k));
    }
    const s = this.doc.sizes[0] || { w: 3, h: 4 };
    const cells = Array.from({ length: n }, (_, i) => `<button class="pg${here.has(i) ? ' on' : ''}" data-page="${i}" aria-label="Page ${i + 1}"><span class="pg-pic"></span><em>${i + 1}${marks.has(i) ? [...marks.get(i)].map((k) => icon(k)).join('') : ''}</em></button>`).join('');
    body.innerHTML = `${chapters ? pageChips(true) : ''}
      <form class="pg-go"><label for="pg-n">Go to page</label><input id="pg-n" type="number" inputmode="numeric" min="1" max="${n}" placeholder="1 to ${n}"><button class="btn solid sm">Go</button></form>
      <div class="pg-grid" style="--ratio:${s.w}/${s.h}">${cells}</div>`;
    body.querySelector('form').addEventListener('submit', (e) => {
      e.preventDefault();
      const v = +e.target.elements[0].value;
      if (!v) return;
      this.leave();
      this.engine.goTo({ page: clamp(v, 1, n) - 1 });
      this.panel?.close();
    });
    this.pageThumbs ||= new Map();
    const wanted = new Set();
    let busy = 0;
    const pump = async () => {
      while (busy < 2 && wanted.size && !this.closed) {
        const el = wanted.values().next().value;
        wanted.delete(el);
        busy++;
        const i = +el.dataset.page;
        try {
          let t = this.pageThumbs.get(i);
          if (!t) { t = await this.engine.thumb(i, 120); this.pageThumbs.set(i, t); if (this.pageThumbs.size > 240) this.pageThumbs.delete(this.pageThumbs.keys().next().value); }
          el.firstElementChild.replaceChildren(t);
        } catch {}
        busy--;
      }
    };
    this.thumbIO = new IntersectionObserver((list) => {
      for (const x of list) { if (!x.isIntersecting) wanted.delete(x.target); else if (!x.target.firstElementChild.firstChild) wanted.add(x.target); }
      pump(); pump();
    }, { rootMargin: '200px' });
    body.querySelectorAll('.pg').forEach((el) => this.thumbIO.observe(el));
    requestAnimationFrame(() => body.querySelector('.pg.on')?.scrollIntoView({ block: 'center' }));
  }

  renderNotes(body) {
    const filter = this.notesFilter || 'all';
    const anns = this.anns.filter((a) => a.type !== 'word');
    const list = anns.filter((a) => filter === 'all' || a.type === filter || (filter === 'note' && a.note));
    const counts = { highlight: 0, pin: 0, bookmark: 0 };
    anns.forEach((a) => { counts[a.type] = (counts[a.type] || 0) + 1; });
    const label = (a) => (this.doc.kind === 'paged' ? `Page ${(a.page ?? 0) + 1}` : this.engine.locLabel({ chapter: a.chapter }));
    body.innerHTML = `
      <div class="chips">
        ${[['all', `All ${anns.length}`], ['highlight', `Highlights ${counts.highlight}`], ['pin', `Pins ${counts.pin}`], ['bookmark', `Bookmarks ${counts.bookmark}`]].map(([k, l]) => `<button class="chip${filter === k ? ' on' : ''}" data-filter="${k}">${l}</button>`).join('')}
      </div>
      ${list.length ? `<ul class="notes">${list.map((a) => `
        <li class="note-item" data-id="${a.id}">
          <button class="note-jump" data-jump="${a.id}">
            <span class="note-loc">${a.type === 'bookmark' ? icon('bookmarkFill') : a.type === 'pin' ? icon('pin') : a.type === 'ink' ? icon('pen') : ''}${esc(label(a))}${a.type === 'ink' ? ', drawing' : ''}</span>
            ${a.type === 'highlight' ? `<span class="note-text"><span class="hlq c-${a.color}">${esc((a.text || '').slice(0, 320))}</span></span>` : a.text && a.type === 'bookmark' ? `<span class="note-text muted">${esc(a.text)}…</span>` : ''}
            ${a.note ? `<span class="note-body">${esc(a.note)}</span>` : ''}
          </button>
          <span class="note-acts">
            ${a.type === 'highlight' ? `<button class="icon-btn sm" data-share="${a.id}" aria-label="Share as a picture">${icon('share')}</button>` : ''}
            ${a.type !== 'bookmark' && a.type !== 'ink' ? `<button class="icon-btn sm" data-edit="${a.id}" aria-label="Edit note">${icon('edit')}</button>` : ''}
            <button class="icon-btn sm" data-del="${a.id}" aria-label="Remove">${icon('trash')}</button>
          </span>
        </li>`).join('')}</ul>
        <div class="row-end">${this.doc.kind === 'paged' ? `<button class="btn ghost sm" data-export="pdf">${icon('download')}PDF with these notes</button>` : ''}<button class="btn ghost sm" data-export="copy">${icon('copy')}Copy all as text</button><button class="btn ghost sm" data-export="md">${icon('download')}Save as Markdown</button></div>`
      : `<div class="empty-mini">${icon('marker')}<p>${filter === 'bookmark' ? 'No bookmarks yet. Tap the ribbon at the top to mark a page.' : filter === 'pin' ? 'No pins yet. Choose Pin note, then tap the page.' : 'Select any text to highlight it. Your highlights, notes and pins collect here.'}</p></div>`}`;
    body.onclick = async (e) => {
      const f = e.target.closest('[data-filter]')?.dataset.filter;
      if (f) { this.notesFilter = f; this.renderNotes(body); return; }
      const jump = e.target.closest('[data-jump]')?.dataset.jump;
      const edit = e.target.closest('[data-edit]')?.dataset.edit;
      const del = e.target.closest('[data-del]')?.dataset.del;
      const ex = e.target.closest('[data-export]')?.dataset.export;
      if (jump) { this.jumpTo(this.anns.find((a) => a.id === jump)); this.panel?.close(); }
      const share = e.target.closest('[data-share]')?.dataset.share;
      if (share) { const a = this.anns.find((x) => x.id === share); quoteSheet({ text: a.text, color: a.color, book: this.book }); }
      if (edit) this.editNote(this.anns.find((a) => a.id === edit));
      if (del) this.removeAnn(this.anns.find((a) => a.id === del));
      if (ex === 'pdf') { import('./pdfout.js').then((m) => m.savePdf(this.book)); return; }
      if (ex) {
        const md = exportMarkdown(this.book, this.anns, label);
        if (ex === 'copy') { await copyText(md); toast('Notes copied'); }
        else download(new Blob([md], { type: 'text/markdown' }), `${this.book.title.replace(/[^\w\- ]+/g, '').trim() || 'notes'} - notes.md`);
      }
    };
  }

  renderWords(body) {
    const words = this.anns.filter((a) => a.type === 'word').sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const label = (a) => (this.doc.kind === 'paged' ? `Page ${(a.page ?? 0) + 1}` : this.engine.locLabel({ chapter: a.chapter }));
    body.innerHTML = words.length ? `
      <p class="muted small">Words you looked up in this book. They stay underlined on the page; tap one there to see its meaning again.</p>
      <button class="btn marker sm" data-practise>${icon('cards')}Practise these words</button>
      <ul class="notes words-list">${words.map((a) => `
        <li class="note-item" data-id="${a.id}">
          <button class="note-jump" data-word="${a.id}">
            <span class="note-loc">${esc(label(a))}</span>
            <span class="word-line"><strong>${esc(a.text)}</strong>${a.gloss ? `<span>${esc(a.gloss)}</span>` : ''}</span>
          </button>
          <span class="note-acts"><button class="icon-btn sm" data-del="${a.id}" aria-label="Unmark ${esc(a.text)}">${icon('trash')}</button></span>
        </li>`).join('')}</ul>`
      : `<div class="empty-mini">${icon('dict')}<p>Choose Meaning in the toolbar, then tap any word. Its meaning opens right there, and the word stays marked so you can find it again.</p></div>`;
    body.onclick = async (e) => {
      if (e.target.closest('[data-practise]')) {
        this.panel?.close();
        setTimeout(() => practise(this.id, async () => { if (!this.closed) { this.anns = await annotationsFor(this.id); this.paintAnns(); } }), 300);
        return;
      }
      const id = e.target.closest('[data-word]')?.dataset.word;
      const del = e.target.closest('[data-del]')?.dataset.del;
      if (del) { await deleteAnnotation(del); this.anns = this.anns.filter((x) => x.id !== del); this.paintAnns(); this.renderWords(body); return; }
      const a = id && this.anns.find((x) => x.id === id);
      if (!a) return;
      this.panel?.close();
      this.jumpTo(a);
      setTimeout(() => this.showMeaning(a.text, { top: innerHeight / 2, bottom: innerHeight / 2, left: innerWidth / 2, right: innerWidth / 2 }, { ann: a }), 450);
    };
  }

  // Remember this place before a jump, and offer the way back for a while.
  leave() {
    const btn = $('.r-back', this.el);
    if (!btn || !this.engine) return;
    clearTimeout(this.backT);
    if (btn.hidden || !this.backLoc) {
      const e = this.engine;
      this.backLoc = { ...e.location };
      btn.innerHTML = `${icon('undo')}<span>Back to ${this.doc.kind === 'paged' ? `page ${e.pageLabel.short}` : `${Math.round(e.progress * 100)}%`}</span>`;
    }
    btn.hidden = true;
    setTimeout(() => {
      const now = this.engine?.location, was = this.backLoc;
      if (this.closed || !was) return;
      const same = this.doc.kind === 'paged' ? now.page === was.page : now.chapter === was.chapter && Math.abs(now.frac - was.frac) < 0.002;
      btn.hidden = same;
      if (same) this.backLoc = null;
    }, 500);
    this.backT = setTimeout(() => { btn.hidden = true; this.backLoc = null; }, 25000);
  }
  goBack() {
    const to = this.backLoc;
    clearTimeout(this.backT);
    $('.r-back', this.el).hidden = true;
    this.backLoc = null;
    if (to) this.engine.goTo(to);
  }

  jumpTo(a) {
    if (!a) return;
    this.leave();
    if (this.doc.kind === 'paged') this.engine.goTo({ page: a.page ?? a.parts?.[0]?.page ?? 0 });
    else if (a.start != null) this.engine.goTo({ chapter: a.chapter, offset: a.start });
    else this.engine.goTo({ chapter: a.chapter, frac: a.frac || 0 });
  }

  renderSearch(body) {
    if (!hasText(this.doc)) { body.innerHTML = '<p class="empty-line">These pages are pictures. Choose Get text in the toolbar and read all pages; then you can search them here.</p>'; return; }
    body.innerHTML = `<form class="search-form"><input type="search" placeholder="Find words in this book" value="${esc(this.lastQuery || '')}" enterkeyhint="search" aria-label="Search text"><button class="btn solid sm">Find</button></form><p class="search-status muted small"></p><ul class="results"></ul>`;
    const form = body.querySelector('form');
    const input = form.querySelector('input');
    setTimeout(() => input.focus(), 120);
    const run = async () => {
      const q = input.value.trim();
      this.lastQuery = q;
      this.searchAbort?.abort();
      const ac = (this.searchAbort = new AbortController());
      const ul = body.querySelector('.results');
      const status = body.querySelector('.search-status');
      ul.innerHTML = '';
      if (q.length < 2) { status.textContent = 'Type at least two letters.'; return; }
      status.textContent = 'Searching…';
      let n = 0;
      const results = [];
      await this.engine.search(q, (r) => {
        if (ac.signal.aborted) return;
        results.push(r);
        n++;
        if (n <= 300) ul.insertAdjacentHTML('beforeend', `<li><button data-r="${n - 1}"><span class="res-loc">${esc(r.label)}</span><span>…${esc(r.before)}<mark>${esc(r.match)}</mark>${esc(r.after)}…</span></button></li>`);
        status.textContent = `${n} match${n === 1 ? '' : 'es'} so far…`;
      }, ac.signal);
      if (ac.signal.aborted) return;
      status.textContent = n ? `${n} match${n === 1 ? '' : 'es'} for “${q}”` : `No matches for “${q}”. Check the spelling, or try a shorter word.`;
      ul.onclick = (e) => {
        const i = e.target.closest('[data-r]')?.dataset.r;
        if (i == null) return;
        this.leave();
        this.engine.goTo(results[+i].loc);
        this.panel?.close();
      };
    };
    form.addEventListener('submit', (e) => { e.preventDefault(); run(); });
    if (this.lastQuery) run();
  }

  /* ---------------- settings sheet ---------------- */
  openSettings() {
    this.hidePop();
    const s = state.settings;
    const paged = this.doc?.kind === 'paged';
    const e = this.engine;
    const v = this.book.view || {};
    const seg = (name, cur, opts) => `<div class="seg" data-set="${name}">${opts.map(([val, label]) => `<button data-v="${val}" aria-pressed="${String(cur) === String(val)}">${label}</button>`).join('')}</div>`;
    const body = `
      <div class="set-group">
        <h3>Page colour</h3>
        <div class="themes" data-set="readerTheme">${[['match', 'Match app'], ['paper', 'Paper'], ['sepia', 'Sepia'], ['night', 'Night'], ['black', 'Black']].map(([k, l]) => `<button class="theme-sw t-${k}" data-v="${k}" aria-pressed="${s.readerTheme === k}"><span>Aa</span>${l}</button>`).join('')}</div>
      </div>
      ${!paged ? `
      <div class="set-group">
        <h3>Text</h3>
        <div class="size-row"><button class="icon-btn" data-step="font:-1" aria-label="Smaller text">${icon('minus')}</button><input type="range" min="13" max="34" step="1" value="${s.fontSize}" data-range="fontSize" aria-label="Text size"><button class="icon-btn" data-step="font:1" aria-label="Larger text">${icon('plus')}</button><output>${s.fontSize}px</output></div>
        ${seg('font', s.font, [['literata', 'Literata'], ['grotesk', 'Grotesk'], ['atkinson', 'Easy read'], ['system', 'System']])}
        <label class="lbl">Line spacing</label>
        ${seg('lineHeight', s.lineHeight, [[1.35, 'Tight'], [1.6, 'Normal'], [1.9, 'Loose']])}
        <label class="lbl">Margins</label>
        ${seg('margins', s.margins, [['narrow', 'Narrow'], ['normal', 'Normal'], ['wide', 'Wide']])}
      </div>` : ''}
      <div class="set-group">
        <h3>Layout</h3>
        ${seg('layout', e?.layout || s.pdfMode, [['paged', 'Turn pages'], ['scroll', 'Scroll']])}
        ${paged ? `
          <label class="lbl">Pages on screen</label>
          ${seg('spread', v.spread || s.spread, [['auto', 'Auto'], ['single', 'One'], ['double', 'Two (book)']])}
          <label class="lbl">Fit</label>
          ${seg('fit', e?.fit || 'page', [['page', 'Whole page'], ['width', 'Page width']])}
          <label class="lbl">Reading direction</label>
          ${seg('rtl', !!e?.rtl, [[false, 'Left to right'], [true, 'Right to left (manga)']])}
          ${this.doc.type === 'comic' ? `<label class="switch"><input type="checkbox" data-check="webtoon" ${v.webtoon ? 'checked' : ''}><span>Webtoon mode: one long strip with no gaps</span></label>` : ''}` : ''}
        ${paged ? `<label class="switch"><input type="checkbox" data-check="trim" ${e?.trim ? 'checked' : ''}><span>Trim white margins, so the text is bigger</span></label>` : ''}
        <label class="lbl">Turn pages by themselves</label>
        ${seg('auto', this.autoSec || 0, [[0, 'Off'], [15, '15 s'], [30, '30 s'], [60, '1 min'], [120, '2 min']])}
        <label class="switch"><input type="checkbox" data-check="flip" ${s.flip ? 'checked' : ''}><span>Page-turn animation</span></label>
        <label class="switch"><input type="checkbox" data-check="tapZones" ${s.tapZones ? 'checked' : ''}><span>Tap the left or right edge to turn pages</span></label>
      </div>
      <div class="set-group">
        <h3>Comfort</h3>
        <label class="lbl">Warm light <output data-out="warmth">${s.warmth}%</output></label>
        <input type="range" min="0" max="60" step="1" value="${s.warmth}" data-range="warmth" aria-label="Warm light">
        <label class="lbl">Dim the page <output data-out="dim">${s.dim}%</output></label>
        <input type="range" min="0" max="60" step="1" value="${s.dim}" data-range="dim" aria-label="Dim">
        <label class="lbl">Reading timer</label>
        ${seg('focus', this.focus && !this.focus.rest ? this.focus.min : 0, [[0, 'Off'], [15, '15 min'], [25, '25 min'], [45, '45 min'], [60, '1 h']])}
        <label class="switch"><input type="checkbox" data-check="recap" ${s.recap ? 'checked' : ''}><span>After a day away, show where I was</span></label>
      </div>
      ${hasText(this.doc) ? `
      <div class="set-group">
        <h3>Listen</h3>
        <label class="lbl">Speed <output data-out="ttsRate">${(s.ttsRate || 1).toFixed(1)}×</output></label>
        <input type="range" min="0.6" max="2" step="0.1" value="${s.ttsRate || 1}" data-range="ttsRate" aria-label="Reading speed">
        <button class="btn ghost" data-voices>${icon('speak')}Choose a voice</button>
      </div>
      <div class="set-group">
        <h3>Speed reading</h3>
        <p class="muted small">Words appear one at a time in one spot, at the pace you choose.</p>
        <button class="btn ghost" data-speed>${icon('bolt')}Start from this page</button>
      </div>` : ''}
      <p class="muted small">Shortcuts: arrows or space to turn, B bookmark, H highlight, D draw, T contents, / search, F full screen.</p>`;
    const sh = sheet({ title: 'Reading settings', body, className: 'side' });
    const saveView = (patch) => { this.book.view = { ...(this.book.view || {}), ...patch }; updateBook(this.id, { view: this.book.view }, { silent: true }); };
    sh.body.addEventListener('click', async (ev) => {
      if (ev.target.closest('[data-speed]')) { sh.close(); this.stopSpeaking(); this.setTool(null); setTimeout(() => import('./speed.js').then((m) => { if (!this.closed) m.speedRead(this); }), 260); return; }
      if (ev.target.closest('[data-voices]')) { sh.close(); openVoices(this); return; }
      const btn = ev.target.closest('[data-v]');
      const step = ev.target.closest('[data-step]')?.dataset.step;
      if (step) {
        const size = clamp(state.settings.fontSize + Number(step.split(':')[1]), 13, 34);
        await setSettings({ fontSize: size });
        sh.body.querySelector('[data-range="fontSize"]').value = size;
        sh.body.querySelector('.size-row output').textContent = `${size}px`;
        this.engine.setOptions({ typography: state.settings });
        return;
      }
      if (!btn) return;
      const group = btn.closest('[data-set]');
      const key = group.dataset.set;
      let val = btn.dataset.v;
      if (val === 'true' || val === 'false') val = val === 'true';
      else if (!isNaN(+val) && key === 'lineHeight') val = +val;
      group.querySelectorAll('[data-v]').forEach((b) => b.setAttribute('aria-pressed', b === btn));
      if (key === 'readerTheme') { await setSettings({ readerTheme: val }); this.applyReaderTheme(); }
      else if (['font', 'lineHeight', 'margins'].includes(key)) { await setSettings({ [key]: val }); this.engine.setOptions({ typography: state.settings }); }
      else if (key === 'auto') this.setAutoTurn(+val);
      else if (key === 'focus') { setFocus(this, +val); if (+val) toast(`Reading timer set to ${val === '60' ? 'an hour' : `${val} minutes`}`); }
      else if (key === 'layout') { saveView({ layout: val }); this.engine.setOptions({ layout: val }); }
      else if (key === 'spread') { saveView({ spread: val }); this.engine.setOptions({ spread: val }); }
      else if (key === 'fit') { saveView({ fit: val }); this.engine.setOptions({ fit: val }); }
      else if (key === 'rtl') { await updateBook(this.id, { rtl: val }, { silent: true }); this.engine.setOptions({ rtl: val }); }
    });
    sh.body.addEventListener('input', async (ev) => {
      const r = ev.target.closest('[data-range]');
      if (!r) return;
      const key = r.dataset.range;
      const val = +r.value;
      if (key === 'fontSize') { sh.body.querySelector('.size-row output').textContent = `${val}px`; await setSettings({ fontSize: val }); this.applyFontSoon(); return; }
      const out = sh.body.querySelector(`[data-out="${key}"]`);
      if (out) out.textContent = key === 'ttsRate' ? `${val.toFixed(1)}×` : `${val}%`;
      await setSettings({ [key]: val });
      this.applyReaderTheme();
    });
    sh.body.addEventListener('change', async (ev) => {
      const c = ev.target.closest('[data-check]');
      const sel = ev.target.closest('[data-select]');
      if (sel) { await setSettings({ [sel.dataset.select]: sel.value }); return; }
      if (!c) return;
      const key = c.dataset.check;
      if (key === 'trim') {
        c.disabled = true;
        const found = await this.engine.setTrim(c.checked);
        c.disabled = false;
        saveView({ trim: c.checked, crop: this.engine.crop });
        if (!found) toast('This book has no white margins to trim.');
        return;
      }
      if (key === 'webtoon') {
        saveView({ webtoon: c.checked, layout: c.checked ? 'scroll' : (this.book.view?.layout === 'scroll' ? 'paged' : this.book.view?.layout || 'paged') });
        this.engine.setOptions({ webtoon: c.checked, layout: this.book.view.layout });
        sh.body.querySelectorAll('[data-set="layout"] [data-v]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.v === this.book.view.layout));
        return;
      }
      await setSettings({ [key]: c.checked });
      if (key === 'flip') this.engine.setOptions({ flip: c.checked });
    });
  }

  applyFontSoon = debounce(() => this.engine?.setOptions({ typography: state.settings }), 180);

  /* ---------------- listen ---------------- */
  async speak() {
    if (await canStart()) this.beginListening(); else openVoices(this);
  }

  beginListening() {
    if (this.closed || !this.engine) return;
    this.speaking = true;
    this.renderToolbar();
    this.toggleChrome(true);
    if (this.listener) { this.listener.revoice(); return; }
    this.listener = new Listener(this);
    this.listener.start();
  }

  stopSpeaking() {
    if (!this.speaking && !this.listener) return;
    this.speaking = false;
    this.listener?.destroy();
    this.listener = null;
    if (!this.closed) this.renderToolbar();
  }

  /* ---------------- hands-free page turning ---------------- */
  // Counts from the last page change, so turning a page yourself restarts the wait. Any open panel or menu holds it.
  setAutoTurn(sec) {
    clearInterval(this.autoT);
    this.autoSec = sec;
    this.autoLeft = sec;
    if (!sec) return;
    this.autoT = setInterval(() => {
      const busy = document.visibilityState !== 'visible' || this.speaking || this.speed || this.focus?.rest || this.tool === 'draw' || document.querySelector('.sheet-wrap') || !$('.r-pop', this.el).hidden || this.wordCardOpen() || this.scrubbing;
      if (busy || --this.autoLeft > 0) return;
      this.autoLeft = sec;
      if (this.engine?.atEnd && this.engine.progress >= 0.985) { this.setAutoTurn(0); return; }
      this.next();
    }, 1000);
    toast(`Pages turn every ${sec < 60 ? `${sec} seconds` : sec === 60 ? 'minute' : `${sec / 60} minutes`}. Turn it off in reading settings.`);
  }

  /* ---------------- ruler ---------------- */
  toggleRuler() {
    this.ruler = !this.ruler;
    const r = $('.r-ruler', this.el);
    r.hidden = !this.ruler;
    this.renderToolbar();
    if (!this.ruler) { this.el.removeEventListener('pointermove', this.rulerMove); return; }
    const band = r.querySelector('.r-ruler-band');
    const body = $('.r-body', this.el);
    const set = (y) => {
      const b = body.getBoundingClientRect();
      band.style.transform = `translateY(${clamp(y - b.top - 40, 0, b.height - 80)}px)`;
    };
    set(body.getBoundingClientRect().top + body.clientHeight * 0.4);
    this.rulerMove = (e) => { if (e.pointerType === 'mouse' || e.buttons) set(e.clientY); };
    this.el.addEventListener('pointermove', this.rulerMove);
    toast(isTouch() ? 'Drag on the page to move the ruler.' : 'The ruler follows your pointer.');
  }

  async toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await this.el.requestFullscreen();
    } catch { toast('Full screen is not available here.'); }
  }

  hintOnce() {
    try {
      if (localStorage.getItem('margin-hint')) return;
      localStorage.setItem('margin-hint', '1');
    } catch {}
    toast('Tip: use the arrow keys or click the page edges to turn pages. Select text to highlight.', { duration: 6000 });
  }

  /* ---------------- close ---------------- */
  async close(silent = false) {
    if (this.closed) return;
    this.closed = true;
    this.stopSpeaking();
    this.speed?.close();
    this.thumbIO?.disconnect();
    clearTimeout(this.backT);
    stopAmbient(1.2);
    clearInterval(this.clock);
    clearInterval(this.autoT);
    clearInterval(this.focusT);
    this.ocrJob?.stop();
    this.flushClock?.();
    this.saveProgress.flush?.(this.engine?.location, this.engine?.progress ?? this.book.progress);
    document.removeEventListener('keydown', this.onKey);
    document.removeEventListener('fullscreenchange', this.onFs);
    document.removeEventListener('selectionchange', this.onSelChange);
    document.removeEventListener('visibilitychange', this.onVis);
    this.unsub.forEach((u) => u());
    this.together?.leave();
    try { await this.wake?.release(); } catch {}
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    this.engine?.destroy();
    this.doc?.destroy?.();
    active = null;
    this.root.innerHTML = '';
    if (!silent) this.onExit?.();
  }
}

const pageChips = (pages) => `<div class="chips"><button class="chip${pages ? '' : ' on'}" data-cview="chapters">Chapters</button><button class="chip${pages ? ' on' : ''}" data-cview="pages">Pages</button></div>`;

// A one-line meaning for lists: the translation, else the first definition.
function gloss(entry) {
  if (!entry || entry.missing) return '';
  const tr = entry.translation?.words?.slice(0, 2).join(', ');
  const d = entry.meanings?.[0]?.defs?.[0]?.d || '';
  return (tr ? tr + (d ? ' · ' : '') : '') + (d.length > 90 ? d.slice(0, 88) + '…' : d);
}

function exportMarkdown(book, anns, label) {
  const lines = [`# ${book.title}`, book.author ? `_${book.author}_` : '', '', `Notes from Margin · ${new Date().toLocaleDateString()}`, ''];
  const words = anns.filter((a) => a.type === 'word');
  anns = anns.filter((a) => a.type !== 'word' && a.type !== 'ink');
  for (const a of anns) {
    if (a.type === 'highlight') lines.push(`> ${a.text}`, '', `— ${label(a)}${a.note ? `\n\n${a.note}` : ''}`, '');
    else if (a.type === 'pin') lines.push(`- Pin, ${label(a)}: ${a.note || '(no note)'}`, '');
    else lines.push(`- Bookmark, ${label(a)}`, '');
  }
  if (words.length) lines.push('## Words I looked up', '', ...words.map((w) => `- **${w.text}**${w.gloss ? `: ${w.gloss}` : ''}`), '');
  return lines.filter((l, i, arr) => !(l === '' && arr[i - 1] === '')).join('\n');
}

export const _test = { uid };
