// Offline mode: every external file has a local copy in /vendor/ (see vendor/README.md).
// Local first; if the local file is missing (404 / network error) we fall back to the original CDN URL.
export const VENDOR = new URL('../vendor/', import.meta.url).href;
export const sources = { local: 0, cdn: 0, cdnFiles: [] }; // what was actually used (shown on /diagnostics/)

const probes = new Map();
/** Does vendor/<rel> exist? (HEAD request, cached) */
export function hasLocal(rel) {
  if (!probes.has(rel)) probes.set(rel, fetch(VENDOR + rel, { method: 'HEAD' }).then(r => r.ok).catch(() => false));
  return probes.get(rel);
}
function note(local, cdnUrl) { if (local) sources.local++; else { sources.cdn++; sources.cdnFiles.push(cdnUrl); } }

/** URL to use for a file: the local copy if present, else the CDN URL. */
export async function pick(rel, cdnUrl) {
  const local = await hasLocal(rel);
  note(local, cdnUrl);
  return local ? VENDOR + rel : cdnUrl;
}

/** fetch() the local copy, falling back to the CDN. */
export async function fetchFirst(rel, cdnUrl, init) {
  try {
    const r = await fetch(VENDOR + rel, init);
    if (r.ok) { note(true); return r; }
  } catch { /* fall through */ }
  note(false, cdnUrl);
  return fetch(cdnUrl, init);
}

/** Load a classic script: local copy first, CDN on error. */
export function loadScript(rel, cdnUrl) {
  const add = src => new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = () => { s.remove(); rej(new Error(`could not load ${src}`)); };
    document.head.appendChild(s);
  });
  return add(VENDOR + rel).then(() => note(true), () => { note(false, cdnUrl); return add(cdnUrl); });
}
