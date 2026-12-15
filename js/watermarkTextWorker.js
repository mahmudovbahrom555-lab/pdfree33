// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// ============================================================
//  watermarkTextWorker.js — Dedicated Web Worker for TEXT watermarks
//
//  Deliberately NOT part of worker.js (off-limits per CLAUDE.md). Same
//  pattern as pdfaWorker.js/cleanScanWorker.js: a standalone classic
//  worker, driven by js/processor.js on the main thread.
//
//  Why this exists instead of worker.js's own handleWatermark(): that
//  function embeds StandardFonts.HelveticaBold, a Windows-1252/WinAnsi
//  font that can only encode Western-European Latin text. Any watermark
//  text containing Cyrillic, Vietnamese diacritics, or Turkish's İ/ğ/ş —
//  including the localized DEFAULT watermark text on ru/vi/tr — made
//  pdf-lib throw a raw 'WinAnsi cannot encode "X"' error straight at the
//  user.
//
//  Two drawing paths, chosen per watermark (checked once, up front):
//
//  1. VECTOR (fast path, used whenever possible): embeds LiberationSans-
//     Bold via fontkit (already vendored for pdf2pdfa's font-substitution
//     feature) instead of the WinAnsi standard font — verified it covers
//     Cyrillic + Vietnamese + Turkish + Polish (2327 glyphs). Crisp at any
//     zoom, tiny output, same drawText() approach as before.
//
//  2. RASTER fallback (only when the text has characters Liberation can't
//     cover — in practice, CJK): Liberation is a Latin/Cyrillic/Greek
//     family, not a CJK one, and a real CJK font is a fundamentally
//     different, much larger asset (Noto Sans CJK is 4-16MB per weight)
//     that isn't vendored here — vendoring one, or fetching one from a
//     CDN, are both real options but bigger commitments than this specific
//     gap needs. Verified empirically that fontkit's layout() does NOT
//     cleanly fall back to a "missing glyph" box for uncovered codepoints
//     (produces real-looking-but-wrong glyph IDs) and pdf-lib doesn't
//     throw for a custom embedded font the way it does for WinAnsi — so
//     rather than risk silently-wrong vector output, unsupported text is
//     rendered to a transparent PNG via OffscreenCanvas (the browser's own
//     font stack — every modern OS ships real CJK font support) and
//     embedded as an image instead. Same tile/position math as the vector
//     path, ported to drawImage instead of drawText (pdf-lib's drawImage
//     supports rotate exactly like drawText — verified against the vendor
//     source before relying on it). This covers not just CJK but any
//     script the OS can render, with zero new font assets.
//
//  Image watermarks (options.kind === 'image', an actual logo file) don't
//  need any of this and stay on the original handleWatermark() path in
//  worker.js, unchanged.
//
//  Message contract:
//    in  → { fileBuffer: ArrayBuffer, options: {...}, fontBytes: ArrayBuffer }
//    out → { type: 'progress', value, label }
//        | { type: 'done', result: ArrayBuffer, pageCount }
//        | { type: 'error', message }
// ============================================================

importScripts('./vendor/pdf-lib.min.js');
importScripts('./vendor/fontkit.umd.js');
importScripts('./watermarkWrap.js');

const WM_COLORS = {
  gray:  [0.5, 0.5, 0.5],
  red:   [0.8, 0.1, 0.1],
  blue:  [0.1, 0.3, 0.7],
  black: [0.1, 0.1, 0.1],
};

const RASTER_SCALE = 2; // render at 2x for crisper output once placed at target size

function progress(value, label) {
  self.postMessage({ type: 'progress', value, label });
}

// Unicode-codepoint-aware iteration (not UTF-16 code units) — some
// characters this needs to check are outside the BMP and would otherwise
// split into two bogus "characters" via naive charCodeAt/index iteration.
// page.getSize() calls pdf-lib's PDFArray.asRectangle() under the hood,
// which throws PDFArrayIsNotRectangleError for a /MediaBox that isn't
// exactly 4 elements — a realistic risk for a PDF that's been through
// several rounds of merge/edit (same class of bug fixed in
// resizeWorker.js/mangaSplitWorker.js's own _safeCropBox()). Falls back
// to a fixed A4 size rather than failing the whole watermark job for one
// malformed page.
function _safeSize(page) {
  try { return page.getSize(); } catch { return { width: 595.28, height: 841.89 }; }
}

function _uncoveredChars(fkFont, text) {
  const missing = [];
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (!fkFont.hasGlyphForCodePoint(cp)) missing.push(ch);
  }
  return missing;
}

// rotation === 'auto' reproduces the exact old hardcoded behavior (-25° for
// tile/center, 0° for top/bottom) so shipping this doesn't change anyone's
// existing output. Any explicit numeric choice from the UI overrides that
// value uniformly, regardless of position.
function _resolveRotationDeg(rotation, autoDeg) {
  return (rotation !== undefined && rotation !== null && rotation !== 'auto')
    ? Number(rotation) : autoDeg;
}

// pdf-lib's drawText()/drawImage() always append to a page's content stream
// (PDFPage.prototype.getContentStream creates+registers exactly one new
// stream on a page's first draw call, cached for every subsequent draw on
// that same page object — so one watermark loop adds exactly one new
// /Contents entry per page, always at the end, i.e. always painted last =
// always on top). To render "behind" the page's pre-existing content
// instead, move that one new entry from the end to the front of /Contents
// once we're done drawing on this page — the same splice-based reorder
// pdf-lib's own PDFPageLeaf.wrapContentStreams() uses internally, just
// invoked from the outside via the public PDFArray insert/remove API.
function _moveWatermarkBehind(page) {
  const Contents = page.node.Contents();
  if (Contents && Contents.size() > 1) {
    const last = Contents.get(Contents.size() - 1);
    Contents.remove(Contents.size() - 1);
    Contents.insert(0, last);
  }
}

// Renders `text` to a tightly-cropped, transparent-background PNG using the
// browser's own font stack — 'sans-serif' lets the OS substitute whatever
// covers the text's actual script (Noto/Hiragino/Malgun Gothic/etc.), the
// same way a normal web page falls back for a font that doesn't cover some
// character. fontSize is in PDF points; rendered at RASTER_SCALE for
// crispness, with the returned width/height already converted back to
// points so callers never need to know the internal render scale.
function _renderTextToPng(text, fontSize, colorRgb) {
  const px = fontSize * RASTER_SCALE;
  const probe = new OffscreenCanvas(1, 1);
  const pctx  = probe.getContext('2d');
  const fontStyle = `bold ${px}px sans-serif`;
  pctx.font = fontStyle;

  const metrics = pctx.measureText(text);
  const padding = px * 0.15; // guards against clipping tall CJK glyphs / descenders
  const w = Math.max(1, Math.ceil(metrics.width + padding * 2));
  const h = Math.max(1, Math.ceil(
    (metrics.actualBoundingBoxAscent || px * 0.8) +
    (metrics.actualBoundingBoxDescent || px * 0.2) + padding * 2
  ));

  const canvas = new OffscreenCanvas(w, h);
  const ctx    = canvas.getContext('2d');
  // Canvas resets on resize — re-apply style after constructing the real one.
  ctx.font         = fontStyle;
  ctx.fillStyle    = `rgb(${colorRgb.join(',')})`;
  ctx.textAlign    = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, w / 2, h / 2);

  return canvas.convertToBlob({ type: 'image/png' }).then(blob => blob.arrayBuffer()).then(buf => ({
    bytes: new Uint8Array(buf),
    width: w / RASTER_SCALE,
    height: h / RASTER_SCALE,
  }));
}

// A page as the reader sees it. A page with /Rotate is shown turned
// clockwise; the watermark was laid out on the unturned page, so on a page
// turned 180° it came out upside down, on 90°/270° sideways — while the
// preview (pdf.js, turned) showed it upright (zh user, 2026-12-15: "预览时是
// 正常的，为什么下载后文字就是反方向的呢"). Laid out in the seen width and height,
// each point is taken back to the page's own space (at) and every angle
// gets the page's turn added (turn).
function _seenPage(page) {
  const { width, height } = _safeSize(page);
  let turn = 0;
  try { turn = ((page.getRotation().angle % 360) + 360) % 360; } catch { /* no usable /Rotate */ }
  if (turn % 90) turn = 0;
  const side = turn === 90 || turn === 270;
  const at = turn === 90  ? (x, y) => [width - y, x]
           : turn === 180 ? (x, y) => [width - x, height - y]
           : turn === 270 ? (x, y) => [y, height - x]
           : (x, y) => [x, y];
  return { width: side ? height : width, height: side ? width : height, at, turn };
}

// The point a centre/top/bottom watermark is turned about (pt, y up)
function _anchor(position, width, height) {
  return [width / 2, position === 'top' ? height - 50 : position === 'bottom' ? 30 : height / 2];
}

// Vector path — verbatim port of worker.js's handleWatermark() text-drawing
// logic, only the font source changed (embedded Liberation TTF instead of
// StandardFonts.HelveticaBold). Kept in sync manually, same precedent as
// every other dedicated-worker/shared-worker duplication in this codebase
// (worker.js is off-limits, so this can't import from it).
function _drawVectorText(pages, { text, opacity, position, fontSize, font, rgb, degrees, color, rotation, layer }) {
  const [r, g, b] = WM_COLORS[color] || WM_COLORS.gray;
  for (const page of pages) {
    const { width, height, at, turn } = _seenPage(page);
    if (position === 'tile') {
      const tileGapX = width / 2.5, tileGapY = 120;
      const cols = Math.ceil(width / tileGapX) + 2;
      const rows = Math.ceil(height / tileGapY) + 2;
      const rot = degrees(_resolveRotationDeg(rotation, -25) + turn);
      for (let row = -1; row < rows; row++)
        for (let col = -1; col < cols; col++) {
          const [x, y] = at(col * tileGapX + (row % 2) * (tileGapX / 2), row * tileGapY);
          page.drawText(text, { x, y, size: fontSize * 0.7, font,
            color: rgb(r, g, b), opacity, rotate: rot });
        }
    } else {
      // Too long for the page → more lines (watermarkWrap.js); turned about
      // the anchor, line by line, as the preview draws it
      const deg = _resolveRotationDeg(rotation, position === 'center' ? -25 : 0);
      const { maxLineWidth, wrapWatermark, lineBaselines } = self.pdfreeWatermarkWrap;
      const { lines, size } = wrapWatermark(text, str => font.widthOfTextAtSize(str, 1), fontSize, maxLineWidth(width, height, deg));
      const [cx, cy] = _anchor(position, width, height);
      const a = deg * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
      lineBaselines(lines.length, size, position).forEach((ly, i) => {
        const lx = -font.widthOfTextAtSize(lines[i], size) / 2;
        const [x, y] = at(cx + lx * cos - ly * sin, cy + lx * sin + ly * cos);
        page.drawText(lines[i], { x, y, size, font, color: rgb(r, g, b), opacity, rotate: degrees(deg + turn) });
      });
    }
    if (layer === 'behind') _moveWatermarkBehind(page);
  }
}

// Raster fallback — same position/tile geometry and diagonal-rotation
// convention as _drawVectorText above (so switching path for an
// unsupported script doesn't change the watermark's established look),
// adapted for an image instead of text: an image's (x,y) is its bottom-left
// corner, not a text baseline, so center/top/bottom offsets are adjusted
// to keep the image visually centered on the same target point.
async function _drawImageText(pdf, pages, { text, fontSize, rgb255, opacity, position, degrees, rotation, layer }) {
  let tile = null;   // the whole text as one image — only the tile position uses it
  const lineImages = new Map();   // "line|size" → { image, width, height }, shared across pages
  const probe = new OffscreenCanvas(1, 1).getContext('2d');
  probe.font = 'bold 100px sans-serif';
  const measure = str => probe.measureText(str).width / 100;

  for (const page of pages) {
    const { width, height, at, turn } = _seenPage(page);
    if (position === 'tile') {
      if (!tile) {
        const png = await _renderTextToPng(text, fontSize, rgb255);
        tile = { image: await pdf.embedPng(png.bytes), width: png.width, height: png.height };
      }
      const { image: embeddedImage, width: imgW, height: imgH } = tile;
      const gapX = width / 2.5, gapY = 120;
      const cols = Math.ceil(width / gapX) + 2;
      const rows = Math.ceil(height / gapY) + 2;
      // Tiled copies render smaller (0.7x, matching the vector tile's own
      // font-size scale-down) so the pattern reads as a repeat, not a wall.
      const w = imgW * 0.7, h = imgH * 0.7;
      const rot = degrees(_resolveRotationDeg(rotation, -25) + turn);
      for (let row = -1; row < rows; row++)
        for (let col = -1; col < cols; col++) {
          const [x, y] = at(col * gapX + (row % 2) * (gapX / 2) - w / 2, row * gapY - h / 2);
          page.drawImage(embeddedImage, { x, y, width: w, height: h, opacity, rotate: rot });
        }
    } else {
      // Same lines and turn as the vector path; each line an image whose
      // middle sits 0.35 em above its baseline
      const deg = _resolveRotationDeg(rotation, position === 'center' ? -25 : 0);
      const { maxLineWidth, wrapWatermark, lineBaselines } = self.pdfreeWatermarkWrap;
      const { lines, size } = wrapWatermark(text, measure, fontSize, maxLineWidth(width, height, deg));
      const [cx, cy] = _anchor(position, width, height);
      const a = deg * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
      const baselines = lineBaselines(lines.length, size, position);
      for (let i = 0; i < lines.length; i++) {
        const key = `${lines[i]}|${size}`;
        if (!lineImages.has(key)) {
          const png = await _renderTextToPng(lines[i], size, rgb255);
          lineImages.set(key, { image: await pdf.embedPng(png.bytes), width: png.width, height: png.height });
        }
        const { image, width: iw, height: ih } = lineImages.get(key);
        const lx = -iw / 2, ly = baselines[i] + size * 0.35 - ih / 2;
        const [x, y] = at(cx + lx * cos - ly * sin, cy + lx * sin + ly * cos);
        page.drawImage(image, { x, y, width: iw, height: ih, opacity, rotate: degrees(deg + turn) });
      }
    }
    if (layer === 'behind') _moveWatermarkBehind(page);
  }
}

self.onmessage = async (e) => {
  try {
    const { fileBuffer, options, fontBytes } = e.data;
    const { text = 'CONFIDENTIAL', opacity = 0.3, position = 'center',
            fontSize = 40, color = 'gray', rotation = 'auto',
            fromPage = 1, toPage = null, layer = 'front' } = options;

    progress(5, 'Preparing…');
    const fkFont = self.fontkit.create(fontBytes);
    const missing = _uncoveredChars(fkFont, text);

    const { PDFDocument, rgb, degrees } = self.PDFLib;

    progress(10, 'Loading PDF…');
    const pdf = await PDFDocument.load(fileBuffer, { ignoreEncryption: true });
    const pages = pdf.getPages();

    // Same fromIdx/toIdx clamping idiom as worker.js's handlePageNum —
    // toPage === null means "to the last page" (the only behavior that
    // existed before this option was added).
    const fromIdx = Math.max(0, (fromPage || 1) - 1);
    const toIdx = (toPage !== null && toPage !== undefined)
      ? Math.min(toPage - 1, pages.length - 1) : pages.length - 1;
    const targetPages = pages.filter((_, i) => i >= fromIdx && i <= toIdx);

    if (missing.length === 0) {
      pdf.registerFontkit(self.fontkit);
      const font = await pdf.embedFont(fontBytes);
      progress(20, 'Watermarking…');
      _drawVectorText(targetPages, { text, opacity, position, fontSize, font, rgb, degrees, color, rotation, layer });
    } else {
      progress(15, 'Rendering text…');
      const [r, g, b] = (WM_COLORS[color] || WM_COLORS.gray).map(v => Math.round(v * 255));
      progress(30, 'Watermarking…');
      await _drawImageText(pdf, targetPages, { text, fontSize, rgb255: [r, g, b], opacity, position, degrees, rotation, layer });
    }

    progress(92, 'Saving…');
    const bytes = await pdf.save({ useObjectStreams: true, addDefaultPage: false });
    self.postMessage(
      { type: 'done', result: bytes.buffer, pageCount: pages.length },
      [bytes.buffer]
    );
  } catch (err) {
    self.postMessage({ type: 'error', message: err.message });
  }
};
