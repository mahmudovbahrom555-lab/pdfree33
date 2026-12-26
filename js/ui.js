// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// ============================================================
//  ui.js — UI utilities: toast, progress, page transitions
//  Всё что связано с отображением, но не с бизнес-логикой
// ============================================================

import { id, show, hide, setText } from './utils.js';
import { t } from './i18n.js';

// ── Toast ──────────────────────────────────────────────────

let _toastTimer = null;

/**
 * Показывает уведомление внизу экрана (не блокирует UI)
 * @param {string} message
 * @param {number} [duration=3000]
 * @param {Function} [onClick] — when given, the toast becomes clickable
 *   (pointer-events auto, dotted underline) and dismisses on click.
 */
export function showToast(message, duration = 3000, onClick = null, { action = null } = {}) {
  const el = id('toast');
  if (!el) return;
  el.textContent = message;
  el.classList.add('show');
  el.classList.toggle('toast--clickable', !!onClick && !action);
  el.classList.toggle('toast--action', !!action);
  el.onclick = onClick && !action ? () => { el.classList.remove('show'); onClick(); } : null;
  clearTimeout(_toastTimer);
  // An action is a real button and the message stays until it is used or
  // closed: "Tap to repair it" at the end of a 12-second message was tapped
  // by no one in two weeks, site-wide (2026-12-26).
  if (action) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-action';
    btn.textContent = action.label;
    btn.addEventListener('click', () => { el.classList.remove('show'); action.onClick(); });
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'toast-close';
    close.textContent = '×';
    close.setAttribute('aria-label', t('toast_close'));
    close.addEventListener('click', () => el.classList.remove('show'));
    el.append(' ', btn, close);
    return;
  }
  _toastTimer = setTimeout(() => el.classList.remove('show'), duration);
}

// ── Progress bar ───────────────────────────────────────────

/**
 * Показывает прогресс-бар и устанавливает значение
 * @param {number} percent  0–100
 * @param {string} [label]
 */
export function setProgress(percent, label = '') {
  // the button's fill follows the real percent and creeps on between steps
  // (_creepButton); the thin bar below it shows the real percent itself
  if (percent >= 100) { _btnReal = _btnShown = 100; _stopCreep(); _paintButton(); }
  else {
    _btnReal = percent;
    _btnShown = Math.max(_btnShown, percent);
    _paintButton();
    _startCreep();
  }

  const bar  = id('progressBar');
  const fill = id('progressFill');
  const lbl  = id('progressLabel');
  if (!bar || !fill || !lbl) return;

  bar.style.display = 'block';
  lbl.style.display = 'block';
  fill.style.width  = percent + '%';
  if (label) lbl.textContent = label;
}

/** Скрывает прогресс-бар */
export function hideProgress() {
  hide('progressBar');
  hide('progressLabel');
  id('progressFill').style.width = '0%';
  _resetButtonFill();
  clearLongOpHint();
}

// ── The button's fill keeps moving ─────────────────────────
// A tool's real percent stands still for long steps — a big file's pages
// read, its streams repacked (24 s at 68 % on a 288 MB textbook), a scan's
// language found — and most people who left a big compress did it in its
// first minute, at 0–10 % (2026-12-05). The button's fill and its bright
// edge go on moving (owner, 2026-12-05): toward a little past the real
// percent, then on toward 99, slower the closer they get but never still —
// never back, never to 100 before the work is done.
let _btnReal = 0, _btnShown = 0, _creep = null;
function _paintButton() {
  id('mergeBtn')?.style.setProperty('--fill-pct', _btnShown.toFixed(2) + '%');
}
function _creepButton() {
  if (!id('mergeBtn')?.classList.contains('merge-btn--processing')) { _stopCreep(); return; }
  // a step at least as big as a slow, steady crawl toward 99 (about 0.3 %
  // a second at 75 %): near its target the fill still visibly moves
  const ahead = Math.min(99, _btnReal + Math.max(4, (100 - _btnReal) * 0.25));
  _btnShown = Math.min(99, _btnShown + Math.max((ahead - _btnShown) * 0.04, (99 - _btnShown) * 0.004));
  _paintButton();
}
function _startCreep() { _creep ??= setInterval(_creepButton, 300); }
function _stopCreep() { clearInterval(_creep); _creep = null; }
function _resetButtonFill() {
  _stopCreep();
  _btnReal = _btnShown = 0;
  _paintButton();
}

// ── Long-operation hint ────────────────────────────────────

let _slowTimer = null;

/** Starts a timer; after delayMs shows "Still working…" (or `key`) below the progress bar */
export function startLongOpHint(delayMs = 12000, key = 'still_working') {
  clearLongOpHint();
  _slowTimer = setTimeout(() => {
    const el = id('slowHint');
    if (!el) return;
    el.textContent = t(key);
    el.style.display = 'block';
  }, delayMs);
}

/** Clears the hint timer and hides the hint element */
export function clearLongOpHint() {
  clearTimeout(_slowTimer);
  _slowTimer = null;
  const el = id('slowHint');
  if (el) { el.style.display = 'none'; el.textContent = ''; }
}

// ── Page sections visibility ───────────────────────────────

// Sections marked .js-home-only are automatically toggled by showHomePage/showToolPage.
// To add a new homepage-only section: give it class="js-home-only" in index.html — no JS change needed.
const _homeSections = () => document.querySelectorAll('.js-home-only');

/** Показывает главную страницу (hero + grid) */
export function showHomePage() {
  _homeSections().forEach(el => { el.style.display = ''; });
  hide('toolArea');
}

/** Показывает страницу конкретного инструмента */
export function showToolPage() {
  _homeSections().forEach(el => { el.style.display = 'none'; });
  show('toolArea');
}

// ── Tool header ────────────────────────────────────────────

/**
 * Обновляет заголовок инструмента
 * @param {{ icon: string, title: string, desc: string }} tool
 */
// The tool page's own title as served — written for search results, in its
// language. Replaced by the short UI label ("PDF to Word — PDFree") once the
// page ran, it was the title a search engine rendering the page saw (checked
// on pdfree.io, 2026-12-15; Bing: PDF to Word at position 9 got 0.29 % of
// clicks). Kept on its own tool; another tool opened in the page takes its label.
let _servedTitle = null;   // read on the first header: the page's title is still the served one

export function renderToolHeader(tool, key) {
  _servedTitle ??= { title: document.title, tool: document.body?.dataset.tool };
  setText('toolIcon',  tool.icon);
  setText('toolTitle', tool.title);
  setText('toolDesc',  tool.desc);
  document.title = key && key === _servedTitle.tool && _servedTitle.title
    ? _servedTitle.title : tool.title + ' — PDFree';
}

// ── Process button ─────────────────────────────────────────

/**
 * Переводит кнопку в состояние "обработка"
 */
export function setButtonProcessing() {
  const btn = id('mergeBtn');
  if (!btn) return;
  btn.disabled = true;
  btn.textContent = t('btn_processing');
  btn.classList.add('merge-btn--processing');
  _resetButtonFill();
  _startCreep();
}

/**
 * Сбрасывает кнопку в нормальное состояние
 * @param {string} label
 */
export function setButtonReady(label) {
  const btn = id('mergeBtn');
  btn.disabled = false;
  btn.textContent = label;
  btn.classList.remove('merge-btn--processing');
  _resetButtonFill();
}

/**
 * Блокирует кнопку (нет файлов)
 */
export function setButtonDisabled() {
  id('mergeBtn').disabled = true;
}

// ── Cancel button ──────────────────────────────────────────
// Единственное место управления видимостью кнопки отмены.
// Раньше логика дублировалась в processor.js и app.js —
// теперь оба модуля импортируют эти функции из ui.js.

/** Показывает кнопку отмены */
export function showCancelBtn() {
  const btn = id('cancelBtn');
  if (btn) btn.style.display = 'block';
}

/** Скрывает кнопку отмены */
export function hideCancelBtn() {
  const btn = id('cancelBtn');
  if (btn) btn.style.display = 'none';
}

// a tool's accept list takes pictures as well as PDFs
export const acceptsPhotos = accept => /(^|,)(\.jpe?g|image\/)/i.test(accept);

/** Обновляет мобильную подсказку в dropzone при смене инструмента */
export function setDropHint(accept) {
  const zone = id('dropZone');
  if (!zone) return;
  let hint = zone.querySelector('.drop-mobile-hint');
  if (accept.startsWith('.pdf')) {
    if (!hint) {
      hint = document.createElement('p');
      hint.className = 'drop-mobile-hint';
      zone.appendChild(hint);
    }
    // a tool that takes photos too (Merge, Pages per Sheet, Clean Scan) said
    // "not Photos or Camera" — to people with a receipt's photo (2026-12-05)
    hint.textContent = t(acceptsPhotos(accept) ? 'drop_mobile_hint_photos' : 'drop_mobile_hint');
  } else {
    if (hint) hint.remove();
  }
}

/**
 * Показывает/убирает подсказку про пакетную обработку в дропзоне.
 * Только для инструментов с TOOLS[tool].batch === true (2+ файла →
 * очередь + ZIP, см. processor.js's BATCH_TOOLS) — НЕ для любого
 * multi:true (у merge/jpg2pdf/compare мульти-файл означает N входов → 1
 * результат, а не батч с ZIP на выходе, текст про ZIP там был бы неверным).
 * @param {boolean} hasBatch — tool.batch из config.js
 */
export function setBatchHint(hasBatch) {
  const zone = id('dropZone');
  if (!zone) return;
  let hint = zone.querySelector('.drop-batch-hint');
  if (hasBatch) {
    if (!hint) {
      hint = document.createElement('p');
      hint.className = 'drop-batch-hint';
      zone.appendChild(hint);
    }
    hint.textContent = t('drop_batch_hint');
  } else {
    if (hint) hint.remove();
  }
}
