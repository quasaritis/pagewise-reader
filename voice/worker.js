// Kokoro speech model (Apache-2.0, hexgrad/Kokoro-82M) running on the reader's own device.
import * as ort from './lib/ort.wasm.min.mjs';
import { phonemize as espeakEn } from './lib/phonemizer.js';

const VOCAB = {";":1,":":2,",":3,".":4,"!":5,"?":6,"—":9,"…":10,"\"":11,"(":12,")":13,"“":14,"”":15," ":16,"\u0303":17,"ʣ":18,"ʥ":19,"ʦ":20,"ʨ":21,"ᵝ":22,"ꭧ":23,"A":24,"I":25,"O":31,"Q":33,"S":35,"T":36,"W":39,"Y":41,"ᵊ":42,"a":43,"b":44,"c":45,"d":46,"e":47,"f":48,"h":50,"i":51,"j":52,"k":53,"l":54,"m":55,"n":56,"o":57,"p":58,"q":59,"r":60,"s":61,"t":62,"u":63,"v":64,"w":65,"x":66,"y":67,"z":68,"ɑ":69,"ɐ":70,"ɒ":71,"æ":72,"β":75,"ɔ":76,"ɕ":77,"ç":78,"ɖ":80,"ð":81,"ʤ":82,"ə":83,"ɚ":85,"ɛ":86,"ɜ":87,"ɟ":90,"ɡ":92,"ɥ":99,"ɨ":101,"ɪ":102,"ʝ":103,"ɯ":110,"ɰ":111,"ŋ":112,"ɳ":113,"ɲ":114,"ɴ":115,"ø":116,"ɸ":118,"θ":119,"œ":120,"ɹ":123,"ɾ":125,"ɻ":126,"ʁ":128,"ɽ":129,"ʂ":130,"ʃ":131,"ʈ":132,"ʧ":133,"ʊ":135,"ʋ":136,"ʌ":138,"ɣ":139,"ɤ":140,"χ":142,"ʎ":143,"ʒ":147,"ʔ":148,"ˈ":156,"ˌ":157,"ː":158,"ʰ":162,"ʲ":164,"↓":169,"→":171,"↗":172,"↘":173,"ᵻ":177};
const RATE = 24000;
const MAX = 500; // the model reads at most 510 sounds at once

let session = null;
const styles = new Map();
let espeakHi = null;

/* ---------- words as they are said ---------- */
const year = (m) => {
  if (m.includes('.')) return m;
  if (m.includes(':')) { const [h, n] = m.split(':').map(Number); return n === 0 ? `${h} o'clock` : n < 10 ? `${h} oh ${n}` : `${h} ${n}`; }
  const y = parseInt(m.slice(0, 4), 10);
  if (y < 1100 || y % 1000 < 10) return m;
  const s = m.endsWith('s') ? 's' : '';
  const a = m.slice(0, 2), b = parseInt(m.slice(2, 4), 10);
  if (y % 1000 >= 100) { if (b === 0) return `${a} hundred${s}`; if (b < 10) return `${a} oh ${b}${s}`; }
  return `${a} ${b}${s}`;
};
const money = (m) => {
  const unit = { $: 'dollar', '£': 'pound', '₹': 'rupee' }[m[0]];
  const v = m.slice(1).replace(/,/g, '');
  if (!/^\d+(\.\d+)?$/.test(v)) return `${v} ${unit}s`;
  const [w, c] = v.split('.');
  const whole = `${w} ${unit}${w === '1' ? '' : 's'}`;
  return c && Number(c) ? `${whole} and ${parseInt(c.padEnd(2, '0').slice(0, 2), 10)}` : whole;
};
function normalise(t) {
  return t.replace(/[‘’]/g, "'").replace(/[«»„]/g, '"').replace(/[“”]/g, '"')
    .replace(/[\u00ad\u200b]/g, '').replace(/\[\d+\]/g, '').replace(/\s+/g, ' ')
    .replace(/\s*(?:--+|–(?=\s))\s*/g, '—').replace(/\.{3,}|(?:\. ){2,}\./g, '…').replace(/[_*#~|<>\\^]+/g, ' ')
    .replace(/&/g, ' and ').replace(/\bD[Rr]\.(?= [A-Z])/g, 'Doctor').replace(/\b(?:Mr|MR)\.(?= )/g, 'Mister').replace(/\b(?:Ms|MS)\.(?= )/g, 'Miss')
    .replace(/\b(?:Mrs|MRS)\.(?= )/g, 'Missus').replace(/\bSt\.(?= [A-Z])/g, 'Saint').replace(/\bProf\.(?= [A-Z])/g, 'Professor').replace(/\bCapt\.(?= [A-Z])/g, 'Captain')
    .replace(/\bNo\.(?= \d)/g, 'Number').replace(/\betc\.(?! [A-Z])/gi, 'etc')
    .replace(/[$£₹]\d[\d,]*(?:\.\d+)?/g, money)
    .replace(/\d*\.\d+|\b\d{4}s?\b|(?<!:)\b(?:[1-9]|1[0-2]):[0-5]\d\b(?!:)/g, year)
    .replace(/(?<=\d),(?=\d)/g, '').replace(/(\d*)\.(\d+)/g, (_, a, b) => `${a || 'zero'} point ${b.split('').join(' ')}`)
    .replace(/(?<=\d)[-–](?=\d)/g, ' to ').replace(/%/g, ' percent').replace(/(?<=[A-Z])\.(?=[A-Z])/g, ' ').trim();
}

const PUNCT = /(\s*[;:,.!?¡¿—…"“”(){}[\]।॥]+\s*)+/g;
async function sounds(text, lang) {
  const t = lang === 'hi' ? text.replace(/\s+/g, ' ').replace(/[*_#~|]+/g, ' ').trim() : normalise(text);
  let out = '', at = 0;
  const say = async (s) => {
    if (!s.trim()) return s;
    if (lang === 'hi') return hindi(s);
    return (await espeakEn(s, lang === 'en-gb' ? 'en' : 'en-us')).join(' ');
  };
  for (const m of t.matchAll(PUNCT)) {
    out += await say(t.slice(at, m.index));
    out += m[0].replace(/[।॥]/g, '.').replace(/[{[]/g, '(').replace(/[}\]]/g, ')');
    at = m.index + m[0].length;
  }
  out += await say(t.slice(at));
  out = out.replace(/ʲ/g, 'j').replace(/ɬ/g, 'l').replace(/ z(?=[;:,.!?—…"() ]|$)/g, 'z');
  if (lang !== 'hi') out = out.replace(/r/g, 'ɹ').replace(/x/g, 'k').replace(/(?<=[a-zɹː])(?=hˈʌndɹɪd)/g, ' ');
  if (lang === 'en-us') out = out.replace(/(?<=nˈaɪn)ti(?!ː)/g, 'di');
  return out.trim();
}

async function hindi(s) {
  espeakHi ||= (await import('./lib/espeak-ng.js')).default;
  const lines = [];
  const m = await espeakHi({ arguments: ['--phonout', 'out', '--sep=', '-q', '--ipa=3', '-v', 'hi', s], locateFile: (f) => new URL(`./lib/${f}`, import.meta.url).href, print: (l) => lines.push(l), printErr() {} });
  let txt = '';
  try { txt = m.FS.readFile('out', { encoding: 'utf8' }); } catch { txt = lines.join(' '); }
  // Sounds joined by a tie bar are single symbols for this model.
  return txt.replace(/[\u200d\u0361]/g, '').replace(/r\./g, 'ɽ').replace(/[ãẽĩõũ]/g, (c) => c.normalize('NFD')).replace(/\([a-z-]+\)/g, '').replace(/tʃ/g, 'ʧ').replace(/dʒ/g, 'ʤ').replace(/\s+/g, ' ').trim();
}

/* ---------- speech ---------- */
async function style(voice) {
  if (!styles.has(voice)) {
    const r = await fetch(`./voices/${voice}.bin`);
    if (!r.ok) throw new Error('That voice could not be loaded.');
    styles.set(voice, new Float32Array(await r.arrayBuffer()));
  }
  return styles.get(voice);
}
function pieces(ids) {
  const out = [];
  while (ids.length > MAX) {
    let cut = -1;
    for (let i = MAX; i > 120 && cut < 0; i--) if (ids[i] <= 10) cut = i + 1; // after punctuation
    for (let i = MAX; i > 120 && cut < 0; i--) if (ids[i] === 16) cut = i + 1; // after a word
    if (cut < 0) cut = MAX;
    out.push(ids.slice(0, cut)); ids = ids.slice(cut);
  }
  if (ids.length) out.push(ids);
  return out;
}
async function speak({ text, voice }) {
  const lang = voice[0] === 'h' ? 'hi' : voice[0] === 'b' ? 'en-gb' : 'en-us';
  const ph = await sounds(text, lang);
  const ids = [...ph].map((c) => VOCAB[c]).filter(Boolean);
  if (!ids.some((i) => i > 16)) return { pcm: new Float32Array(0), ph };
  const st = await style(voice);
  const parts = [];
  for (const p of pieces(ids)) {
    const at = 256 * Math.min(p.length, 509);
    const feeds = {
      [session.inputNames.find((n) => /tokens|input_ids/.test(n))]: new ort.Tensor('int64', BigInt64Array.from([0, ...p, 0], BigInt), [1, p.length + 2]),
      style: new ort.Tensor('float32', st.slice(at, at + 256), [1, 256]),
      speed: new ort.Tensor('float32', [1], [1]),
    };
    const res = await session.run(feeds);
    parts.push(res[session.outputNames[0]].data);
  }
  const pcm = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { pcm.set(p, o); o += p.length; }
  return { pcm, ph };
}

function wav(pcm, pause = 0.2) {
  // Trim the silence the model leaves at both ends, then add the pause this sentence needs.
  let a = 0, b = pcm.length;
  while (a < b && Math.abs(pcm[a]) < 0.004) a++;
  while (b > a && Math.abs(pcm[b - 1]) < 0.004) b--;
  a = Math.max(0, a - 480); b = Math.min(pcm.length, b + 960);
  const gap = b > a ? Math.round(pause * RATE) : 0;
  const n = b - a + gap;
  const buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const s = (at, t) => { for (let i = 0; i < t.length; i++) v.setUint8(at + i, t.charCodeAt(i)); };
  s(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); s(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, RATE, true); v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n - gap; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[a + i])) * 32767, true);
  return { buf, seconds: n / RATE };
}

/* ---------- one job at a time; cancelled jobs are skipped ---------- */
const jobs = [];
let busy = false;
async function drain() {
  if (busy) return;
  busy = true;
  while (jobs.length) {
    const j = jobs.shift();
    const t0 = performance.now();
    try {
      const { pcm, ph } = await speak(j);
      const { buf, seconds } = wav(pcm, j.pause);
      postMessage({ type: 'audio', id: j.id, buf, seconds, ms: performance.now() - t0, ph }, [buf]);
    } catch (e) { postMessage({ type: 'failed', id: j.id, error: String(e?.message || e) }); }
    await new Promise((r) => setTimeout(r)); // let cancel messages in
  }
  busy = false;
}
self.onmessage = async ({ data }) => {
  if (data.type === 'load') {
    try {
      ort.env.wasm.wasmPaths = new URL('./lib/', import.meta.url).href;
      ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 2) - 1)) : 1;
      session = await ort.InferenceSession.create(data.model, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
      postMessage({ type: 'ready', threads: ort.env.wasm.numThreads });
    } catch (e) { postMessage({ type: 'fatal', error: String(e?.message || e) }); }
  } else if (data.type === 'say') { jobs.push(data); drain(); }
  else if (data.type === 'cancel') jobs.length = 0;
};
postMessage({ type: 'boot' });
