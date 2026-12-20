// All tunable constants in one place. Plain ES module: also imported by Node tests.

// Per-device overrides written by /diagnostics/ (e.g. "Apply" measured latency). Browser only.
export const OVERRIDES_KEY = 'mp.config.overrides';
const OV = (() => {
  try { return (typeof window !== 'undefined' && JSON.parse(window.localStorage.getItem(OVERRIDES_KEY) || '{}')) || {}; } catch { return {}; }
})();
const ov = (name, value) => (typeof OV[name] === typeof value ? OV[name] : value);

// ---- tempo / grid ----
export const BPM = 100;               // song tempo (beats per minute)
export const BEATS_PER_BAR = 4;       // 4/4 time
export const BARS = 4;                // length of the song loop in bars
export const STEPS_PER_BAR = 16;      // 16th-note grid

// ---- mixing ----
export const ROW_GAIN = 0.5;          // gain of each grid row (4 rows can play at once); live and in the WAV export
export const EXPORT_PEAK_DB = -1;     // WAV export is scaled down if its peak is above this (the limiter alone can overshoot)

// ---- recording ----
export const MAX_BARS = 1;            // longest recording, in bars (1 bar = 2.4 s at 100 BPM)
export const COUNT_IN_BEATS = 4;      // clicks before "GO"
export const LATENCY_MS = ov('LATENCY_MS', 0); // round-trip latency (speaker -> mic). Measure + apply on /diagnostics/ (stored per device). Was: mic input latency: shifts the downbeat cut point / "Keep my timing" alignment later by this much. Tune after real-mic tests.
export const DOWNBEAT_GUARD_MS = 100; // audio before (downbeat - this) is thrown away, so count-in clicks never end up in a clip
export const RECORD_TAIL_MS = 300;    // extra recording after the last allowed moment (catches late starters in auto-trim mode)

// ---- leading-silence trim (shared/audio-utils.js findSoundStart) ----
export const TRIM_RATIO = 0.15;       // a window is "sound" if its peak >= TRIM_RATIO * loudest peak in the clip ...
export const TRIM_MIN_ABS = 0.02;     // ... and >= this absolute level (0..1 full scale). Raise if room noise triggers early starts.
export const TRIM_WINDOW_MS = 5;      // analysis window for the trim
export const TRIM_NOISE_FACTOR = 3;  // ... and >= this × the room-noise level (measured during the count-in). Higher = ignores more noise, may miss very soft sounds.
export const TRIM_ABS_FLOOR_DB = -45;  // the trim threshold never goes below this (dBFS), however quiet the room
export const MIN_CLIP_MS = 150;        // a "sound" shorter than this, or quieter than TRIM_ABS_FLOOR_DB (loudest 50 ms RMS), = "I heard nothing"
export const PREROLL_MS = 15;         // keep this much audio before the detected start (keeps the attack of the sound)

// ---- melodic / percussive guess (audio-utils guessKind) ----
export const KIND_PERIODICITY = 0.8;  // a loud frame counts as "pitched" if its normalised autocorrelation peak > this
export const KIND_SCORE = 0.5;        // clip is melodic if >= this share of loud frames are pitched
export const KIND_LOUD_RATIO = 0.25;  // frames quieter than this * loudest frame are ignored by the guess

// ---- tone transfer (shared/tonetransfer.js) ----
export const AI_MAX_MS_PER_SEC = 3000;   // the "✨ AI version" button only appears if the first-visit check in P1 (or /diagnostics/) measured DDSP faster than this (ms of render per second of audio)
export const PITCH_YIN_THRESHOLD = 0.2; // quick mode pitch tracker: lower = stricter about what counts as a pitched frame
export const PITCH_SMOOTH_MS = 150;  // quick mode: pitch is averaged over this window (≈ one vibrato cycle) so vibrato doesn't split notes
export const PITCH_HYSTERESIS = 0.75; // quick mode: stay on the current note until the pitch is this many semitones away
export const PITCH_MIN_NOTE_MS = 60;  // quick mode: notes shorter than this are dropped
export const PITCH_SNAP = 'pentatonic'; // quick mode default: 'pentatonic' = C D E G A (fits the loops); the "Keep my exact notes" toggle uses 'chromatic'

// ---- "Turn my claps into drums" ----
export const HIT_WINDOW_MS = 5;        // envelope window for onset detection
export const HIT_HOP_MS = 2;           // envelope hop (onset time is then refined to the sample)
export const HIT_REL = 0.12;           // a hit must reach this share of the loudest hit ...
export const HIT_NOISE_FACTOR = 4;     // ... and this × the quietest 10% of the clip (room noise); floor = TRIM_ABS_FLOOR_DB
export const HIT_RISE = 2.5;           // ... and rise this much above the quietest moment of the previous HIT_RISE_MS
export const HIT_RISE_MS = 30;
export const HIT_MIN_GAP_MS = 70;      // two hits closer than this count as one (a clap's flutter is one hit)
export const HIT_KICK_HZ = 1200;       // brightness (spectral centroid of the first ~20 ms) below this -> kick drum
export const HIT_HAT_HZ = 6000;        // above this -> hi-hat; in between -> snare
export const DRUM_KITS = { 'acoustic-kit': 'Rock kit', Kit8: 'Electro kit' }; // vendored kits (vendor/drums)

// ---- vision (p2) ----
export const VISION_MIN_FRAC = 0.0008;   // an object must cover at least this share of the paper view's pixels (noise filter)
// false-detection filters (each is also a researcher toggle on the P2 page):
export const VISION_MAX_FRAC = 0.10;     // ... and at most this share (≈ a 7 × 7 cm object on letter paper); bigger = a shirt / cloth -> ignored
export const VISION_LARGEST_BLOB = true; // keep only the largest connected blob per colour
export const VISION_IGNORE_EDGE = true;  // ignore blobs that touch the paper edge (arms reaching in, desk at the corners)
export const VISION_SKIN_EXCLUDE = true; // pixels in the skin-tone band below never count as any colour
export const VISION_SKIN = { hMin: 345, hMax: 40, sMin: 0.15, sMax: 0.6, vMin: 0.2 }; // hue wraps (345..360, 0..40); bright saturated reds/oranges stay
export const VISION_HAND_MASK = 'auto';  // MediaPipe Hand Landmarker mask: 'auto' = on if it runs >= VISION_HAND_MIN_FPS here, else off; true / false
export const VISION_HAND_MIN_FPS = 15;
export const VISION_HAND_DILATE = 0.35;  // the hand's convex hull grows by this share (+ 8 px) to cover finger edges and shadows
export const VISION_AUTO_WB = true;      // white-balance the paper view (paper -> neutral) before colour matching; fixes warm/cool light
export const VISION_SMOOTH = 0.35;       // explore mode: position smoothing (0..1, lower = smoother) before movement detection; ignores camera shake
export const VISION_MOVE_THRESHOLD = 0.025; // explore mode: object counts as "moving" if its smoothed position moved this far (paper units) ...
export const VISION_MOVE_WINDOW_MS = 300;   // ... within this time window
export const VISION_STILL_MS = 600;      // explore mode: sound fades out after the object was still / gone this long
export const VOLUME_MIN_DB = -24;        // y = 0 (top of paper) -> this volume; y = 1 (bottom) -> 0 dB
export const PITCH_NOTES = ['C4', 'D4', 'E4', 'G4', 'A4', 'C5', 'D5', 'E5', 'G5', 'A5']; // x left->right, C major pentatonic
