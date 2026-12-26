// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// ============================================================
//  organizeUI.js — Organize PDF tool UI (reorder / delete / rotate)
//
//  Single PDF in, single PDF out — combines three things that already
//  exist separately elsewhere: rotate's per-page rotation UI, jpg2pdf's
//  drag-reorder grid, and a new per-page delete affordance. Reuses
//  rotateUI.js's lazy thumbnail engine (IntersectionObserver + bounded
//  concurrency) and dragReorder.js's grid mode verbatim.
//
//  State shape — two families of parallel arrays:
//    POSITION-indexed (current grid order; spliced in lockstep by
//    dragReorder.js, so array IDENTITY must stay stable — see undo/reset):
//      _originalIndex[pos] → source-doc page index
//      _deltas[pos]        → user's rotation delta, travels with the page
//      _deletedFlags[pos]  → 0|1, travels with the page
//    ORIGINAL-index-indexed (fixed size = pageCount, never reordered,
//    since the underlying PDF page content doesn't move):
//      _initialRotations[origIdx] → rotation already baked into the PDF
//      _thumbnailURLs[origIdx]    → objectURL cache, persists across drags
//
//  Card DOM updates come in two flavors, deliberately kept separate:
//    _updateCard(pos)     — content-only (thumb/badge/classes), the DOM
//                            node itself is untouched, so dragReorder's
//                            per-item listeners on that node survive.
//                            Used for rotate/delete/restore/thumb-load —
//                            frequent, must never trigger a re-bind.
//    _refreshAllCards()   — full grid content replace + full drag re-bind
//                            (_bindDrag()). Used only when page ORDER
//                            actually changes (drag-reorder itself, undo,
//                            reset) — DOM node identity changes, so old
//                            per-item listeners are gone regardless.
//  Calling _bindDrag() after a plain _updateCard() would double-bind
//  drag listeners on every untouched card (bindDragReorder() has no
//  "skip already-bound" guard) — this is why the split matters.
// ============================================================

import { id, esc } from './utils.js';
import { showToast } from './ui.js';
import { loadingRow, infoBanner } from './uiComponents.js';
import { loadPdfJs } from './pdf2jpgUI.js';
import { loadPdfLib } from './lazyLibs.js';
import { bindDragReorder } from './dragReorder.js';
import { isFilesLocked } from './files.js';
import { t, tp } from './i18n.js';

// ── Constants ─────────────────────────────────────────────────
const _LARGE_DOC_WARN_THRESHOLD = 150; // soft warning only, matches rotateUI.js
const MAX_RENDERS = 3;                 // concurrent lazy thumb renders

// Same threshold + same rationale as rotateUI.js's _BULK_UPDATE_THRESHOLD:
// _applyRotation()/_deleteSelected() below call _updateCard() once per
// touched card (querySelector + innerHTML write, each a separate reflow).
// Measured via real Playwright + CDP 4x throttle: "Select All" + rotate on
// a 600-page doc produced a 160ms single-frame gap (300 pages: ~80ms).
// Past this many touched cards, a single _refreshAllCards() call (one
// reflow) is faster than N individual ones.
const _BULK_UPDATE_THRESHOLD = 20;

// A pixel counts as "ink" once it deviates from pure white by more than
// this much (sum of the three RGB deltas) — tolerant of light scanner
// grain/JPEG noise on a genuinely blank page, still catches real text.
const _INK_PIXEL_THRESHOLD = 30;
// A page is flagged "looks blank" once its ink-pixel ratio falls below
// this — deliberately generous (catches a lone page number/stamp too):
// this only pre-selects candidates for the user to review, never deletes
// anything on its own, so a false positive costs one click to deselect.
const _BLANK_INK_RATIO = 0.006;

// ── State ──────────────────────────────────────────────────────
let _pageCount        = 0;
let _originalIndex    = []; // position → source page index (meaningful only when _kind[pos]==='source')
let _kind             = []; // position → 'source' | 'blank' — explicit, not a magic
                             // originalIndex sentinel, so a stray unguarded
                             // _initialRotations[origIdx]/_thumbnailURLs[origIdx]
                             // lookup can't silently read undefined for a
                             // blank position. Always read/write through the
                             // isBlank()/getInitialRotation()/etc. helpers
                             // below, never _kind directly, outside of them.
let _blankSize        = []; // position → {width,height} | null — only set when
                             // _kind[pos]==='blank'; a genuinely new blank page
                             // has no source to read dimensions from, so the
                             // UI captures them once at insert time instead
let _deltas            = []; // position → rotation delta
let _deletedFlags       = []; // position → 0|1
let _initialRotations = []; // origIdx → rotation baked into source PDF
let _initialSizes     = []; // origIdx → {width,height} — read once at load via
                             // pdf-lib's own getSize(), reused as the default
                             // size for a blank page inserted after that card
let _thumbnailURLs    = []; // origIdx → objectURL | null
let _blankFlags       = []; // origIdx → true|false|undefined (undefined = not yet rendered) —
                             // "looks accidentally blank" ink-ratio detection on a REAL scanned
                             // page, unrelated to _kind==='blank' (a deliberately inserted blank
                             // page is never flagged by this — see isLikelyBlank())
let _selected          = new Set(); // Set<position>
let _prevSnapshot      = null; // {originalIndex, kind, blankSize, deltas, deletedFlags} — single-level undo
let _useThumbs         = false;
let _pdfJsDoc          = null;
let _observer          = null;
let _renderQueue       = [];
let _activeRenders     = 0;

// ── Lightbox (single-page zoom preview) ─────────────────────────
const _DBLCLICK_MS   = 350; // window between two clicks/taps on the SAME
                             // card counted as "open the preview" — see the
                             // grid click handler's own comment for why this
                             // is a from-scratch double-click detector, not
                             // the native 'dblclick' event
let _lastClickPos    = null;
let _lastClickTime   = 0;
let _lightboxPos     = null; // position currently shown, null when closed
let _lightboxTask    = null; // in-flight pdf.js RenderTask, for cancellation

// page.getSize() calls pdf-lib's PDFArray.asRectangle() under the hood,
// which throws PDFArrayIsNotRectangleError for a /MediaBox that isn't
// exactly 4 elements — a realistic risk for a PDF that's been through
// several rounds of merge/edit (same class of bug fixed in
// resizeWorker.js/mangaSplitWorker.js's own _safeCropBox()). This runs on
// every file load (captured alongside rotations, above), so an unguarded
// throw here would break Organize's UI immediately on opening a file with
// one malformed page. Falls back to a fixed A4 size instead.
function _safeSize(page) {
  try { return page.getSize(); } catch { return { width: 595.28, height: 841.89 }; }
}

// ── Position accessors ──────────────────────────────────────────
// The only code allowed to read _kind/_originalIndex/_initialRotations/
// _thumbnailURLs/_blankFlags directly — everything else goes through these,
// so a blank position (no real origIdx to look anything up by) can never
// produce a silent `undefined`/`NaN` from an unguarded array read.

function isBlank(pos) {
  return _kind[pos] === 'blank';
}

function getInitialRotation(pos) {
  return isBlank(pos) ? 0 : _initialRotations[_originalIndex[pos]];
}

function getThumbnailUrl(pos) {
  return isBlank(pos) ? null : _thumbnailURLs[_originalIndex[pos]];
}

// "Looks accidentally blank" (ink-ratio scan of a REAL scanned page) is a
// distinct concept from _kind==='blank' (a page the user deliberately
// inserted) — a deliberate blank is never flagged as an accident to review.
function isLikelyBlank(pos) {
  return isBlank(pos) ? false : !!_blankFlags[_originalIndex[pos]];
}

// The size a blank page inserted right after `pos` should use — a blank
// position already carries its own recorded size (so duplicating/inserting
// after an existing blank stays self-consistent); a source position reads
// from _initialSizes, captured once at load via pdf-lib's own getSize().
function pageSizeFor(pos) {
  return isBlank(pos) ? _blankSize[pos] : _initialSizes[_originalIndex[pos]];
}

// ── Public API ─────────────────────────────────────────────────

export function getOrganizeParams() {
  const pageOrder = [];
  for (let pos = 0; pos < _originalIndex.length; pos++) {
    if (_deletedFlags[pos]) continue;
    if (isBlank(pos)) {
      const size = _blankSize[pos] || { width: 612, height: 792 }; // Letter fallback — only
        // reachable if a blank's size was somehow never captured, shouldn't happen in practice
      pageOrder.push({ kind: 'blank', width: size.width, height: size.height, rotation: 0 });
      continue;
    }
    const idx = _originalIndex[pos];
    pageOrder.push({
      kind: 'source',
      originalIndex: idx,
      rotation: ((_initialRotations[idx] + _deltas[pos]) % 360 + 360) % 360,
    });
  }
  return { pageOrder };
}

export async function initOrganizeOptions(file) {
  const container = id('organizeOptions');
  if (!container) return;

  // Same stale-init race as pdf2jpgUI.js/extractUI.js (see either file's own
  // comment on this pattern): files.js's generic enable runs in the same
  // synchronous call stack as this function's start, before the async
  // pdf-lib load below has populated any real page state — a click in that
  // window used to silently fail toolRegistrations.js's `pageOrder.length
  // === 0` validation. queueMicrotask() (not a same-tick disable — verified
  // not to work) defers the disable until after that stack finishes.
  // _updateSubmitBtn() (called from _render() on the success path) already
  // re-enables it correctly once ready — the error paths below need an
  // explicit re-enable added since they bail before _render() ever runs.
  const mergeBtn = id('mergeBtn');
  if (mergeBtn) queueMicrotask(() => { mergeBtn.disabled = true; });

  container.innerHTML = loadingRow(t('org_loading'));
  container.style.display = 'block';

  try {
    await loadPdfLib();
    const { PDFDocument } = window.PDFLib;
    const buf = await file.arrayBuffer();
    const doc = await PDFDocument.load(buf, { ignoreEncryption: true });

    _pageCount = doc.getPageCount();
    if (_pageCount === 0) {
      showToast(t('no_pages_pdf'));
      if (mergeBtn) mergeBtn.disabled = false;
      _hide(container);
      return;
    }

    const pages = doc.getPages();
    _initialRotations = pages.map(p => {
      const r = p.getRotation();
      return r ? ((r.angle % 360) + 360) % 360 : 0;
    });
    // Captured once, synchronously, from the same pdf-lib doc/pages already
    // loaded for rotation above — the default size a blank page inserted
    // after this card uses (Add Blank Page feature; see pageSizeFor()).
    _initialSizes = pages.map(p => _safeSize(p));

    _originalIndex = Array.from({ length: _pageCount }, (_, i) => i);
    _kind          = new Array(_pageCount).fill('source');
    _blankSize     = new Array(_pageCount).fill(null);
    _deltas        = new Array(_pageCount).fill(0);
    _deletedFlags  = new Array(_pageCount).fill(0);
    _thumbnailURLs = new Array(_pageCount).fill(null);
    _blankFlags    = new Array(_pageCount).fill(undefined);
    _selected      = new Set();
    _prevSnapshot  = null;

    // Same fallback story as rotateUI.js: a real pdf.js failure (CDN down,
    // worker error) degrades to numbered cards; page COUNT never forces it.
    _useThumbs = true;
    try {
      await _initPdfJsDoc(file);
    } catch (thumbErr) {
      _useThumbs = false;
      _pdfJsDoc  = null;
      console.warn('[organizeUI] pdf.js unavailable, using numbered cards:', thumbErr.message);
    }

    if (_pageCount > _LARGE_DOC_WARN_THRESHOLD) {
      showToast(t('warn_many_pages', { n: _pageCount }), 7000);
    }

    _render(file);

  } catch (err) {
    showToast(t('org_err_load', { msg: err.message }), 5000);
    if (mergeBtn) mergeBtn.disabled = false;
    _hide(container);
  }
}

export function hideOrganizeOptions() {
  _cleanup();
  const container = id('organizeOptions');
  if (!container) return;
  container.style.display = 'none';
  container.innerHTML = '';
  _pageCount = 0;
  _originalIndex = [];
  _kind = [];
  _blankSize = [];
  _deltas = [];
  _deletedFlags = [];
  _initialRotations = [];
  _initialSizes = [];
  _selected = new Set();
  _prevSnapshot = null;
  _useThumbs = false;
}

// ── Thumbnail rendering (lazy — lifted from rotateUI.js, keyed by
//    ORIGINAL page index instead of position so a cached thumbnail
//    survives a drag-reorder without re-decoding) ──────────────

// The thumbnails read the file in pieces, only those the pages drawn need — a
// second copy of the whole file sat in pdf.js while the page was open (a 484 MB
// PDF: the tab's peak 3.1 → 1.6 GB, thumbnails as fast, 2026-12-26; the same
// as Split's, extractUI.js). A file that can no longer be read stops the
// loading, which ends where a failed read always did (numbered cards).
async function _initPdfJsDoc(file) {
  await loadPdfJs();
  const range = new window.pdfjsLib.PDFDataRangeTransport(file.size, new Uint8Array(0));
  let task = null;
  range.requestDataRange = (begin, end) => {
    file.slice(begin, end).arrayBuffer()
      .then(bytes => range.onDataRange(begin, new Uint8Array(bytes)))
      .catch(() => task?.destroy());
  };
  task = window.pdfjsLib.getDocument({ isEvalSupported: false,
    range, length: file.size, rangeChunkSize: 1 << 18, disableAutoFetch: true, disableStream: true,
    disableWorker: true,
  });
  _pdfJsDoc = await task.promise;
}

function _setupLazyThumbs() {
  _observer?.disconnect();
  if (!_useThumbs || !_pdfJsDoc) return;

  _observer = new IntersectionObserver(entries => {
    for (const e of entries) {
      if (e.isIntersecting) {
        _observer.unobserve(e.target);
        _enqueueThumb(parseInt(e.target.dataset.orig, 10));
      }
    }
  }, { rootMargin: '300px' });

  id('orgGrid')?.querySelectorAll('[data-orig]').forEach(el => {
    const origIdx = parseInt(el.dataset.orig, 10);
    if (origIdx === -1) return; // blank page — no source content to render a thumbnail from
    if (!_thumbnailURLs[origIdx]) _observer.observe(el);
  });
}

function _enqueueThumb(origIdx) {
  if (_thumbnailURLs[origIdx] || _renderQueue.includes(origIdx)) return;
  _renderQueue.push(origIdx);
  _drainThumbs();
}

function _drainThumbs() {
  while (_activeRenders < MAX_RENDERS && _renderQueue.length > 0) {
    const origIdx = _renderQueue.shift();
    if (_thumbnailURLs[origIdx]) continue;
    _activeRenders++;
    _renderThumb(origIdx).finally(() => { _activeRenders--; _drainThumbs(); });
  }
}

async function _renderThumb(origIdx) {
  if (!_pdfJsDoc || _thumbnailURLs[origIdx]) return;
  try {
    const page     = await _pdfJsDoc.getPage(origIdx + 1);
    const viewport = page.getViewport({ scale: 0.4 });

    const canvas = document.createElement('canvas');
    canvas.width  = viewport.width;
    canvas.height = viewport.height;
    const ctx = canvas.getContext('2d');
    await page.render({ canvasContext: ctx, viewport }).promise;

    // Piggybacks on the render this thumbnail needed anyway — no extra
    // page.render() call. See _INK_PIXEL_THRESHOLD/_BLANK_INK_RATIO above.
    _blankFlags[origIdx] = _looksBlank(ctx, canvas.width, canvas.height);

    const blob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', 0.72));
    _thumbnailURLs[origIdx] = URL.createObjectURL(blob);
    page.cleanup?.();

    // Real bug fixed here: Duplicate Page can put the same origIdx at more
    // than one position, but a plain _originalIndex.indexOf(origIdx) only
    // ever finds the FIRST one — any later duplicate of a page whose
    // thumbnail hadn't rendered yet would stay on a stale placeholder
    // forever once this render completed, since nothing else ever revisits
    // an already-resolved origIdx. Update every position that maps to it.
    for (let pos = 0; pos < _originalIndex.length; pos++) {
      if (!isBlank(pos) && _originalIndex[pos] === origIdx) _updateCard(pos); // content-only — safe, doesn't touch drag listeners
    }
  } catch { /* leave placeholder — cosmetic only */ }
}

function _looksBlank(ctx, w, h) {
  if (w === 0 || h === 0) return false;
  const { data } = ctx.getImageData(0, 0, w, h);
  let inkPixels = 0;
  const totalPixels = w * h;
  for (let i = 0; i < data.length; i += 4) {
    const deviation = (255 - data[i]) + (255 - data[i + 1]) + (255 - data[i + 2]);
    if (deviation > _INK_PIXEL_THRESHOLD) inkPixels++;
  }
  return (inkPixels / totalPixels) < _BLANK_INK_RATIO;
}

// ── Main render ────────────────────────────────────────────────

function _render(file) {
  const container = id('organizeOptions');
  if (!container) return;

  container.innerHTML = `
    <div class="compress-info">
      <span class="compress-info__name" title="${esc(file.name)}">${esc(_truncName(file.name))}</span>
      <span class="compress-info__dot">·</span>
      <span class="compress-info__meta">${tp(_pageCount, 'split_info_page', 'split_info_pages', { n: _pageCount })}</span>
    </div>

    <div class="rot-controls">
      <div class="rot-btns" role="toolbar" aria-label="${t('org_toolbar_aria')}">
        <button type="button" class="rot-btn" id="orgLeft"  title="${t('org_ccw_title')}">↺ 90°</button>
        <button type="button" class="rot-btn" id="org180"   title="${t('org_180_title')}">↔ 180°</button>
        <button type="button" class="rot-btn" id="orgRight" title="${t('org_cw_title')}">↻ 90°</button>
      </div>

      <div class="rot-quick" role="toolbar" aria-label="${t('org_quick_aria')}">
        <span class="rot-quick__label">${t('org_select_label')}</span>
        <button type="button" class="split-action-btn" id="orgSelAll">${t('select_all_short')}</button>
        <button type="button" class="split-action-btn" id="orgSelOdd">${t('rot_odd')}</button>
        <button type="button" class="split-action-btn" id="orgSelEven">${t('rot_even')}</button>
        ${_useThumbs ? `<button type="button" class="split-action-btn" id="orgSelBlank">${t('org_sel_blank')}</button>` : ''}
        <button type="button" class="split-action-btn" id="orgSelNone">${t('deselect_all_short')}</button>
        <button type="button" class="split-action-btn org-delete-sel-btn" id="orgDeleteSel">${t('org_delete_selected')}</button>
      </div>

      <div class="rot-history">
        <button type="button" class="split-action-btn" id="orgUndo"
                ${_prevSnapshot ? '' : 'disabled'}>${t('rot_undo')}</button>
        <button type="button" class="split-action-btn" id="orgReset"
                ${_anyChanged() ? '' : 'disabled'}>${t('rot_reset')}</button>
      </div>
    </div>

    <div class="rot-hint" id="orgHint" aria-live="polite">
      ${_hintText()}
    </div>

    <div class="rot-grid org-grid ${_useThumbs ? 'rot-grid--thumbs' : 'rot-grid--numbers'}"
         id="orgGrid" role="list" aria-label="${t('org_grid_aria')}">
      ${_renderGrid()}
    </div>

    ${infoBanner(t('org_banner'), 'info')}

    ${_useThumbs ? `
    <div class="org-lightbox" id="orgLightbox" hidden role="dialog" aria-modal="true" aria-label="${t('org_lightbox_aria')}">
      <button type="button" class="org-lightbox__btn org-lightbox__close" id="orgLightboxClose" aria-label="${esc(t('org_lightbox_close'))}">×</button>
      <button type="button" class="org-lightbox__btn org-lightbox__prev" id="orgLightboxPrev" aria-label="${esc(t('org_lightbox_prev'))}">‹</button>
      <canvas id="orgLightboxCanvas" class="org-lightbox__canvas"></canvas>
      <button type="button" class="org-lightbox__btn org-lightbox__next" id="orgLightboxNext" aria-label="${esc(t('org_lightbox_next'))}">›</button>
      <div class="org-lightbox__counter" id="orgLightboxCounter"></div>
    </div>` : ''}
  `;

  _bindEvents();
  _bindDrag();
  _setupLazyThumbs();
  _updateSubmitBtn();
}

function _renderGrid() {
  const cards = [];
  for (let pos = 0; pos < _originalIndex.length; pos++) {
    cards.push(_cardHTML(pos));
  }
  return cards.join('');
}

function _thumbInnerHTML(pos) {
  const deleted = !!_deletedFlags[pos];
  const blank   = isBlank(pos);
  // Blank pages don't support rotation in v1 (scope cut — nobody rotates an
  // intentionally-empty page yet, and it sidesteps ever needing a rotation
  // badge on a card with no real source content to rotate) — delta stays 0
  // for the lifetime of a blank position, so `changed` is always false here.
  const delta   = blank ? 0 : _deltas[pos];
  const visual  = ((getInitialRotation(pos) + delta) % 360 + 360) % 360;
  const changed = delta !== 0;

  const badgeHTML = (!deleted && changed)
    ? `<span class="rot-badge" aria-label="${t('rot_badge_aria', { delta })}">${delta > 0 ? '+' : ''}${delta}°</span>`
    : '';
  // "Looks accidentally blank" only ever applies to a real scanned page —
  // see isLikelyBlank()'s own comment for why a deliberately-inserted blank
  // is never flagged here.
  const blankBadgeHTML = (!deleted && isLikelyBlank(pos))
    ? `<span class="org-blank-badge" aria-label="${t('org_blank_badge_aria')}">${t('org_blank_badge')}</span>`
    : '';
  // Separate visual channel from the border-color .rot-card--selected/
  // --changed styling — a page that's both selected AND already rotated
  // used to share one ambiguous combined border color, the same real gap
  // rotateUI.js's own analytics-driven fix addressed (see that file's
  // _cardHTML comment) but organizeUI.js, a separate implementation, never
  // got. Reuses the exact same shared .rot-selbadge/.rot-selbadge--on CSS —
  // no new styling needed. aria-hidden since the card's own aria-label
  // already states selected status for assistive tech.
  const selBadgeHTML = `<span class="rot-selbadge${_selected.has(pos) ? ' rot-selbadge--on' : ''}" aria-hidden="true"></span>`;

  // All 3 actions live in one small cluster (not scattered to separate
  // corners) specifically so they never visually collide with the rotation
  // badge (top-right), the selection checkbox (bottom-left), or the
  // likely-blank badge (bottom-right) — the latter two only render
  // conditionally, so an action button can't be allowed to sometimes
  // overlap one depending on that card's state.
  const restoreOrDeleteHTML = deleted
    ? `<button type="button" class="org-card__action org-card__action--restore" data-act="restore" aria-label="${esc(t('org_restore_btn'))}">↺</button>`
    : `<button type="button" class="org-card__action org-card__action--delete" data-act="delete" aria-label="${esc(t('org_delete_btn'))}">×</button>`;
  // Duplicating/inserting-after a deleted card is ambiguous (act on the
  // hidden page, or restore-then-act?) — simplest, least-surprising rule:
  // hide both alongside delete/restore's own state, same one-action-at-a-
  // time rule that already applied before this feature existed.
  const dupHTML = !deleted
    ? `<button type="button" class="org-card__action org-card__action--dup" data-act="duplicate" aria-label="${esc(t('org_duplicate_btn'))}">⧉</button>`
    : '';
  const addBlankHTML = !deleted
    ? `<button type="button" class="org-card__action org-card__action--addblank" data-act="add-blank" aria-label="${esc(t('org_add_blank_btn'))}">⊞</button>`
    : '';
  // Per-card rotate — independent of _selected (see _rotateOnePage's own
  // comment): fixes the real reported bug where the shared bulk-rotate flow
  // clears its selection after every use, so repeat-clicking the toolbar
  // rotate button on the same single page silently does nothing past the
  // first click. Hidden on blank pages, same "rotation not supported in v1"
  // rule _applyRotation()/the delta-badge above already follow — a visible
  // no-op button here would violate the never-silent-no-op UX rule instead
  // of avoiding it.
  const rotateHTML = (!deleted && !blank)
    ? `<button type="button" class="org-card__action org-card__action--rotate" data-act="rotate" aria-label="${esc(t('org_rotate_btn'))}">↻</button>`
    : '';
  const actionsHTML = `<div class="org-card__actions">${restoreOrDeleteHTML}${dupHTML}${addBlankHTML}${rotateHTML}</div>`;

  if (blank) {
    // Deliberately NOT a plain white box — has to read as "intentionally
    // inserted" at a glance, distinct from both an unrendered thumbnail
    // placeholder (no border) and a genuinely blank real PDF page (solid
    // white, no label) that _blankBadgeHTML already flags separately.
    return `<div class="org-blank-page" aria-hidden="true">${t('org_blank_page_label')}</div>${selBadgeHTML}${actionsHTML}`;
  }

  if (_useThumbs) {
    const url = getThumbnailUrl(pos);
    const img = url
      ? `<img src="${esc(url)}" alt="${t('org_page_alt', { n: pos + 1 })}" style="transform:rotate(${visual}deg)" loading="lazy">`
      : '';
    return `${img}${badgeHTML}${blankBadgeHTML}${selBadgeHTML}${actionsHTML}`;
  }
  return `<span class="rot-numbox__n" style="transform:rotate(${visual}deg)">${pos + 1}</span>${badgeHTML}${blankBadgeHTML}${selBadgeHTML}${actionsHTML}`;
}

function _ariaLabelFor(pos) {
  const deleted  = !!_deletedFlags[pos];
  const selected = _selected.has(pos);
  const delta    = isBlank(pos) ? 0 : _deltas[pos];
  const changed  = delta !== 0;
  return t('org_page_aria', { n: pos + 1 })
    + (isBlank(pos) ? t('org_blank_page_suffix') : '')
    + (deleted  ? t('org_deleted_suffix')   : '')
    + (selected ? t('rot_selected_suffix')  : '')
    + (changed  ? t('rot_rotated_suffix', { delta }) : '')
    + (!deleted && isLikelyBlank(pos) ? t('org_blank_suffix') : '');
}

function _cardHTML(pos) {
  // origIdx is meaningless for a blank position (see isBlank()'s own
  // header comment) — data-orig only feeds dragReorder.js's own generic
  // itemSelector/data-i wiring and this file's own e2e-test introspection,
  // neither of which reads it for a blank card, so -1 is a safe, honest value.
  const origIdx  = isBlank(pos) ? -1 : _originalIndex[pos];
  const selected = _selected.has(pos);
  const changed  = !isBlank(pos) && _deltas[pos] !== 0;
  const deleted  = !!_deletedFlags[pos];

  const selClass  = selected ? ' rot-card--selected' : '';
  const chgClass  = changed  ? ' rot-card--changed'  : '';
  const delClass  = deleted  ? ' org-card--deleted'  : '';
  const cardClass = _useThumbs ? 'rot-card' : 'rot-card rot-card--num';
  const wrapClass = _useThumbs ? 'rot-thumb' : 'rot-numbox';

  return `
    <div class="${cardClass} org-card${selClass}${chgClass}${delClass}" data-i="${pos}" data-idx="${pos}" data-orig="${origIdx}"
         role="listitem button" tabindex="0" aria-label="${esc(_ariaLabelFor(pos))}">
      <div class="${wrapClass}">
        ${_thumbInnerHTML(pos)}
      </div>
      <span class="rot-card__num">${pos + 1}</span>
    </div>`;
}

// ── Lightbox (single-page zoom preview) ─────────────────────────
// Real user report: thumbnails are deliberately small/low-res (scale 0.4,
// tuned for grid render speed — see _renderThumb) and sometimes too small
// to tell what's actually on a page. Renders a fresh, high-DPI page image
// on demand rather than upscaling the cached thumbnail, which would just
// produce a blurrier version of the same low-res source.

// Positions eligible for preview/navigation, in the user's CURRENT order —
// not raw PDF page numbers, and not the array's raw index range. A blank
// page has nothing to preview; a deleted page is (for now) hidden from the
// document entirely, so stepping through preview shouldn't stop on either.
function _lightboxNavPositions() {
  const list = [];
  for (let pos = 0; pos < _originalIndex.length; pos++) {
    if (!isBlank(pos) && !_deletedFlags[pos]) list.push(pos);
  }
  return list;
}

async function _openLightbox(pos) {
  const modal = id('orgLightbox');
  if (!modal) return;
  _lightboxPos = pos;
  modal.hidden = false;
  document.addEventListener('keydown', _onLightboxKeydown);
  await _renderLightboxPage(pos);
}

function _closeLightbox() {
  _lightboxPos = null;
  const modal = id('orgLightbox');
  if (modal) modal.hidden = true;
  document.removeEventListener('keydown', _onLightboxKeydown);
  if (_lightboxTask) { try { _lightboxTask.cancel(); } catch { /* already settled */ } _lightboxTask = null; }
}

function _onLightboxKeydown(e) {
  if (e.key === 'Escape')     _closeLightbox();
  if (e.key === 'ArrowLeft')  _stepLightbox(-1);
  if (e.key === 'ArrowRight') _stepLightbox(1);
}

function _stepLightbox(direction) {
  if (_lightboxPos === null) return;
  const positions = _lightboxNavPositions();
  const curIdx = positions.indexOf(_lightboxPos);
  if (curIdx === -1) return;
  const nextIdx = curIdx + direction;
  if (nextIdx < 0 || nextIdx >= positions.length) return; // no wraparound — Prev/Next disable at the ends instead
  _openLightbox(positions[nextIdx]);
}

async function _renderLightboxPage(pos) {
  if (_lightboxTask) {
    try { _lightboxTask.cancel(); } catch { /* already settled */ }
    _lightboxTask = null;
  }
  if (!_pdfJsDoc) return;

  const canvas = id('orgLightboxCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');

  const origIdx = _originalIndex[pos];
  const page = await _pdfJsDoc.getPage(origIdx + 1);
  if (_lightboxPos !== pos) { page.cleanup?.(); return; } // navigated away while awaiting getPage()

  // Same rotation this page's THUMBNAIL already shows (getInitialRotation +
  // user's delta) — passed straight into pdf.js's own `rotation` viewport
  // option, not a CSS transform on the canvas. A CSS rotate would leave the
  // canvas's pixel dimensions in the UNROTATED orientation (a portrait page
  // rotated 90° needs a landscape-shaped canvas to fit without letterboxing
  // or clipping) — getViewport({rotation}) has pdf.js do that math directly.
  const rotation  = ((getInitialRotation(pos) + _deltas[pos]) % 360 + 360) % 360;
  const unscaled  = page.getViewport({ scale: 1, rotation });
  const maxW      = window.innerWidth  * 0.85;
  const maxH      = window.innerHeight * 0.85;
  const fitScale  = Math.max(0.1, Math.min(maxW / unscaled.width, maxH / unscaled.height));
  const dpr       = window.devicePixelRatio || 1;
  const viewport  = page.getViewport({ scale: fitScale * dpr, rotation });

  canvas.width       = viewport.width;
  canvas.height      = viewport.height;
  canvas.style.width  = `${viewport.width  / dpr}px`;
  canvas.style.height = `${viewport.height / dpr}px`;

  _lightboxTask = page.render({ canvasContext: ctx, viewport });
  try {
    await _lightboxTask.promise;
  } catch (err) {
    // pdf.js's own signal for "a newer render cancelled this one" — routine
    // when the user navigates quickly, not a real failure.
    if (err?.name !== 'RenderingCancelledException') throw err;
  } finally {
    _lightboxTask = null;
    page.cleanup?.();
  }

  if (_lightboxPos !== pos) return; // navigated away again while rendering

  const positions = _lightboxNavPositions();
  const curIdx    = positions.indexOf(pos);
  const counterEl = id('orgLightboxCounter');
  const prevBtn   = id('orgLightboxPrev');
  const nextBtn   = id('orgLightboxNext');
  if (counterEl) counterEl.textContent = `${curIdx + 1} / ${positions.length}`;
  if (prevBtn)   prevBtn.disabled = curIdx <= 0;
  if (nextBtn)   nextBtn.disabled = curIdx >= positions.length - 1;
}

// ── Events ─────────────────────────────────────────────────────

function _bindEvents() {
  id('orgLeft') ?.addEventListener('click', () => _applyRotation(-90));
  id('org180')  ?.addEventListener('click', () => _applyRotation(180));
  id('orgRight')?.addEventListener('click', () => _applyRotation(90));

  id('orgSelAll') ?.addEventListener('click', () => _quickSelect('all'));
  id('orgSelOdd') ?.addEventListener('click', () => _quickSelect('odd'));
  id('orgSelEven')?.addEventListener('click', () => _quickSelect('even'));
  id('orgSelBlank')?.addEventListener('click', () => _quickSelect('blank'));
  id('orgSelNone')?.addEventListener('click', () => _quickSelect('none'));
  id('orgDeleteSel')?.addEventListener('click', _deleteSelected);

  id('orgUndo') ?.addEventListener('click', _undo);
  id('orgReset')?.addEventListener('click', _reset);

  const grid = id('orgGrid');

  // Delegated — survives grid.innerHTML replacement (container itself
  // persists across _updateCard/_refreshAllCards), so bound exactly once.
  grid?.addEventListener('click', e => {
    const actBtn = e.target.closest('[data-act]');
    const card   = e.target.closest('[data-i]');
    if (!card) return;
    const pos = parseInt(card.dataset.i, 10);

    if (actBtn) {
      if (actBtn.dataset.act === 'delete')          _deletePage(pos);
      else if (actBtn.dataset.act === 'restore')    _restorePage(pos);
      else if (actBtn.dataset.act === 'duplicate')  _duplicatePage(pos);
      else if (actBtn.dataset.act === 'add-blank')  _addBlankPageAfter(pos);
      else if (actBtn.dataset.act === 'rotate')     _rotateOnePage(pos, 90);
      return;
    }

    if (_deletedFlags[pos]) { _restorePage(pos); return; } // tap anywhere on a deleted card restores it
    if (_selected.has(pos)) _selected.delete(pos);
    else                     _selected.add(pos);
    _updateCard(pos);
    _updateHint();

    // Preview lightbox on a double-click/double-tap — deliberately NOT the
    // native 'dblclick' event: verified empirically via Playwright + CDP's
    // real touch input pipeline that two quick taps produce two 'click'
    // events but NO 'dblclick' at all on touch (Chromium never synthesizes
    // it there), so relying on 'dblclick' would silently never work on
    // mobile. This also deliberately does NOT delay the toggle above by a
    // single frame — selecting many pages quickly for a bulk rotate/delete
    // is the tool's primary, frequent interaction and must stay instant;
    // the double-click is detected as an independent side-channel on top,
    // not by holding back the first click's effect.
    const now = Date.now();
    if (_lastClickPos === pos && now - _lastClickTime < _DBLCLICK_MS) {
      _lastClickPos = null; // consumed — a 3rd rapid click starts fresh, not a false triple-trigger
      if (!isBlank(pos) && !_deletedFlags[pos]) _openLightbox(pos);
    } else {
      _lastClickPos  = pos;
      _lastClickTime = now;
    }
  });

  grid?.addEventListener('keydown', e => {
    if (e.key === ' ' || e.key === 'Enter') {
      const card = e.target.closest('[data-i]');
      if (!card) return;
      e.preventDefault();
      card.click();
    }
  });

  id('orgLightboxClose')?.addEventListener('click', _closeLightbox);
  id('orgLightboxPrev') ?.addEventListener('click', () => _stepLightbox(-1));
  id('orgLightboxNext') ?.addEventListener('click', () => _stepLightbox(1));
  // Click on the backdrop itself (not the canvas or any of the buttons) closes.
  id('orgLightbox')?.addEventListener('click', e => {
    if (e.target.id === 'orgLightbox') _closeLightbox();
  });
}

// Re-run any time the grid's DOM nodes are replaced wholesale (drag-reorder
// itself, undo, reset) — bindDragReorder() attaches per-item listeners with
// no "already bound" guard, so calling this after a content-only
// _updateCard() would double-bind every untouched card.
function _bindDrag() {
  const grid = id('orgGrid');
  if (!grid) return;
  bindDragReorder({
    container:    grid,
    itemSelector: '.org-card',
    arrays:       [_originalIndex, _kind, _blankSize, _deltas, _deletedFlags],
    onReorder:    () => { _selected.clear(); _refreshAllCards(); _updateSubmitBtn(); },
    isLocked:     isFilesLocked,
    mode:         'grid',
  });
}

// ── Mutations ──────────────────────────────────────────────────
// _snapshotForUndo() must run before ANY of these — see _undo().

function _snapshotForUndo() {
  _prevSnapshot = {
    originalIndex: [..._originalIndex],
    kind:          [..._kind],
    blankSize:     [..._blankSize],
    deltas:        [..._deltas],
    deletedFlags:  [..._deletedFlags],
  };
}

function _applyRotation(angle) {
  if (_selected.size === 0) { showToast(t('rot_select_first')); return; }
  _snapshotForUndo();
  // Blank pages don't support rotation in v1 (see _thumbInnerHTML's own
  // comment) — silently skip them within a mixed selection rather than
  // rotating something with no visual effect or erroring the whole action.
  for (const pos of _selected) {
    if (isBlank(pos)) continue;
    _deltas[pos] = ((_deltas[pos] + angle) % 360 + 360) % 360;
  }

  // Real bug, same class as rotateUI.js's own (see that file's
  // _applyRotation comment, fixed there in fce7ffca): selection used to
  // survive past applying a rotation, so selecting one MORE page afterward
  // silently re-rotated every already-rotated page too, a second time.
  // Clearing here matches the universal select-act-reset convention
  // (Gmail archive, Google Photos delete, …) that rotateUI.js already
  // follows — organizeUI.js's own _applyRotation was a separate
  // implementation and never got the same fix.
  const rotated = [..._selected];
  _selected.clear();

  // See _BULK_UPDATE_THRESHOLD above.
  if (rotated.length > _BULK_UPDATE_THRESHOLD) {
    _refreshAllCards();
  } else {
    for (const pos of rotated) _updateCard(pos);
  }
  _updateHint();
  _updateHistoryButtons();
  _updateSubmitBtn();
}

// Per-card rotate — deliberately never reads or writes _selected, unlike
// _applyRotation() above. That's the whole point: it can't reopen the old
// double-rotation bug (extending a stale selection silently re-rotates
// already-rotated pages, fixed in 3ff468c8) because it has no selection
// state to go stale in the first place. See organize_rotate_not_working_bug_report
// memory for the real user report this fixes and the competitor research
// (competitors A and B both use an equivalent per-card icon) behind this design.
function _rotateOnePage(pos, angle) {
  if (isBlank(pos)) return; // rotation not supported for blanks — see _thumbInnerHTML's own comment
  _snapshotForUndo();
  _deltas[pos] = ((_deltas[pos] + angle) % 360 + 360) % 360;
  _updateCard(pos);
  _updateHint();
  _updateHistoryButtons();
  _updateSubmitBtn();
}

function _deletePage(pos) {
  _snapshotForUndo();
  _deletedFlags[pos] = 1;
  _selected.delete(pos);
  _updateCard(pos);
  _updateHint();
  _updateHistoryButtons();
  _updateSubmitBtn();
}

function _restorePage(pos) {
  _snapshotForUndo();
  _deletedFlags[pos] = 0;
  _updateCard(pos);
  _updateHistoryButtons();
  _updateSubmitBtn();
}

// Inserting a new position shifts every later position's index by one —
// _selected holds POSITIONS, not page identities, so anything at or past
// the insertion point needs to move with it or it'll silently point at the
// wrong (shifted) card afterward. Undo doesn't need the same treatment: it
// unconditionally clears _selected already (see _undo below), so a stale
// selection set is never actually reachable — no need to snapshot/restore
// _selected itself, only shift it forward on insert.
function _shiftSelectedFrom(insertPos) {
  const shifted = new Set();
  for (const pos of _selected) shifted.add(pos >= insertPos ? pos + 1 : pos);
  _selected = shifted;
}

// Duplicates whatever is AT `pos` — copies _originalIndex/_kind/_blankSize
// as-is (the worker's copyPages() already accepts the same source index
// appearing more than once in `pageOrder`, see organizeWorker.js's own
// comment), plus its current rotation delta. Deliberately generic: works
// identically whether `pos` is a normal page or a blank sentinel, since it
// never inspects what kind of page it is — just copies the row. Never
// deleted, regardless of whether the source was — see the dupHTML guard in
// _thumbInnerHTML for why a deleted card can't trigger this in the first place.
function _duplicatePage(pos) {
  _snapshotForUndo();
  const insertPos = pos + 1;
  _originalIndex.splice(insertPos, 0, _originalIndex[pos]);
  _kind.splice(insertPos, 0, _kind[pos]);
  _blankSize.splice(insertPos, 0, _blankSize[pos]);
  _deltas.splice(insertPos, 0, _deltas[pos]);
  _deletedFlags.splice(insertPos, 0, 0);
  _shiftSelectedFrom(insertPos);
  _refreshAllCards(); // page count changed — full rebuild, not a content-only update
  _updateHint();
  _updateHistoryButtons();
  _updateSubmitBtn();
}

// Inserts a genuinely blank page right after `pos`. Size defaults to
// whatever `pos` itself would use (pageSizeFor handles both a real source
// page and an existing blank page transparently) — the useful default for
// the common "insert a divider between two differently-sized scanned
// sections" case, since it stays close to its neighbor's size rather than
// some fixed global default.
function _addBlankPageAfter(pos) {
  _snapshotForUndo();
  const insertPos = pos + 1;
  _originalIndex.splice(insertPos, 0, -1); // never read for a blank position — see isBlank()
  _kind.splice(insertPos, 0, 'blank');
  _blankSize.splice(insertPos, 0, pageSizeFor(pos));
  _deltas.splice(insertPos, 0, 0);
  _deletedFlags.splice(insertPos, 0, 0);
  _shiftSelectedFrom(insertPos);
  _refreshAllCards();
  _updateHint();
  _updateHistoryButtons();
  _updateSubmitBtn();
}

function _deleteSelected() {
  if (_selected.size === 0) { showToast(t('rot_select_first')); return; }
  _snapshotForUndo();
  for (const pos of _selected) {
    _deletedFlags[pos] = 1;
  }
  // See _BULK_UPDATE_THRESHOLD above.
  if (_selected.size > _BULK_UPDATE_THRESHOLD) {
    _refreshAllCards();
  } else {
    for (const pos of _selected) _updateCard(pos);
  }
  _selected.clear();
  _updateHint();
  _updateHistoryButtons();
  _updateSubmitBtn();
}

async function _quickSelect(mode) {
  // 'blank' needs every page's ink-ratio computed first — the lazy
  // IntersectionObserver flow (_setupLazyThumbs) only renders pages the
  // user has actually scrolled to, so anything still off-screen would
  // otherwise silently be skipped from detection.
  if (mode === 'blank') {
    const btn = id('orgSelBlank');
    if (btn) { btn.disabled = true; btn.textContent = t('org_scanning'); }
    await _ensureBlankFlagsComputed();
    if (btn) { btn.disabled = false; btn.textContent = t('org_sel_blank'); }
  }

  _selected.clear();
  for (let pos = 0; pos < _originalIndex.length; pos++) {
    if (_deletedFlags[pos]) continue; // never auto-select a deleted page
    if (mode === 'all')                        _selected.add(pos);
    else if (mode === 'odd'  && pos % 2 === 0)  _selected.add(pos); // page 1,3,5… = position 0,2,4
    else if (mode === 'even' && pos % 2 === 1)  _selected.add(pos);
    else if (mode === 'blank' && isLikelyBlank(pos)) _selected.add(pos);
    // 'none' — already cleared
  }
  if (mode === 'blank' && _selected.size === 0) showToast(t('org_select_blank_none'));
  // Unlike _applyRotation()/_deleteSelected(), this loop always touches
  // EVERY card regardless of mode (each pass has to check every position
  // to know whether it belongs in the new selection) — so there's no
  // small-selection case where per-card _updateCard() wins. One
  // _refreshAllCards() call (single reflow) is strictly better here; see
  // _BULK_UPDATE_THRESHOLD above for the measured rationale. Order/content
  // don't change, only selection state, so the full rebuild is safe —
  // rotateUI.js's own _quickSelect() already uses this same pattern.
  _refreshAllCards();
  _updateHint();
}

// Renders (if needed) every page that hasn't had its ink ratio measured
// yet, bounded to MAX_RENDERS concurrent — same cap _drainThumbs() uses
// for the passive scroll-triggered path, kept as a separate worker pool
// here so this one-off burst doesn't fight over _renderQueue/_activeRenders
// state with any lazy loads still in flight.
async function _ensureBlankFlagsComputed() {
  const pending = [];
  for (let origIdx = 0; origIdx < _pageCount; origIdx++) {
    if (_blankFlags[origIdx] === undefined) pending.push(origIdx);
  }
  if (pending.length === 0) return;
  let next = 0;
  async function worker() {
    while (next < pending.length) {
      await _renderThumb(pending[next++]);
    }
  }
  await Promise.all(Array.from({ length: MAX_RENDERS }, worker));
}

// _undo/_reset mutate the arrays IN PLACE (splice, not reassignment) —
// bindDragReorder()'s closure over `arrays` captured the ORIGINAL array
// references in _bindDrag(); reassigning `_originalIndex = [...]` here
// would silently desync it from what dragReorder actually splices,
// breaking reorder after the first undo/reset.
function _undo() {
  if (!_prevSnapshot) return;
  _originalIndex.splice(0, _originalIndex.length, ..._prevSnapshot.originalIndex);
  _kind.splice(0, _kind.length, ..._prevSnapshot.kind);
  _blankSize.splice(0, _blankSize.length, ..._prevSnapshot.blankSize);
  _deltas.splice(0, _deltas.length, ..._prevSnapshot.deltas);
  _deletedFlags.splice(0, _deletedFlags.length, ..._prevSnapshot.deletedFlags);
  _prevSnapshot = null;
  _selected.clear();
  _refreshAllCards();
  _updateHistoryButtons();
  _updateSubmitBtn();
}

function _reset() {
  _snapshotForUndo();
  _originalIndex.splice(0, _originalIndex.length, ...Array.from({ length: _pageCount }, (_, i) => i));
  _kind.splice(0, _kind.length, ...new Array(_pageCount).fill('source'));
  _blankSize.splice(0, _blankSize.length, ...new Array(_pageCount).fill(null));
  _deltas.splice(0, _deltas.length, ...new Array(_pageCount).fill(0));
  _deletedFlags.splice(0, _deletedFlags.length, ...new Array(_pageCount).fill(0));
  _selected.clear();
  _refreshAllCards();
  _updateHistoryButtons();
  _updateSubmitBtn();
}

// ── DOM updates ────────────────────────────────────────────────

// Content-only — the .org-card node itself is never replaced, so
// dragReorder's per-item listeners on it stay intact. See file header.
function _updateCard(pos) {
  const grid = id('orgGrid');
  if (!grid) return;
  const card = grid.querySelector(`[data-i="${pos}"]`);
  if (!card) return;

  card.classList.toggle('rot-card--selected', _selected.has(pos));
  card.classList.toggle('rot-card--changed', _deltas[pos] !== 0);
  card.classList.toggle('org-card--deleted', !!_deletedFlags[pos]);
  card.setAttribute('aria-label', _ariaLabelFor(pos));

  const wrap = card.querySelector('.rot-thumb, .rot-numbox');
  if (wrap) wrap.innerHTML = _thumbInnerHTML(pos);

  const origIdx = _originalIndex[pos];
  if (_useThumbs && !_thumbnailURLs[origIdx] && _observer) {
    _observer.observe(card); // still pending — (re)watch this same node
  }
}

// Full grid content replace + full drag re-bind — only when page ORDER
// actually changed (drag-reorder, undo, reset). See file header.
function _refreshAllCards() {
  const grid = id('orgGrid');
  if (grid) grid.innerHTML = _renderGrid();
  _bindDrag();
  _setupLazyThumbs();
}

function _hintText() {
  return _selected.size === 0
    ? t('org_hint_click')
    : tp(_selected.size, 'rot_hint_selected_one', 'rot_hint_selected_many', { n: _selected.size });
}

function _updateHint() {
  const el = id('orgHint');
  if (!el) return;
  el.textContent = _hintText();
}

function _anyChanged() {
  return _deltas.some(d => d !== 0)
    || _deletedFlags.some(d => d)
    || _originalIndex.some((idx, pos) => idx !== pos);
}

function _updateHistoryButtons() {
  const undoBtn  = id('orgUndo');
  const resetBtn = id('orgReset');
  if (undoBtn)  undoBtn.disabled  = !_prevSnapshot;
  if (resetBtn) resetBtn.disabled = !_anyChanged();
}

function _updateSubmitBtn() {
  const btn = id('mergeBtn');
  if (!btn) return;
  const keptCount = _deletedFlags.filter(d => !d).length;
  if (keptCount === 0) {
    btn.disabled    = true;
    btn.textContent = t('org_btn_no_pages');
    return;
  }
  btn.disabled    = false;
  btn.textContent = tp(keptCount, 'org_btn_one', 'org_btn_many', { n: keptCount });
}

// ── Cleanup ────────────────────────────────────────────────────

function _cleanup() {
  _observer?.disconnect();
  _observer      = null;
  _renderQueue   = [];
  _activeRenders = 0;
  _pdfJsDoc      = null;

  // Leaving the tool with the lightbox still open would otherwise leak its
  // document-level keydown listener forever (nothing else would ever call
  // _closeLightbox to remove it).
  if (_lightboxPos !== null) _closeLightbox();

  for (const url of _thumbnailURLs) {
    if (url) URL.revokeObjectURL(url);
  }
  _thumbnailURLs = [];
}

function _hide(container) {
  container.style.display = 'none';
  container.innerHTML = '';
}

// ── Helpers ────────────────────────────────────────────────────

function _truncName(name) {
  return name.length > 35 ? name.slice(0, 32) + '…' : name;
}
