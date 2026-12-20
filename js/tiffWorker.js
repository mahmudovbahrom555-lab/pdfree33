// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// ============================================================
//  tiffWorker.js — TIFF → PDF without re-encoding where PDF allows it
//
//  Chrome, Edge and Firefox can't decode TIFF (Safari only), and a
//  scanner's or fax's TIFF often holds many pages — "TIF转PDF" was a real
//  on-site search that found nothing (2026-10). Decoding every page and
//  re-encoding it as JPEG made a black-and-white fax page ~13× bigger and
//  blurry (113 KB of G4 → 1.5 MB of JPEG, A4 at 300 dpi), so each page
//  goes into the PDF the way libtiff's tiff2pdf and img2pdf do it:
//
//    - single-strip CCITT G4: its bytes as they are (CCITTFaxDecode)
//    - single-strip JPEG: its bytes as they are (DCTDecode), shared
//      JPEGTables spliced in after SOI — no second compression
//    - anything else is decoded (UTIF.js) and stored losslessly — 1-bit
//      Flate for black-and-white, 8-bit Flate for grey/colour — or as
//      JPEG when "compress" is on, the same choice Images → PDF offers
//
//  Page size comes from the file's own resolution, X and Y separately
//  (a fax at 204 × 98 dpi is an A4 page, not a squashed one); the
//  Orientation tag is applied by the PDF placement, never to the pixels.
//  A4 / Letter / Fit and orientation follow js/worker.js's handleJpg2Pdf
//  placement exactly (worker.js is off-limits, so mirrored, not shared —
//  tests/e2e/jpg2pdf-tiff.e2e.mjs compares the two).
//
//  In:  { type: 'preview', buffer }            → { page: Blob (PNG) | null }
//       { type: 'pdf', files: ArrayBuffer[], options }
//                                              → progress…, { pdfs: [ArrayBuffer|null], pageCount, skipped }
//       { type: 'merge', pdfs: ArrayBuffer[] }  → { pdfs: [ArrayBuffer], pageCount }
//       a failure                              → { type: 'error', error }
// ============================================================

importScripts('./vendor/pako_inflate.min.js', './vendor/UTIF.js', './tiffRaster.js', './vendor/pdf-lib.min.js');

const { PDFDocument, PDFName, pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject } = PDFLib;

// same numbers as js/worker.js
const PAGE_SIZES = { a4: [595.28, 841.89], letter: [612, 792] };
const MAX_PT = 14400;                       // largest page a PDF reader accepts

const { tag, pagesOf, withTables, rgbaOf, orientMatrix } = self.pdfreeTiffRaster;

// physical size in points: X and Y resolution apply separately (fax 204 × 98)
function physicalSize(ifd) {
  const w = tag(ifd, 256), h = tag(ifd, 257);
  const unit = tag(ifd, 296) ?? 2;                  // 1 none, 2 inch, 3 cm
  const ok = r => Number.isFinite(r) && r >= 1 && r <= 10000;
  let xr = tag(ifd, 282), yr = tag(ifd, 283);
  if (unit === 3) { xr *= 2.54; yr *= 2.54; }
  if (unit === 1 || (!ok(xr) && !ok(yr))) return [w, h];   // no resolution: 1 px = 1 pt, as for a JPG
  if (!ok(xr)) xr = yr;
  if (!ok(yr)) yr = xr;
  let pw = w * 72 / xr, ph = h * 72 / yr;
  const s = Math.min(1, MAX_PT / Math.max(pw, ph));
  return [pw * s, ph * s];
}

// ── the image XObject for one page ──────────────────────────────────────
function stripBytes(buffer, ifd) {
  const offs = ifd.t273, cnts = ifd.t279;
  if (!offs || !cnts || offs.length !== 1 || ifd.t322) return null;   // tiled or multi-strip
  return new Uint8Array(buffer, offs[0], cnts[0]).slice();
}
const REV = new Uint8Array(256).map((_, i) => { let r = 0; for (let b = 0; b < 8; b++) if (i & (1 << b)) r |= 0x80 >> b; return r; });

function passthroughCcitt(buffer, ifd) {
  if (tag(ifd, 259) !== 4 || (tag(ifd, 258) ?? 1) !== 1 || (tag(ifd, 277) ?? 1) !== 1) return null;
  const photo = tag(ifd, 262);
  if (photo !== 0 && photo !== 1) return null;
  if ((tag(ifd, 293) || 0) & 2) return null;        // uncompressed mode inside G4: decode instead
  const bytes = stripBytes(buffer, ifd);
  if (!bytes) return null;
  if (tag(ifd, 266) === 2) for (let i = 0; i < bytes.length; i++) bytes[i] = REV[bytes[i]];
  const w = tag(ifd, 256), h = tag(ifd, 257);
  // PDF's decoder gives black runs as 0 (BlackIs1 false); a BlackIsZero TIFF
  // stored its picture with the colours the other way round — checked
  // pixel for pixel against libtiff in MuPDF, poppler and PDFium.
  return {
    bytes, dict: {
      Width: w, Height: h, BitsPerComponent: 1, ColorSpace: 'DeviceGray', Filter: 'CCITTFaxDecode',
      DecodeParms: { K: -1, Columns: w, Rows: h }, ...(photo === 1 ? { Decode: [1, 0] } : {}),
    },
  };
}

function passthroughJpeg(buffer, ifd) {
  if (tag(ifd, 259) !== 7 || (tag(ifd, 258) ?? 8) !== 8) return null;
  const spp = tag(ifd, 277) ?? 1, photo = tag(ifd, 262);
  const gray = spp === 1 && (photo === 1 || photo === 0);
  const rgb = spp === 3 && (photo === 6 || photo === 2) && (tag(ifd, 284) ?? 1) === 1;
  if (!gray && !rgb) return null;                    // CMYK, alpha, planar: decode instead
  const strip = stripBytes(buffer, ifd);
  if (!strip || strip[0] !== 0xFF || strip[1] !== 0xD8) return null;
  const bytes = withTables(strip, ifd);
  return {
    bytes, dict: {
      Width: tag(ifd, 256), Height: tag(ifd, 257), BitsPerComponent: 8,
      ColorSpace: gray ? 'DeviceGray' : 'DeviceRGB', Filter: 'DCTDecode',
      // RGB-coded JPEG (Photometric 2) carries no YCbCr transform
      ...(rgb && photo === 2 ? { DecodeParms: { ColorTransform: 0 } } : {}),
      ...(gray && photo === 0 ? { Decode: [1, 0] } : {}),
    },
  };
}

// anything else: decode, then lossless Flate (or JPEG when compressing grey/colour)
async function decoded(buffer, ifd, ifds, { compress, quality }) {
  const rgba = await rgbaOf(buffer, ifd, ifds);
  const w = tag(ifd, 256), h = tag(ifd, 257);
  const n = w * h;
  let bilevel = true, gray = true;
  for (let i = 0; i < n; i++) {
    const o = i * 4, a = rgba[o + 3];
    if (a < 255) {                                    // transparency: onto white paper
      for (let k = 0; k < 3; k++) rgba[o + k] = Math.round(rgba[o + k] * a / 255 + 255 - a);
      rgba[o + 3] = 255;
    }
    const r = rgba[o], g = rgba[o + 1], b = rgba[o + 2];
    if (r !== g || g !== b) { gray = false; bilevel = false; } else if (r !== 0 && r !== 255) bilevel = false;
  }
  if (bilevel) {
    const rowB = Math.ceil(w / 8), out = new Uint8Array(rowB * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (rgba[(y * w + x) * 4]) out[y * rowB + (x >> 3)] |= 0x80 >> (x & 7);
    return { bytes: out, flate: true, dict: { Width: w, Height: h, BitsPerComponent: 1, ColorSpace: 'DeviceGray' } };
  }
  if (compress) {
    const c = new OffscreenCanvas(w, h);
    c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, n * 4), w, h), 0, 0);
    const blob = await c.convertToBlob({ type: 'image/jpeg', quality });
    return { bytes: new Uint8Array(await blob.arrayBuffer()), dict: { Width: w, Height: h, BitsPerComponent: 8, ColorSpace: 'DeviceRGB', Filter: 'DCTDecode' } };
  }
  const ch = gray ? 1 : 3, out = new Uint8Array(n * ch);
  for (let i = 0; i < n; i++) for (let k = 0; k < ch; k++) out[i * ch + k] = rgba[i * 4 + k];
  return { bytes: out, flate: true, dict: { Width: w, Height: h, BitsPerComponent: 8, ColorSpace: gray ? 'DeviceGray' : 'DeviceRGB' } };
}

function toPdfObj(doc, v) {
  if (typeof v === 'string') return PDFName.of(v);
  if (Array.isArray(v) || typeof v === 'number') return doc.context.obj(v);
  return doc.context.obj(Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toPdfObj(doc, x)])));
}

async function addPage(doc, buffer, ifd, ifds, options) {
  const { pageSize = 'auto', orientation = 'auto', compress = true, quality = 0.82 } = options;
  const img = passthroughCcitt(buffer, ifd) || passthroughJpeg(buffer, ifd) || await decoded(buffer, ifd, ifds, { compress, quality });
  const o = tag(ifd, 274) ?? 1;
  let [imgW, imgH] = physicalSize(ifd);
  if (o >= 5) [imgW, imgH] = [imgH, imgW];           // a quarter turn: the page is the other way round

  // js/worker.js handleJpg2Pdf, steps 7–8, with the physical size in place of pixels
  let pageW, pageH;
  if (pageSize === 'auto') [pageW, pageH] = [imgW, imgH];
  else if (pageSize === 'fit') [pageW, pageH] = PAGE_SIZES.a4;
  else [pageW, pageH] = PAGE_SIZES[pageSize] || PAGE_SIZES.a4;
  if ((orientation === 'landscape' && pageW < pageH) || (orientation === 'portrait' && pageW > pageH)
      || (orientation === 'auto' && imgW > imgH && pageW < pageH)) [pageW, pageH] = [pageH, pageW];
  let drawW = pageW, drawH = pageH, drawX = 0, drawY = 0;
  if (pageSize === 'fit' || pageSize === 'a4' || pageSize === 'letter') {
    const s = Math.min(pageW / imgW, pageH / imgH);
    drawW = imgW * s; drawH = imgH * s; drawX = (pageW - drawW) / 2; drawY = (pageH - drawH) / 2;
  }

  const page = doc.addPage([pageW, pageH]);
  const dict = toPdfObj(doc, { Type: 'XObject', Subtype: 'Image', ...img.dict });
  const stream = img.flate ? doc.context.flateStream(img.bytes, {}) : doc.context.stream(img.bytes, {});
  for (const [k, v] of dict.entries()) stream.dict.set(k, v);
  const name = page.node.newXObject('Im', doc.context.register(stream));
  const [a, b, c, d, e, f] = orientMatrix(o, drawW, drawH);
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(a, b, c, d, e + drawX, f + drawY), drawObject(name), popGraphicsState());
}

async function toPdf(files, options) {
  const all = files.map(buffer => { try { return { buffer, ...pagesOf(buffer) }; } catch { return { buffer, ifds: [], pages: [] }; } });
  const total = all.reduce((s, f) => s + f.pages.length, 0);
  const skipped = [], doc = await PDFDocument.create();
  let done = 0, pageCount = 0;
  for (let i = 0; i < all.length; i++) {
    const { buffer, ifds, pages } = all[i];
    let added = 0;
    for (const ifd of pages) {
      try { await addPage(doc, buffer, ifd, ifds, options); added++; } catch { /* counted below */ }
      self.postMessage({ type: 'progress', done: ++done, total });
    }
    if (added < pages.length || !pages.length) skipped.push(i + 1);
    pageCount += added;
  }
  return { pdfs: [pageCount ? (await doc.save({ useObjectStreams: true })).buffer : null], pageCount, skipped };
}

// the parts of a mixed job, in order — copyPages keeps their image streams as they are
async function merge(pdfs) {
  const out = await PDFDocument.create();
  for (const bytes of pdfs) {
    const src = await PDFDocument.load(bytes);
    for (const p of await out.copyPages(src, src.getPageIndices())) out.addPage(p);
  }
  return { pdfs: [(await out.save({ useObjectStreams: true })).buffer], pageCount: out.getPageCount() };
}

// a thumbnail: the first page decoded, as PNG
async function preview(buffer) {
  const { ifds, pages } = pagesOf(buffer);
  const ifd = pages[0];
  if (!ifd) return null;
  const w = tag(ifd, 256), h = tag(ifd, 257), rgba = await rgbaOf(buffer, ifd, ifds);
  const c = new OffscreenCanvas(w, h);
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, w * h * 4), w, h), 0, 0);
  return c.convertToBlob({ type: 'image/png' });
}

self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === 'preview') { self.postMessage({ page: await preview(m.buffer) }); return; }
    const res = m.type === 'merge' ? await merge(m.pdfs) : await toPdf(m.files, m.options || {});
    self.postMessage({ type: 'done', ...res }, res.pdfs.filter(Boolean));
  } catch (err) {
    self.postMessage({ type: 'error', error: String(err && err.message || err) });
  }
};
