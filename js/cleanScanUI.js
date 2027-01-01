// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// ============================================================
//  cleanScanUI.js — Clean Scan (whiten scanned-document backgrounds)
//
//  Matched before/after previews use the same bounded raster and PNG
//  encoding. The export worker runs the pixel pipeline off the main
//  thread; Enhance still uses JPEG in the downloadable PDF.
// ============================================================

import { id, esc, isMergeImage }     from './utils.js';
import { showToast, setButtonDisabled, setButtonReady } from './ui.js';
import { loadingRow, infoBanner, checkbox } from './uiComponents.js';
import { loadPdfJs }                 from './pdf2jpgUI.js';
import { getDocumentFromFile } from './pdfRange.js';
import { TOOLS, getLocalizedTool }   from './config.js';
import { cleanScanPhotoPdf }         from './processor.js';
import { t, tp }                     from './i18n.js';
import { trackToolNotice }           from './analytics.js';

const PREVIEW_MAX_EDGE = 1440;
const PREVIEW_DEBOUNCE_MS = 150; // heavier than watermarkUI's 60ms — this redraw re-runs the whole algorithm, not just a cheap overlay

// ── State ──────────────────────────────────────────────────────

let _mode        = 'clean';    // 'clean' | 'enhance'
let _strength     = 0.5;        // 0..1, nudges the auto (Otsu) baseline
let _quality      = 'standard'; // 'standard' | 'high' — export render scale
let _straighten   = false;      // deskew each page (off by default: no change for current users)
let _keepColor    = true;       // coloured stamps and signatures keep their colour
let _lightOnDark  = false;      // turn light-on-dark regions over: false, true (by hand) or 'sure' (by itself)
// A dark page — a board, a slide, a dark screenshot — sure: the switch turns
// itself on and says so; unsure: offered, off (owner, 2026-12-15: "底色是黑的，
// 需要变白底" — off, a dark page came back blotchy). Once touched, left alone.
let _darkTouched  = false;
let _darkCounted  = false;      // one notice a file: dark_auto_on or dark_offered
let _hasDark      = false;      // the preview page has a region of light text on a dark background
// A desk or dark scanner edges around the page (2026-12-19): made white when
// sure, on every page, and said so; the switch turns it off.
let _surround     = true;
let _hasSurround  = false;      // the preview page has such surroundings
let _surroundCounted = false;   // one notice a file: surround_auto_on
let _pageCount    = 0;
let _pdfJsDoc     = null;
let _previewPage  = 1;
let _beforeURL    = null;
let _afterURL     = null;
let _hasColor     = false;
let _looksDigital = false;
let _previewGen   = 0;
let _previewTimer = null;
let _initGen      = 0;   // bumped on every initCleanScanOptions() call — separate from
                          // _previewGen above, which only guards _updatePreview()'s slider-driven
                          // re-renders WITHIN one file's session. Real bug found+confirmed via
                          // Playwright: swap files quickly and _pdfJsDoc could end up holding the
                          // FIRST file's document while the filename label (passed as a plain
                          // argument to _render(), unaffected by this race) correctly showed the
                          // second file's name — label and preview image visibly contradicting
                          // each other. _runCleanScan() (processor.js) re-reads the file fresh from
                          // its own filesSnapshot at click time, so the actual EXPORTED output was
                          // never wrong here — same "misleading preview only" class as resize's
                          // 1ee544a9, not meta's/redact's worse "wrong data" class.

// ── Public API ─────────────────────────────────────────────────

export function getCleanScanParams() {
  return {
    mode:     _mode,
    strength: _strength,
    straighten: _straighten,
    keepColor:  _keepColor,
    // Export checks every page for a dark background, even before preview.
    lightOnDark: _darkTouched ? _lightOnDark : 'sure',
    surround: _surround,
    scale:    _exportScale(),
    hasFile:  !!_pdfJsDoc,
    pageCount: _pageCount,
  };
}

function _exportScale() {
  return _quality === 'high' ? 3 : 2;
}

export async function initCleanScanOptions(file) {
  const container = id('cleanScanOptions');
  if (!container) return;
  _cleanup();
  if (!file) { container.innerHTML = ''; return; }

  // Captured before any await — see _initGen's own comment (state block above).
  const gen = ++_initGen;

  container.innerHTML = loadingRow(t('cs_loading'));
  container.style.display = 'block';

  // Disabled for the duration of PDF loading/parsing — otherwise a click
  // during this ~1s window falls through to the validate() error toast
  // ("please wait a moment") instead of simply being unavailable to click.
  // Deferred to a microtask: files.js dispatches 'pdfree:files-added'
  // (which synchronously reaches this point via the tool registry) and
  // THEN calls renderList() right after on the same call stack —
  // renderList()'s _updateMeta() unconditionally re-enables mergeBtn
  // based on file count alone, with no awareness of a tool's own async
  // loading state. Disabling synchronously here would just get
  // overwritten a few lines later in files.js; queueing it instead
  // guarantees this runs after that synchronous chain finishes.
  queueMicrotask(() => setButtonDisabled());

  try {
    await loadPdfJs();
    if (gen !== _initGen) return;
    // a photo of a page is shown and cleaned as a one-page PDF (processor.js)
    const photo = isMergeImage(file) ? await cleanScanPhotoPdf(file) : null;
    if (gen !== _initGen) return;
    if (isMergeImage(file) && !photo) throw new Error(t('nup_photo_unreadable', { name: file.name }));
    // a PDF is read in pieces (pdfRange.js), not a copy of it all
    const opts = { isEvalSupported: false, disableWorker: true };
    const newDoc = await (photo
      ? window.pdfjsLib.getDocument({ ...opts, data: new Uint8Array(photo.slice(0)) })
      : getDocumentFromFile(file, opts)).promise;
    if (gen !== _initGen) { void newDoc.destroy().catch(() => {}); return; }
    _pdfJsDoc = newDoc;

    _pageCount = _pdfJsDoc.numPages;
    if (_pageCount === 0) { showToast(t('no_pages_pdf')); _hide(container); return; }

    _previewPage = 1;
    _lightOnDark = false; _hasDark = false; _darkTouched = false; _darkCounted = false; // a new file starts as it is
    _surround = true; _hasSurround = false; _surroundCounted = false;
    _render(file);
    setButtonReady(getLocalizedTool(TOOLS.cleanScan).btn);
    // The scan-or-digital check only adds a warning, so it no longer holds the
    // button: on a phone (Redmi 8, an 81 MB scan) Start came on after about a
    // minute, on a computer after 3 s (2026-12-30). It runs beside the preview.
    _checkLooksDigital(gen).then(() => { if (gen === _initGen) _showDigitalWarning(); });
    await _updatePreview();
  } catch (err) {
    if (gen !== _initGen) return;
    showToast(t('cs_err_load', { msg: err.message }), 5000);
    _hide(container);
  }
}

export function hideCleanScanOptions() {
  _initGen++; // invalidate any in-flight initCleanScanOptions() call
  _cleanup();
  const container = id('cleanScanOptions');
  if (container) { container.style.display = 'none'; container.innerHTML = ''; }
  _mode = 'clean'; _strength = 0.5; _quality = 'standard'; _straighten = false; _keepColor = true; _lightOnDark = false;
  _pageCount = 0; _pdfJsDoc = null; _previewPage = 1;
  _hasColor = false; _looksDigital = false; _hasDark = false; _darkTouched = false; _darkCounted = false;
  _surround = true; _hasSurround = false; _surroundCounted = false;
}

// ── Non-scanned-PDF detection ─────────────────────────────────
// A scanned page is a picture over (nearly) the whole page — with or without
// an invisible OCR text layer; a digital page has text and no such picture.
// Clean Scan turns every page into a picture, so a digital page's sharp text
// comes out as a 144/216-dpi image (a Chinese user: "字体模糊了，看不清",
// 2026-12-08). Up to the first 10 pages: 'scan', 'digital', or 'mixed'.
// Counted (Tool Notice input_digital / input_mixed, once a file — the
// privacy page says so) to learn how often a digital page arrives here
// before deciding whether to pass such pages through unchanged.
const _CS_SCAN_IMAGE_SHARE = 0.6;   // a picture covering this much of the page is a scan
const _CS_CHECK_PAGES      = 10;

// The largest share of the page one picture covers (its unit square under the CTM)
async function _pageImageShare(page) {
  const OPS = window.pdfjsLib.OPS;
  const ops = await page.getOperatorList();
  const vp  = page.getViewport({ scale: 1 });
  const pageArea = vp.width * vp.height;
  const mul = (m, n) => [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3], m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]];
  const stack = []; let ctm = [1, 0, 0, 1, 0, 0], best = 0;
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() || ctm;
    else if (fn === OPS.transform) ctm = mul(ops.argsArray[i], ctm);
    else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject || fn === OPS.paintImageMaskXObject) {
      best = Math.max(best, Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2]) / pageArea);
    }
  }
  return best;
}

const _digitalWarningHTML = () => `<div class="cs-warning cs-warning--info">${t('cs_digital_warning')}</div>`;
function _showDigitalWarning() {
  const slot = id('csDigitalSlot');
  if (slot) slot.innerHTML = _looksDigital ? _digitalWarningHTML() : '';
}

async function _checkLooksDigital(gen) {
  let scans = 0, digital = 0;
  try {
    for (let n = 1; n <= Math.min(_pageCount, _CS_CHECK_PAGES); n++) {
      const page = await _pdfJsDoc.getPage(n);
      if (await _pageImageShare(page) >= _CS_SCAN_IMAGE_SHARE) { scans++; continue; }
      const tc = await page.getTextContent();
      if (tc.items.reduce((sum, it) => sum + (it.str?.length || 0), 0) > 80) digital++;
    }
  } catch { scans = 1; digital = 0; }
  if (gen !== _initGen) return;
  _looksDigital = digital > 0;
  if (digital) trackToolNotice('cleanScan', scans ? 'input_mixed' : 'input_digital');
}

// ── Preview rendering ─────────────────────────────────────────

async function _renderPreviewSource(pageNum) {
  const page = await _pdfJsDoc.getPage(pageNum);
  const vp0   = page.getViewport({ scale: 1 });
  const scale = Math.min(_exportScale(), PREVIEW_MAX_EDGE / Math.max(vp0.width, vp0.height));
  const vp    = page.getViewport({ scale });

  const canvas = document.createElement('canvas');
  canvas.width  = Math.max(1, Math.round(vp.width));
  canvas.height = Math.max(1, Math.round(vp.height));
  await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
  page.cleanup?.();
  return canvas;
}

function _detectColor(canvas) {
  const ctx = canvas.getContext('2d');
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  let sampled = 0, colored = 0;
  for (let i = 0; i < data.length; i += 4 * 37) { // stride sample, not every pixel
    sampled++;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    if (Math.max(r, g, b) - Math.min(r, g, b) > 15) colored++;
  }
  return sampled > 0 && (colored / sampled) > 0.02;
}

// ── Preview worker ─────────────────────────────────────────────
// Keep the preview worker separate from export. A new render cancels
// the preceding worker so rapid changes cannot pair different pages.
let _previewWorker = null;
let _rejectPreview = null;

function _cancelPreviewWorker() {
  _previewWorker?.terminate();
  _previewWorker = null;
  _rejectPreview?.(new Error('Preview superseded'));
  _rejectPreview = null;
}

function _previewWorkerRequest(message, bitmap) {
  const worker = new Worker(new URL('./cleanScanWorker.js', import.meta.url));
  _previewWorker = worker;
  return new Promise((resolve, reject) => {
    _rejectPreview = reject;
    worker.onmessage = ({ data }) => {
      if (data.type === 'error') reject(new Error(data.message));
      if (data.type === 'pageDone') resolve(data);
    };
    worker.onerror = e => reject(new Error(e.message || 'Worker error'));
    worker.postMessage(message, [bitmap]);
  }).finally(() => {
    worker.terminate();
    if (_previewWorker === worker) {
      _previewWorker = null;
      _rejectPreview = null;
    }
  });
}

async function _updatePreview() {
  if (!_pdfJsDoc) return;
  const myGen = ++_previewGen;
  _cancelPreviewWorker();
  const zoom = id('csZoom');
  zoom.disabled = true;

  let src, bitmap;
  try {
    src = await _renderPreviewSource(_previewPage);
    if (myGen !== _previewGen) return;
    _hasColor = _detectColor(src);
    _syncWarnings();

    const beforeBlob = await new Promise(resolve => src.toBlob(resolve, 'image/png'));
    if (myGen !== _previewGen || !beforeBlob) return;
    bitmap = await createImageBitmap(src);
    src.width = 0; src.height = 0;
    src = null;
    if (myGen !== _previewGen) return;
    const result = await _previewWorkerRequest({
      type: 'processPage', index: 0, bitmap, mode: _mode, strength: _strength,
      straighten: _straighten, keepColor: _keepColor, lightOnDark: _lightOnDark, detectDark: true, preview: true, surround: _surround,
    }, bitmap);
    bitmap = null;
    if (myGen !== _previewGen) return;
    _hasDark = result.dark;
    _hasSurround = result.around;
    if (result.around && !_surroundCounted) {
      _surroundCounted = true;
      trackToolNotice('cleanScan', 'surround_auto_on');
    }
    if (result.dark && !_darkCounted) {
      _darkCounted = true;
      trackToolNotice('cleanScan', result.dark === 'sure' ? 'dark_auto_on' : 'dark_offered');
    }
    if (result.dark === 'sure' && !_lightOnDark && !_darkTouched) {
      _lightOnDark = 'sure';
      _syncWarnings();
      _schedulePreview();   // the preview again, white
      return;
    }
    _syncWarnings();
    for (const name of ['csBeforeImg', 'csAfterImg']) {
      const img = id(name);
      img.width = result.width;
      img.height = result.height;
    }
    _setPreviewImg('csBeforeImg', beforeBlob, false);
    _setPreviewImg('csAfterImg', new Blob([result.bytes], { type: 'image/png' }), true);
  } catch {
    // Keep the last matched pair available after a preview failure.
  } finally {
    bitmap?.close();
    if (src) { src.width = 0; src.height = 0; }
    if (myGen === _previewGen) zoom.disabled = !(_beforeURL && _afterURL);
  }
}

function _setPreviewImg(elId, blob, isAfter) {
  const el = id(elId);
  if (!el || !blob) return;
  const url = URL.createObjectURL(blob);
  const prev = isAfter ? _afterURL : _beforeURL;
  if (prev) URL.revokeObjectURL(prev);
  if (isAfter) _afterURL = url; else _beforeURL = url;
  el.src = url;
}

function _schedulePreview() {
  clearTimeout(_previewTimer);
  _previewGen++;
  _cancelPreviewWorker();
  _previewTimer = setTimeout(() => { _updatePreview(); }, PREVIEW_DEBOUNCE_MS);
}

// ── Render ─────────────────────────────────────────────────────

function _render(file) {
  const container = id('cleanScanOptions');
  if (!container) return;

  container.innerHTML = `
    <div class="compress-info">
      <span class="compress-info__name" title="${esc(file.name)}">${esc(_truncName(file.name))}</span>
      <span class="compress-info__dot">·</span>
      <span class="compress-info__meta">${tp(_pageCount, 'split_info_page', 'split_info_pages', { n: _pageCount })}</span>
    </div>

    <!-- first in the panel: below the preview it opened off-screen on a phone and under the sticky button on a desktop -->
    <div id="csSurroundHint" class="cs-warning cs-warning--dark" style="display:none">
      ${checkbox({ id: 'csRemoveSurround', checked: _surround, title: t('cs_surround_title'), subtitle: t('cs_surround_sub') })}
    </div>
    <div id="csDarkHint" class="cs-warning cs-warning--dark" style="display:none">
      ${checkbox({ id: 'csLightOnDark', checked: _lightOnDark, title: t('cs_dark_title'), subtitle: t('cs_dark_sub') })}
    </div>

    ${_chipGroup('cs_mode', 'csMode', _mode, [
      { value: 'clean',   label: t('cs_mode_clean') },
      { value: 'enhance', label: t('cs_mode_enhance') },
    ])}

    <div class="j2p-group">
      <span class="j2p-group__label">${t('cs_strength')}</span>
      <input type="range" id="csStrength" class="cs-slider" min="0" max="1" step="0.05" value="${_strength}" aria-label="${t('cs_strength')}">
    </div>

    ${checkbox({ id: 'csKeepColor', checked: _keepColor, title: t('cs_keep_color'), subtitle: t('cs_keep_color_sub') })}
    ${checkbox({ id: 'csStraighten', checked: _straighten, title: t('cs_straighten'), subtitle: t('cs_straighten_sub') })}

    ${_chipGroup('cs_quality', 'csQuality', _quality, [
      { value: 'standard', label: `${t('cs_quality_standard')} · 144 DPI` },
      { value: 'high',     label: `${t('cs_quality_high')} · 216 DPI` },
    ])}

    ${_pageCount > 1 ? `
    <div class="j2p-group">
      <span class="j2p-group__label">${t('cs_preview_page')}</span>
      <select id="csPreviewPage" class="cs-page-select" aria-label="${t('cs_preview_page')}">
        ${Array.from({ length: _pageCount }, (_, i) => i + 1)
          .map(n => `<option value="${n}"${n === _previewPage ? ' selected' : ''}>${n}</option>`).join('')}
      </select>
    </div>` : ''}

    <div class="cs-preview">
      <div class="cs-preview__col">
        <span class="cs-preview__label">${t('cs_before')}</span>
        <img id="csBeforeImg" class="cs-preview__img" alt="${t('cs_before')}">
      </div>
      <div class="cs-preview__col">
        <span class="cs-preview__label">${t('cs_after')}</span>
        <img id="csAfterImg" class="cs-preview__img" alt="${t('cs_after')}">
      </div>
    </div>

    <button type="button" id="csZoom" class="cs-preview__button" disabled>${t('p2j_zoom')}</button>
    <dialog id="csZoomDialog" class="cs-zoom" aria-label="${esc(t('p2j_zoom'))}">
      <div class="cs-zoom__bar">
        <button type="button" id="csZoomBefore" class="cs-preview__button" aria-pressed="false">${t('cs_before')}</button>
        <button type="button" id="csZoomAfter" class="cs-preview__button" aria-pressed="true">${t('cs_after')}</button>
        <form method="dialog"><button class="cs-preview__button" aria-label="${esc(t('org_lightbox_close'))}">×</button></form>
      </div>
      <div class="cs-zoom__viewport" id="csZoomViewport" tabindex="0">
        <img id="csZoomImg" draggable="false" alt="">
      </div>
    </dialog>

    <div id="csColorWarning" class="cs-warning" style="display:none">
      <span>${t('cs_color_warning')}</span>
      <button type="button" id="csSwitchToEnhance" class="cs-warning__btn">${t('cs_switch_enhance')}</button>
    </div>

    <div id="csDigitalSlot">${_looksDigital ? _digitalWarningHTML() : ''}</div>

    ${infoBanner(t('cs_banner'), 'info')}
  `;

  _bindEvents();
}

function _chipGroup(labelKey, name, current, options) {
  return `
    <div class="j2p-group">
      <span class="j2p-group__label">${t(labelKey)}</span>
      <div class="j2p-chips" role="group" aria-label="${t(labelKey)}">
        ${options.map(o => `
          <label class="j2p-chip${current === o.value ? ' j2p-chip--active' : ''}" data-value="${o.value}" data-name="${name}">
            <input type="radio" name="${name}" value="${o.value}"${current === o.value ? ' checked' : ''}>
            ${o.label}
          </label>
        `).join('')}
      </div>
    </div>`;
}

function _syncWarnings() {
  const el = id('csColorWarning');
  // colour is lost only when it isn't kept
  if (el) el.style.display = (_hasColor && _mode === 'clean' && !_keepColor) ? 'flex' : 'none';
  // light text on a dark background: offered, never turned over unasked —
  // it can lose a photo under a title (see js/cleanScanWorker.js)
  const dark = id('csDarkHint');
  if (dark) {
    dark.style.display = (_mode === 'clean' && (_hasDark || _lightOnDark)) ? 'block' : 'none';
    const box = id('csLightOnDark'), sub = dark.querySelector('small');
    if (box) box.checked = !!_lightOnDark;
    if (sub) sub.textContent = t(_lightOnDark === 'sure' ? 'cs_dark_auto_sub' : 'cs_dark_sub');
  }
  const around = id('csSurroundHint');
  if (around) {
    around.style.display = _hasSurround ? 'block' : 'none';
    const box = id('csRemoveSurround');
    if (box) box.checked = _surround;
  }
}

function _syncChips(name, value) {
  const container = id('cleanScanOptions');
  container?.querySelectorAll(`[data-name="${name}"]`).forEach(el => {
    el.classList.toggle('j2p-chip--active', el.dataset.value === value);
  });
}

// ── Events ─────────────────────────────────────────────────────

function _bindEvents() {
  const container = id('cleanScanOptions');
  if (!container) return;

  container.addEventListener('change', e => {
    if (e.target.name === 'csMode') {
      _mode = e.target.value;
      _syncChips('csMode', _mode);
      _syncWarnings();
      _schedulePreview();
    }
    if (e.target.name === 'csQuality') {
      _quality = e.target.value;
      _syncChips('csQuality', _quality);
      _schedulePreview();
    }
    if (e.target.id === 'csKeepColor') {
      _keepColor = e.target.checked;
      _syncWarnings();
      _schedulePreview();
    }
    if (e.target.id === 'csLightOnDark') {
      if (!e.target.checked && _lightOnDark === 'sure') trackToolNotice('cleanScan', 'dark_auto_turned_off');
      else if (e.target.checked) trackToolNotice('cleanScan', 'dark_turned_on');
      _lightOnDark = e.target.checked;
      _darkTouched = true;
      _syncWarnings();
      _schedulePreview();
    }
    if (e.target.id === 'csRemoveSurround') {
      _surround = e.target.checked;
      trackToolNotice('cleanScan', _surround ? 'surround_turned_on' : 'surround_turned_off');
      _syncWarnings();
      _schedulePreview();
    }
    if (e.target.id === 'csStraighten') {
      _straighten = e.target.checked;
      _schedulePreview();
    }
    if (e.target.id === 'csPreviewPage') {
      _previewPage = parseInt(e.target.value, 10) || 1;
      _schedulePreview();
    }
  });

  container.addEventListener('input', e => {
    if (e.target.id === 'csStrength') {
      _strength = parseFloat(e.target.value);
      _schedulePreview();
    }
  });

  const dialog = id('csZoomDialog');
  const image = id('csZoomImg');
  const viewport = id('csZoomViewport');
  const before = id('csZoomBefore');
  const after = id('csZoomAfter');
  function showSide(isAfter) {
    const source = id(isAfter ? 'csAfterImg' : 'csBeforeImg');
    image.width = Number(source.getAttribute('width'));
    image.height = Number(source.getAttribute('height'));
    image.src = source.src;
    image.alt = source.alt;
    before.setAttribute('aria-pressed', String(!isAfter));
    after.setAttribute('aria-pressed', String(isAfter));
  }
  id('csZoom').addEventListener('click', () => {
    showSide(true);
    dialog.showModal();
    viewport.scrollTo({ left: 0, top: 0 });
  });
  before.addEventListener('click', () => showSide(false));
  after.addEventListener('click', () => showSide(true));

  container.addEventListener('click', e => {
    if (e.target.id === 'csSwitchToEnhance') {
      _mode = 'enhance';
      const radio = container.querySelector('input[name="csMode"][value="enhance"]');
      if (radio) radio.checked = true;
      _syncChips('csMode', _mode);
      _syncWarnings();
      _schedulePreview();
    }
  });
}

// ── Cleanup ────────────────────────────────────────────────────

function _cleanup() {
  clearTimeout(_previewTimer);
  _previewGen++;
  const doc = _pdfJsDoc;
  _pdfJsDoc = null;
  if (doc) void doc.destroy().catch(() => {});
  if (_beforeURL) { URL.revokeObjectURL(_beforeURL); _beforeURL = null; }
  if (_afterURL)  { URL.revokeObjectURL(_afterURL);  _afterURL  = null; }
  _cancelPreviewWorker();
}

function _hide(container) {
  container.style.display = 'none';
  container.innerHTML = '';
}

function _truncName(name) {
  return name.length > 35 ? name.slice(0, 32) + '…' : name;
}
