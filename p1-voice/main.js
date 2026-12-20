import { engine, mountTransportBar } from '../shared/engine.js';
import { createClip, clipBlock, previewClip, clipEvents, getClip } from '../shared/clips.js';
import { Grid } from '../shared/grid.js';
import { recordClip, micLevel } from '../shared/recorder.js';
import { showDebug } from './debug.js';
import { logEvent } from '../shared/session-log.js';
import { mountExportButtons, renderGrid } from '../shared/export.js';
import { mountEditor } from './editor.js';

const ROWS = [
  { label: 'Beat', icon: '🥁', prompt: 'Make a beat with claps or your mouth!', kind: 'percussive' },
  { label: 'Melody', icon: '🎵', prompt: 'Sing or hum a little tune!', kind: 'melodic' },
  { label: 'Bass', icon: '🐻', prompt: 'Make a big, low sound like a bear: bum… bum… bum!', kind: 'melodic' },
  { label: 'Free', icon: '✨', prompt: 'Any sound you like! Tap the table, shake your keys, whistle…', kind: null },
];

mountTransportBar(document.getElementById('transport'));

// Recording options
const opts = document.createElement('span');
opts.innerHTML = `<label title="With headphones the song keeps playing while you record, so you can play along">
  <input type="checkbox" id="headphones"> 🎧 Headphones on</label>
  <label title="Line the sound up with the count-in instead of starting it at your first sound">
  <input type="checkbox" id="keepTiming"> Keep my timing</label>`;
document.getElementById('transport').appendChild(opts);
const headphones = document.getElementById('headphones');
const keepTiming = document.getElementById('keepTiming');

let recording = false;
const counters = {};
const headers = ROWS.map((row, r) => {
  const h = document.createElement('div');
  h.className = 'rowhead';
  h.innerHTML = `<b>${row.icon} ${row.label}</b><small>${row.prompt}</small>
    <div class="recline"><button class="rec">🎤 Record</button><span class="status"></span></div>
    <div class="level"><i></i></div>`;
  const btn = h.querySelector('.rec'), status = h.querySelector('.status'), level = h.querySelector('.level i');
  btn.onclick = async () => {
    if (recording) return;
    recording = true;
    // Headphones off: stop the song (no speaker bleed). On: keep it playing (start it if needed) to record over it.
    if (!headphones.checked) engine.stop();
    else if (!engine.playing) await engine.play();
    document.querySelectorAll('.rec').forEach(b => { b.disabled = true; });
    btn.classList.add('busy');
    let meterOn = true;
    (function meter() { level.style.width = `${micLevel() * 100}%`; if (meterOn) requestAnimationFrame(meter); else level.style.width = '0'; })();
    try {
      const { buffer, debug } = await recordClip({
        keepTiming: keepTiming.checked,
        onState: (st, info) => {
          status.textContent = {
            mic: 'Getting the microphone…', countin: `Get ready… ${info}`, recording: `🔴 GO! ${info?.toFixed(1)}s`,
            processing: 'Saving…', done: '✅ Got it!', silent: '🤫 I heard nothing. Try louder!',
          }[st] || '';
        },
      });
      if (buffer) {
        counters[row.label] = (counters[row.label] || 0) + 1;
        const guess = debug.guess;
        const kind = row.kind || guess.kind;
        const clip = createClip({ name: `${row.label} ${counters[row.label]}`, buffer, kind, meta: { row: r, guess } });
        logEvent('record', { row: row.label, clip: clip.id, name: clip.name, seconds: +buffer.duration.toFixed(2), kind, guess: guess.kind, guessScore: +guess.score.toFixed(2), keepTiming: keepTiming.checked, headphones: headphones.checked });
        const bar = grid.firstEmptyBar(r); // also auto-place in the first empty bar of its row
        if (bar >= 0) grid.place(r, bar, clip.id);
        selectClip(clip);
      }
      if (!buffer) logEvent('record', { row: row.label, clip: null, silent: true, keepTiming: keepTiming.checked, headphones: headphones.checked });
      showDebug(debug, { row: row.label, kindUsed: !buffer ? 'nothing heard' : row.kind ? `${row.kind} (from row)` : `${debug.guess.kind} (guess)` });
    } catch (err) {
      console.warn(err);
      status.textContent = `⚠️ ${err.name === 'NotAllowedError' ? 'Please allow the microphone' : err.message}`;
    } finally {
      meterOn = false;
      recording = false;
      btn.classList.remove('busy');
      document.querySelectorAll('.rec').forEach(b => { b.disabled = false; });
    }
  };
  return h;
});

const grid = new Grid(document.getElementById('grid'), {
  rows: ROWS.map((row, r) => ({ label: row.label, header: headers[r] })),
  // clicking a block in the song opens the editor on it (✕ removes it)
  onSelect: id => { const c = getClip(id); if (!c) return; previewClip(id); selectClip(c); logEvent('select', { clip: id, name: c.name, from: 'grid' }); },
});

// ---- My sounds tray -------------------------------------------------------
const tray = document.getElementById('tray');
// Saved custom blocks go into the next empty bar of the source clip's row (tray only if full, no message).
function placeResult(c, src) {
  const onGrid = grid.toJSON().find(p => p.clipId === src.id);
  const row = onGrid ? onGrid.row : src.meta.row;
  if (row === undefined) return null;
  const bar = grid.firstEmptyBar(row);
  if (bar < 0) return null;
  grid.place(row, bar, c.id);
  return { row, bar };
}
const editor = mountEditor(document.getElementById('editor'), { onSelect: c => selectClip(c), onAction: logEvent, placeResult });
mountExportButtons(document.getElementById('transport'), { page: 'p1-voice', render: () => renderGrid(grid) });
let selectedId = null;

function selectClip(clip) {
  selectedId = clip ? clip.id : null;
  tray.querySelectorAll('.clip-block').forEach(b => b.classList.toggle('selected', b.dataset.clipId === selectedId));
  document.querySelectorAll('#grid .placed').forEach(b => b.classList.remove('selected'));
  grid.setArmed(selectedId);
  editor.show(clip);
}

clipEvents.addEventListener('add', e => {
  const c = e.detail;
  document.getElementById('trayEmpty')?.remove();
  tray.appendChild(clipBlock(c, { onClick: () => { previewClip(c.id); selectClip(c); logEvent('preview', { clip: c.id, name: c.name }); } }));
});
clipEvents.addEventListener('remove', e => {
  tray.querySelector(`[data-clip-id="${e.detail.id}"]`)?.remove();
  if (selectedId === e.detail.id) selectClip(null);
});
window.addEventListener('keydown', e => { if (e.key === 'Escape') selectClip(null); });

window.__p1 = { engine, grid, recordFor: r => headers[r].querySelector('.rec').click(), selectClip, editor: editor.editor };
document.body.dataset.ready = '1';
