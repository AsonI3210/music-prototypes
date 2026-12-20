// /diagnostics/ — one-click device check for the prototypes.
// Every test returns {status: 'ok'|'warn'|'fail'|'skip', summary, data}. "Copy results" gives JSON + a short summary.
// Test hooks: ?loopback=<ms> routes the page's own output into the mic capture with that delay (headless tests).
import Tone from '../shared/tone.js';
import { engine } from '../shared/engine.js';
import * as config from '../shared/config.js';
import { OVERRIDES_KEY, AI_MAX_MS_PER_SEC } from '../shared/config.js';
import { getMic, captureWhile, measureRoundTrip, recordClip, _captureNode } from '../shared/recorder.js';
import { noiseFloorPeak } from '../shared/audio-utils.js';
import { quickTransfer, aiTransfer, BENCH_KEY, aiBenchmark } from '../shared/tonetransfer.js';
import { downloadBlob, stamp } from '../shared/session-log.js';
import * as V from '../p2-vision/vision.js';
import { hasLocal } from '../shared/vendor.js';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const results = {};
const db = x => (x > 0 ? +(20 * Math.log10(x)).toFixed(1) : -120);
const sleep = ms => new Promise(r => setTimeout(r, ms));

function readOverrides() { try { return JSON.parse(localStorage.getItem(OVERRIDES_KEY) || '{}'); } catch { return {}; } }
function writeOverride(k, v) { const o = readOverrides(); if (v === null) delete o[k]; else o[k] = v; localStorage.setItem(OVERRIDES_KEY, JSON.stringify(o)); }

let loopbackDone = false;
async function micReady() {
  await engine.unlock();
  await getMic();
  if (params.has('loopback') && !loopbackDone) { // test hook: speaker -> (delay) -> mic capture
    const raw = Tone.getContext().rawContext;
    const d = raw.createDelay(1); d.delayTime.value = (+params.get('loopback') || 0) / 1000;
    Tone.getDestination().connect(d); d.connect(_captureNode());
    loopbackDone = true;
  }
}

// ---- tests ----------------------------------------------------------------------------------------
const TESTS = [
  {
    id: 'env', title: '💻 Computer & browser', how: 'Browser, graphics chip, sound settings, microphones and cameras.',
    async run() {
      await engine.unlock();
      const raw = Tone.getContext().rawContext;
      const d = { userAgent: navigator.userAgent, secureContext: isSecureContext, url: location.href, screen: `${screen.width}x${screen.height}@${devicePixelRatio}` };
      const ua = navigator.userAgentData?.brands?.find(b => /Chrome|Edge|Firefox/.test(b.brand));
      d.browser = ua ? `${ua.brand} ${ua.version}` : (navigator.userAgent.match(/(Firefox|Chrome|Safari)\/[\d.]+/) || ['?'])[0];
      try {
        const gl = document.createElement('canvas').getContext('webgl2') || document.createElement('canvas').getContext('webgl');
        const ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
        d.webgl = gl ? (ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)) : 'none';
        d.webglVersion = gl ? gl.getParameter(gl.VERSION) : null;
      } catch (e) { d.webgl = `error: ${e.message}`; }
      try {
        const a = navigator.gpu && await navigator.gpu.requestAdapter();
        d.webgpu = a ? (a.info ? `${a.info.vendor} ${a.info.architecture} ${a.info.description || ''}`.trim() : 'available') : 'none';
      } catch (e) { d.webgpu = 'none'; }
      d.audio = { sampleRate: raw.sampleRate, baseLatencyMs: +(raw.baseLatency * 1000).toFixed(1), outputLatencyMs: raw.outputLatency !== undefined ? +(raw.outputLatency * 1000).toFixed(1) : null };
      try {
        const devs = await navigator.mediaDevices.enumerateDevices();
        d.mics = devs.filter(x => x.kind === 'audioinput').map(x => x.label || '(name hidden until allowed)');
        d.cameras = devs.filter(x => x.kind === 'videoinput').map(x => x.label || '(name hidden until allowed)');
        d.speakers = devs.filter(x => x.kind === 'audiooutput').map(x => x.label || '(name hidden)');
      } catch (e) { d.mics = d.cameras = []; }
      // are the local (offline) copies there?
      const KEY_FILES = ['tone/Tone.js', 'magenta/magentamusic.js', 'spice/model.json', 'ddsp/violin/model.json', 'ddsp/flute/model.json',
        'ddsp/trumpet/model.json', 'ddsp/tenor_saxophone/model.json', 'mediapipe/vision_bundle.mjs', 'mediapipe/wasm/vision_wasm_internal.wasm',
        'mediapipe/efficientdet_lite0.tflite', 'mediapipe/hand_landmarker.task', 'samples/piano/C4.mp3', 'samples/violin/A4.mp3', 'drums/acoustic-kit/kick.mp3'];
      const have = await Promise.all(KEY_FILES.map(hasLocal));
      d.offlineMissing = KEY_FILES.filter((_, i) => !have[i]);
      d.toneSource = document.querySelector('script[src*="unpkg.com/tone"]') ? 'CDN (local copy missing)' : 'local';
      d.overrides = readOverrides();
      d.config = { LATENCY_MS: config.LATENCY_MS, TRIM_MIN_ABS: config.TRIM_MIN_ABS, TRIM_NOISE_FACTOR: config.TRIM_NOISE_FACTOR, DOWNBEAT_GUARD_MS: config.DOWNBEAT_GUARD_MS };
      const soft = /swiftshader|llvmpipe|software|basic render/i.test(d.webgl);
      const status = !d.secureContext ? 'fail' : (soft || d.webgl === 'none' || !d.mics.length) ? 'warn' : 'ok';
      return { status, data: d,
        summary: `${d.browser} · graphics: ${d.webgl}${soft ? ' (software – AI will be slow)' : ''} · WebGPU: ${d.webgpu}\n` +
          `audio ${d.audio.sampleRate} Hz, base latency ${d.audio.baseLatencyMs} ms, output latency ${d.audio.outputLatencyMs ?? '?'} ms\n` +
          `${d.mics.length} mic(s), ${d.cameras.length} camera(s)${d.secureContext ? '' : ' · ⚠️ NOT a secure context: open via http://localhost'}\n` +
          `offline mode: ${d.offlineMissing.length ? `⚠️ ${d.offlineMissing.length} local file(s) missing, those load from the internet: ${d.offlineMissing.join(', ')}` : 'all files local ✓ (works without internet)'}` };
    },
  },
  {
    id: 'mic', title: '🎤 Microphone check (3 s)', how: 'When it says “Recording”, say “hello” or clap once at a normal loudness.',
    async run(say) {
      await micReady();
      say('Recording… say “hello” or clap once');
      const { data, sampleRate } = await captureWhile(3);
      let peak = 0, clipped = 0;
      for (const x of data) { const a = Math.abs(x); if (a > peak) peak = a; if (a >= 0.99) clipped++; }
      // noise floor: quietest 10 % of 50 ms windows (RMS)
      const w = Math.round(sampleRate * 0.05), rms = [];
      for (let s = 0; s + w <= data.length; s += w) { let e = 0; for (let i = s; i < s + w; i++) e += data[i] * data[i]; rms.push(Math.sqrt(e / w)); }
      rms.sort((a, b) => a - b);
      const noise = rms[Math.floor(rms.length * 0.1)] || 0;
      const d = { peakDb: db(peak), noiseFloorDb: db(noise), noisePeakDb: db(noiseFloorPeak(data, sampleRate)), clippedSamples: clipped, seconds: +(data.length / sampleRate).toFixed(2) };
      const snr = d.peakDb - d.noiseFloorDb;
      const notes = [];
      if (peak < 0.01) notes.push('almost nothing heard – is the right mic selected / unmuted?');
      else if (d.peakDb < -30) notes.push('very quiet – move closer or raise the mic level');
      if (clipped > 10) notes.push('too loud: the sound is clipping – lower the mic level');
      if (d.noiseFloorDb > -45) notes.push('noisy room or noisy mic');
      const status = peak < 0.01 ? 'fail' : notes.length ? 'warn' : 'ok';
      return { status, data: d, summary: `loudest ${d.peakDb} dBFS · room noise ${d.noiseFloorDb} dBFS · difference ${snr.toFixed(0)} dB · clipped samples ${clipped}${notes.length ? '\n⚠️ ' + notes.join('; ') : ''}` };
    },
  },
  {
    id: 'latency', title: '⏱️ Speaker → mic delay (8 clicks)', how: 'Plays 8 clicks on the speakers and listens for them. Use speakers, stay quiet. Sets LATENCY_MS for “Keep my timing”.',
    async run(say) {
      await micReady();
      say('Playing 8 clicks… stay quiet');
      const r = await measureRoundTrip({ n: 8 });
      const current = config.LATENCY_MS;
      let status = 'ok', summary;
      if (r.detected < 5) {
        status = 'warn';
        summary = `only heard ${r.detected} of 8 clicks (loudest ${db(r.clickPeak)} dBFS). Turn the speakers up, or you are on headphones – then this test does not apply.`;
      } else {
        if (r.spreadMs > 15) status = 'warn';
        summary = `heard ${r.detected}/8 clicks · delay ${r.ms} ms (spread ${r.spreadMs} ms${r.spreadMs > 15 ? ' – unstable, run again' : ''})\n` +
          `suggested LATENCY_MS = ${r.ms} (now ${current}${readOverrides().LATENCY_MS !== undefined ? ', set on this computer' : ', default'})`;
      }
      return { status, data: { ...r, currentLatencyMs: current, suggestedLatencyMs: r.detected >= 5 ? r.ms : null }, summary,
        action: r.detected >= 5 && r.ms !== current ? { label: `✅ Apply ${r.ms} ms`, run: () => { writeOverride('LATENCY_MS', r.ms); return `Saved: LATENCY_MS = ${r.ms} ms on this computer (reload the pages).`; } } : null };
    },
  },
  {
    id: 'bleed', title: '🔈 Count-in leaking into recordings', how: 'Runs a real P1 recording (4 clicks, 1 bar) in silence on the speakers. Stay quiet: nothing should be recorded.',
    async run(say) {
      await micReady();
      say('Recording in silence… stay quiet');
      const { buffer, debug } = await recordClip({ onState: s => say(`Recording in silence… (${s})`) });
      const sr = debug.sampleRate;
      let clickPeak = 0;
      for (const i of debug.clickIdx) for (let k = i; k < Math.min(debug.raw.length, i + 0.3 * sr); k++) clickPeak = Math.max(clickPeak, Math.abs(debug.raw[k]));
      const d = { clipCreated: !!buffer, clipSeconds: buffer ? +buffer.duration.toFixed(2) : null, clickPeakDb: db(clickPeak),
        cutAfterLastClickMs: Math.round((debug.cutIdx - debug.clickIdx.at(-1)) / sr * 1000), latencyMs: debug.latencyMs };
      const keep = await recordClip({ keepTiming: true, onState: s => say(`“Keep my timing” recording in silence… (${s})`) });
      // in keep-timing mode a clip is always made: check its first 150 ms for a click
      let head = 0;
      if (keep.buffer) { const c = keep.buffer.getChannelData(0); for (let i = 0; i < Math.min(c.length, 0.15 * sr); i++) head = Math.max(head, Math.abs(c[i])); }
      d.keepTimingStartPeakDb = db(head);
      const clickInKeep = head > Math.max(0.02, clickPeak * 0.3) && clickPeak > 0.02;
      const status = buffer || clickInKeep ? 'fail' : 'ok';
      return { status, data: d,
        summary: `clicks reached the mic at ${d.clickPeakDb} dBFS · ${buffer ? `❌ a ${d.clipSeconds} s clip was made from silence (click leaked)` : 'no clip made from silence ✓'}` +
          ` · keep-timing start ${d.keepTimingStartPeakDb} dBFS${clickInKeep ? ' ❌ click at the start' : ' ✓'}` };
    },
  },
  {
    id: 'tt', title: '🪄 Change-instrument speed', how: 'Converts a built-in hum (3 s) with quick mode and with the AI (DDSP). The AI needs WebGL; first run downloads ~20 MB.',
    async run(say) {
      await engine.unlock();
      const hum = makeHum(3);
      const d = { audioSeconds: 3 };
      say('Quick mode…');
      let t = performance.now();
      const q = await quickTransfer(hum, 'flute');
      d.quickMs = Math.round(performance.now() - t);
      outputs.hum = hum; outputs.quick = q.buffer;
      try {
        say('AI (DDSP): loading models + first run…');
        t = performance.now();
        await aiTransfer(hum, 'flute', m => say(`AI: ${m}`));
        d.aiColdMs = Math.round(performance.now() - t);
        say('AI: second run (models loaded)…');
        t = performance.now();
        const a = await aiTransfer(hum, 'flute');
        d.aiWarmMs = Math.round(performance.now() - t);
        d.aiMsPerSec = Math.round(d.aiWarmMs / 3);
        outputs.ai = a.buffer;
        d.aiOk = true;
      } catch (e) { d.aiOk = false; d.aiError = String(e.message || e); }
      const fast = d.aiOk && d.aiMsPerSec < AI_MAX_MS_PER_SEC;
      localStorage.setItem(BENCH_KEY, JSON.stringify({ ok: !!d.aiOk, msPerSec: d.aiMsPerSec ?? null, coldMs: d.aiColdMs ?? null, renderer: results.env?.data?.webgl || null, date: new Date().toISOString() }));
      d.aiButtonWillShow = fast;
      return { status: d.aiOk ? (fast ? 'ok' : 'warn') : 'warn', data: d,
        summary: `quick mode ${d.quickMs} ms for 3 s\n` + (d.aiOk
          ? `AI ${d.aiWarmMs} ms for 3 s = ${(d.aiMsPerSec / 1000).toFixed(2)} s per second of audio (first run incl. download ${(d.aiColdMs / 1000).toFixed(1)} s)\n` +
            `→ “✨ AI version” button ${fast ? 'WILL be shown' : `hidden (slower than ${AI_MAX_MS_PER_SEC / 1000} s per second)`} in P1 on this computer`
          : `AI does not work here: ${d.aiError}\n→ “✨ AI version” button hidden`),
        listen: true };
    },
  },
  {
    id: 'camera', title: '📷 Camera & paper', how: 'Shows the camera. If P2 is calibrated, measures the light on the paper and how many colour objects it sees. Put your objects on the paper first.',
    async run(say) {
      const calib = (() => { try { return JSON.parse(localStorage.getItem('p2.calibration.v1') || 'null'); } catch { return null; } })();
      say('Starting the camera…');
      const stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 } } });
      const video = document.createElement('video');
      video.srcObject = stream; video.muted = true; video.playsInline = true;
      await video.play();
      while (!video.videoWidth) await sleep(50);
      await sleep(800); // auto-exposure settles
      const view = $('camView'); view.innerHTML = ''; view.append(video);
      const s = Math.min(1, 640 / video.videoWidth);
      const cam = document.createElement('canvas'); cam.width = Math.round(video.videoWidth * s); cam.height = Math.round(video.videoHeight * s);
      const cctx = cam.getContext('2d', { willReadFrequently: true });
      cctx.drawImage(video, 0, 0, cam.width, cam.height);
      const img = cctx.getImageData(0, 0, cam.width, cam.height);
      const d = { camera: `${video.videoWidth}x${video.videoHeight}`, calibrated: !!(calib && calib.corners?.length === 4) };
      let pix = img.data, W = cam.width, H = cam.height;
      if (d.calibrated) {
        const [pw, ph] = calib.orient === 'portrait' ? [264, 340] : [440, 340];
        const Hm = V.paperToImageH(calib.corners.map(([x, y]) => [x * cam.width, y * cam.height]));
        const table = V.warpTable(Hm, pw, ph, cam.width, cam.height);
        const out = new ImageData(pw, ph);
        V.warp(table, img.data, out.data);
        pix = out.data; W = pw; H = ph;
        const pc = document.createElement('canvas'); pc.width = pw; pc.height = ph; pc.getContext('2d').putImageData(out, 0, 0); view.append(pc);
      }
      // paper = brighter half of the pixels
      const lum = [];
      for (let i = 0; i < pix.length; i += 16) lum.push((pix[i] + pix[i + 1] + pix[i + 2]) / 3);
      const thr = [...lum].sort((a, b) => a - b)[lum.length >> 1];
      let r = 0, g = 0, b = 0, n = 0;
      for (let i = 0, k = 0; i < pix.length; i += 16, k++) if (lum[k] >= thr) { r += pix[i]; g += pix[i + 1]; b += pix[i + 2]; n++; }
      r /= n; g /= n; b /= n;
      const mean = (r + g + b) / 3;
      d.paperBrightness = Math.round(mean);            // 0..255
      d.paperRGB = [r, g, b].map(Math.round);
      d.colourCastPct = Math.round((r - b) / mean * 100); // + warm (yellow/orange light), − cool (blue light)
      if (d.calibrated && Array.isArray(calib.objects)) {
        if (config.VISION_AUTO_WB) V.whiteBalance(pix);
        const specs = calib.objects.map((o, i) => ({ id: `o${i}`, ...o }));
        const found = V.trackColours(pix, W, H, specs, { minFrac: config.VISION_MIN_FRAC });
        d.objectsConfigured = specs.map(o => o.name);
        d.objectsSeen = specs.filter(o => found[o.id]).map(o => o.name);
      }
      stream.getTracks().forEach(t => t.stop());
      const notes = [];
      if (d.paperBrightness < 110) notes.push('dark – add light');
      if (d.paperBrightness > 245) notes.push('over-exposed – less light or move the lamp');
      if (Math.abs(d.colourCastPct) > 25) notes.push(`strong ${d.colourCastPct > 0 ? 'warm/yellow' : 'cool/blue'} light (auto white balance should cope)`);
      if (!d.calibrated) notes.push('P2 not calibrated yet: open P2, click the 4 paper corners, lock, then run this again');
      const status = !d.calibrated ? 'warn' : notes.length ? 'warn' : 'ok';
      return { status, data: d,
        summary: `${d.calibrated ? 'paper' : 'whole picture (not calibrated)'}: brightness ${d.paperBrightness}/255, colour cast ${d.colourCastPct > 0 ? '+' : ''}${d.colourCastPct}% ${d.colourCastPct > 0 ? '(warm)' : '(cool)'}` +
          (d.objectsConfigured ? `\nobjects seen: ${d.objectsSeen.length}/${d.objectsConfigured.length} (${d.objectsSeen.join(', ') || 'none'}; configured: ${d.objectsConfigured.join(', ')})` : '') +
          (notes.length ? `\n⚠️ ${notes.join('; ')}` : '') };
    },
  },
];

// ---- built-in hum: G3-A3-C4-A3 with harmonics, a little vibrato and breath ----------------------
const outputs = {};
function makeHum(sec) {
  const sr = 44100, n = Math.round(sec * sr), notes = [196, 220, 261.63, 220], per = sec / notes.length;
  const ab = new AudioBuffer({ length: n, numberOfChannels: 1, sampleRate: sr });
  const x = new Float32Array(n);
  let ph = 0, seed = 1;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let i = 0; i < n; i++) {
    const t = i / sr, k = Math.min(notes.length - 1, Math.floor(t / per)), tn = t - k * per;
    ph += 2 * Math.PI * notes[k] * 2 ** (25 * Math.sin(2 * Math.PI * 5.5 * t) / 1200) / sr;
    const env = Math.min(1, tn / 0.04) * Math.min(1, (per - tn) / 0.04);
    x[i] = env * 0.35 * (0.6 * Math.sin(ph) + 0.25 * Math.sin(2 * ph) + 0.1 * Math.sin(3 * ph) + 0.03 * rnd());
  }
  ab.copyToChannel(x, 0);
  return ab;
}
function play(buf) { if (!buf) return; const p = new Tone.Player(buf).toDestination(); p.start(); p.onstop = () => p.dispose(); }

// ---- UI -----------------------------------------------------------------------------------------------
const ICON = { ok: '✅ OK', warn: '⚠️ check', fail: '❌ problem', skip: '– skipped', run: '⏳ running' };
$('tests').innerHTML = TESTS.map(t => `
  <div class="test" id="t-${t.id}">
    <h3>${t.title} <button data-run="${t.id}">Run</button> <span class="badge" id="b-${t.id}">not run</span> <span id="a-${t.id}"></span></h3>
    <div class="how">${t.how}</div>
    <div class="res" id="r-${t.id}"></div>
    ${t.id === 'camera' ? '<div id="camView"></div>' : ''}
    ${t.id === 'tt' ? '<div id="tt-listen" hidden>Listen: <button data-play="hum">▶ hum</button> <button data-play="quick">▶ quick flute</button> <button data-play="ai">▶ AI flute</button></div>' : ''}
  </div>`).join('');
document.querySelectorAll('[data-play]').forEach(b => { b.onclick = () => play(outputs[b.dataset.play]); });

let busy = false;
async function runTest(t) {
  const badge = $(`b-${t.id}`), res = $(`r-${t.id}`), act = $(`a-${t.id}`);
  badge.className = 'badge run'; badge.textContent = ICON.run; act.innerHTML = '';
  const say = m => { res.textContent = m; };
  const t0 = performance.now();
  let r;
  try { r = await t.run(say); } catch (e) { console.warn(e); r = { status: 'fail', summary: `error: ${e.name === 'NotAllowedError' ? 'permission denied (allow mic/camera)' : (e.message || e)}`, data: { error: String(e.message || e) } }; }
  r.ms = Math.round(performance.now() - t0);
  results[t.id] = r;
  badge.className = `badge ${r.status}`; badge.textContent = ICON[r.status];
  res.textContent = r.summary;
  if (r.action) {
    const b = document.createElement('button'); b.textContent = r.action.label;
    b.onclick = () => { res.textContent = `${r.summary}\n${r.action.run()}`; r.applied = true; b.remove(); refreshSummary(); };
    act.append(b);
  }
  if (r.listen) $('tt-listen').hidden = false;
  refreshSummary();
  return r;
}
async function guarded(fn) {
  if (busy) return;
  busy = true;
  document.querySelectorAll('[data-run], #runAll').forEach(b => { b.disabled = true; });
  try { await fn(); } finally {
    busy = false;
    document.querySelectorAll('[data-run], #runAll').forEach(b => { b.disabled = false; });
  }
}
document.querySelectorAll('[data-run]').forEach(b => { b.onclick = () => guarded(() => runTest(TESTS.find(t => t.id === b.dataset.run))); });
$('runAll').onclick = () => guarded(async () => {
  for (const t of TESTS) { $(`t-${t.id}`).scrollIntoView({ block: 'nearest' }); await runTest(t); }
  $('overall').textContent = 'Done. Press 📋 Copy results and paste them back.';
});

function report() {
  const lines = TESTS.filter(t => results[t.id]).map(t => `${ICON[results[t.id].status].padEnd(11)} ${t.title.replace(/^\S+\s/, '')}: ${results[t.id].summary.replace(/\n/g, ' | ')}`);
  const human = `Diagnostics ${new Date().toISOString().slice(0, 16)}\n${lines.join('\n')}`;
  const json = { page: 'diagnostics', version: 1, date: new Date().toISOString(), overrides: readOverrides(), aiBenchmark: aiBenchmark(),
    results: Object.fromEntries(Object.entries(results).map(([k, v]) => [k, { status: v.status, summary: v.summary, ms: v.ms, applied: v.applied || false, data: v.data }])) };
  return { human, json, text: `${human}\n\n${JSON.stringify(json, null, 1)}` };
}
function refreshSummary() {
  const r = report();
  $('summary').textContent = r.human;
  $('summary').classList.remove('muted');
  $('copy').disabled = $('download').disabled = false;
  window.__diag.last = r;
}
$('copy').onclick = async () => {
  const { text } = report();
  try { await navigator.clipboard.writeText(text); }
  catch { const ta = document.createElement('textarea'); ta.value = text; document.body.append(ta); ta.select(); document.execCommand('copy'); ta.remove(); }
  $('overall').textContent = '📋 Copied! Paste it into the chat / email.';
};
$('download').onclick = () => downloadBlob(new Blob([report().text], { type: 'text/plain' }), `diagnostics-${stamp()}.txt`);

window.__diag = { results, runTest: id => runTest(TESTS.find(t => t.id === id)), TESTS, last: null };
document.body.dataset.ready = '1';
