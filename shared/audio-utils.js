// Pure DSP helpers on Float32Array channel data. No browser APIs, so they are
// unit-tested in Node (tests/audio-utils.test.mjs).
import { TRIM_ABS_FLOOR_DB, MIN_CLIP_MS, TRIM_RATIO, TRIM_MIN_ABS, TRIM_WINDOW_MS, TRIM_NOISE_FACTOR, PREROLL_MS, KIND_PERIODICITY, KIND_SCORE, KIND_LOUD_RATIO, PITCH_SMOOTH_MS, PITCH_HYSTERESIS,
  HIT_WINDOW_MS, HIT_HOP_MS, HIT_REL, HIT_NOISE_FACTOR, HIT_RISE, HIT_RISE_MS, HIT_MIN_GAP_MS, HIT_KICK_HZ, HIT_HAT_HZ } from './config.js';

/** Index of the first sample of "real" sound, or -1 if the clip is silent.
 *  A 5 ms window counts as sound when its peak is above max(minAbs, ratio*globalPeak). */
export function findSoundStart(data, sampleRate, { ratio = TRIM_RATIO, minAbs = TRIM_MIN_ABS, windowMs = TRIM_WINDOW_MS, prerollMs = PREROLL_MS, noisePeak = 0, noiseFactor = TRIM_NOISE_FACTOR } = {}) {
  let peak = 0;
  for (let i = 0; i < data.length; i++) { const a = Math.abs(data[i]); if (a > peak) peak = a; }
  const thr = Math.max(minAbs, 10 ** (TRIM_ABS_FLOOR_DB / 20), ratio * peak, noiseFactor * noisePeak);
  if (peak < thr) return -1;
  const win = Math.max(1, Math.round(sampleRate * windowMs / 1000));
  for (let s = 0; s < data.length; s += win) {
    const e = Math.min(data.length, s + win);
    for (let i = s; i < e; i++) {
      if (Math.abs(data[i]) >= thr) return Math.max(0, s - Math.round(sampleRate * prerollMs / 1000));
    }
  }
  return -1;
}

const minAbsOf = o => (o && o.minAbs) || TRIM_MIN_ABS;
const noiseFactorOf = o => (o && o.noiseFactor) || TRIM_NOISE_FACTOR;

/** A real sound lasts at least MIN_CLIP_MS (from its start to the end of the recording) and its loudest
 *  50 ms window has an RMS of at least TRIM_ABS_FLOOR_DB. Otherwise it is a leaked click / pop -> "I heard nothing". */
export function bigEnough(seg, sampleRate, { minMs = MIN_CLIP_MS, floorDb = TRIM_ABS_FLOOR_DB } = {}) {
  if (seg.length < sampleRate * minMs / 1000) return false;
  const w = Math.round(sampleRate * 0.05);
  let best = 0, e = 0;
  for (let i = 0; i < seg.length; i++) {
    e += seg[i] * seg[i];
    if (i >= w) e -= seg[i - w] * seg[i - w];
    if (i >= w - 1 && e > best) best = e;
  }
  const rms = Math.sqrt(Math.max(0, best) / Math.min(w, seg.length));
  return 20 * Math.log10(rms + 1e-12) >= floorDb;
}

/** Room-noise level: the 20th-percentile peak of 5 ms windows (robust to the few count-in clicks in the segment). */
export function noiseFloorPeak(data, sampleRate, windowMs = TRIM_WINDOW_MS) {
  const win = Math.max(1, Math.round(sampleRate * windowMs / 1000));
  const peaks = [];
  for (let s = 0; s + win <= data.length; s += win) {
    let p = 0;
    for (let i = s; i < s + win; i++) p = Math.max(p, Math.abs(data[i]));
    peaks.push(p);
  }
  if (!peaks.length) return 0;
  peaks.sort((a, b) => a - b);
  return peaks[Math.floor(peaks.length * 0.2)];
}

/** Mix channels to mono (for analysis). */
export function toMono(channels) {
  if (channels.length === 1) return channels[0];
  const out = new Float32Array(channels[0].length);
  for (const ch of channels) for (let i = 0; i < out.length; i++) out[i] += ch[i] / channels.length;
  return out;
}

/** Remove leading silence and cap length. Returns new channel arrays, or null if silent. */
export function trimLeadingSilence(channels, sampleRate, maxSeconds = Infinity, opts) {
  const start = findSoundStart(toMono(channels), sampleRate, opts);
  if (start < 0) return null;
  const maxLen = Math.floor(maxSeconds * sampleRate);
  const end = Math.min(channels[0].length, start + maxLen);
  return applyFades(channels.map(ch => ch.slice(start, end)), sampleRate, 3);
}

/** Slice by fractions [startFrac, endFrac) of the length. */
export function sliceFrac(channels, startFrac, endFrac) {
  const n = channels[0].length;
  const s = Math.max(0, Math.min(n, Math.floor(startFrac * n)));
  const e = Math.max(s + 1, Math.min(n, Math.floor(endFrac * n)));
  return channels.map(ch => ch.slice(s, e));
}

export function reverseChannels(channels) {
  return channels.map(ch => ch.slice().reverse());
}

/** Short linear fade in/out (in place on copies) to avoid clicks at cut points. */
export function applyFades(channels, sampleRate, ms = 5) {
  const n = Math.min(Math.floor(sampleRate * ms / 1000), Math.floor(channels[0].length / 2));
  return channels.map(src => {
    const ch = src.slice();
    for (let i = 0; i < n; i++) {
      const g = i / n;
      ch[i] *= g;
      ch[ch.length - 1 - i] *= g;
    }
    return ch;
  });
}

/** Normalised autocorrelation peak (0..1) of one frame over a 60-1000 Hz lag range. */
function periodicity(frame, sampleRate) {
  const minLag = Math.floor(sampleRate / 1000), maxLag = Math.min(Math.floor(sampleRate / 60), frame.length >> 1);
  let best = 0;
  const N = frame.length - maxLag;
  let e0 = 0;
  for (let i = 0; i < N; i++) e0 += frame[i] * frame[i];
  if (e0 === 0) return 0;
  // skip lags until the autocorrelation first dips (avoids the trivial peak near lag 0)
  let dipped = false;
  for (let lag = minLag; lag <= maxLag; lag += 1) {
    let r = 0, e1 = 0;
    for (let i = 0; i < N; i++) { r += frame[i] * frame[i + lag]; e1 += frame[i + lag] * frame[i + lag]; }
    const c = e1 > 0 ? r / Math.sqrt(e0 * e1) : 0;
    if (!dipped) { if (c < 0.5) dipped = true; continue; }
    if (c > best) best = c;
  }
  return best;
}

/** Guess whether a recording is pitched ("melodic": singing, humming, whistling)
 *  or unpitched ("percussive": claps, taps, mouth beats, table knocks).
 *  Heuristic: share of loud frames that are clearly periodic. Returns {kind, score}. */
export function guessKind(data, sampleRate) {
  // analyse at ~16 kHz for speed
  const step = Math.max(1, Math.round(sampleRate / 16000));
  const sr = sampleRate / step;
  const x = step === 1 ? data : Float32Array.from({ length: Math.floor(data.length / step) }, (_, i) => data[i * step]);
  const frameLen = 1024, hop = 512;
  const rms = [];
  for (let s = 0; s + frameLen <= x.length; s += hop) {
    let e = 0;
    for (let i = s; i < s + frameLen; i++) e += x[i] * x[i];
    rms.push(Math.sqrt(e / frameLen));
  }
  if (!rms.length) return { kind: 'percussive', score: 0 };
  const peak = Math.max(...rms);
  if (peak < 1e-4) return { kind: 'percussive', score: 0 };
  let loud = 0, periodic = 0;
  rms.forEach((r, k) => {
    if (r < KIND_LOUD_RATIO * peak) return;
    loud++;
    if (periodicity(x.subarray(k * hop, k * hop + frameLen), sr) > KIND_PERIODICITY) periodic++;
  });
  const score = loud ? periodic / loud : 0;
  return { kind: score >= KIND_SCORE ? 'melodic' : 'percussive', score };
}

/**
 * Cut a raw recording relative to the count-in downbeat (and "Keep my timing").
 *   data          – mono samples; recording started BEFORE the count-in
 *   downbeatIndex – sample index of the "GO" downbeat (from the audio clock)
 *   keepTiming    – false: drop everything before (downbeat + latency - guard), then trim leading silence
 *                   true:  clip starts exactly at downbeat + latency (the child's timing is kept)
 * Returns {data|null, cutIndex, startIndex} – indices are into the input array; data null = nothing heard.
 */
export function cutAtDownbeat(data, sampleRate, { downbeatIndex, latencyMs = 0, guardMs = 100, maxSeconds = 2.4, keepTiming = false, trimOpts = {} } = {}) {
  const lat = Math.round(latencyMs * sampleRate / 1000);
  const maxLen = Math.floor(maxSeconds * sampleRate);
  // room noise, measured during the count-in (before the cut point)
  const pre = data.subarray(0, Math.max(0, downbeatIndex + lat - Math.round(guardMs * sampleRate / 1000)));
  let noisePeak = pre.length > sampleRate * 0.2 ? noiseFloorPeak(pre, sampleRate) : 0;
  // ...unless the child was already humming/singing before GO: a voiced count-in is not room noise
  if (noisePeak > minAbsOf(trimOpts) / noiseFactorOf(trimOpts)) {
    const fr = trackPitch(pre.subarray(Math.max(0, pre.length - sampleRate)), sampleRate, { hopMs: 20, gate: 0 });
    if (fr.length && fr.filter(f => f.f0 > 0).length / fr.length > 0.5) noisePeak = 0;
  }
  trimOpts = { noisePeak, ...trimOpts };
  if (keepTiming) {
    const start = Math.max(0, downbeatIndex + lat);
    const seg = data.slice(start, start + maxLen);
    const heard = seg.length && findSoundStart(seg, sampleRate, trimOpts) >= 0 && bigEnough(seg, sampleRate);
    return { data: heard ? applyFades([seg], sampleRate, 3)[0] : null, cutIndex: start, startIndex: start, noisePeak };
  }
  const cut = Math.max(0, downbeatIndex + lat - Math.round(guardMs * sampleRate / 1000));
  const rest = data.subarray(cut);
  const s = findSoundStart(rest, sampleRate, trimOpts);
  if (s < 0) return { data: null, cutIndex: cut, startIndex: -1, noisePeak };
  const seg = rest.slice(s, s + maxLen);
  if (!bigEnough(seg, sampleRate)) return { data: null, cutIndex: cut, startIndex: -1, noisePeak, tooSmall: true };
  return { data: applyFades([seg], sampleRate, 3)[0], cutIndex: cut, startIndex: cut + s, noisePeak };
}

/** YIN-style pitch tracker (fallback tone transfer). Returns frames [{t, f0 (Hz, 0 = unvoiced), rms}] every hopMs. */
export function trackPitch(data, sampleRate, { hopMs = 10, threshold = 0.2, fmin = 70, fmax = 1000, gate = 0.1 } = {}) {
  const step = Math.max(1, Math.round(sampleRate / 16000));
  const sr = sampleRate / step;
  const x = step === 1 ? data : Float32Array.from({ length: Math.floor(data.length / step) }, (_, i) => data[i * step]);
  const W = 512, hop = Math.round(sr * hopMs / 1000);
  const tauMin = Math.floor(sr / fmax), tauMax = Math.min(Math.floor(sr / fmin), W - 1);
  const frames = [];
  const d = new Float32Array(tauMax + 1);
  for (let s = 0; s + W + tauMax < x.length; s += hop) {
    let e = 0;
    for (let i = s; i < s + W; i++) e += x[i] * x[i];
    const rms = Math.sqrt(e / W);
    let f0 = 0;
    // difference function + cumulative mean normalisation
    let run = 0;
    for (let tau = 1; tau <= tauMax; tau++) {
      let sum = 0;
      for (let i = 0; i < W; i++) { const df = x[s + i] - x[s + i + tau]; sum += df * df; }
      run += sum;
      d[tau] = run ? sum * tau / run : 1;
    }
    for (let tau = tauMin; tau <= tauMax; tau++) {
      if (d[tau] < threshold) {
        while (tau + 1 <= tauMax && d[tau + 1] < d[tau]) tau++;
        // parabolic interpolation
        const a = d[tau - 1], b = d[tau], c = tau + 1 <= tauMax ? d[tau + 1] : b;
        const shift = (a - c) / (2 * (a - 2 * b + c) || 1);
        f0 = sr / (tau + (Number.isFinite(shift) ? shift : 0));
        break;
      }
    }
    frames.push({ t: s / sr, f0, rms });
  }
  const maxRms = Math.max(1e-9, ...frames.map(f => f.rms));
  for (const f of frames) if (f.rms < gate * maxRms) f.f0 = 0;
  return frames;
}

const SNAP_SETS = { chromatic: null, cmajor: [0, 2, 4, 5, 7, 9, 11], pentatonic: [0, 2, 4, 7, 9] };
const snapMidi = (m, mode) => {
  const set = SNAP_SETS[mode];
  const r = Math.round(m);
  if (!set) return r;
  let best = r, bd = 99;
  for (let c = r - 3; c <= r + 3; c++) if (set.includes(((c % 12) + 12) % 12) && Math.abs(c - m) < bd) { bd = Math.abs(c - m); best = c; }
  return best;
};

/** Turn pitch frames into notes [{start, dur, midi, vel}] (seconds). Median-smooths, snaps, drops short blips. */
export function framesToNotes(frames, { minNoteMs = 60, snap = 'chromatic', hopMs = 10, smoothMs = PITCH_SMOOTH_MS, hysteresis = PITCH_HYSTERESIS } = {}) {
  const raw = frames.map(f => (f.f0 > 0 ? 69 + 12 * Math.log2(f.f0 / 440) : null));
  // 1. fix octave jumps / outliers with a short median
  const med = raw.map((m, i) => {
    if (m === null) return null;
    const w = raw.slice(Math.max(0, i - 2), i + 3).filter(v => v !== null).sort((a, b) => a - b);
    return w[w.length >> 1];
  });
  // 2. moving average over ~one vibrato cycle, only within a voiced stretch
  const half = Math.max(0, Math.round(smoothMs / hopMs / 2));
  const smooth = med.map((m, i) => {
    if (m === null) return null;
    let sum = 0, n = 0;
    // stop at unvoiced frames and at real note changes (a jump between frames; vibrato moves < 0.3 st per 10 ms)
    const jump = (a, b) => med[a] === null || med[b] === null || Math.abs(med[a] - med[b]) > 0.45;
    sum += m; n++;
    for (let k = i - 1; k >= Math.max(0, i - half) && !jump(k, k + 1); k--) { sum += med[k]; n++; }
    for (let k = i + 1; k <= Math.min(med.length - 1, i + half) && !jump(k - 1, k); k++) { sum += med[k]; n++; }
    return sum / n;
  });
  // 3. snap with hysteresis: keep the current note until the pitch is clearly elsewhere
  let cur = null;
  const snapped = smooth.map(m => {
    if (m === null) { cur = null; return null; }
    const cand = snapMidi(m, snap);
    if (cur === null || (cand !== cur && Math.abs(m - cur) > hysteresis)) cur = cand;
    return cur;
  });
  const maxRms = Math.max(1e-9, ...frames.map(f => f.rms));
  const notes = [];
  let note = null;
  const hop = hopMs / 1000;
  snapped.forEach((m, i) => {
    if (note && m === note.midi) { note.end = frames[i].t + hop; note.rmsSum += frames[i].rms; note.n++; return; }
    if (note) notes.push(note);
    note = m === null ? null : { midi: m, start: frames[i].t, end: frames[i].t + hop, rmsSum: frames[i].rms, n: 1 };
  });
  if (note) notes.push(note);
  const kept = notes.filter(n => (n.end - n.start) * 1000 >= minNoteMs);
  // merge same-pitch notes separated by tiny gaps (< 40 ms)
  const merged = [];
  for (const n of kept) {
    const p = merged[merged.length - 1];
    if (p && p.midi === n.midi && n.start - p.end < 0.04) { p.end = n.end; p.rmsSum += n.rmsSum; p.n += n.n; } else merged.push({ ...n });
  }
  return merged.map(n => ({ start: n.start, dur: n.end - n.start, midi: n.midi, vel: Math.min(1, 0.3 + 0.7 * (n.rmsSum / n.n) / maxRms) }));
}

// ---- "Turn my claps into drums" ---------------------------------------------------

/** In-place radix-2 FFT (re, im: Float64Array, length = power of 2). */
export function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }
}

/** Spectral centroid (Hz) of ~20 ms of `data` starting at sample `start` (Hann window, magnitude-weighted). */
export function spectralCentroid(data, sampleRate, start, ms = 20, maxHz = 10000) { // band-limited: same scale at 16/44.1/48 kHz, ignores mic hiss
  let n = 256;
  while (n < (ms / 1000) * sampleRate) n <<= 1;
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let i = 0; i < n; i++) re[i] = (data[start + i] || 0) * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / n));
  fft(re, im);
  let num = 0, den = 0;
  for (let k = 1; k < n / 2 && k * sampleRate / n <= maxHz; k++) { const m = Math.hypot(re[k], im[k]); num += m * k * sampleRate / n; den += m; }
  return den > 0 ? num / den : 0;
}

/** Onset detection for percussive clips. -> [{time (s), index, peak, centroid}] in time order. */
export function detectHits(data, sampleRate, {
  windowMs = HIT_WINDOW_MS, hopMs = HIT_HOP_MS, rel = HIT_REL, noiseFactor = HIT_NOISE_FACTOR, rise = HIT_RISE,
  riseMs = HIT_RISE_MS, minGapMs = HIT_MIN_GAP_MS, floorDb = TRIM_ABS_FLOOR_DB,
} = {}) {
  const hop = Math.max(1, Math.round(hopMs / 1000 * sampleRate)), win = Math.max(hop, Math.round(windowMs / 1000 * sampleRate));
  const env = [];
  for (let s = 0; s + win <= data.length; s += hop) {
    let p = 0;
    for (let i = s; i < s + win; i++) { const a = Math.abs(data[i]); if (a > p) p = a; }
    env.push(p);
  }
  if (!env.length) return [];
  const sorted = [...env].sort((a, b) => a - b);
  const noise = sorted[Math.floor(sorted.length * 0.1)], loud = sorted[sorted.length - 1];
  const thr = Math.max(10 ** (floorDb / 20), rel * loud, noiseFactor * noise);
  const back = Math.max(1, Math.round(riseMs / hopMs)), gap = Math.round(minGapMs / hopMs);
  const hits = [];
  let last = -Infinity;
  for (let f = 0; f < env.length; f++) {
    if (env[f] < thr || f - last < gap) continue;
    let lo = Infinity;
    for (let k = Math.max(0, f - back); k < f; k++) lo = Math.min(lo, env[k]);
    if (f > 0 && env[f] < rise * lo) continue;
    // refine to the sample: first sample >= 30% of the hit's peak (peak = loudest sample in the next 20 ms)
    const s0 = Math.max(0, f * hop - win), s1 = Math.min(data.length, f * hop + win + Math.round(0.02 * sampleRate));
    let pk = 0;
    for (let i = s0; i < s1; i++) pk = Math.max(pk, Math.abs(data[i]));
    let idx = s0;
    while (idx < s1 && Math.abs(data[idx]) < 0.3 * pk) idx++;
    let peak = 0;
    for (let i = idx; i < Math.min(data.length, idx + Math.round(0.05 * sampleRate)); i++) peak = Math.max(peak, Math.abs(data[i]));
    hits.push({ time: idx / sampleRate, index: idx, peak, centroid: spectralCentroid(data, sampleRate, idx) });
    last = f;
  }
  return hits;
}

/** Which drum for each hit. map: 'auto' (by brightness) | 'loudness' | 'kick' | 'snare' | 'hihat' (same drum for all). */
export function classifyHits(hits, map = 'auto', { kickHz = HIT_KICK_HZ, hatHz = HIT_HAT_HZ } = {}) {
  const maxPeak = Math.max(1e-9, ...hits.map(h => h.peak));
  return hits.map(h => {
    let drum;
    if (map === 'kick' || map === 'snare' || map === 'hihat') drum = map;
    else if (map === 'loudness') { const r = h.peak / maxPeak; drum = r >= 0.7 ? 'kick' : r >= 0.4 ? 'snare' : 'hihat'; }
    else drum = h.centroid < kickHz ? 'kick' : h.centroid > hatHz ? 'hihat' : 'snare';
    return { ...h, drum, velocity: Math.min(1, 0.35 + 0.65 * (h.peak / maxPeak)) };
  });
}
