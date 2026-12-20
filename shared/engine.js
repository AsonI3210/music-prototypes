// Shared transport: 100 BPM, 4 bars of 4/4, 16th-note grid, play / stop / loop.
import Tone from './tone.js';
import { logEvent } from './session-log.js';

import { BPM, BARS, BEATS_PER_BAR, STEPS_PER_BAR } from './config.js';
export { BPM, BARS, BEATS_PER_BAR, STEPS_PER_BAR };
export const BAR_SECONDS = (60 / BPM) * BEATS_PER_BAR; // 2.4 s
export const LOOP_SECONDS = BAR_SECONDS * BARS;        // 9.6 s

const T = Tone.Transport;
const listeners = { start: new Set(), stop: new Set(), pause: new Set(), resume: new Set() };
let metronomeId = null;
let state = 'stopped'; // 'stopped' | 'playing' | 'paused' – set at once (Transport state changes a few ms later, when scheduled)
let clickSynth = null;

T.bpm.value = BPM;
T.timeSignature = BEATS_PER_BAR;
T.loopStart = 0;
T.loopEnd = `${BARS}m`;
T.loop = true;
// Master limiter so 4 rows playing at once don't clip.
Tone.getDestination().chain(new Tone.Limiter(-1));
// When loop is off, stop at the end of bar 4.
T.schedule(time => {
  if (!T.loop) Tone.Draw.schedule(() => engine.stop(), time);
}, `${BARS}m`);

function getClick() {
  if (!clickSynth) {
    clickSynth = new Tone.MembraneSynth({
      pitchDecay: 0.008, octaves: 2,
      envelope: { attack: 0.001, decay: 0.08, sustain: 0, release: 0.05 },
    }).toDestination();
    clickSynth.volume.value = -8;
  }
  return clickSynth;
}

export const engine = {
  Tone,
  get playing() { return T.state === 'started'; },
  get paused() { return state === 'paused'; },
  get state() { return state; },
  get loop() { return T.loop; },

  /** Must be called from a user gesture at least once (browser autoplay rules). */
  async unlock() { if (Tone.context.state !== 'running') await Tone.start(); },

  async play() {
    await this.unlock();
    if (this.playing) return;
    T.position = 0;
    T.start('+0.05');
    state = 'playing';
    logEvent('play', { loop: T.loop });
    listeners.start.forEach(f => f());
  },

  stop() {
    if (T.state === 'stopped' && state === 'stopped') return;
    T.stop();
    T.position = 0;
    state = 'stopped';
    logEvent('stop');
    listeners.stop.forEach(f => f());
  },

  /** pause at the current position (Stop still returns to the start). */
  pause() {
    if (state !== 'playing') return;
    T.pause();
    state = 'paused';
    logEvent('pause', { at: this.position() });
    listeners.pause.forEach(f => f());
  },
  async resume() {
    await this.unlock();
    if (state !== 'paused') return;
    const t = Tone.now() + 0.05;
    T.start(t);
    state = 'playing';
    logEvent('resume', { at: this.position() });
    listeners.resume.forEach(f => f(t));
  },
  /** "bar.beat" of the current position (1-based). */
  position() { const s = this.step(); return s < 0 ? '1.1' : `${Math.floor(s / 16) + 1}.${Math.floor((s % 16) / 4) + 1}`; },

  async toggle() { state !== 'stopped' ? this.stop() : await this.play(); },

  setLoop(on) { T.loop = !!on; },

  /** Playhead position 0..1 over the 4 bars. */
  progress() {
    if (T.state === 'stopped') return 0;
    return Math.min(1, Math.max(0, (T.seconds % LOOP_SECONDS) / LOOP_SECONDS));
  },

  /** Current 16th step (0..63), or -1 when stopped. */
  step() {
    return T.state !== 'stopped' ? Math.floor(this.progress() * BARS * STEPS_PER_BAR) : -1;
  },

  on(evt, fn) { listeners[evt].add(fn); return () => listeners[evt].delete(fn); },

  /** Click on every beat (accent on the downbeat) while the transport runs. */
  setMetronome(on) {
    if (on && metronomeId === null) {
      metronomeId = T.scheduleRepeat(time => {
        const beat = Math.round(T.getTicksAtTime(time) / T.PPQ) % BEATS_PER_BAR;
        getClick().triggerAttackRelease(beat === 0 ? 'C6' : 'C5', '32n', time);
      }, '4n', 0);
    } else if (!on && metronomeId !== null) {
      T.clear(metronomeId);
      metronomeId = null;
    }
  },

  /** Play `beats` clicks starting now (not on the transport). Resolves when the count-in ends.
   *  onBeat(i) is called (on the UI thread) for i = beats..1. */
  async countIn(beats = 4, onBeat = () => {}) {
    await this.unlock();
    const beat = 60 / BPM;
    const t0 = Tone.now() + 0.1;
    for (let i = 0; i < beats; i++) {
      getClick().triggerAttackRelease(i === 0 ? 'C6' : 'C5', '32n', t0 + i * beat);
      Tone.Draw.schedule(() => onBeat(beats - i), t0 + i * beat);
    }
    const endMs = (t0 + beats * beat - Tone.now()) * 1000;
    await new Promise(r => setTimeout(r, endMs));
  },

  /** Test synth: a C major arpeggio, to check that sound works at all. */
  async testSynth() {
    await this.unlock();
    const s = new Tone.Synth({ oscillator: { type: 'triangle' } }).toDestination();
    const now = Tone.now();
    ['C4', 'E4', 'G4', 'C5'].forEach((n, i) => s.triggerAttackRelease(n, '8n', now + i * 0.15));
    setTimeout(() => s.dispose(), 2000);
  },
};

/** Common transport bar for a page: Play/Stop, (Pause/Resume), Loop, Metronome, position readout. */
export function mountTransportBar(el, { pause = false } = {}) {
  el.classList.add('transport');
  el.innerHTML = `
    <button data-act="play" title="Space">▶ Play</button>
    ${pause ? '<button data-act="pause" id="pauseBtn" disabled>⏸ Pause</button>' : ''}
    <label><input type="checkbox" data-act="loop" checked> Loop</label>
    <label><input type="checkbox" data-act="metro"> Metronome</label>
    <span class="tempo">${BPM} BPM · ${BARS} bars</span>
    <span class="pos">1.1</span>`;
  const playBtn = el.querySelector('[data-act=play]');
  const pos = el.querySelector('.pos');
  const pauseBtn = el.querySelector('[data-act=pause]');
  const sync = () => {
    const running = engine.state !== 'stopped';
    playBtn.textContent = running ? '■ Stop' : '▶ Play';
    document.body.classList.toggle('is-playing', engine.playing);
    document.body.classList.toggle('is-paused', engine.paused);
    if (pauseBtn) { pauseBtn.disabled = !running; pauseBtn.textContent = engine.paused ? '▶ Resume' : '⏸ Pause'; pauseBtn.classList.toggle('on', engine.paused); }
  };
  if (pauseBtn) pauseBtn.onclick = async () => { engine.paused ? await engine.resume() : engine.pause(); sync(); };
  playBtn.onclick = async () => { await engine.toggle(); sync(); };
  el.querySelector('[data-act=loop]').onchange = e => engine.setLoop(e.target.checked);
  el.querySelector('[data-act=metro]').onchange = e => engine.setMetronome(e.target.checked);
  engine.on('start', sync);
  engine.on('stop', sync);
  engine.on('pause', sync);
  engine.on('resume', sync);
  window.addEventListener('keydown', async e => {
    if (e.code === 'Space' && !['INPUT', 'TEXTAREA', 'BUTTON', 'SELECT'].includes(e.target.tagName)) {
      e.preventDefault(); await engine.toggle(); sync();
    }
  });
  (function tick() {
    pos.textContent = engine.position();
    requestAnimationFrame(tick);
  })();
}
