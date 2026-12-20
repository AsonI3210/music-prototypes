// objects on the paper make sound.
//   x left -> right = low -> high (C major pentatonic, config PITCH_NOTES), y top -> bottom = quiet -> loud.
//   Explore mode: an object sounds (continuously, following x/y) while it moves; fades when still or gone.
//   "Save" freezes an object's current sound into a track: one note + volume, repeated at a rate
//   (every beat / every 2 beats / every bar / custom 16-step pattern).
//   Each track is rendered to a 1-bar clip and placed on the shared 4-bar grid
//   (all 4 bars of the next free row); kids can move/remove bars there. Pattern/mute edits re-render the clip.
import Tone from '../shared/tone.js';
import { offline } from '../shared/offline.js';
import { engine, BAR_SECONDS } from '../shared/engine.js';
import { Grid } from '../shared/grid.js';
import { createClip, updateClip, removeClip, clipBlock, getClip } from '../shared/clips.js';
import { mountClipEditor, playBufferOnce } from '../shared/editor.js';
import { renderGrid } from '../shared/export.js';
import { ROW_GAIN } from '../shared/config.js';
import { PITCH_NOTES, VOLUME_MIN_DB, VISION_MOVE_THRESHOLD, VISION_MOVE_WINDOW_MS, VISION_STILL_MS, VISION_SMOOTH } from '../shared/config.js';

/** Instrument presets: mono voices with setNote() so explore mode can glide between notes. */
export const PRESETS = {
  'Soft synth': { octave: 0, make: () => new Tone.Synth({ oscillator: { type: 'triangle' }, envelope: { attack: 0.03, decay: 0.2, sustain: 0.7, release: 0.4 }, portamento: 0.04 }) },
  Bell: { octave: 1, make: () => new Tone.FMSynth({ harmonicity: 3.01, modulationIndex: 8, envelope: { attack: 0.002, decay: 0.8, sustain: 0.25, release: 0.8 }, modulationEnvelope: { attack: 0.002, decay: 0.4, sustain: 0.2 }, portamento: 0.02 }) },
  Pluck: { octave: 0, make: () => new Tone.MonoSynth({ oscillator: { type: 'sawtooth' }, filter: { Q: 1, type: 'lowpass' }, envelope: { attack: 0.005, decay: 0.3, sustain: 0.4, release: 0.3 }, filterEnvelope: { attack: 0.005, decay: 0.2, sustain: 0.3, baseFrequency: 300, octaves: 3 }, portamento: 0.03 }) },
  Bass: { octave: -2, make: () => new Tone.MonoSynth({ oscillator: { type: 'square' }, filter: { Q: 2, type: 'lowpass' }, envelope: { attack: 0.01, decay: 0.2, sustain: 0.6, release: 0.3 }, filterEnvelope: { attack: 0.01, decay: 0.2, sustain: 0.4, baseFrequency: 120, octaves: 2.5 }, portamento: 0.04 }) },
  Organ: { octave: 0, make: () => new Tone.AMSynth({ harmonicity: 2, oscillator: { type: 'sine' }, envelope: { attack: 0.05, decay: 0.1, sustain: 0.9, release: 0.3 }, portamento: 0.04 }) },
};
const PRESET_NAMES = Object.keys(PRESETS);

export const RATES = { beat: [0, 4, 8, 12], '2beats': [0, 8], bar: [0] };
const RATE_LABELS = { beat: 'every beat', '2beats': 'every 2 beats', bar: 'every bar', custom: 'custom pattern' };
const patternFor = rate => Array.from({ length: 16 }, (_, i) => RATES[rate].includes(i));

/** Pure mapping (also used by tests): position -> {noteIndex, note, db, pct}. prevIndex enables hysteresis. */
export function mapPosition(x, y, prevIndex = null, octave = 0) {
  const n = PITCH_NOTES.length;
  const f = Math.min(1, Math.max(0, x)) * (n - 1);
  let idx = Math.round(f);
  if (prevIndex !== null && Math.abs(f - prevIndex) < 0.65) idx = prevIndex; // don't flicker at note borders
  const db = VOLUME_MIN_DB * (1 - Math.min(1, Math.max(0, y)));
  const note = Tone.Frequency(PITCH_NOTES[idx]).transpose(12 * octave).toNote();
  return { noteIndex: idx, note, db, pct: Math.round(Tone.dbToGain(db) * 100) };
}

export function init(p2, { onAction = () => {} } = {}) {
  const settings = {};   // object id -> {preset}
  const voices = {};     // object id -> {synth, sounding, idx, hist: [{t,x,y}], lastMove}
  const tracks = [];
  let nextTrack = 1;
  const master = new Tone.Gain(0.8).toDestination();
  const presetFor = id => (settings[id] ||= { preset: PRESET_NAMES[Object.keys(settings).length % PRESET_NAMES.length] }).preset;
  const current = {};    // object id -> latest mapping (for Save)

  // ---- UI ----
  const ui = document.getElementById('soundUi');
  ui.innerHTML = `<h2>Sound</h2>
    <div class="calib"><label><input type="checkbox" id="explore" checked> 🔊 Explore: hear objects while they move</label>
      <label title="Objects keep sounding while they lie still (not only while you move them)"><input type="checkbox" id="always"> 🔁 Always sound</label>
      <button id="saveAll">💾 Save all objects on the paper as tracks</button>
      <span class="muted">left → right = low → high · top → bottom = quiet → loud</span></div>
    <h2>Saved tracks</h2><div id="p2editor" hidden></div><div class="tracks" id="tracks"><span class="empty-state">💾 Nothing saved yet – press <b>Save</b> next to an object to keep its sound.</span></div>
    <h2>Song (4 bars)</h2><p class="muted" style="margin:0 0 4px">Saved tracks fill a row. Click a block to change it (✕ removes it); drag a track's colour block onto the grid to add it again.</p>
    <div id="p2grid"></div>`;
  document.getElementById('soundHead').textContent = 'Instrument / sound';
  const grid = new Grid(document.getElementById('p2grid'), {
    rows: [1, 2, 3, 4].map(n => ({ label: `Track row ${n}` })),
    onSelect: id => { const t = tracks.find(x => x.clip?.id === id); if (t) openTrack(t); },
  });
  const explore = document.getElementById('explore');
  explore.onchange = () => { if (!explore.checked) Object.keys(voices).forEach(release); onAction('explore', { on: explore.checked }); };
  const always = document.getElementById('always'); // default: "while moving"
  always.onchange = () => onAction('always-sound', { on: always.checked });
  document.addEventListener('pointerdown', () => engine.unlock(), { once: true });

  p2.objectCells = o => `<td><select data-snd="preset">${PRESET_NAMES.map(n => `<option ${n === presetFor(o.id) ? 'selected' : ''}>${n}</option>`).join('')}</select>
    <span class="sndval" data-id="${o.id}" style="display:inline-block;min-width:90px"></span>
    <button data-snd="save" ${o.on ? '' : 'disabled title="Turn the object ON first"'}>💾 Save</button></td>`;
  p2.onObjectsRendered = () => {
    document.querySelectorAll('#objRows tr').forEach(tr => {
      const id = tr.dataset.id;
      const sel = tr.querySelector('[data-snd=preset]');
      if (!sel) return;
      sel.onchange = () => { settings[id] = { preset: sel.value }; disposeVoice(id); onAction('instrument', { object: id, preset: sel.value }); };
      tr.querySelector('[data-snd=save]').onclick = () => saveObject(id);
    });
  };
  const isOn = id => !!p2.state.positions[id]?.on; // only ON objects sound / can be saved
  document.getElementById('saveAll').onclick = () => Object.keys(p2.state.positions).filter(isOn).forEach(saveObject);

  // ---- explore voices ----
  function voice(id) {
    if (!voices[id]) {
      const synth = PRESETS[presetFor(id)].make().connect(master);
      voices[id] = { synth, sounding: false, idx: null, hist: [], lastMove: -Infinity };
    }
    return voices[id];
  }
  function release(id) { const v = voices[id]; if (v?.sounding) { v.synth.triggerRelease(); v.sounding = false; } }
  function disposeVoice(id) { const v = voices[id]; if (!v) return; release(id); setTimeout(() => v.synth.dispose(), 1500); delete voices[id]; }

  p2.onTracked = (positions, now) => {
    for (const [id, p] of Object.entries(positions)) {
      if (!p.on) { release(id); continue; } // OFF objects never sound
      const preset = presetFor(id);
      const v = voice(id);
      const m = mapPosition(p.x, p.y, v.idx, PRESETS[preset].octave);
      current[id] = { ...m, x: p.x, y: p.y, name: p.name, color: p.color, preset };
      p.label = `${p.name}: ♪ ${m.note} · ${m.pct}%`;
      const cell = document.querySelector(`.sndval[data-id="${id}"]`);
      if (cell) cell.textContent = `♪ ${m.note} · 🔊 ${m.pct}%`;
      // movement detection
      // movement on a smoothed position, so camera shake / tracking jitter doesn't count as moving
      v.sx = v.sx === undefined ? p.x : v.sx + VISION_SMOOTH * (p.x - v.sx);
      v.sy = v.sy === undefined ? p.y : v.sy + VISION_SMOOTH * (p.y - v.sy);
      v.hist.push({ t: now, x: v.sx, y: v.sy });
      while (v.hist.length && now - v.hist[0].t > VISION_MOVE_WINDOW_MS) v.hist.shift();
      const h0 = v.hist[0];
      if (Math.hypot(v.sx - h0.x, v.sy - h0.y) > VISION_MOVE_THRESHOLD) v.lastMove = now;
      const moving = now - v.lastMove < VISION_STILL_MS;
      v.moving = moving;
      if (!explore.checked || Tone.context.state !== 'running') { v.idx = m.noteIndex; continue; }
      if (moving || always.checked) {
        if (!v.sounding) { v.synth.volume.value = m.db; v.synth.triggerAttack(m.note); v.sounding = true; }
        else if (m.noteIndex !== v.idx) v.synth.setNote(m.note);
        v.synth.volume.rampTo(m.db, 0.08);
      } else release(id);
      v.idx = m.noteIndex;
    }
    for (const id of Object.keys(voices)) if (!positions[id]) release(id); // object left the paper
  };

  // ---- saved tracks ----
  function saveObject(id) {
    const c = current[id];
    if (!c || !p2.state.positions[id] || !isOn(id)) return;
    const t = {
      id: `t${nextTrack++}`, name: c.name, color: c.color, preset: c.preset, note: c.note, db: c.db, pct: c.pct,
      x: +c.x.toFixed(3), y: +c.y.toFixed(3), rate: 'beat', pattern: patternFor('beat'), length: '8n', gain: 1, muted: false,
    };
    onAction('save', { track: t.id, object: id, preset: t.preset, note: t.note, db: +t.db.toFixed(1) });
    return addTrack(t);
  }
  /** Add a track: render its bar, make its block, fill the next free grid row (none free -> list only, no message). */
  function addTrack(t, buffer = null) {
    tracks.push(t);
    renderTracks();
    const ready = (async () => {
      t.clip = createClip({ name: `${t.name} ${t.note}`, buffer: buffer || await renderTrackBar(t), kind: 'melodic', color: t.color,
        gain: t.gain * 0.8 / ROW_GAIN, meta: { autoColor: false, track: t.id } }); // 0.8 = old live level
      const row = [0, 1, 2, 3].find(r => [0, 1, 2, 3].every(b => !grid.placements.has(`${r}:${b}`)));
      if (row !== undefined) for (let b = 0; b < 4; b++) grid.place(row, b, t.clip.id, false);
      renderTracks();
      return t;
    })();
    t.ready = ready;
    return ready;
  }
  /** One bar of a track (its 16-step pattern) + release tail, as an AudioBuffer. */
  async function renderTrackBar(t) {
    const out = await offline(() => {
      const syn = PRESETS[t.preset].make().toDestination();
      syn.volume.value = t.db;
      t.pattern.forEach((on, step) => { if (on) syn.triggerAttackRelease(t.note, t.length || '8n', step * BAR_SECONDS / 16); });
    }, BAR_SECONDS + 0.8, 1, 44100);
    return out.get();
  }
  async function rerender(t) {
    await t.ready;
    if (!t.clip) return;
    const v = (t.version = (t.version || 0) + 1);
    const ab = await renderTrackBar(t);
    if (v !== t.version) return; // a newer edit is rendering
    await updateClip(t.clip.id, { buffer: ab, rendered: ab, gain: t.muted ? 0 : (t.gain ?? 1) * 0.8 / ROW_GAIN });
  }
  function renderTracks() {
    const box = document.getElementById('tracks');
    if (!tracks.length) { box.innerHTML = '<span class="empty-state">💾 Nothing saved yet – press <b>Save</b> next to an object to keep its sound.</span>'; return; }
    box.innerHTML = '';
    for (const t of tracks) {
      const el = document.createElement('div');
      el.className = 'track';
      el.dataset.id = t.id;
      el.classList.toggle('selected', editor.source === t);
      el.innerHTML = `<span class="swatch" style="background:${t.color}"></span>
        <b>${t.name}</b> <span>${t.preset} · ♪ ${t.note} · 🔊 ${t.pct}% · ${RATE_LABELS[t.rate]}</span>
        <span class="steps mini">${t.pattern.map((on, i) => `<i class="${on ? 'on' : ''}" data-step="${i}"></i>`).join('')}</span>
        <button data-t="edit">✏️ Change</button>
        <label><input type="checkbox" data-t="mute" ${t.muted ? 'checked' : ''}> mute</label>
        <button data-t="del">🗑</button>`;
      if (t.clip) { // the colour block can be dragged onto the song grid; clicking it opens the editor
        const blk = clipBlock(t.clip, { onClick: () => openTrack(t) });
        blk.style.padding = '4px 10px';
        el.querySelector('.swatch').replaceWith(blk);
        el.querySelector('b').remove();
      }
      el.querySelector('[data-t=edit]').onclick = () => openTrack(t);
      el.querySelector('[data-t=mute]').onchange = e => { t.muted = e.target.checked; rerender(t); onAction('mute', { track: t.id, muted: t.muted }); };
      el.querySelector('[data-t=del]').onclick = () => { tracks.splice(tracks.indexOf(t), 1); if (editor.source === t) editor.open(null); if (t.clip) removeClip(t.clip.id); renderTracks(); onAction('remove', { track: t.id }); };
      box.appendChild(el);
    }
  }
  // ---- shared editor for saved tracks: volume, note (C major pentatonic) + octave, preset,
  // note length, rhythm (rate / 16 steps). Edits are previews of the ORIGINAL track; Save makes a new track. ----
  const LETTERS = ['C', 'D', 'E', 'G', 'A'];
  const LENGTHS = [['16n', 'short'], ['8n', 'normal'], ['4n', 'long'], ['2n', 'very long']];
  const splitNote = n => { const m = /^([A-G]#?)(-?\d)$/.exec(n); return m ? [m[1], +m[2]] : ['C', 4]; };
  const noteOf = (t, s) => { const [, oct] = splitNote(t.note); return `${s.letter}${oct + s.octave}`; };
  const editor = mountClipEditor(document.getElementById('p2editor'), {
    title: '✏️ Change your track:',
    top: t => `<b style="color:${t.color}">${t.name} ${t.note}</b>`,
    start: t => ({ gain: t.gain ?? 1, letter: LETTERS.includes(splitNote(t.note)[0]) ? splitNote(t.note)[0] : 'C', octave: 0, preset: t.preset, length: t.length || '8n', rate: t.rate, pattern: [...t.pattern] }),
    render: async (t, s) => ({ buffer: await renderTrackBar({ ...t, preset: s.preset, note: noteOf(t, s), length: s.length, pattern: s.pattern }) }),
    describe: (t, s) => `${t.name} – ${s.preset} ${noteOf(t, s)}${s.rate !== t.rate ? `, ${RATE_LABELS[s.rate]}` : ''}`,
    original: t => t.clip?.rendered,
    play: (buffer, s) => playBufferOnce(buffer, 0.8 * (s.gain ?? 1)),
    onAction,
    controls: [
      { type: 'range', key: 'gain', label: '🔊 Volume', min: 0, max: 2, step: 0.05, fmt: v => `${Math.round(v * 100)}%` },
      { type: 'choice', key: 'letter', id: 'ed-note', label: '🎵 Note', options: LETTERS.map(l => [l, l]) },
      { type: 'choice', key: 'octave', id: 'ed-octave', label: '🎚 Octave', options: [[-1, '⬇ lower'], [0, 'same'], [1, '⬆ higher']] },
      { type: 'select', key: 'preset', id: 'ed-preset', label: '🎹 Sound', options: PRESET_NAMES.map(n => [n, n]) },
      { type: 'choice', key: 'length', id: 'ed-length', label: '⏱ Note length', options: LENGTHS },
      { type: 'choice', key: 'rate', id: 'ed-rate', label: '🥁 How often', options: Object.entries(RATE_LABELS).filter(([k]) => k !== 'custom').map(([k, v]) => [k, v]) },
      { type: 'custom', mount: (row, api) => {
        row.innerHTML = `<span class="ed-label">Pattern</span><span class="steps" id="ed-steps">${Array.from({ length: 16 }, (_, i) => `<button type="button" data-step="${i}" title="step ${i + 1}"></button>`).join('')}</span>`;
        row.querySelectorAll('[data-step]').forEach(b => { b.onclick = () => { const p = [...api.settings.pattern]; p[+b.dataset.step] = !p[+b.dataset.step]; api.set({ pattern: p, rate: 'custom' }); }; });
        return { update: s => row.querySelectorAll('[data-step]').forEach(b => b.classList.toggle('on', !!s.pattern[+b.dataset.step])) };
      } },
    ],
    onSave: ({ source: t, settings: s, buffer, name }) => {
      const note = noteOf(t, s);
      const nt = { id: `t${nextTrack++}`, name: t.name, color: t.color, preset: s.preset, note, db: t.db, pct: Math.round(Tone.dbToGain(t.db) * (s.gain ?? 1) * 100),
        x: t.x, y: t.y, rate: s.rate, pattern: [...s.pattern], length: s.length, gain: s.gain, muted: false, from: t.id };
      onAction('save-track', { from: t.id, track: nt.id, name, settings: s });
      return addTrack(nt, buffer);
    },
  });
  // rate buttons set the pattern too (the editor merges settings, so wrap set for this key)
  const setRaw = editor.set;
  editor.set = (patch, o) => setRaw(patch.rate && patch.rate !== 'custom' && !patch.pattern ? { ...patch, pattern: patternFor(patch.rate) } : patch, o);
  document.querySelectorAll('#ed-rate [data-v]').forEach(b => { b.onclick = () => editor.set({ rate: JSON.parse(b.dataset.v) }); });
  function openTrack(t) { editor.open(t); renderTracks(); onAction('select', { track: t.id, name: t.name }); }

  const T = Tone.Transport;
  T.scheduleRepeat(time => {
    const step = Math.round(T.getTicksAtTime(time) / (T.PPQ / 4)) % 16;
    Tone.Draw.schedule(() => {
      document.querySelectorAll('.steps button.now').forEach(b => b.classList.remove('now'));
      document.querySelectorAll(`.steps button[data-step="${step}"]`).forEach(b => b.classList.add('now'));
    }, time);
  }, '16n', 0);
  engine.on('stop', () => document.querySelectorAll('.steps button.now').forEach(b => b.classList.remove('now')));

  /** WAV export = the song grid (same as live playback). */
  const renderTracksOffline = () => renderGrid(grid);

  const api = { tracks, voices, current, settings, saveObject, mapPosition, renderTracks: renderTracksOffline, grid, editor, openTrack };
  window.__p2sound = api;
  return api;
}
