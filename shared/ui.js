// Shared page chrome: header with the prototype name, nav between prototypes, the page's transport bar
// (#transport is moved into the header, ids unchanged) and the "Researcher" switch.
// Researcher mode shows debug/tuning/export controls (anything with class "researcher-only").
// It is remembered per browser (localStorage mp.researcher); ?researcher=1 / ?researcher=0 sets it.
// No visible switch, so children can't flip it. Shift+R toggles it; a small
// "🔬 Researcher mode" badge in the header shows when it is on (click the badge to turn it off).
import { mountHelp, HELP } from './help.js';
const KEY = 'mp.researcher';

export function isResearcher() {
  return document.documentElement.classList.contains('researcher');
}

function initResearcher() {
  const q = new URLSearchParams(location.search).get('researcher');
  try { if (q === '1' || q === '0') localStorage.setItem(KEY, q); } catch { /* ignore */ }
  let on = false;
  try { on = localStorage.getItem(KEY) === '1'; } catch { /* ignore */ }
  document.documentElement.classList.toggle('researcher', on);
  return on;
}
initResearcher(); // as early as possible, so hidden controls never flash

export function setResearcher(on) {
  document.documentElement.classList.toggle('researcher', !!on);
  try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* ignore */ }
  document.dispatchEvent(new CustomEvent('researcher', { detail: !!on }));
}
// Shift+R (not while typing in a text field) toggles researcher mode.
window.addEventListener('keydown', e => {
  if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.code === 'KeyR' && !/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) {
    e.preventDefault();
    setResearcher(!isResearcher());
  }
});

const PAGES = [
  { id: 'home', href: '', label: '🏠 Home' },
  { id: 'p4', href: 'p4-dragdrop/', label: '🧱 Blocks' },
  { id: 'p1', href: 'p1-voice/', label: '🎤 Voice' },
  { id: 'p2', href: 'p2-vision/', label: '📄 Paper' },
  { id: 'diagnostics', href: 'diagnostics/', label: '🩺 Diagnostics', researcher: true },
  { id: 'test', href: 'shared/test.html', label: '🧪 Engine test', researcher: true },
];

/** page: one of the PAGES ids. root: relative path to the site root ('' or '../'). lead: one-line instruction. */
export function mountHeader({ page, title, root = '../', lead = '' }) {
  const header = document.createElement('header');
  header.className = 'app-header';
  header.innerHTML = `
    <div class="app-bar">
      <h1 class="app-title">${title}</h1>
      <nav class="app-nav">${PAGES.map(p => `<a href="${root}${p.href}" class="${p.id === page ? 'current' : ''}${p.researcher && p.id !== page ? ' researcher-only' : ''}"${p.id === page ? ' aria-current="page"' : ''}>${p.label}</a>`).join('')}</nav>
      ${HELP[page] ? '<button type="button" class="help-btn" id="helpBtn" title="How this page works">❓ Help</button>' : ''}
      <button type="button" class="researcher-badge researcher-only" id="researcherBadge" title="Researcher mode is on (Shift+R toggles it). Click to turn it off.">🔬 Researcher mode</button>
    </div>`;
  const transport = document.getElementById('transport');
  if (transport) { transport.classList.add('in-header'); header.appendChild(transport); }
  document.body.prepend(header);
  if (lead) {
    const p = document.createElement('p');
    p.className = 'lead';
    p.innerHTML = lead;
    header.after(p);
  }
  // "How it works" card / home intro (text in shared/help.js); the ❓ Help button reopens it
  const openHelp = mountHelp(page, header.nextElementSibling?.classList.contains('lead') ? header.nextElementSibling : header);
  if (openHelp) header.querySelector('#helpBtn').onclick = openHelp;
  // header height -> CSS var (scroll-padding so scrolled-to controls are never hidden under the sticky header)
  const setH = () => document.documentElement.style.setProperty('--header-h', `${header.offsetHeight}px`);
  setH();
  if (window.ResizeObserver) new ResizeObserver(setH).observe(header);
  header.querySelector('#researcherBadge').onclick = () => setResearcher(false);
  return header;
}
