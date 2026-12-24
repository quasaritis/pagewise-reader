// Word meanings, looked up in place while reading.
// English words: Free Dictionary API, then Wiktionary. Other scripts: Wiktionary.
// A second line gives the meaning in the reader's own language (MyMemory translation).
// Every answer is kept on the device, so a word looked up once opens instantly, even offline.
import { db } from './db.js';

export const MEANING_LANGS = [
  ['hi', 'Hindi'], ['ur', 'Urdu'], ['bn', 'Bengali'], ['mr', 'Marathi'], ['gu', 'Gujarati'], ['pa', 'Punjabi'],
  ['ta', 'Tamil'], ['te', 'Telugu'], ['kn', 'Kannada'], ['ml', 'Malayalam'], ['es', 'Spanish'], ['fr', 'French'],
  ['de', 'German'], ['ar', 'Arabic'], ['off', 'None'],
];
export const langName = (code) => MEANING_LANGS.find(([c]) => c === code)?.[1] || code;

const WORD_CH = /[\p{L}\p{M}\p{N}'’-]/u;
export const isWordChar = (c) => !!c && WORD_CH.test(c);

// Trim punctuation and possessives: “Darcy’s” → Darcy.
export function cleanWord(raw) {
  let w = String(raw || '').trim().split(/\s+/)[0] || '';
  w = w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, '');
  w = w.replace(/['’]s$/i, '');
  return w.slice(0, 60);
}

const isLatin = (w) => /^[\p{Script=Latin}'’-]+$/u.test(w);
const scriptLang = (w) => {
  if (/\p{Script=Devanagari}/u.test(w)) return 'hi';
  if (/\p{Script=Arabic}/u.test(w)) return 'ur';
  if (/\p{Script=Bengali}/u.test(w)) return 'bn';
  if (/\p{Script=Gujarati}/u.test(w)) return 'gu';
  if (/\p{Script=Gurmukhi}/u.test(w)) return 'pa';
  if (/\p{Script=Tamil}/u.test(w)) return 'ta';
  if (/\p{Script=Telugu}/u.test(w)) return 'te';
  return '';
};

// Simple English stems to try when the exact form has no entry: "wandering" → "wander".
function stems(w) {
  const out = [w];
  const add = (s) => { if (s && s.length > 2 && !out.includes(s)) out.push(s); };
  if (/ies$/.test(w)) add(w.slice(0, -3) + 'y');
  if (/ied$/.test(w)) add(w.slice(0, -3) + 'y');
  if (/(ss|sh|ch|x|z)es$/.test(w)) add(w.slice(0, -2));
  if (/s$/.test(w) && !/ss$/.test(w)) add(w.slice(0, -1));
  if (/ing$/.test(w)) { const b = w.slice(0, -3); add(/(.)\1$/.test(b) ? b.slice(0, -1) : b); add(b + 'e'); add(b); }
  if (/ed$/.test(w)) { const b = w.slice(0, -2); add(/(.)\1$/.test(b) ? b.slice(0, -1) : b); add(w.slice(0, -1)); add(b); }
  if (/ly$/.test(w)) { add(w.slice(0, -2)); if (/ily$/.test(w)) add(w.slice(0, -3) + 'y'); }
  if (/er$/.test(w)) add(w.slice(0, -2));
  if (/est$/.test(w)) add(w.slice(0, -3));
  return out.slice(0, 5);
}

const timeout = (ms) => {
  const c = new AbortController();
  setTimeout(() => c.abort(), ms);
  return c.signal;
};
const getJSON = async (url, ms = 7000) => {
  const res = await fetch(url, { signal: timeout(ms) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('http ' + res.status);
  return res.json();
};
const stripHtml = (html) => new DOMParser().parseFromString(String(html || ''), 'text/html').body.textContent.replace(/\s+/g, ' ').trim();

async function freeDictionary(word) {
  for (const w of stems(word.toLowerCase())) {
    const data = await getJSON(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(w)}`);
    if (!Array.isArray(data) || !data.length) continue;
    const meanings = [];
    const synonyms = new Set();
    let phonetic = '', audio = '';
    for (const e of data) {
      phonetic ||= e.phonetic || e.phonetics?.find((p) => p.text)?.text || '';
      audio ||= e.phonetics?.find((p) => p.audio)?.audio || '';
      for (const m of e.meanings || []) {
        let group = meanings.find((g) => g.pos === m.partOfSpeech);
        if (!group) meanings.push(group = { pos: m.partOfSpeech, defs: [] });
        for (const d of m.definitions || []) {
          if (group.defs.length < 3) group.defs.push({ d: d.definition, ex: d.example || '' });
          (d.synonyms || []).forEach((s) => synonyms.add(s));
        }
        (m.synonyms || []).forEach((s) => synonyms.add(s));
      }
    }
    if (!meanings.length) continue;
    return { word: data[0].word || w, phonetic, audio, meanings: meanings.slice(0, 3), synonyms: [...synonyms].filter((s) => !s.includes(' ')).slice(0, 8), source: 'Free Dictionary' };
  }
  return null;
}

async function wiktionary(word, lang) {
  const tries = [word, word.toLowerCase()].filter((v, i, a) => a.indexOf(v) === i);
  for (const w of tries) {
    const data = await getJSON(`https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(w)}`);
    if (!data) continue;
    const entries = data[lang] || data.en || Object.values(data)[0];
    if (!Array.isArray(entries)) continue;
    const meanings = [];
    for (const e of entries) {
      const defs = (e.definitions || []).map((d) => ({ d: stripHtml(d.definition), ex: stripHtml(d.examples?.[0] || d.parsedExamples?.[0]?.example || '') })).filter((d) => d.d).slice(0, 3);
      if (defs.length) meanings.push({ pos: (e.partOfSpeech || '').toLowerCase(), defs });
    }
    if (meanings.length) return { word: w, phonetic: '', audio: '', meanings: meanings.slice(0, 3), synonyms: [], source: 'Wiktionary' };
  }
  return null;
}

async function translate(word, from, to) {
  if (!to || to === 'off' || from === to) return null;
  const data = await getJSON(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(word)}&langpair=${from}|${to}`, 6000);
  if (!data) return null;
  const seen = new Set();
  const out = [];
  const latinTarget = ['es', 'fr', 'de', 'en'].includes(to);
  const push = (t) => {
    t = String(t || '').replace(/\s+/g, ' ').trim().replace(/[.।]+$/, '');
    if (!t || /MYMEMORY|QUERY LENGTH|INVALID/i.test(t)) return;
    if (!latinTarget && /[A-Za-z]/.test(t)) return; // half-translated or stray English
    if (t.split(' ').length > 4) return; // a sentence, not a meaning
    const k = t.toLowerCase();
    if (k === word.toLowerCase() || seen.has(k) || t.length > 60) return;
    seen.add(k);
    out.push(t);
  };
  push(data.responseData?.translatedText);
  for (const m of (data.matches || []).sort((a, b) => (b.match || 0) - (a.match || 0))) {
    // Only alternatives stored for exactly this word; fuzzy memory matches are often unrelated.
    if ((m.match || 0) < 0.85 || String(m.segment || '').trim().toLowerCase() !== word.toLowerCase()) continue;
    push(m.translation);
    if (out.length >= 3) break;
  }
  return out.length ? { lang: to, words: out } : null;
}

const mem = new Map();
const keyFor = (w, lang) => `dict2:${lang}:${w.toLowerCase()}`; // bump to drop meanings cached by older filters

export async function cachedMeaning(word, lang) {
  const k = keyFor(word, lang);
  if (mem.has(k)) return mem.get(k);
  const v = await db.kvGet(k);
  if (v) mem.set(k, v);
  return v;
}

// Look a word up. Resolves to an entry, or { word, missing: true } when nothing is found.
// Throws { offline: true } when the device is offline and the word was never looked up before.
export async function lookup(raw, { lang = 'hi' } = {}) {
  const word = cleanWord(raw);
  if (!word) return { word: '', missing: true };
  const hit = await cachedMeaning(word, lang);
  if (hit) return hit;
  if (navigator.onLine === false) throw Object.assign(new Error('offline'), { offline: true });
  const native = isLatin(word) ? 'en' : scriptLang(word);
  let entry = null;
  let failed = 0;
  const attempt = async (fn) => { try { return await fn(); } catch { failed++; return null; } };
  const tr = native === 'en' || native === '' ? attempt(() => translate(word, 'en', lang)) : attempt(() => translate(word, native, 'en'));
  if (native === 'en') entry = (await attempt(() => freeDictionary(word))) || (await attempt(() => wiktionary(word, 'en')));
  else entry = await attempt(() => wiktionary(word, native || 'en'));
  const translation = await tr;
  if (!entry && !translation) {
    if (failed >= 2) throw Object.assign(new Error('network'), { offline: navigator.onLine === false });
    return { word, missing: true };
  }
  entry ||= { word, phonetic: '', audio: '', meanings: [], synonyms: [], source: '' };
  entry.translation = translation;
  entry.native = native || 'en';
  entry.at = Date.now();
  const k = keyFor(word, lang);
  mem.set(k, entry);
  db.kvSet(k, entry).catch(() => {});
  return entry;
}

// The sentence around a character position in a block of text, with the word marked.
export function sentenceAround(text, index, word) {
  const t = String(text || '').replace(/\s+/g, ' ');
  if (!t) return null;
  let i = Math.max(0, Math.min(index, t.length));
  // Prefer the occurrence of the word nearest to the index.
  const lower = t.toLowerCase(), w = word.toLowerCase();
  let best = -1;
  for (let p = lower.indexOf(w); p !== -1; p = lower.indexOf(w, p + 1)) if (best === -1 || Math.abs(p - i) < Math.abs(best - i)) best = p;
  if (best === -1) return null;
  i = best;
  const ends = /[.!?।]["'”’)]*\s/g;
  let start = 0;
  for (let m; (m = ends.exec(t)) && m.index < i;) start = m.index + m[0].length;
  ends.lastIndex = i + w.length;
  const m2 = ends.exec(t);
  let end = m2 ? m2.index + m2[0].trimEnd().length : t.length;
  let pre = '', post = '';
  if (i - start > 140) { start = t.lastIndexOf(' ', i - 120) + 1; pre = '…'; }
  if (end - (i + w.length) > 160) { end = t.indexOf(' ', i + w.length + 140); if (end === -1) end = t.length; post = '…'; }
  return { before: pre + t.slice(start, i).trimStart(), word: t.slice(i, i + w.length), after: t.slice(i + w.length, end).trimEnd() + post };
}

// Say a word aloud: the dictionary's recording if there is one, else the device's voice.
export function sayWord(entry) {
  const speakIt = () => {
    try {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(entry.word);
      u.lang = entry.native === 'en' ? 'en-GB' : entry.native || 'en';
      u.rate = 0.85;
      speechSynthesis.speak(u);
    } catch {}
  };
  if (entry.audio) {
    const a = new Audio(entry.audio);
    a.play().catch(speakIt);
  } else speakIt();
}

// A whole passage, sent in sentence-sized pieces because the service takes 500 bytes at a time.
export const passageLang = (text) => {
  const letters = text.match(/\p{L}/gu) || [];
  const latin = letters.filter((c) => /\p{Script=Latin}/u.test(c)).length;
  return latin * 2 >= letters.length ? 'en' : scriptLang(letters.find((c) => !/\p{Script=Latin}/u.test(c)) || '') || 'en';
};
const bytes = (s) => new TextEncoder().encode(s).length;
export async function translatePassage(text, from, to) {
  const key = `tr:${from}:${to}:${text}`;
  const hit = await db.kvGet(key);
  if (hit) return hit;
  const parts = [];
  for (const sentence of text.match(/[^.!?।]+[.!?।]*["'”’)\]]*\s*/g) || [text]) {
    for (const bit of bytes(sentence) > 440 ? sentence.split(/(?<=\s)/) : [sentence]) {
      const last = parts.length - 1;
      if (last >= 0 && bytes(parts[last] + bit) <= 440) parts[last] += bit; else parts.push(bit);
    }
  }
  const out = [];
  for (const p of parts) {
    const data = await getJSON(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(p.trim())}&langpair=${from}|${to}`, 12000);
    const t = stripHtml(data?.responseData?.translatedText);
    if (!t || /MYMEMORY WARNING|QUERY LENGTH|INVALID (SOURCE|TARGET|LANGUAGE)/i.test(t)) throw Object.assign(new Error('translate'), { limit: /WARNING/i.test(t) });
    out.push(t);
  }
  const done = out.join(' ');
  db.kvSet(key, done).catch(() => {});
  return done;
}
