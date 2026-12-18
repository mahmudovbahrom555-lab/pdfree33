// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// ============================================================
//  watermarkImage.js — Image/logo watermark embedding (pdf-lib)
//
//  Loaded into worker.js via importScripts() — worker.js is a
//  classic (non-module) Web Worker, so this file uses plain
//  top-level function declarations, no import/export (same
//  pattern as pdfEncrypt.js). applyImageWatermark() becomes
//  available on the worker's global scope after importScripts().
//
//  Uses the same visible page and placement as the preview. Logos stay
//  upright in the reader's view.
//
//
//  embedPng/embedJpg is called exactly once per document, not per
//  page — repeating it would balloon the output file size.
// ============================================================

/**
 * Draw an image watermark on every page of a pdf-lib PDFDocument.
 * @param {PDFDocument} pdf
 * @param {PDFPage[]} pages
 * @param {object} opts
 * @param {Uint8Array} opts.bytes  raw image file bytes
 * @param {string} opts.mime       'image/png' | 'image/jpeg'
 * @param {number} [opts.opacity]  0..1
 * @param {number} [opts.size]     logo width as a fraction of page width, e.g. 0.25
 * @param {string} [opts.position] 'center' | 'top' | 'bottom' | 'tile'
 * @param {number} [opts.fromPage] 1-based first page to watermark
 * @param {number} [opts.toPage]   1-based last page to watermark; null/omitted = last page
 * @param {string} [opts.layer]    'front' | 'behind' — behind renders under the page's existing content
 */
async function applyImageWatermark(pdf, pages, opts) {
  const { bytes, mime, opacity = 0.3, size = 0.25, position = 'center',
          fromPage = 1, toPage = null, layer = 'front' } = opts;

  if (mime !== 'image/png' && mime !== 'image/jpeg') {
    throw new Error('Logo watermark supports PNG or JPG images only');
  }

  // Load layout on demand, so the shared worker's other tools do not need it.
  if (!globalThis.pdfreeWatermarkGeometry) importScripts('watermarkGeometry.js');
  const { visiblePage, imageLayout } = globalThis.pdfreeWatermarkGeometry;

  const moveBehind = (page) => {
    const Contents = page.node.Contents();
    if (Contents && Contents.size() > 1) {
      const last = Contents.get(Contents.size() - 1);
      Contents.remove(Contents.size() - 1);
      Contents.insert(0, last);
    }
  };

  // Embed once — pdf-lib dedupes the image resource across all drawImage() calls
  // that reference this same embedded object, so this stays cheap even with tile mode.
  const embeddedImage = mime === 'image/png'
    ? await pdf.embedPng(bytes)
    : await pdf.embedJpg(bytes);

  const aspect = embeddedImage.height / embeddedImage.width;

  const fromIdx = Math.max(0, (fromPage || 1) - 1);
  const toIdx = (toPage !== null && toPage !== undefined)
    ? Math.min(toPage - 1, pages.length - 1) : pages.length - 1;

  for (let i = 0; i < pages.length; i++) {
    if (i < fromIdx || i > toIdx) continue;
    const page = pages[i];
    const { width, height, at, turn } = visiblePage(page);
    const rotate = self.PDFLib.degrees(turn);
    for (const item of imageLayout({ width, height, size, aspect, position })) {
      const [x, y] = at(item.x, item.y);
      page.drawImage(embeddedImage, { x, y, width: item.width, height: item.height, opacity, rotate });
    }
    if (layer === 'behind') moveBehind(page);
  }
}

// Expose globally for importScripts() in worker.js
if (typeof self !== 'undefined') self.applyImageWatermark = applyImageWatermark;
