// N rows x 4 bars. Drop a clip on a cell -> scheduled on the Transport at that bar.
// Click a placed block to remove it. Drag a placed block to another cell to move it.
// with an onSelect(clipId, {row, bar}) option, clicking a placed block SELECTS it (opens the editor)
// and its small ✕ button removes it.
// Touch / no-drag fallback: call grid.setArmed(clipId), then click an empty cell.
import Tone from './tone.js';
import { BARS, STEPS_PER_BAR, engine, BAR_SECONDS as BAR_SECONDS_ } from './engine.js';
import { getClip, playClip, stopAllClips, clipEvents } from './clips.js';
import { logEvent } from './session-log.js';
import { ROW_GAIN } from './config.js';

export class Grid {
  /** rows: [{label, header?: HTMLElement}] – header replaces the default label cell content. */
  constructor(container, { rows, bars = BARS, onChange = () => {}, onSelect = null }) {
    this.onSelect = onSelect;
    this.el = container;
    this.rows = rows;
    this.bars = bars;
    this.onChange = onChange;
    this.cells = [];           // [row][bar] -> element
    this.placements = new Map(); // "r:b" -> {clipId, eventId}
    this.armed = null;
    this.channels = rows.map(() => new Tone.Gain(ROW_GAIN).toDestination());
    this.#build();
    engine.on('stop', () => stopAllClips());
    // pause silences the clips; resume restarts the current bar's clips at the paused offset
    engine.on('pause', () => stopAllClips());
    engine.on('resume', time => this.#resumeAt(time));
    clipEvents.addEventListener('remove', e => this.#removeClipEverywhere(e.detail.id));
    clipEvents.addEventListener('change', e => this.#repaintClip(e.detail.id));
  }

  #build() {
    const el = this.el;
    el.classList.add('grid');
    el.style.setProperty('--bars', this.bars);
    el.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'grid-row grid-head';
    head.innerHTML = '<div class="grid-label"></div>' +
      Array.from({ length: this.bars }, (_, b) => `<div class="grid-barhead">Bar ${b + 1}<div class="ticks">${'<i></i>'.repeat(STEPS_PER_BAR)}</div></div>`).join('');
    el.appendChild(head);
    const body = document.createElement('div');
    body.className = 'grid-body';
    el.appendChild(body);
    this.rows.forEach((row, r) => {
      const rowEl = document.createElement('div');
      rowEl.className = 'grid-row';
      const label = document.createElement('div');
      label.className = 'grid-label';
      if (row.header) label.appendChild(row.header); else label.textContent = row.label;
      rowEl.appendChild(label);
      this.cells[r] = [];
      for (let b = 0; b < this.bars; b++) {
        const cell = document.createElement('div');
        cell.className = 'grid-cell';
        cell.dataset.row = r; cell.dataset.bar = b;
        cell.addEventListener('dragover', e => { e.preventDefault(); cell.classList.add('over'); });
        cell.addEventListener('dragleave', () => cell.classList.remove('over'));
        cell.addEventListener('drop', e => {
          e.preventDefault(); cell.classList.remove('over');
          const data = e.dataTransfer.getData('text/plain');
          if (data.startsWith('move:')) {
            const [, fr, fb] = data.split(':').map(Number);
            const p = this.placements.get(`${fr}:${fb}`);
            if (p && (fr !== r || fb !== b)) {
              this.remove(fr, fb, false, false); this.place(r, b, p.clipId, false);
              logEvent('move', { clip: p.clipId, name: getClip(p.clipId)?.name, from: { row: fr, bar: fb }, to: { row: r, bar: b } });
            }
          } else if (getClip(data)) {
            this.place(r, b, data);
          }
        });
        cell.addEventListener('click', e => {
          const p = this.placements.get(`${r}:${b}`);
          if (p && this.onSelect && !e.target.closest('.placed-x')) { this.onSelect(p.clipId, { row: r, bar: b }); return; }
          if (p) this.remove(r, b);
          else if (this.armed && getClip(this.armed)) this.place(r, b, this.armed);
        });
        rowEl.appendChild(cell);
        this.cells[r][b] = cell;
      }
      body.appendChild(rowEl);
    });
    this.playhead = document.createElement('div');
    this.playhead.className = 'playhead';
    body.appendChild(this.playhead);
    const tick = () => {
      const first = this.cells[0]?.[0];
      if (first) {
        const left = first.offsetLeft;
        const width = this.cells[0][this.bars - 1].offsetLeft + this.cells[0][this.bars - 1].offsetWidth - left;
        this.playhead.style.left = `${left + engine.progress() * width}px`;
        this.playhead.style.display = engine.playing || engine.paused ? 'block' : 'none';
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  /** Put clip `clipId` at row r, bar b (0-based). Replaces anything already there. */
  place(r, b, clipId, log = true) {
    const key = `${r}:${b}`;
    if (this.placements.has(key)) this.remove(r, b, true, log);
    if (log) logEvent('place', { clip: clipId, name: getClip(clipId)?.name, row: r, bar: b });
    const eventId = Tone.Transport.schedule(time => {
      const c = getClip(clipId);
      if (c) playClip(c, time, this.channels[r]);
    }, `${b}m`);
    this.placements.set(key, { clipId, eventId });
    this.#paintCell(r, b);
    this.onChange();
  }

  remove(r, b, silent = false, log = true) {
    const key = `${r}:${b}`;
    const p = this.placements.get(key);
    if (!p) return;
    if (log) logEvent('remove', { clip: p.clipId, name: getClip(p.clipId)?.name, row: r, bar: b });
    Tone.Transport.clear(p.eventId);
    this.placements.delete(key);
    this.#paintCell(r, b);
    if (!silent) this.onChange();
  }

  clear() {
    logEvent('clear', { blocks: this.placements.size });
    for (const key of [...this.placements.keys()]) { const [r, b] = key.split(':').map(Number); this.remove(r, b, true, false); }
    this.onChange();
  }

  #resumeAt(time) {
    const secs = Tone.Transport.seconds % (this.bars * BAR_SECONDS_);
    const bar = Math.floor(secs / BAR_SECONDS_), offset = secs - bar * BAR_SECONDS_;
    if (offset < 0.01) return; // exactly on a bar line: the scheduled event plays it
    for (const [k, p] of this.placements) {
      const [r, b] = k.split(':').map(Number);
      const c = getClip(p.clipId);
      if (b === bar && c) playClip(c, time, this.channels[r], BAR_SECONDS_, offset);
    }
  }

  /** First bar (0-based) of row r with nothing on it, or -1 if the row is full. */
  firstEmptyBar(r) {
    for (let b = 0; b < this.bars; b++) if (!this.placements.has(`${r}:${b}`)) return b;
    return -1;
  }

  /** Tap-to-place fallback: next click on an empty cell places this clip. null to disarm. */
  setArmed(clipId) {
    this.armed = clipId;
    this.el.classList.toggle('armed', !!clipId);
  }

  /** [{row, bar, clipId}] – for saving / tests. */
  toJSON() {
    return [...this.placements].map(([k, p]) => { const [row, bar] = k.split(':').map(Number); return { row, bar, clipId: p.clipId }; });
  }

  #paintCell(r, b) {
    const cell = this.cells[r][b];
    cell.innerHTML = '';
    const p = this.placements.get(`${r}:${b}`);
    if (!p) return;
    const c = getClip(p.clipId);
    const blk = document.createElement('div');
    blk.className = 'placed';
    blk.draggable = true;
    blk.style.background = c?.color || '#999';
    const label = document.createElement('span');
    label.className = 'placed-name';
    label.textContent = c ? `${c.kind === 'percussive' ? '🥁' : '🎵'} ${c.name}` : '?';
    blk.appendChild(label);
    blk.title = this.onSelect ? 'Click to change it · ✕ removes it · drag to move' : 'Click to remove · drag to move';
    if (this.onSelect) {
      const x = document.createElement('button');
      x.type = 'button'; x.className = 'placed-x'; x.textContent = '✕'; x.title = 'Remove from the song';
      blk.appendChild(x);
    }
    blk.addEventListener('dragstart', e => { e.dataTransfer.setData('text/plain', `move:${r}:${b}`); e.dataTransfer.effectAllowed = 'move'; });
    cell.appendChild(blk);
  }

  #repaintClip(id) {
    for (const [k, p] of this.placements) if (p.clipId === id) { const [r, b] = k.split(':').map(Number); this.#paintCell(r, b); }
  }

  #removeClipEverywhere(id) {
    for (const [k, p] of [...this.placements]) if (p.clipId === id) { const [r, b] = k.split(':').map(Number); this.remove(r, b); }
  }
}
