// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// ============================================================
//  cleanScanWorker.js — Dedicated Web Worker for Clean Scan
//  (whiten scanned-document backgrounds)
//
//  Deliberately NOT part of worker.js (off-limits per CLAUDE.md).
//  Two message types, not one — unlike organizeWorker.js/resizeWorker.js's
//  single load→process→save shot, Clean Scan needs pdf.js to render each
//  page, and pdf.js has no working precedent in this codebase for running
//  inside a Worker (every existing worker only ever does pdf-lib/pixel
//  work — pdf.js rendering always stays main-thread here, see ocrUI.js/
//  pdf2jpgUI.js). So js/processor.js's _runCleanScan renders each page on
//  the main thread and sends this worker one ImageBitmap at a time; only
//  the final assembly step needs pdf-lib.
//
//  Message contract:
//    in  → { type: 'processPage', index, bitmap: ImageBitmap, mode: 'clean'|'enhance', strength: 0..1, straighten, keepColor, lightOnDark, detectDark, preview }
//    out → { type: 'pageDone', index, bytes: ArrayBuffer, format: 'png'|'jpeg', width, height, dark }
//    lightOnDark: turn light-on-dark regions over before cleaning — true every
//    region, 'sure' only sure ones (see _darkRegionMask); detectDark: only look
//    for them; dark: 'sure', true (one was found) or false
//    surround: make a desk or dark scanner edges around the page white (see
//    _surroundMask) when sure; around: whether such surroundings were found
//
//    in  → { type: 'assemble', pages: [{index, bytes, format, width, height}], pageSizes: [{width, height}] }
//    out → { type: 'progress', value, label } | { type: 'done', result, pageCount } | { type: 'error', message }
//
//    in  → { type: 'enhanceForOcr', bitmap: ImageBitmap }
//    out → { type: 'ocrImage', data: Uint8ClampedArray, width, height, skewDeg } (data transferred)
//    The OCR engine's preprocessing (js/ocrEngine.js): Enhance's background
//    flattening, denoise and contrast, then deskew, as raw pixels (no PNG/JPEG
//    round trip). skewDeg: the rotation applied (0 when none).
// ============================================================

self.onmessage = async (e) => {
  try {
    const { type } = e.data;
    if (type === 'processPage') {
      await handleProcessPage(e.data.index, e.data.bitmap, e.data.mode, e.data.strength, e.data.straighten, e.data.keepColor, e.data.lightOnDark, e.data.detectDark, e.data.preview, e.data.surround);
    } else if (type === 'enhanceForOcr') {
      handleEnhanceForOcr(e.data.bitmap, e.data.contrast !== false);
    } else if (type === 'assemble') {
      await handleAssemble(e.data.pages, e.data.pageSizes);
    }
  } catch (err) {
    self.postMessage({ type: 'error', message: err.message });
  }
};

function progress(value, label) {
  self.postMessage({ type: 'progress', value, label });
}

// ── Per-page pixel pipeline ─────────────────────────────────────

async function handleProcessPage(index, bitmap, mode, strength, straighten = false, keepColor = false, lightOnDark = false, detectDark = false, preview = false, surround = false) {
  const w = bitmap.width, h = bitmap.height;
  const src = new OffscreenCanvas(w, h);
  src.getContext('2d').drawImage(bitmap, 0, 0);
  bitmap.close?.();

  // first: a desk or scanner edge around the page would read as a dark background
  const around = _whitenSurroundings(src, surround);
  const dark = mode !== 'enhance' && (lightOnDark || detectDark) ? _invertDarkRegions(src, lightOnDark) : false;
  const gray = _toGrayscaleCanvas(src);

  if (mode === 'enhance') {
    _enhancePipeline(gray, strength, true);
  } else {
    const faintInk = _applyMedianFilter(gray, true, true);
    _unsharpMask(gray, 2, 2.0);
    _applyClean(gray, strength, faintInk);
  }
  if (keepColor) _restoreColorInk(src, gray);
  // "Straighten tilted pages" — the OCR preprocessing's own deskew (same
  // angle search, same ±5° range), measured on the cleaned page, whose
  // text lines are what the angle is read from.
  const skewDeg = straighten ? -_estimateSkewDeg(gray) : 0;
  const page = skewDeg ? _rotateCanvas(gray, skewDeg) : gray;

  const format = mode === 'enhance' && !preview ? 'jpeg' : 'png';
  const blob   = format === 'jpeg'
    ? await page.convertToBlob({ type: 'image/jpeg', quality: 0.87 })
    : await page.convertToBlob({ type: 'image/png' });
  const bytes  = await blob.arrayBuffer();

  self.postMessage({ type: 'pageDone', index, bytes, format, width: w, height: h, dark, around }, [bytes]);
}

// A page photographed on a desk, or photocopied with the lid open: the desk or
// the black edges around the paper came back as a dark frame, with noise
// (2026-12-19: brown frame around a phone photo; black, noisy edges of a
// photocopy). Found only when sure: the dark pixels joined to the image's edge
// (darker than the Otsu cut) cover 8–70 % of it and most of 3 or 4 of its
// sides, are even (σ ≤ 11) and dark (mean ≤ 80), the rest is light paper
// (mean ≥ 200) in one piece — light text cut off inside them (a dark band
// with a title) refuses it. Measured: 4 of 4 desk and photocopy samples; of
// 773 corpus first pages none (a catalogue's purple band at the page edge
// covered 2 sides, refused). The mask is widened by ~1/300 of the long edge,
// so the shaded rim of the paper goes too. Judged on a 1200 px copy, as below.
const _SUR_MIN = 0.08, _SUR_MAX = 0.7, _SUR_SD = 11, _SUR_DARK = 80, _SUR_PAPER = 200, _SUR_ISLANDS = 0.002, _SUR_SIDES = 3;
function _surroundMask(d, w, h) {
  const n = w * h, lum = new Uint8Array(n), hist = new Float64Array(256);
  for (let p = 0, i = 0; p < n; p++, i += 4) { lum[p] = (77 * d[i] + 150 * d[i + 1] + 29 * d[i + 2]) >> 8; hist[lum[p]]++; }
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];
  let sB = 0, wB = 0, best = 0, cut = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = n - wB;
    if (!wF) break;
    sB += t * hist[t];
    const v = wB * wF * (sB / wB - (sum - sB) / wF) ** 2;
    if (v > best) { best = v; cut = t; }
  }
  const out = new Uint8Array(n), stack = [];
  const push = p => { if (!out[p] && lum[p] < cut) { out[p] = 1; stack.push(p); } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (stack.length) {
    const p = stack.pop(), x = p % w, y = (p / w) | 0;
    if (x > 0) push(p - 1);
    if (x < w - 1) push(p + 1);
    if (y > 0) push(p - w);
    if (y < h - 1) push(p + w);
  }
  let area = 0, s1 = 0, s2 = 0, ps = 0, pn = 0;
  for (let p = 0; p < n; p++) {
    if (out[p]) { area++; s1 += lum[p]; s2 += lum[p] * lum[p]; } else if (lum[p] >= cut) { ps += lum[p]; pn++; }
  }
  if (area < _SUR_MIN * n || area > _SUR_MAX * n || !pn) return null;
  const mean = s1 / area, sd = Math.sqrt(Math.max(0, s2 / area - mean * mean));
  if (sd > _SUR_SD || mean > _SUR_DARK || ps / pn < _SUR_PAPER) return null;
  let top = 0, bottom = 0, left = 0, right = 0;
  for (let x = 0; x < w; x++) { top += out[x]; bottom += out[(h - 1) * w + x]; }
  for (let y = 0; y < h; y++) { left += out[y * w]; right += out[y * w + w - 1]; }
  if ((top >= w / 2) + (bottom >= w / 2) + (left >= h / 2) + (right >= h / 2) < _SUR_SIDES) return null;
  // the rest in one piece
  const seen = new Uint8Array(n);
  let biggest = 0, rest = 0;
  for (let s0 = 0; s0 < n; s0++) {
    if (out[s0] || seen[s0]) continue;
    let c = 0;
    seen[s0] = 1; stack.push(s0);
    while (stack.length) {
      const p = stack.pop(), x = p % w, y = (p / w) | 0;
      c++;
      for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1]) {
        if (q >= 0 && !out[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
      }
    }
    rest += c;
    if (c > biggest) biggest = c;
  }
  if (rest - biggest >= _SUR_ISLANDS * n) return null;
  // widened, by rows then columns
  const g = Math.max(2, Math.round(Math.max(w, h) / 300)), wide = new Uint8Array(n), mask = new Uint8Array(n);
  for (let y = 0; y < h; y++) {
    let last = -1e9;
    for (let x = 0; x < w; x++) if (out[y * w + x]) last = x; else if (x - last <= g) wide[y * w + x] = 1;
    last = 1e9;
    for (let x = w - 1; x >= 0; x--) if (out[y * w + x]) { last = x; wide[y * w + x] = 1; } else if (last - x <= g) wide[y * w + x] = 1;
  }
  for (let x = 0; x < w; x++) {
    let last = -1e9;
    for (let y = 0; y < h; y++) if (wide[y * w + x]) last = y; else if (y - last <= g) mask[y * w + x] = 1;
    last = 1e9;
    for (let y = h - 1; y >= 0; y--) if (wide[y * w + x]) { last = y; mask[y * w + x] = 1; } else if (last - y <= g) mask[y * w + x] = 1;
  }
  return mask;
}

// Whether the page has such surroundings; made white when `apply`.
function _whitenSurroundings(canvas, apply) {
  const w = canvas.width, h = canvas.height, ctx = canvas.getContext('2d');
  const k = _DARK_SIZE / Math.max(w, h);
  const sw = Math.max(1, Math.round(w * k)), sh = Math.max(1, Math.round(h * k));
  const small = new OffscreenCanvas(sw, sh), sctx = small.getContext('2d');
  sctx.imageSmoothingEnabled = true;
  sctx.imageSmoothingQuality = 'high';
  sctx.drawImage(canvas, 0, 0, sw, sh);
  const mask = _surroundMask(sctx.getImageData(0, 0, sw, sh).data, sw, sh);
  if (!mask || !apply) return !!mask;
  const img = ctx.getImageData(0, 0, w, h), d = img.data;
  const col = new Uint32Array(w);
  for (let x = 0; x < w; x++) col[x] = Math.min(sw - 1, Math.floor(x * sw / w));
  for (let y = 0, i = 0; y < h; y++) {
    const row = Math.min(sh - 1, Math.floor(y * sh / h)) * sw;
    for (let x = 0; x < w; x++, i += 4) if (mask[row + col[x]]) d[i] = d[i + 1] = d[i + 2] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return true;
}

// Light text on a dark or coloured background — a dark-blue certificate, a
// slide, a photostat's black box, a cyanotype. Clean takes the lighter side
// as paper, so such a background was kept as "coloured ink" (blue blobs,
// a PNG of ~900 KB a page: a <1 MB file came back over 50 MB after 9.5 min
// on a phone, and its owner wrote "text only, not the blue background",
// 2026-10-30) or, without Keep colours, the white text turned to black
// blots. Such regions are found and, when the person turns it on, turned
// over (255 − value) before the usual pipeline, which then sees dark text
// on light paper. Off by default, offered when one is found (the owner,
// 2026-11-04): turned over automatically, a fresh draw of 24 corpus pages
// lost a man's photo on a book cover and letters by a dark scanner edge.
//
// Regions: the page's background is the median of large blocks (1/16 of
// the long edge — text never fills one); dark blocks join into regions, and
// a region of at least _DARK_MIN_AREA of the page is turned over only when
// what is light in it looks like text:
//  - light pixels (brighter than their block's background by _DARK_LIFT)
//    are _DARK_LIGHT_MIN.._DARK_LIGHT_MAX of it;
//  - they are thin: an erosion by ~1/250 of the long edge leaves under
//    _DARK_THICK of them. A bold black heading's "light" is the paper
//    between its strokes, a dark photo's its sky and faces — wide, so they
//    stay (the first, block-by-block version turned a bold Chinese heading
//    hollow and parts of newspaper photos, 2026-11-03);
//  - they come in lines: at least _DARK_GAP_ROWS of its rows hold almost
//    none (under _DARK_GAP_LIT).
// And it holds no photograph: grey between background and text, in areas
// wide enough to survive a small erosion, under _DARK_PHOTO of it. Grain
// and the edges of letters are thin; a photo's faces and clothes are not.
// Turned over, a photo under a cover's or slide's title was lost (two of
// 24 corpus scans, 2026-11-03) — such a region keeps today's treatment.
// Measured: text on flat, gradient, textured backgrounds, a 1924 photostat
// and a cyanotype 0–0.0002; covers and slides with photos 0.015–0.055.
// Only pixels whose neighbourhood (a window ~1/140 of the long edge) is dark
// count — the blocks of a region overlap the paper around a black box.
// Which pixels are turned: every one inside a region; on its edge and in
// the blocks around it those whose neighbourhood is darker than halfway
// between the region's background and the paper — the paper beside a black
// box and a caption under it keep their ink.
// No region: null, and the page goes through unchanged.
const _DARK_BLOCKS = 16, _DARK_BG = 110, _DARK_LIFT = 70, _DARK_MIN_AREA = 0.04;
const _DARK_LIGHT_MIN = 0.01, _DARK_LIGHT_MAX = 0.4, _DARK_THICK = 0.15, _DARK_GAP_ROWS = 0.2, _DARK_GAP_LIT = 0.02, _DARK_AREA = 140;
const _DARK_MID = 20, _DARK_PHOTO = 0.005;
// Sure (the switch turns itself on, 2026-12-15, owner): a dark page — the
// region half the page or more — with no photo grey at all (under
// _DARK_SURE_PHOTO, a fifth of the refusal line): boards, slides, dark
// screenshots. Below it a region is only offered. Measured: boards and
// slides 0–0.0005; a cover with a photo offered at 0.0030 (2258842), refused
// at 0.0056 (2119505); of 773 corpus first pages two were sure, both dark
// Chinese lecture slides. `onlySure`: the mask holds sure regions only.
const _DARK_SURE_AREA = 0.5, _DARK_SURE_PHOTO = 0.001, _DARK_HOLD_BOXES = 2, _DARK_BOX_FILL = 0.85, _DARK_FLAT = 6;
function _darkRegionMask(d, w, h, onlySure = false) {
  const n = w * h, long = Math.max(w, h);
  const B = Math.max(16, Math.round(long / _DARK_BLOCKS));
  const cols = Math.ceil(w / B), rows = Math.ceil(h / B), nb = cols * rows;
  const minArea = (onlySure ? _DARK_SURE_AREA : _DARK_MIN_AREA) * n;
  const lum = new Uint8Array(n);
  let darkPixels = 0;
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const value = (77 * d[i] + 150 * d[i + 1] + 29 * d[i + 2]) >> 8;
    lum[p] = value;
    if (value < _DARK_BG) darkPixels++;
  }
  // A dark median needs at least half its block's real pixels below the cutoff.
  // Include edge padding because the region test counts whole blocks.
  const padding = nb * B * B - n;
  if (2 * darkPixels + padding < minArea) return null;

  const med = new Uint8Array(nb), hist = new Uint32Array(256);
  let darkBlocks = 0;
  for (let by = 0; by < rows; by++) {
    for (let bx = 0; bx < cols; bx++) {
      hist.fill(0);
      const x1 = Math.min(w, (bx + 1) * B), y1 = Math.min(h, (by + 1) * B);
      let count = 0;
      for (let y = by * B; y < y1; y++) for (let x = bx * B; x < x1; x++) { hist[lum[y * w + x]]++; count++; }
      let k = 0, acc = 0;
      while (k < 255 && acc + hist[k] <= count / 2) acc += hist[k++];
      med[by * cols + bx] = k;
      if (k < _DARK_BG) darkBlocks++;
    }
  }
  // Even all dark blocks together may be too small to form an eligible region.
  if (darkBlocks * B * B < minArea) return null;
  const blockOf = p => Math.floor((p / w | 0) / B) * cols + Math.floor((p % w) / B);
  // the background under a pixel: the block medians blended between block
  // centres — a phone photo's light falls off across a board or a slide,
  // and against one median per block that slope read as a photo's grey
  // (2026-12-15: every phone photo of a board or a slide was refused)
  // light blocks (a chat bubble, a picture) take their dark neighbours'
  // background: blended in, a bubble lifted the background under its own top
  // half and was read as dark (2026-12-19)
  const bgm = Uint8Array.from(med);
  // and blocks a bubble only half covers: their median is between the two
  const darkMeds = Array.from(med).filter(v => v < _DARK_BG).sort((a, c) => a - c);
  const lim = Math.min(_DARK_BG, (darkMeds[darkMeds.length >> 1] ?? 0) + (_DARK_LIFT >> 1));
  for (let pass = 0, todo = true; todo && pass < Math.max(cols, rows); pass++) {
    todo = false;
    const next = Uint8Array.from(bgm);
    for (let b = 0; b < nb; b++) {
      if (bgm[b] < lim) continue;
      const bx = b % cols, by = (b / cols) | 0;
      let sum = 0, cnt = 0;
      for (const [x, y] of [[bx - 1, by], [bx + 1, by], [bx, by - 1], [bx, by + 1]]) {
        if (x >= 0 && y >= 0 && x < cols && y < rows && bgm[y * cols + x] < lim) { sum += bgm[y * cols + x]; cnt++; }
      }
      if (cnt) next[b] = Math.round(sum / cnt); else todo = true;
    }
    bgm.set(next);
  }
  const bgAt = (x, y) => {
    const fx = Math.min(cols - 1, Math.max(0, x / B - 0.5)), fy = Math.min(rows - 1, Math.max(0, y / B - 0.5));
    const x0 = fx | 0, y0 = fy | 0, x1 = Math.min(cols - 1, x0 + 1), y1 = Math.min(rows - 1, y0 + 1), tx = fx - x0, ty = fy - y0;
    const top = bgm[y0 * cols + x0] * (1 - tx) + bgm[y0 * cols + x1] * tx;
    const bottom = bgm[y1 * cols + x0] * (1 - tx) + bgm[y1 * cols + x1] * tx;
    return top * (1 - ty) + bottom * ty;
  };
  // a pixel's neighbourhood mean (a window ~1/140 of the long edge), from an integral image
  const W1 = w + 1, ii = new Uint32Array(W1 * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) { row += lum[y * w + x]; ii[(y + 1) * W1 + x + 1] = ii[y * W1 + x + 1] + row; }
  }
  const r = Math.max(2, Math.round(long / 140));
  const around = (x, y) => {
    const xa = Math.max(0, x - r), xb = Math.min(w, x + r + 1), ya = Math.max(0, y - r), yb = Math.min(h, y + r + 1);
    return (ii[yb * W1 + xb] - ii[ya * W1 + xb] - ii[yb * W1 + xa] + ii[ya * W1 + xa]) / ((xb - xa) * (yb - ya));
  };
  const keep = new Uint8Array(nb), seen = new Uint8Array(nb);
  let sure = false, held = null;
  const e = Math.max(2, Math.round(long / 250));
  for (let s = 0; s < nb; s++) {
    if (med[s] >= _DARK_BG || seen[s]) continue;
    const comp = [s];
    seen[s] = 1;
    for (let k = 0; k < comp.length; k++) {
      const b = comp[k], bx = b % cols, by = (b / cols) | 0;
      for (const [x, y] of [[bx - 1, by], [bx + 1, by], [bx, by - 1], [bx, by + 1]]) {
        const c = y * cols + x;
        if (x >= 0 && y >= 0 && x < cols && y < rows && med[c] < _DARK_BG && !seen[c]) { seen[c] = 1; comp.push(c); }
      }
    }
    if (comp.length * B * B < minArea) continue;
    // a dark page (half of it or more: a board, a slide): its background blended; a smaller
    // region (a header band, a photo) keeps the block medians — blended, 8 more of 773 corpus
    // first pages offered the switch, newspapers and covers with photos (2026-12-15)
    const dark = comp.length * B * B >= _DARK_SURE_AREA * n;
    const inComp = new Uint8Array(nb);
    comp.forEach(b => { inComp[b] = 1; });
    // the region's light pixels, on its bounding box
    let bx0 = cols, by0 = rows, bx1 = 0, by1 = 0;
    for (const b of comp) { const x = b % cols, y = (b / cols) | 0; bx0 = Math.min(bx0, x); by0 = Math.min(by0, y); bx1 = Math.max(bx1, x); by1 = Math.max(by1, y); }
    const X0 = bx0 * B, Y0 = by0 * B, X1 = Math.min(w, (bx1 + 1) * B), Y1 = Math.min(h, (by1 + 1) * B), RW = X1 - X0, RH = Y1 - Y0;
    const light = new Uint8Array(RW * RH), midtone = new Uint8Array(RW * RH);
    let total = 0, lit = 0, gapRows = 0, rowsIn = 0, mids = 0;
    for (let y = Y0; y < Y1; y++) {
      let rowLit = 0, rowPx = 0;
      for (let x = X0; x < X1; x++) {
        const p = y * w + x, b = blockOf(p);
        if (!inComp[b] || around(x, y) >= _DARK_AREA) continue;
        rowPx++;
        const v = lum[p] - (dark ? bgAt(x, y) : med[b]);
        if (v > _DARK_LIFT) { light[(y - Y0) * RW + x - X0] = 1; rowLit++; }
        else if (v > _DARK_MID) { midtone[(y - Y0) * RW + x - X0] = 1; mids++; }
      }
      if (!rowPx) continue;
      rowsIn++; total += rowPx; lit += rowLit;
      if (rowLit <= rowPx * _DARK_GAP_LIT) gapRows++;
    }
    if (lit < _DARK_LIGHT_MIN * total || lit > _DARK_LIGHT_MAX * total || gapRows < _DARK_GAP_ROWS * rowsIn) continue;
    // light boxes with dark text in them on a dark page — a dark-mode chat's
    // own bubbles — are kept as they are; any other wide light (a photo's
    // sky, the paper between a bold heading's strokes) still refuses it
    let boxes = null;
    if (_erodedShare(light, RW, RH, e) >= _DARK_THICK) {
      if (onlySure || !dark) continue;
      // judged on every light pixel: the light map leaves out bright surroundings,
      // and a bubble's inside is one
      const bright = new Uint8Array(RW * RH);
      for (let y = Y0; y < Y1; y++) for (let x = X0; x < X1; x++) if (lum[y * w + x] - bgAt(x, y) > _DARK_LIFT) bright[(y - Y0) * RW + x - X0] = 1;
      boxes = _lightBoxes(bright, RW, RH, e);
      if (!boxes) continue;
      // (the region's light share was checked above, bubbles counted: their text is most of it)
      for (let q = 0; q < RW * RH; q++) if (boxes[q]) { light[q] = 0; midtone[q] = 0; }
      if (_erodedShare(light, RW, RH, e) >= _DARK_THICK) continue;
    }
    // and beside such bubbles a flat grey one (the other side's) is
    // background, not photo: a picture's grey varies. Only there: on a red
    // magazine cover and a green one with a photo the flat colour went too, and
    // the first was turned over by itself (2 of 773 corpus pages, 2026-12-19)
    if (boxes && mids) mids -= _dropFlat(midtone, RW, RH, (x, y) => lum[(Y0 + y) * w + X0 + x], long);
    const er = Math.max(1, Math.round(long / 840));
    let photo = mids ? _erodedShare(midtone, RW, RH, er) * mids / total : 0;
    // a picture on a dark slide, or the room around a photographed slide, is
    // kept as it is and the rest turned over — refused whole before, the
    // navy slide with a picture box and a phone photo of a black slide kept
    // their dark background (2026-12-19). Only a picture or two and no photo
    // grey left around them (under the sure line): a cover's photo or a
    // slide's colour swirls break into many parts and leave grey, and kept
    // part by part they came out in patches. Never sure: a book cover's
    // photo can look the same. And only on a dark page: on a smaller dark
    // part (a poster's band, a logo) 5 of 773 corpus pages would have been
    // offered, all of them spoilt by it
    let hold = null;
    if (photo >= _DARK_PHOTO) {
      if (onlySure || !dark) continue;
      hold = _photoHold(midtone, RW, RH, er, X0, Y0, w, h);
      let left = 0, rest = 0;
      for (let y = Y0; y < Y1; y++) {
        for (let x = X0; x < X1; x++) {
          const q = (y - Y0) * RW + x - X0;
          if (hold[q] || !inComp[blockOf(y * w + x)]) continue;
          rest++; left += hold.core[q];
        }
      }
      if (rest < minArea || hold.boxes > _DARK_HOLD_BOXES || left >= _DARK_SURE_PHOTO * rest) continue;
      photo = left / rest;
    }
    if (boxes) {
      if (hold) for (let q = 0; q < RW * RH; q++) hold[q] ||= boxes[q];
      else hold = boxes;
    }
    const isSure = dark && !hold && photo < _DARK_SURE_PHOTO;
    if (onlySure && !isSure) continue;
    sure ||= isSure;
    comp.forEach(b => { keep[b] = 1; });
    if (hold) {
      held ??= new Uint8Array(n);
      for (let y = Y0; y < Y1; y++) for (let x = X0; x < X1; x++) if (hold[(y - Y0) * RW + x - X0]) held[y * w + x] = 1;
    }
  }
  if (!keep.some(Boolean)) return null;

  // halfway between the turned regions' background and the paper
  const mid = inside => { const v = []; for (let b = 0; b < nb; b++) if (!!keep[b] === inside && (inside || med[b] >= _DARK_BG)) v.push(med[b]); v.sort((a, c) => a - c); return v.length ? v[v.length >> 1] : 255; };
  const cut = (mid(true) + mid(false)) / 2;
  const mask = new Uint8Array(n);
  for (let by = 0; by < rows; by++) {
    for (let bx = 0; bx < cols; bx++) {
      // inside a region: every pixel; on its edge and around it: by neighbourhood
      let near = 0, all = 0;
      for (let y = by - 1; y <= by + 1; y++) for (let x = bx - 1; x <= bx + 1; x++) {
        if (x < 0 || y < 0 || x >= cols || y >= rows) continue;
        all++; near += keep[y * cols + x];
      }
      if (!near) continue;
      const whole = keep[by * cols + bx] && near === all;
      const x1 = Math.min(w, (bx + 1) * B), y1 = Math.min(h, (by + 1) * B);
      for (let y = by * B; y < y1; y++) {
        for (let x = bx * B; x < x1; x++) if ((whole || around(x, y) < cut) && !held?.[y * w + x]) mask[y * w + x] = 1;
      }
    }
  }
  mask.sure = sure;
  return mask;
}

// The photo grey of a dark region (`m`, its bounding box at X0,Y0 of a w×h
// page) to keep as it is: the parts wide enough to survive an erosion by
// `e`, each a picture — its bounding box — or, touching the page's edge, the
// room around a photographed slide — its own pixels, widened, since its box
// can be the whole page. `core`: the eroded photo grey left outside them.
function _photoHold(m, RW, RH, e, X0, Y0, w, h) {
  const k = 2 * e + 1, hor = new Uint8Array(RW * RH), core = new Uint8Array(RW * RH);
  for (let y = 0; y < RH; y++) {
    let run = 0;
    for (let x = 0; x < RW; x++) {
      run = m[y * RW + x] ? run + 1 : 0;
      if (run >= k) hor[y * RW + x - e] = 1;
    }
  }
  for (let x = 0; x < RW; x++) {
    let run = 0;
    for (let y = 0; y < RH; y++) {
      run = hor[y * RW + x] ? run + 1 : 0;
      if (run >= k) core[(y - e) * RW + x] = 1;
    }
  }
  const hold = new Uint8Array(RW * RH), seen = new Uint8Array(RW * RH);
  const pad = 4 * e, minPx = (Math.max(w, h) / 100) ** 2, stack = [];
  let boxes = 0;
  for (let s = 0; s < RW * RH; s++) {
    if (!core[s] || seen[s]) continue;
    const comp = [s];
    seen[s] = 1;
    let x0 = RW, y0 = RH, x1 = 0, y1 = 0;
    for (let i = 0; i < comp.length; i++) {
      const q = comp[i], x = q % RW, y = (q / RW) | 0;
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
      for (const c of [x > 0 ? q - 1 : -1, x < RW - 1 ? q + 1 : -1, y > 0 ? q - RW : -1, y < RH - 1 ? q + RW : -1]) {
        if (c >= 0 && core[c] && !seen[c]) { seen[c] = 1; comp.push(c); }
      }
    }
    if (comp.length < minPx) continue;
    const edge = X0 + x0 - e <= 1 || Y0 + y0 - e <= 1 || X0 + x1 + e >= w - 2 || Y0 + y1 + e >= h - 2;
    if (edge) {
      stack.push(...comp);
    } else {
      boxes++;
      for (let y = Math.max(0, y0 - pad); y <= Math.min(RH - 1, y1 + pad); y++) {
        for (let x = Math.max(0, x0 - pad); x <= Math.min(RW - 1, x1 + pad); x++) hold[y * RW + x] = 1;
      }
    }
  }
  // the room's pixels widened by the erosion and a margin, square by square
  const g = e + pad;
  for (const q of stack) {
    const x = q % RW, y = (q / RW) | 0;
    if (hold[q] === 2) continue;
    for (let yy = Math.max(0, y - g); yy <= Math.min(RH - 1, y + g); yy++) {
      for (let xx = Math.max(0, x - g); xx <= Math.min(RW - 1, x + g); xx++) if (!hold[yy * RW + xx]) hold[yy * RW + xx] = 2;
    }
  }
  for (let q = 0; q < RW * RH; q++) if (hold[q]) core[q] = 0;
  hold.core = core;
  hold.boxes = boxes;
  return hold;
}

// Clears the flat parts of a midtone map `m` (RW×RH; `at` the page's grey
// there): parts of at least a hundredth of the page's long edge squared whose
// grey varies by under _DARK_FLAT (standard deviation). Returns the pixels cleared.
function _dropFlat(m, RW, RH, at, long) {
  const seen = new Uint8Array(RW * RH), minPx = (long / 100) ** 2;
  let cleared = 0;
  for (let s = 0; s < RW * RH; s++) {
    if (!m[s] || seen[s]) continue;
    const comp = [s];
    seen[s] = 1;
    let sum = 0, sq = 0;
    for (let i = 0; i < comp.length; i++) {
      const q = comp[i], x = q % RW, y = (q / RW) | 0, v = at(x, y);
      sum += v; sq += v * v;
      for (const c of [x > 0 ? q - 1 : -1, x < RW - 1 ? q + 1 : -1, y > 0 ? q - RW : -1, y < RH - 1 ? q + RW : -1]) {
        if (c >= 0 && m[c] && !seen[c]) { seen[c] = 1; comp.push(c); }
      }
    }
    if (comp.length < minPx) continue;
    const mean = sum / comp.length;
    if (sq / comp.length - mean * mean >= _DARK_FLAT * _DARK_FLAT) continue;
    for (const q of comp) m[q] = 0;
    cleared += comp.length;
  }
  return cleared;
}

// The light boxes of a dark region's light pixels `m` (RW×RH): its parts
// wide enough to survive an erosion by `e`, each filling most of its
// bounding box (a bubble with text in it fills ~0.8, a photo's sky or a
// bold heading's paper far less) — their boxes, or null when any part isn't one.
function _lightBoxes(m, RW, RH, e) {
  const k = 2 * e + 1, hor = new Uint8Array(RW * RH), core = new Uint8Array(RW * RH);
  for (let y = 0; y < RH; y++) {
    let run = 0;
    for (let x = 0; x < RW; x++) { run = m[y * RW + x] ? run + 1 : 0; if (run >= k) hor[y * RW + x - e] = 1; }
  }
  for (let x = 0; x < RW; x++) {
    let run = 0;
    for (let y = 0; y < RH; y++) { run = hor[y * RW + x] ? run + 1 : 0; if (run >= k) core[(y - e) * RW + x] = 1; }
  }
  const boxes = new Uint8Array(RW * RH), seen = new Uint8Array(RW * RH);
  let found = 0;
  for (let s = 0; s < RW * RH; s++) {
    if (!core[s] || seen[s]) continue;
    const comp = [s];
    seen[s] = 1;
    let x0 = RW, y0 = RH, x1 = 0, y1 = 0;
    for (let i = 0; i < comp.length; i++) {
      const q = comp[i], x = q % RW, y = (q / RW) | 0;
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
      for (const c of [x > 0 ? q - 1 : -1, x < RW - 1 ? q + 1 : -1, y > 0 ? q - RW : -1, y < RH - 1 ? q + RW : -1]) {
        if (c >= 0 && m[c] && !seen[c]) { seen[c] = 1; comp.push(c); }
      }
    }
    // its edge, a pixel in from the box, light nearly all round: a bubble's
    // text is inside it; a photo's sky or a heading's paper is cut by what's
    // around it
    let ring = 0, filled = 0;
    const ix0 = Math.min(x1, x0 + 1), iy0 = Math.min(y1, y0 + 1), ix1 = Math.max(x0, x1 - 1), iy1 = Math.max(y0, y1 - 1);
    for (let x = ix0; x <= ix1; x++) { ring += 2; filled += m[iy0 * RW + x] + m[iy1 * RW + x]; }
    for (let y = iy0 + 1; y < iy1; y++) { ring += 2; filled += m[y * RW + ix0] + m[y * RW + ix1]; }
    if (filled < _DARK_BOX_FILL * ring) return null;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) boxes[y * RW + x] = 1;
    found++;
  }
  return found ? boxes : null;
}

// Share of a binary image's set pixels that survive an erosion by a
// (2e+1)² square — thin strokes vanish, wide areas stay.
function _erodedShare(m, w, h, e) {
  const k = 2 * e + 1, hor = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    let run = 0;
    for (let x = 0; x < w; x++) {
      run = m[y * w + x] ? run + 1 : 0;
      if (run >= k) hor[y * w + x - e] = 1;
    }
  }
  let set = 0, kept = 0;
  for (let p = 0; p < w * h; p++) set += m[p];
  for (let x = 0; x < w; x++) {
    let run = 0;
    for (let y = 0; y < h; y++) {
      run = hor[y * w + x] ? run + 1 : 0;
      if (run >= k) kept++;
    }
  }
  return set ? kept / set : 0;
}

// Whether the page has such a region — 'sure', true (offered) or false;
// turned over only when `apply`: true turns every region over (the switch
// turned on by hand), 'sure' only sure regions (turned on by itself).
// Judged on a copy of the page _DARK_SIZE on its long edge, whatever the
// render: the preview (900 px wide) and the export (2× or 3×) then agree —
// judged at their own sizes, the preview offered the switch on pages the
// export left as they were (2 of 84 corpus pages, 2026-11-04). The mask is
// taken back to the page's size, nearest pixel.
const _DARK_SIZE = 1200;
function _invertDarkRegions(canvas, apply) {
  const w = canvas.width, h = canvas.height, ctx = canvas.getContext('2d');
  const k = _DARK_SIZE / Math.max(w, h);
  const sw = Math.max(1, Math.round(w * k)), sh = Math.max(1, Math.round(h * k));
  const small = new OffscreenCanvas(sw, sh), sctx = small.getContext('2d');
  sctx.imageSmoothingEnabled = true;
  sctx.imageSmoothingQuality = 'high';
  sctx.drawImage(canvas, 0, 0, sw, sh);
  const mask = _darkRegionMask(sctx.getImageData(0, 0, sw, sh).data, sw, sh, apply === 'sure');
  const verdict = mask ? (mask.sure ? 'sure' : true) : false;
  if (!mask || !apply) return verdict;
  const img = ctx.getImageData(0, 0, w, h), d = img.data;
  const col = new Uint32Array(w);
  for (let x = 0; x < w; x++) col[x] = Math.min(sw - 1, Math.floor(x * sw / w));
  for (let y = 0, i = 0; y < h; y++) {
    const row = Math.min(sh - 1, Math.floor(y * sh / h)) * sw;
    for (let x = 0; x < w; x++, i += 4) {
      // turned over in grey: the background's hue turned over (dark blue →
      // orange) and the JPEG colour fringes around letters would otherwise be
      // kept as "coloured ink" by Keep colours — 3–5× the size of a white page
      if (mask[row + col[x]]) d[i] = d[i + 1] = d[i + 2] = 255 - ((77 * d[i] + 150 * d[i + 1] + 29 * d[i + 2]) >> 8);
    }
  }
  ctx.putImageData(img, 0, 0);
  return verdict;
}

// Enhance stays continuous-tone (no binarization) — the coarse flat-field
// correction is safe here: worst case is an imperfect shadow correction, not
// the false-ink blob artifacts a bad estimate causes once fed into Clean's
// threshold (see _applyClean's own header comment for why Clean uses a
// different, local approach instead of this global one).
function _enhancePipeline(gray, strength, preserveStrokes = false) {
  const bg = _estimateBackground(gray);
  _flatFieldCorrect(gray, bg);
  _applyMedianFilter(gray, preserveStrokes);
  _unsharpMask(gray, 2, 2.0);
  _applyEnhance(gray, strength);
}

// "Keep coloured stamps and signatures" — a user's own words: "leave the
// blue round stamp, whiten everything else" (2026-10-15). Both modes work in
// grey, so a stamp came out grey (Enhance) or broken into black specks
// (Clean). Colour is judged against the page's OWN paper, not against
// white: each pixel is divided by the paper colour around it (estimated per
// block of a 32-block grid, blown back up smoothly), which leaves black or
// grey ink neutral and paper ≈ 1. Ink whose
// channels then differ by more than _INK_SPREAD is coloured ink — a stamp,
// a signature, of any colour, faded or not — and goes back in that colour,
// on white. Judged against white first, a 1949 certificate's yellowed
// paper (226,200,141) counted as "coloured" and the whole page stayed
// yellow; a faded pink stamp, judged by a brightness cap, was lost.
const _INK_SPREAD = 0.16, _INK_MIN_DARK = 0.93, _PAPER_BLOCKS = 32, _INK_SPREAD_WEAK = 0.07, _INK_SAME_HUE = 0.9;
function _restoreColorInk(srcCanvas, grayCanvas) {
  const w = srcCanvas.width, h = srcCanvas.height;
  const src = srcCanvas.getContext('2d').getImageData(0, 0, w, h).data;
  // paper colour per block: the brightest fifth of its pixels, averaged —
  // a plain average took in the stamp itself and the stamp then matched its
  // own "paper" (a 1949 certificate's violet stamp vanished)
  const cols = Math.max(1, Math.round(w / Math.max(w, h) * _PAPER_BLOCKS));
  const rows = Math.max(1, Math.round(h / Math.max(w, h) * _PAPER_BLOCKS));
  const small = new OffscreenCanvas(cols, rows);
  const sctx = small.getContext('2d');
  const sImg = sctx.createImageData(cols, rows);
  const luminances = new Uint32Array(3 * 255 + 1);
  for (let by = 0; by < rows; by++) {
    for (let bx = 0; bx < cols; bx++) {
      const x0 = Math.floor(bx * w / cols), x1 = Math.floor((bx + 1) * w / cols);
      const y0 = Math.floor(by * h / rows), y1 = Math.floor((by + 1) * h / rows);
      luminances.fill(0);
      let brightest = 0, count = 0;
      for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) {
        const i = (y * w + x) * 4;
        const lum = src[i] + src[i + 1] + src[i + 2];
        luminances[lum]++;
        brightest = Math.max(brightest, lum);
        count++;
      }
      const take = Math.max(1, Math.ceil(count / 5));
      let cutoff = brightest, ties = take;
      while (cutoff > 0 && luminances[cutoff] < ties) {
        ties -= luminances[cutoff];
        cutoff--;
      }
      let red = 0, green = 0, blue = 0;
      // Keep the first tied pixels in scan order, as the stable sort did.
      for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) {
        const i = (y * w + x) * 4;
        const lum = src[i] + src[i + 1] + src[i + 2];
        if (lum < cutoff || (lum === cutoff && ties-- <= 0)) continue;
        red += src[i]; green += src[i + 1]; blue += src[i + 2];
      }
      const o = (by * cols + bx) * 4;
      sImg.data[o] = red / take;
      sImg.data[o + 1] = green / take;
      sImg.data[o + 2] = blue / take;
      sImg.data[o + 3] = 255;
    }
  }
  sctx.putImageData(sImg, 0, 0);
  const paperCanvas = new OffscreenCanvas(w, h);
  const pctx = paperCanvas.getContext('2d');
  pctx.imageSmoothingEnabled = true;
  pctx.drawImage(small, 0, 0, w, h);
  const paper = pctx.getImageData(0, 0, w, h).data;
  const gctx = grayCanvas.getContext('2d');
  const out = gctx.getImageData(0, 0, w, h);
  const d = out.data;
  const n = w * h;
  const ratio = new Float32Array(n * 3);
  const strong = new Uint8Array(n);
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const r = src[i] / Math.max(paper[i], 1), g = src[i + 1] / Math.max(paper[i + 1], 1), b = src[i + 2] / Math.max(paper[i + 2], 1);
    ratio[p * 3] = r; ratio[p * 3 + 1] = g; ratio[p * 3 + 2] = b;
    const hi = Math.max(r, g, b), lo = Math.min(r, g, b);
    if (hi - lo > _INK_SPREAD && lo < _INK_MIN_DARK) strong[p] = 1;
  }
  // Faint ink (hysteresis): a faded stamp is strong only in places — its
  // ring half gone on a 1949 certificate. A weaker pixel (spread >
  // _INK_SPREAD_WEAK) counts too when strong ink of the SAME hue lies within
  // a few cells around it: the direction of (1−r, 1−g, 1−b), i.e. which
  // channels the ink takes away, averaged per cell of the strong pixels.
  const cell = Math.max(8, Math.round(Math.max(w, h) / 80));
  const cw = Math.ceil(w / cell), ch = Math.ceil(h / cell);
  const dir = new Float32Array(cw * ch * 3), cnt = new Uint32Array(cw * ch);
  for (let p = 0; p < n; p++) {
    if (!strong[p]) continue;
    const c = Math.floor((p / w | 0) / cell) * cw + Math.floor((p % w) / cell);
    dir[c * 3] += 1 - ratio[p * 3]; dir[c * 3 + 1] += 1 - ratio[p * 3 + 1]; dir[c * 3 + 2] += 1 - ratio[p * 3 + 2];
    cnt[c]++;
  }
  const nearHue = (p, r, g, b) => {
    const cy = Math.floor((p / w | 0) / cell), cx = Math.floor((p % w) / cell);
    const vx = 1 - r, vy = 1 - g, vz = 1 - b, vl = Math.hypot(vx, vy, vz);
    if (vl < 1e-3) return false;
    for (let y = Math.max(0, cy - 2); y <= Math.min(ch - 1, cy + 2); y++) {
      for (let x = Math.max(0, cx - 2); x <= Math.min(cw - 1, cx + 2); x++) {
        const c = y * cw + x;
        if (!cnt[c]) continue;
        const ax = dir[c * 3], ay = dir[c * 3 + 1], az = dir[c * 3 + 2], al = Math.hypot(ax, ay, az);
        if ((ax * vx + ay * vy + az * vz) / (al * vl) > _INK_SAME_HUE) return true;
      }
    }
    return false;
  };
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const r = ratio[p * 3], g = ratio[p * 3 + 1], b = ratio[p * 3 + 2];
    let keep = strong[p] === 1;
    if (!keep) {
      const hi = Math.max(r, g, b), lo = Math.min(r, g, b);
      keep = hi - lo > _INK_SPREAD_WEAK && lo < 1 && nearHue(p, r, g, b);
    }
    if (keep) { d[i] = Math.min(255, r * 255); d[i + 1] = Math.min(255, g * 255); d[i + 2] = Math.min(255, b * 255); }
  }
  gctx.putImageData(out, 0, 0);
}

// OCR preprocessing: Enhance at its default strength. Measured on Arabic and
// Persian scans through the real OCR tool (2026-10-08): phone photos (shadow,
// tilt) 47 → 76% of words found and 27 → 72% of output words right; office
// and clean scans about even (see _enhanceForOcrAsync in js/ocrUI.js). Clean
// (binarized) was worse on photos (68 / 54%).
// `contrast`: false for Chinese and Japanese (js/ocrEngine.js) — the deskew and
// the rule erasing stay.
function handleEnhanceForOcr(bitmap, contrast = true) {
  const w = bitmap.width, h = bitmap.height;
  const src = new OffscreenCanvas(w, h);
  src.getContext('2d').drawImage(bitmap, 0, 0);
  bitmap.close?.();
  const gray = _toGrayscaleCanvas(src);
  if (contrast) _enhancePipeline(gray, 0.5);
  const skewDeg = -_estimateSkewDeg(gray);
  const out = skewDeg ? _rotateCanvas(gray, skewDeg) : gray;
  const { data } = out.getContext('2d').getImageData(0, 0, w, h);
  _eraseRules(data, w, h);
  self.postMessage({ type: 'ocrImage', data, width: w, height: h, skewDeg }, [data.buffer]);
}

// Table rules, erased (after deskew, so they run straight). Tesseract read a
// ruled invoice far worse than the same one without rules — rules taken for
// strokes, cells merged into lines. A rule: a run of ink at most
// _RULE_MAX_THICK of the page width thick across, and long — a column rule
// _RULE_MIN_LEN of the width, a row rule _RULE_MIN_LEN_H: the baseline of a
// long Persian word, as thin, is 5 % of it (اپلیکیشن, and it was erased).
// A rule runs on over gaps of _RULE_GAP and over anything crossing it no
// wider than a rule — a glyph stroke, or a rule the other way, so a row rule
// is as wide as its table and a column rule between two row rules is not cut
// short — and those stay: a glyph is kept, and only where rules both ways
// meet is the crossing erased. Grey counts as ink (_RULE_INK): a scanned rule
// is dark only in parts, and what was left of it read as dashes. Its grey
// edges go with it: left alone they were two faint lines in its place.
const _RULE_MIN_LEN = 0.05, _RULE_MIN_LEN_H = 0.1, _RULE_MAX_THICK = 1 / 150;
const _RULE_GAP = 2, _RULE_EDGE = 2, _RULE_INK = 200;
function _eraseRules(data, w, h) {
  const n = w * h;
  const ink = new Uint8Array(n);
  for (let i = 0; i < n; i++) ink[i] = data[i * 4] < _RULE_INK ? 1 : 0;
  const minLen = Math.max(40, Math.round(w * _RULE_MIN_LEN));
  const minLenH = Math.max(40, Math.round(w * _RULE_MIN_LEN_H));
  const maxThick = Math.max(3, Math.round(w * _RULE_MAX_THICK));
  // Directions: along rows (horizontal rules) and along columns (vertical).
  // `step`: to the next pixel along; `stride`: to the next row/column.
  const H = { outer: h, inner: w, step: 1, stride: w };
  const V = { outer: w, inner: h, step: w, stride: 1 };
  // length of the ink run through each pixel along `dir`
  const runs = ({ outer, inner, step, stride }) => {
    const ext = new Uint16Array(n);
    for (let o = 0; o < outer; o++) {
      let start = -1;
      for (let k = 0; k <= inner; k++) {
        if (k < inner && ink[o * stride + k * step]) { if (start < 0) start = k; continue; }
        if (start >= 0) {
          for (let j = start; j < k; j++) ext[o * stride + j * step] = k - start;
          start = -1;
        }
      }
    }
    return ext;
  };
  const rule = new Uint8Array(n);   // 1: in a horizontal rule, 2: vertical
  // Runs along `dir` of ink thin across it, long enough to be a rule. A
  // pixel's neighbours across count too: a scanned rule wanders a pixel or
  // two (3 columns over a table's height), in pieces too short line by line.
  const mark = ({ outer, inner, step, stride }, thick, id) => {
    const thin = r => ink[r] && thick[r] <= maxThick;
    for (let o = 0; o < outer; o++) {
      const lanes = [o > 0 ? -stride : 0, 0, o < outer - 1 ? stride : 0];
      let start = -1, last = -1;
      for (let k = 0; k <= inner; k++) {
        const i = o * stride + k * step;
        if (k < inner && lanes.some(d => thin(i + d))) {
          if (start < 0) start = k;
          last = k;
          continue;
        }
        if (start < 0 || (k < inner && k - last <= (lanes.some(d => ink[i + d]) ? maxThick : _RULE_GAP))) continue;
        if (last - start + 1 >= (id === 1 ? minLenH : minLen)) {
          for (let j = start; j <= last; j++) {
            for (const d of lanes) if (thin(o * stride + j * step + d)) rule[o * stride + j * step + d] = id;
          }
        }
        start = -1;
      }
    }
  };
  mark(H, runs(V), 1);
  mark(V, runs(H), 2);
  // where rules both ways meet: rule 1 left and right, rule 2 above and below
  const near = (i, d, id) => {
    for (let e = 1; e <= maxThick + 1; e++) {
      const j = i + e * d;
      if (j < 0 || j >= n || (Math.abs(d) === 1 && Math.floor(j / w) !== Math.floor(i / w))) return false;
      if (rule[j] === id) return true;
      if (!ink[j]) return false;
    }
    return false;
  };
  for (let i = 0; i < n; i++) {
    if (ink[i] && !rule[i] && near(i, -1, 1) && near(i, 1, 1) && near(i, -w, 2) && near(i, w, 2)) rule[i] = 3;
  }
  const white = i => { data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = 255; };
  for (let i = 0; i < n; i++) {
    if (!rule[i]) continue;
    white(i);
    if (rule[i] === 3) continue;
    // grey edges across the rule; ink there is a glyph's, kept
    const across = rule[i] === 1 ? w : 1;
    for (let e = 1; e <= _RULE_EDGE; e++) {
      for (const j of [i - e * across, i + e * across]) {
        if (j >= 0 && j < n && !ink[j] && (across === w || Math.floor(j / w) === Math.floor(i / w))) white(j);
      }
    }
  }
}

// Deskew. A page photographed or scanned at an angle has text lines that
// drift across the page: at 2.5° over an A4 width they drift more than a
// line's height, and Tesseract merged pairs of lines into one (120px "lines"
// on a 60px line pitch), dropping words and running paragraphs together
// (2026-10-08, synthetic phone photos). The angle: the one, within ±5° in
// 0.25° steps, at which the ink's horizontal projection is sharpest (sum of
// squared row counts, on a ≤ 800px-wide copy) — text lines line up. Under
// 0.3° nothing is rotated.
const _SKEW_MAX_DEG = 5, _SKEW_STEP_DEG = 0.25, _SKEW_MIN_DEG = 0.3, _SKEW_SAMPLE_W = 800;
function _estimateSkewDeg(gray) {
  const scale = Math.min(1, _SKEW_SAMPLE_W / gray.width);
  const w = Math.max(1, Math.round(gray.width * scale)), h = Math.max(1, Math.round(gray.height * scale));
  const small = new OffscreenCanvas(w, h);
  small.getContext('2d').drawImage(gray, 0, 0, w, h);
  const d = small.getContext('2d').getImageData(0, 0, w, h).data;
  const xs = [], ys = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) if (d[(y * w + x) * 4] < 128) { xs.push(x); ys.push(y); }
  }
  if (xs.length < 500) return 0;
  let best = 0, bestScore = -1;
  for (let a = -_SKEW_MAX_DEG; a <= _SKEW_MAX_DEG + 1e-9; a += _SKEW_STEP_DEG) {
    // Lines along y = c + x·tan(a) fall into one row of y − x·tan(a).
    const t = Math.tan(a * Math.PI / 180);
    const off = Math.ceil(w * Math.abs(t)) + 1;
    const hist = new Int32Array(h + 2 * off + 2);
    for (let i = 0; i < xs.length; i++) hist[Math.round(ys[i] - xs[i] * t) + off]++;
    let score = 0;
    for (const c of hist) score += c * c;
    if (score > bestScore) { bestScore = score; best = a; }
  }
  return Math.abs(best) >= _SKEW_MIN_DEG ? best : 0;
}

// `src` rotated by `deg` (canvas sense: positive turns clockwise) about its
// centre, same size, white where nothing maps.
function _rotateCanvas(src, deg) {
  const w = src.width, h = src.height;
  const dst = new OffscreenCanvas(w, h);
  const ctx = dst.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.translate(w / 2, h / 2);
  ctx.rotate(deg * Math.PI / 180);
  ctx.drawImage(src, -w / 2, -h / 2);
  return dst;
}

// Grayscale — same ITU-R BT.601 weights as js/ocrUI.js's _toGrayscale
// (proven for scanned-page OCR pre-processing), ported from a DOM <canvas>
// to OffscreenCanvas — only the canvas-construction call differs, the
// getImageData/putImageData pixel math is identical and Worker-safe as-is.
function _toGrayscaleCanvas(srcCanvas) {
  const w = srcCanvas.width, h = srcCanvas.height;
  const dst = new OffscreenCanvas(w, h);
  const ctx = dst.getContext('2d');
  ctx.drawImage(srcCanvas, 0, 0);
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    d[i] = d[i + 1] = d[i + 2] = g;
  }
  ctx.putImageData(img, 0, 0);
  return dst;
}

// Flat-field background estimate: downsample to a small buffer (canvas's
// built-in image smoothing acts as a cheap low-pass filter — no explicit
// Gaussian blur needed) then upsample back to full size. This slowly-
// varying result approximates the page's own uneven illumination/shadow
// (e.g. the darker gutter near a book's spine), cheaply enough to run
// live in a browser. Only used by Enhance mode now — Clean mode uses
// Sauvola local-window thresholding instead (see _applyClean below) after
// a real 2026-09 test against an actual photographed page with a sharp,
// patterned shadow (tree-leaf dapple, not a smooth gutter gradient) showed
// this coarse a background estimate can't resolve a shadow boundary finer
// than its own downsample window: the "background" it computes ends up
// partway between lit and shadowed for anything smaller than that window,
// so flat-field division doesn't fully cancel the shadow, and Clean's
// (then-global) threshold misclassified the residual darkness as ink —
// large false-ink blobs exactly where the shadow was. Enhance never
// binarizes, so an imperfect correction there just becomes part of the
// continuous-tone output, not a hard-edged artifact — safe to keep.
const _BG_LONG_EDGE = 64;

function _estimateBackground(grayCanvas) {
  const w = grayCanvas.width, h = grayCanvas.height;
  const scale  = Math.min(1, _BG_LONG_EDGE / Math.max(w, h));
  const smallW = Math.max(1, Math.round(w * scale));
  const smallH = Math.max(1, Math.round(h * scale));

  const small = new OffscreenCanvas(smallW, smallH);
  const sctx  = small.getContext('2d');
  sctx.imageSmoothingEnabled = true;
  sctx.imageSmoothingQuality = 'high';
  sctx.drawImage(grayCanvas, 0, 0, smallW, smallH);

  const bg   = new OffscreenCanvas(w, h);
  const bctx = bg.getContext('2d');
  bctx.imageSmoothingEnabled = true;
  bctx.imageSmoothingQuality = 'high';
  bctx.drawImage(small, 0, 0, w, h);
  return bg;
}

// Flat-fielding (division correction), the standard photography/microscopy
// technique for uneven illumination: divide the actual pixel by the
// estimated local background and renormalize to white. Mutates and
// returns `grayCanvas` in place.
function _flatFieldCorrect(grayCanvas, bgCanvas) {
  const w = grayCanvas.width, h = grayCanvas.height;
  const gctx = grayCanvas.getContext('2d');
  const bctx = bgCanvas.getContext('2d');
  const gImg = gctx.getImageData(0, 0, w, h);
  const bImg = bctx.getImageData(0, 0, w, h);
  const gd = gImg.data, bd = bImg.data;
  for (let i = 0; i < gd.length; i += 4) {
    const bg = bd[i] < 1 ? 1 : bd[i];
    const v  = Math.min(255, Math.max(0, (gd[i] / bg) * 255));
    gd[i] = gd[i + 1] = gd[i + 2] = v;
  }
  gctx.putImageData(gImg, 0, 0);
  return grayCanvas;
}

// Median filter (3x3) — must run BEFORE the unsharp mask below, not after.
// Sharpening amplifies whatever high-frequency signal is already there,
// noise included: a single isolated dust/grain pixel gets its neighbors
// pulled darker too by the unsharp pass (a box blur average always leans
// slightly toward its darkest neighbor), turning a 1px speck into a small
// connected blob that then survives _despeckleMask's "has a dark neighbor"
// check. A median filter is the standard fix for exactly this class of
// noise. It can also remove fine print, so Clean Scan keeps source
// pixels with support along a dark stroke and brighter pixels across it.
const _STROKE_DIRECTIONS = [[1, 0], [0, 1], [1, 1], [1, -1]];
const _STROKE_CONTRAST = 8;
const _INK_TILE = 32;
const _INK_HORIZONTAL = 1;
const _INK_VERTICAL = 2;
const _STROKE_DIAGONAL = 4;
const _INK_DIRECTIONS = _INK_HORIZONTAL | _INK_VERTICAL;
const _INK_MIN_MISSING_PIXELS = 8;
const _INK_MIN_MISSING_SHARE = 0.6;

function _faintInkLayer(w, h) {
  const cols = Math.ceil(w / _INK_TILE);
  return { contrast: new Uint8Array(w * h), tiles: new Uint8Array(cols * Math.ceil(h / _INK_TILE)), cols };
}

function _inkTileIndex(x, y, cols) {
  return Math.floor(y / _INK_TILE) * cols + Math.floor(x / _INK_TILE);
}

// Enable recovery where the ordinary mask rejected most of the
// source-supported ink. Keep already readable areas on the regular path.
function _selectFaintInkTiles(layer, mask, width) {
  const seen = new Uint16Array(layer.tiles.length);
  const lost = new Uint16Array(layer.tiles.length);
  for (let p = 0; p < mask.length; p++) {
    if (!layer.contrast[p]) continue;
    const tile = _inkTileIndex(p % width, Math.floor(p / width), layer.cols);
    if (layer.tiles[tile] !== _INK_DIRECTIONS) continue;
    seen[tile]++;
    if (!mask[p]) lost[tile]++;
  }
  for (let i = 0; i < layer.tiles.length; i++) {
    if (lost[i] < _INK_MIN_MISSING_PIXELS || lost[i] < seen[i] * _INK_MIN_MISSING_SHARE) layer.tiles[i] = 0;
  }
}

// Only add neutral ink to a tile with evidence in both directions. A
// single ridge in the paper can resemble a stroke, but provides only one
// direction. The fallback carries contrast from the original gray pixels.
function _recoverFaintInk(layer, x, y, p, strength, mask, width) {
  if (!layer?.contrast[p] || layer.tiles[_inkTileIndex(x, y, layer.cols)] !== _INK_DIRECTIONS) return 255;
  // Keep the edge of existing ink clear. Its coverage has already passed
  // the threshold; adding gray around it can close tiny gaps in a glyph.
  if (mask && (mask[p - 1] || mask[p + 1] || mask[p - width] || mask[p + width])) return 255;
  const amount = 4 - 2 * (strength ?? 0.5);
  return 255 - Math.min(115, Math.round(layer.contrast[p] * amount));
}

function _thinStrokeDirection(data, w, x, y, value, median) {
  const p = (y * w + x) * 4;
  for (const [dx, dy] of _STROKE_DIRECTIONS) {
    const along = (dx + dy * w) * 4;
    const across = (dy - dx * w) * 4;
    if (Math.min(data[p - across], data[p + across]) < value + _STROKE_CONTRAST) continue;
    const ink = median - _STROKE_CONTRAST;
    const prev = p - along;
    const next = p + along;
    const before = data[prev] <= ink && Math.min(data[prev - across], data[prev + across]) >= data[prev] + _STROKE_CONTRAST;
    const after = data[next] <= ink && Math.min(data[next - across], data[next + across]) >= data[next] + _STROKE_CONTRAST;
    if ((before && after)
      || (before && data[p - 2 * along] <= ink)
      || (after && data[p + 2 * along] <= ink)) {
      if (dy === 0) return _INK_HORIZONTAL;
      if (dx === 0) return _INK_VERTICAL;
      return _STROKE_DIAGONAL;
    }
  }
  return 0;
}

// The middle of 9 values (a pixel and its 8 neighbours, RGBA rows starting at
// r0/r1/r2) by a fixed 19-exchange network — the same value a full sort
// gives, without one: the interior of the median filter, 16 % of the
// worker's time on an 81 MB scan (2026-12-30).
function _median9(d, r0, r1, r2) {
  let p0 = d[r0], p1 = d[r0 + 4], p2 = d[r0 + 8], p3 = d[r1], p4 = d[r1 + 4], p5 = d[r1 + 8], p6 = d[r2], p7 = d[r2 + 4], p8 = d[r2 + 8], t;
  if (p1 > p2) { t = p1; p1 = p2; p2 = t; } if (p4 > p5) { t = p4; p4 = p5; p5 = t; } if (p7 > p8) { t = p7; p7 = p8; p8 = t; }
  if (p0 > p1) { t = p0; p0 = p1; p1 = t; } if (p3 > p4) { t = p3; p3 = p4; p4 = t; } if (p6 > p7) { t = p6; p6 = p7; p7 = t; }
  if (p1 > p2) { t = p1; p1 = p2; p2 = t; } if (p4 > p5) { t = p4; p4 = p5; p5 = t; } if (p7 > p8) { t = p7; p7 = p8; p8 = t; }
  if (p0 > p3) p3 = p0; if (p5 > p8) p5 = p8; if (p4 > p7) { t = p4; p4 = p7; p7 = t; }
  if (p3 > p6) p6 = p3; if (p1 > p4) p4 = p1; if (p2 > p5) p2 = p5;
  if (p4 > p7) p4 = p7; if (p4 > p2) { t = p4; p4 = p2; p2 = t; } if (p6 > p4) p4 = p6;
  return p4 > p2 ? p2 : p4;
}

function _medianFilterGray(data, w, h, preserveStrokes = false, faintInk) {
  const out = new Uint8ClampedArray(w * h);
  const win = new Uint8Array(9);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const pixel = y * w + x;
      let median;
      if (x > 0 && x < w - 1 && y > 0 && y < h - 1) {
        median = _median9(data, (pixel - w - 1) * 4, (pixel - 1) * 4, (pixel + w - 1) * 4);
      } else {
        let n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= h) continue;
          const rowBase = ny * w;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx;
            if (nx < 0 || nx >= w) continue;
            win[n++] = data[(rowBase + nx) * 4];
          }
        }
        for (let a = 1; a < n; a++) {
          const key = win[a];
          let b = a - 1;
          while (b >= 0 && win[b] > key) { win[b + 1] = win[b]; b--; }
          win[b + 1] = key;
        }
        median = win[n >> 1];
      }
      const value = data[pixel * 4];
      const inside = x >= 2 && x < w - 2 && y >= 2 && y < h - 2;
      const contrast = median - value;
      const direction = preserveStrokes && inside && contrast >= _STROKE_CONTRAST
        ? _thinStrokeDirection(data, w, x, y, value, median) : 0;
      out[pixel] = direction ? value : median;
      if (faintInk && (direction & _INK_DIRECTIONS)) {
        faintInk.contrast[pixel] = contrast;
        faintInk.tiles[_inkTileIndex(x, y, faintInk.cols)] |= direction;
      }
    }
  }
  return out;
}

function _applyMedianFilter(grayCanvas, preserveStrokes, recoverFaintInk = false) {
  const w = grayCanvas.width, h = grayCanvas.height;
  const ctx = grayCanvas.getContext('2d');
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const faintInk = recoverFaintInk ? _faintInkLayer(w, h) : null;
  const med = _medianFilterGray(d, w, h, preserveStrokes, faintInk);
  for (let i = 0, p = 0; i < d.length; i += 4, p++) d[i] = d[i + 1] = d[i + 2] = med[p];
  ctx.putImageData(img, 0, 0);
  return faintInk;
}

// Unsharp mask — local contrast boost so soft/anti-aliased text edges read
// as crisp instead of blurred, independent of the darkening curve below
// (that curve only remaps a pixel's own intensity; it can't sharpen an
// edge that's genuinely soft across several pixels). This is the standard
// manual Photoshop fix for exactly this — duplicate the layer, Filter >
// Other > High Pass at a small radius, set that layer's blend mode to
// Linear Light. Both steps reduce to closed-form pixel math:
//   High Pass(r)   = (original − blur(original, r)) + 128
//   Linear Light   = base + 2×blend − 255
// Substituting one into the other collapses to the classic unsharp-mask
// formula, so that's what's implemented directly rather than emulating
// two separate filter/blend passes:
//   result = original + amount × (original − blur(original, r))
// radius=2 matches the small radius that tutorial uses (this needs to
// sharpen text-stroke edges, not undo the large-radius background-
// illumination blur above); amount=2 matches what Linear Light's ×2 term
// actually contributes.
// Each pixel's window sum comes from running sums — a row's sliding sums,
// then a column of them — not from re-adding all (2r+1)² values: the same
// integers summed, the same count, so the very same value (tested against
// the window-by-window version, tests/cleanScanWorker.integration.test.js).
// 19 % of the worker's time on an 81 MB scan, 2026-12-30.
function _boxBlurGray(data, w, h, radius) {
  const out = new Float32Array(w * h);
  const rows = new Int32Array(w * h);   // per pixel: the sum of its row's window
  const rowCount = new Int32Array(w);   // and how many pixels that window holds
  for (let x = 0; x < w; x++) rowCount[x] = Math.min(w - 1, x + radius) - Math.max(0, x - radius) + 1;
  for (let y = 0; y < h; y++) {
    const base = y * w;
    let sum = 0;
    for (let x = 0; x <= Math.min(w - 1, radius); x++) sum += data[(base + x) * 4];
    for (let x = 0; x < w; x++) {
      rows[base + x] = sum;
      const add = x + radius + 1, drop = x - radius;
      if (add < w) sum += data[(base + add) * 4];
      if (drop >= 0) sum -= data[(base + drop) * 4];
    }
  }
  const col = new Int32Array(w);
  for (let y = 0; y <= Math.min(h - 1, radius); y++) for (let x = 0; x < w; x++) col[x] += rows[y * w + x];
  for (let y = 0; y < h; y++) {
    const rowsIn = Math.min(h - 1, y + radius) - Math.max(0, y - radius) + 1;
    const base = y * w;
    for (let x = 0; x < w; x++) out[base + x] = col[x] / (rowsIn * rowCount[x]);
    const add = y + radius + 1, drop = y - radius;
    if (add < h) for (let x = 0, a = add * w; x < w; x++) col[x] += rows[a + x];
    if (drop >= 0) for (let x = 0, d = drop * w; x < w; x++) col[x] -= rows[d + x];
  }
  return out;
}

function _unsharpMask(grayCanvas, radius, amount) {
  const w = grayCanvas.width, h = grayCanvas.height;
  const ctx = grayCanvas.getContext('2d');
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const blurred = _boxBlurGray(d, w, h, radius);
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    const v = d[i] + amount * (d[i] - blurred[p]);
    const c = Math.min(255, Math.max(0, v));
    d[i] = d[i + 1] = d[i + 2] = c;
  }
  ctx.putImageData(img, 0, 0);
  return grayCanvas;
}

// Sauvola local-window adaptive threshold — replaces the previous global
// Otsu-on-flat-field-corrected-image approach for Clean mode (2026-09, see
// _BG_LONG_EDGE's comment for why). Computes a per-pixel threshold from
// the mean/stddev of a small neighborhood around each pixel, rather than
// one number for the whole page — so a pixel is judged against its own
// local surroundings, which is what actually makes it robust to a shadow
// with a sharp/patterned edge (a global or coarsely-smoothed correction
// can't localize to something smaller than its own smoothing window; a
// per-pixel local window inherently can, at the cost of being more
// arithmetic per pixel — kept tractable via a summed-area table so each
// pixel's local mean/stddev is O(1) regardless of window size).
//
// Formula (Sauvola & Pietikäinen, 2000): T(x,y) = m(x,y) · (1 + k · (s(x,y)/R − 1))
// where m/s are the local mean/stddev and R is the expected dynamic range
// of s for an 8-bit image. k=0.5, R=128 are the paper's own published
// defaults — used as-is, not re-tuned, since they already tested clean
// (2026-09) against a real photographed page with a sharp tree-leaf-
// shadow pattern, the exact case the previous global/flat-field approach
// produced large false-ink blobs on. Window radius is expressed as ~2% of
// the image's shorter edge rather than a fixed pixel count, so it scales
// with actual capture resolution — pdf.js can render Clean Scan input at
// more than one scale (see js/cleanScanUI.js).
const _SAUVOLA_K = 0.5;
const _SAUVOLA_R = 128;
const _SAUVOLA_WINDOW_FRACTION = 0.02;
const _SAUVOLA_MIN_RADIUS = 8;

// Summed-area table (integral image) of both the pixel values and their
// squares — the standard trick that turns "sum/mean/variance over an
// arbitrary rectangular window" into 4 array reads regardless of window
// size, instead of re-scanning the window per pixel (which would make a
// per-pixel local-window threshold too slow to be worth it here).
// (w+1)×(h+1), row 0/col 0 are the zero-padding a summed-area table needs.
function _buildIntegralImage(data, w, h) {
  const W = w + 1;
  const sum   = new Float64Array(W * (h + 1));
  const sumSq = new Float64Array(W * (h + 1));
  for (let y = 1; y <= h; y++) {
    let rowSum = 0, rowSumSq = 0;
    const prevRow = (y - 1) * W, thisRow = y * W;
    for (let x = 1; x <= w; x++) {
      const v = data[((y - 1) * w + (x - 1)) * 4];
      rowSum += v;
      rowSumSq += v * v;
      sum[thisRow + x]   = sum[prevRow + x]   + rowSum;
      sumSq[thisRow + x] = sumSq[prevRow + x] + rowSumSq;
    }
  }
  return { sum, sumSq, w, h };
}

// Mean/stddev of the (2r+1)×(2r+1) window centered on (x,y), clipped to
// the image edges (a smaller real window there, not a wraparound or an
// out-of-bounds read).
function _windowStats(ii, x, y, r) {
  const x0 = Math.max(0, x - r), y0 = Math.max(0, y - r);
  const x1 = Math.min(ii.w - 1, x + r), y1 = Math.min(ii.h - 1, y + r);
  const W = ii.w + 1;
  const a = y0 * W + x0, b = y0 * W + (x1 + 1), c = (y1 + 1) * W + x0, d = (y1 + 1) * W + (x1 + 1);
  const n = (x1 - x0 + 1) * (y1 - y0 + 1);
  const s   = ii.sum[d]   - ii.sum[b]   - ii.sum[c]   + ii.sum[a];
  const sq  = ii.sumSq[d] - ii.sumSq[b] - ii.sumSq[c] + ii.sumSq[a];
  const mean = s / n;
  return { mean, std: Math.sqrt(Math.max(0, sq / n - mean * mean)) };
}

// Clean (Hard) mode: local-adaptive threshold (see _SAUVOLA_* above). The
// Strength slider (0..1, default 0.5) shifts the computed per-pixel
// threshold by the same ±40 range the previous global-Otsu version used,
// so existing UI copy/expectations ("higher = keeps more as text") still
// hold — only what the baseline itself is computed from changed.
//
// Darkening is a gamma curve on each pixel's distance below the threshold,
// not a flat offset or a hard 0/255 split — real-world feedback (across
// three rounds against an actual scanned book page, not just a synthetic
// test) settled on gamma=3/darkCap=20: sub-threshold pixels now land in a
// narrow near-black band (0–20) instead of a genuinely graduated one, i.e.
// close to hard binarization but keeping a sliver of range so the very
// faintest classified-as-text edge pixels aren't bit-identical to solid
// ink. Earlier, gentler curves (flat "-30", then gamma=2.2/darkCap=90,
// then gamma=2.4/darkCap=45) were each an improvement but still read as
// "gray, not dark enough" once tested on real text instead of a synthetic
// gradient — same asymmetric correction a manual Photoshop cleanup gets
// from pulling the Levels/Curves black-input slider hard toward the
// midtones after isolating the background, just pulled further than the
// first two attempts.
const _CLEAN_GAMMA    = 3.0;
const _CLEAN_DARK_CAP = 20; // sub-threshold ("text") pixels never render lighter than this

// Despeckle: soft erosion (rank/majority filter), not classic morphological
// erosion. Classic erosion (keep a pixel only if ALL 8 neighbors are also
// dark) was tried and failed hard: no pixel in a stroke under 3px wide
// ever has a full ring of dark neighbors (the neighbors across the
// stroke's *width* are always background), so it deleted thin/faint text
// outright instead of just noise. A connected-component size cutoff (the
// version before this one) had the opposite problem — real halftone/dust
// noise often clusters into small 2-4px connected blobs that read as
// "big enough to be real" by pure size.
//
// The fix is a rank filter: count dark pixels (including itself) in the
// 3x3 window and keep the pixel only if that count clears a minimum.
// A single isolated noise pixel has at most 1-2 dark neighbors. A straight
// 1px-wide stroke always has >=3 in any 3x3 window along its length
// (itself + one neighbor on each side of the line) — no minimum width
// requirement, unlike classic erosion, so faint thin strokes survive.
// minDarkNeighbors=3 is the safe default, verified against real thin-text
// and punctuation tests (periods, "i" dots) before shipping.
const _MIN_DARK_NEIGHBORS = 3;

function _despeckleMask(mask, w, h, minDarkNeighbors) {
  const out = new Uint8Array(mask.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (!mask[p]) continue;
      let count = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        const nrow = ny * w;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          if (mask[nrow + nx]) count++;
        }
      }
      out[p] = count >= minDarkNeighbors ? 1 : 0;
    }
  }
  return out;
}

function _applyClean(canvas, strength, faintInk) {
  const w = canvas.width, h = canvas.height;
  const ctx = canvas.getContext('2d');
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const shift = ((strength ?? 0.5) - 0.5) * 80; // ±40 around each pixel's local baseline

  const ii = _buildIntegralImage(d, w, h);
  const radius = Math.max(_SAUVOLA_MIN_RADIUS, Math.round(Math.min(w, h) * _SAUVOLA_WINDOW_FRACTION));

  const n = w * h;
  const localT = new Float64Array(n);
  let mask = new Uint8Array(n);
  for (let y = 0, p = 0; y < h; y++) {
    for (let x = 0; x < w; x++, p++) {
      const { mean, std } = _windowStats(ii, x, y, radius);
      const t = Math.min(250, Math.max(5, mean * (1 + _SAUVOLA_K * (std / _SAUVOLA_R - 1)) + shift));
      localT[p] = t;
      mask[p] = d[p * 4] < t ? 1 : 0;
    }
  }
  mask = _despeckleMask(mask, w, h, _MIN_DARK_NEIGHBORS);
  if (faintInk) _selectFaintInkTiles(faintInk, mask, w);

  for (let p = 0, i = 0; p < n; p++, i += 4) {
    if (!mask[p]) {
      d[i] = d[i + 1] = d[i + 2] = _recoverFaintInk(faintInk, p % w, Math.floor(p / w), p, strength, mask, w);
    }
    else {
      const v = d[i];
      const t = Math.max(localT[p], 1);
      const dark = Math.round(((Math.min(v, t) / t) ** _CLEAN_GAMMA) * _CLEAN_DARK_CAP);
      d[i] = d[i + 1] = d[i + 2] = dark;
    }
  }
  ctx.putImageData(img, 0, 0);
}

// Enhance (Soft) mode: brightness/contrast, no binarization — keeps
// stamps, signatures, and photos on the page recognizable.
function _applyEnhance(canvas, strength) {
  const w = canvas.width, h = canvas.height;
  const ctx = canvas.getContext('2d');
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const s = strength ?? 0.5;
  const contrast   = 1 + s * 1.2;
  const brightness = s * 40;
  for (let i = 0; i < d.length; i += 4) {
    const v = d[i];
    const c = Math.min(255, Math.max(0, (v - 128) * contrast + 128 + brightness));
    d[i] = d[i + 1] = d[i + 2] = c;
  }
  ctx.putImageData(img, 0, 0);
}

// ── Final assembly ───────────────────────────────────────────────

async function handleAssemble(pages, pageSizes) {
  // Loaded here, not at the top: the OCR tool's preprocessing never assembles
  // a PDF and shouldn't pay for pdf-lib.
  if (!self.PDFLib) importScripts('./vendor/pdf-lib.min.js');
  const { PDFDocument } = self.PDFLib;
  progress(90, 'Assembling PDF…');

  const outDoc = await PDFDocument.create();
  const sorted = [...pages].sort((a, b) => a.index - b.index);

  for (let i = 0; i < sorted.length; i++) {
    const p    = sorted[i];
    const size = pageSizes[i] || { width: 595.28, height: 841.89 };
    const img  = p.format === 'jpeg'
      ? await outDoc.embedJpg(new Uint8Array(p.bytes))
      : await outDoc.embedPng(new Uint8Array(p.bytes));
    const page = outDoc.addPage([size.width, size.height]);
    page.drawImage(img, { x: 0, y: 0, width: size.width, height: size.height });
    // embedded now, not all together at save(): pdf-lib holds a PNG page's
    // pixels unpacked (an A3 scan ~35 MB) until it is embedded, so every page
    // was unpacked at once before saving — an 81 MB scan's peak 1.9 → 1.6 GB,
    // the same bytes out (2026-12-27; a phone ran out of memory here)
    await img.embed();
    p.bytes = null;
    // page by page, so the time left on the button follows the assembly: it
    // said "< 1 min left" through minutes of it on a phone (2026-12-30)
    progress(90 + Math.round(((i + 1) / sorted.length) * 7), 'Assembling PDF…');
  }

  progress(97, 'Saving…');
  const bytes = await outDoc.save();
  self.postMessage(
    { type: 'done', result: bytes.buffer, pageCount: sorted.length },
    [bytes.buffer]
  );
}
