// "Change instrument": turn a melodic clip into violin / flute / trumpet / sax.
// Quick mode (default, instant): own YIN pitch tracker -> notes (snapped) -> Tone.Sampler (tonejs-instruments).
// AI mode: @magenta/music 1.23.1 SPICE (pitch + loudness) -> DDSP checkpoint, on WebGL.
//   Checkpoints: storage.googleapis.com/magentadata/js/checkpoints/ddsp/{violin,flute,trumpet,tenor_saxophone}
//   Workarounds:
//   - magenta's normalisation step breaks on tfjs WebGL (mean() of an empty tensor throws; other ops give NaN audio
//     for violin/flute). We run SPICE + the DDSP network on WebGL and ONLY the small normalisation step on the CPU
//     backend ("hybrid"), by wrapping the model's predict(). Output matches the pure-CPU result.
//   - magenta creates a new Tone.Context (= AudioContext) on every synthesize() call and never closes it.
//     We record AudioContexts created by the magenta bundle and close them after each call.
import Tone from './tone.js';
import { offline } from './offline.js';
import { loadScript, pick, hasLocal, VENDOR } from './vendor.js';
import { trackPitch, framesToNotes, applyFades } from './audio-utils.js';
import { loadInstrument, makeSampler } from './instruments.js';
import { PITCH_YIN_THRESHOLD, PITCH_MIN_NOTE_MS, PITCH_SNAP, AI_MAX_MS_PER_SEC } from './config.js';

export const TT_INSTRUMENTS = {
  violin: { label: 'Violin', icon: '🎻', ddsp: 'violin', sampler: 'violin', color: '#c2255c' },
  flute: { label: 'Flute', icon: '🪈', ddsp: 'flute', sampler: 'flute', color: '#0c8599' },
  trumpet: { label: 'Trumpet', icon: '🎺', ddsp: 'trumpet', sampler: 'trumpet', color: '#e67700' },
  sax: { label: 'Sax', icon: '🎷', ddsp: 'tenor_saxophone', sampler: 'saxophone', color: '#5f3dc4' },
};
const MM_URL = 'https://cdn.jsdelivr.net/npm/@magenta/music@1.23.1/dist/magentamusic.js';
const CKPT = 'https://storage.googleapis.com/magentadata/js/checkpoints/ddsp/';
export const BENCH_KEY = 'mp.ddspBench'; // written by /diagnostics/ or autoBenchmark() (source 'auto'): {ok, msPerSec, renderer, date}

let mmPromise = null, spicePromise = null;
const ddspModels = new Map();             // instrument -> Promise<mm.DDSP> (cached)
export const stats = { contextsCreated: 0, contextsClosed: 0, aiCalls: 0, quickCalls: 0, warmups: 0 };

// ---- AudioContext tracking for the magenta bundle ----------------------------------
let capturing = false;
const captured = [];
function installContextTracker() {
  const Native = window.AudioContext || window.webkitAudioContext;
  class TrackedAudioContext extends Native {
    constructor(...a) { super(...a); if (capturing) { captured.push(this); stats.contextsCreated++; } }
  }
  return { Native, Tracked: TrackedAudioContext };
}
async function closeCaptured() {
  while (captured.length) {
    const c = captured.pop();
    try { if (c.state !== 'closed') { await c.close(); stats.contextsClosed++; } } catch (e) { /* ignore */ }
  }
}

function loadMagenta() {
  return (mmPromise ||= new Promise((res, rej) => {
    if (window.mm) return res(window.mm);
    // The bundle's audio libraries capture window.AudioContext when they load: hand them the tracked subclass.
    const { Native, Tracked } = installContextTracker();
    window.AudioContext = Tracked;
    loadScript('magenta/magentamusic.js', MM_URL) // vendor copy first
      .then(() => { window.AudioContext = Native; res(window.mm); },
        () => { window.AudioContext = Native; mmPromise = null; rej(new Error('could not load @magenta/music')); });
  }));
}

/** Wrap a DDSP model so its network runs on WebGL while magenta's own tensor maths runs on the CPU backend. */
function makeHybrid(mm, model) {
  const tf = mm.tf, gm = model.model, orig = gm.predict.bind(gm);
  gm.predict = async inputs => {
    await tf.setBackend('webgl');
    const r = orig(inputs);
    const data = await r.data();
    const shape = r.shape;
    r.dispose();
    await tf.setBackend('cpu');
    return tf.tensor(data, shape);
  };
  return model;
}

// AI renders run strictly one at a time (they share magenta's global tf backend, which the hybrid
// workaround switches between webgl and cpu). Callers can fire several; they are queued.
let aiChain = Promise.resolve();
export let aiQueueLength = 0;

/** AI (DDSP) conversion, queued. Throws if it can't run on this device. Resolves to {buffer, ms}. */
export function aiTransfer(buffer, inst, onStatus = () => {}) {
  aiQueueLength++;
  const run = aiChain.then(() => aiTransferNow(buffer, inst, onStatus)).finally(() => { aiQueueLength--; });
  aiChain = run.catch(() => {});
  return run;
}

function loadSpice(mm) {
  return (spicePromise ||= (async () => { const s = new mm.SPICE(await hasLocal('spice/model.json') ? `${VENDOR}spice` : undefined); await s.initialize(); return s; })().catch(e => { spicePromise = null; throw e; }));
}
function loadDdsp(mm, inst) {
  if (!ddspModels.has(inst)) {
    ddspModels.set(inst, (async () => { const d = TT_INSTRUMENTS[inst].ddsp; const m = new mm.DDSP((await pick(`ddsp/${d}/model.json`, `${CKPT}${d}/model.json`)).replace(/model\.json$/, '')); await m.initialize(); return makeHybrid(mm, m); })()
      .catch(e => { ddspModels.delete(inst); throw e; }));
  }
  return ddspModels.get(inst);
}

// ---- background preload (2.4) ----
export const aiEvents = new EventTarget();  // 'state' events, detail = aiState
export const aiState = { status: 'idle', ms: 0, error: null }; // idle | loading | ready | failed
let preloadPromise = null;
/** Load magenta + SPICE + all DDSP models and run one tiny warm-up render (compiles the WebGL shaders), so the
 *  first real AI conversion is fast. Safe to call more than once. */
export function preloadAI() {
  return (preloadPromise ||= (async () => {
    const t0 = performance.now();
    const emit = () => aiEvents.dispatchEvent(new CustomEvent('state', { detail: aiState }));
    aiState.status = 'loading'; emit();
    try {
      const mm = await loadMagenta();
      await mm.tf.setBackend('webgl');
      if (mm.tf.getBackend() !== 'webgl') throw new Error('WebGL is not available for the AI');
      await loadSpice(mm);
      for (const inst of Object.keys(TT_INSTRUMENTS)) await loadDdsp(mm, inst);
      const sr = 48000, n = Math.round(0.6 * sr);
      const warm = new AudioBuffer({ length: n, numberOfChannels: 1, sampleRate: sr });
      warm.copyToChannel(Float32Array.from({ length: n }, (_, i) => 0.3 * Math.sin(2 * Math.PI * 262 * i / sr)), 0);
      await aiTransfer(warm, 'flute');
      stats.warmups++;
      aiState.status = 'ready';
    } catch (e) {
      console.warn('AI preload failed', e);
      aiState.status = 'failed'; aiState.error = String(e.message || e);
      preloadPromise = null;
    }
    aiState.ms = Math.round(performance.now() - t0);
    emit();
    return aiState;
  })());
}

async function aiTransferNow(buffer, inst, onStatus = () => {}) {
  const t0 = performance.now();
  const mm = await loadMagenta();
  const tf = mm.tf;
  await tf.setBackend('webgl');
  if (tf.getBackend() !== 'webgl') throw new Error('WebGL is not available for the AI');
  onStatus('Loading the AI pitch listener…');
  const spice = await loadSpice(mm);
  onStatus(`Loading the AI ${inst}…`);
  const model = await loadDdsp(mm, inst);
  onStatus('AI is listening…');
  const features = await spice.getAudioFeatures(buffer); // needs the webgl backend
  onStatus(`AI is playing it on the ${inst}…`);
  let out;
  capturing = true;
  try {
    await tf.setBackend('cpu');
    out = await model.synthesize(features);
  } finally {
    capturing = false;
    await tf.setBackend('webgl');
    await closeCaptured();
  }
  let peak = 0;
  for (const x of out) { if (Number.isNaN(x)) throw new Error('AI produced invalid audio (NaN)'); peak = Math.max(peak, Math.abs(x)); }
  if (peak < 1e-5) throw new Error('AI produced silence');
  const norm = Float32Array.from(out, x => x * (0.7 / peak)); // DDSP output is very quiet (peaks 0.02-0.13)
  const ab = new AudioBuffer({ length: norm.length, numberOfChannels: 1, sampleRate: 48000 }); // DDSP output rate
  ab.copyToChannel(norm, 0);
  stats.aiCalls++;
  return { buffer: ab, ms: performance.now() - t0, engine: 'ddsp' };
}

/** Quick conversion (pitch track -> notes -> sampled instrument). snap: 'pentatonic' | 'chromatic' | 'cmajor'. */
export async function quickTransfer(buffer, inst, { snap = PITCH_SNAP, onStatus = () => {} } = {}) {
  const t0 = performance.now();
  onStatus(`Loading ${inst} sounds…`);
  const samples = await loadInstrument(TT_INSTRUMENTS[inst].sampler);
  const notes = framesToNotes(trackPitch(buffer.getChannelData(0), buffer.sampleRate, { threshold: PITCH_YIN_THRESHOLD }),
    { minNoteMs: PITCH_MIN_NOTE_MS, snap });
  if (!notes.length) throw new Error('I could not hear a tune in this sound. Try humming or singing!');
  onStatus(`Playing it on the ${inst}…`);
  const rendered = await offline(() => {
    const s = makeSampler(samples).toDestination();
    notes.forEach(n => s.triggerAttackRelease(Tone.Frequency(n.midi, 'midi').toNote(), n.dur, n.start, n.vel));
  }, buffer.duration, 1, buffer.sampleRate);
  const out = rendered.get();
  out.copyToChannel(applyFades([out.getChannelData(0)], out.sampleRate, 15)[0], 0); // notes still ringing at the end would otherwise stop with a click
  stats.quickCalls++;
  return { buffer: out, notes, ms: performance.now() - t0, engine: 'sampler' };
}

/** Diagnostics benchmark result stored on this device (or null). */
export function aiBenchmark() {
  try { return JSON.parse(localStorage.getItem(BENCH_KEY) || 'null'); } catch { return null; }
}
/** Show the "✨ AI version" button? Only if the stored benchmark (autoBenchmark on the first P1 visit, or /diagnostics/) says DDSP works fast enough here.
 *  URL override for testing: ?ai=1 (always show) / ?ai=0 (never). */
export function aiAvailable() {
  const o = aiOverride();
  if (o !== null) return o;
  const b = aiBenchmark();
  return !!(b && b.ok && b.msPerSec < AI_MAX_MS_PER_SEC);
}

/** ?ai=1 / ?ai=0 URL override, or null. */
export function aiOverride() {
  const p = new URLSearchParams(location.search).get('ai');
  return p === '1' ? true : p === '0' ? false : null;
}

function webglRenderer() {
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    if (!gl) return null;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
  } catch { return null; }
}

const AUTO_BENCH_SEC = 2;
let autoPromise = null;
/** first-visit AI speed check, silent (nothing is played) and in the background.
 *  Same rule as /diagnostics/: the AI button shows only if DDSP renders faster than AI_MAX_MS_PER_SEC.
 *  Runs only when no result is stored on this device yet; a later /diagnostics/ run overwrites it.
 *  Result is stored in localStorage[BENCH_KEY] with source 'auto'. Not stored after a download error (retried next visit). */
export function autoBenchmark() {
  if (aiBenchmark() || aiOverride() !== null) return Promise.resolve(aiBenchmark());
  return (autoPromise ||= (async () => {
    const r = { ok: false, msPerSec: null, coldMs: null, renderer: webglRenderer(), date: new Date().toISOString(), source: 'auto', seconds: AUTO_BENCH_SEC };
    let store = true;
    try {
      if (!r.renderer) throw new Error('WebGL is not available for the AI');
      const sr = 44100, n = AUTO_BENCH_SEC * sr, notes = [196, 220, 261.63, 220];
      const hum = new AudioBuffer({ length: n, numberOfChannels: 1, sampleRate: sr });
      let ph = 0;
      hum.copyToChannel(Float32Array.from({ length: n }, (_, i) => {
        ph += 2 * Math.PI * notes[Math.min(notes.length - 1, Math.floor(i / n * notes.length))] / sr;
        return 0.3 * (Math.sin(ph) + 0.3 * Math.sin(2 * ph)) * Math.min(1, i / 2000, (n - i) / 2000);
      }), 0);
      let t = performance.now();
      await aiTransfer(hum, 'flute'); // loads SPICE + flute, first run
      r.coldMs = Math.round(performance.now() - t);
      t = performance.now();
      await aiTransfer(hum, 'flute');
      r.msPerSec = Math.round((performance.now() - t) / AUTO_BENCH_SEC);
      r.ok = true;
    } catch (e) {
      r.error = String(e.message || e);
      store = /WebGL|NaN|silence/i.test(r.error); // a real "can't do it here"; a failed download is retried next visit
    }
    r.fast = r.ok && r.msPerSec < AI_MAX_MS_PER_SEC;
    if (store && !aiBenchmark()) localStorage.setItem(BENCH_KEY, JSON.stringify(r)); // diagnostics wins if it ran meanwhile
    aiEvents.dispatchEvent(new CustomEvent('bench', { detail: r }));
    return r;
  })());
}

/** Back-compat helper (used by tests): quick mode. */
export function changeInstrument(buffer, inst, onStatus) { return quickTransfer(buffer, inst, { onStatus }); }
