// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// ============================================================
//  utils.js — Pure helper functions (no DOM, no side effects)
//  Можно тестировать изолированно (см. tests/)
// ============================================================

/**
 * XSS-safe escape строки для вставки в innerHTML
 * @param {string} str
 * @returns {string}
 */
export function esc(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

/**
 * Truncates a long filename in the middle, preserving the start and the
 * extension — "Screenshot 2026-08-12 at 19.19.09.pdf" (38 chars) becomes
 * "Screenshot 2026-08-….pdf" at maxLen=24. Used where a long OS-generated
 * filename (screenshots, camera exports) would otherwise wrap the success
 * card's download confirmation onto 3+ lines.
 * @param {string} name
 * @param {number} [maxLen=24]
 * @returns {string}
 */
export function truncateMiddle(name, maxLen = 24) {
  if (!name || name.length <= maxLen) return name;
  const dotIdx = name.lastIndexOf('.');
  const ext  = dotIdx > 0 ? name.slice(dotIdx) : '';
  const base = dotIdx > 0 ? name.slice(0, dotIdx) : name;
  const keep = Math.max(4, maxLen - ext.length - 1);
  return base.slice(0, keep) + '…' + ext;
}

/**
 * Форматирует байты в читаемый размер файла
 * @param {number} bytes
 * @returns {string}  e.g. "1.4 MB"
 */
export function fmtSize(bytes) {
  if (bytes < 1024)        return bytes + ' B';
  if (bytes < 1_048_576)   return Math.round(bytes / 1024) + ' KB';
  return (bytes / 1_048_576).toFixed(1) + ' MB';
}

/**
 * Shorthand для document.getElementById
 * @param {string} elementId
 * @returns {HTMLElement}
 */
export function id(elementId) {
  return document.getElementById(elementId);
}

/**
 * Показывает элемент (убирает display:none)
 * @param {string} elementId
 */
export function show(elementId) {
  const el = id(elementId); if (el) el.style.display = '';
}

/**
 * Скрывает элемент
 * @param {string} elementId
 */
export function hide(elementId) {
  const el = id(elementId); if (el) el.style.display = 'none';
}

/**
 * Устанавливает textContent элемента
 * @param {string} elementId
 * @param {string} value
 */
export function setText(elementId, value) {
  const el = id(elementId); if (el) el.textContent = value;
}

/**
 * Проверяет, соответствует ли файл допустимым MIME-типам.
 * Атрибут accept на <input> не защищает от drag-and-drop —
 * браузер применяет его только к диалогу выбора файлов.
 *
 * @param {File}     file          - файл для проверки
 * @param {string}   acceptString  - строка accept из config, e.g. ".pdf"
 * @param {Record<string, string[]>} mimeMap - карта ACCEPTED_MIME из config
 * @returns {boolean}
 */
export function isFileAccepted(file, acceptString, mimeMap) {
  const allowed = mimeMap[acceptString];
  if (!allowed) return true; // если карты нет — пропускаем (не блокируем)

  // Проверяем MIME-тип (надёжнее расширения, но может быть пустым на некоторых ОС)
  if (file.type && allowed.includes(file.type)) return true;

  // Запасная проверка по расширению (для случаев когда MIME пустой)
  const ext = file.name.split('.').pop()?.toLowerCase();
  return acceptString.split(',').some(a => a.trim() === '.' + ext);
}

// What a file is by its first bytes, whatever its name says — a PDF saved by
// WeChat or a messenger often has no ".pdf" (or a ".php" from a download
// script), and was refused by name: 27 people in 90 days, most on Merge
// (Analytics "File Rejected", ext=none/other, 2026-12-04). → { ext, type } or null.
// A PDF's header may sit after a few leading bytes (see files.js _preflightPDF).
export function sniffFileType(head) {
  const b = head instanceof Uint8Array ? head : new Uint8Array(head);
  if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return { ext: 'jpg', type: 'image/jpeg' };
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) return { ext: 'png', type: 'image/png' };
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return { ext: 'webp', type: 'image/webp' };
  const text = new TextDecoder('latin1').decode(b.subarray(0, 1024));
  if (text.includes('%PDF-')) return { ext: 'pdf', type: 'application/pdf' };
  return null;
}

// AbortSignal.throwIfAborted() and signal.reason are Chrome 100 / 98, Safari
// 15.4: on an older browser Compress stopped with "throwIfAborted is not a
// function" on 10–50 MB files (Analytics, 2026-11-17). The same, everywhere.
export function abortReason(signal) {
  return signal.reason ?? Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' });
}
export function throwIfAborted(signal) {
  if (signal?.aborted) throw abortReason(signal);
}

// A worker watchdog that does not count time the tab spent in the background.
// A browser starves a hidden tab of CPU (Edge's efficiency mode most), so a big
// file's step can go quiet far past the limit while nothing is wrong: Compress
// timed out for 14 of 15 people with the tab hidden at some point, 12 of them on
// files over 50 MB (Analytics, 2026-11-24). Due while hidden → wait for the tab
// to come back, then a full `ms` again; due after the tab was hidden since the
// last reset → a full `ms` again. A worker that truly hangs still times out:
// `ms` of silence with the tab in view. reset() on each sign of progress;
// stop() when the work ends.
// How much slower this device is than the one the compress time budgets were
// set on (2026-12-02). A fixed budget let a fast Mac fit a PDF under 1 MB and a
// slower machine — CI, a budget laptop — return the same file over it: the
// optional steps ran out of time and were dropped without a word. A short fixed
// task, timed once (best of three): 1 on a machine like that Mac, at most 6 —
// assumed: the budgets were tuned on the owner's Mac, where they all fit.
const _SLOWNESS_REF_MS = 14;   // the task in Chromium on that Mac: 13.5 ms (its efficiency cores: 58)
export function slownessFrom(ms) {
  return Math.min(6, Math.max(1, ms / _SLOWNESS_REF_MS));
}
export function cpuBenchmarkMs() {
  const a = new Uint32Array(1 << 18);
  let best = Infinity, h = 2166136261;
  for (let run = 0; run < 3; run++) {
    const t = performance.now();
    for (let r = 0; r < 40; r++) for (let i = 0; i < a.length; i++) h = Math.imul(h ^ (a[i] = (a[i] + i * 2654435761) >>> 0), 16777619);
    best = Math.min(best, performance.now() - t);
  }
  return h === 42 ? best + 1e-9 : best;   // h read: the loop can't be dropped
}
let _slowness = null;
export function deviceSlowness() {
  _slowness ??= slownessFrom(cpuBenchmarkMs());
  return _slowness;
}

export function startWatchdog(onTimeout, ms, doc = globalThis.document) {
  let timer = null;
  let wasHidden = !!doc?.hidden;
  const onVisibility = () => {
    if (doc.hidden) { wasHidden = true; return; }
    if (timer === null) { wasHidden = false; arm(); }   // it came due while hidden
  };
  function arm() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (doc?.hidden) return;           // onVisibility re-arms on return
      if (wasHidden) { wasHidden = false; arm(); return; }
      stop();
      onTimeout();
    }, ms);
  }
  function stop() {
    clearTimeout(timer);
    timer = null;
    doc?.removeEventListener?.('visibilitychange', onVisibility);
  }
  doc?.addEventListener?.('visibilitychange', onVisibility);
  arm();
  return {
    reset() { wasHidden = !!doc?.hidden; arm(); },
    stop,
  };
}

// A photo or picture Merge takes alongside PDFs, each made one page by
// Images → PDF's own conversion (2026-11-18: 4 people a day brought a .jpg to
// Merge and were turned away). TIFF stays Images → PDF's own: it has a
// decoding path of its own there.
// A presentation (PowerPoint, Keynote, OpenDocument): no tool reads it yet —
// dropping one gets a hint to export it to PDF first (22 dropped in 90 days,
// mostly on Merge, 2026-12-23), not the "choose a PDF, not Photos" message.
export function isPresentationFile(file) {
  return /\.(pptx?|pps[xm]?|pptm|key|odp)$/i.test(file?.name || '')
    || /presentation|powerpoint/i.test(file?.type || '');
}

export function isMergeImage(file) {
  return /^image\/(?:jpeg|png|webp|heic|heif)$/i.test(file.type || '') || /\.(?:jpe?g|png|webp|heic|heif)$/i.test(file.name || '');
}

// A size target as the user typed it: 500 KB is 500,000 bytes (not fmtSize's 1,024)
export function formatTargetBytes(bytes) {
  if (bytes < 1_000) return fmtSize(bytes);
  const mb = bytes >= 1_000_000;
  const value = bytes / (mb ? 1_000_000 : 1_000);
  const number = new Intl.NumberFormat(document.documentElement.lang || undefined, {
    maximumFractionDigits: mb ? 6 : 3,
  }).format(value);
  return `${number} ${mb ? 'MB' : 'KB'}`;
}
