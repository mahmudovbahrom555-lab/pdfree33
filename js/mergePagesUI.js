// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// ============================================================
//  mergePagesUI.js — Merge: a file's pages, to turn single ones
//
//  A user idea (2026-12-11): "it would be great if PDF can rotate, for this
//  reason sometime i have to use another web". The ↻ on a file (files.js)
//  turns all of its pages; "Pages" under it opens a strip of that file's
//  pages, and a tap on a page turns that page a quarter (f._pageTurns[i]).
//  processor.js sends both to mergeWorker.js, which adds them to /Rotate.
//
//  Thumbnails as in rotateUI.js: pdf.js on the main thread, rendered only
//  when a page scrolls into the strip (IntersectionObserver, 3 at a time),
//  JPEG object URLs. A strip is opened by a press, never by itself — Merge
//  takes up to 500 MB, and most people turn nothing. The pdf.js document is
//  destroyed when the strip closes; the thumbnails stay until the file
//  leaves the list (syncMergePages).
// ============================================================

import { esc } from './utils.js';
import { t } from './i18n.js';

const MAX_RENDERS = 3;
const _open  = new Set();       // files whose strip is open
const _state = new Map();       // file → { doc, urls: [], queue: [], active, observer }
let _files = [];                // the list as last drawn — a cell's data-file is an index in it

export const isPagesOpen = f => _open.has(f);
export const pageTurn = (f, i) => f._pageTurns?.[i] || 0;

// Markup for one file's strip, placed in its row by files.js.
export function pagesStripHtml(f, index) {
  if (!_open.has(f)) return '';
  const n = f._mergePageCount || 0;
  const urls = _state.get(f)?.urls || [];
  let cells = '';
  for (let i = 0; i < n; i++) {
    const turn = ((f._rotate || 0) + pageTurn(f, i)) % 360;
    cells += `<button type="button" class="mpage${pageTurn(f, i) ? ' mpage--on' : ''}" data-file="${index}" data-page="${i}" aria-label="${esc(t('merge_rotate_page', { n: i + 1 }))}">
      <span class="mpage__img">${urls[i] ? `<img src="${urls[i]}" alt="" style="transform:rotate(${turn}deg)">` : ''}</span>
      <span class="mpage__num">${i + 1}${pageTurn(f, i) ? ` · ↻ ${pageTurn(f, i)}°` : ''}</span>
    </button>`;
  }
  return `<div class="mpages" data-strip="${index}">${cells}</div>`;
}

export function togglePages(f) {
  if (_open.has(f)) { _open.delete(f); _closeDoc(f); } else _open.add(f);
}

// A tap on a page: that page turns a quarter more — updated in place, the
// list isn't redrawn (its strip would lose its scroll position).
export function turnPage(f, i, cell) {
  f._pageTurns = f._pageTurns || [];
  f._pageTurns[i] = (pageTurn(f, i) + 90) % 360;
  const img = cell.querySelector('img');
  if (img) img.style.transform = `rotate(${((f._rotate || 0) + pageTurn(f, i)) % 360}deg)`;
  cell.querySelector('.mpage__num').textContent = `${i + 1}${pageTurn(f, i) ? ` · ↻ ${pageTurn(f, i)}°` : ''}`;
  cell.classList.toggle('mpage--on', !!pageTurn(f, i));
}

// After files.js drew the list: start the open strips' lazy rendering, and
// let go of files that are no longer in it.
export function syncMergePages(files, list) {
  _files = files;
  for (const f of [..._state.keys()]) {
    if (!files.includes(f)) { _closeDoc(f); _state.get(f)?.urls.forEach(u => u && URL.revokeObjectURL(u)); _state.delete(f); _open.delete(f); }
  }
  files.forEach((f, index) => {
    if (!_open.has(f)) return;
    const strip = list.querySelector(`[data-strip="${index}"]`);
    if (strip) _observe(f, strip);
  });
}

function _observe(f, strip) {
  const s = _state.get(f) || { doc: null, urls: [], queue: [], active: 0, observer: null };
  _state.set(f, s);
  s.observer?.disconnect();
  s.observer = new IntersectionObserver(entries => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      s.observer.unobserve(e.target);
      const i = +e.target.dataset.page;
      if (!s.urls[i] && !s.queue.includes(i)) s.queue.push(i);
    }
    _drain(f, s);
  }, { root: strip, rootMargin: '0px 200px' });
  strip.querySelectorAll('[data-page]').forEach(el => { if (!s.urls[+el.dataset.page]) s.observer.observe(el); });
}

async function _doc(f, s) {
  if (s.doc) return s.doc;
  if (!s.loading) {
    s.loading = (async () => {
      const { loadPdfJs } = await import('./pdfjsLoader.js');
      await loadPdfJs();
      const buf = f._decryptedBuffer ? f._decryptedBuffer.slice(0) : await f.arrayBuffer();
      s.doc = await window.pdfjsLib.getDocument({ isEvalSupported: false, data: new Uint8Array(buf), disableWorker: true }).promise;
      return s.doc;
    })().finally(() => { s.loading = null; });
  }
  return s.loading;
}

function _drain(f, s) {
  while (s.active < MAX_RENDERS && s.queue.length) {
    const i = s.queue.shift();
    if (s.urls[i]) continue;
    s.active++;
    _render(f, s, i).finally(() => { s.active--; _drain(f, s); });
  }
}

async function _render(f, s, i) {
  try {
    const doc = await _doc(f, s);
    if (!_open.has(f)) { _closeDoc(f); return; }   // closed while it loaded
    const page = await doc.getPage(i + 1);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: 140 / Math.max(base.width, base.height) });   // 140 px: sharp at 64 px on a 2× screen
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    const blob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', 0.72));
    page.cleanup?.();
    if (!blob) return;
    s.urls[i] = URL.createObjectURL(blob);
    const cell = [...document.querySelectorAll(`.mpages [data-page="${i}"]`)].find(el => _files[+el.dataset.file] === f);
    const box = cell?.querySelector('.mpage__img');
    if (box && !box.firstChild) {
      const img = document.createElement('img');
      img.src = s.urls[i];
      img.alt = '';
      img.style.transform = `rotate(${((f._rotate || 0) + pageTurn(f, i)) % 360}deg)`;
      box.appendChild(img);
    }
  } catch { /* the page stays a blank box — it still turns */ }
}

function _closeDoc(f) {
  const s = _state.get(f);
  if (!s) return;
  s.observer?.disconnect();
  s.queue = [];
  s.doc?.destroy?.();
  s.doc = null;
}
