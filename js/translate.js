// A selected passage in the reader's own language.
import { esc, copyText } from './util.js';
import { icon } from './icons.js';
import { sheet, toast } from './ui.js';
import { state, setSettings } from './store.js';
import { MEANING_LANGS, passageLang, translatePassage } from './dict.js';

const MAX = 2500;

export function translateSheet(raw) {
  const text = raw.slice(0, MAX).trim();
  const from = passageLang(text);
  let to = state.settings.meaningLang === 'off' ? 'hi' : state.settings.meaningLang || 'hi';
  if (to === from) to = from === 'en' ? 'hi' : 'en';
  const langs = MEANING_LANGS.filter(([c]) => c !== 'off' && c !== from);
  if (from !== 'en' && !langs.some(([c]) => c === 'en')) langs.unshift(['en', 'English']);
  let done = '', turn = 0;
  const s = sheet({ title: 'Translation', className: 'side', body: `
    <div class="tr-out" aria-live="polite"></div>
    <div class="tr-foot"><label class="w-lang">${icon('globe')}<span class="sr-only">Translate into</span><select>${langs.map(([c, n]) => `<option value="${c}"${c === to ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
    <button class="btn ghost sm" data-t="copy">${icon('copy')}Copy</button></div>
    <h3 class="tr-h">In the book</h3><p class="tr-src">${esc(text)}${raw.length > MAX ? '…' : ''}</p>
    <p class="muted small">${raw.length > MAX ? 'Only the first part of a long passage is translated. ' : ''}Machine translation by MyMemory: the passage is sent there to be translated.</p>` });
  const out = s.body.querySelector('.tr-out');
  const run = async () => {
    const mine = ++turn;
    done = '';
    out.innerHTML = '<div class="w-skel"><i></i><i></i><i style="width:62%"></i></div>';
    try {
      const t = await translatePassage(text, from, to);
      if (mine !== turn) return;
      done = t;
      out.innerHTML = `<p lang="${esc(to)}">${esc(t)}</p>`;
    } catch (err) {
      if (mine !== turn) return;
      const msg = navigator.onLine === false ? 'You are offline. Translating needs a connection.' : err.limit || /429/.test(err.message) ? 'The free translation limit for today is used up. It starts again tomorrow.' : 'The translation did not arrive. Check your connection and try again.';
      out.innerHTML = `<p class="w-empty">${msg}</p>${err.limit ? '' : `<button class="btn ghost sm" data-t="retry">${icon('sync')}Try again</button>`}`;
    }
  };
  s.body.querySelector('select').addEventListener('change', (e) => { to = e.target.value; setSettings({ meaningLang: to }); run(); });
  s.body.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-t]')?.dataset.t;
    if (t === 'retry') run();
    if (t === 'copy' && done) { await copyText(done); toast('Translation copied'); }
  });
  run();
}
