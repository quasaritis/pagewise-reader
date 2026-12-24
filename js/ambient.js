// Background sounds while reading or listening: rain, waves, a fire. One plays at a time, on a loop with no seam.
import { icon } from './icons.js';
import { sheet, toast } from './ui.js';
import { state, setSettings } from './store.js';

export const SOUNDS = [
  ['rain', 'Steady rain'], ['roof', 'Rain on a roof'], ['waves', 'Waves on sand'], ['brook', 'Small stream'],
  ['fire', 'Campfire'], ['trees', 'Wind in trees'], ['night', 'Night crickets'], ['cafe', 'Busy café'],
];
const FADE = 1.5; // seconds of the loop's end that melt into its start
let ctx = null, out = null, src = null, playing = '', run = 0;
const buffers = new Map();

export const ambientOn = () => playing;
const level = () => ((state.settings.ambientVolume ?? 45) / 100) ** 2;

// Blend the last moments into the first, so the end meets the beginning and compression padding is gone.
function seamless(buf) {
  const pad = Math.round(buf.sampleRate * 0.06), n = Math.round(buf.sampleRate * FADE);
  const len = buf.length - pad * 2 - n;
  const o = ctx.createBuffer(buf.numberOfChannels, len, buf.sampleRate);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const a = buf.getChannelData(c), b = o.getChannelData(c);
    b.set(a.subarray(pad, pad + len));
    for (let i = 0; i < n; i++) {
      const t = (i / n) * (Math.PI / 2);
      b[i] = a[pad + i] * Math.sin(t) + a[pad + len + i] * Math.cos(t);
    }
  }
  return o;
}

async function load(id) {
  if (!buffers.has(id)) {
    const res = await fetch(`/sounds/${id}.mp3`);
    if (!res.ok) throw new Error('missing');
    buffers.set(id, seamless(await ctx.decodeAudioData(await res.arrayBuffer())));
  }
  return buffers.get(id);
}

export async function playAmbient(id) {
  const mine = ++run;
  ctx ||= new (window.AudioContext || window.webkitAudioContext)();
  ctx.resume?.();
  let buf;
  try { buf = await load(id); } catch { if (mine === run) toast(navigator.onLine ? 'That sound could not be loaded.' : 'Play this sound once while online, then it works offline too.', { tone: 'error' }); return false; }
  if (mine !== run) return false;
  fadeOut(0.8);
  out = ctx.createGain();
  out.gain.setValueAtTime(0, ctx.currentTime);
  out.gain.linearRampToValueAtTime(level(), ctx.currentTime + 1);
  out.connect(ctx.destination);
  src = ctx.createBufferSource();
  src.buffer = buf; src.loop = true;
  src.connect(out);
  src.start(0, Math.random() * buf.duration);
  playing = id;
  return true;
}

function fadeOut(sec) {
  if (!src) return;
  const s = src, g = out, now = ctx.currentTime;
  g.gain.cancelScheduledValues(now);
  g.gain.setValueAtTime(g.gain.value, now);
  g.gain.linearRampToValueAtTime(0, now + sec);
  s.stop(now + sec + 0.05);
  s.onended = () => g.disconnect();
  src = null; out = null; playing = '';
}
export function stopAmbient(sec = 0.6) { run++; fadeOut(sec); }

function setVolume(v) {
  state.settings.ambientVolume = v;
  if (out) out.gain.setTargetAtTime(level(), ctx.currentTime, 0.05);
}

export function ambientSheet(onChange) {
  const s = sheet({ title: 'Background sound', body: `
    <div class="amb-list" role="group" aria-label="Sounds">${SOUNDS.map(([id, l]) => `<button data-amb="${id}" aria-pressed="${playing === id}"><span>${l}</span>${icon('check')}</button>`).join('')}</div>
    <label class="lbl">Volume <output>${state.settings.ambientVolume ?? 45}%</output></label>
    <input type="range" min="5" max="100" step="1" value="${state.settings.ambientVolume ?? 45}" aria-label="Background sound volume">
    <button class="btn ghost block" data-amb="" ${playing ? '' : 'disabled'}>${icon('stop')}Stop the sound</button>
    <p class="muted small">Plays under the page or under a reading voice, and stops when you close the book.</p>` });
  const mark = () => {
    s.body.querySelectorAll('.amb-list [data-amb]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.amb === playing));
    s.body.querySelector('.btn[data-amb]').disabled = !playing;
    onChange?.();
  };
  s.body.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-amb]');
    if (!b) return;
    const id = b.dataset.amb;
    if (!id || id === playing) stopAmbient();
    else { b.classList.add('wait'); await playAmbient(id); b.classList.remove('wait'); }
    mark();
  });
  const r = s.body.querySelector('input');
  r.addEventListener('input', () => { setVolume(+r.value); s.body.querySelector('output').textContent = `${r.value}%`; });
  r.addEventListener('change', () => setSettings({ ambientVolume: +r.value }));
}
