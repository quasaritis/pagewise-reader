// Shelves of your own: names kept on the books themselves (book.shelves), so they sync with them.
import { esc } from './util.js';
import { icon } from './icons.js';
import { sheet, toast } from './ui.js';
import { state, getBook, updateBook } from './store.js';

export const shelfNames = () => [...new Set(state.books.flatMap((b) => b.shelves || []))].sort((a, b) => a.localeCompare(b));

export function shelfSheet(id) {
  const b = getBook(id);
  if (!b) return;
  const on = new Set(b.shelves || []);
  const names = shelfNames();
  const s = sheet({ title: 'Your shelves', body: `
    <div class="shelf-pick"></div>
    <form class="shelf-new"><label class="field"><span>New shelf</span><input maxlength="40" placeholder="Exam prep, Hindi, Manga"></label><button class="btn ghost">${icon('plus')}Add shelf</button></form>
    <div class="row-end"><button class="btn solid" data-save>${icon('check')}Save</button></div>` });
  const box = s.body.querySelector('.shelf-pick');
  const draw = () => {
    box.innerHTML = names.length ? names.map((n) => `<label class="switch"><input type="checkbox" value="${esc(n)}"${on.has(n) ? ' checked' : ''}><span>${esc(n)}</span></label>`).join('')
      : `<p class="muted">Group “${esc(b.title)}” with other books. A shelf shows up as a tab in your library.</p>`;
  };
  draw();
  box.addEventListener('change', (e) => { if (e.target.checked) on.add(e.target.value); else on.delete(e.target.value); });
  const input = s.body.querySelector('.shelf-new input');
  const add = () => {
    const typed = input.value.trim().replace(/\s+/g, ' ');
    if (!typed) return;
    const n = names.find((x) => x.toLowerCase() === typed.toLowerCase()) || typed;
    if (!names.includes(n)) names.push(n);
    on.add(n);
    input.value = '';
    draw();
  };
  s.body.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); add(); });
  s.body.querySelector('[data-save]').addEventListener('click', async () => {
    add(); // a name typed but not added yet
    await updateBook(id, { shelves: [...on] });
    toast(on.size ? `On ${[...on].map((n) => `“${n}”`).join(', ')}` : 'Off your shelves');
    s.close();
  });
}
