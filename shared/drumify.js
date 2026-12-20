// "🥁 Turn my claps into drums": every hit in a percussive clip is replaced by a sampled drum hit
// at the same moment. Hits come from detectHits (onsets, refined to the sample); each hit becomes kick / snare /
// hi-hat by brightness (spectral centroid), by loudness, or the same drum for all (classifyHits).
// Kits: the two vendored Tone.js drum kits (config DRUM_KITS). Rendering goes through the offline queue.
import Tone from './tone.js';
import { offline } from './offline.js';
import { loadDrumKit } from './instruments.js';
import { detectHits, classifyHits, toMono } from './audio-utils.js';

/** buffer: AudioBuffer (the trimmed original). -> {buffer, hits: [{time, drum, velocity, centroid}]} */
export async function drumify(buffer, { kit = 'acoustic-kit', map = 'auto' } = {}) {
  const sr = buffer.sampleRate;
  const mono = toMono(Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i)));
  const hits = classifyHits(detectHits(mono, sr), map);
  if (!hits.length) throw new Error('I could not hear any claps or taps in this sound.');
  const kitBufs = await loadDrumKit(kit);
  const rendered = await offline(() => {
    const out = new Tone.Gain(0.9).toDestination();
    for (const h of hits) {
      const g = new Tone.Gain(h.velocity).connect(out);
      new Tone.ToneBufferSource(kitBufs[h.drum]).connect(g).start(h.time);
    }
  }, buffer.duration, 1, sr);
  return { buffer: rendered.get(), hits };
}
