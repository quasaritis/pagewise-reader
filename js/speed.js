// Speed reading: one word at a time in one spot, so the eyes stay still.
import { esc, h, clamp } from './util.js';
import { icon } from './icons.js';
import { toast, trackOverlay } from './ui.js';
import { state, setSettings } from './store.js';

const BLOCK = 'p,h1,h2,h3,h4,h5,h6,li,blockquote,dd,dt,td,th,pre,figcaption,div,section';

// Words with their place in the text, counted the way the reader counts offsets.
function split(html) {
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
  const walk = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const out = [];
  let off = 0;
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const block = n.parentElement.closest(BLOCK);
    for (const m of n.data.matchAll(/\S+/g)) {
      const last = out[out.length - 1];
      if (m.index === 0 && last && last.block === block && last.end === off) { last.w += m[0]; last.end += m[0].length; } // <em>un</em>real
      else out.push({ w: m[0], at: off + m.index, end: off + m.index + m[0].length, block, first: last?.block !== block });
    }
    off += n.length;
  }
  return out;
}

// The letter the eye rests on, a little left of the middle. Only for scripts whose letters stand alone.
function pivot(w) {
  if (!/^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{N}\p{P}\p{S}]+$/u.test(w)) return null;
  const lead = w.match(/^[^\p{L}\p{N}]*/u)[0].length;
  const core = w.slice(lead).replace(/[^\p{L}\p{N}]+$/u, '').length;
  return core ? lead + Math.min(4, Math.floor((core + 1) / 4)) : null;
}

export async function speedRead(r) {
  const e = r.engine;
  const flow = r.doc.kind === 'reflow';
  const parts = flow ? r.doc.chapters.length : e.count;
  const words = async (i) => (flow ? split(r.doc.chapters[i].html) : [...(await r.doc.text(i)).matchAll(/\S+/g)].map((m) => ({ w: m[0], at: m.index })));
  let part = flow ? e.chapter : e.visiblePages()[0];
  let list = await words(part);
  let i = 0;
  if (flow) {
    const first = e.visibleTextNodes()[0];
    if (first) {
      const pre = document.createRange();
      pre.setStart(e.content, 0);
      pre.setEnd(first, 0);
      const box = e.view.getBoundingClientRect();
      // The first text on screen may have begun a page earlier: start at the first word that is really visible.
      const base = e.lenOf(pre), one = document.createRange();
      let at = 0;
      for (const m of first.data.matchAll(/\S+/g)) {
        one.setStart(first, m.index); one.setEnd(first, m.index + 1);
        const b = one.getBoundingClientRect();
        if (b.left >= box.left - 1 && b.top >= box.top - 1) { at = m.index; break; }
      }
      i = Math.max(0, list.findIndex((x) => x.at >= base + at));
    }
  }
  // Pictures-only pages have no words: look ahead for some.
  const fill = async (dir) => {
    while (!list.length || i >= list.length || i < 0) {
      const to = part + dir;
      if (to < 0 || to >= parts) { i = clamp(i, 0, Math.max(0, list.length - 1)); return false; }
      const l = await words(to);
      part = to;
      list = l;
      i = dir > 0 ? 0 : list.length - 1;
    }
    return true;
  };
  if (!(await fill(1)) || !list.length) { toast('There is no text to read from here on.'); return; }

  const el = h(`<section class="speed" role="dialog" aria-label="Speed reading" tabindex="-1">
    <header><strong>${esc(r.book.title)}</strong><button class="icon-btn" data-sp="close" aria-label="Back to the page">${icon('close')}</button></header>
    <div class="sp-stage" data-sp="toggle"><p class="sp-word"></p><p class="sp-line"></p></div>
    <footer>
      <div class="sp-keys">
        <button class="icon-btn" data-sp="back" aria-label="Back one sentence">${icon('skipBack')}</button>
        <button class="btn solid sp-play" data-sp="toggle"></button>
        <button class="icon-btn" data-sp="fwd" aria-label="Forward one sentence">${icon('skipFwd')}</button>
      </div>
      <label class="sp-rate"><span></span><input type="range" min="100" max="800" step="25" value="${state.settings.speedWpm}" aria-label="Words a minute"></label>
    </footer>
  </section>`);
  r.el.appendChild(el);
  const word = el.querySelector('.sp-word'), line = el.querySelector('.sp-line'), rate = el.querySelector('.sp-rate span'), play = el.querySelector('.sp-play');
  let playing = false, timer = 0, closed = false, stepping = false;
  const ends = (w) => /[.!?।]["'”’)\]]*$/.test(w);
  const showRate = () => { rate.textContent = `${state.settings.speedWpm} words a minute`; };

  const show = () => {
    const w = list[i].w, k = pivot(w);
    word.style.fontSize = w.length > 11 ? `${Math.max(0.45, 11 / w.length)}em` : '';
    word.innerHTML = k == null ? `<b class="whole">${esc(w)}</b>` : `<span>${esc(w.slice(0, k))}</span><mark>${esc(w[k])}</mark><span>${esc(w.slice(k + 1))}</span>`;
    if (playing) return;
    let a = i, b = i;
    while (a > 0 && i - a < 24 && !ends(list[a - 1].w) && !list[a].first) a--;
    while (b < list.length - 1 && b - i < 24 && !ends(list[b].w) && !list[b + 1].first) b++;
    line.innerHTML = list.slice(a, b + 1).map((x, n) => (a + n === i ? `<mark>${esc(x.w)}</mark>` : esc(x.w))).join(' ');
  };
  const wait = () => {
    const { w } = list[i];
    const f = (w.length > 12 ? 1.5 : w.length > 8 ? 1.2 : 1) + (ends(w) ? 1.1 : /[,;:]$/.test(w) ? 0.5 : 0) + (list[i + 1]?.first ? 0.7 : 0);
    return (60000 / state.settings.speedWpm) * 0.85 * f;
  };
  const tick = async () => {
    i++;
    if (i >= list.length && !(await fill(1))) { set(false); toast('That is the end of the book.'); return; }
    if (closed || !playing) return;
    r.touch();
    show();
    timer = setTimeout(tick, wait());
  };
  const set = (v) => {
    playing = v;
    clearTimeout(timer);
    el.classList.toggle('playing', v);
    play.innerHTML = `${icon(v ? 'pause' : 'play')}${v ? 'Pause' : 'Read'}`;
    show();
    if (v) timer = setTimeout(tick, wait());
  };
  const sentence = async (d) => {
    if (stepping) return;
    stepping = true;
    if (d > 0) { while (i < list.length && !ends(list[i].w)) i++; i++; await fill(1); }
    else {
      i -= 2;
      if (i < 0) await fill(-1);
      while (i > 0 && !ends(list[i - 1].w) && !list[i].first) i--;
    }
    stepping = false;
    if (!closed) set(playing);
  };
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    release();
    el.remove();
    r.speed = null;
    if (!r.closed) e.goTo(flow ? { chapter: part, offset: list[i].at } : { page: part });
  };
  const release = trackOverlay(close);
  el.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const a = ev.target.closest('[data-sp]')?.dataset.sp;
    if (a === 'close') close();
    if (a === 'toggle') set(!playing);
    if (a === 'back') sentence(-1);
    if (a === 'fwd') sentence(1);
  });
  el.querySelector('input').addEventListener('input', (ev) => { setSettings({ speedWpm: +ev.target.value }); showRate(); });
  r.speed = {
    close, get at() { return { part, i, word: list[i].w, playing }; },
    key(ev) {
      const f = { ' ': () => set(!playing), ArrowLeft: () => sentence(-1), ArrowRight: () => sentence(1), Escape: close }[ev.key];
      if (!f || (ev.target.type === 'range' && ev.key.startsWith('Arrow'))) return;
      ev.preventDefault();
      f();
    },
  };
  showRate();
  set(false);
  el.focus({ preventScroll: true });
  timer = setTimeout(() => { if (!closed && !playing) set(true); }, 900);
}
