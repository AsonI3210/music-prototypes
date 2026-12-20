import { engine, mountTransportBar } from '../shared/engine.js';
import { clipBlock, previewClip, createClip, getClip, allClips, renderAudio } from '../shared/clips.js';
import { Grid } from '../shared/grid.js';
import { CATEGORIES, renderLoops, renderLoopVariant } from './loops.js';
import { ATTRIBUTION } from '../shared/instruments.js';
import { logEvent } from '../shared/session-log.js';
import { mountExportButtons, renderGrid } from '../shared/export.js';
import { mountClipEditor } from '../shared/editor.js';

document.getElementById('attribution').innerHTML = ATTRIBUTION;

mountTransportBar(document.getElementById('transport'), { pause: true }); // ⏸ Pause / ▶ Resume

// Clicking a placed block opens the editor on it; its ✕ removes it.
const grid = new Grid(document.getElementById('grid'), {
  rows: [1, 2, 3, 4].map(i => ({ label: `Track ${i}` })),
  onSelect: (id, at) => { const c = getClip(id); if (!c) return; previewClip(id); select(c, null, at); logEvent('select', { clip: id, name: c.name, from: 'grid', ...at }); },
});
document.getElementById('clear').onclick = () => grid.clear();
mountExportButtons(document.getElementById('transport'), { page: 'p4-dragdrop', render: () => renderGrid(grid) });

// ---- shared editor: volume, pitch in octaves (or free semitones), speed ½× 1× 2×, backwards ----
// Every change re-renders the ORIGINAL loop from its notes (so speed keeps the pitch and stays on the bar grid).
const originOf = c => c.meta.origin || { loop: c.meta.loop, levelGain: c.meta.levelGain, rootName: c.name, buffer: c.buffer, settings: null };
const DEFAULTS = { gain: 1, octave: 0, free: false, semitones: 0, speed: 1, reversed: false };
const semisOf = s => (s.free ? s.semitones : 12 * s.octave);
let context = null; // {row, bar} when a placed block was selected (Save goes next to it)

async function renderP4(src, s) {
  const o = originOf(src);
  let buf;
  if (o.loop !== undefined) buf = await renderLoopVariant(o.loop, { semitones: semisOf(s), speed: s.speed }, o.levelGain);
  else buf = await renderAudio(o.buffer, { semitones: semisOf(s) }); // synth fallback loops: tape-style pitch only
  if (s.reversed) buf = await renderAudio(buf, { reversed: true });
  return { buffer: buf };
}
function describeP4(src, s) {
  const parts = [];
  const semis = semisOf(s);
  if (s.speed === 2) parts.push('fast'); else if (s.speed === 0.5) parts.push('slow');
  if (semis) parts.push(s.free ? `${semis > 0 ? '+' : ''}${semis}` : semis > 0 ? 'high' : 'low');
  if (s.reversed) parts.push('backwards');
  if (s.gain > 1.05) parts.push('loud'); else if (s.gain < 0.95) parts.push('quiet');
  return `${originOf(src).rootName} – ${parts.join(', ') || 'copy'}`;
}
const uniqueName = n => { const names = new Set(allClips().map(c => c.name)); let k = 2, out = n; while (names.has(out)) out = `${n} ${k++}`; return out; };

const editor = mountClipEditor(document.getElementById('editor'), {
  title: '✏️ Change your block:',
  top: c => `<b>${c.name}</b>`,
  start: c => ({ ...DEFAULTS, gain: c.gain, ...(originOf(c).settings || {}) }),
  render: renderP4,
  describe: describeP4,
  original: c => c.rendered,
  onAction: logEvent,
  controls: [
    { type: 'range', key: 'gain', label: '🔊 Volume', min: 0, max: 2, step: 0.05, fmt: v => `${Math.round(v * 100)}%` },
    { type: 'choice', key: 'octave', id: 'ed-octave', label: '🎚 Pitch', options: [[-1, '⬇ Low (−1 octave)'], [0, 'Normal'], [1, '⬆ High (+1 octave)']], show: s => !s.free },
    { type: 'range', key: 'semitones', id: 'ed-semis', label: '🎚 Pitch (semitones)', min: -12, max: 12, step: 1, fmt: v => `${v > 0 ? '+' : ''}${v}`, show: s => s.free },
    { type: 'toggle', key: 'free', id: 'ed-free', label: 'free semitones (may clash with the other blocks)' },
    { type: 'choice', key: 'speed', id: 'ed-speed', label: '⏩ Speed', options: [[0.5, '🐢 ½× slow'], [1, '1× normal'], [2, '🐇 2× fast']], show: (s, c) => originOf(c).loop !== undefined },
    { type: 'toggle', key: 'reversed', id: 'ed-rev', label: '🔄 Backwards' },
  ],
  onSave: ({ source: src, settings: s, buffer, name }) => {
    const o = originOf(src);
    const c = createClip({
      name: uniqueName(name), buffer, gain: s.gain, kind: src.kind, color: src.color,
      meta: { category: 'My mixes', autoColor: false, source: src.id, origin: { loop: o.loop, levelGain: o.levelGain, rootName: o.rootName, buffer: o.buffer, settings: s } },
    });
    addToMixes(c);
    let placed = null;
    if (context) { const bar = grid.firstEmptyBar(context.row); if (bar >= 0) { grid.place(context.row, bar, c.id); placed = { row: context.row, bar }; } } // row full: palette only, no message
    logEvent('save', { from: src.id, to: c.id, name: c.name, settings: s, placed });
    return c;
  },
});

// Click = hear it + "pick it up" (tap-to-place fallback) + open the editor. Esc = put it down.
let selected = null;
function select(clip, el, at = null) {
  document.querySelectorAll('.clip-block.selected, .placed.selected').forEach(b => b.classList.remove('selected'));
  selected = clip?.id || null;
  context = at;
  if (el) el.classList.add('selected');
  if (at) grid.cells[at.row][at.bar].querySelector('.placed')?.classList.add('selected');
  grid.setArmed(at ? null : selected);
  editor.open(clip);
}
window.addEventListener('keydown', e => { if (e.key === 'Escape') select(null); });

const clips = await renderLoops((done, total, label) => {
  const el = document.getElementById('loading');
  if (el) el.textContent = `⏳ Loading instruments… ${done}/${total} (${label})`;
});
if (clips[0]?.meta.fallback) document.getElementById('attribution').insertAdjacentHTML('afterbegin', '⚠️ Instrument samples could not load – using simple synth sounds. ');
const palette = document.getElementById('palette');
palette.innerHTML = '';
const block = c => {
  const el = clipBlock(c, { onClick: () => { previewClip(c.id); select(c, el); logEvent('preview', { clip: c.id, name: c.name }); } });
  return el;
};
for (const cat of CATEGORIES) {
  const box = document.createElement('div');
  box.className = 'cat';
  box.innerHTML = `<h3>${cat.name}</h3>`;
  for (const c of clips.filter(c => c.meta.category === cat.name)) box.appendChild(block(c));
  palette.appendChild(box);
}
const mixes = document.createElement('div');
mixes.className = 'cat mixes';
mixes.id = 'mixes';
mixes.innerHTML = '<h3>⭐ My mixes</h3><span class="empty-state" id="mixesEmpty">Click a block, change it, then press <b>💾 Save</b> – your mixes appear here.</span>';
palette.appendChild(mixes);
function addToMixes(c) {
  document.getElementById('mixesEmpty')?.remove();
  mixes.appendChild(block(c));
}

window.__p4 = { engine, grid, clips, editor };
document.body.dataset.ready = '1';
