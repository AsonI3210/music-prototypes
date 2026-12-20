// Session log: timestamped list of user actions, downloadable as JSON. In memory only (no persistence).
import * as config from './config.js';

const events = [];
const t0 = performance.now();
const started = new Date().toISOString();
export const session = { participant: '', note: '' }; // optional, asked at page load

/** "P07-pilot" style tag for file names (empty when skipped). */
export function sessionTag() {
  const slug = x => x.trim().replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24);
  return [slug(session.participant), slug(session.note)].filter(Boolean).join('-');
}
const withTag = name => (sessionTag() ? `${name}-${sessionTag()}` : name);

/** Small optional "Participant ID / Session note" bar at the top of the page (skippable, prefilled with the last values). */
export function mountSessionPrompt() {
  if (typeof document === 'undefined' || document.getElementById('session-prompt')) return;
  const last = (() => { try { return JSON.parse(localStorage.getItem('mp.session') || '{}'); } catch { return {}; } })();
  const q = new URLSearchParams(location.search);
  if (q.has('pid')) { session.participant = q.get('pid'); session.note = q.get('note') || ''; logEvent('session', { ...session }); return; }
  const bar = document.createElement('form');
  bar.id = 'session-prompt';
  bar.style.cssText = 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;background:#fff8db;border:1px solid #f0d58c;border-radius:10px;padding:6px 10px;margin:0 0 8px;font-size:.9rem';
  bar.innerHTML = `<b>For the researcher (optional):</b>
    <label>Participant ID <input id="sp-pid" size="8"></label>
    <label>Session note <input id="sp-note" size="22" placeholder="e.g. pilot, group B"></label>
    <button type="submit">✔ Start</button> <button type="button" id="sp-skip">Skip</button>`;
  document.body.prepend(bar);
  bar.querySelector('#sp-pid').value = last.participant || '';
  bar.querySelector('#sp-note').value = last.note || '';
  bar.onsubmit = e => {
    e.preventDefault();
    session.participant = bar.querySelector('#sp-pid').value.trim();
    session.note = bar.querySelector('#sp-note').value.trim();
    try { localStorage.setItem('mp.session', JSON.stringify(session)); } catch { /* ignore */ }
    logEvent('session', { ...session });
    bar.remove();
  };
  bar.querySelector('#sp-skip').onclick = () => { logEvent('session-skipped'); bar.remove(); };
}

/** Record one user action. type: record | edit | place | move | remove | play | stop | instrument | ... */
export function logEvent(type, data = {}) {
  events.push({ t: new Date().toISOString(), ms: Math.round(performance.now() - t0), type, ...data });
}

export function getLog(page) {
  return { page, participant: session.participant, sessionNote: session.note, started, exported: new Date().toISOString(), userAgent: navigator.userAgent, config: { ...config }, events: [...events] };
}

export function downloadBlob(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

export { withTag };
export const stamp = () => new Date().toISOString().slice(0, 19).replace(/:/g, '-');

export function downloadLog(page) {
  downloadBlob(new Blob([JSON.stringify(getLog(page), null, 1)], { type: 'application/json' }), `${withTag(page)}-session-${stamp()}.json`);
}
