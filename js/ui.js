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
    if (percent > _btnReal) _stepSize = Math.min(10, Math.max(0.5, _stepSize * 0.7 + (percent - _btnReal) * 0.3));
    _noteForEta(percent);
    if (label) _step = _stepOf(label);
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
// edge go on moving (owner, 2026-12-05) — never still, never back, never to
// 100 before the work is done — but only within the step under way: toward
// the real percent plus a usual step. Creeping on toward 99 ran far ahead on a
// slow phone (a 39-page scan in Clean Scan: 65 % on the button at page 3 of
// 39, 11 %), then all but stopped for ten minutes near the end, and people
// took it for stuck and left (owner's Redmi 8, 2026-12-27).
let _btnReal = 0, _btnShown = 0, _creep = null, _stepSize = 4;
function _paintButton() {
  id('mergeBtn')?.style.setProperty('--fill-pct', _btnShown.toFixed(2) + '%');
}
function _creepButton() {
  if (!id('mergeBtn')?.classList.contains('merge-btn--processing')) { _stopCreep(); return; }
  // past the target only by a crawl (0.8 % a minute): it never stands still
  const target = Math.min(99, _btnReal + _stepSize);
  _btnShown = Math.min(99, _btnShown + Math.max((target - _btnShown) * 0.04, 0.004));
  _paintButton();
}
function _startCreep() { _creep ??= setInterval(_creepButton, 300); }
function _stopCreep() { clearInterval(_creep); _creep = null; }
function _resetButtonFill() {
  _stopCreep();
  _btnReal = _btnShown = 0;
  _stepSize = 4;
  _paintButton();
}

// ── What the button says while it works ────────────────────
// On a phone the button is all that is on screen while a tool works — the
// step ("page 3 of 39") and the bar below it are out of sight — so it says
// where the work is, the time it has taken, ticking every second, and, once
// the real pace is known, about how long is left (owner, 2026-12-27).
let _runStart = 0, _tick = null, _step = '', _etaFrom = null, _eta = null, _etaAt = 0;
// "page 3 of 39", "图像 59/472" → "3/39"; not megabytes or percents
const _STEP_RE = /(?<!\d)(?<!\d[.,])(\d+)(?![.,]?\d)(?!\s*(?:[KMG]B|%))\D{1,12}?(?<!\d)(?<!\d[.,])(\d+)(?![.,]?\d)(?!\s*(?:[KMG]B|%))/;
export function _stepOf(label) {
  const m = String(label).match(_STEP_RE);
  if (!m) return '';
  const [n, of] = [+m[1], +m[2]];
  return of > 1 && n <= of ? `${n}/${of}` : '';
}
// left = the rest at the pace since the work got going (5 %): shown once it has
// moved 3 points over 10 s, smoothed, and counted down between steps
function _noteForEta(percent) {
  if (percent < 5 || percent >= 100) return;
  const now = performance.now();
  if (!_etaFrom) { _etaFrom = { t: now, p: percent }; return; }
  const moved = percent - _etaFrom.p, secs = (now - _etaFrom.t) / 1000;
  if (moved < 3 || secs < 10) return;
  const left = (100 - percent) * secs / moved;
  _eta = _eta == null ? left : _eta * 0.6 + left * 0.4;
  _etaAt = now;
}
export function _etaText(leftSecs) {
  if (leftSecs == null || leftSecs < -60) return '';   // overdue: no promise
  return leftSecs < 60 ? t('btn_eta_lt1') : t('btn_eta_min', { m: Math.ceil(leftSecs / 60) });
}
function _paintSub() {
  const btn = id('mergeBtn'), sub = btn?.querySelector('.merge-btn__sub');
  if (!sub || !btn.classList.contains('merge-btn--processing')) { _stopTick(); return; }
  const s = Math.floor((performance.now() - _runStart) / 1000);
  const left = _eta == null ? null : _eta - (performance.now() - _etaAt) / 1000;
  sub.textContent = [_step, `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`, _etaText(left)].filter(Boolean).join(' · ');
}
function _stopTick() { clearInterval(_tick); _tick = null; }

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
  const main = document.createElement('span'), sub = document.createElement('span');
  main.className = 'merge-btn__main'; main.textContent = t('btn_processing');
  sub.className = 'merge-btn__sub';
  btn.replaceChildren(main, sub);
  btn.classList.add('merge-btn--processing');
  _resetButtonFill();
  _startCreep();
  _runStart = performance.now(); _step = ''; _etaFrom = null; _eta = null;
  _stopTick(); _paintSub(); _tick = setInterval(_paintSub, 1000);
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
  _stopTick();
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
