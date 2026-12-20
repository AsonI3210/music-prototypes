// Sampled instruments (tonejs-instruments by Nicholaus Brosowsky, CC-BY 3.0) and Tone.js-hosted drum kits.
// Buffers are loaded once and cached; samplers can be built in the live OR an offline context.
import Tone from './tone.js';
import { fetchFirst } from './vendor.js';

export const TONEJS_INSTRUMENTS_URL = 'https://nbrosowsky.github.io/tonejs-instruments/samples/';
export const DRUMS_URL = 'https://tonejs.github.io/audio/drum-samples/';
export const ATTRIBUTION = 'Instrument samples: <a href="https://github.com/nbrosowsky/tonejs-instruments">tonejs-instruments</a> by Nicholaus Brosowsky, <a href="https://creativecommons.org/licenses/by/3.0/">CC-BY 3.0</a>. Drum samples: <a href="https://github.com/Tonejs/audio">Tone.js audio</a>.';

// Subset of available notes per instrument (fewer downloads; Sampler repitches between them).
export const SAMPLE_NOTES = {
  violin: ['G3', 'C4', 'E4', 'A4', 'C5', 'E5', 'A5', 'C6', 'E6', 'A6'],
  flute: ['C4', 'E4', 'A4', 'C5', 'E5', 'A5', 'C6', 'E6', 'A6'],
  trumpet: ['F3', 'A3', 'C4', 'F4', 'G4', 'D5', 'F5', 'A5', 'C6'],
  saxophone: ['D3', 'F3', 'B3', 'C4', 'E4', 'G4', 'A4', 'C5', 'E5', 'G5'],
  piano: ['C2', 'E2', 'A2', 'C3', 'E3', 'A3', 'C4', 'E4', 'A4', 'C5', 'E5', 'A5', 'C6'],
  'bass-electric': ['E1', 'G1', 'E2', 'G2', 'E3', 'G3'],
  'guitar-acoustic': ['D2', 'G2', 'C3', 'E3', 'A3', 'C4', 'E4', 'A4', 'C5'],
  'guitar-electric': ['E2', 'A2', 'C3', 'A3', 'C4', 'A4', 'C5', 'A5'],
  xylophone: ['G4', 'C5', 'G5', 'C6', 'G6', 'C7'],
  organ: ['C2', 'A2', 'C3', 'A3', 'C4', 'A4', 'C5', 'A5'],
  harp: ['D2', 'G3', 'C3', 'E3', 'A4', 'D4', 'C5', 'E5', 'G5'],
};

const cache = new Map();

// local copy (vendor/samples, vendor/drums) first, CDN fallback
async function loadBuffer(url) {
  const rel = url.startsWith(TONEJS_INSTRUMENTS_URL) ? `samples/${url.slice(TONEJS_INSTRUMENTS_URL.length)}` : `drums/${url.slice(DRUMS_URL.length)}`;
  const res = await fetchFirst(rel, url);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return Tone.getContext().decodeAudioData(await res.arrayBuffer());
}

/** -> Promise<{[note]: AudioBuffer}> (cached). */
export function loadInstrument(name) {
  if (!cache.has(name)) {
    const notes = SAMPLE_NOTES[name];
    if (!notes) throw new Error(`unknown instrument ${name}`);
    cache.set(name, Promise.all(notes.map(async n => [n, await loadBuffer(`${TONEJS_INSTRUMENTS_URL}${name}/${n}.mp3`)]))
      .then(Object.fromEntries)
      .catch(e => { cache.delete(name); throw e; }));
  }
  return cache.get(name);
}

/** Drum kit -> Promise<{kick, snare, hihat, ...: AudioBuffer}> (cached). */
export function loadDrumKit(kit = 'acoustic-kit', parts = ['kick', 'snare', 'hihat']) {
  const key = `drums:${kit}:${parts}`;
  if (!cache.has(key)) {
    cache.set(key, Promise.all(parts.map(async p => [p, await loadBuffer(`${DRUMS_URL}${kit}/${p}.mp3`)]))
      .then(Object.fromEntries)
      .catch(e => { cache.delete(key); throw e; }));
  }
  return cache.get(key);
}

/** Build a Tone.Sampler from loaded buffers (works inside Tone.Offline too). */
export function makeSampler(buffers, opts = {}) {
  return new Tone.Sampler({ urls: { ...buffers }, release: 0.6, ...opts });
}
