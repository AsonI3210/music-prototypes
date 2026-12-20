// WAV export: render the 4-bar song offline and download it as 16-bit WAV.
import Tone from './tone.js';
import { offline } from './offline.js';
import { LOOP_SECONDS, BAR_SECONDS } from './engine.js';
import { getClip } from './clips.js';
import { logEvent, downloadBlob, downloadLog, stamp, withTag, mountSessionPrompt } from './session-log.js';
import { ROW_GAIN, EXPORT_PEAK_DB } from './config.js';

/** Offline render of a Grid's placements (same gains as live playback: clip gain x ROW_GAIN, limiter), peak-safe. */
export async function renderGrid(grid, { sampleRate = 44100 } = {}) {
  const placements = grid.toJSON();
  const out = await offline(() => {
    const limiter = new Tone.Limiter(-1).toDestination();
    for (const { bar, clipId } of placements) {
      const c = getClip(clipId);
      if (!c) continue;
      const src = new Tone.ToneBufferSource(c.rendered);
      src.chain(new Tone.Gain(c.gain * ROW_GAIN), limiter);
      src.start(bar * BAR_SECONDS, 0, Math.min(BAR_SECONDS, c.rendered.duration));
    }
  }, LOOP_SECONDS, 2, sampleRate);
  return peakSafe(out.get());
}

/** Scale an AudioBuffer down (in place) if its peak is above EXPORT_PEAK_DB; 5 ms fade at both ends so the WAV loops without a click. */
export function peakSafe(ab, maxDb = EXPORT_PEAK_DB) {
  const f = Math.round(ab.sampleRate * 0.005);
  for (let c = 0; c < ab.numberOfChannels; c++) { const d = ab.getChannelData(c); for (let i = 0; i < f; i++) { d[i] *= i / f; d[d.length - 1 - i] *= i / f; } }
  const lim = 10 ** (maxDb / 20);
  let peak = 0;
  for (let c = 0; c < ab.numberOfChannels; c++) for (const x of ab.getChannelData(c)) peak = Math.max(peak, Math.abs(x));
  if (peak > lim) for (let c = 0; c < ab.numberOfChannels; c++) { const d = ab.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] *= lim / peak; }
  return ab;
}

/** AudioBuffer -> WAV Blob (16-bit PCM, interleaved). */
export function encodeWav(ab) {
  const nCh = ab.numberOfChannels, n = ab.length, sr = ab.sampleRate;
  const buf = new ArrayBuffer(44 + n * nCh * 2);
  const v = new DataView(buf);
  const str = (o, s) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, 36 + n * nCh * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, nCh, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * nCh * 2, true); v.setUint16(32, nCh * 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, n * nCh * 2, true);
  const chans = Array.from({ length: nCh }, (_, i) => ab.getChannelData(i));
  let o = 44;
  for (let i = 0; i < n; i++) for (let c = 0; c < nCh; c++) { const s = Math.max(-1, Math.min(1, chans[c][i])); v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true); o += 2; }
  return new Blob([buf], { type: 'audio/wav' });
}

/** Adds "💾 Export song (WAV)" and "📋 Download session log (JSON)" buttons. render() -> Promise<AudioBuffer>. */
export function mountExportButtons(el, { page, render }) {
  mountSessionPrompt(); // every prototype page has export buttons
  const wrap = document.createElement('span');
  wrap.className = 'researcher-only'; // export/log are researcher controls
  wrap.innerHTML = '<button data-x="wav">💾 Export song (WAV)</button> <button data-x="log">📋 Download session log (JSON)</button>';
  el.appendChild(wrap);
  const wavBtn = wrap.querySelector('[data-x=wav]');
  wavBtn.onclick = async () => {
    wavBtn.disabled = true;
    const label = wavBtn.textContent;
    wavBtn.textContent = '⏳ Rendering…';
    try {
      const ab = await render();
      downloadBlob(encodeWav(ab), `${withTag(page)}-song-${stamp()}.wav`);
      logEvent('export', { seconds: +ab.duration.toFixed(2) });
    } catch (e) { console.warn(e); alert(`Export failed: ${e.message}`); } finally { wavBtn.disabled = false; wavBtn.textContent = label; }
  };
  wrap.querySelector('[data-x=log]').onclick = () => { logEvent('download-log'); downloadLog(page); };
}
