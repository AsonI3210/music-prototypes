// Shared "Edit → Preview → Save" clip editor. Used by P1 (voice), P4 (blocks) and P2 (paper).
// Rules:
//  - Selecting a block opens the editor on that SOURCE. The source block is never modified.
//  - Every change updates `settings` and renders a PREVIEW from the ORIGINAL sound with the full current settings
//    (transformations never stack: Violin then Sax = original → Sax). The preview plays once when ready.
//  - "💾 Save your custom tune" (next to the controls) hands {source, settings, buffer, name} to the page,
//    which creates a NEW block. "↺ Reset" goes back to the settings the source was opened with.
//  - For a saved custom block, the page's start(source) returns ITS original root sound + its saved settings,
//    so editing it starts from the same original, not from the already-edited audio.
//
// The page supplies the controls and the render function:
//   mountClipEditor(el, {
//     title, controls: [spec], start(source) -> settings, render(source, settings, {onStatus}) -> {buffer, label?},
//     describe(source, settings) -> name for the saved block, onSave({source, settings, buffer, name}) -> any,
//     onAction(type, data), top(source) -> html (optional, above the controls), bottom: html (optional, extra buttons),
//     wave: true (draw a waveform), waveOf(source, settings) -> {buffer, trim?} })
// Control specs: {type:'range'|'toggle'|'choice'|'select'|'custom', key, label, id?, show(settings, source)?, ...}
//   range: min, max, step, fmt(v), value(settings)?, parse(v, settings)?, target? (settings key, default key) · choice: options [[value, label]] (segmented buttons) · select: options [[value, label]]
//   custom: mount(div, api) -> {update(settings, source)}   (api: set(patch), get settings, get source, status(text))
import Tone from './tone.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

let previewSrc = null, previewGain = null;
/** Play an AudioBuffer once (stops the previous preview). gain = linear volume. */
export async function playBufferOnce(buffer, gain = 1, maxDur = Infinity) {
  if (Tone.context.state !== 'running') await Tone.start();
  stopPreview();
  previewGain = new Tone.Gain(gain).toDestination();
  previewSrc = new Tone.ToneBufferSource(buffer).connect(previewGain);
  const src = previewSrc, g = previewGain;
  src.onended = () => setTimeout(() => { src.dispose(); g.dispose(); }, 50);
  src.start(Tone.now() + 0.02, 0, Math.min(maxDur, buffer.duration));
  return src;
}
export function stopPreview() {
  if (previewSrc) { try { previewSrc.stop(); } catch (e) { /* already stopped */ } }
  previewSrc = null;
}

export function mountClipEditor(el, opts) {
  const {
    title = '✏️ Change your sound', controls = [], start = () => ({}), render, describe = s => s.name,
    onSave = () => null, onAction = () => {}, top = () => '', bottom = '', wave = false, waveOf = null,
    play = (buffer, settings) => playBufferOnce(buffer, settings.gain ?? 1), saveLabel = '💾 Save your custom tune',
  } = opts;
  let source = null, initial = null, settings = null;
  let preview = null;          // {buffer, label, key} – the latest finished preview (matches settings when key === current)
  let seq = 0, pending = null, debounce = null, idleWaiters = [];

  el.classList.add('clip-editor');
  el.innerHTML = `
    <div class="ed-head"><h2>${title}<span class="ed-top"></span></h2></div>
    ${wave ? '<canvas id="wave" width="720" height="90"></canvas>' : ''}
    <div class="ed-body">
      <div class="ed-controls"></div>
      <aside class="ed-save">
        <div id="ed-preview" class="ed-preview">🎧 Original sound</div>
        <button id="ed-play" type="button">▶ Hear it</button>
        <button id="ed-save" type="button" class="primary" disabled>${saveLabel}</button>
        <button id="ed-reset" type="button" disabled>↺ Reset</button>
        <span id="ed-busy" class="muted"></span>
        <span id="ed-saved" class="muted"></span>
      </aside>
    </div>
    <div class="ed-bottom">${bottom}</div>`;
  const $ = s => el.querySelector(s);
  const box = $('.ed-controls');
  const rows = [];
  const api = {}; // filled in below (custom controls get it now)

  for (const spec of controls) {
    const row = document.createElement('div');
    row.className = `ed-row ed-${spec.type}`;
    const id = spec.id || `ed-${spec.key}`;
    if (spec.type === 'range') {
      row.innerHTML = `<label for="${id}">${spec.label}</label><input id="${id}" type="range" min="${spec.min}" max="${spec.max}" step="${spec.step}"><span class="ed-val"></span>`;
      const inp = row.querySelector('input'), val = row.querySelector('.ed-val');
      const fmt = spec.fmt || (v => v);
      inp.oninput = () => { val.textContent = fmt(+inp.value); };
      inp.onchange = () => set({ [spec.target || spec.key]: spec.parse ? spec.parse(+inp.value, settings) : +inp.value });
      rows.push({ spec, row, update: s => { const v = spec.value ? spec.value(s) : s[spec.key]; inp.value = v; val.textContent = fmt(+v); } });
    } else if (spec.type === 'toggle') {
      row.innerHTML = `<label><input id="${id}" type="checkbox"> ${spec.label}</label>`;
      const inp = row.querySelector('input');
      inp.onchange = () => set({ [spec.key]: inp.checked });
      rows.push({ spec, row, update: s => { inp.checked = !!s[spec.key]; } });
    } else if (spec.type === 'choice') {
      row.innerHTML = `<span class="ed-label">${spec.label}</span><span class="seg" id="${id}">${spec.options.map(([v, l]) => `<button type="button" data-v='${JSON.stringify(v)}'>${l}</button>`).join('')}</span>`;
      row.querySelectorAll('[data-v]').forEach(b => { b.onclick = () => set({ [spec.key]: JSON.parse(b.dataset.v) }); });
      rows.push({ spec, row, update: s => row.querySelectorAll('[data-v]').forEach(b => b.classList.toggle('on', same(JSON.parse(b.dataset.v), s[spec.key]))) });
    } else if (spec.type === 'select') {
      row.innerHTML = `<label for="${id}">${spec.label}</label><select id="${id}">${spec.options.map(([v, l]) => `<option value='${JSON.stringify(v)}'>${l}</option>`).join('')}</select>`;
      const sel = row.querySelector('select');
      sel.onchange = () => set({ [spec.key]: JSON.parse(sel.value) });
      rows.push({ spec, row, update: s => { sel.value = JSON.stringify(s[spec.key]); } });
    } else if (spec.type === 'custom') {
      const ctl = spec.mount(row, api);
      rows.push({ spec, row, update: (s, src) => ctl?.update?.(s, src) });
    }
    box.appendChild(row);
  }

  function fill() {
    if (!source) return;
    for (const r of rows) {
      const vis = !r.spec.show || r.spec.show(settings, source);
      r.row.hidden = !vis;
      if (vis) r.update(settings, source);
    }
    const changed = !same(settings, initial);
    const ready = preview && preview.key === JSON.stringify(settings);
    $('#ed-save').disabled = !(changed && ready);
    $('#ed-reset').disabled = !changed;
    $('#ed-preview').textContent = !changed ? '🎧 Original sound' : ready ? `🎧 Preview: ${preview.label}` : '⏳ Making the preview…';
    $('#ed-preview').classList.toggle('changed', changed);
    drawWave();
    opts.onFill?.(settings, source, api);
  }

  function drawWave() {
    const canvas = $('#wave');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    if (!source) return;
    const wv = waveOf ? waveOf(source, settings, preview) : null;
    if (!wv) return;
    const d = wv.buffer.getChannelData(0);
    const per = Math.max(1, Math.floor(d.length / w));
    ctx.fillStyle = wv.color || '#4f8cff';
    for (let x = 0; x < w; x++) {
      let p = 0;
      for (let i = x * per; i < Math.min(d.length, (x + 1) * per); i++) p = Math.max(p, Math.abs(d[i]));
      const y = Math.max(1, p * h * 0.95);
      ctx.fillRect(x, (h - y) / 2, 1, y);
    }
    if (wv.trim) {
      ctx.fillStyle = '#0006';
      ctx.fillRect(0, 0, wv.trim.start * w, h);
      ctx.fillRect(wv.trim.end * w, 0, w - wv.trim.end * w, h);
    }
    if (wv.text) { ctx.fillStyle = '#222'; ctx.font = '12px sans-serif'; ctx.fillText(wv.text, 6, 14); }
  }

  function settle() { if (!pending && !debounce) { idleWaiters.forEach(f => f()); idleWaiters = []; } }

  /** Change settings (merged into the current ones) and make a new preview from the original. */
  function set(patch, { hear = true, log = true } = {}) {
    if (!source) return;
    settings = { ...settings, ...patch };
    if (log) onAction('edit', { source: source.id, name: source.name, ...patch });
    fill();
    clearTimeout(debounce);
    debounce = setTimeout(() => { debounce = null; makePreview(hear); }, 120);
  }

  async function makePreview(hear) {
    const my = ++seq, s = settings, src = source, key = JSON.stringify(s);
    if (same(s, initial)) { preview = null; pending = null; fill(); settle(); if (hear) hearCurrent(); return; }
    $('#ed-busy').textContent = '';
    const job = (async () => {
      try {
        const r = await render(src, s, { onStatus: m => { if (my === seq) $('#ed-busy').textContent = m; } });
        if (my !== seq || src !== source) return; // a newer change, or another block selected
        preview = { buffer: r.buffer, label: r.label || describe(src, s), key };
        $('#ed-busy').textContent = '';
        fill();
        if (hear) play(r.buffer, s);
      } catch (e) {
        console.warn(e);
        if (my === seq) { $('#ed-busy').textContent = `⚠️ ${e.message || e}`; preview = null; fill(); }
      }
    })();
    pending = job;
    await job;
    if (pending === job) pending = null;
    settle();
  }

  async function hearCurrent() {
    if (!source) return;
    if (!same(settings, initial) && preview && preview.key === JSON.stringify(settings)) return play(preview.buffer, settings);
    const r = opts.original ? await opts.original(source, settings) : null;
    if (r) play(r, settings);
  }

  $('#ed-play').onclick = () => hearCurrent();
  $('#ed-reset').onclick = () => {
    if (!source) return;
    seq++; preview = null; settings = { ...initial };
    stopPreview();
    $('#ed-busy').textContent = '';
    onAction('reset', { source: source.id, name: source.name });
    fill();
  };
  $('#ed-save').onclick = async () => {
    if (!source || !preview || preview.key !== JSON.stringify(settings)) return;
    const name = describe(source, settings);
    const r = await onSave({ source, settings: { ...settings }, buffer: preview.buffer, name });
    $('#ed-saved').textContent = `✅ Saved “${name}”`;
    onAction('save-custom', { source: source.id, name, settings });
    return r;
  };

  Object.defineProperties(api, Object.getOwnPropertyDescriptors({
    /** Open the editor on a source block (null closes it). */
    open(src) {
      seq++;
      clearTimeout(debounce); debounce = null;
      source = src || null;
      el.hidden = !source;
      if (!source) { settle(); return; }
      const t = top(source);
      $('.ed-top').innerHTML = t ? ` ${t}` : '';
      initial = start(source);
      settings = { ...initial };
      preview = null;
      $('#ed-busy').textContent = '';
      $('#ed-saved').textContent = '';
      fill();
    },
    set,
    refresh: fill,
    status(text) { $('#ed-busy').textContent = text; },
    get source() { return source; },
    get settings() { return settings; },
    get initial() { return initial; },
    get preview() { return preview; },
    save: () => $('#ed-save').onclick(),
    reset: () => $('#ed-reset').onclick(),
    /** Resolves when no preview is pending (for tests). */
    idle() { return new Promise(r => { idleWaiters.push(r); settle(); }); },
    el,
  }));
  el.hidden = true;
  return api;
}
