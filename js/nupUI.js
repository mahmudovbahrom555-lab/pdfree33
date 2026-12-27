// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// ============================================================
//  nupUI.js — Pages per Sheet (N-up): options and a live preview
//
//  Three modes over one engine (js/nupLayout.js):
//    pages    — 2/4/6/9/16 pages per sheet, filling the cell
//    invoices — 2 or 4 documents to an A4 sheet at their real size, an
//               optional binding margin (发票合并打印: e-invoices printed
//               for expense reports)
//    booklet  — pages imposed for printing double-sided and folding in the
//               middle (Search Miss: "Booklet", "Make into a book")
//  Several PDFs make one stack, in list order (multiFile).
//
//  The preview uses the worker’s layout and renders thumbnails on demand.
// ============================================================

import { id, esc, isMergeImage } from './utils.js';
import { isHeicFile, decodeHeicToJpegBlob } from './heicDecode.js';
import { showToast }        from './ui.js';
import { wasRejectedAsNotPdf } from './files.js';
import { chipGroup, checkbox, group, loadingRow, infoBanner } from './uiComponents.js';
import { loadPdfLib }       from './lazyLibs.js';
import { loadPdfJs }        from './pdf2jpgUI.js';
import { getDocumentFromFile } from './pdfRange.js';
import { preprocessPdfBuffer } from './decryptPdf.js';
import { t }                from './i18n.js';
import { getLang }          from './config.js';
import { trackToolNotice }  from './analytics.js';
import { isOfdFile, ofdResultOf, ofdIssueMessage } from './ofdRender.js';
import './nupLayout.js';

const MM = 2.83465;
const PRESETS = {
  pages:    { margin: 18, gutter: 8,  maxScale: Infinity, counts: [2, 4, 6, 9, 16] },
  // real size (never enlarged), as an expense report wants them
  invoices: { margin: 14, gutter: 10, maxScale: 1,        counts: [2, 4] },
  // pages meet at the fold, no gutter; per sheet is always 2 + 2
  booklet:  { margin: 18, gutter: 0,  maxScale: Infinity, counts: [] },
  // as many as fit, any sizes, cut apart like glass (nupLayout.pack)
  pack:     { margin: 14, gutter: 10, maxScale: 1,        counts: [] },
};
// A photo has no size on paper: its shorter side is taken as a receipt's
// width — 80 mm, the common till roll (hypothesis; the chips change it)
const PHOTO_WIDTHS_MM = [58, 80, 105];
const BINDING_PT = 30 * MM;   // the usual 30 mm left strip for punching/gluing

let _mode = 'pages', _perSheet = 2, _paper = 'a4', _orientation = 'auto', _order = 'row';
let _rtl = false, _border = false, _binding = false, _cut = true, _keepOrder = false, _photoMm = 80, _numbers = false;
let _pages = [];        // [{ width, height, rotate }] of every selected file's pages
let _refs = [];         // [{ file, index, image }] — where each of _pages comes from
let _crops = new Map();  // page → the part printed on it, PDF units ("fit as many")
let _measuring = null;   // the running crop measurement
let _bufs = [];         // each file's bytes, for the preview's thumbnails
let _thumbs = new Map(); // page → data URL of its thumbnail
const MAX_CACHED_THUMBNAILS = 32;
const THUMBNAIL_PIXELS = 1200;
let _drawing = false;
let _sheetIndex = 0;
let _zoomed = false;
let _ofdIssues = [];
const ofdNotice = () => _ofdIssues.length
  ? `<div id="nupOfdNotice">${_ofdIssues.map(issue => infoBanner(esc(issue), 'warn')).join('')}</div>`
  : '';
let _signed = false;     // a file is digitally signed (nup_signed_note)
let _gen = 0;

export function getNupParams() {
  const p = PRESETS[_mode];
  return {
    perSheet: _perSheet, paper: _paper, orientation: _orientation, order: _order, rtl: _rtl,
    margin: p.margin, gutter: p.gutter, maxScale: p.maxScale, border: _border,
    // cut lines only where pieces are cut apart (on by default there)
    cutLines: (_mode === 'invoices' || _mode === 'pack') && _cut,
    // 编号: each invoice numbered beside it, to match the expense report
    numbers: _mode === 'invoices' && _numbers,
    marginLeft: _mode === 'invoices' && _binding ? p.margin + BINDING_PT : p.margin,
    booklet: _mode === 'booklet', mode: _mode,
    ...(_mode === 'pack' ? {
      pack: true, keepOrder: _keepOrder, orientation: _orientation === 'landscape' ? 'landscape' : 'portrait',
      crops: _pages.map((_, i) => _crops.get(i)?.pdf || null),   // the box in PDF units, as the worker cuts it
      // a photo's page is its pixels as points; its shorter side becomes the receipt's width
      scales: _pages.map((pg, i) => (_refs[i]?.image ? (_photoMm * MM) / Math.min(pg.width, pg.height) : 1)),
    } : {}),
  };
}

// Pages per Sheet takes photos too ("fit as many": receipts photographed next
// to e-invoices); each becomes one PDF page at run time (processor.js, the
// same conversion as Merge's)
export function isNupImage(file) { return isMergeImage(file); }

export async function initNupOptions(files) {
  const container = id('nupOptions');
  if (!container) return;
  const gen = ++_gen;
  container.innerHTML = loadingRow(t('rsz_loading'));
  container.style.display = 'block';
  if (_pages.length === 0) {
    // Right-to-left scripts read their pages right to left too
    _rtl = ['ar', 'fa', 'he', 'ur'].includes(getLang());
    // The Chinese page is the e-invoice page (发票合并打印): people come to it
    // to put invoices two to an A4 at their real size — that mode first
    if (getLang() === 'zh-CN') _mode = 'invoices';
    _applyLinkParams();
  }

  const pages = [], refs = [], bufs = [], ofdIssues = [];
  try {
    await loadPdfLib();
    const { PDFDocument } = window.PDFLib;
    for (const [f, file] of files.entries()) {
      if (isNupImage(file)) {
        // a photo: its size in pixels, as Images → PDF lays it on its page
        const bitmap = await _imageBitmap(file);
        bufs.push(bitmap);
        if (gen !== _gen) return;
        pages.push({ width: bitmap ? bitmap.width : 1000, height: bitmap ? bitmap.height : 1000, rotate: 0 });
        refs.push({ file: f, index: 0, image: true });
        continue;
      }
      const ofd = isOfdFile(file);
      const converted = ofd ? await ofdResultOf(file) : null;
      if (gen !== _gen) return;
      if (ofd) {
        const issue = ofdIssueMessage(file, converted);
        if (issue) ofdIssues.push(issue);
        if (!converted) { bufs.push(null); continue; }
      }
      // Use decrypted bytes for owner-password PDFs.
      const buf = converted ? converted.pdf.slice(0)
        : file._decryptedBuffer ? file._decryptedBuffer.slice(0) : await preprocessPdfBuffer(await file.arrayBuffer());
      // A PDF the add-time check found not encrypted is kept as the file
      // itself, its previews read in pieces (pdfRange.js) — a copy of every
      // file's bytes stayed here while the page was open (2026-12-27). Anything
      // else keeps a copy of its bytes, as before.
      if (!converted && !file._decryptedBuffer) await file._encryptionCheck?.catch(() => {});
      if (gen !== _gen) return;
      const inPieces = !converted && !file._decryptedBuffer && file._pdfMeta?.mayBeEncrypted === false;
      bufs.push(inPieces ? file : buf.slice(0));   // pdf-lib keeps its own; pdf.js may detach what it is given
      const doc = await PDFDocument.load(buf, { ignoreEncryption: true });
      if (gen !== _gen) return;
      doc.getPages().forEach((page, index) => {
        let box;
        try { box = page.getCropBox(); } catch { box = { width: 595.28, height: 841.89 }; }
        pages.push({ width: box.width, height: box.height, rotate: page.getRotation().angle || 0 });
        refs.push({ file: f, index });
      });
    }
    if (gen !== _gen) return;
    _ofdIssues = ofdIssues;
    if (!pages.length && !ofdIssues.length) { showToast(t('no_pages_pdf')); container.style.display = 'none'; return; }
    _bufs.forEach(buf => buf?.close?.());
    _pages = pages; _refs = refs; _bufs = bufs; _thumbs = new Map(); _drawing = false;
    _sheetIndex = 0; _zoomed = false; _crops = new Map(); _measuring = null;
    _signed = files.some(f => f._signed);
    _render(container);
    // the signature check runs while files are added (files.js): say so once it's known
    Promise.all(files.map(f => f._signatureCheck)).then(() => {
      if (gen !== _gen || _signed === files.some(f => f._signed)) return;
      _signed = !_signed;
      _render(container);
    }).catch(() => {});
  } catch {
    if (gen !== _gen) return;
    container.style.display = 'none';
    if (await wasRejectedAsNotPdf(files)) return;   // already told: not a PDF
    showToast(t('err_encrypted_pdf'), 6000);         // damaged — never the parser's raw text
  } finally {
    if (bufs !== _bufs) bufs.forEach(buf => buf?.close?.());
  }
}

// A file's pdf.js document for the previews: the file read in pieces, or a
// copy of its bytes (pdf.js may detach what it is given)
function _previewDoc(i) {
  const opts = { isEvalSupported: false, disableJavaScript: true, verbosity: 0 };
  const src = _bufs[i];
  return src instanceof Blob ? getDocumentFromFile(src, opts)
    : window.pdfjsLib.getDocument({ ...opts, data: new Uint8Array(src.slice(0)) });
}

// Split Manga's "next step" opens this tool as a booklet, bound the way the
// manga reads: ?mode=booklet&rtl=1. Read once, then dropped from the URL so
// a reload or the next file starts from the defaults again.
function _applyLinkParams() {
  const q = new URLSearchParams(location.search);
  if (!q.has('mode') && !q.has('rtl')) return;
  if (PRESETS[q.get('mode')]) _mode = q.get('mode');
  if (q.has('rtl')) _rtl = q.get('rtl') === '1';
  history.replaceState(history.state, '', location.pathname + location.hash);
}

export function hideNupOptions() {
  _gen++;
  const container = id('nupOptions');
  if (container) { container.style.display = 'none'; container.innerHTML = ''; }
  _bufs.forEach(buf => buf?.close?.());
  _pages = []; _refs = []; _bufs = []; _thumbs = new Map(); _drawing = false;
  _sheetIndex = 0; _zoomed = false; _ofdIssues = []; _crops = new Map(); _measuring = null;
  _mode = 'pages'; _perSheet = 2; _paper = 'a4'; _orientation = 'auto'; _order = 'row';
  _border = false; _binding = false; _cut = true; _keepOrder = false; _photoMm = 80; _numbers = false;
}

function _render(container) {
  const counts = PRESETS[_mode].counts;
  const booklet = _mode === 'booklet', packing = _mode === 'pack';
  const photos = _refs.some(r => r.image);
  if (counts.length && !counts.includes(_perSheet)) _perSheet = counts[0];
  container.innerHTML = `
    ${ofdNotice()}
    ${group(t('nup_mode'), chipGroup('nupMode', [
      { value: 'pages', label: t('nup_mode_pages') },
      { value: 'invoices', label: t('nup_mode_invoices') },
      { value: 'pack', label: t('nup_mode_pack') },
      { value: 'booklet', label: t('nup_mode_booklet') },
    ], _mode, t('nup_mode')))}
    ${_mode === 'invoices' ? infoBanner(t('nup_invoice_hint')) : ''}
    ${packing ? infoBanner(t('nup_pack_hint')) : ''}
    ${_signed ? infoBanner(`✍ ${t('nup_signed_note')}`) : ''}
    ${booklet ? infoBanner(t('nup_booklet_hint')) : ''}
    ${counts.length ? group(t('nup_per_sheet'), chipGroup('nupPerSheet', counts.map(n => ({ value: String(n), label: String(n) })), String(_perSheet), t('nup_per_sheet'))) : ''}
    ${group(t('rsz_paper_size'), chipGroup('nupPaper', [
      { value: 'a4', label: 'A4' }, { value: 'a3', label: 'A3' }, { value: 'letter', label: 'Letter' },
    ], _paper, t('rsz_paper_size')))}
    ${booklet ? '' : group(t('rsz_orientation'), chipGroup('nupOrientation', [
      ...(packing ? [] : [{ value: 'auto', label: t('j2p_orient_auto') }]),
      { value: 'portrait', label: t('j2p_orient_portrait') },
      { value: 'landscape', label: t('j2p_orient_landscape') },
    ], packing && _orientation === 'auto' ? 'portrait' : _orientation, t('rsz_orientation')))}
    ${booklet || packing ? '' : group(t('nup_order'), chipGroup('nupOrder', [
      { value: 'row', label: t('nup_order_row') },
      { value: 'column', label: t('nup_order_column') },
    ], _order, t('nup_order')))}
    ${packing && photos ? group(t('nup_photo_width'), chipGroup('nupPhotoMm', PHOTO_WIDTHS_MM.map(mm => ({ value: String(mm), label: `${mm} mm` })), String(_photoMm), t('nup_photo_width'))) : ''}
    ${packing ? checkbox({ id: 'nupKeepOrder', checked: _keepOrder, title: t('nup_keep_order'), subtitle: t('nup_keep_order_sub') }) : ''}
    ${packing ? '' : checkbox({ id: 'nupRtl', checked: _rtl, title: t('nup_rtl'), subtitle: t(booklet ? 'nup_booklet_rtl_sub' : 'nup_rtl_sub') })}
    ${packing ? '' : checkbox({ id: 'nupBorder', checked: _border, title: t('nup_border') })}
    ${_mode === 'invoices' || packing ? checkbox({ id: 'nupCut', checked: _cut, title: t('nup_cut'), subtitle: t('nup_cut_sub') }) : ''}
    ${_mode === 'invoices' ? checkbox({ id: 'nupBinding', checked: _binding, title: t('nup_binding'), subtitle: t('nup_binding_sub') }) : ''}
    ${_mode === 'invoices' ? checkbox({ id: 'nupNumbers', checked: _numbers, title: t('nup_numbers'), subtitle: t('nup_numbers_sub') }) : ''}
    <div id="nupPreview" class="nup-preview"></div>
    ${infoBanner(t('rsz_banner'))}`;

  container.querySelectorAll('input[type=radio]').forEach(input => input.addEventListener('change', () => {
    const v = input.value;
    if (input.name === 'nupMode') {
      _mode = v;
      _sheetIndex = 0;
      _perSheet = PRESETS[v].counts[0] ?? _perSheet;
      // a booklet is always side by side on its sheet
      if (v === 'booklet') _orientation = 'auto';
      _border = false;
      _render(container);
      return;
    }
    if (input.name === 'nupPerSheet') _perSheet = Number(v);
    else if (input.name === 'nupPaper') _paper = v;
    else if (input.name === 'nupOrientation') _orientation = v;
    else if (input.name === 'nupOrder') _order = v;
    else if (input.name === 'nupPhotoMm') _photoMm = Number(v);
    container.querySelectorAll(`label[data-name="${input.name}"]`).forEach(l =>
      l.classList.toggle('j2p-chip--active', l.dataset.value === v));
    _renderPreview();
  }));
  for (const [elId, set] of [
    ['nupRtl', v => { _rtl = v; }], ['nupBorder', v => { _border = v; }], ['nupBinding', v => { _binding = v; }],
    ['nupCut', v => { _cut = v; }], ['nupKeepOrder', v => { _keepOrder = v; }], ['nupNumbers', v => { _numbers = v; }],
  ]) {
    id(elId)?.addEventListener('change', e => { set(e.target.checked); _renderPreview(); });
  }
  if (packing) _measureCrops();
  _renderPreview();
}

// Booklets show the front and back of the selected physical sheet.
function _renderPreview() {
  const el = id('nupPreview');
  if (!el || !_pages.length) return;
  const params = getNupParams();
  let layout;
  try {
    layout = params.pack ? self.NupLayout.packLayout(_packPages(params), params) : self.NupLayout.layout(_pages, params);
  } catch {
    el.textContent = t('nup_preview_failed');
    return;
  }
  const booklet = _mode === 'booklet';
  const sidesPerSheet = booklet ? 2 : 1;
  const total = layout.sheets.length / sidesPerSheet;
  _sheetIndex = Math.max(0, Math.min(_sheetIndex, total - 1));
  const first = _sheetIndex * sidesPerSheet;
  const selected = layout.sheets.slice(first, first + sidesPerSheet);
  const shown = [...new Set(selected.flat().map(({ page }) => page))];
  // Keep active pages, even when a tightly packed sheet has many pieces.
  const active = new Set(shown);
  for (const page of _thumbs.keys()) {
    if (_thumbs.size <= MAX_CACHED_THUMBNAILS + active.size) break;
    if (!active.has(page)) _thumbs.delete(page);
  }
  for (const page of shown) {
    if (!_thumbs.has(page)) continue;
    const cached = _thumbs.get(page);
    _thumbs.delete(page);
    _thumbs.set(page, cached);
  }

  const maxSize = _zoomed ? 960 : booklet ? 160 : _mode === 'invoices' || params.pack ? 300 : 220;
  const scale = maxSize / Math.max(layout.width, layout.height);
  const w = layout.width * scale, h = layout.height * scale;
  const sheets = selected.map((sheet, offset) => {
    const cuts = params.cutLines ? (params.pack ? layout.sheetCuts[first + offset] : layout.cuts) : [];
    return _sheetSvg(sheet, w, h, scale, cuts);
  }).join('');
  const summary = t(booklet ? 'nup_booklet_summary' : 'nup_summary', { pages: _pages.length, sheets: total });
  const position = t('nup_sheet_position', { sheet: _sheetIndex + 1, total });
  const failed = shown.filter(page => _thumbs.get(page) === null);
  if (!id('nupSheets')) {
    el.innerHTML = `
      <div class="nup-preview-controls">
        <button type="button" id="nupPrev">${t('nup_prev_sheet')}</button>
        <span id="nupSheetPosition" role="status"></span>
        <button type="button" id="nupNext">${t('nup_next_sheet')}</button>
        <button type="button" id="nupZoom">${t('nup_zoom')}</button>
      </div>
      <div id="nupSheets" class="nup-sheet"></div>
      <div id="nupThumbnailError" hidden>
        <span id="nupFailedPages" role="status"></span>
        <button type="button" id="nupRetry">${t('nup_retry_preview')}</button>
      </div>
      <div id="nupSummary" style="font-size:13px;color:var(--text2);"></div>`;
    id('nupPrev').onclick = () => { _sheetIndex--; _renderPreview(); };
    id('nupNext').onclick = () => { _sheetIndex++; _renderPreview(); };
    id('nupZoom').onclick = () => { _zoomed = !_zoomed; _renderPreview(); };
  }

  const prev = id('nupPrev'), next = id('nupNext'), zoom = id('nupZoom');
  const positionLabel = id('nupSheetPosition');
  prev.disabled = _sheetIndex === 0;
  next.disabled = _sheetIndex + 1 === total;
  zoom.setAttribute('aria-pressed', String(_zoomed));
  if (positionLabel.textContent !== position) positionLabel.textContent = position;
  const sheetView = id('nupSheets');
  sheetView.classList.toggle('nup-sheet--zoomed', _zoomed);
  if (_zoomed) sheetView.tabIndex = 0;
  else sheetView.removeAttribute('tabindex');
  sheetView.innerHTML = sheets;
  id('nupThumbnailError').hidden = !failed.length;
  id('nupFailedPages').textContent = failed.length
    ? t('nup_preview_failed_pages', { pages: failed.map(p => p + 1).join(', ') })
    : '';
  id('nupSummary').textContent = summary;
  id('nupRetry').onclick = () => {
    failed.forEach(page => _thumbs.delete(page));
    zoom.focus({ preventScroll: true });
    _renderPreview();
  };
  const adjacent = layout.sheets.slice(first + sidesPerSheet, first + 2 * sidesPerSheet);
  const candidates = shown.some(page => !_thumbs.has(page)) ? shown
    : [...new Set(adjacent.flat().map(({ page }) => page))];
  _drawThumbs(candidates.filter(page => !_thumbs.has(page)).slice(0, 16));
}

// A single batch keeps document and canvas memory bounded during rapid navigation.
async function _drawThumbs(pages) {
  if (_drawing || !pages.length) return;
  _drawing = true;
  const gen = _gen;
  const docs = new Map();
  try {
    await loadPdfJs();
    for (const p of pages) {
      if (gen !== _gen) return;
      const { file, index, image } = _refs[p];
      let thumbnail = null;
      try {
        if (image) {
          if (_bufs[file]) thumbnail = _bitmapUrl(_bufs[file], THUMBNAIL_PIXELS);
        } else {
          if (!docs.has(file)) {
            docs.set(file, _previewDoc(file));
          }
          const page = await (await docs.get(file).promise).getPage(index + 1);
          const base = page.getViewport({ scale: 1 });
          const viewport = page.getViewport({ scale: Math.min(4, THUMBNAIL_PIXELS / Math.max(base.width, base.height)) });
          const canvas = document.createElement('canvas');
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          await page.render({ canvasContext: canvas.getContext('2d'), viewport, annotationMode: window.pdfjsLib.AnnotationMode?.ENABLE }).promise;
          thumbnail = canvas.toDataURL('image/jpeg', 0.9);
        }
      } catch { /* null is shown as a retryable preview failure */ }
      if (gen !== _gen) return;
      _thumbs.set(p, thumbnail);
    }
  } catch {
    if (gen === _gen) pages.forEach(page => _thumbs.set(page, null));
  } finally {
    await Promise.allSettled([...docs.values()].map(task => task.destroy()));
    if (gen === _gen) {
      _drawing = false;
      _renderPreview();
    }
  }
}

// The pages as "fit as many" lays them: cut down to their printed part and at
// their real size — the same numbers the worker is given (getNupParams).
function _packPages(params) {
  return _pages.map((pg, i) => {
    const c = _crops.get(i);
    const [w, h] = c ? [c.pdf.width, c.pdf.height] : [pg.width, pg.height];
    return { width: w, height: h, rotate: pg.rotate, scale: params.scales[i] };
  });
}

// A thumbnail in its box: the printed part only (a crop, as fractions of the
// shown page) and turned a quarter when the packing turned the piece.
let _clipSeq = 0;
function _thumbSvg(url, page, turned, x, y, bw, bh) {
  const c = _mode === 'pack' ? _crops.get(page)?.shown : null;
  if (!c && !turned) {
    return `<image href="${url}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" preserveAspectRatio="xMidYMid meet"/>`;
  }
  const [fx0, fy0, fx1, fy1] = c || [0, 0, 1, 1];
  const [iw, ih] = turned ? [bh, bw] : [bw, bh];          // the piece before turning
  const fullW = iw / (fx1 - fx0), fullH = ih / (fy1 - fy0);
  const clip = `nupclip${++_clipSeq}`;
  const at = turned ? `translate(${(x + bw).toFixed(1)} ${y.toFixed(1)}) rotate(90)` : `translate(${x.toFixed(1)} ${y.toFixed(1)})`;
  // the printed part only: the whole page drawn at its offset, clipped to the piece
  return `<g transform="${at}"><clipPath id="${clip}"><rect width="${iw.toFixed(1)}" height="${ih.toFixed(1)}"/></clipPath>
      <image href="${url}" x="${(-fx0 * fullW).toFixed(1)}" y="${(-fy0 * fullH).toFixed(1)}" width="${fullW.toFixed(1)}" height="${fullH.toFixed(1)}" preserveAspectRatio="none" clip-path="url(#${clip})"/></g>`;
}

// What is printed on each PDF page ("fit as many"): drawn small, the box of
// its ink, 2 mm more on every side. A taxi receipt or a train ticket is often
// a small block on an A4 page; packed whole, one took a sheet. Kept only when
// it saves a tenth of the page or more; a page that can't be drawn stays whole.
// The process button waits: the sheets must be the ones the preview shows.
const CROP_PAD_MM = 2, INK = 235;
async function _measureCrops() {
  if (_measuring) return _measuring;
  const todo = _pages.map((_, i) => i).filter(i => !_refs[i].image && !_crops.has(i));
  if (!todo.length) return null;
  const gen = _gen, btn = id('mergeBtn');
  if (btn) btn.disabled = true;
  _measuring = (async () => {
    const docs = new Map();
    try {
      await loadPdfJs();
      for (const i of todo) {
        if (gen !== _gen) return;
        const { file, index } = _refs[i];
        if (!docs.has(file)) {
          docs.set(file, _previewDoc(file));
        }
        if (gen !== _gen) return;
        try {
          const crop = await _cropOf(await (await docs.get(file).promise).getPage(index + 1));
          if (gen !== _gen) return;
          if (crop) _crops.set(i, crop);
        } catch { /* this page stays whole */ }
      }
    } catch { /* no measuring: pages stay whole */ }
    finally { await Promise.allSettled([...docs.values()].map(task => task.destroy())); }
    if (gen !== _gen) return;
    _measuring = null;
    if (btn) btn.disabled = false;
    _renderPreview();
  })();
  return _measuring;
}

async function _cropOf(page) {
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: Math.min(1, 500 / Math.max(base.width, base.height)) });
  const W = Math.ceil(viewport.width), H = Math.ceil(viewport.height);
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
  await page.render({ canvasContext: ctx, viewport, annotationMode: window.pdfjsLib.AnnotationMode?.ENABLE }).promise;
  const px = ctx.getImageData(0, 0, W, H).data;
  // rows and columns with ink — two pixels or more, so a speck doesn't count
  const rows = new Uint32Array(H), cols = new Uint32Array(W);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const o = (y * W + x) * 4;
    if (px[o] < INK || px[o + 1] < INK || px[o + 2] < INK) { rows[y]++; cols[x]++; }
  }
  const first = a => a.findIndex(v => v >= 2), last = a => a.length - 1 - [...a].reverse().findIndex(v => v >= 2);
  const y0 = first(rows), x0 = first(cols);
  if (y0 < 0 || x0 < 0) return null;                       // a blank page: whole
  const pad = CROP_PAD_MM * 2.83465 * viewport.scale;
  const X0 = Math.max(0, x0 - pad), Y0 = Math.max(0, y0 - pad);
  const X1 = Math.min(W, last(cols) + 1 + pad), Y1 = Math.min(H, last(rows) + 1 + pad);
  if ((X1 - X0) * (Y1 - Y0) > 0.9 * W * H) return null;    // saves too little
  // the box in the page's own units (PDF user space, before /Rotate)
  const pts = [[X0, Y0], [X1, Y0], [X0, Y1], [X1, Y1]].map(([x, y]) => viewport.convertToPdfPoint(x, y));
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const pdf = { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
  return { pdf, shown: [X0 / W, Y0 / H, X1 / W, Y1 / H] };
}

// A photo as the browser shows it (EXIF turn applied; HEIC decoded first).
async function _imageBitmap(file) {
  try {
    const blob = isHeicFile(file) ? await decodeHeicToJpegBlob(file) : file;
    return blob ? await createImageBitmap(blob, { imageOrientation: 'from-image' }) : null;
  } catch { return null; }
}

function _bitmapUrl(bitmap, px) {
  const k = Math.min(1, px / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * k)); canvas.height = Math.max(1, Math.round(bitmap.height * k));
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.85);
}

function _sheetSvg(sheet, w, h, s, cuts = []) {
  // the numbers beside the invoices, where the sheet will have them (labelSpot)
  const labels = sheet.filter(p => p.label).map(({ page, label }) => {
    const size = Math.max(7, label.size * s);
    return `<text class="nup-number" x="${(label.x * s).toFixed(1)}" y="${(h - label.y * s).toFixed(1)}" font-size="${size.toFixed(1)}" text-anchor="${label.align === 'right' ? 'end' : 'start'}" fill="var(--text2)">${page + 1}</text>`;
  }).join('');
  const boxes = sheet.map(({ page, box, turned }) => {
    const x = box.x * s, y = h - (box.y + box.h) * s, bw = box.w * s, bh = box.h * s;
    const thumb = _thumbs.get(page);
    return `<g data-page="${page + 1}">` + (thumb
      ? _thumbSvg(thumb, page, turned, x, y, bw, bh)
      + `
      <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" fill="none" stroke="var(--border)"/>`
      : `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" fill="var(--surface)" stroke="var(--border)"/>
      <text x="${(x + bw / 2).toFixed(1)}" y="${(y + bh / 2 + 5).toFixed(1)}" text-anchor="middle" font-size="14" fill="var(--text2)">${page + 1}</text>`) + '</g>';
  }).join('');
  const strip = _mode === 'invoices' && _binding
    ? `<line x1="${(BINDING_PT * s).toFixed(1)}" y1="4" x2="${(BINDING_PT * s).toFixed(1)}" y2="${(h - 4).toFixed(1)}" stroke="var(--border)" stroke-dasharray="3 3"/>`
    : _mode === 'booklet'   // the fold
      ? `<line x1="${(w / 2).toFixed(1)}" y1="2" x2="${(w / 2).toFixed(1)}" y2="${(h - 2).toFixed(1)}" stroke="var(--text3)" stroke-dasharray="3 3"/>` : '';
  return `
    <svg width="${w.toFixed(0)}" height="${h.toFixed(0)}" viewBox="0 0 ${w.toFixed(1)} ${h.toFixed(1)}" role="img" aria-label="${t('nup_preview_alt')}">
      <rect x="0.5" y="0.5" width="${(w - 1).toFixed(1)}" height="${(h - 1).toFixed(1)}" fill="var(--bg)" stroke="var(--text3)"/>
      ${strip}${boxes}${labels}${cuts.map(c => `<line class="nup-cut" x1="${(c.x1 * s).toFixed(1)}" y1="${(h - c.y1 * s).toFixed(1)}" x2="${(c.x2 * s).toFixed(1)}" y2="${(h - c.y2 * s).toFixed(1)}" stroke="var(--text3)" stroke-dasharray="4 3"/>`).join('')}
    </svg>`;
}

// Is an invoice ledger wanted? (owner, 2026-12-05). People print e-invoices
// here — "2 invoices per sheet with cut lines" (Analytics, Pages per Sheet,
// 2026-12-03..05) — and a reimbursement claim also needs their total and a
// list of them. Whether that is wanted, the data can't say: after a result
// laid out as invoices or packed, one line asks, and a tap counts (Tool
// Notice "ledger_interest", once per result; the privacy page says so).
// Nothing is built behind it: a tap only thanks.
document.addEventListener('pdfree:success', e => {
  id('nupLedgerAsk')?.remove();
  const { tool, mode } = e.detail || {};
  if (tool !== 'nup' || !/^(invoices|pack)/.test(mode || '')) return;
  const desc = id('successDesc');
  if (!desc) return;
  const ask = document.createElement('button');
  ask.type = 'button';
  ask.id = 'nupLedgerAsk';
  ask.className = 'nup-ledger-ask';
  ask.textContent = t('nup_ledger_ask');
  ask.addEventListener('click', () => {
    trackToolNotice('nup', 'ledger_interest');
    const thanks = document.createElement('p');
    thanks.id = 'nupLedgerAsk';
    thanks.className = 'nup-ledger-ask nup-ledger-ask--done';
    thanks.textContent = t('nup_ledger_thanks');
    ask.replaceWith(thanks);
  }, { once: true });
  desc.after(ask);
});
