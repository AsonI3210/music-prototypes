// Tone.Offline swaps Tone's GLOBAL context while it renders. Two renders running at the same time can leave the
// offline context installed as the global one ("cannot connect to an AudioNode belonging to a different audio
// context"), e.g. when P2 tracks are saved quickly one after another. All offline renders go through
// this queue, one at a time.
import Tone from './tone.js';

let chain = Promise.resolve();
/** Same arguments as Tone.Offline; resolves to the ToneAudioBuffer. */
export function offline(callback, duration, channels = 2, sampleRate) {
  const run = chain.then(() => Tone.Offline(callback, duration, channels, sampleRate));
  chain = run.catch(() => {});
  return run;
}
