// Finish a book by a date: the plan says how far to read today, and re-divides what is left every morning.
import { dayKey, parseDay, fmtDuration, esc, h } from './util.js';
import { icon } from './icons.js';
import { sheet, toast } from './ui.js';
import { getBook, updateBook } from './store.js';

const DAY = 864e5;
const daysUntil = (key) => Math.round((parseDay(key) - parseDay(dayKey())) / DAY);
export const niceDate = (key) => parseDay(key).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'long' });

// Today's share starts from where the day began, so reading ahead shows as done instead of moving the target.
export async function rollPlan(b) {
  if (!b?.plan || b.plan.day === dayKey()) return;
  await updateBook(b.id, { plan: { ...b.plan, day: dayKey(), from: b.progress || 0, told: false } }, { silent: true });
}

export function planFor(b) {
  if (!b?.plan || b.status === 'finished') return null;
  const today = b.plan.day === dayKey();
  const from = today ? b.plan.from : b.progress || 0;
  const left = daysUntil(b.plan.by) + 1; // today counts
  if (left < 1) return { late: true, by: b.plan.by, short: 'Your finish date has passed', until: 'Pick a new one', text: `You planned to finish by ${niceDate(b.plan.by)}. Pick a new date to carry on.` };
  const target = Math.min(1, from + (1 - from) / left);
  const p = b.progress || 0;
  const done = p >= target - 0.0005;
  const more = target - p;
  let how, short;
  if (b.pages) {
    const to = Math.min(b.pages, Math.ceil(target * b.pages));
    const n = Math.max(1, Math.ceil(more * b.pages));
    how = `Read to page ${to} today, ${n} ${n === 1 ? 'page' : 'pages'} from here`;
    short = `${n} more ${n === 1 ? 'page' : 'pages'} today, to page ${to}`;
  } else {
    const pace = b.readSeconds > 300 && p > 0.03 ? b.readSeconds / p : 0;
    how = `Read to ${Math.max(1, Math.round(target * 100))}% today${pace ? `, about ${fmtDuration(Math.max(60, more * pace))}` : ''}`;
    short = how;
  }
  const after = left - 1;
  const day = parseDay(b.plan.by).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  return { done, target, left, by: b.plan.by, short: done ? 'Today’s part is done' : short, until: `Finish by ${day}`,
    text: done ? `Today’s part is done. ${after > 1 ? `${after} more days` : after === 1 ? 'One more day' : 'That was the last one'} in your plan.` : `${how}, to finish by ${niceDate(b.plan.by)}.` };
}

// Called as the page moves: true once a day, when today's part is reached.
export function planReached(b, p) {
  const plan = planFor(b);
  if (!plan || plan.late || b.plan.told || p < plan.target - 0.0005 || b.plan.from >= plan.target) return false;
  b.plan.told = true;
  updateBook(b.id, { plan: { ...b.plan } }, { silent: true });
  return true;
}

export function planSheet(id, done) {
  const b = getBook(id);
  if (!b) return;
  const inDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return dayKey(d); };
  let by = b.plan && daysUntil(b.plan.by) >= 0 ? b.plan.by : inDays(13);
  const quick = [[6, 'In a week'], [13, 'In two weeks'], [29, 'In a month']];
  const s = sheet({ title: 'Finish by a date', body: `
    <p class="plan-say"></p>
    <div class="chips">${quick.map(([n, l]) => `<button class="chip" data-in="${n}">${l}</button>`).join('')}</div>
    <label class="field"><span>Finish “${esc(b.title)}” by</span><input type="date" min="${dayKey()}" value="${by}"></label>
    <div class="row-end">${b.plan ? '<button class="btn ghost" data-p="off">Remove plan</button>' : ''}<button class="btn solid" data-p="save">${icon('check')}Save plan</button></div>` });
  const input = s.body.querySelector('input');
  const say = () => {
    const n = daysUntil(by) + 1, rest = 1 - (b.progress || 0);
    s.body.querySelectorAll('[data-in]').forEach((c) => c.classList.toggle('on', inDays(+c.dataset.in) === by));
    const share = rest / n, pages = Math.max(1, Math.ceil(share * (b.pages || 0)));
    const pace = b.readSeconds > 300 && b.progress > 0.03 ? b.readSeconds / b.progress : 0;
    s.body.querySelector('.plan-say').innerHTML = `<strong>${b.pages ? `${pages} ${pages === 1 ? 'page' : 'pages'} a day` : `${Math.max(1, Math.round(share * 100))}% a day`}</strong><span>${pace ? `About ${fmtDuration(Math.max(60, share * pace))} a day at your pace, for` : 'For'} ${n} ${n === 1 ? 'day' : 'days'}. Miss a day and the rest is shared out again.</span>`;
  };
  say();
  input.addEventListener('input', () => { if (input.value && daysUntil(input.value) >= 0) { by = input.value; say(); } });
  s.body.addEventListener('click', async (e) => {
    const n = e.target.closest('[data-in]')?.dataset.in;
    if (n) { by = inDays(+n); input.value = by; say(); return; }
    const p = e.target.closest('[data-p]')?.dataset.p;
    if (!p) return;
    if (p === 'save') {
      if (!input.value || daysUntil(input.value) < 0) { toast('Pick today or a later date.'); return; }
      await updateBook(id, { plan: { by, day: dayKey(), from: b.progress || 0, told: false } });
      toast(`Plan set. Finish by ${niceDate(by)}.`);
    } else { await updateBook(id, { plan: null }); toast('Plan removed'); }
    s.close();
    done?.();
  });
}
