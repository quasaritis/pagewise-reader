// A reading timer: counts only while the book is on screen, then offers a short break.
import { $ } from './util.js';
import { icon } from './icons.js';
import { sheet, toast } from './ui.js';

export function setFocus(r, min, rest = false) {
  clearInterval(r.focusT);
  const chip = $('.r-focus', r.el);
  r.focus = min ? { min, rest } : null;
  chip.hidden = !min;
  if (!min) return;
  let left = min * 60;
  const end = Date.now() + left * 1000, pages = r.session.pages;
  const draw = () => { chip.innerHTML = `${icon('clock')}${rest ? 'Break ' : ''}${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`; };
  draw();
  r.focusT = setInterval(() => {
    if (rest) left = Math.max(0, Math.round((end - Date.now()) / 1000));
    else if (document.visibilityState === 'visible') left--;
    draw();
    if (left > 0) return;
    setFocus(r, 0);
    navigator.vibrate?.([120, 80, 120]);
    if (rest) { toast('Break over. Ready for more?', { action: 'Start again', duration: 12000, onAction: () => { if (!r.closed) setFocus(r, 25); } }); return; }
    const n = r.session.pages - pages;
    const s = sheet({ title: `${min} minutes of reading done`, body: `<p>${n > 1 ? `You turned ${n} pages without leaving the book.` : 'You stayed with the book the whole time.'} Look at something far away for a moment before you go on.</p>
      <div class="row-end"><button class="btn ghost" data-f="0">Just keep reading</button><button class="btn ghost" data-f="5">Take 5 minutes</button><button class="btn solid" data-f="${min}">Read ${min} more</button></div>` });
    s.body.addEventListener('click', (e) => {
      const f = e.target.closest('[data-f]')?.dataset.f;
      if (f == null) return;
      s.close();
      if (+f && !r.closed) setFocus(r, +f, f === '5' && min !== 5);
    });
  }, 1000);
}
