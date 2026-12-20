// FALLBACK (used only if the samples cannot load): 12 one-bar loops generated offline with Tone synths.
// Harmony rule: every pitched note is from the C major pentatonic set {C, D, E, G, A}
// (works for both C major and A minor), so ANY combination of loops stays consonant.
import Tone from '../shared/tone.js';
import { offline } from '../shared/offline.js';
import { BAR_SECONDS } from '../shared/engine.js';
import { createClip } from '../shared/clips.js';

const S = BAR_SECONDS / 16; // one 16th step = 0.15 s at 100 BPM
const t = step => step * S;

// ---- instruments (created inside the offline context) ---------------------
function drumKit() {
  const kick = new Tone.MembraneSynth({ pitchDecay: 0.04, octaves: 6, envelope: { attack: 0.001, decay: 0.35, sustain: 0 } }).toDestination();
  const snare = new Tone.NoiseSynth({ noise: { type: 'white' }, envelope: { attack: 0.001, decay: 0.16, sustain: 0 } })
    .connect(new Tone.Filter(1800, 'bandpass').toDestination());
  const hat = new Tone.NoiseSynth({ noise: { type: 'white' }, envelope: { attack: 0.001, decay: 0.04, sustain: 0 } })
    .connect(new Tone.Filter(8000, 'highpass').toDestination());
  const clap = new Tone.NoiseSynth({ noise: { type: 'pink' }, envelope: { attack: 0.002, decay: 0.12, sustain: 0 } })
    .connect(new Tone.Filter(1200, 'bandpass').toDestination());
  kick.volume.value = -2; snare.volume.value = -6; hat.volume.value = -16; clap.volume.value = -4;
  return {
    k: s => kick.triggerAttackRelease('C1', '8n', t(s)),
    s: s => snare.triggerAttackRelease('16n', t(s)),
    h: (s, v = 1) => hat.triggerAttackRelease('32n', t(s), v),
    c: s => clap.triggerAttackRelease('16n', t(s)),
  };
}
const bassSynth = () => {
  const b = new Tone.MonoSynth({
    oscillator: { type: 'sawtooth' }, filter: { Q: 2, type: 'lowpass' },
    envelope: { attack: 0.005, decay: 0.2, sustain: 0.5, release: 0.1 },
    filterEnvelope: { attack: 0.005, decay: 0.15, sustain: 0.3, baseFrequency: 120, octaves: 2.5 },
  }).toDestination();
  b.volume.value = -8;
  return b;
};
const padSynth = () => {
  const p = new Tone.PolySynth(Tone.Synth, { oscillator: { type: 'fatsine', spread: 20, count: 3 }, envelope: { attack: 0.3, decay: 0.3, sustain: 0.7, release: 0.6 } }).toDestination();
  p.volume.value = -14;
  return p;
};
const stabSynth = () => {
  const p = new Tone.PolySynth(Tone.Synth, { oscillator: { type: 'square8' }, envelope: { attack: 0.005, decay: 0.15, sustain: 0.1, release: 0.1 } })
    .connect(new Tone.Filter(2200, 'lowpass').toDestination());
  p.volume.value = -18;
  return p;
};
const leadSynth = () => { const s = new Tone.Synth({ oscillator: { type: 'triangle' }, envelope: { attack: 0.01, decay: 0.1, sustain: 0.6, release: 0.2 } }).toDestination(); s.volume.value = -8; return s; };
const bellSynth = () => { const s = new Tone.FMSynth({ harmonicity: 3.01, modulationIndex: 12, envelope: { attack: 0.001, decay: 0.6, sustain: 0, release: 0.4 }, modulationEnvelope: { attack: 0.001, decay: 0.3, sustain: 0 } }).toDestination(); s.volume.value = 0; return s; };
const whistleSynth = () => { const s = new Tone.Synth({ oscillator: { type: 'sine' }, envelope: { attack: 0.05, decay: 0.1, sustain: 0.8, release: 0.2 } }).toDestination(); s.volume.value = -10; return s; };

/** notes: [[step, note, lengthInSteps]] */
const play = (synth, notes) => notes.forEach(([s, n, len = 2]) => synth.triggerAttackRelease(n, len * S * 0.95, t(s)));

// ---- loop definitions -------------------------------------------------------
export const CATEGORIES = [
  { name: 'Drums', kind: 'percussive', colors: ['#e8590c', '#f76707', '#fd7e14'] },
  { name: 'Bass', kind: 'melodic', colors: ['#7048e8', '#7950f2', '#845ef7'] },
  { name: 'Chords', kind: 'melodic', colors: ['#2b8a3e', '#37b24d', '#51cf66'] },
  { name: 'Melody', kind: 'melodic', colors: ['#1971c2', '#1c7ed6', '#339af0'] },
];

export const LOOP_DEFS = [
  // Drums
  { cat: 0, name: 'Basic beat', render() { const d = drumKit(); [0, 8].forEach(d.k); [4, 12].forEach(d.s); for (let i = 0; i < 16; i += 2) d.h(i); } },
  { cat: 0, name: 'Dance beat', render() { const d = drumKit(); [0, 4, 8, 12].forEach(d.k); [4, 12].forEach(d.c); [2, 6, 10, 14].forEach(s => d.h(s)); } },
  { cat: 0, name: 'Busy beat', render() { const d = drumKit(); [0, 3, 6, 10].forEach(d.k); [4, 12].forEach(d.s); for (let i = 0; i < 16; i++) d.h(i, i % 4 === 0 ? 1 : 0.5); [15].forEach(d.c); } },
  // Bass (A, C, D, E, G only)
  { cat: 1, name: 'Low A', render() { play(bassSynth(), [[0, 'A1', 3], [3, 'A1', 3], [6, 'A1', 2], [8, 'E2', 4], [12, 'G1', 4]]); } },
  { cat: 1, name: 'Bouncy C', render() { play(bassSynth(), [[0, 'C2', 2], [2, 'C3', 2], [4, 'C2', 2], [6, 'C3', 2], [8, 'G1', 2], [10, 'G2', 2], [12, 'A1', 2], [14, 'A2', 2]]); } },
  { cat: 1, name: 'Walking', render() { play(bassSynth(), [[0, 'A1', 4], [4, 'C2', 4], [8, 'D2', 4], [12, 'E2', 4]]); } },
  // Chords (pentatonic voicings: Am7 = A C E G, C6 = C E G A)
  { cat: 2, name: 'Soft pad', render() { padSynth().triggerAttackRelease(['A3', 'C4', 'E4', 'G4'], 15 * S, 0); } },
  { cat: 2, name: 'Chord stabs', render() { const p = stabSynth(); [0, 3, 6, 10, 12].forEach(s => p.triggerAttackRelease(['C4', 'E4', 'G4', 'A4'], S, t(s))); } },
  { cat: 2, name: 'Two chords', render() { const p = padSynth(); p.volume.value = -12; p.triggerAttackRelease(['A3', 'C4', 'E4'], 7.5 * S, 0); p.triggerAttackRelease(['G3', 'C4', 'E4'], 7.5 * S, t(8)); } },
  // Melody
  { cat: 3, name: 'Sunny tune', render() { play(leadSynth(), [[0, 'E5'], [2, 'G5'], [4, 'A5'], [6, 'G5'], [8, 'E5'], [10, 'D5'], [12, 'C5', 4]]); } },
  { cat: 3, name: 'Bells', render() { play(bellSynth(), [[0, 'A5', 3], [3, 'C6', 3], [6, 'E6', 4], [10, 'D6', 2], [12, 'C6', 4]]); } },
  { cat: 3, name: 'Whistle', render() { play(whistleSynth(), [[0, 'G5', 4], [4, 'E5', 2], [6, 'D5', 2], [8, 'C5', 4], [12, 'A4', 4]]); } },
];

/** Render all loops to 1-bar AudioBuffers and register them as clips. */
export async function renderLoops() {
  const out = [];
  for (const def of LOOP_DEFS) {
    const cat = CATEGORIES[def.cat];
    const idx = LOOP_DEFS.filter(d => d.cat === def.cat).indexOf(def);
    const buffer = await offline(() => def.render(), BAR_SECONDS, 2);
    out.push(createClip({ name: def.name, buffer, kind: cat.kind, color: cat.colors[idx], meta: { category: cat.name, autoColor: false } }));
  }
  return out;
}
