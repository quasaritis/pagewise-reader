// Practise the words you looked up. A word you know comes back after a longer gap; one you missed comes back tomorrow.
import { esc, dayKey, h } from './util.js';
import { icon } from './icons.js';
import { sheet, toast } from './ui.js';
import { state, allAnnotations, saveAnnotation, emit } from './store.js';
import { sentenceAround, sayWord, cachedMeaning, lookup } from './dict.js';

const GAPS = [1, 3, 7, 14, 30, 60]; // days
const ROUND = 15;
const addDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return dayKey(d); };
export const isDue = (a) => !a.srs || a.srs.due <= dayKey();

// One card per word, even when it was looked up in several books.
export async function wordCards(bookId = '') {
  const map = new Map();
  for (const a of (await allAnnotations()).filter((x) => x.type === 'word' && x.text && (!bookId || x.bookId === bookId))) {
    const k = a.text.toLowerCase();
    const c = map.get(k);
    if (c) { c.all.push(a); if (!c.a.gloss && a.gloss) c.a = a; } else map.set(k, { a, all: [a] });
  }
  const cards = [...map.values()].map((c) => ({ ...c, due: c.all.every(isDue), box: Math.max(...c.all.map((x) => x.srs?.box || 0)) }));
  return { cards, due: cards.filter((c) => c.due), known: cards.filter((c) => c.box >= 4).length };
}

export async function practise(bookId = '', onDone) {
  const { cards, due } = await wordCards(bookId);
  if (!cards.length) { toast('Look up a few words while reading first.'); return; }
  const early = !due.length;
  // Oldest due first; new words in the order they were met.
  const deck = (early ? cards : due).sort((x, y) => (x.a.srs?.due || '9').localeCompare(y.a.srs?.due || '9') || x.a.createdAt - y.a.createdAt).slice(0, ROUND);
  const total = deck.length;
  let cur = null, open = false, right = 0, done = 0;
  const s = sheet({ title: 'Word practice', className: 'practice', onClose: () => { removeEventListener('keydown', key, true); setTimeout(() => { emit('annotations', {}); onDone?.(); }, 320); } });

  const gloss = async (a) => {
    if (a.gloss) return a.gloss;
    const lang = state.settings.meaningLang || 'hi';
    const e = (await cachedMeaning(a.text, lang).catch(() => null)) || (await lookup(a.text, { lang }).catch(() => null));
    const tr = e?.translation?.words?.slice(0, 2).join(', ');
    return [tr, e?.meanings?.[0]?.defs?.[0]?.d].filter(Boolean).join(' · ');
  };
  const draw = () => {
    if (!deck.length) return end();
    cur = deck[0]; open = false;
    const a = cur.a;
    const line = a.context ? sentenceAround(a.context, 0, a.text) : null;
    const book = state.books.find((b) => b.id === a.bookId)?.title;
    s.body.innerHTML = `
      <div class="bar"><i style="transform:scaleX(${done / total})"></i></div>
      <div class="pr-card">
        <p class="pr-word">${esc(a.text)}<button class="icon-btn sm" data-pr="say" aria-label="Hear ${esc(a.text)}">${icon('speak')}</button></p>
        ${line ? `<p class="pr-line">${esc(line.before)}<span class="hlq c-yellow">${esc(line.word)}</span>${esc(line.after)}</p>` : ''}
        ${book ? `<p class="small muted">${esc(book)}</p>` : ''}
        <p class="pr-mean" hidden></p>
      </div>
      <div class="pr-acts"><button class="btn solid block" data-pr="show">Show meaning</button></div>`;
    s.body.querySelector('[data-pr="show"]').focus({ preventScroll: true });
  };
  const show = async () => {
    if (open) return;
    open = true;
    const mine = cur;
    s.body.querySelector('.pr-acts').innerHTML = '<button class="btn ghost" data-pr="no">Not yet</button><button class="btn marker" data-pr="yes">I knew it</button>';
    const m = s.body.querySelector('.pr-mean');
    m.hidden = false;
    m.textContent = 'Looking it up';
    const g = await gloss(mine.a);
    if (mine !== cur || !open) return;
    m.textContent = g || 'No meaning saved for this word. Look it up again in the book while online.';
  };
  const answer = async (ok) => {
    if (!open) return;
    const c = deck.shift();
    open = false;
    if (ok) {
      done++;
      // A word missed earlier this round is only seen again, not promoted.
      if (!c.missed) right++;
      if (!early || c.missed) {
        const box = c.missed ? 0 : Math.min(c.box + 1, GAPS.length);
        const due = addDays(c.missed ? 1 : GAPS[box - 1]);
        for (const a of c.all) await saveAnnotation({ ...a, srs: { box, due } });
      }
    } else { c.missed = true; deck.splice(Math.min(3, deck.length), 0, c); }
    draw();
  };
  const end = async () => {
    cur = null;
    const next = await wordCards(bookId);
    const more = next.due.length;
    s.body.innerHTML = `<div class="pr-end"><p class="pr-score">${right} of ${total}</p><p>${right === total ? 'You knew every word.' : 'known first time. The ones you missed come back tomorrow.'}</p></div>
      <div class="row-end">${more ? `<button class="btn ghost" data-pr="more">${more} more to practise</button>` : ''}<button class="btn solid" data-pr="close">Done</button></div>`;
  };
  s.body.addEventListener('click', (e) => {
    const a = e.target.closest('[data-pr]')?.dataset.pr;
    if (a === 'say') sayWord({ word: cur.a.text, native: /[\u0900-\u097f]/.test(cur.a.text) ? 'hi' : 'en' });
    if (a === 'show') show();
    if (a === 'yes') answer(true);
    if (a === 'no') answer(false);
    if (a === 'close') s.close();
    if (a === 'more') { s.close(); setTimeout(() => practise(bookId, onDone), 400); }
  });
  // Space or Enter shows the meaning; 1 and 2 answer. Caught first so the reader behind does not turn pages.
  function key(e) {
    if (!cur || !['1', '2', ' '].includes(e.key)) return;
    e.preventDefault(); e.stopPropagation();
    if (e.key === ' ') { if (!open) show(); } else if (open) answer(e.key === '2');
  }
  addEventListener('keydown', key, true);
  draw();
}

export function practicePanel({ cards, due, known }) {
  if (!cards.length) return '';
  return `<section class="panel split"><div><h2>${due.length ? `${due.length} ${due.length === 1 ? 'word' : 'words'} to practise` : 'Words are up to date'}</h2>
    <p class="muted">${cards.length} looked up while reading${known ? `, ${known} known well` : ''}. ${due.length ? 'A round takes a minute or two.' : 'The next ones come back in a few days.'}</p></div>
    <button class="btn ${due.length ? 'marker' : 'ghost'}" data-practise>${icon('cards')}${due.length ? 'Practise' : 'Practise anyway'}</button></section>`;
}
