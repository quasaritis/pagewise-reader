// The one big moment: finishing a book. Marker strokes sweep across, then the numbers.
import { esc, fmtDuration, h, reducedMotion } from './util.js';

export function celebrate(host, { title, seconds, highlights, onLibrary, onRate }) {
  const strokes = [
    ['#ffd84a', 'M-20 90 C 120 60, 260 120, 420 80 S 640 70, 760 96'],
    ['#ff8fc0', 'M-30 190 C 140 170, 300 220, 460 180 S 650 160, 780 200'],
    ['#8fe3a6', 'M-10 300 C 160 280, 320 330, 480 290 S 660 280, 790 310'],
  ];
  const el = h(`<div class="done" role="dialog" aria-label="Book finished">
    <svg class="done-strokes" viewBox="0 0 760 380" preserveAspectRatio="none" aria-hidden="true">
      ${strokes.map(([c, d], i) => `<path d="${d}" stroke="${c}" style="--i:${i}"/>`).join('')}
    </svg>
    <div class="done-card">
      <h2>You finished <span class="done-title">${esc(title)}</span></h2>
      <div class="done-stats">
        <div><strong>${esc(fmtDuration(seconds))}</strong><span>spent reading</span></div>
        <div><strong>${highlights}</strong><span>highlight${highlights === 1 ? '' : 's'} kept</span></div>
      </div>
      ${onRate ? '<p class="done-ask">How was it? Give it a rating and say what you thought.</p>' : ''}
      <div class="row-end"><button class="btn ghost" data-d="stay">Stay on this page</button>${onRate ? '<button class="btn ghost" data-d="rate">Rate and review</button>' : ''}<button class="btn solid" data-d="lib">Back to library</button></div>
    </div>
  </div>`);
  host.appendChild(el);
  if (!reducedMotion()) {
    el.querySelectorAll('.done-strokes path').forEach((p, i) => {
      const len = p.getTotalLength();
      p.style.strokeDasharray = len;
      p.animate([{ strokeDashoffset: len }, { strokeDashoffset: 0 }], { duration: 700, delay: 120 + i * 140, easing: 'cubic-bezier(0.23, 1, 0.32, 1)', fill: 'both' });
    });
  }
  el.addEventListener('click', (e) => {
    const d = e.target.closest('[data-d]')?.dataset.d;
    if (!d) return;
    el.classList.add('out');
    setTimeout(() => el.remove(), 200);
    if (d === 'lib') onLibrary?.();
    if (d === 'rate') onRate?.();
  });
}
