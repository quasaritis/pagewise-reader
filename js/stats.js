// Reading stats: today against the goal, streak, the week, a 16-week calendar, finished books and saved quotes.
import { esc, dayKey, parseDay, fmtDuration, fmtAgo } from './util.js';
import { icon } from './icons.js';
import { state, readingLog, allAnnotations, setSettings } from './store.js';
import { coverHTML } from './library.js';
import { wordCards, practicePanel, practise } from './practice.js';
import { yearInfo, yearSheet, thisYear } from './share.js';

export async function streakInfo() {
  const log = await readingLog();
  const byDay = new Map(log.map((l) => [l.day, l]));
  const goal = state.settings.goalMinutes * 60;
  const today = byDay.get(dayKey())?.seconds || 0;
  // A day counts toward the streak once anything was read; today does not break it until it is over.
  let streak = 0;
  const d = new Date();
  if (!(byDay.get(dayKey(d))?.seconds > 0)) d.setDate(d.getDate() - 1);
  while (byDay.get(dayKey(d))?.seconds > 0) { streak++; d.setDate(d.getDate() - 1); }
  return { log, byDay, goal, today, streak };
}

export async function renderStats(root, nav) {
  const { log, byDay, goal, today, streak } = await streakInfo();
  const anns = await allAnnotations();
  const books = state.books;
  const totalSec = log.reduce((s, l) => s + (l.seconds || 0), 0);
  const totalPages = log.reduce((s, l) => s + (l.pages || 0), 0);
  const finished = books.filter((b) => b.status === 'finished').sort((a, b) => (b.finishedAt || 0) - (a.finishedAt || 0));
  const highlights = anns.filter((a) => a.type === 'highlight');

  // Best streak ever.
  const days = log.filter((l) => l.seconds > 0).map((l) => l.day).sort();
  let best = 0, run = 0, prev = null;
  for (const k of days) {
    const t = parseDay(k).getTime();
    run = prev != null && Math.round((t - prev) / 864e5) === 1 ? run + 1 : 1;
    best = Math.max(best, run);
    prev = t;
  }

  // This week, Monday first.
  const now = new Date();
  const monday = new Date(now);
  monday.setDate(now.getDate() - ((now.getDay() + 6) % 7));
  const week = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    const k = dayKey(d);
    return { k, label: d.toLocaleDateString(undefined, { weekday: 'narrow' }), sec: byDay.get(k)?.seconds || 0, today: k === dayKey(now), future: d > now };
  });
  const weekMax = Math.max(goal, ...week.map((w) => w.sec));
  const weekTotal = week.reduce((s, w) => s + w.sec, 0);

  // Calendar: 16 weeks ending this week.
  const start = new Date(monday);
  start.setDate(monday.getDate() - 7 * 15);
  const cells = [];
  for (let i = 0; i < 16 * 7; i++) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    const sec = byDay.get(dayKey(d))?.seconds || 0;
    const lvl = d > now ? 'fut' : !sec ? '' : sec < goal * 0.34 ? 'l1' : sec < goal * 0.67 ? 'l2' : sec < goal * 1.5 ? 'l3' : 'l4';
    cells.push(`<i class="${lvl}" title="${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}: ${sec ? fmtDuration(sec) : 'no reading'}"></i>`);
  }

  const quotes = highlights.filter((a) => a.text).sort((a, b) => b.createdAt - a.createdAt).slice(0, 6);
  const titleOf = (id) => books.find((b) => b.id === id)?.title || 'A removed book';
  const pct = Math.min(1, today / goal);
  const left = Math.max(0, goal - today);

  const words = await wordCards();
  const yr = thisYear();
  const y = await yearInfo(yr);
  const last = log.some((l) => l.day.startsWith(`${yr - 1}-`) && l.seconds > 0);
  const yg = state.settings.yearGoal || 0;
  const read = y.finished.length;

  root.innerHTML = `<div class="screen">
    <div class="screen-head"><div><h1>Reading</h1><p>Time is counted only while a book is open and you are actually reading.</p></div></div>
    <div class="stats-top">
      <section class="today">
        <h2>${fmtDuration(today) || '0 min'}<small>${today >= goal ? 'Goal met today. Anything more is a bonus.' : `read today. ${fmtDuration(left)} to your ${state.settings.goalMinutes}-minute goal.`}</small></h2>
        <div>
          <div class="bar"><i style="transform:scaleX(${pct})"></i></div>
          <div class="today-row" style="margin-top:12px"><span>Daily goal</span>
            <span class="seg" style="margin:0;padding:2px;background:rgba(20,21,25,.08)">${[10, 20, 30, 60].map((m) => `<button data-goal="${m}" aria-pressed="${state.settings.goalMinutes === m}" style="min-height:32px">${m} min</button>`).join('')}</span>
          </div>
        </div>
      </section>
      <section class="streak">
        <strong>${icon('flame')}${streak}</strong>
        <span>${streak === 1 ? 'day in a row' : 'days in a row'}${best > streak ? `. Your best is ${best}.` : streak ? '. Your best yet.' : '. Read a page today to start one.'}</span>
        <div class="week" aria-label="This week">${week.map((w) => `<div class="${w.today ? 'today-col' : ''}"><i class="${w.sec >= goal ? 'hit' : ''}" style="height:${w.future ? 0 : Math.max(4, (w.sec / weekMax) * 92)}px" title="${fmtDuration(w.sec)}"></i>${w.label}</div>`).join('')}</div>
        <span class="small muted">${fmtDuration(weekTotal) || 'Nothing'} this week</span>
      </section>
    </div>
    <div class="totals">
      <div><strong>${fmtDuration(totalSec) || '0 min'}</strong><span>Total reading time</span></div>
      <div><strong>${finished.length}</strong><span>${finished.length === 1 ? 'Book finished' : 'Books finished'}</span></div>
      <div><strong>${totalPages.toLocaleString()}</strong><span>Pages turned</span></div>
      <div><strong>${highlights.length}</strong><span>${highlights.length === 1 ? 'Highlight' : 'Highlights'}</span></div>
    </div>
    <section class="panel split">
      <div><h2>${yg ? `${read} of ${yg} books in ${yr}` : `${read} ${read === 1 ? 'book' : 'books'} finished in ${yr}`}</h2>
        ${yg ? `<div class="bar"><i style="transform:scaleX(${Math.min(1, read / yg)})"></i></div>` : '<p class="muted">Set how many books you want to finish this year.</p>'}
        <div class="year-goal"><span>Goal for the year</span><button class="icon-btn sm" data-yg="-1" aria-label="One less" ${yg ? '' : 'disabled'}>${icon('minus')}</button><strong>${yg || 'None'}</strong><button class="icon-btn sm" data-yg="1" aria-label="One more">${icon('plus')}</button></div></div>
      <div class="split-acts">${y.seconds ? `<button class="btn solid" data-year="${yr}">${icon('sparkle')}See your ${yr} in books</button>` : ''}${last ? `<button class="btn ghost" data-year="${yr - 1}">Your ${yr - 1}</button>` : ''}</div>
    </section>
    ${practicePanel(words)}
    <section class="panel">
      <h2>Last 16 weeks</h2>
      <div class="heat">${cells.join('')}</div>
      <div class="heat-legend">Less <i></i><i class="l1"></i><i class="l2"></i><i class="l3"></i><i class="l4"></i> More</div>
    </section>
    ${quotes.length ? `<section class="panel"><div class="panel-head"><h2>Recent highlights</h2><a class="btn ghost sm" href="#highlights">See all ${highlights.length}</a></div><div class="quotes">${quotes.map((q) => `<button class="quote" data-open="${q.bookId}" data-ann="${q.id}"><span><span class="hlq c-${q.color || 'yellow'}">${esc(q.text.length > 260 ? q.text.slice(0, 260) + '…' : q.text)}</span></span>${q.note ? `<span style="font-family:var(--f-ui);font-size:14.5px">${esc(q.note)}</span>` : ''}<small>${esc(titleOf(q.bookId))} · ${fmtAgo(q.createdAt)}</small></button>`).join('')}</div></section>` : ''}
    <section class="panel">
      <h2>Finished</h2>
      ${finished.length ? `<div class="finished-list">${(await Promise.all(finished.slice(0, 30).map(async (b) => `<button data-open="${b.id}">${await coverHTML(b, true)}<span><strong>${esc(b.title)}</strong><br><span class="small muted">${esc(b.author || '')}</span></span><span class="when">${b.finishedAt ? new Date(b.finishedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : ''}</span></button>`))).join('')}</div>` : '<p class="muted">The books you finish will be kept here, with the date you closed them.</p>'}
    </section>
  </div>`;

  root.firstElementChild.addEventListener('click', async (e) => {
    const g = e.target.closest('[data-goal]')?.dataset.goal;
    if (g) { await setSettings({ goalMinutes: Number(g) }); renderStats(root, nav); return; }
    const step = e.target.closest('[data-yg]')?.dataset.yg;
    if (step) {
      // The first tap starts from a book a month.
      const next = yg || step < 0 ? Math.max(0, yg + Number(step)) : Math.max(12, read + 1);
      await setSettings({ yearGoal: next }); renderStats(root, nav); return;
    }
    const year = e.target.closest('[data-year]')?.dataset.year;
    if (year) { yearSheet(+year); return; }
    if (e.target.closest('[data-practise]')) { practise(); return; }
    const open = e.target.closest('[data-open]');
    if (open && state.books.some((b) => b.id === open.dataset.open)) nav('read', open.dataset.open, open.dataset.ann);
  });
}
