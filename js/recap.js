// Back after a day or more: the lines just before this page and the last things you marked.
import { h, esc, fmtAgo } from './util.js';
import { icon } from './icons.js';

const AWAY = 20 * 3600e3;

export async function recap(r, last) {
  const p = r.engine.progress;
  if (!last || Date.now() - last < AWAY || r.together || p < 0.01 || r.book.status === 'finished') return;
  let before = '';
  try { before = await textBefore(r); } catch {}
  const loc = r.engine.location;
  const passed = (a) => (r.doc.kind === 'paged' ? (a.page ?? a.parts?.[0]?.page) <= loc.page : a.chapter < loc.chapter || (a.chapter === loc.chapter && a.frac <= loc.frac));
  const marks = r.anns.filter((a) => a.type === 'highlight' && a.text && passed(a)).slice(-2);
  if ((!before && !marks.length) || r.closed) return;
  const cut = (t, n) => (t.length > n ? `${t.slice(0, n).replace(/\s+\S*$/, '')}…` : t);
  const el = h(`<aside class="r-recap" role="dialog" aria-label="Where you were">
    <header><h3>Last read ${esc(fmtAgo(last).replace('Yesterday', 'yesterday'))}</h3><button class="icon-btn sm" data-rc="ok" aria-label="Close">${icon('close')}</button></header>
    ${before ? `<p class="rc-label">Just before this page</p><p class="rc-text">${esc(before)}</p>` : ''}
    ${marks.length ? `<p class="rc-label">You marked</p>${marks.map((a) => `<p class="rc-text"><span class="hlq c-${esc(a.color)}">${esc(cut(a.text, 150))}</span></p>`).join('')}` : ''}
    <div class="row-end"><button class="btn ghost sm" data-rc="back">Go back a page</button><button class="btn solid sm" data-rc="ok">Keep reading</button></div>
  </aside>`);
  r.el.querySelector('.r-body').appendChild(el);
  r.recapEl = el;
  r.recapAt = r.engine.progress;
  el.addEventListener('pointerdown', (e) => e.stopPropagation());
  el.addEventListener('click', (e) => {
    e.stopPropagation();
    const a = e.target.closest('[data-rc]')?.dataset.rc;
    if (!a) return;
    r.hideRecap();
    if (a === 'back') r.prev();
  });
}

async function textBefore(r) {
  const e = r.engine;
  let t = '';
  if (r.doc.kind === 'paged') {
    const i = e.visiblePages()[0];
    if (i > 0) t = await r.doc.text(i - 1);
  } else {
    const first = e.visibleTextNodes()[0];
    if (first) {
      const pre = document.createRange();
      pre.setStart(e.content, 0);
      pre.setEnd(first, 0);
      const box = e.view.getBoundingClientRect(), one = document.createRange();
      // A paragraph that began on the page before: take the part that is no longer on screen.
      for (const m of first.data.matchAll(/\S+/g)) {
        one.setStart(first, m.index); one.setEnd(first, m.index + 1);
        const b = one.getBoundingClientRect();
        if (b.left >= box.left - 1 && b.top >= box.top - 1) { pre.setEnd(first, m.index); break; }
      }
      t = pre.toString();
    }
    if (t.trim().length < 40 && e.chapter > 0) t = new DOMParser().parseFromString(r.doc.chapters[e.chapter - 1].html, 'text/html').body.textContent;
  }
  t = t.replace(/\s+/g, ' ').trim();
  if (t.length <= 300) return t;
  const tail = t.slice(-300), at = tail.search(/[.!?।]["'”’)]*\s/);
  return at >= 0 && at < 170 ? tail.slice(at).replace(/^\S+\s/, '') : `…${tail.replace(/^\S*\s/, '')}`;
}
