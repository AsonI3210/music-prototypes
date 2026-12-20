// P2 – webcam looks at a sheet of paper. Click 4 corners -> homography -> top-down paper view.
// Colour objects are tracked by HSV threshold on the warped view; output x, y in 0..1 paper coords.
// Optional: MediaPipe ObjectDetector (EfficientDet-Lite0, COCO) for everyday objects.
import { mountTransportBar } from '../shared/engine.js';
import * as V from './vision.js';
import { VISION_MIN_FRAC, VISION_AUTO_WB, VISION_MAX_FRAC, VISION_LARGEST_BLOB, VISION_IGNORE_EDGE, VISION_SKIN_EXCLUDE, VISION_SKIN,
  VISION_HAND_MASK, VISION_HAND_MIN_FPS, VISION_HAND_DILATE } from '../shared/config.js';
import { logEvent } from '../shared/session-log.js';
import { pick } from '../shared/vendor.js';

const LS_KEY = 'p2.calibration.v1';
const $ = id => document.getElementById(id);
const video = $('video'), cam = $('cam'), paper = $('paper');
const camCtx = cam.getContext('2d', { willReadFrequently: true });
const paperCtx = paper.getContext('2d', { willReadFrequently: true });
const PAPER = { landscape: [440, 340], portrait: [264, 340] };

mountTransportBar($('transport'));

// ---- state ------------------------------------------------------------------
const DEFAULT_OBJECTS = [
  { name: 'Red', h: 355, hTol: 15, sMin: 0.45, vMin: 0.3 },
  { name: 'Green', h: 130, hTol: 25, sMin: 0.35, vMin: 0.2 },
  { name: 'Blue', h: 220, hTol: 20, sMin: 0.4, vMin: 0.2 },
  { name: 'Yellow', h: 52, hTol: 12, sMin: 0.45, vMin: 0.45 },
];
let nextObj = 1;
const state = {
  corners: [],          // normalised video coords [[x,y] x4]: TL (far left), TR (far right), BR (near right), BL (near left)
  locked: false,
  orient: 'landscape',
  objects: DEFAULT_OBJECTS.map(o => ({ id: `o${nextObj++}`, ...o })),
  picking: null,        // object id whose colour the next click sets
  positions: {},        // id -> {x, y, t, source, name, color}
  mp: { on: false, detector: null, loading: false, last: [] },
  // false-detection filters (researcher toggles; defaults in config.js)
  filters: { maxArea: VISION_MAX_FRAC < 1, largest: VISION_LARGEST_BLOB, edge: VISION_IGNORE_EDGE, skin: VISION_SKIN_EXCLUDE },
  hand: { want: VISION_HAND_MASK, on: false, landmarker: null, loading: false, fps: null, ms: [], hulls: [], status: '' },
};
// every object has an ON/OFF switch; only ON objects sound / can be saved. Everything starts OFF
// (also the 4 defaults and every newly taught colour). The switch is not stored (each session starts OFF).
for (const o of state.objects) o.on = false;
let H = null, Hinv = null, table = null, warpBuf = null, maskBuf = null;

function save() {
  localStorage.setItem(LS_KEY, JSON.stringify({ corners: state.corners, locked: state.locked, orient: state.orient,
    objects: state.objects.map(({ id, on, ...o }) => o) }));
}
function load() {
  try {
    const s = JSON.parse(localStorage.getItem(LS_KEY) || 'null');
    if (!s) return;
    if (s.corners?.length === 4) state.corners = s.corners;
    state.locked = !!s.locked && state.corners.length === 4;
    state.orient = s.orient || 'landscape';
    if (Array.isArray(s.objects) && s.objects.length) state.objects = s.objects.map(({ on, ...o }) => ({ id: `o${nextObj++}`, ...o, on: false }));
  } catch (e) { console.warn('bad saved calibration', e); }
}
load();
$('orient').value = state.orient;

// ---- camera -------------------------------------------------------------------
async function startCam() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
    video.srcObject = stream;
    await video.play();
    const s = Math.min(1, 640 / video.videoWidth);
    cam.width = Math.round(video.videoWidth * s);
    cam.height = Math.round(video.videoHeight * s);
    rebuild();
    $('startCam').textContent = '📷 Camera on';
  } catch (e) {
    $('calibStatus').textContent = `⚠️ Camera: ${e.name === 'NotAllowedError' ? 'please allow the camera' : e.message}`;
  }
}
$('startCam').onclick = startCam;

// ---- calibration ------------------------------------------------------------------
function rebuild() {
  const [pw, ph] = PAPER[state.orient];
  paper.width = pw; paper.height = ph;
  warpBuf = paperCtx.createImageData(pw, ph);
  maskBuf = new Uint8Array(pw * ph);
  if (state.corners.length === 4) {
    try {
      H = V.paperToImageH(state.corners.map(([x, y]) => [x * cam.width, y * cam.height]));
      Hinv = V.invertH(H);
      table = V.warpTable(H, pw, ph, cam.width, cam.height);
    } catch (e) { H = Hinv = table = null; state.corners = []; }
  } else { H = Hinv = table = null; }
  updateCalibUi();
}
const CORNER_NAMES = ['far-left', 'far-right', 'near-right', 'near-left'];
function updateCalibUi() {
  const n = state.corners.length;
  $('lock').textContent = state.locked ? '🔓 Unlock calibration' : '🔒 Lock calibration';
  document.querySelector('.calib').classList.toggle('locked', state.locked); // calibration controls hide from the child view once locked
  $('lock').disabled = n < 4;
  $('resetCorners').disabled = state.locked;
  $('calibStatus').textContent = state.locked ? '✅ Locked. Click an object to teach its colour.'
    : n < 4 ? `Click the ${CORNER_NAMES[n]} corner of the paper (${n + 1}/4)` : 'Corners set. Lock the calibration when the paper view looks right.';
}
$('resetCorners').onclick = () => { state.corners = []; save(); rebuild(); logEvent('calibration-reset'); };
$('lock').onclick = () => { state.locked = !state.locked; save(); updateCalibUi(); logEvent(state.locked ? 'calibration-lock' : 'calibration-unlock', { corners: state.corners }); };
$('orient').onchange = e => { state.orient = e.target.value; save(); rebuild(); };

function canvasPoint(canvas, e) {
  const r = canvas.getBoundingClientRect();
  return [(e.clientX - r.left) * canvas.width / r.width, (e.clientY - r.top) * canvas.height / r.height];
}
function sampleAt(ctx, x, y) {
  const d = ctx.getImageData(Math.max(0, Math.round(x) - 3), Math.max(0, Math.round(y) - 3), 7, 7).data;
  let r = 0, g = 0, b = 0, n = 0;
  for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
  return [r / n, g / n, b / n];
}
function teachColour(rgb) {
  const spec = V.specFromSample(...rgb);
  let obj = state.objects.find(o => o.id === state.picking);
  if (!obj) { obj = { id: `o${nextObj++}`, name: `Object ${state.objects.length + 1}`, on: false }; state.objects.push(obj); } // new colours start OFF
  Object.assign(obj, spec);
  logEvent('colour', { object: obj.id, name: obj.name, ...spec });
  state.picking = null;
  save(); renderObjects();
}
cam.addEventListener('click', e => {
  const [x, y] = canvasPoint(cam, e);
  if (!state.locked) {
    if (state.corners.length >= 4) state.corners = [];
    state.corners.push([x / cam.width, y / cam.height]);
    save(); rebuild();
  } else {
    teachColour(sampleAt(camCtx, x, y));
  }
});
paper.addEventListener('click', e => { if (table) { const [x, y] = canvasPoint(paper, e); teachColour(sampleAt(paperCtx, x, y)); } });

// ---- objects table ------------------------------------------------------------------
const cssColour = o => `hsl(${o.h}, 85%, 50%)`;
let objectCells = () => '';          // sound.js adds per-object sound controls
let onObjectsRendered = () => {};
function renderObjects() {
  $('objRows').innerHTML = state.objects.map(o => `<tr data-id="${o.id}" class="${state.picking === o.id ? 'picking' : ''} ${o.on ? 'is-on' : 'is-off'}">
    <td><label class="switch-only" title="ON = this object makes sound"><input type="checkbox" data-act="on" ${o.on ? 'checked' : ''}> <span class="onoff">${o.on ? 'ON' : 'OFF'}</span></label></td>
    <td><span class="swatch" style="background:${cssColour(o)}"></span></td>
    <td><input class="name" data-k="name" value="${o.name}"></td>
    <td class="researcher-only"><input type="number" data-k="h" min="0" max="360" value="${o.h}"></td>
    <td class="researcher-only"><input type="number" data-k="hTol" min="1" max="90" value="${o.hTol}"></td>
    <td class="researcher-only"><input type="number" data-k="sMin" min="0" max="1" step="0.05" value="${o.sMin}"></td>
    <td class="researcher-only"><input type="number" data-k="vMin" min="0" max="1" step="0.05" value="${o.vMin}"></td>
    <td class="pos researcher-only">–</td>
    ${objectCells(o)}
    <td><button data-act="pick" title="Next click on the camera/paper sets this colour">🎯 pick colour</button> <button data-act="del">🗑</button></td></tr>`).join('');
  $('objRows').querySelectorAll('tr').forEach(tr => {
    const o = state.objects.find(x => x.id === tr.dataset.id);
    tr.querySelectorAll('input[data-k]').forEach(inp => {
      inp.onchange = () => { o[inp.dataset.k] = inp.dataset.k === 'name' ? inp.value : +inp.value; save(); renderObjects(); };
    });
    tr.querySelector('[data-act=on]').onchange = e => { o.on = e.target.checked; logEvent('object-on', { object: o.id, name: o.name, on: o.on }); renderObjects(); };
    tr.querySelector('[data-act=pick]').onclick = () => { state.picking = state.picking === o.id ? null : o.id; renderObjects(); };
    tr.querySelector('[data-act=del]').onclick = () => { state.objects = state.objects.filter(x => x !== o); delete state.positions[o.id]; save(); renderObjects(); };
  });
  onObjectsRendered();
}
$('addObj').onclick = () => {
  const o = { id: `o${nextObj++}`, name: `Object ${state.objects.length + 1}`, h: 30, hTol: 15, sMin: 0.4, vMin: 0.3, on: false };
  state.objects.push(o); state.picking = o.id; save(); renderObjects();
};

// ---- MediaPipe (optional) --------------------------------------------------------------
const MP_VER = '0.10.14';
const MP_CDN = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VER}/`;
let mpFiles = null;
async function mediapipe() { // bundle + wasm fileset, vendor first
  return (mpFiles ||= (async () => {
    const mod = await import(await pick('mediapipe/vision_bundle.mjs', `${MP_CDN}vision_bundle.mjs`));
    const fileset = await mod.FilesetResolver.forVisionTasks((await pick('mediapipe/wasm/vision_wasm_internal.wasm', `${MP_CDN}wasm/`)).replace(/vision_wasm_internal\.wasm$/, ''));
    return { mod, fileset };
  })().catch(e => { mpFiles = null; throw e; }));
}
const MP_IGNORE = new Set(['person', 'dining table']);
$('mpToggle').onchange = async e => {
  state.mp.on = e.target.checked;
  if (!state.mp.on) { for (const id of Object.keys(state.positions)) if (id.startsWith('mp:')) delete state.positions[id]; return; }
  if (state.mp.detector || state.mp.loading) return;
  state.mp.loading = true;
  $('calibStatus').textContent = '⏳ Loading MediaPipe object detector…';
  try {
    const { mod: { ObjectDetector }, fileset } = await mediapipe();
    const modelPath = await pick('mediapipe/efficientdet_lite0.tflite', 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/int8/1/efficientdet_lite0.tflite');
    const opts = delegate => ({
      baseOptions: { modelAssetPath: modelPath, delegate },
      scoreThreshold: 0.35, maxResults: 6, runningMode: 'VIDEO',
    });
    try { state.mp.detector = await ObjectDetector.createFromOptions(fileset, opts('GPU')); }
    catch (err) { console.warn('MediaPipe GPU failed, using CPU', err); state.mp.detector = await ObjectDetector.createFromOptions(fileset, opts('CPU')); }
    updateCalibUi();
  } catch (err) {
    console.warn(err);
    $('calibStatus').textContent = `⚠️ MediaPipe failed: ${err.message}`;
    $('mpToggle').checked = state.mp.on = false;
  } finally { state.mp.loading = false; }
};
let lastMp = 0;
function runMediaPipe(now) {
  if (!state.mp.on || !state.mp.detector || !Hinv || now - lastMp < 100 || video.readyState < 2) return;
  lastMp = now;
  const res = state.mp.detector.detectForVideo(video, now);
  const sx = cam.width / video.videoWidth, sy = cam.height / video.videoHeight;
  const best = {};
  state.mp.last = [];
  for (const d of res.detections || []) {
    const c = d.categories[0];
    if (!c || MP_IGNORE.has(c.categoryName)) continue;
    const b = d.boundingBox;
    const box = [b.originX * sx, b.originY * sy, b.width * sx, b.height * sy];
    state.mp.last.push({ box, label: c.categoryName, score: c.score });
    const [u, v] = V.applyH(Hinv, box[0] + box[2] / 2, box[1] + box[3]); // bottom centre = where it touches the paper
    if (u < -0.05 || u > 1.05 || v < -0.05 || v > 1.05) continue;
    if (!best[c.categoryName] || best[c.categoryName].score < c.score) best[c.categoryName] = { x: Math.min(1, Math.max(0, u)), y: Math.min(1, Math.max(0, v)), score: c.score };
  }
  for (const id of Object.keys(state.positions)) if (id.startsWith('mp:') && !best[id.slice(3)]) delete state.positions[id];
  for (const [label, p] of Object.entries(best)) {
    state.positions[`mp:${label}`] = { x: p.x, y: p.y, t: now, source: 'mediapipe', name: `🤖 ${label}`, color: '#7048e8', on: true }; // researcher feature: always on
  }
}

// ---- ✋ hand mask: MediaPipe Hand Landmarker -> convex hull of the landmarks (dilated) is ignored ----
const webglOk = (() => { try { return !!document.createElement('canvas').getContext('webgl2'); } catch { return false; } })();
async function startHand() {
  const h = state.hand;
  if (h.landmarker || h.loading) return;
  if (!webglOk) { h.status = 'no WebGL – hand mask off'; h.on = false; updateFilterUi(); return; }
  h.loading = true; h.status = 'loading…'; updateFilterUi();
  try {
    const { mod: { HandLandmarker }, fileset } = await mediapipe();
    const modelAssetPath = await pick('mediapipe/hand_landmarker.task', 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task');
    h.landmarker = await HandLandmarker.createFromOptions(fileset, { baseOptions: { modelAssetPath, delegate: 'GPU' }, runningMode: 'VIDEO', numHands: 2 });
    h.on = true; h.ms = []; h.status = 'measuring speed…';
  } catch (e) {
    console.warn('hand landmarker failed', e);
    h.on = false; h.status = `unavailable (${e.message || e})`;
  } finally { h.loading = false; updateFilterUi(); }
}
let lastHand = 0;
function runHand(now, pw, ph) {
  const h = state.hand;
  h.hulls = [];
  if (!h.on || !h.landmarker || !Hinv || video.readyState < 2 || now <= lastHand) return null;
  lastHand = now;
  const t0 = performance.now();
  const res = h.landmarker.detectForVideo(video, now);
  const ms = performance.now() - t0;
  if (h.ms.length < 30) {
    h.ms.push(ms);
    if (h.ms.length === 30) { // speed check: the detection must leave room for >= VISION_HAND_MIN_FPS frames per second
      const avg = h.ms.slice(5).reduce((a, b) => a + b, 0) / 25;
      h.fps = Math.round(1000 / Math.max(avg, 1)); // detections per second this device could do
      try { localStorage.setItem('mp.handFps', String(h.fps)); } catch { /* ignore */ }
      logEvent('hand-mask-speed', { fps: h.fps, ms: +avg.toFixed(1) });
      if (h.want === 'auto' && h.fps < VISION_HAND_MIN_FPS) { h.on = false; h.status = `off: only ${h.fps} fps here (needs ${VISION_HAND_MIN_FPS})`; }
      else h.status = `on · ${h.fps} fps`;
      updateFilterUi();
    }
  }
  if (!res.landmarks?.length) return null;
  const mask = new Uint8Array(pw * ph);
  for (const lm of res.landmarks) {
    const pts = lm.map(p => { const [u, v] = V.applyH(Hinv, p.x * cam.width, p.y * cam.height); return [u * pw, v * ph]; });
    const hull = V.dilate(V.convexHull(pts), VISION_HAND_DILATE, 8);
    V.fillConvex(mask, pw, ph, hull);
    h.hulls.push(hull);
  }
  return mask;
}
function updateFilterUi() {
  const f = state.filters;
  for (const k of Object.keys(f)) { const el = document.querySelector(`[data-filter=${k}]`); if (el) el.checked = f[k]; }
  const hEl = $('handToggle'); if (hEl) hEl.checked = state.hand.on || state.hand.loading;
  const st = $('handStatus'); if (st) st.textContent = state.hand.status;
}
document.querySelectorAll('[data-filter]').forEach(el => { el.onchange = () => { state.filters[el.dataset.filter] = el.checked; logEvent('filter', { [el.dataset.filter]: el.checked }); }; });
$('handToggle').onchange = e => {
  state.hand.want = e.target.checked;
  if (e.target.checked) { if (state.hand.landmarker) { state.hand.on = true; state.hand.status = state.hand.fps ? `on · ${state.hand.fps} fps` : 'on'; } else startHand(); }
  else { state.hand.on = false; state.hand.status = 'off'; }
  logEvent('filter', { hand: e.target.checked });
  updateFilterUi();
};
{ // default 'auto' = try it and keep it if it is fast enough; ?hand=1 / ?hand=0 overrides
  const q = new URLSearchParams(location.search).get('hand');
  if (q === '1' || q === '0') state.hand.want = q === '1';
  if (state.hand.want) startHand(); else { state.hand.status = 'off'; updateFilterUi(); }
}

// ---- main loop ----------------------------------------------------------------------
let onTracked = () => {};            // sound hook: (positions, now) => void
let lastFrame = 0;
function frame(now) {
  requestAnimationFrame(frame);
  if (video.readyState < 2 || now - lastFrame < 33) return;
  lastFrame = now;
  camCtx.drawImage(video, 0, 0, cam.width, cam.height);
  const camImg = table ? camCtx.getImageData(0, 0, cam.width, cam.height) : null;
  // calibration overlay
  camCtx.lineWidth = 2;
  camCtx.strokeStyle = '#0f0';
  camCtx.fillStyle = '#0f0';
  camCtx.font = 'bold 14px sans-serif';
  if (state.corners.length) {
    camCtx.beginPath();
    state.corners.forEach(([x, y], i) => { const X = x * cam.width, Y = y * cam.height; i ? camCtx.lineTo(X, Y) : camCtx.moveTo(X, Y); });
    if (state.corners.length === 4) camCtx.closePath();
    camCtx.stroke();
    state.corners.forEach(([x, y], i) => { camCtx.beginPath(); camCtx.arc(x * cam.width, y * cam.height, 5, 0, 7); camCtx.fill(); camCtx.fillText(String(i + 1), x * cam.width + 7, y * cam.height - 7); });
  }
  if (!table) { paperCtx.fillStyle = '#eee'; paperCtx.fillRect(0, 0, paper.width, paper.height); paperCtx.fillStyle = '#555'; paperCtx.fillText('Click the 4 paper corners on the camera view', 10, 20); return; }
  V.warp(table, camImg.data, warpBuf.data);
  state.wbGains = VISION_AUTO_WB ? V.whiteBalance(warpBuf.data) : [1, 1, 1];
  const showMask = $('showMask').checked;
  if (showMask) maskBuf.fill(0);
  const f = state.filters;
  const handMask = runHand(now, paper.width, paper.height);
  const res = V.trackColours(warpBuf.data, paper.width, paper.height, state.objects.map(o => ({ ...o })), {
    minFrac: VISION_MIN_FRAC, maxFrac: f.maxArea ? VISION_MAX_FRAC : 1, largest: f.largest, ignoreEdge: f.edge,
    skin: f.skin ? VISION_SKIN : null, ignore: handMask, maskOut: showMask ? maskBuf : null });
  if (showMask) {
    const d = warpBuf.data;
    for (let i = 0; i < maskBuf.length; i++) {
      if (!maskBuf[i]) { d[i * 4] *= 0.35; d[i * 4 + 1] *= 0.35; d[i * 4 + 2] *= 0.35; } // dim everything that is NOT matched
      else if (maskBuf[i] === 255) { d[i * 4] = 255; d[i * 4 + 1] = 0; d[i * 4 + 2] = 255; } // skin / hand: magenta
    }
  }
  paperCtx.putImageData(warpBuf, 0, 0);
  for (const o of state.objects) {
    const p = res[o.id];
    if (p) state.positions[o.id] = { x: p.x, y: p.y, t: now, source: 'colour', name: o.name, color: cssColour(o), count: p.count, on: !!o.on };
    else delete state.positions[o.id];
  }
  runMediaPipe(now);
  onTracked(state.positions, now);
  // draw dots + values on the paper view, and markers on the camera view
  for (const [id, p] of Object.entries(state.positions)) {
    const X = p.x * paper.width, Y = p.y * paper.height;
    if (!p.on) { // OFF object: only a faint dashed outline, so the researcher can see what is detected
      paperCtx.save(); paperCtx.globalAlpha = 0.45; paperCtx.setLineDash([4, 3]); paperCtx.strokeStyle = p.color; paperCtx.lineWidth = 2;
      paperCtx.beginPath(); paperCtx.arc(X, Y, 11, 0, 7); paperCtx.stroke(); paperCtx.restore();
      const cell = document.querySelector(`tr[data-id="${id}"] .pos`);
      if (cell) cell.textContent = `${p.x.toFixed(2)}, ${p.y.toFixed(2)} (off)`;
      continue;
    }
    paperCtx.fillStyle = p.color; paperCtx.strokeStyle = '#000'; paperCtx.lineWidth = 2;
    paperCtx.beginPath(); paperCtx.arc(X, Y, 8, 0, 7); paperCtx.fill(); paperCtx.stroke();
    const label = p.label || `${p.name} (${p.x.toFixed(2)}, ${p.y.toFixed(2)})`;
    paperCtx.font = 'bold 12px sans-serif';
    paperCtx.lineWidth = 3; paperCtx.strokeStyle = '#fff'; paperCtx.strokeText(label, X + 11, Y + 4);
    paperCtx.fillStyle = '#000'; paperCtx.fillText(label, X + 11, Y + 4);
    const [cx, cy] = V.applyH(H, p.x, p.y);
    camCtx.strokeStyle = p.color; camCtx.lineWidth = 3; camCtx.beginPath(); camCtx.arc(cx, cy, 10, 0, 7); camCtx.stroke();
    const cell = document.querySelector(`tr[data-id="${id}"] .pos`);
    if (cell) cell.textContent = `${p.x.toFixed(2)}, ${p.y.toFixed(2)}`;
  }
  for (const o of state.objects) if (!state.positions[o.id]) { const cell = document.querySelector(`tr[data-id="${o.id}"] .pos`); if (cell) cell.textContent = '–'; }
  for (const hull of state.hand.hulls) { // hand mask outline on the paper view
    paperCtx.save(); paperCtx.strokeStyle = '#ae3ec9'; paperCtx.setLineDash([5, 4]); paperCtx.lineWidth = 2; paperCtx.beginPath();
    hull.forEach(([x, y], i) => (i ? paperCtx.lineTo(x, y) : paperCtx.moveTo(x, y))); paperCtx.closePath(); paperCtx.stroke(); paperCtx.restore();
  }
  if (state.mp.on) for (const d of state.mp.last) {
    camCtx.strokeStyle = '#7048e8'; camCtx.lineWidth = 2; camCtx.strokeRect(...d.box);
    camCtx.fillStyle = '#7048e8'; camCtx.fillText(`${d.label} ${(d.score * 100).toFixed(0)}%`, d.box[0] + 3, d.box[1] + 14);
  }
}

// ---- hooks for sound.js + tests -------------------------------------------------------
export const p2 = {
  state,
  setCorners(c) { state.corners = c; save(); rebuild(); },
  setLocked(l) { state.locked = l; save(); updateCalibUi(); },
  setOn(name, on = true) { const o = state.objects.find(x => x.name === name || x.id === name); if (o) { o.on = on; renderObjects(); } return o; },
  setFilters(f) { Object.assign(state.filters, f); updateFilterUi(); },
  set onTracked(f) { onTracked = f; },
  set objectCells(f) { objectCells = f; renderObjects(); },
  set onObjectsRendered(f) { onObjectsRendered = f; renderObjects(); },
  renderObjects,
};
window.__p2 = p2;

renderObjects();
rebuild();
requestAnimationFrame(frame);
startCam();
const sound = await import('./sound.js').catch(e => { console.warn('sound module missing', e); return null; });
const soundApi = sound?.init(p2, { onAction: logEvent });
if (soundApi) {
  const { mountExportButtons } = await import('../shared/export.js');
  mountExportButtons($('transport'), { page: 'p2-vision', render: () => soundApi.renderTracks() });
}
document.body.dataset.ready = '1';
