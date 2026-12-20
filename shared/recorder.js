// Mic -> AudioBuffer. Count-in, max MAX_BARS, downbeat cut, auto-trim or "keep my timing".
// Capture is an AudioWorklet on the SAME audio clock as the count-in clicks, so we know exactly
// which sample is the downbeat. Recording starts BEFORE the first click; everything before
// (downbeat + LATENCY_MS - DOWNBEAT_GUARD_MS) is thrown away, so clicks never end up in a clip.
import Tone from './tone.js';
import { engine, BAR_SECONDS, BPM, BEATS_PER_BAR } from './engine.js';
import { cutAtDownbeat, guessKind } from './audio-utils.js';
import { MAX_BARS, COUNT_IN_BEATS, LATENCY_MS, DOWNBEAT_GUARD_MS, RECORD_TAIL_MS } from './config.js';

let stream = null, source = null, analyser = null, levelBuf = null, capture = null;

const WORKLET = `
class RecCapture extends AudioWorkletProcessor {
  constructor() { super(); this.on = false; this.port.onmessage = e => { this.on = e.data === 'start'; }; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (this.on && ch) this.port.postMessage({ frame: currentFrame, data: ch.slice(0) });
    return true;
  }
}
registerProcessor('rec-capture', RecCapture);`;

/** Ask for the mic once and keep it open. Processing is off: we want the raw sound. */
export async function getMic() {
  if (stream) return stream;
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('No microphone API. Open the page over https:// (or http://localhost) in Chrome.');
  }
  stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  const ctx = Tone.getContext();
  const raw = ctx.rawContext;
  source = raw.createMediaStreamSource(stream);
  analyser = raw.createAnalyser();
  analyser.fftSize = 1024;
  levelBuf = new Float32Array(analyser.fftSize);
  source.connect(analyser);
  const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
  await ctx.addAudioWorkletModule(url, 'rec-capture');
  capture = ctx.createAudioWorkletNode('rec-capture', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
  source.connect(capture);
  const mute = raw.createGain(); mute.gain.value = 0; // keep the node pulled by the graph, silently
  capture.connect(mute); mute.connect(raw.destination);
  return stream;
}

/** Current mic peak level 0..1 (0 before the mic is open). */
export function micLevel() {
  if (!analyser) return 0;
  analyser.getFloatTimeDomainData(levelBuf);
  let p = 0;
  for (let i = 0; i < levelBuf.length; i++) p = Math.max(p, Math.abs(levelBuf[i]));
  return Math.min(1, p);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
let clickSynth = null;
const click = () => (clickSynth ||= new Tone.MembraneSynth({
  pitchDecay: 0.008, octaves: 2, envelope: { attack: 0.001, decay: 0.08, sustain: 0, release: 0.05 }, volume: -8,
}).toDestination());

/** Context time of the downbeat. If the song is playing (headphones mode), the downbeat is the next
 *  bar line that leaves room for the whole count-in, so the recording lines up with the song. */
function pickDownbeat(beats) {
  const beat = 60 / BPM;
  const now = Tone.getContext().rawContext.currentTime;
  const need = beats * beat + 0.15;
  if (!engine.playing) return { downbeat: now + need, bar: null };
  const T = Tone.Transport;
  const songSec = T.getTicksAtTime(now) / T.PPQ * beat; // seconds since transport start (not wrapped)
  const nextBarSec = Math.ceil((songSec + need) / BAR_SECONDS) * BAR_SECONDS;
  return { downbeat: now + (nextBarSec - songSec), bar: Math.round(nextBarSec / BAR_SECONDS) % 4 };
}

/**
 * Record one clip.
 * opts: keepTiming (bool), latencyMs, maxBars, countInBeats, onState(state, info)
 *   states: 'mic' | 'countin' (info = beats left) | 'recording' (info = seconds left) | 'processing' | 'done' | 'silent'
 * Resolves to {buffer, debug}: buffer = AudioBuffer or null if nothing was heard.
 * debug = {raw, sampleRate, clickIdx[], downbeatIdx, cutIdx, startIdx, keepTiming, latencyMs, guess, inputLatency}
 */
export async function recordClip({
  keepTiming = false, latencyMs = LATENCY_MS, maxBars = MAX_BARS, countInBeats = COUNT_IN_BEATS, onState = () => {},
} = {}) {
  onState('mic');
  await engine.unlock();
  await getMic();
  const raw = Tone.getContext().rawContext;
  const sr = raw.sampleRate;
  const maxSeconds = maxBars * BAR_SECONDS;
  const beat = 60 / BPM;

  // 1. start capturing now – before the first click
  const chunks = [];
  capture.port.onmessage = e => chunks.push(e.data);
  capture.port.postMessage('start');

  // 2. count-in clicks on the audio clock
  const { downbeat } = pickDownbeat(countInBeats);
  const clickTimes = [];
  for (let i = 0; i < countInBeats; i++) {
    const t = downbeat - (countInBeats - i) * beat;
    clickTimes.push(t);
    click().triggerAttackRelease(i % BEATS_PER_BAR === 0 ? 'C6' : 'C5', '32n', t);
  }
  const lat = latencyMs / 1000;
  const endTime = downbeat + lat + maxSeconds + (keepTiming ? 0.05 : RECORD_TAIL_MS / 1000);
  while (raw.currentTime < endTime) {
    const now = raw.currentTime;
    if (now < downbeat) {
      const left = Math.ceil((downbeat - now) / beat);
      onState('countin', Math.min(countInBeats, left));
    } else {
      onState('recording', Math.max(0, downbeat + maxSeconds - now));
    }
    await sleep(40);
  }
  capture.port.postMessage('stop');
  await sleep(60); // let the last chunks arrive
  onState('processing');

  // 3. assemble samples by frame number (robust to dropped/late messages)
  if (!chunks.length) throw new Error('The microphone sent no audio.');
  const first = chunks[0].frame;
  const last = chunks[chunks.length - 1];
  const data = new Float32Array(last.frame + last.data.length - first);
  for (const c of chunks) data.set(c.data, c.frame - first);
  const t0 = first / sr;
  const idx = t => Math.round((t - t0) * sr);

  // 4. cut at the downbeat, then trim (or keep timing)
  const downbeatIdx = idx(downbeat);
  const res = cutAtDownbeat(data, sr, { downbeatIndex: downbeatIdx, latencyMs, guardMs: DOWNBEAT_GUARD_MS, maxSeconds, keepTiming });
  const guess = res.data ? guessKind(res.data, sr) : null;
  const debug = {
    raw: data, sampleRate: sr, clickIdx: clickTimes.map(idx), downbeatIdx, cutIdx: res.cutIndex, startIdx: res.startIndex,
    keepTiming, latencyMs, guess, inputLatency: { baseLatency: raw.baseLatency, outputLatency: raw.outputLatency },
  };
  if (!res.data) { onState('silent'); return { buffer: null, debug }; }
  const buffer = new AudioBuffer({ length: res.data.length, numberOfChannels: 1, sampleRate: sr });
  buffer.copyToChannel(res.data, 0);
  onState('done');
  return { buffer, debug };
}

/**
 * Diagnostics: record `seconds` of mic audio while `schedule(t0)` plays something on the audio clock.
 * schedule gets the context time where scheduling may start and returns an array of context times of interest.
 * Resolves to {data, sampleRate, idx: times mapped to sample indices in data}.
 */
export async function captureWhile(seconds, schedule = () => []) {
  await engine.unlock();
  await getMic();
  const raw = Tone.getContext().rawContext;
  const sr = raw.sampleRate;
  const chunks = [];
  capture.port.onmessage = e => chunks.push(e.data);
  capture.port.postMessage('start');
  const start = raw.currentTime + 0.2;
  const times = schedule(start) || [];
  while (raw.currentTime < start + seconds) await sleep(40);
  capture.port.postMessage('stop');
  await sleep(60);
  if (!chunks.length) throw new Error('The microphone sent no audio.');
  const first = chunks[0].frame, last = chunks[chunks.length - 1];
  const data = new Float32Array(last.frame + last.data.length - first);
  for (const c of chunks) data.set(c.data, c.frame - first);
  return { data, sampleRate: sr, idx: times.map(t => Math.round((t - first / sr) * sr)) };
}

/** Measure the speaker -> mic round trip with n clicks (works on speakers, not on headphones).
 *  Resolves to {ms (median), offsetsMs[], detected, spreadMs, clickPeak}. */
export async function measureRoundTrip({ n = 8, gapSec = 0.5 } = {}) {
  // click = noise burst with an instant onset (so the detected onset is the true arrival time)
  const raw = Tone.getContext().rawContext;
  const len = Math.round(raw.sampleRate * 0.03);
  const buf = raw.createBuffer(1, len, raw.sampleRate);
  const ch = buf.getChannelData(0);
  let seed = 3;
  for (let i = 0; i < len; i++) ch[i] = (((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1) * 0.6 * Math.exp(-i / (raw.sampleRate * 0.006));
  ch[0] = 0.6; ch[1] = -0.6;
  const out = new Tone.Gain(1).toDestination();
  const { data, sampleRate: sr, idx } = await captureWhile(n * gapSec + 1, t0 => {
    const ts = Array.from({ length: n }, (_, i) => t0 + 0.3 + i * gapSec);
    ts.forEach(t => { const s = raw.createBufferSource(); s.buffer = buf; s.connect(out.input); s.start(t); });
    return ts;
  });
  setTimeout(() => out.dispose(), 500);
  // noise floor from the 250 ms before the first click
  const pre = data.subarray(Math.max(0, idx[0] - Math.round(0.25 * sr)), Math.max(0, idx[0] - Math.round(0.02 * sr)));
  let noise = 0; for (const x of pre) noise = Math.max(noise, Math.abs(x));
  const offsets = []; let clickPeak = 0;
  for (const i of idx) {
    const seg = data.subarray(Math.max(0, i), Math.min(data.length, i + Math.round(0.4 * sr)));
    let p = 0; for (const x of seg) p = Math.max(p, Math.abs(x));
    clickPeak = Math.max(clickPeak, p);
    if (p < Math.max(0.01, 4 * noise)) continue;
    const thr = Math.max(0.3 * p, 3 * noise);
    const k = seg.findIndex(x => Math.abs(x) >= thr);
    if (k >= 0) offsets.push(k / sr * 1000);
  }
  const sorted = [...offsets].sort((a, b) => a - b);
  const med = sorted.length ? sorted[sorted.length >> 1] : null;
  return {
    ms: med === null ? null : Math.round(med), offsetsMs: offsets.map(x => +x.toFixed(1)), detected: offsets.length, of: n,
    spreadMs: sorted.length ? +(sorted.at(-1) - sorted[0]).toFixed(1) : null, clickPeak: +clickPeak.toFixed(3), noisePeak: +noise.toFixed(4),
  };
}

/** Test hook: the capture worklet node (tests route the speaker output into it as a loopback). */
export function _captureNode() { return capture; }
