// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors

import { loadPdfJs }  from './pdf2jpgUI.js';
import { showToast, showCancelBtn, hideCancelBtn } from './ui.js';
import { trackToolStart, trackToolSuccess, trackToolError } from './analytics.js';
import { alignPages, refinePageAlignment } from './comparePages.js';
import { t, tp } from './i18n.js';

// ── Constants ─────────────────────────────────────────────────────────────────
const RENDER_SCALE   = 1.5;
const DIFF_THRESHOLD = 15;
const PAGE_LIMIT     = 50;
const BYTE_COMPARE_CHUNK_SIZE = 1024 * 1024;

// ── State ─────────────────────────────────────────────────────────────────────
let _files              = [];
let _viewMode           = 'diff'; // 'left' | 'right' | 'diff'
let _textOnly           = false;
let _pageData           = [];     // [{ urlLeft, urlRight, urlDiff, diffPct, pageIndex }]
let _n1                 = 0;
let _n2                 = 0;
let _clickHandler       = null;
let _cancelled          = false;
let _running            = false; // true only while _runCompare() is actually in flight
let _resolveChoice      = null;
let _startTime          = 0;
let _changedPageIndices = []; // page indices with detected differences or a missing page
let _navIdx             = -1; // current position in _changedPageIndices (−1 = not yet navigated)
let _filterActive       = false;

// ── Public API ────────────────────────────────────────────────────────────────

export function initCompareOptions(files) {
  const el = document.getElementById('compareOptions');
  if (!el) return;
  if (_running) cancelCompare(); // stale run from a swapped file — stop it now
  el.style.display = '';
  _files = Array.isArray(files) ? files : [files];
  _bindCompareBtn();
  _renderInitUI(el);
}

// Wired as this tool's `cancel` registry hook (see toolRegistry.js) — app.js's
// shared #cancelBtn click handler calls this instead of cancelProcess() while
// Compare is active, since cancelProcess() only knows how to stop the shared
// js/worker.js pipeline, which Compare never uses. Also called internally at
// the top of initCompareOptions() below, since toolRegistry may call it again
// for a swapped file WITHOUT calling hideCompareOptions() first (same trigger
// as the Read/resize/redact stale-run class) — without this, an abandoned
// in-flight compare keeps animating the shared progress bar over whatever
// screen the new file pair is showing until its loop happens to finish.
export function cancelCompare() {
  _cancelled = true;
  if (_resolveChoice) { _resolveChoice(0); _resolveChoice = null; }
  hideCancelBtn();
  const bar = document.getElementById('progressBar');
  if (bar) bar.hidden = true;
  const btn = document.getElementById('mergeBtn');
  if (btn) btn.disabled = false;
  const summary = document.getElementById('compareSummary');
  if (summary) {
    summary.insertAdjacentHTML('afterbegin',
      `<div style="margin-bottom:8px;font-size:13px;color:var(--text2);">${_esc(t('cmpx_cancelled_so_far'))}</div>`);
  } else {
    const el = document.getElementById('compareOptions');
    if (el) _renderInitUI(el);
  }
  showToast(t('cmpx_cancelled'));
}

export function hideCompareOptions() {
  _cancelled = true;
  hideCancelBtn();
  if (_resolveChoice) { _resolveChoice(0); _resolveChoice = null; }
  const el = document.getElementById('compareOptions');
  if (el) { el.style.display = 'none'; el.innerHTML = ''; }
  const btn = document.getElementById('mergeBtn');
  if (btn && _clickHandler) {
    btn.removeEventListener('click', _clickHandler, true);
    delete btn._compareBound;
  }
  _clickHandler       = null;
  _revokePageData();
  _files              = [];
  _viewMode           = 'diff';
  _textOnly           = false;
  _pageData           = [];
  _n1                 = 0;
  _n2                 = 0;
  _changedPageIndices = [];
  _navIdx             = -1;
  _filterActive       = false;
}

export function getCompareParams() {
  return {
    hasFiles: _files.length >= 2,
    file1:    _files[0] || null,
    file2:    _files[1] || null,
  };
}

// ── Initial UI ────────────────────────────────────────────────────────────────

function _renderInitUI(container) {
  const count = _files.length;
  if (count === 0) {
    container.innerHTML = _infoBoxHTML(_esc(t('cmpx_drop_two')));
    return;
  }
  if (count === 1) {
    container.innerHTML = _infoBoxHTML(
      _esc(t('cmpx_one_loaded', { name: '\u0001' })).replace('\u0001', `<strong>${_esc(_files[0].name)}</strong>`)
    );
    return;
  }
  container.innerHTML = `
    <div style="padding:14px 16px;border:1px solid var(--border);border-radius:10px;background:var(--surface);">
      <p style="margin:0 0 8px;font-size:13px;color:var(--text2);font-weight:600;">${_esc(t('cmpx_ready'))}</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:4px;">
        <span style="padding:4px 10px;background:var(--bg);border:1px solid var(--border);border-radius:6px;font-size:12px;color:var(--text);">📄 ${_esc(_truncName(_files[0].name))}</span>
        <span style="padding:4px 10px;background:var(--bg);border:1px solid var(--border);border-radius:6px;font-size:12px;color:var(--text);">📄 ${_esc(_truncName(_files[1].name))}</span>
      </div>
      ${_textModeOption()}
    </div>`;
  _bindTextModeOption(container);
}

function _textModeOption() {
  return `<label style="display:block;margin:10px 0;font-size:13px;">
    <input id="compareTextOnly" type="checkbox" ${_textOnly ? 'checked' : ''}> ${_esc(t('cmpx_text_only'))}
  </label>`;
}

function _bindTextModeOption(container) {
  container.querySelector('#compareTextOnly').addEventListener('change', event => {
    _textOnly = event.target.checked;
  });
}

// ── Button binding ────────────────────────────────────────────────────────────

function _bindCompareBtn() {
  const btn = document.getElementById('mergeBtn');
  if (!btn || btn._compareBound) return;
  btn._compareBound = true;

  _clickHandler = async e => {
    const mode = btn.dataset.mode || 'process';
    if (mode === 'reset') return;
    if (_running) { e.stopImmediatePropagation(); return; }
    if (_files.length < 2) {
      showToast(t('cmpx_need_two'));
      e.stopImmediatePropagation();
      return;
    }
    e.stopImmediatePropagation();
    btn.disabled = true;
    const bar = document.getElementById('progressBar');
    if (bar) bar.hidden = false;
    showCancelBtn();
    _running = true;
    // Self-managed like OCR: app.js's funnel never saw Compare (0 successes
    // from 37 people with two files in a week, 2026-11-17).
    trackToolStart('compare', _files[0].size + _files[1].size);
    try {
      await _runCompare();
      if (!_cancelled && _pageData.length) trackToolSuccess('compare', { pages: _pageData.length });
    } catch {
      if (!_cancelled) {
        trackToolError('compare', 'compare_failed');
        showToast(t('cmpx_error'));
      }
    } finally {
      _running = false;
      btn.disabled = false;
      if (bar) bar.hidden = true;
      hideCancelBtn();
    }
  };

  btn.addEventListener('click', _clickHandler, true);
}

// ── Main comparison pipeline ──────────────────────────────────────────────────

async function _runCompare() {
  _cancelled          = false;
  _filterActive       = false;
  _changedPageIndices = [];
  _navIdx             = -1;

  _updateProgress(5, t('cmpx_opening'));
  const files = _files.slice(0, 2);
  const textOnly = _textOnly;
  await loadPdfJs();
  if (_cancelled) return;

  _updateProgress(10, t('cmpx_opening'));
  // Byte-identical visual inputs cannot differ. Share a render so the verdict
  // never depends on two independent rasterizations of the same bytes.
  const sameFile = !textOnly && await _sameFileContents(files[0], files[1]);
  if (_cancelled) return;
  // Sequential so password dialogs never overlap
  const doc1 = await _openPdf(files[0]);
  let doc2;
  try {
    if (_cancelled) return;
    if (!sameFile) doc2 = await _openPdf(files[1]);
    if (_cancelled) return;
    await _compareDocuments(doc1, doc2 ?? doc1, textOnly);
  } finally {
    await Promise.allSettled([doc1.destroy(), doc2?.destroy()]);
  }
}

async function _compareDocuments(doc1, doc2, textOnly) {
  const sameDocument = doc1 === doc2;
  _n1 = doc1.numPages;
  _n2 = doc2.numPages;
  const rawMax = Math.max(_n1, _n2);

  let maxPages = rawMax;
  if (rawMax > PAGE_LIMIT) {
    maxPages = await _showPageLimitChoice(rawMax);
    if (_cancelled || maxPages === 0) return;
  }

  _revokePageData();
  _pageData  = [];
  _startTime = Date.now();
  const left = [];
  const right = [];
  let pairs;
  if (sameDocument) {
    pairs = Array.from({ length: maxPages }, (_, i) => [i + 1, i + 1]);
  } else {
    const profile = textOnly ? _extractPageText : _pageSignature;
    for (let i = 1; i <= maxPages; i++) {
      if (_cancelled) return;
      _updateProgress(10 + Math.round(i / maxPages * 15), t('cmpx_matching', { i, n: maxPages }));
      const [a, b] = await Promise.all([
        i <= _n1 ? profile(doc1, i) : null,
        i <= _n2 ? profile(doc2, i) : null,
      ]);
      if (i <= _n1) left.push(a);
      if (i <= _n2) right.push(b);
    }
    pairs = alignPages(left, right);
  }
  if (_cancelled) return;
  _initResultsContainer(textOnly);

  await refinePageAlignment(pairs, left, right,
    page => textOnly ? left[page - 1] : _readAlignmentText(doc1, page),
    page => textOnly ? right[page - 1] : _readAlignmentText(doc2, page),
  );

  for (const [index, [leftPage, rightPage]] of pairs.entries()) {
    if (_cancelled) break;
    const i = index + 1;
    const total = pairs.length;

    const pct = 25 + Math.round(index / total * 65);
    _updateProgress(pct, t('cmpx_comparing', { i, n: total }));

    const [canvasLeft, canvasRight] = await Promise.all([
      !textOnly && leftPage ? _renderPage(doc1, leftPage) : null,
      !textOnly && !sameDocument && rightPage ? _renderPage(doc2, rightPage) : null,
    ]);
    if (_cancelled) { _freeCanvas(canvasLeft); _freeCanvas(canvasRight); break; }

    let canvasDiff = null;
    let diffPct    = null;
    if (canvasLeft && (canvasRight || sameDocument)) {
      const result = _buildDiff(canvasLeft, canvasRight ?? canvasLeft);
      canvasDiff   = result.canvas;
      diffPct      = result.diffPct;
    }

    // Blob URLs: JPEG-compressed, no base64 overhead — ~6× less RAM than toDataURL
    const urlLeft  = canvasLeft  ? await _canvasToURL(canvasLeft)  : null;
    const urlRight = sameDocument ? urlLeft : (canvasRight ? await _canvasToURL(canvasRight) : null);
    const urlDiff  = canvasDiff  ? await _canvasToURL(canvasDiff)  : (urlLeft ?? urlRight);

    // Release GPU textures immediately
    _freeCanvas(canvasLeft);
    _freeCanvas(canvasRight);
    _freeCanvas(canvasDiff);

    const leftText = textOnly && leftPage ? left[leftPage - 1] : '';
    const rightText = textOnly && rightPage ? right[rightPage - 1] : '';
    const textUnavailable = Boolean(textOnly && leftPage && rightPage && (!leftText || !rightText));
    if (textOnly && leftPage && rightPage && !textUnavailable) diffPct = Number(leftText !== rightText);
    if (_cancelled) {
      for (const url of new Set([urlLeft, urlRight, urlDiff])) if (url) URL.revokeObjectURL(url);
      break;
    }
    const pageEntry = {
      urlLeft, urlRight, urlDiff, diffPct, pageIndex: i, leftPage, rightPage,
      textOnly, leftText, rightText, textUnavailable,
    };
    _pageData.push(pageEntry);
    _appendPageCard(pageEntry);

    // Time estimate
    const elapsed   = Date.now() - _startTime;
    const remaining = Math.round((total - i) * (elapsed / i) / 1000);
    const timeHint  = remaining > 0 ? t('cmpx_time_left', { s: remaining }) : '';
    _updateProgress(25 + Math.round(i / total * 65), t('cmpx_compared', { i, n: total }) + timeHint);

    // Yield: let browser paint the card before starting the next diff
    await new Promise(r => setTimeout(r, 0));
  }

  if (!_cancelled) {
    _updateProgress(95, t('cmpx_finalising'));
    _finalizeSummary();
    _buildControls();
    _updateProgress(100, t('cmpx_done'));
  }
}

// ── PDF helpers ───────────────────────────────────────────────────────────────

async function _sameFileContents(a, b) {
  if (a.size !== b.size) return false;
  for (let offset = 0; offset < a.size; offset += BYTE_COMPARE_CHUNK_SIZE) {
    const end = offset + BYTE_COMPARE_CHUNK_SIZE;
    const [left, right] = await Promise.all([
      a.slice(offset, end).arrayBuffer(),
      b.slice(offset, end).arrayBuffer(),
    ]);
    if (_cancelled) return false;
    const leftBytes = new Uint8Array(left);
    const rightBytes = new Uint8Array(right);
    for (let i = 0; i < leftBytes.length; i++) {
      if (leftBytes[i] !== rightBytes[i]) return false;
    }
  }
  return true;
}

async function _openPdf(file) {
  const buf = await file.arrayBuffer();
  return new Promise((resolve, reject) => {
    const task = window.pdfjsLib.getDocument({ isEvalSupported: false,
      data:              new Uint8Array(buf),
      verbosity:         0,
      disableJavaScript: true,
      onPassword: (updateCallback, reason) => {
        _promptPassword(file.name, reason,
          pw  => updateCallback(pw),
          ()  => {
            _cancelled = true;
            task.destroy();
            reject(new Error('cancelled'));
            const c = document.getElementById('compareOptions');
            if (c) _renderInitUI(c);
          }
        );
      },
    });
    task.promise.then(resolve).catch(err => {
      if (_cancelled) { reject(new Error('cancelled')); return; }
      reject(err);
    });
  });
}

function _promptPassword(filename, reason, onSubmit, onCancel) {
  const container = document.getElementById('compareOptions');
  if (!container) { onCancel(); return; }

  // 1 = NEED_PASSWORD, 2 = INCORRECT_PASSWORD
  const isRetry   = reason === 2;
  const shortName = filename.length > 32 ? filename.slice(0, 29) + '…' : filename;

  container.innerHTML = `
    <div style="padding:24px 20px;border:1px solid var(--border);border-radius:12px;
      background:var(--surface);max-width:380px;margin:0 auto;text-align:center;">
      <div style="font-size:28px;margin-bottom:10px;">🔒</div>
      <p style="margin:0 0 4px;font-size:15px;font-weight:700;color:var(--text);">${_esc(t('cmpx_pw_title'))}</p>
      <p style="margin:0 0 16px;font-size:12px;color:var(--text2);word-break:break-all;">${_esc(shortName)}</p>
      ${isRetry ? `
        <div style="margin:0 0 14px;padding:8px 10px;background:var(--red-light);
          border:1px solid var(--red);border-radius:6px;font-size:13px;color:var(--red);">
          ${_esc(t('cmpx_pw_wrong'))}
        </div>` : ''}
      <input id="pwInput" type="password" placeholder="${_esc(t('cmpx_pw_placeholder'))}" autocomplete="current-password"
        style="width:100%;box-sizing:border-box;padding:9px 12px;margin-bottom:12px;
          border:1px solid var(--border);border-radius:8px;font-size:14px;font-family:inherit;
          background:var(--bg);color:var(--text);outline:none;text-align:left;">
      <div style="display:flex;gap:8px;justify-content:flex-end;">
        <button id="pwCancel" type="button" style="padding:8px 16px;border:1px solid var(--border);
          border-radius:8px;background:var(--bg);color:var(--text);font-size:13px;font-weight:600;
          cursor:pointer;font-family:inherit;">${_esc(t('cmpx_cancel'))}</button>
        <button id="pwOpen" type="button" style="padding:8px 16px;border:none;border-radius:8px;
          background:var(--green);color:#fff;font-size:13px;font-weight:600;
          cursor:pointer;font-family:inherit;">${_esc(t('cmpx_open'))}</button>
      </div>
    </div>`;

  const input = container.querySelector('#pwInput');
  input.focus();

  const submit = () => {
    const pw = input.value;
    if (!pw) { input.focus(); return; }
    onSubmit(pw);
  };

  input.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); });
  container.querySelector('#pwOpen').addEventListener('click', submit);
  container.querySelector('#pwCancel').addEventListener('click', onCancel);
}

async function _extractPageText(doc, pageNum) {
  const page = await doc.getPage(pageNum);
  const { items } = await page.getTextContent();
  return items.map(item => (item.str ?? '') + (item.hasEOL ? ' ' : ''))
    .join('').normalize('NFC').replace(/\s+/g, ' ').trim();
}

function _readAlignmentText(doc, pageNum) {
  // Visual Compare remains usable when a page has no readable text layer.
  return _cancelled ? '' : _extractPageText(doc, pageNum).catch(() => '');
}

async function _pageSignature(doc, pageNum) {
  const canvas = await _renderPage(doc, pageNum, 0.25);
  const { width, height } = canvas;
  try {
    const pixels = canvas.getContext('2d').getImageData(0, 0, width, height).data;
    let hash = 2166136261;
    for (const value of pixels) hash = Math.imul(hash ^ value, 16777619);
    return `${width}:${height}:${hash}`;
  } finally {
    _freeCanvas(canvas);
  }
}

async function _renderPage(doc, pageNum, scale = RENDER_SCALE) {
  const page    = await doc.getPage(pageNum);
  const vp      = page.getViewport({ scale });
  const canvas  = document.createElement('canvas');
  canvas.width  = Math.max(1, Math.round(vp.width));
  canvas.height = Math.max(1, Math.round(vp.height));
  await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
  return canvas;
}

// ── Pixel diff ────────────────────────────────────────────────────────────────

function _buildDiff(canvasA, canvasB) {
  const w = Math.max(canvasA.width,  canvasB.width);
  const h = Math.max(canvasA.height, canvasB.height);

  const ctxA = _normaliseCanvas(canvasA, w, h);
  const ctxB = canvasA === canvasB ? ctxA : _normaliseCanvas(canvasB, w, h);
  const imgA = ctxA.getImageData(0, 0, w, h);
  const imgB = ctxB === ctxA ? imgA : ctxB.getImageData(0, 0, w, h);

  // Free normalised copies now that we have their pixel data
  _freeCanvas(ctxA.canvas);
  if (ctxB !== ctxA) _freeCanvas(ctxB.canvas);

  const dA    = imgA.data;
  const dB    = imgB.data;

  const diffCanvas  = document.createElement('canvas');
  diffCanvas.width  = w;
  diffCanvas.height = h;
  const diffCtx     = diffCanvas.getContext('2d');
  const diffImg     = diffCtx.createImageData(w, h);
  const dDiff       = diffImg.data;

  let changed = 0;
  const total = w * h;

  for (let i = 0; i < dA.length; i += 4) {
    const dr = Math.abs(dA[i]   - dB[i]);
    const dg = Math.abs(dA[i+1] - dB[i+1]);
    const db = Math.abs(dA[i+2] - dB[i+2]);
    if (dr > DIFF_THRESHOLD || dg > DIFF_THRESHOLD || db > DIFF_THRESHOLD) {
      dDiff[i]   = 220;
      dDiff[i+1] = 50;
      dDiff[i+2] = 50;
      dDiff[i+3] = 220;
      changed++;
    } else {
      const avg  = Math.round(dA[i] * 0.299 + dA[i+1] * 0.587 + dA[i+2] * 0.114);
      dDiff[i]   = avg;
      dDiff[i+1] = avg;
      dDiff[i+2] = avg;
      dDiff[i+3] = 160;
    }
  }

  diffCtx.putImageData(diffImg, 0, 0);
  return { canvas: diffCanvas, diffPct: total > 0 ? (changed / total * 100) : 0 };
}

function _normaliseCanvas(src, w, h) {
  const dst = document.createElement('canvas');
  dst.width  = w;
  dst.height = h;
  const ctx  = dst.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(src, 0, 0);
  return ctx;
}

// ── Canvas / URL helpers ──────────────────────────────────────────────────────

function _canvasToURL(canvas) {
  return new Promise(resolve =>
    canvas.toBlob(blob => resolve(URL.createObjectURL(blob)), 'image/jpeg', 0.9)
  );
}

function _freeCanvas(canvas) {
  if (canvas) { canvas.width = 0; canvas.height = 0; }
}

function _revokePageData() {
  const seen = new Set();
  for (const p of _pageData) {
    for (const url of [p.urlLeft, p.urlRight, p.urlDiff]) {
      if (url && !seen.has(url)) { URL.revokeObjectURL(url); seen.add(url); }
    }
  }
}

function _isChangedPage({ diffPct, textUnavailable }) {
  return !textUnavailable && diffPct !== 0;
}

// ── Page limit choice ─────────────────────────────────────────────────────────

function _showPageLimitChoice(rawMax) {
  return new Promise(resolve => {
    _resolveChoice = resolve;
    const container = document.getElementById('compareOptions');
    if (!container) { resolve(PAGE_LIMIT); return; }

    container.innerHTML = `
      <div style="padding:16px;border:1px solid var(--border);border-radius:10px;background:var(--surface);">
        <p style="margin:0 0 6px;font-size:14px;font-weight:600;color:var(--text);">${_esc(t('cmpx_large_title'))}</p>
        <p style="margin:0 0 14px;font-size:13px;color:var(--text2);">
          ${t('cmpx_large_body', { n: rawMax })}
        </p>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button id="cmpAll" type="button" style="
            padding:8px 16px;border:1px solid var(--border);border-radius:8px;
            background:var(--bg);color:var(--text);font-size:13px;font-weight:600;
            cursor:pointer;font-family:inherit;">
            ${_esc(t('cmpx_all_pages', { n: rawMax }))}
          </button>
          <button id="cmpFirst" type="button" style="
            padding:8px 16px;border:none;border-radius:8px;
            background:var(--green);color:#fff;font-size:13px;font-weight:600;
            cursor:pointer;font-family:inherit;">
            ${_esc(t('cmpx_first_pages', { n: PAGE_LIMIT }))}
          </button>
        </div>
      </div>`;

    container.querySelector('#cmpAll').addEventListener('click', () => {
      _resolveChoice = null; resolve(rawMax);
    });
    container.querySelector('#cmpFirst').addEventListener('click', () => {
      _resolveChoice = null; resolve(PAGE_LIMIT);
    });
  });
}

// ── Streaming result display ──────────────────────────────────────────────────

function _initResultsContainer(textOnly) {
  const container = document.getElementById('compareOptions');
  if (!container) return;

  let headerMsg = '';
  if (_n1 !== _n2) {
    headerMsg = `<div style="margin-bottom:12px;padding:10px 14px;background:#fff7ed;border:1px solid #fed7aa;border-radius:8px;font-size:13px;color:#92400e;">
      ${_esc(t('cmpx_count_differs', { a: _truncName(_files[0].name), na: tp(_n1, 'page_count_one', 'page_count_many'), b: _truncName(_files[1].name), nb: tp(_n2, 'page_count_one', 'page_count_many') }))}
    </div>`;
  }

  container.innerHTML = `
    <div id="compareResults">
      ${headerMsg}
      ${_textModeOption()}
      ${textOnly ? '' : _modeSwitcherHTML()}
      <div id="compareLegend" style="display:${!textOnly && _viewMode === 'diff' ? 'flex' : 'none'};gap:14px;margin-bottom:10px;font-size:11px;color:var(--text2);">
        <span style="display:flex;align-items:center;gap:4px;">
          <span style="display:inline-block;width:12px;height:12px;border-radius:2px;flex-shrink:0;background:rgba(220,50,50,0.85);"></span>${_esc(t('cmpx_changed_pixels'))}
        </span>
        <span style="display:flex;align-items:center;gap:4px;">
          <span style="display:inline-block;width:12px;height:12px;border-radius:2px;flex-shrink:0;background:rgba(150,150,150,0.4);"></span>${_esc(t('cmpx_identical_content'))}
        </span>
      </div>
      <div id="compareSummary"></div>
      <div id="compareControls" style="display:none;margin-bottom:14px;"></div>
      <div id="comparePages"></div>
    </div>`;

  _bindTextModeOption(container);
  container.querySelectorAll('[data-cmode]').forEach(btn => {
    btn.addEventListener('click', () => {
      _viewMode = btn.dataset.cmode;
      _refreshModeUI(container);
    });
  });
}

function _appendPageCard(pageEntry) {
  const pagesEl = document.getElementById('comparePages');
  if (!pagesEl) return;
  const div = document.createElement('div');
  div.innerHTML = _pageCardHTML(pageEntry);
  pagesEl.appendChild(div.firstElementChild);
}

function _finalizeSummary() {
  const el = document.getElementById('compareSummary');
  if (!el || !_pageData.length) return;

  const total     = _pageData.length;
  const identical = _pageData.filter(p => p.diffPct === 0).length;
  const changed   = _pageData.filter(p => p.diffPct > 0).length;
  const onlyA     = _pageData.filter(p => p.leftPage && !p.rightPage).length;
  const onlyB     = _pageData.filter(p => !p.leftPage && p.rightPage).length;
  const unavailable = _pageData.filter(p => p.textUnavailable).length;

  const parts = [`<strong style="color:var(--text)">${_esc(tp(total, 'cmpx_page_compared', 'cmpx_pages_compared'))}</strong>`];
  if (identical > 0) parts.push(`<span style="color:#16a34a;">${_esc(t('cmpx_n_identical', { n: identical }))}</span>`);
  if (changed   > 0) parts.push(`<span style="color:var(--red);">&#x26A0;&#xFE0E; ${_esc(t('cmpx_n_changed', { n: changed }))}</span>`);
  if (onlyA     > 0) parts.push(`<span style="color:#92400e;">${_esc(t('cmpx_n_only_in', { n: onlyA, name: _tabLabel(0) }))}</span>`);
  if (onlyB     > 0) parts.push(`<span style="color:#92400e;">${_esc(t('cmpx_n_only_in', { n: onlyB, name: _tabLabel(1) }))}</span>`);
  if (unavailable > 0) parts.push(`<span style="color:var(--text2);">${_esc(t('cmpx_n_no_text', { n: unavailable }))}</span>`);

  el.innerHTML = `<div style="margin-bottom:12px;font-size:13px;color:var(--text2);">${parts.join('&nbsp;&nbsp;·&nbsp;&nbsp;')}</div>`;
}

function _buildControls() {
  const el = document.getElementById('compareControls');
  if (!el) return;

  _changedPageIndices = _pageData.filter(_isChangedPage).map(p => p.pageIndex);
  const totalChanged  = _changedPageIndices.length;
  const totalPages    = _pageData.length;
  if (totalChanged === 0) return;

  el.style.display = '';
  const btnStyle = `padding:5px 12px;border-radius:6px;font-size:12px;font-weight:600;cursor:pointer;font-family:inherit;`;

  el.innerHTML = `
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
      ${totalChanged < totalPages ? `
        <button id="cmpFilterBtn" type="button" style="${btnStyle}border:1px solid var(--border);background:var(--bg);color:var(--text);">
          ${_esc(t('cmpx_show_changed', { n: totalChanged }))}
        </button>` : ''}
      <div style="display:flex;gap:6px;align-items:center;margin-left:auto;">
        <button id="cmpPrev" type="button" style="${btnStyle}border:1px solid var(--border);background:var(--bg);color:var(--text);" aria-label="${_esc(t('cmpx_prev_aria'))}">${_esc(t('cmpx_prev'))}</button>
        <span id="cmpNavPos" style="font-size:12px;color:var(--text2);min-width:48px;text-align:center;">– / ${totalChanged}</span>
        <button id="cmpNext" type="button" style="${btnStyle}border:1px solid var(--border);background:var(--bg);color:var(--text);" aria-label="${_esc(t('cmpx_next_aria'))}">${_esc(t('cmpx_next'))}</button>
      </div>
    </div>`;

  const filterBtn = el.querySelector('#cmpFilterBtn');
  if (filterBtn) {
    filterBtn.addEventListener('click', () => {
      _filterActive = !_filterActive;
      filterBtn.textContent = _filterActive
        ? t('cmpx_show_all', { n: totalPages })
        : t('cmpx_show_changed', { n: totalChanged });
      filterBtn.style.background = _filterActive ? 'var(--green)' : 'var(--bg)';
      filterBtn.style.color      = _filterActive ? '#fff'         : 'var(--text)';
      filterBtn.style.border     = _filterActive ? 'none'         : '1px solid var(--border)';
      _applyFilter();
    });
  }

  el.querySelector('#cmpPrev').addEventListener('click', () => {
    _navIdx = _navIdx < 0
      ? totalChanged - 1
      : (_navIdx - 1 + totalChanged) % totalChanged;
    _updateNavDisplay(totalChanged);
    _scrollToChanged(_navIdx);
  });

  el.querySelector('#cmpNext').addEventListener('click', () => {
    _navIdx = _navIdx < 0
      ? 0
      : (_navIdx + 1) % totalChanged;
    _updateNavDisplay(totalChanged);
    _scrollToChanged(_navIdx);
  });
}

function _updateNavDisplay(total) {
  const pos = document.getElementById('cmpNavPos');
  if (!pos) return;
  pos.textContent = _navIdx >= 0
    ? `${_navIdx + 1} / ${total ?? _changedPageIndices.length}`
    : `– / ${total ?? _changedPageIndices.length}`;
}

function _scrollToChanged(idx) {
  const pageIndex = _changedPageIndices[idx];
  if (pageIndex == null) return;
  const card = document.querySelector(`[data-page="${pageIndex}"]`);
  if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function _applyFilter() {
  _pageData.forEach(p => {
    const card = document.querySelector(`[data-page="${p.pageIndex}"]`);
    if (!card) return;
    card.style.display = _filterActive && !_isChangedPage(p) ? 'none' : '';
  });
}

// ── Mode switcher & card rendering ───────────────────────────────────────────

function _modeSwitcherHTML() {
  return `
    <div style="display:flex;gap:6px;margin-bottom:12px;background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:4px;">
      ${['left', 'right', 'diff'].map(m => `
        <button data-cmode="${m}" type="button" style="
          flex:1;padding:6px 0;border:none;border-radius:6px;font-size:13px;font-weight:600;
          cursor:pointer;font-family:inherit;transition:background .15s,color .15s;
          ${_viewMode === m
            ? 'background:var(--green);color:#fff;'
            : 'background:transparent;color:var(--text2);'
          }">
          ${_esc(m === 'left' ? _tabLabel(0) : m === 'right' ? _tabLabel(1) : t('cmpx_differences'))}
        </button>`).join('')}
    </div>`;
}

function _pageCardHTML(page) {
  const { urlLeft, urlRight, urlDiff, diffPct, pageIndex, leftPage, rightPage, textOnly } = page;
  const hasA = leftPage !== null;
  const hasB = rightPage !== null;
  const title = hasA && hasB && leftPage !== rightPage
    ? `${_tabLabel(0)} · ${t('cmpx_page', { n: leftPage })} → ${_tabLabel(1)} · ${t('cmpx_page', { n: rightPage })}`
    : t('cmpx_page', { n: leftPage ?? rightPage });

  let badge = '';
  if (!hasA)      badge = `<span style="font-size:11px;padding:2px 7px;background:#fef3c7;color:#92400e;border-radius:4px;font-weight:600;">${_esc(t('cmpx_only_in', { name: _tabLabel(1) }))}</span>`;
  else if (!hasB) badge = `<span style="font-size:11px;padding:2px 7px;background:#fef3c7;color:#92400e;border-radius:4px;font-weight:600;">${_esc(t('cmpx_only_in', { name: _tabLabel(0) }))}</span>`;
  else if (page.textUnavailable) badge = `<span>${_esc(t('cmpx_no_text'))}</span>`;
  else if (diffPct !== null) {
    const changed = textOnly ? t('cmpx_text_changed') : t('cmpx_pct_changed', { pct: diffPct < 0.1 ? '< 0.1' : diffPct.toFixed(1) });
    badge = !_isChangedPage(page)
      ? `<span style="font-size:11px;padding:2px 7px;background:#dcfce7;color:#166534;border-radius:4px;font-weight:600;">${_esc(t(textOnly ? 'cmpx_text_identical' : 'cmpx_identical'))}</span>`
      : `<span style="font-size:11px;padding:2px 7px;background:#fee2e2;color:#991b1b;border-radius:4px;font-weight:600;">${_esc(changed)}</span>`;
  }

  const dataUrl = _getPageUrl({ urlLeft, urlRight, urlDiff, hasA, hasB });

  return `
    <div class="compare-page-card" data-page="${pageIndex}" style="
      margin-bottom:16px;padding:12px;
      border:1px solid var(--border);border-radius:10px;background:var(--surface);">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
        <span style="font-size:13px;font-weight:600;color:var(--text);">${_esc(title)}</span>
        ${badge}
      </div>
      <div class="compare-canvas-wrap" style="text-align:center;background:var(--bg);border-radius:6px;padding:8px;overflow:auto;">
        ${textOnly ? _textComparisonHTML(page) : dataUrl
          ? `<img src="${dataUrl}" alt="${_esc(t('cmpx_page', { n: leftPage ?? rightPage }))}" style="max-width:100%;height:auto;border-radius:4px;">`
          : `<div style="padding:24px;color:var(--text3);font-size:13px;">${_esc(t('cmpx_page_missing'))}</div>`
        }
      </div>
    </div>`;
}

function _textComparisonHTML({ leftText, rightText, leftPage, rightPage, diffPct, textUnavailable }) {
  if (textUnavailable) return '';
  if (diffPct === 0) return '';

  const left = Array.from(leftText);
  const right = Array.from(rightText);
  let prefix = 0;
  while (prefix < left.length && prefix < right.length && left[prefix] === right[prefix]) prefix++;
  let suffix = 0;
  while (suffix < left.length - prefix && suffix < right.length - prefix
      && left[left.length - 1 - suffix] === right[right.length - 1 - suffix]) suffix++;

  return `<div style="display:flex;flex-wrap:wrap;gap:12px;text-align:start;overflow-wrap:anywhere;">
    ${[left, right].map((chars, i) => {
      if (!(i ? rightPage : leftPage)) return '';
      const start = Math.max(0, prefix - 60);
      const end = chars.length - suffix;
      const after = Math.min(chars.length, end + 60);
      return `<div style="flex:1 1 220px;min-width:0;">
        <strong>${_esc(_tabLabel(i))}</strong>
        <p dir="auto">${chars.length ? `${start ? '…' : ''}${_esc(chars.slice(start, prefix).join(''))}<mark>${_esc(chars.slice(prefix, end).join(''))}</mark>${_esc(chars.slice(end, after).join(''))}${after < chars.length ? '…' : ''}` : _esc(t('cmpx_no_text'))}</p>
      </div>`;
    }).join('')}
  </div>`;
}

function _getPageUrl({ urlLeft, urlRight, urlDiff, hasA, hasB }) {
  if (_viewMode === 'left')  return hasA ? urlLeft  : null;
  if (_viewMode === 'right') return hasB ? urlRight : null;
  return urlDiff ?? null;
}

function _refreshModeUI(container) {
  container.querySelectorAll('[data-cmode]').forEach(btn => {
    const active = btn.dataset.cmode === _viewMode;
    btn.style.background = active ? 'var(--green)' : 'transparent';
    btn.style.color      = active ? '#fff' : 'var(--text2)';
  });

  // Legend is only meaningful in Differences mode
  const leg = document.getElementById('compareLegend');
  if (leg) leg.style.display = _viewMode === 'diff' ? 'flex' : 'none';

  _pageData.forEach(p => {
    const card = container.querySelector(`[data-page="${p.pageIndex}"]`);
    if (!card) return;
    const wrap = card.querySelector('.compare-canvas-wrap');
    if (!wrap) return;
    const hasA = p.urlLeft  !== null;
    const hasB = p.urlRight !== null;
    const url  = _getPageUrl({ ...p, hasA, hasB });
    wrap.innerHTML = url
      ? `<img src="${url}" alt="${_esc(t('cmpx_page', { n: p.pageIndex }))}" style="max-width:100%;height:auto;border-radius:4px;">`
      : `<div style="padding:24px;color:var(--text3);font-size:13px;">${_esc(t('cmpx_page_missing'))}</div>`;
  });
}

// ── UI helpers ────────────────────────────────────────────────────────────────

function _infoBoxHTML(msg) {
  return `<div style="padding:14px 16px;border:1px solid var(--border);border-radius:10px;background:var(--surface);font-size:13px;color:var(--text2);">${msg}</div>`;
}

function _updateProgress(pct, label) {
  const fill = document.getElementById('progressFill');
  const lbl  = document.getElementById('progressLabel');
  const bar  = document.getElementById('progressBar');
  if (bar)  bar.hidden  = false;
  if (fill) fill.style.width = pct + '%';
  if (lbl)  lbl.textContent  = label;
}

function _truncName(name) {
  return name.length > 40 ? name.slice(0, 37) + '…' : name;
}

function _tabLabel(idx) {
  const name = _files[idx]?.name ?? t('cmpx_file', { n: idx + 1 });
  return name.length > 20 ? name.slice(0, 17) + '…' : name;
}

function _esc(str) {
  const d = document.createElement('div');
  d.textContent = str;
  return d.innerHTML;
}
