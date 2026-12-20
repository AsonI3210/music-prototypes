// Debug panel: press D to show/hide. Shows the last recording's raw capture with
// count-in clicks, downbeat, cut point and trim point, plus the melodic/percussive guess.
import * as config from '../shared/config.js';

const panel = document.createElement('div');
panel.id = 'debug';
panel.hidden = true;
panel.innerHTML = `<b>🔧 Debug (press D to hide)</b> <span class="muted">grey = clicks · red = downbeat (GO) ·
  orange = cut (audio left of it is thrown away) · green = clip start · dashed = trim threshold</span>
  <canvas width="1200" height="180"></canvas><pre></pre>`;
document.body.appendChild(panel);
const style = document.createElement('style');
style.textContent = `#debug { position: fixed; left: 0; right: 0; bottom: 0; background: #fff; border-top: 3px solid #333; padding: 6px 10px; z-index: 50; max-height: 50vh; overflow: auto; }
#debug canvas { width: 100%; height: 180px; background: #f4f4f4; display: block; }
#debug pre { margin: 4px 0 0; font-size: 12px; white-space: pre-wrap; }`;
document.head.appendChild(style);

window.addEventListener('keydown', e => {
  if (!document.documentElement.classList.contains('researcher')) return; // debug panel is researcher-only
  if ((e.key === 'd' || e.key === 'D') && !['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) panel.hidden = !panel.hidden;
});

let last = null;
export function showDebug(debug, info = {}) { last = { debug, info }; draw(); }

function draw() {
  if (!last) return;
  const { debug: d, info } = last;
  const cv = panel.querySelector('canvas');
  const ctx = cv.getContext('2d');
  const w = cv.width, h = cv.height, n = d.raw.length;
  ctx.clearRect(0, 0, w, h);
  let peak = 0;
  const cut = Math.max(0, d.cutIdx);
  for (let i = cut; i < n; i++) peak = Math.max(peak, Math.abs(d.raw[i]));
  const per = Math.max(1, Math.floor(n / w));
  ctx.fillStyle = '#4a6';
  for (let x = 0; x < w; x++) {
    let p = 0;
    for (let i = x * per; i < Math.min(n, (x + 1) * per); i++) p = Math.max(p, Math.abs(d.raw[i]));
    const y = Math.max(1, p * h * 0.95);
    ctx.fillRect(x, (h - y) / 2, 1, y);
  }
  const X = i => (i / n) * w;
  const line = (i, color, dash = []) => { ctx.strokeStyle = color; ctx.setLineDash(dash); ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(X(i), 0); ctx.lineTo(X(i), h); ctx.stroke(); ctx.setLineDash([]); };
  d.clickIdx.forEach(i => line(i, '#999'));
  line(d.downbeatIdx, '#e03131');
  line(d.cutIdx, '#f08c00');
  if (d.startIdx >= 0) line(d.startIdx, '#2f9e44');
  const thr = Math.max(config.TRIM_MIN_ABS, config.TRIM_RATIO * peak) * h * 0.95 / 2;
  ctx.strokeStyle = '#555'; ctx.setLineDash([4, 4]); ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(0, h / 2 - thr); ctx.lineTo(w, h / 2 - thr); ctx.moveTo(0, h / 2 + thr); ctx.lineTo(w, h / 2 + thr); ctx.stroke(); ctx.setLineDash([]);
  const ms = i => `${((i - d.downbeatIdx) / d.sampleRate * 1000).toFixed(0)} ms`;
  const g = d.guess;
  panel.querySelector('pre').textContent = [
    `row: ${info.row}   mode: ${d.keepTiming ? 'keep my timing' : 'first sound on the bar line'}   kind used: ${info.kindUsed}`,
    `guess: ${g ? `${g.kind}, score ${g.score.toFixed(2)} (melodic if >= KIND_SCORE ${config.KIND_SCORE}; frame pitched if periodicity > ${config.KIND_PERIODICITY})` : '—'}`,
    `cut point: ${ms(d.cutIdx)} rel. to downbeat   clip start: ${d.startIdx >= 0 ? ms(d.startIdx) : 'nothing heard'}   peak after cut: ${peak.toFixed(3)}`,
    `trim threshold: max(TRIM_MIN_ABS ${config.TRIM_MIN_ABS}, TRIM_RATIO ${config.TRIM_RATIO} × peak) = ${Math.max(config.TRIM_MIN_ABS, config.TRIM_RATIO * peak).toFixed(3)}   PREROLL_MS ${config.PREROLL_MS}`,
    `LATENCY_MS ${d.latencyMs}   DOWNBEAT_GUARD_MS ${config.DOWNBEAT_GUARD_MS}   browser baseLatency ${fmt(d.inputLatency.baseLatency)} s, outputLatency ${fmt(d.inputLatency.outputLatency)} s   sampleRate ${d.sampleRate}`,
  ].join('\n');
}
const fmt = v => (typeof v === 'number' ? v.toFixed(3) : 'n/a');
