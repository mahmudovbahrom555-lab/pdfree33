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
//     rendered to a transparent PNG via OffscreenCanvas (the browser's
//     font stack). Both paths share the preview's placement geometry.
//
//  Image/logo watermarks use watermarkImage.js in worker.js.
//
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
importScripts('./watermarkGeometry.js');

const WM_COLORS = {
  gray:  [0.5, 0.5, 0.5],
  red:   [0.8, 0.1, 0.1],
  blue:  [0.1, 0.3, 0.7],
  black: [0.1, 0.1, 0.1],
};

function progress(value, label) {
  self.postMessage({ type: 'progress', value, label });
}

function _uncoveredChars(fkFont, text) {
  const missing = [];
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (!fkFont.hasGlyphForCodePoint(cp)) missing.push(ch);
  }
  return missing;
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

// The PDF writer emits glyph IDs with their nominal advances. Measure the
// actual vector ink at those advances so it fits the same line as the canvas.
function _vectorInk(font, text) {
  const units = font.unitsPerEm;
  let advance = 0;
  let left = Infinity, right = -Infinity, bottom = Infinity, top = -Infinity;
  for (const glyph of font.layout(text).glyphs) {
    const box = glyph.bbox;
    if (box.minX < box.maxX && box.minY < box.maxY) {
      left = Math.min(left, advance + box.minX / units);
      right = Math.max(right, advance + box.maxX / units);
      bottom = Math.min(bottom, box.minY / units);
      top = Math.max(top, box.maxY / units);
    }
    advance += glyph.advanceWidth / units;
  }
  if (!Number.isFinite(left)) return { left: 0, right: advance, bottom: 0, top: 0, width: advance };
  return { left, right, bottom, top, width: advance };
}

function _cachedMeasure(measure) {
  const cache = new Map();
  return text => {
    if (!cache.has(text)) cache.set(text, measure(text));
    return cache.get(text);
  };
}

function _drawVectorText(pages, { text, opacity, position, fontSize, font, fkFont, rgb, degrees, color, rotation, layer }) {
  const { canvasTextMeasure, visiblePage, textLayout } = self.pdfreeWatermarkGeometry;
  const measureVector = _cachedMeasure(str => _vectorInk(fkFont, str));
  const ctx = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(1, 1).getContext('2d') : null;
  const measure = ctx ? _cachedMeasure(canvasTextMeasure(ctx)) : str => {
    const ink = measureVector(str);
    return { ...ink, left: ink.left - ink.width / 2, right: ink.right - ink.width / 2 };
  };
  const [r, g, b] = WM_COLORS[color] || WM_COLORS.gray;
  const fill = rgb(r, g, b);
  for (const page of pages) {
    const { width, height, at, turn } = visiblePage(page);
    const { anchors, size, deg, offset, lines } = textLayout({ width, height, text, fontSize, position, rotation, measure });
    const rotate = degrees(deg + turn);
    for (const { text, ink, baseline } of lines) {
      const vector = measureVector(text);
      // Align the vector's ink with the preview. Fit only if the fonts'
      // outlines differ enough to exceed the preview's available bounds.
      const scale = Math.min(1, (ink.right - ink.left) / (vector.right - vector.left || Infinity),
        (ink.top - ink.bottom) / (vector.top - vector.bottom || Infinity));
      if (scale <= 0) continue;
      const dx = ((ink.left + ink.right) - (vector.left + vector.right) * scale) * size / 2;
      const dy = ((ink.bottom + ink.top) - (vector.bottom + vector.top) * scale) * size / 2;
      const [ox, oy] = offset(dx, baseline + dy);
      for (const anchor of anchors) {
        const [x, y] = at(anchor.x + ox, anchor.y + oy);
        page.drawText(text, { x, y, size: size * scale, font, color: fill, opacity, rotate });
      }
    }
    if (layer === 'behind') _moveWatermarkBehind(page);
  }
}

async function _renderTextToPng(text, ink, colorRgb) {
  const { canvasTextMeasure, MEASURE_SIZE } = self.pdfreeWatermarkGeometry;
  const width = ink.right - ink.left, height = ink.top - ink.bottom;
  // Personalized text can exceed the input field's character limit after
  // substitution. Keep the bitmap bounded even for an unbroken long name.
  const px = Math.min(MEASURE_SIZE * 2, 4096 / Math.max(width, height));
  const canvas = new OffscreenCanvas(
    Math.max(1, Math.ceil(width * px)), Math.max(1, Math.ceil(height * px)),
  );
  const ctx = canvas.getContext('2d');
  canvasTextMeasure(ctx);
  ctx.scale(canvas.width / width / MEASURE_SIZE, canvas.height / height / MEASURE_SIZE);
  ctx.fillStyle = `rgb(${colorRgb.join(',')})`;
  ctx.fillText(text, -ink.left * MEASURE_SIZE, ink.top * MEASURE_SIZE);
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  return new Uint8Array(await blob.arrayBuffer());
}

async function _drawImageText(pdf, pages, { text, fontSize, rgb255, opacity, position, degrees, rotation, layer }) {
  const { canvasTextMeasure, visiblePage, textLayout } = self.pdfreeWatermarkGeometry;
  const measure = _cachedMeasure(canvasTextMeasure(new OffscreenCanvas(1, 1).getContext('2d')));
  const images = new Map();
  for (const page of pages) {
    const { width, height, at, turn } = visiblePage(page);
    const { anchors, size, deg, offset, lines } = textLayout({ width, height, text, fontSize, position, rotation, measure });
    const rotate = degrees(deg + turn);
    for (const { text, ink, baseline } of lines) {
      if (!images.has(text)) images.set(text, await pdf.embedPng(await _renderTextToPng(text, ink, rgb255)));
      const [ox, oy] = offset(ink.left * size, baseline + ink.bottom * size);
      const width = (ink.right - ink.left) * size, height = (ink.top - ink.bottom) * size;
      for (const anchor of anchors) {
        const [x, y] = at(anchor.x + ox, anchor.y + oy);
        page.drawImage(images.get(text), { x, y, width, height, opacity, rotate });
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
      _drawVectorText(targetPages, { text, opacity, position, fontSize, font, fkFont, rgb, degrees, color, rotation, layer });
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
