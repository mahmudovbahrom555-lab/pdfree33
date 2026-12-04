// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// ============================================================
//  nupPhoto.js — a photo of a paper receipt cut to the paper and
//  straightened, for Pages per Sheet's "fit as many" (owner, 2026-12-04).
//
//  Not the Document Scanner's OpenCV path: OpenCV.js needs 'unsafe-eval',
//  which the CSP allows on the scanner's page only — and this tool also
//  runs inline on the homepages. A receipt is a light sheet on a darker
//  table, a simpler case: split light from dark (Otsu), keep the largest
//  light region, take its four extreme corners, and believe it only when
//  that region fills the quad it spans (a real sheet, not a glare), covers
//  15–95 % of the frame and stands out from the background. Otherwise the
//  photo stays whole — a white receipt on a white table is left alone.
//  Then a perspective warp (homography, bilinear) straightens it.
//
//  paperQuad / homography are pure (tests/nupPhoto.test.js); cutPaper
//  needs a canvas (verified in tests/e2e/nup.e2e.mjs).
// ============================================================

const MIN_SHARE = 0.15, MAX_SHARE = 0.95, MIN_FILL = 0.85, MIN_CONTRAST = 30;

// Otsu's threshold over a 256-bin histogram of grey levels.
function otsu(gray) {
  const hist = new Float64Array(256);
  for (const v of gray) hist[v]++;
  const n = gray.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, at = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]; if (!wB) continue;
    const wF = n - wB; if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF, between = wB * wF * (mB - mF) ** 2;
    if (between > best) { best = between; at = t; }
  }
  return at;
}

/**
 * gray: Uint8Array of w × h grey levels (row-major).
 * → { tl, tr, br, bl } in pixel coordinates of that grid, or null.
 */
export function paperQuad(gray, w, h) {
  const t = otsu(gray);
  const light = new Uint8Array(w * h);
  for (let i = 0; i < light.length; i++) light[i] = gray[i] > t ? 1 : 0;
  // the largest light region, 4-connected
  const label = new Int32Array(w * h);
  let best = { id: 0, size: 0 }, next = 1;
  const stack = [];
  for (let start = 0; start < light.length; start++) {
    if (!light[start] || label[start]) continue;
    let size = 0;
    label[start] = next; stack.push(start);
    while (stack.length) {
      const p = stack.pop(); size++;
      const x = p % w, y = (p - x) / w;
      if (x > 0 && light[p - 1] && !label[p - 1]) { label[p - 1] = next; stack.push(p - 1); }
      if (x < w - 1 && light[p + 1] && !label[p + 1]) { label[p + 1] = next; stack.push(p + 1); }
      if (y > 0 && light[p - w] && !label[p - w]) { label[p - w] = next; stack.push(p - w); }
      if (y < h - 1 && light[p + w] && !label[p + w]) { label[p + w] = next; stack.push(p + w); }
    }
    if (size > best.size) best = { id: next, size };
    next++;
  }
  const share = best.size / (w * h);
  if (share < MIN_SHARE || share > MAX_SHARE) return null;
  // the four extreme points: the corners of a roughly rectangular sheet
  let tl, tr, br, bl, sMin = Infinity, sMax = -Infinity, dMin = Infinity, dMax = -Infinity;
  let inside = 0, outside = 0;
  for (let p = 0; p < label.length; p++) {
    if (label[p] !== best.id) { outside += gray[p]; continue; }
    inside += gray[p];
    const x = p % w, y = (p - x) / w, s = x + y, d = x - y;
    if (s < sMin) { sMin = s; tl = { x, y }; }
    if (s > sMax) { sMax = s; br = { x, y }; }
    if (d > dMax) { dMax = d; tr = { x, y }; }
    if (d < dMin) { dMin = d; bl = { x, y }; }
  }
  if (inside / best.size - outside / (w * h - best.size) < MIN_CONTRAST) return null;
  const ring = [tl, tr, br, bl];
  const area = Math.abs(ring.reduce((a, p, j) => { const q = ring[(j + 1) % 4]; return a + p.x * q.y - q.x * p.y; }, 0)) / 2;
  if (!(area > 0)) return null;
  // a sheet's shape: the quad is filled by the region, and the region stays
  // inside the quad (a ring of light or two blobs spans a quad they don't fill)
  const sign = Math.sign(ring.reduce((a, p, j) => { const q = ring[(j + 1) % 4]; return a + p.x * q.y - q.x * p.y; }, 0));
  const inQuad = (x, y) => ring.every((p, j) => { const q = ring[(j + 1) % 4]; return sign * ((q.x - p.x) * (y - p.y) - (q.y - p.y) * (x - p.x)) >= -1; });
  let filled = 0;
  for (let p = 0; p < label.length; p++) {
    if (label[p] !== best.id) continue;
    const x = p % w;
    if (inQuad(x + 0.5, (p - x) / w + 0.5)) filled++;
  }
  if (filled / area < MIN_FILL || filled / best.size < MIN_FILL) return null;
  return { tl, tr, br, bl };
}

/**
 * The 3×3 homography taking the four `from` points to the four `to` points
 * (each [{ x, y }] in the same corner order). → [a..i] row-major.
 */
export function homography(from, to) {
  const A = [], b = [];
  for (let k = 0; k < 4; k++) {
    const { x, y } = from[k], { x: u, y: v } = to[k];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  // Gaussian elimination with partial pivoting, 8 × 8
  for (let c = 0; c < 8; c++) {
    let piv = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
    [A[c], A[piv]] = [A[piv], A[c]]; [b[c], b[piv]] = [b[piv], b[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  return [...b.map((v, i) => v / A[i][i]), 1];
}

export function applyHomography(H, x, y) {
  const z = H[6] * x + H[7] * y + H[8];
  return { x: (H[0] * x + H[1] * y + H[2]) / z, y: (H[3] * x + H[4] * y + H[5]) / z };
}

/**
 * A canvas holding the photo → a new canvas with only the paper,
 * straightened; null when no believable sheet is found.
 */
export function cutPaper(canvas) {
  const DETECT = 400;
  const k = Math.min(1, DETECT / Math.max(canvas.width, canvas.height));
  const sw = Math.max(1, Math.round(canvas.width * k)), sh = Math.max(1, Math.round(canvas.height * k));
  const small = document.createElement('canvas');
  small.width = sw; small.height = sh;
  const sctx = small.getContext('2d', { willReadFrequently: true });
  sctx.drawImage(canvas, 0, 0, sw, sh);
  const px = sctx.getImageData(0, 0, sw, sh).data, gray = new Uint8Array(sw * sh);
  for (let i = 0; i < gray.length; i++) gray[i] = (px[i * 4] * 299 + px[i * 4 + 1] * 587 + px[i * 4 + 2] * 114) / 1000;
  const q = paperQuad(gray, sw, sh);
  if (!q) return null;
  // the corners in the full photo, half a detection pixel outward-safe
  const quad = [q.tl, q.tr, q.br, q.bl].map(p => ({ x: (p.x + 0.5) / k, y: (p.y + 0.5) / k }));
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const W = Math.round((dist(quad[0], quad[1]) + dist(quad[3], quad[2])) / 2);
  const H = Math.round((dist(quad[0], quad[3]) + dist(quad[1], quad[2])) / 2);
  if (W < 8 || H < 8) return null;
  // map each output pixel back into the photo
  const back = homography([{ x: 0, y: 0 }, { x: W, y: 0 }, { x: W, y: H }, { x: 0, y: H }], quad);
  const src = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height);
  const out = document.createElement('canvas');
  out.width = W; out.height = H;
  const octx = out.getContext('2d');
  const dst = octx.createImageData(W, H), sd = src.data, dd = dst.data, cw = canvas.width, ch = canvas.height;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = applyHomography(back, x + 0.5, y + 0.5);
      const fx = Math.min(cw - 1.001, Math.max(0, p.x - 0.5)), fy = Math.min(ch - 1.001, Math.max(0, p.y - 0.5));
      const x0 = Math.floor(fx), y0 = Math.floor(fy), ax = fx - x0, ay = fy - y0;
      const i00 = (y0 * cw + x0) * 4, i10 = i00 + 4, i01 = i00 + cw * 4, i11 = i01 + 4, o = (y * W + x) * 4;
      for (let c = 0; c < 3; c++) {
        dd[o + c] = (sd[i00 + c] * (1 - ax) + sd[i10 + c] * ax) * (1 - ay) + (sd[i01 + c] * (1 - ax) + sd[i11 + c] * ax) * ay;
      }
      dd[o + 3] = 255;
    }
  }
  octx.putImageData(dst, 0, 0);
  return out;
}
