// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// ============================================================
//  extractUI.js — Extract Pages options panel
//
//  Two-column layout: left options panel + right thumbnail grid.
//  Renders real PDF thumbnails via PDF.js.
//  Supports both single-file and separate-files modes.
// ============================================================

import { loadPdfJs }                        from './pdf2jpgUI.js';
import { parseRange, pagesToRangeString }   from './pageSelectorUtils.js';
import {
  wmRemoveHtml, bindWmRemove, resetWmRemove, getWmRemove,
} from './watermarkRemoveUI.js';
import { t, tp } from './i18n.js';
import { esc } from './utils.js';
import { isBlankPage } from './blankPage.js';
import { showDamaged } from './damagedPanel.js';
import { showToast } from './ui.js';

const THUMBS_PER_PAGE = 16;   // 4-column grid of 4 rows
const THUMB_SCALE     = 0.18;
// Sanity ceiling on page count — pdf.js's own page-tree traversal already
// resists naive /Count inflation and repeated-Kids-reference tricks (tested
// directly, not assumed), but this is still cheap defense-in-depth against
// `Array.from({length: _pageCount})` below ever running on an absurd value
// from a source we don't fully control the future behavior of.
const MAX_PAGES        = 20000;

let _pageCount     = 0;
let _selectedPages = new Set();
let _mode          = 'single';
let _defaultMode   = 'single'; // this init's own configured default (see
                                // registerTool callers) — the target a
                                // full-selection reverts to, since it's
                                // 'separate' for the Split tool but must
                                // stay 'single' for the Extract Pages tool
let _modeTouched   = false;   // true once the user picks a mode themselves —
                               // an auto-suggested default should never
                               // override an explicit choice, only the
                               // other way around
let _reverse       = false;
// 'parts' mode: page numbers after which a new file starts (2026-12-25 —
// people re-ran Split up to 69 times on one file, one range per run)
let _cuts          = new Set();
// …or pages painted into files, in any order ('paint' tool): page → file index
let _partTool      = 'cut';
let _paint         = new Map();
let _activeFile    = 0;
let _fileCount     = 1;
let _lastPainted   = 0;
let _drag          = null;
let _suppressClick = false;
let _thumbPage     = 0;       // 0-based current thumbnail page
let _pdfDoc        = null;
let _thumbsCache   = new Map(); // pageNum → canvas
let _container     = null;
let _renderGen     = 0;
let _rangeTimer;

// ── Public API ────────────────────────────────────────────────

export function getExtractParams() {
  if (_rangeTimer !== undefined) _applyRange();
  const pages = [..._selectedPages].sort((a, b) => a - b);
  if (_mode === 'parts') {
    return { pages, mode: 'groups', groups: _groups(), partTool: _partTool, removeWatermarks: getWmRemove() };
  }
  return {
    pages:            _reverse ? [...pages].reverse() : pages,
    mode:             _mode,
    removeWatermarks: getWmRemove(),
  };
}

export async function initExtractOptions(file, defaultMode = 'single') {
  _clearPendingRange();
  _container = document.getElementById('splitOptions');
  if (!_container) return;

  // Real race (same class as pdf2jpg's, see pdf2jpgUI.js's own comment on
  // this exact pattern): files.js's addFiles() enables #mergeBtn generically
  // right after this function starts (in the same synchronous call stack,
  // via renderList() running just after the 'pdfree:files-added' dispatch
  // that triggered this init) — but _selectedPages below only gets
  // populated once pdf.js finishes loading + parsing (async, further down).
  // A click in that window silently failed toolRegistrations.js's
  // `pages.length === 0` validation for both split and extract (they share
  // this function) — verified live on production for both tools before
  // this fix. A same-tick synchronous disable here does NOT work (verified
  // for pdf2jpg) — renderList()'s enable runs right after in the same
  // stack and undoes it; queueMicrotask() defers past that.
  const mergeBtn = document.getElementById('mergeBtn');
  if (mergeBtn) queueMicrotask(() => { mergeBtn.disabled = true; });

  _pageCount     = 0;
  _selectedPages = new Set();
  _mode          = defaultMode;
  _cuts          = new Set();
  _partTool      = 'cut';
  _paint         = new Map();
  _activeFile    = 0;
  _fileCount     = 1;
  _defaultMode   = defaultMode;
  _modeTouched   = false;
  _reverse       = false;
  _thumbPage     = 0;
  _thumbsCache   = new Map();
  _pdfDoc        = null;
  resetWmRemove();

  _container.style.display = '';
  _container.innerHTML = `<div class="split-loading">${t('ext_loading')}</div>`;

  const myGen = ++_renderGen;

  try {
    await loadPdfJs();
    if (myGen !== _renderGen) return;

    // repaired (or decrypted) bytes when there are some — see damagedPanel.js;
    // else the file is read in pieces, only those the pages drawn need: a
    // copy of the whole file sat in pdf.js the whole time (a 484 MB PDF: the
    // tab 1 074 → 377 MB after adding it, thumbnails 3.7 → 1.3 s, 2026-12-26)
    const source = file._decryptedBuffer
      ? { data: new Uint8Array(file._decryptedBuffer.slice(0)) }
      : _rangeSource(file);
    const task = window.pdfjsLib.getDocument({ isEvalSupported: false, ...source, verbosity: 0, disableJavaScript: true });
    source.range?.bindTask(task);
    _pdfDoc = await task.promise;
    if (myGen !== _renderGen) return;

    _pageCount = _pdfDoc.numPages;
    if (_pageCount > MAX_PAGES) {
      _container.innerHTML = `<div class="split-loading">${esc(t('ext_too_many_pages', { n: _pageCount }))}</div>`;
      // This file never had its own "re-enable once ready" logic before —
      // it relied entirely on files.js's generic enable staying in effect
      // forever, with toolRegistrations.js's validate() as the only real
      // gate (that's what made the disable above necessary in the first
      // place). Re-enable here so the too-many-pages error doesn't leave
      // the button stuck disabled with no path back.
      if (mergeBtn) mergeBtn.disabled = false;
      return;
    }
    _selectedPages = new Set(Array.from({ length: _pageCount }, (_, i) => i + 1));
    if (mergeBtn) mergeBtn.disabled = false;

    _container.innerHTML = _panelHTML();
    _bindEvents();
    _updateRangeInput();
    _updateSelCount();
    await _renderThumbPage(myGen);
  } catch {
    if (myGen !== _renderGen) return;
    // no pages listed → the button stays off: on it, "select at least one
    // page" was the only answer a damaged file got
    await showDamaged(_container, [file], () => initExtractOptions(file, _defaultMode), _defaultMode === 'separate' ? 'split' : 'extract');
  }
}

// pdf.js asks for byte ranges; they're read from the file (its copy, files.js)
// as asked. A file that can no longer be read stops the loading, so it ends
// where a failed read always did (the catch in initExtractOptions).
function _rangeSource(file) {
  const range = new window.pdfjsLib.PDFDataRangeTransport(file.size, new Uint8Array(0));
  let task = null;
  range.bindTask = t => { task = t; };
  range.requestDataRange = (begin, end) => {
    file.slice(begin, end).arrayBuffer()
      .then(bytes => range.onDataRange(begin, new Uint8Array(bytes)))
      .catch(() => task?.destroy());
  };
  return { range, length: file.size, rangeChunkSize: 1 << 18, disableAutoFetch: true, disableStream: true };
}

export function hideExtractOptions() {
  _clearPendingRange();
  ++_renderGen;
  if (_pdfDoc) { _pdfDoc.destroy(); _pdfDoc = null; }
  _thumbsCache.clear();
  if (_container) {
    _container.style.display = 'none';
    _container.innerHTML = '';
    _container = null;
  }
  resetWmRemove();
}

// ── HTML ──────────────────────────────────────────────────────

function _panelHTML() {
  const totalThumbPages = Math.ceil(_pageCount / THUMBS_PER_PAGE);
  const showPager       = totalThumbPages > 1;

  return `
    <div class="ext-layout">
      <div class="ext-panel">
        <div class="ext-section">
          <div class="ext-section__title">
            <span class="ext-step">1</span>${t('ext_step_output_format')}
          </div>
          <div class="ext-modes">
            <label class="ext-mode ${_mode === 'single' ? 'ext-mode--active' : ''}">
              <input type="radio" name="extMode" value="single" ${_mode === 'single' ? 'checked' : ''}>
              <strong>${t('ext_mode_single')}</strong>
              <small>${t('ext_mode_single_desc')}</small>
            </label>
            <label class="ext-mode ${_mode === 'separate' ? 'ext-mode--active' : ''}">
              <input type="radio" name="extMode" value="separate" ${_mode === 'separate' ? 'checked' : ''}>
              <strong>${t('ext_mode_separate')}</strong>
              <small>${t('ext_mode_separate_desc')}</small>
            </label>
            <label class="ext-mode ${_mode === 'parts' ? 'ext-mode--active' : ''}">
              <input type="radio" name="extMode" value="parts" ${_mode === 'parts' ? 'checked' : ''}>
              <strong>${t('ext_mode_parts')}</strong>
              <small>${t('ext_mode_parts_desc')}</small>
            </label>
          </div>
        </div>

        <div class="ext-section">
          <div class="ext-section__title">
            <span class="ext-step">2</span>${t('ext_step_select_pages')}
          </div>
          <div class="ext-range-row">
            <input type="text" id="extRangeInput" class="ext-range-input"
                   placeholder="${t('ext_range_placeholder')}">
            <button type="button" id="extRangeApply" class="ext-apply-btn">${t('ext_apply')}</button>
          </div>
          <div id="extRangeStatus" class="ext-range-status" role="status" aria-live="polite"></div>
          <div class="ext-quick-btns" id="extQuickBtns" ${_mode === 'parts' ? 'hidden' : ''}>
            <button type="button" class="ext-quick-btn" data-preset="all">${t('ext_preset_all')}</button>
            <button type="button" class="ext-quick-btn" data-preset="odd">${t('ext_preset_odd')}</button>
            <button type="button" class="ext-quick-btn" data-preset="even">${t('ext_preset_even')}</button>
            <button type="button" class="ext-quick-btn" data-preset="first">${t('ext_preset_first')}</button>
            <button type="button" class="ext-quick-btn" data-preset="last">${t('ext_preset_last')}</button>
            <button type="button" class="ext-quick-btn" data-preset="noblank">${t('ext_preset_noblank')}</button>
          </div>
        </div>

        <div class="ext-section">
          <div class="ext-section__title">
            <span class="ext-step">3</span>${t('ext_step_options')}
          </div>
          <label class="compress-preserve" id="extReverseRow" ${_mode === 'parts' ? 'hidden' : ''}>
            <input type="checkbox" id="extReverse">
            <span class="compress-preserve__box" aria-hidden="true"></span>
            <div class="compress-preserve__text">
              <strong>${t('ext_reverse')}</strong>
              <small>${t('ext_reverse_desc')}</small>
            </div>
          </label>
          ${wmRemoveHtml()}
        </div>
      </div>

      <div class="ext-thumbs-col">
        <div class="ext-parts" id="extParts" ${_mode === 'parts' ? '' : 'hidden'}>
          <div class="ext-part-tools" role="group">
            <button type="button" class="ext-part-tool" data-tool="cut" aria-pressed="${_partTool === 'cut'}">${t('ext_tool_cut')}</button>
            <button type="button" class="ext-part-tool" data-tool="paint" aria-pressed="${_partTool === 'paint'}">${t('ext_tool_paint')}</button>
          </div>
          <div class="ext-every" id="extEvery" ${_partTool === 'cut' ? '' : 'hidden'}>
            <label for="extEveryN">${t('ext_every_n_label')}</label>
            <input type="number" id="extEveryN" class="ext-every-input" min="1" step="1" inputmode="numeric" value="10">
            <button type="button" id="extEveryApply" class="ext-apply-btn">${t('ext_apply')}</button>
          </div>
          <small class="ext-parts-hint" id="extCutHint" ${_partTool === 'cut' && !_cuts.size ? '' : 'hidden'}>${t('ext_cut_hint')}</small>
          <div class="ext-palette" id="extPalette" ${_partTool === 'paint' ? '' : 'hidden'}>
            <div class="ext-palette-files" id="extPaletteFiles"></div>
            <small class="ext-parts-hint">${t('ext_paint_hint')}</small>
          </div>
        </div>
        <div class="ext-thumbs-grid" id="extThumbsGrid">
          <div class="split-loading">${t('ext_rendering_thumbs')}</div>
        </div>
        ${showPager ? `
        <div class="ext-pager">
          <button type="button" id="extPrevThumb" class="ext-pager-btn" disabled>‹</button>
          <span id="extPagerLabel" class="ext-pager-label">1 / ${totalThumbPages}</span>
          <button type="button" id="extNextThumb" class="ext-pager-btn">›</button>
        </div>` : ''}
        <div class="ext-sel-bar">
          <span id="extSelCount" class="ext-sel-count"></span>
          <button type="button" id="extClearSel" class="ext-clear-btn">${t('ext_clear')}</button>
        </div>
      </div>
    </div>
  `;
}

// ── Events ────────────────────────────────────────────────────

function _bindEvents() {
  _container.querySelectorAll('input[name="extMode"]').forEach(r => {
    r.addEventListener('change', e => {
      const wasParts = _mode === 'parts';
      _mode        = e.target.value;
      _modeTouched = true;
      _container.querySelectorAll('.ext-mode').forEach(el => {
        el.classList.toggle('ext-mode--active', el.querySelector('input').value === _mode);
      });
      if (wasParts !== (_mode === 'parts')) _enterParts();
    });
  });

  document.getElementById('extRangeApply')?.addEventListener('click', _applyRange);
  // Applied as it's typed, not only on Enter/Apply: typing "3-5" and seeing
  // nothing change drew repeated clicks into the field (41 rage clicks from
  // China in a month). Not mid-composition — a Chinese/Japanese keyboard's
  // Enter commits the characters being typed.
  const rangeInput = document.getElementById('extRangeInput');
  rangeInput?.addEventListener('input', e => {
    if (e.isComposing) return;
    _clearPendingRange();
    _rangeTimer = setTimeout(_applyRange, 400);
  });
  rangeInput?.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.isComposing) _applyRange();
  });

  _container.querySelectorAll('.ext-quick-btn').forEach(btn => {
    btn.addEventListener('click', () => (btn.dataset.preset === 'noblank' ? _selectNonBlank(btn) : _applyPreset(btn.dataset.preset)));
  });

  document.getElementById('extReverse')?.addEventListener('change', e => {
    _reverse = e.target.checked;
  });

  bindWmRemove();

  document.getElementById('extEveryApply')?.addEventListener('click', _applyEveryN);
  _container.querySelectorAll('.ext-part-tool').forEach(btn => btn.addEventListener('click', () => _setPartTool(btn.dataset.tool)));
  _renderPalette();
  // a mouse drag across thumbnails paints them all (a finger scrolls instead)
  const grid = document.getElementById('extThumbsGrid');
  grid?.addEventListener('pointerdown', e => {
    if (_mode !== 'parts' || _partTool !== 'paint' || e.pointerType !== 'mouse' || e.button !== 0 || e.shiftKey) return;
    const card = e.target.closest('.ext-thumb-card');
    if (!card) return;
    const p = parseInt(card.dataset.page);
    _drag = { erase: _paint.get(p) === _activeFile, start: p, moved: false };
  });
  grid?.addEventListener('pointermove', e => {
    if (!_drag || !(e.buttons & 1)) return;
    const p = parseInt(document.elementFromPoint(e.clientX, e.clientY)?.closest('.ext-thumb-card')?.dataset.page);
    if (!p || (p === _drag.start && !_drag.moved)) return;
    if (!_drag.moved) { _paintPage(_drag.start, _drag.erase); _drag.moved = true; }
    _paintPage(p, _drag.erase);
    _lastPainted = p;
    _afterPaint();
  });
  window.addEventListener('pointerup', () => {
    // the click a drag ends with is not a pick — but when the drag ends on
    // another page the browser sends none, so the flag can't wait for it
    if (_drag?.moved) { _suppressClick = true; setTimeout(() => { _suppressClick = false; }, 0); }
    _drag = null;
  });
  document.getElementById('extEveryN')?.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); _applyEveryN(); }
  });

  document.getElementById('extClearSel')?.addEventListener('click', () => {
    _selectedPages.clear();
    _cuts.clear();
    _paint.clear();
    _refreshThumbSelections();
    _updateSelCount();
    _updateRangeInput();
  });

  document.getElementById('extPrevThumb')?.addEventListener('click', async () => {
    if (_thumbPage > 0) { _thumbPage--; await _gotoThumbPage(); }
  });
  document.getElementById('extNextThumb')?.addEventListener('click', async () => {
    const max = Math.ceil(_pageCount / THUMBS_PER_PAGE) - 1;
    if (_thumbPage < max) { _thumbPage++; await _gotoThumbPage(); }
  });
}

// ── Thumbnails ────────────────────────────────────────────────

async function _renderThumbPage(gen) {
  const grid = document.getElementById('extThumbsGrid');
  if (!grid || !_pdfDoc) return;

  const start = _thumbPage * THUMBS_PER_PAGE + 1;
  const end   = Math.min(start + THUMBS_PER_PAGE - 1, _pageCount);

  grid.innerHTML = '';
  for (let p = start; p <= end; p++) {
    const card    = document.createElement('div');
    card.className = 'ext-thumb-card' + (_selectedPages.has(p) ? ' ext-thumb-card--sel' : '');
    card.dataset.page = p;

    const placeholder = document.createElement('div');
    placeholder.className = 'ext-thumb-placeholder';
    placeholder.textContent = p;
    card.appendChild(placeholder);

    const label = document.createElement('span');
    label.className = 'ext-thumb-label';
    label.textContent = p;
    card.appendChild(label);

    if (_mode === 'parts' && p < _pageCount) card.appendChild(_cutButton(p));

    card.addEventListener('click', e => _onCardClick(p, e));
    // a page is a button: Tab to it, Enter or Space picks (or paints) it
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', t('ext_page_n', { n: p }));
    card.addEventListener('keydown', e => {
      if (e.target !== card || (e.key !== 'Enter' && e.key !== ' ')) return;
      e.preventDefault();
      _onCardClick(p, e);
    });
    grid.appendChild(card);

    _renderThumb(p, card, gen);
  }
  _refreshParts();
}

async function _renderThumb(pageNum, card, gen) {
  if (_thumbsCache.has(pageNum)) {
    const src    = _thumbsCache.get(pageNum);
    const canvas = document.createElement('canvas');
    canvas.width  = src.width;
    canvas.height = src.height;
    canvas.getContext('2d').drawImage(src, 0, 0);
    _insertCanvas(card, canvas);
    return;
  }
  try {
    const page   = await _pdfDoc.getPage(pageNum);
    if (gen !== _renderGen) return;
    const vp     = page.getViewport({ scale: THUMB_SCALE });
    const canvas = document.createElement('canvas');
    canvas.width  = Math.round(vp.width);
    canvas.height = Math.round(vp.height);
    await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
    // the page's pictures, decoded at full size for this small drawing, go —
    // the drawing is kept in _thumbsCache and the page is never drawn again
    // (an 81 MB scan: 16 thumbnails held 1.3 GB in the tab, 0.8 GB with this;
    // the thumbnails as fast, 2026-12-26)
    page.cleanup();
    if (gen !== _renderGen) return;
    _thumbsCache.set(pageNum, canvas);
    _insertCanvas(card, canvas);
  } catch (_) { /* render errors are non-fatal */ }
}

function _insertCanvas(card, canvas) {
  const placeholder = card.querySelector('.ext-thumb-placeholder');
  if (placeholder) placeholder.remove();
  card.insertBefore(canvas, card.querySelector('.ext-thumb-label'));
}

async function _gotoThumbPage() {
  const gen = _renderGen;
  await _renderThumbPage(gen);
  _updatePager();
}

function _updatePager() {
  const total = Math.ceil(_pageCount / THUMBS_PER_PAGE);
  const label = document.getElementById('extPagerLabel');
  if (label) label.textContent = `${_thumbPage + 1} / ${total}`;
  const prev = document.getElementById('extPrevThumb');
  const next = document.getElementById('extNextThumb');
  if (prev) prev.disabled = _thumbPage === 0;
  if (next) next.disabled = _thumbPage >= total - 1;
}

// ── Selection ─────────────────────────────────────────────────

function _togglePage(p) {
  if (_selectedPages.has(p)) { _selectedPages.delete(p); }
  else                        { _selectedPages.add(p);    }
  _container?.querySelector(`.ext-thumb-card[data-page="${p}"]`)
    ?.classList.toggle('ext-thumb-card--sel', _selectedPages.has(p));
  _container?.querySelector(`.ext-thumb-card[data-page="${p}"]`)?.setAttribute('aria-pressed', String(_selectedPages.has(p)));
  _refreshParts();
  _updateSelCount();
  _updateRangeInput();
  _maybeSuggestMode();
}

function _refreshThumbSelections() {
  _container?.querySelectorAll('.ext-thumb-card').forEach(card => {
    const sel = _selectedPages.has(parseInt(card.dataset.page));
    card.classList.toggle('ext-thumb-card--sel', sel);
    card.setAttribute('aria-pressed', String(sel));
  });
  _refreshParts();
}

// ── Parts ('parts' mode) ──────────────────────────────────────

// The files the person will get: the selected pages in order, a new file
// after every cut and wherever a page is left out.
function _groups() {
  if (_partTool === 'paint') {
    const files = Array.from({ length: _fileCount }, () => []);
    for (const [p, f] of _paint) files[f]?.push(p);
    return files.map(f => f.sort((a, b) => a - b)).filter(f => f.length);
  }
  const pages = [..._selectedPages].sort((a, b) => a - b);
  const groups = [];
  pages.forEach((p, i) => {
    if (i === 0 || _cuts.has(pages[i - 1]) || p !== pages[i - 1] + 1) groups.push([]);
    groups[groups.length - 1].push(p);
  });
  return groups;
}

function _cutButton(p) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'ext-cut-btn';
  btn.textContent = '✂';
  btn.setAttribute('aria-label', t('ext_cut_after', { n: p }));
  btn.setAttribute('aria-pressed', String(_cuts.has(p)));
  btn.addEventListener('click', e => {
    e.stopPropagation();   // a cut is not a page pick
    if (_cuts.has(p)) _cuts.delete(p); else _cuts.add(p);
    _refreshParts();
    _updateSelCount();
    _updateRangeInput();
  });
  return btn;
}

// Each file in its own colour, its number on its first page, a bar where it ends.
function _refreshParts() {
  const parts = _mode === 'parts';
  const hint = document.getElementById('extCutHint');
  if (hint) hint.hidden = !(parts && _partTool === 'cut' && !_cuts.size);
  const partOf = new Map();
  if (parts && _partTool === 'paint') {
    // colours and numbers follow the file the person painted, not the order
    for (const [p, f] of _paint) partOf.set(p, { i: f, first: false });
    for (let f = 0; f < _fileCount; f++) {
      const first = Math.min(...[..._paint].filter(([, x]) => x === f).map(([p]) => p));
      if (partOf.has(first)) partOf.get(first).first = true;
    }
  } else if (parts) _groups().forEach((g, i) => g.forEach((p, k) => partOf.set(p, { i, first: k === 0 })));
  _container?.querySelectorAll('.ext-thumb-card').forEach(card => {
    const p = parseInt(card.dataset.page);
    const part = partOf.get(p);
    for (let c = 0; c < 6; c++) card.classList.toggle(`ext-part-${c}`, !!part && part.i % 6 === c);
    card.classList.toggle('ext-thumb-card--cut', parts && _cuts.has(p) && _selectedPages.has(p));
    card.classList.toggle('ext-thumb-card--out', parts && !part);
    // every page says its file — 16 thumbnails a screen hid where a part began;
    // the part's first page filled, the others outlined
    let badge = card.querySelector('.ext-part-badge');
    if (part) {
      if (!badge) { badge = document.createElement('span'); badge.className = 'ext-part-badge'; card.appendChild(badge); }
      badge.textContent = t('ext_part_n', { n: part.i + 1 });
      badge.classList.toggle('ext-part-badge--start', part.first);
    } else badge?.remove();
    const cut = card.querySelector('.ext-cut-btn');
    if (cut) { cut.setAttribute('aria-pressed', String(_cuts.has(p))); cut.hidden = _partTool !== 'cut'; }
  });
}

function _onCardClick(p, e) {
  if (_suppressClick) { _suppressClick = false; return; }
  if (_mode !== 'parts' || _partTool !== 'paint') { _togglePage(p); return; }
  if (e.shiftKey && _lastPainted) {
    const [a, b] = _lastPainted < p ? [_lastPainted, p] : [p, _lastPainted];
    for (let q = a; q <= b; q++) _paintPage(q, false);
  } else {
    _paintPage(p, _paint.get(p) === _activeFile);
  }
  _lastPainted = p;
  _afterPaint();
}

function _paintPage(p, erase) {
  if (erase) _paint.delete(p); else _paint.set(p, _activeFile);
}

function _afterPaint() {
  _selectedPages = new Set(_paint.keys());
  _refreshThumbSelections();
  _updateSelCount();
  _updateRangeInput();
}

function _renderPalette() {
  const box = document.getElementById('extPaletteFiles');
  if (!box) return;
  box.innerHTML = '';
  for (let f = 0; f < _fileCount; f++) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `ext-palette-file ext-part-${f % 6}`;
    btn.textContent = t('ext_part_n', { n: f + 1 });
    btn.setAttribute('aria-pressed', String(f === _activeFile));
    btn.addEventListener('click', () => { _activeFile = f; _renderPalette(); });
    box.appendChild(btn);
  }
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'ext-palette-add';
  add.textContent = t('ext_file_new');
  add.addEventListener('click', () => { _activeFile = _fileCount++; _renderPalette(); });
  box.appendChild(add);
}

// Scissors ↔ paint keep the same files: the parts become painted files, and
// painted files become parts in page order (a file in two places, two parts).
function _setPartTool(tool) {
  if (tool === _partTool) return;
  if (tool === 'paint') {
    _paint = new Map();
    _groups().forEach((g, i) => g.forEach(p => _paint.set(p, i)));
    _fileCount = Math.max(1, new Set(_paint.values()).size);
    _activeFile = 0;
  } else {
    const pages = [..._paint.keys()].sort((a, b) => a - b);
    _selectedPages = new Set(pages);
    _cuts = new Set(pages.filter((p, i) => i < pages.length - 1 && _paint.get(pages[i + 1]) !== _paint.get(p)));
  }
  _partTool = tool;
  _container?.querySelectorAll('.ext-part-tool').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.tool === tool)));
  const every = document.getElementById('extEvery'), palette = document.getElementById('extPalette');
  if (every) every.hidden = tool !== 'cut';
  if (palette) palette.hidden = tool !== 'paint';
  const inp = document.getElementById('extRangeInput');
  if (inp) inp.readOnly = tool === 'paint';   // painted files aren't typed
  const apply = document.getElementById('extRangeApply');
  if (apply) apply.hidden = tool === 'paint';
  _renderPalette();
  _refreshThumbSelections();
  _updateSelCount();
  _updateRangeInput();
}

// Switching into or out of 'parts': every page selected to begin with, the
// thumbnails drawn again with (or without) their scissors.
function _enterParts() {
  if (_mode === 'parts' && !_selectedPages.size) {
    _selectedPages = new Set(Array.from({ length: _pageCount }, (_, i) => i + 1));
  }
  const partsBox = document.getElementById('extParts');
  if (partsBox) partsBox.hidden = _mode !== 'parts';
  // odd/even/halves pick pages, not files — out of the way while cutting into files
  const quick = document.getElementById('extQuickBtns');
  if (quick) quick.hidden = _mode === 'parts';
  const inp = document.getElementById('extRangeInput');
  if (inp) inp.readOnly = _mode === 'parts' && _partTool === 'paint';
  const apply = document.getElementById('extRangeApply');
  if (apply) apply.hidden = _mode === 'parts' && _partTool === 'paint';
  // order within a part is the page order — reversing means nothing there
  const reverse = document.getElementById('extReverseRow');
  if (reverse) reverse.hidden = _mode === 'parts';
  _gotoThumbPage().then(_refreshThumbSelections);
  _updateSelCount();
  _updateRangeInput();
}

function _applyEveryN() {
  const n = parseInt(document.getElementById('extEveryN')?.value, 10);
  if (!Number.isFinite(n) || n < 1) return;
  _selectedPages = new Set(Array.from({ length: _pageCount }, (_, i) => i + 1));
  _cuts = new Set();
  for (let p = n; p < _pageCount; p += n) _cuts.add(p);
  _refreshThumbSelections();
  _updateSelCount();
  _updateRangeInput();
}

function _updateSelCount() {
  const n    = _mode === 'parts' ? _groups().length : _selectedPages.size;
  const text = _mode === 'parts' ? tp(n, 'ext_parts_one', 'ext_parts_many') : tp(n, 'ext_selected_one', 'ext_selected_many');
  for (const id of ['extSelCount', 'extRangeStatus']) {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  }
}

function _updateRangeInput() {
  _clearPendingRange();
  const inp = document.getElementById('extRangeInput');
  if (!inp) return;
  inp.value = _mode === 'parts' && _partTool === 'paint'
    ? _groups().map(g => pagesToRangeString(g)).join('  |  ')
    : _mode === 'parts'
    ? _groups().map(g => (g.length === 1 ? `${g[0]}` : `${g[0]}-${g[g.length - 1]}`)).join(', ')
    : pagesToRangeString([..._selectedPages].sort((a, b) => a - b));
}

// ── Presets & range ───────────────────────────────────────────

// True whenever the selection is a PROPER subset of the document — anything
// other than literally every page. A contiguous range like "1-5" out of a
// 20-page document is just as much "pick out this one piece" as a scattered
// "1-5, 9, 13" is (a real user pointed this out — gap-based detection alone
// missed the contiguous case entirely). Only selecting everything reads
// unambiguously as "break the whole document apart".
function _isProperSubset(pages, pageCount) {
  return pages.length > 0 && pages.length < pageCount;
}

function _syncModeRadios() {
  _container?.querySelectorAll('input[name="extMode"]').forEach(r => { r.checked = r.value === _mode; });
  _container?.querySelectorAll('.ext-mode').forEach(el => {
    el.classList.toggle('ext-mode--active', el.querySelector('input').value === _mode);
  });
}

// Found via real Analytics Engine data (elevated Split quick-retry rate)
// plus a real user-shared screenshot: entering a scattered range like
// "1-5, 9, 13" while "Separate files" sat pre-selected produced a ZIP of
// 7 single-page PDFs, not the one combined document that selection pattern
// actually suggested. Originally gap-based (only "1-5, 9, 13" style ranges
// triggered it), revised to proper-subset-based after a real follow-up
// question: a plain contiguous "1-5" out of a larger document is just as
// plausibly "give me this one piece" as a scattered range is — only
// selecting literally every page reads unambiguously as "split it all
// apart".
//
// Symmetric both ways — a subset nudges toward "single", selecting
// everything (back) nudges toward this init's own _defaultMode — so
// re-selecting "All" after an auto-suggested "single" un-does the
// suggestion instead of leaving it stuck (a real gap a user found: clicking
// "All" again did nothing while mode stayed on the auto-picked "single").
// The full-selection target is _defaultMode, NOT a hardcoded 'separate':
// hardcoding 'separate' was a real regression found right after shipping —
// it silently flipped the dedicated Extract Pages tool (whose whole point,
// per its registerTool comment, is "mode is always single") into
// 'separate' after any subset-then-all cycle, even though nothing about
// that tool should ever suggest 'separate'. Only ever nudges the default —
// never overrides a mode the user picked themselves (_modeTouched), in
// either direction.
function _maybeSuggestMode() {
  if (_modeTouched) return;
  const target = _isProperSubset([..._selectedPages], _pageCount) ? 'single' : _defaultMode;
  if (_mode === target) return;
  _mode = target;
  _syncModeRadios();
  // A silent default switch risks the exact quick-retry pattern this whole
  // fix targets — a user who doesn't notice the radio moved downloads the
  // "wrong" (for them, if this guess is wrong) result and only discovers it
  // after the fact. A single brief pulse (see the .ext-mode--suggested
  // keyframe in components.css) moves that discovery moment to BEFORE
  // processing instead. Removed after the animation finishes so it can
  // play again on a later selection change, not just once ever.
  const label = _container?.querySelector(`.ext-mode input[value="${target}"]`)?.closest('.ext-mode');
  if (label) {
    label.classList.remove('ext-mode--suggested');
    void label.offsetWidth; // force reflow so re-adding the class restarts the animation
    label.classList.add('ext-mode--suggested');
    const clear = () => label.classList.remove('ext-mode--suggested');
    label.addEventListener('animationend', clear, { once: true });
    // Fallback, not just belt-and-suspenders: prefers-reduced-motion sets
    // `animation: none` in CSS, which means animationend never fires at
    // all — without this the class (harmless visually with no animation,
    // but still wrong state) would never get removed for those users.
    setTimeout(clear, 700);
  }
}

function _clearPendingRange() {
  clearTimeout(_rangeTimer);
  _rangeTimer = undefined;
}

// Applying a range showed nothing next to the field: the count sits under the
// thumbnails (on a phone, under the sticky button) and the thumbnails stayed
// on pages 1–16 when the range was "30-35" — Apply drew rage clicks from 8
// people in each of two 3-day windows (2026-10-21..27). The count now shows
// under the field too, and the thumbnails move to the first selected page.
function _applyRange() {
  _clearPendingRange();
  const inp = document.getElementById('extRangeInput');
  if (!inp || inp.readOnly) return;
  if (_mode === 'parts') {
    // each comma-separated piece is one file: "1-10, 11-35, 36-"
    const groups = inp.value.normalize('NFKC').replace(/[、;]/g, ',').split(',')
      .map(part => parseRange(part.trim().replace(/[-–—~]\s*$/, `-${_pageCount}`), _pageCount))
      .filter(g => g.length);
    _selectedPages = new Set(groups.flat());
    _cuts = new Set(groups.map(g => g[g.length - 1]).filter(p => p < _pageCount));
  } else {
    _selectedPages = new Set(parseRange(inp.value, _pageCount));
  }
  _refreshThumbSelections();
  _updateSelCount();
  _maybeSuggestMode();
  const first = Math.min(..._selectedPages);
  const page = Number.isFinite(first) ? Math.floor((first - 1) / THUMBS_PER_PAGE) : _thumbPage;
  if (page !== _thumbPage) { _thumbPage = page; _gotoThumbPage(); }
}

// "Without blank pages": every page rendered small and judged by
// js/blankPage.js (its ink limit is set for this 200 px width — at 60 px a
// page number vanished), all the others selected — Extract then saves the
// PDF without them.
const BLANK_CHECK_WIDTH = 200;
async function _selectNonBlank(btn) {
  if (!_pdfDoc || btn.disabled) return;
  const gen = _renderGen, label = btn.textContent;
  btn.disabled = true;
  const keep = [];
  try {
    for (let p = 1; p <= _pageCount; p++) {
      btn.textContent = t('ext_noblank_checking', { done: p, total: _pageCount });
      const page = await _pdfDoc.getPage(p);
      if (gen !== _renderGen) return;
      const vp = page.getViewport({ scale: BLANK_CHECK_WIDTH / page.getViewport({ scale: 1 }).width });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(vp.width)); canvas.height = Math.max(1, Math.round(vp.height));
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      page.cleanup();   // every page is drawn once here; its pictures needn't stay (see _renderThumb)
      if (gen !== _renderGen) return;
      if (!isBlankPage(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height)) keep.push(p);
    }
  } finally {
    if (gen === _renderGen) { btn.disabled = false; btn.textContent = label; }
  }
  const blank = _pageCount - keep.length;
  if (!blank) { showToast(t('ext_noblank_none')); return; }
  if (!keep.length) { showToast(t('ext_noblank_all')); return; }
  if (_paintPicked(keep)) { showToast(tp(blank, 'ext_noblank_found_one', 'ext_noblank_found_many', { n: blank })); return; }
  _selectedPages = new Set(keep);
  _refreshThumbSelections();
  _updateSelCount();
  _updateRangeInput();
  _maybeSuggestMode();
  showToast(tp(blank, 'ext_noblank_found_one', 'ext_noblank_found_many', { n: blank }));
}

function _applyPreset(preset) {
  const all = Array.from({ length: _pageCount }, (_, i) => i + 1);
  let pages;
  if (preset === 'all')   pages = all;
  else if (preset === 'odd')   pages = all.filter(p => p % 2 === 1);
  else if (preset === 'even')  pages = all.filter(p => p % 2 === 0);
  else if (preset === 'first') pages = all.slice(0, Math.ceil(_pageCount / 2));
  else if (preset === 'last')  pages = all.slice(Math.ceil(_pageCount / 2));
  else return;
  if (_paintPicked(pages)) return;
  _selectedPages = new Set(pages);
  _refreshThumbSelections();
  _updateSelCount();
  _updateRangeInput();
  _maybeSuggestMode();
}

// With the brush, a quick pick paints those pages into the file in hand.
function _paintPicked(pages) {
  if (_mode !== 'parts' || _partTool !== 'paint') return false;
  pages.forEach(p => _paintPage(p, false));
  _afterPaint();
  return true;
}
