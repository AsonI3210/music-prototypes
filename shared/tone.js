// Tone.js 14.7.58 is loaded as a classic <script> (UMD global) in every page:
//   <script src="../vendor/tone/Tone.js"></script> (+ CDN fallback https://unpkg.com/tone@14.7.58/build/Tone.js)
// (@magenta/music 1.23.1 expects the same global, so we keep one copy.)
const Tone = window.Tone;
if (!Tone) throw new Error('Tone.js not loaded. Add the pinned tone@14.7.58 <script> before module scripts.');
export default Tone;
export { Tone };
