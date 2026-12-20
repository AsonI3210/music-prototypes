// Clip model + registry + rendering (trim / reverse / pitch) + playback.
// Clip: {id, name, buffer, gain, semitones, keepLength, reversed, trim:{start,end}, kind:'melodic'|'percussive', color}
//   keepLength – pitch change keeps the duration (granular) instead of resampling (default)
//   buffer   – the original AudioBuffer (never modified)
//   gain     – linear volume, 1 = unchanged (applied at play time, so sliders are instant)
//   trim     – fractions 0..1 of the original buffer
//   rendered – AudioBuffer after trim/reverse/pitch (what actually plays)
import Tone from './tone.js';
import { offline } from './offline.js';
import { sliceFrac, reverseChannels, applyFades } from './audio-utils.js';
import { BAR_SECONDS } from './engine.js';

const registry = new Map();
export const clipEvents = new EventTarget(); // 'add' | 'change' | 'remove', detail = clip
let nextId = 1;

export const KIND_COLORS = { melodic: '#4f8cff', percussive: '#ff8a3d' };

function emit(type, clip) { clipEvents.dispatchEvent(new CustomEvent(type, { detail: clip })); }

export function createClip({ name, buffer, kind = 'melodic', color, gain = 1, semitones = 0, keepLength = false, reversed = false, trim, meta = {} }) {
  const ab = buffer instanceof Tone.ToneAudioBuffer ? buffer.get() : buffer;
  const clip = {
    id: `c${nextId++}`, name: name || `Sound ${nextId - 1}`, buffer: ab,
    gain, semitones, keepLength, reversed, trim: trim ? { ...trim } : { start: 0, end: 1 },
    kind, color: color || KIND_COLORS[kind], meta, rendered: ab, renderVersion: 0,
  };
  registry.set(clip.id, clip);
  const ready = (semitones || reversed || clip.trim.start > 0 || clip.trim.end < 1) ? renderClip(clip) : Promise.resolve();
  clip.ready = ready.then(() => clip);
  emit('add', clip);
  return clip;
}

export const getClip = id => registry.get(id);
export const allClips = () => [...registry.values()];

export function removeClip(id) {
  const c = registry.get(id);
  if (!c) return;
  registry.delete(id);
  emit('remove', c);
}

/** Change clip settings. Re-renders audio if trim/reverse/pitch changed. Returns a promise. */
export async function updateClip(id, patch) {
  const c = registry.get(id);
  if (!c) return;
  const needsRender = ['semitones', 'keepLength', 'reversed', 'trim'].some(k => k in patch);
  Object.assign(c, patch);
  if ('kind' in patch && !('color' in patch) && c.meta.autoColor !== false) c.color = KIND_COLORS[c.kind];
  if (needsRender) await renderClip(c);
  emit('change', c);
  return c;
}

export function duplicateClip(id) {
  const c = registry.get(id);
  if (!c) return null;
  return createClip({
    name: `${c.name} copy`, buffer: c.buffer, kind: c.kind, color: c.color, gain: c.gain,
    semitones: c.semitones, keepLength: c.keepLength, reversed: c.reversed, trim: c.trim, meta: { ...c.meta },
  });
}

function channelsOf(ab) {
  return Array.from({ length: ab.numberOfChannels }, (_, i) => ab.getChannelData(i));
}

function makeBuffer(channels, sampleRate) {
  const ab = new AudioBuffer({ length: channels[0].length, numberOfChannels: channels.length, sampleRate });
  channels.forEach((ch, i) => ab.copyToChannel(ch, i));
  return ab;
}

/** Re-render clip.rendered from clip.buffer (offline): trim -> reverse -> pitch. */
export async function renderClip(c) {
  const version = ++c.renderVersion;
  const out = await renderAudio(c.buffer, c);
  if (version === c.renderVersion) c.rendered = out; // ignore stale renders
  return c;
}

/** Pure render of an AudioBuffer with {trim, reversed, semitones, keepLength} (all optional). Never modifies `buffer`.
 *  Used by renderClip and by the shared editor (shared/editor.js) to build previews from the ORIGINAL sound. */
export async function renderAudio(buffer, { trim = { start: 0, end: 1 }, reversed = false, semitones = 0, keepLength = false } = {}) {
  const sr = buffer.sampleRate;
  let ch = sliceFrac(channelsOf(buffer), trim.start, trim.end);
  if (reversed) ch = reverseChannels(ch);
  ch = applyFades(ch, sr, 4);
  let out = makeBuffer(ch, sr);
  if (semitones) {
    const src = out;
    const rate = 2 ** (semitones / 12);
    let dur, build;
    if (keepLength) {
      // Granular pitch shift, same length. ~±5% pitch error and some warble (measured in tests).
      dur = src.duration;
      build = () => {
        const ps = new Tone.PitchShift(semitones).toDestination();
        ps.windowSize = 0.2; // most accurate setting we measured (0.03-0.1 are off by up to 20%)
        new Tone.Player(src).connect(ps).start(0);
      };
    } else {
      // Resample (tape-speed): exact pitch, higher = shorter, lower = longer (cut at 1 bar).
      dur = Math.min(BAR_SECONDS, src.duration / rate);
      build = () => { const p = new Tone.Player(src).toDestination(); p.playbackRate = rate; p.start(0); };
    }
    const rendered = await offline(build, dur, src.numberOfChannels, sr);
    out = makeBuffer(applyFades(channelsOf(rendered.get()), sr, 4), sr);
  }
  return out;
}

export function channelsOfBuffer(ab) { return channelsOf(ab); }
export function bufferFromChannels(channels, sampleRate) { return makeBuffer(channels, sampleRate); }

// ---- playback -------------------------------------------------------------
const active = new Set();

/** Schedule a clip at `time` (AudioContext seconds) into `dest`, cut at maxDur (default 1 bar). */
export function playClip(c, time, dest = Tone.getDestination(), maxDur = BAR_SECONDS, offset = 0) {
  const src = new Tone.ToneBufferSource(c.rendered);
  const g = new Tone.Gain(c.gain);
  src.chain(g, dest);
  src.onended = () => { active.delete(src); setTimeout(() => { src.dispose(); g.dispose(); }, 50); };
  active.add(src);
  if (offset >= Math.min(maxDur, c.rendered.duration)) { active.delete(src); src.dispose(); g.dispose(); return null; }
  src.start(time, offset, Math.min(maxDur, c.rendered.duration) - offset);
  return src;
}

export function stopAllClips() {
  for (const s of active) { try { s.stop(); } catch (e) { /* already stopped */ } }
  active.clear();
}

let previewSrc = null;
export async function previewClip(id) {
  const c = registry.get(id);
  if (!c) return;
  if (Tone.context.state !== 'running') await Tone.start();
  if (previewSrc) { try { previewSrc.stop(); } catch (e) { /* ignore */ } }
  previewSrc = playClip(c, Tone.now() + 0.02);
}

/** Small draggable block element for a clip (tray / palette). Data: text/plain = clip id. */
export function clipBlock(c, { onClick } = {}) {
  const el = document.createElement('div');
  el.className = 'clip-block';
  el.draggable = true;
  el.dataset.clipId = c.id;
  const paint = () => {
    el.style.background = c.color;
    el.textContent = `${c.kind === 'percussive' ? '🥁' : '🎵'} ${c.name}`;
    el.title = `${c.name} (${c.kind}) – click to hear, drag onto the grid`;
  };
  paint();
  el.addEventListener('dragstart', e => { e.dataTransfer.setData('text/plain', c.id); e.dataTransfer.effectAllowed = 'copy'; });
  el.addEventListener('click', () => onClick ? onClick(c) : previewClip(c.id));
  const onChange = e => { if (e.detail === c) paint(); };
  clipEvents.addEventListener('change', onChange);
  return el;
}
