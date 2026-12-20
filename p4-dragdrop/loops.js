// 12 one-bar loops at 100 BPM built from SAMPLED instruments (tonejs-instruments, CC-BY 3.0)
// and Tone.js-hosted drum kits. Pop-style patterns.
// Harmony rule (unchanged): every pitched note is from {C, D, E, G, A}, so any combination is consonant.
// If samples fail to load, falls back to the synth loops in loops-synth.js.
import Tone from '../shared/tone.js';
import { offline } from '../shared/offline.js';
import { BAR_SECONDS } from '../shared/engine.js';
import { createClip } from '../shared/clips.js';
import { loadInstrument, loadDrumKit, makeSampler } from '../shared/instruments.js';
import { applyFades } from '../shared/audio-utils.js';
import * as synthLoops from './loops-synth.js';

const S = BAR_SECONDS / 16; // one 16th step = 0.15 s
const t = step => step * S;
const PENTATONIC = new Set(['C', 'D', 'E', 'G', 'A']);

export const CATEGORIES = synthLoops.CATEGORIES;

// ---- helpers used inside Tone.Offline ----------------------------------------------
/** drums: {part: [[step, velocity], ...]}; retune = semitones (playback rate, editor) */
function drums(kit, hits, retune = 0) {
  const out = new Tone.Gain(1).toDestination();
  for (const [part, list] of Object.entries(hits)) {
    for (const [step, vel = 1] of list) {
      const g = new Tone.Gain(vel).connect(out);
      const src = new Tone.ToneBufferSource(kit[part]).connect(g);
      if (retune) src.playbackRate.value = 2 ** (retune / 12);
      src.start(t(step));
    }
  }
}
/** notes: [[step, note | [notes], lengthInSteps, velocity]] */
function notes(samples, list, { strum = 0, release = 0.4, volume = 0 } = {}) {
  const s = makeSampler(samples, { release, volume }).toDestination();
  for (const [step, n, len = 2, vel = 0.9] of list) {
    const chord = Array.isArray(n) ? n : [n];
    chord.forEach((note, i) => s.triggerAttackRelease(note, len * S * 0.95, t(step) + i * strum, vel));
  }
}
const allNotes = list => list.flatMap(([, n]) => (Array.isArray(n) ? n : [n]));

// ---- loop definitions ------------------------------------------------------------------
const hats8 = [0, 2, 4, 6, 8, 10, 12, 14].map(s => [s, s % 4 === 0 ? 0.7 : 0.45]);
const hats16 = Array.from({ length: 16 }, (_, s) => [s, s % 4 === 0 ? 0.65 : s % 2 === 0 ? 0.4 : 0.22]);
const AM7 = ['A3', 'C4', 'E4', 'G4'];
const C6 = ['C3', 'G3', 'C4', 'E4', 'A4'];

export const LOOP_DEFS = [
  // Drums
  { cat: 0, name: 'Pop beat', kit: 'acoustic-kit', hits: { kick: [[0], [8], [10, 0.8]], snare: [[4], [12]], hihat: hats8 } },
  { cat: 0, name: 'Dance beat', kit: 'Kit8', hits: { kick: [[0], [4], [8], [12]], snare: [[4, 0.9], [12, 0.9]], hihat: [[2, 0.8], [6, 0.8], [10, 0.8], [14, 0.8], [15, 0.3]] } },
  { cat: 0, name: 'Funky beat', kit: 'acoustic-kit', hits: { kick: [[0], [3, 0.8], [7, 0.7], [10, 0.9]], snare: [[4], [12], [14, 0.25]], hihat: hats16 } },
  // Bass (electric bass; syncopated)
  { cat: 1, inst: 'bass-electric', name: 'Bouncy bass', notes: [[0, 'A1', 3], [3, 'A1', 2], [6, 'C2', 2], [8, 'A1', 2], [11, 'G1', 2], [14, 'E2', 2]] },
  { cat: 1, inst: 'bass-electric', name: 'Octave bass', notes: [[0, 'C2', 2], [2, 'C3', 1, 0.7], [4, 'C2', 2], [6, 'G1', 2], [8, 'A1', 2], [10, 'A2', 1, 0.7], [12, 'G1', 2], [14, 'E2', 2]] },
  { cat: 1, inst: 'bass-electric', name: 'Walking bass', notes: [[0, 'A1', 3], [3, 'C2', 3], [6, 'D2', 2], [8, 'E2', 3], [11, 'G2', 3], [14, 'A2', 2]] },
  // Chords
  { cat: 2, inst: 'piano', name: 'Piano stabs', notes: [[0, AM7, 1.5], [3, AM7, 1.5, 0.7], [6, AM7, 1.5], [10, AM7, 1.5, 0.7], [12, AM7, 2]], opts: { release: 0.2 } },
  { cat: 2, inst: 'guitar-acoustic', name: 'Guitar strum', notes: [[0, C6, 5], [6, C6, 2, 0.6], [8, C6, 5], [14, C6, 2, 0.6]], opts: { strum: 0.018, release: 0.3 } },
  { cat: 2, inst: 'piano', name: 'Arpeggio', notes: ['A3', 'C4', 'E4', 'G4', 'A4', 'G4', 'E4', 'C4', 'A3', 'C4', 'E4', 'G4', 'A4', 'G4', 'E4', 'D4'].map((n, i) => [i, n, 1.5, i % 4 === 0 ? 0.85 : 0.6]), opts: { release: 0.5 } },
  // Melody (catchy pentatonic hooks)
  { cat: 3, inst: 'piano', name: 'Piano hook', notes: [[0, 'E5', 1], [2, 'G5', 1], [3, 'A5', 2], [6, 'G5', 1], [8, 'E5', 2], [10, 'D5', 1], [11, 'C5', 2], [14, 'D5', 2]] },
  { cat: 3, inst: 'xylophone', name: 'Xylophone', notes: [[0, 'C6', 2], [2, 'D6', 1], [3, 'E6', 2], [6, 'G6', 2], [8, 'E6', 2], [10, 'D6', 1], [11, 'C6', 2], [14, 'A5', 2]] },
  { cat: 3, inst: 'flute', name: 'Flute tune', notes: [[0, 'A5', 3], [3, 'G5', 1], [4, 'E5', 2], [6, 'G5', 2], [8, 'D5', 3], [11, 'E5', 1], [12, 'C5', 4]], opts: { release: 0.3 } },
];

// Every pitched note must be in C major pentatonic (checked at load; also unit-checked by tests).
for (const d of LOOP_DEFS) if (d.notes) for (const n of allNotes(d.notes)) if (!PENTATONIC.has(n[0])) throw new Error(`${d.name}: ${n} not in C D E G A`);

// Level balancing: each loop is scaled to a target RMS per category, capped by a peak limit.
const TARGET_RMS_DB = [-17, -17, -19, -18]; // drums, bass, chords, melody
const MAX_PEAK = 0.85;

// Loaded sample assets (instrument -> buffers, 'kit:<name>' -> drum buffers); kept for the editor's re-renders.
const assets = {};

/** a loop definition re-timed and transposed, still 1 bar on the 16-step grid.
 *  speed 2 = the pattern twice per bar (each half-length); speed 0.5 = the first half of the pattern, stretched over the bar.
 *  Steps scale, so every note stays on the grid and keeps its pitch. semitones transposes pitched notes (drums: retuned hits). */
export function variantDef(def, { semitones = 0, speed = 1 } = {}) {
  const retime = list => (speed === 2 ? [...list.map(e => [e[0] / 2, ...e.slice(1)]), ...list.map(e => [e[0] / 2 + 8, ...e.slice(1)])]
    : speed === 0.5 ? list.filter(e => e[0] < 8).map(e => [e[0] * 2, ...e.slice(1)]) : list);
  if (def.kit) return { ...def, hits: Object.fromEntries(Object.entries(def.hits).map(([p, l]) => [p, retime(l)])), retune: semitones };
  const tr = n => (semitones ? Tone.Frequency(n).transpose(semitones).toNote() : n);
  const notes = retime(def.notes).map(([step, n, len = 2, vel = 0.9]) => [step, Array.isArray(n) ? n.map(tr) : tr(n), len * speed ** -1, vel]);
  return { ...def, notes };
}

/** One bar of a (variant) loop definition, rendered offline -> AudioBuffer (stereo, unscaled). */
async function renderDefBar(def) {
  const rendered = await offline(() => {
    if (def.kit) drums(assets[`kit:${def.kit}`], def.hits, def.retune || 0);
    else notes(assets[def.inst], def.notes, def.opts);
  }, BAR_SECONDS, 2);
  return rendered.get();
}

/** Scale by g (capped at MAX_PEAK), fade the ends -> new AudioBuffer. */
function finish(ab, g) {
  const ch = [ab.getChannelData(0), ab.getChannelData(1)];
  let peak = 1e-6;
  for (const c of ch) for (const x of c) peak = Math.max(peak, Math.abs(x));
  const gg = Math.min(g, MAX_PEAK / peak);
  const faded = applyFades(ch.map(c => c.map(x => x * gg)), ab.sampleRate, 8); // no click at the loop point
  const buffer = new AudioBuffer({ length: ab.length, numberOfChannels: 2, sampleRate: ab.sampleRate });
  faded.forEach((c, i) => buffer.copyToChannel(c, i));
  return buffer;
}

/** Editor render (P4): loop `index` with {semitones, speed}, at the same level scaling as the original loop. */
export async function renderLoopVariant(index, opts, levelGain) {
  return finish(await renderDefBar(variantDef(LOOP_DEFS[index], opts)), levelGain);
}

/** Render all loops as clips. onProgress(done, total, label). Falls back to synth loops on any load error. */
export async function renderLoops(onProgress = () => {}) {
  const needed = [...new Set(LOOP_DEFS.map(d => d.inst || `kit:${d.kit}`))];
  let loaded = 0;
  try {
    await Promise.all(needed.map(async k => {
      assets[k] = k.startsWith('kit:') ? await loadDrumKit(k.slice(4)) : await loadInstrument(k);
      onProgress(++loaded, needed.length, k.replace('kit:', 'drums: '));
    }));
  } catch (e) {
    console.warn('Samples failed to load, using synth loops instead:', e);
    onProgress(needed.length, needed.length, 'samples unavailable – using synth sounds');
    const clips = await synthLoops.renderLoops();
    clips.forEach(c => { c.meta.fallback = true; });
    return clips;
  }
  const out = [];
  for (const [index, def] of LOOP_DEFS.entries()) {
    const cat = CATEGORIES[def.cat];
    const idx = LOOP_DEFS.filter(d => d.cat === def.cat).indexOf(def);
    const ab = await renderDefBar(def);
    const ch = [ab.getChannelData(0), ab.getChannelData(1)];
    let peak = 1e-6, sum = 0;
    for (const c of ch) for (const x of c) { peak = Math.max(peak, Math.abs(x)); sum += x * x; }
    const rms = Math.sqrt(sum / (ch.length * ch[0].length)) || 1e-6;
    const g = Math.min(10 ** (TARGET_RMS_DB[def.cat] / 20) / rms, MAX_PEAK / peak);
    const buffer = finish(ab, g);
    out.push(createClip({ name: def.name, buffer, kind: cat.kind, color: cat.colors[idx], meta: { category: cat.name, autoColor: false, instrument: def.inst || def.kit, loop: index, levelGain: g } }));
  }
  return out;
}
