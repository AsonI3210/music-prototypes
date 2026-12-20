// P1 clip editor = the shared Edit → Preview → Save editor (shared/editor.js) with P1's controls:
// volume, pitch (±12, tape or "keep the same length"), cut start/end, backwards, 🪄 change instrument (quick + ✨ AI)
// for melodic sounds, 🥁 turn my claps into drums for percussive sounds.
// Every change makes a PREVIEW from the original recording; "💾 Save your custom tune" makes a new block.
// The block itself only changes its name / melodic-percussive tag (labels, not sound), and can be duplicated / deleted.
import { duplicateClip, removeClip, clipEvents, createClip, updateClip, renderAudio, allClips } from '../shared/clips.js';
import { quickTransfer, aiTransfer, aiAvailable, aiBenchmark, aiOverride, autoBenchmark, TT_INSTRUMENTS, preloadAI, aiState, aiEvents } from '../shared/tonetransfer.js';
import { drumify } from '../shared/drumify.js';
import { mountClipEditor } from '../shared/editor.js';
import { PITCH_SNAP, DRUM_KITS } from '../shared/config.js';

const DRUM_COLOR = '#d9480f';
const DRUM_MAPS = [['auto', '🎯 by sound (dull = kick, bright = hi-hat)'], ['loudness', '📢 by loudness'], ['kick', 'all 🦶 kick'], ['snare', 'all 🥁 snare'], ['hihat', 'all 🔔 hi-hat']];

/** The ORIGINAL sound of a block (a saved custom block remembers its root) and the settings it starts with. */
export const originOf = c => c.meta.origin || { buffer: c.buffer, settings: null, rootName: c.name, rootId: c.id };
export function defaultSettings(c) {
  return { gain: c.gain, semitones: 0, keepLength: false, trim: { start: 0, end: 1 }, reversed: false, instrument: null, engine: 'quick', snap: PITCH_SNAP, drums: null };
}

// Conversion results are cached per original buffer (pitch/volume tweaks never re-run the AI or the drum finder).
const cache = new WeakMap();
function cached(base, key, make) {
  if (!cache.has(base)) cache.set(base, new Map());
  const m = cache.get(base);
  if (!m.has(key)) m.set(key, make().catch(e => { m.delete(key); throw e; }));
  return m.get(key);
}

/** Full render: original -> trim -> (instrument | drums) -> backwards -> pitch. Never touches the block. */
export async function renderP1(src, s, { onStatus = () => {} } = {}) {
  const base = originOf(src).buffer;
  const tk = `${s.trim.start},${s.trim.end}`;
  const trimmed = await cached(base, `trim|${tk}`, () => renderAudio(base, { trim: s.trim }));
  let buf = trimmed;
  if (s.drums) {
    onStatus('🥁 Finding your claps…');
    buf = await cached(base, `drums|${tk}|${s.drums.kit}|${s.drums.map}`, () => drumify(trimmed, s.drums).then(r => r.buffer));
  } else if (s.instrument) {
    const info = TT_INSTRUMENTS[s.instrument];
    if (s.engine === 'ai') {
      const t0 = performance.now();
      const tick = setInterval(() => onStatus(`✨ AI ${info.label} is being made… ${((performance.now() - t0) / 1000).toFixed(0)} s (you can keep playing)`), 250);
      try { buf = await cached(base, `ai|${tk}|${s.instrument}`, () => aiTransfer(trimmed, s.instrument).then(r => r.buffer)); } finally { clearInterval(tick); }
    } else {
      buf = await cached(base, `quick|${tk}|${s.instrument}|${s.snap}`, () => quickTransfer(trimmed, s.instrument, { snap: s.snap, onStatus: m => onStatus(`⏳ ${m}`) }).then(r => r.buffer));
    }
  }
  return { buffer: await renderAudio(buf, { reversed: s.reversed, semitones: s.semitones, keepLength: s.keepLength }) };
}

export function describeP1(src, s) {
  const parts = [];
  if (s.instrument) parts.push(`${TT_INSTRUMENTS[s.instrument].label}${s.engine === 'ai' ? ' (AI)' : ''}`);
  if (s.drums) parts.push(`${DRUM_KITS[s.drums.kit].replace(' kit', '')} drums`);
  if (s.semitones) parts.push(s.semitones > 0 ? 'higher' : 'lower');
  if (s.reversed) parts.push('backwards');
  if (s.trim.start > 0 || s.trim.end < 1) parts.push('cut');
  if (s.gain > 1.05) parts.push('louder'); else if (s.gain < 0.95) parts.push('quieter');
  return `${originOf(src).rootName} – ${parts.join(', ') || 'copy'}`;
}
const uniqueName = n => { const names = new Set(allClips().map(c => c.name)); let k = 2, out = n; while (names.has(out)) out = `${n} ${k++}`; return out; };

// placeResult(newClip, sourceClip) -> {row, bar} | null : puts a saved block in the next empty bar of the source's row.
export function mountEditor(el, { onSelect = () => {}, onAction = () => {}, placeResult = () => null } = {}) {
  const pct = v => `${Math.round(v * 100)}%`;
  const sign = v => `${v > 0 ? '+' : ''}${v}`;
  const ed = mountClipEditor(el, {
    title: '✏️ Change your sound:',
    wave: true,
    start: c => ({ ...defaultSettings(c), ...(originOf(c).settings || {}) }),
    render: renderP1,
    describe: describeP1,
    original: c => c.rendered,
    waveOf: (c, s) => ({ buffer: originOf(c).buffer, trim: s.trim, color: c.color, text: `${(originOf(c).buffer.duration * (s.trim.end - s.trim.start)).toFixed(2)} s${s.reversed ? ' · backwards' : ''}${s.semitones ? ` · pitch ${sign(s.semitones)}` : ''}` }),
    onAction,
    top: c => `<input id="ed-name" size="16" value="${c.name.replace(/"/g, '&quot;')}" title="Rename this block">`,
    controls: [
      { type: 'range', key: 'gain', label: '🔊 Volume', min: 0, max: 2, step: 0.05, fmt: pct },
      { type: 'range', key: 'semitones', id: 'ed-pitch', label: '🎚 Pitch (higher/lower)', min: -12, max: 12, step: 1, fmt: sign },
      { type: 'toggle', key: 'keepLength', id: 'ed-keep', label: 'keep the same length (sounds a bit wobbly)' },
      { type: 'range', key: 'trimStart', target: 'trim', id: 'ed-ts', label: '✂️ Cut the start', min: 0, max: 0.95, step: 0.01, fmt: pct, value: s => s.trim.start, parse: (v, s) => ({ start: Math.min(v, s.trim.end - 0.05), end: s.trim.end }) },
      { type: 'range', key: 'trimEnd', target: 'trim', id: 'ed-te', label: '✂️ Cut the end', min: 0.05, max: 1, step: 0.01, fmt: pct, value: s => s.trim.end, parse: (v, s) => ({ start: s.trim.start, end: Math.max(v, s.trim.start + 0.05) }) },
      { type: 'toggle', key: 'reversed', id: 'ed-rev', label: '🔄 Backwards' },
      { type: 'custom', mount: instrumentControls, show: (s, c) => c.kind === 'melodic' },
      { type: 'custom', mount: drumControls, show: (s, c) => c.kind === 'percussive' },
    ],
    onSave: ({ source: src, settings: s, buffer, name }) => {
      const o = originOf(src);
      const info = s.instrument && TT_INSTRUMENTS[s.instrument];
      const c = createClip({
        name: uniqueName(name), buffer, gain: s.gain,
        kind: s.drums ? 'percussive' : s.instrument ? 'melodic' : src.kind,
        color: info ? info.color : s.drums ? DRUM_COLOR : src.color,
        meta: { autoColor: !info && !s.drums, row: src.meta.row, source: src.id, instrument: s.instrument, engine: s.instrument ? s.engine : undefined, drums: s.drums, origin: { buffer: o.buffer, settings: s, rootName: o.rootName, rootId: o.rootId } },
      });
      const placed = placeResult(c, src); // row full -> tray only, no message
      onAction('save', { from: src.id, to: c.id, name: c.name, settings: s, placed });
      return c;
    },
  });

  // ---- 🪄 change instrument (quick by default; ✨ AI version when the device is fast enough) ----
  function instrumentControls(row, api) {
    row.id = 'ed-tt';
    row.innerHTML = `<div class="ed-label">🪄 Change instrument</div>
      <div class="seg-wrap"><span id="ed-tt-buttons" class="seg">${Object.entries(TT_INSTRUMENTS).map(([k, v]) => `<button type="button" data-inst="${k}">${v.icon} ${v.label}</button>`).join('')}<button type="button" data-inst="" title="Back to your own voice">🙂 My voice</button></span>
      <button type="button" id="ed-ai" hidden title="A more realistic version made by an AI model. Takes a few seconds; you can keep playing meanwhile.">✨ AI version</button>
      <span id="ed-ai-ready" class="ai-ready" hidden></span></div>
      <label class="muted"><input id="ed-exact" type="checkbox"> 🎯 Keep my exact notes <span title="Off: notes snap to C D E G A so they always fit the song. On: your exact notes (chromatic).">ⓘ</span></label>`;
    row.querySelectorAll('[data-inst]').forEach(b => { b.onclick = () => api.set({ instrument: b.dataset.inst || null, engine: 'quick' }); });
    row.querySelector('#ed-exact').onchange = e => api.set({ snap: e.target.checked ? 'chromatic' : PITCH_SNAP });
    row.querySelector('#ed-ai').onclick = () => {
      const on = api.settings.engine !== 'ai';
      api.set({ engine: on ? 'ai' : 'quick' });
      if (on) onAction('instrument-ai-start', { from: api.source.id, instrument: api.settings.instrument });
    };
    const ready = row.querySelector('#ed-ai-ready');
    const showReady = () => {
      ready.hidden = !aiAvailable() || aiState.status === 'idle';
      ready.textContent = { ready: '✨ AI ready', loading: '⏳ AI loading…', failed: '⚠️ AI unavailable', idle: '' }[aiState.status];
      ready.className = `ai-ready ${aiState.status}`;
    };
    aiEvents.addEventListener('state', showReady);
    return {
      update(s) {
        row.querySelectorAll('[data-inst]').forEach(b => b.classList.toggle('on', (b.dataset.inst || null) === s.instrument));
        row.querySelector('#ed-exact').checked = s.snap === 'chromatic';
        const ai = row.querySelector('#ed-ai');
        ai.hidden = !(s.instrument && aiAvailable());
        ai.classList.toggle('on', s.engine === 'ai');
        showReady();
      },
    };
  }

  // ---- 🥁 turn my claps into drums (percussive sounds) ----
  function drumControls(row, api) {
    row.id = 'ed-drums';
    row.innerHTML = `<div class="ed-label">🥁 Drums</div>
      <div><button type="button" id="ed-drumify">🥁 Turn my claps into drums</button>
      <span class="seg" id="ed-kits">${Object.entries(DRUM_KITS).map(([k, v]) => `<button type="button" data-kit="${k}">${v}</button>`).join('')}</span></div>
      <div class="seg" id="ed-drum-map">${DRUM_MAPS.map(([k, v]) => `<button type="button" data-map="${k}">${v}</button>`).join('')}</div>`;
    row.querySelector('#ed-drumify').onclick = () => api.set({ drums: api.settings.drums ? null : { kit: 'acoustic-kit', map: 'auto' }, instrument: null });
    row.querySelectorAll('[data-kit]').forEach(b => { b.onclick = () => api.set({ drums: { map: 'auto', ...api.settings.drums, kit: b.dataset.kit } }); });
    row.querySelectorAll('[data-map]').forEach(b => { b.onclick = () => api.set({ drums: { kit: 'acoustic-kit', ...api.settings.drums, map: b.dataset.map } }); });
    return {
      update(s) {
        const d = s.drums;
        const btn = row.querySelector('#ed-drumify');
        btn.classList.toggle('on', !!d);
        btn.textContent = d ? '✖ No drums (my own sound)' : '🥁 Turn my claps into drums';
        row.querySelector('#ed-kits').hidden = !d;
        row.querySelector('#ed-drum-map').hidden = !d;
        row.querySelectorAll('[data-kit]').forEach(b => b.classList.toggle('on', d?.kit === b.dataset.kit));
        row.querySelectorAll('[data-map]').forEach(b => b.classList.toggle('on', d?.map === b.dataset.map));
      },
    };
  }

  // ---- block labels (not sound): name, melodic/percussive; duplicate / delete ----
  const extra = document.createElement('div');
  extra.className = 'buttons';
  extra.innerHTML = `<span class="ed-label">Type of sound</span>
    <label><input type="radio" name="ed-kind" value="melodic"> 🎵 melodic (has a tune)</label>
    <label><input type="radio" name="ed-kind" value="percussive"> 🥁 percussive (claps, taps, knocks)</label>
    <span id="ed-guess" class="muted"></span>
    <span class="spacer"></span>
    <button id="ed-dup" type="button">📄 Duplicate</button>
    <button id="ed-del" type="button">🗑 Delete</button>`;
  el.querySelector('.ed-bottom').appendChild(extra);
  const $ = s => el.querySelector(s);
  const fillLabels = () => {
    const c = ed.source;
    if (!c) return;
    el.querySelectorAll('[name=ed-kind]').forEach(r => { r.checked = r.value === c.kind; });
    $('#ed-guess').textContent = c.meta.guess ? `computer's guess: ${c.meta.guess.kind}` : '';
    const name = $('#ed-name');
    if (name && document.activeElement !== name) name.value = c.name;
    if (name) name.onchange = e => { updateClip(c.id, { name: e.target.value || c.name }); onAction('rename', { clip: c.id, name: e.target.value }); };
  };
  el.querySelectorAll('[name=ed-kind]').forEach(r => {
    r.onchange = async () => {
      const c = ed.source;
      await updateClip(c.id, { kind: r.value });
      onAction('kind', { clip: c.id, kind: r.value });
      if (ed.settings.instrument || ed.settings.drums) ed.set({ instrument: null, drums: null }, { hear: false, log: false }); // the other kind's options don't apply
      ed.refresh();
    };
  });
  $('#ed-dup').onclick = async () => { const c = ed.source; if (!c) return; const d = duplicateClip(c.id); onAction('duplicate', { from: c.id, to: d.id, name: d.name }); await d.ready; onSelect(d); };
  $('#ed-del').onclick = () => { const c = ed.source; if (!c) return; onAction('delete', { clip: c.id, name: c.name }); removeClip(c.id); };
  clipEvents.addEventListener('change', e => { if (e.detail === ed.source) { fillLabels(); ed.refresh(); } });

  setTimeout(async () => {
    if (!aiBenchmark() && aiOverride() === null) { // first visit on this device -> silent speed check, then show the button if fast enough
      const r = await autoBenchmark();
      onAction('ai-benchmark', { auto: true, ok: r?.ok, msPerSec: r?.msPerSec, coldMs: r?.coldMs, renderer: r?.renderer, error: r?.error });
      ed.refresh();
    }
    if (aiAvailable()) preloadAI(); // load the AI models in the background
  }, 1500);

  return {
    show(c) { ed.open(c); fillLabels(); },
    get clip() { return ed.source; },
    editor: ed,
  };
}
