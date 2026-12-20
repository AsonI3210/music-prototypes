// Pure vision helpers (no DOM): homography, HSV, colour tracking on a warped paper image.
// Unit-tested in Node: tests/vision.test.mjs

/** Solve A x = b (n x n) by Gaussian elimination with partial pivoting. */
function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) throw new Error('degenerate corners');
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

/** Homography H (3x3, row-major array of 9) with H * [u,v,1] ~ [x,y,1] for 4 point pairs src[i] -> dst[i]. */
export function homography(src, dst) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [u, v] = src[i], [x, y] = dst[i];
    A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]); b.push(x);
    A.push([0, 0, 0, u, v, 1, -u * y, -v * y]); b.push(y);
  }
  return [...solve(A, b), 1];
}

export function applyH(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}

export function invertH(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) throw new Error('singular homography');
  return [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d].map(v => v / det);
}

/** Corners clicked on the image, in order TL, TR, BR, BL (TL = far-left corner as the camera sees it).
 *  Returns H mapping paper coords (0..1, 0..1) -> image pixels. */
export function paperToImageH(corners) {
  return homography([[0, 0], [1, 0], [1, 1], [0, 1]], corners);
}

/** Lookup table: for each pixel of a W x H warped image, the index of the source pixel (or -1). */
export function warpTable(H, outW, outH, srcW, srcH) {
  const t = new Int32Array(outW * outH);
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const [sx, sy] = applyH(H, (x + 0.5) / outW, (y + 0.5) / outH);
      const ix = Math.floor(sx), iy = Math.floor(sy);
      t[y * outW + x] = ix >= 0 && iy >= 0 && ix < srcW && iy < srcH ? iy * srcW + ix : -1;
    }
  }
  return t;
}

/** Apply a warp table: src RGBA (Uint8ClampedArray) -> dst RGBA. */
export function warp(table, src, dst) {
  for (let i = 0; i < table.length; i++) {
    const s = table[i] * 4, d = i * 4;
    if (s < 0) { dst[d] = dst[d + 1] = dst[d + 2] = 0; dst[d + 3] = 255; continue; }
    dst[d] = src[s]; dst[d + 1] = src[s + 1]; dst[d + 2] = src[s + 2]; dst[d + 3] = 255;
  }
}

/** r,g,b 0..255 -> [h 0..360, s 0..1, v 0..1] */
export function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = 60 * (((g - b) / d) % 6);
    else if (max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
  }
  if (h < 0) h += 360;
  return [h, max === 0 ? 0 : d / max, max];
}

const hueDist = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

/** Does an HSV colour match an object colour spec {h, hTol, sMin, vMin}? */
export function matches(hsv, spec) {
  return hsv[1] >= spec.sMin && hsv[2] >= spec.vMin && hueDist(hsv[0], spec.h) <= spec.hTol;
}

/** Skin-tone band: {hMin, hMax (may wrap: hMin > hMax), sMin, sMax, vMin}. */
export function isSkin(hsv, band) {
  if (!band) return false;
  const [h, sat, v] = hsv;
  const inHue = band.hMin <= band.hMax ? h >= band.hMin && h <= band.hMax : h >= band.hMin || h <= band.hMax;
  return inHue && sat >= band.sMin && sat <= band.sMax && v >= band.vMin;
}

/**
 * Find each colour object in an RGBA image (the warped paper view).
 * specs: [{id, h, hTol, sMin, vMin}]. Returns {[id]: {x, y, count, blobs} | null} with x, y in 0..1.
 * Options:
 *   minFrac   – a blob must cover at least this share of the pixels (noise rejection)
 *   maxFrac   – ... and at most this share (ignores huge regions: a shirt, a cloth). 1 = off
 *   largest   – keep only the largest remaining blob per colour (else: all remaining blobs together)
 *   ignoreEdge – drop blobs that touch the image edge (an arm reaching in, the desk at a badly set corner)
 *   skin      – skin-tone band (isSkin); those pixels never match any colour. null = off
 *   ignore    – Uint8Array (W*H), 1 = ignore this pixel (hand mask). null = off
 *   maskOut   – optional Uint8Array receiving (spec index + 1) per matched pixel, 255 for skin/ignored (mask preview)
 *   blobs     – false = the old behaviour (one centroid of all matching pixels, no blob filters)
 */
export function trackColours(rgba, W, H, specs, { minFrac = 0.0008, maxFrac = 1, largest = false, ignoreEdge = false, skin = null, ignore = null, step = 1, maskOut = null, blobs = true } = {}) {
  const label = new Uint8Array(W * H);
  for (let y = 0; y < H; y += step) {
    for (let x = 0; x < W; x += step) {
      const p = y * W + x, i = p * 4;
      if (ignore && ignore[p]) { if (maskOut) maskOut[p] = 255; continue; }
      const hsv = rgbToHsv(rgba[i], rgba[i + 1], rgba[i + 2]);
      if (skin && isSkin(hsv, skin)) { if (maskOut) maskOut[p] = 255; continue; }
      for (let k = 0; k < specs.length; k++) {
        if (matches(hsv, specs[k])) { label[p] = k + 1; if (maskOut) maskOut[p] = k + 1; break; }
      }
    }
  }
  const total = (W / step) * (H / step);
  const minPx = Math.max(3, minFrac * total), maxPx = maxFrac * total;
  const out = {};
  if (!blobs || step !== 1) { // old behaviour: one centroid of all matching pixels
    const acc = specs.map(() => ({ sx: 0, sy: 0, n: 0 }));
    for (let p = 0; p < label.length; p++) if (label[p]) { const a = acc[label[p] - 1]; a.sx += p % W; a.sy += (p / W) | 0; a.n++; }
    specs.forEach((s, k) => { const a = acc[k]; out[s.id] = a.n >= minPx && a.n <= maxPx ? { x: (a.sx / a.n + 0.5) / W, y: (a.sy / a.n + 0.5) / H, count: a.n } : null; });
    return out;
  }
  // connected blobs (4-neighbour flood fill over the matched pixels only)
  const seen = new Uint8Array(W * H), stack = new Int32Array(W * H);
  const found = specs.map(() => []);
  for (let p0 = 0; p0 < label.length; p0++) {
    const k = label[p0];
    if (!k || seen[p0]) continue;
    let top = 0, n = 0, sx = 0, sy = 0, edge = false;
    stack[top++] = p0; seen[p0] = 1;
    while (top) {
      const p = stack[--top], x = p % W, y = (p / W) | 0;
      n++; sx += x; sy += y;
      if (x <= 1 || y <= 1 || x >= W - 2 || y >= H - 2) edge = true;
      if (x > 0 && !seen[p - 1] && label[p - 1] === k) { seen[p - 1] = 1; stack[top++] = p - 1; }
      if (x < W - 1 && !seen[p + 1] && label[p + 1] === k) { seen[p + 1] = 1; stack[top++] = p + 1; }
      if (y > 0 && !seen[p - W] && label[p - W] === k) { seen[p - W] = 1; stack[top++] = p - W; }
      if (y < H - 1 && !seen[p + W] && label[p + W] === k) { seen[p + W] = 1; stack[top++] = p + W; }
    }
    found[k - 1].push({ n, sx, sy, edge });
  }
  specs.forEach((s, k) => {
    // tiny specks never count; the area filter / edge rule / largest-blob rule then apply to the rest
    let ok = found[k].filter(b => b.n >= 3 && b.n <= maxPx && !(ignoreEdge && b.edge));
    if (largest && ok.length) ok = [ok.reduce((a, b) => (b.n > a.n ? b : a))];
    const n = ok.reduce((a, b) => a + b.n, 0);
    if (n < minPx) { out[s.id] = null; return; }
    const sx = ok.reduce((a, b) => a + b.sx, 0), sy = ok.reduce((a, b) => a + b.sy, 0);
    out[s.id] = { x: (sx / n + 0.5) / W, y: (sy / n + 0.5) / H, count: n, blobs: found[k].length };
  });
  return out;
}

// ---- hand mask helpers ----
/** Convex hull (monotone chain) of [[x, y], ...] -> hull points, counter-clockwise. */
export function convexHull(pts) {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower.at(-2), lower.at(-1), q) <= 0) lower.pop(); lower.push(q); }
  for (const q of p.reverse()) { while (upper.length >= 2 && cross(upper.at(-2), upper.at(-1), q) <= 0) upper.pop(); upper.push(q); }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}
/** Grow a convex polygon: every vertex moves away from the centroid by `frac` of its distance + `px` pixels. */
export function dilate(poly, frac, px) {
  const cx = poly.reduce((a, q) => a + q[0], 0) / poly.length, cy = poly.reduce((a, q) => a + q[1], 0) / poly.length;
  return poly.map(([x, y]) => { const dx = x - cx, dy = y - cy, d = Math.hypot(dx, dy) || 1; const k = (d * (1 + frac) + px) / d; return [cx + dx * k, cy + dy * k]; });
}
/** Set mask[y*W+x] = 1 inside a convex polygon (counter-clockwise or clockwise). */
export function fillConvex(mask, W, H, poly) {
  if (poly.length < 3) return;
  const xs = poly.map(q => q[0]), ys = poly.map(q => q[1]);
  const x0 = Math.max(0, Math.floor(Math.min(...xs))), x1 = Math.min(W - 1, Math.ceil(Math.max(...xs)));
  const y0 = Math.max(0, Math.floor(Math.min(...ys))), y1 = Math.min(H - 1, Math.ceil(Math.max(...ys)));
  let sign = 0;
  for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length]; sign += (b[0] - a[0]) * (b[1] + a[1]); }
  const dir = sign > 0 ? -1 : 1;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      let inside = true;
      for (let i = 0; i < poly.length && inside; i++) {
        const a = poly[i], b = poly[(i + 1) % poly.length];
        if (dir * ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])) < 0) inside = false;
      }
      if (inside) mask[y * W + x] = 1;
    }
  }
}

/** Spec from a sampled colour: tolerant thresholds around the clicked colour. */
export function specFromSample(r, g, b) {
  const [h, s, v] = rgbToHsv(r, g, b);
  return { h: Math.round(h), hTol: 18, sMin: +Math.max(0.25, s * 0.55).toFixed(2), vMin: +Math.max(0.15, v * 0.45).toFixed(2) };
}

/** Auto white balance on the warped paper view (the paper is most of the picture): take the median colour of the
 *  brighter half of the pixels as "white" and scale R, G, B so it becomes neutral grey. In place. Returns the gains. */
export function whiteBalance(rgba, step = 5) {
  const lum = [], rs = [], gs = [], bs = [];
  for (let i = 0; i < rgba.length; i += 4 * step) {
    lum.push(rgba[i] + rgba[i + 1] + rgba[i + 2]); rs.push(rgba[i]); gs.push(rgba[i + 1]); bs.push(rgba[i + 2]);
  }
  if (!lum.length) return [1, 1, 1];
  const thr = [...lum].sort((a, b) => a - b)[lum.length >> 1];
  const pick = arr => arr.filter((_, k) => lum[k] >= thr).sort((a, b) => a - b);
  const med = a => (a.length ? a[a.length >> 1] : 1);
  const m = [med(pick(rs)), med(pick(gs)), med(pick(bs))].map(x => Math.max(20, x));
  const target = (m[0] + m[1] + m[2]) / 3;
  const gains = m.map(x => Math.min(2, Math.max(0.5, target / x)));
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = rgba[i] * gains[0]; rgba[i + 1] = rgba[i + 1] * gains[1]; rgba[i + 2] = rgba[i + 2] * gains[2]; // Uint8Clamped clamps
  }
  return gains;
}
