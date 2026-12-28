// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors

import { previewExcelStyle } from './pdf2excelStyles.js';
import { mountExcelAreaPicker } from './pdf2excelAreaUI.js';
import { id } from './utils.js';
import { loadPdfJs } from './pdf2jpgUI.js';
import { getDocumentFromFile } from './pdfRange.js';
import { preprocessPdfBuffer } from './decryptPdf.js';
import { loadingRow } from './uiComponents.js';
import { detectTables, groupItemsIntoLines } from './pdf2wordTables.js';
import { t, tp } from './i18n.js';
import { pagesToRangeString } from './pageSelectorUtils.js';

// Locale-correct slugs for the "Run OCR first" / "PDF to Word" cross-links in
// the hints below. This module is shared across every locale's page, and
// both target tools are served at translated pathnames in non-English
// locales (e.g. /ru/raspoznat-tekst-pdf/, /de/pdf-zu-word/) — bare
// '/ocr-pdf/' / '/pdf-to-word/' hrefs resolve to the English pages
// regardless of which locale the user is on. Mirrors the per-locale slugs in
// data/tools-config.json (same table/pattern as the fix in js/ocrUI.js).
const OCR_SLUGS      = { en: 'ocr-pdf', de: 'ocr-pdf', es: 'ocr-pdf', fr: 'ocr-pdf', pt: 'ocr-pdf', id: 'ocr-pdf', vi: 'nhan-dang-van-ban-pdf', ru: 'raspoznat-tekst-pdf', ja: 'pdf-moji-ninshiki', tr: 'metin-tanima-pdf', it: 'riconosci-testo-pdf', ko: 'pdf-munja-insik', nl: 'pdf-tekstherkenning', pl: 'rozpoznaj-tekst-pdf', 'zh-CN': 'pdf-wenzi-shibie', ar: 'taarruf-dawi-pdf' };
const PDF2WORD_SLUGS = { en: 'pdf-to-word', de: 'pdf-zu-word', es: 'pdf-a-word', fr: 'pdf-en-word', pt: 'pdf-para-word', id: 'pdf-ke-word', vi: 'pdf-sang-word', ru: 'pdf-v-word', ja: 'pdf-word-henkan', tr: 'pdf-word-donustur', it: 'pdf-in-word', ko: 'pdf-word-byeonhwan', nl: 'pdf-naar-word', pl: 'pdf-do-word', 'zh-CN': 'pdf-zhuan-word', ar: 'pdf-ila-word' };
function _crossToolHref(slugs) {
  const seg = location.pathname.split('/')[1];
  const lc  = Object.prototype.hasOwnProperty.call(slugs, seg) ? seg : 'en';
  const slug = slugs[lc] || slugs.en;
  return lc === 'en' ? `/${slug}/` : `/${lc}/${slug}/`;
}

// ── State ─────────────────────────────────────────────────────────────────────
let _file      = null;
let _pageCount = 0;
let _loading   = false;
let _scanTask  = null;
let _scanGen   = 0;    // incremented on each new file — cancels stale background scans
let _area      = null;
let _disposeArea = null;

export function getPdf2ExcelParams() {
  return {
    pageCount: _pageCount, loading: _loading, decimalSeparator: id('p2eDecimalSeparator')?.value,
    area: _area ? { page: _area.page, bounds: _area.bounds, file: _file } : null,
  };
}

function _releaseScan() {
  const task = _scanTask;
  _scanTask = null;
  if (task) void task.destroy().catch(() => {});
}

function _releaseArea() {
  _disposeArea?.();
  _disposeArea = null;
}

async function _openPreviewDocument(file, isCurrent) {
  // Only trust range loading for files known to be unencrypted.
  await file._encryptionCheck?.catch(() => {});
  const opts = { isEvalSupported: false, useSystemFonts: false, verbosity: 0, disableJavaScript: true };
  if (!isCurrent()) return null;
  if (!file._decryptedBuffer && file._pdfMeta?.mayBeEncrypted === false) return getDocumentFromFile(file, opts);
  const buffer = file._decryptedBuffer
    ? file._decryptedBuffer.slice(0)
    : await preprocessPdfBuffer(await file.arrayBuffer());
  return isCurrent() ? window.pdfjsLib.getDocument({ ...opts, data: new Uint8Array(buffer) }) : null;
}

// ── Public API ────────────────────────────────────────────────────────────────

export async function initPdf2ExcelOptions(input) {
  const el = id('pdf2excelOptions');
  if (!el) return;

  const files = Array.isArray(input) ? input : [input];
  const [file] = files;
  const single = files.length === 1;
  const gen = ++_scanGen;
  _releaseScan();
  _releaseArea();
  if (file !== _file || !single) _area = null;
  _file    = file;
  _loading = true;
  el.innerHTML    = loadingRow(t('val_analysing_pdf'));
  el.style.display = '';

  try {
    await loadPdfJs();
    if (gen !== _scanGen) return;
    const task = await _openPreviewDocument(file, () => gen === _scanGen);
    if (!task) return;
    if (gen !== _scanGen) { void task.destroy().catch(() => {}); return; }
    _scanTask = task;
    const doc = await task.promise;
    if (gen !== _scanGen) return;

    _pageCount = doc.numPages;

    void _scanTablesBackground(doc, gen).catch(() => {}).finally(() => {
      if (_scanTask === task) _releaseScan();
    });

    _loading = false;
    _render(file, single);
  } catch (err) {
    if (gen !== _scanGen) return;
    _releaseScan();
    _loading = false;
    el.innerHTML = `
      <div class="compress-scan compress-scan--found" role="alert">
        ${t('p2w_cannot_read', { msg: _esc(err.message) })}
      </div>`;
  }
}

export function hidePdf2ExcelOptions() {
  const el = id('pdf2excelOptions');
  if (el) { el.style.display = 'none'; el.innerHTML = ''; }
  _file = null; _pageCount = 0; _loading = false;
  _area = null;
  ++_scanGen;
  _releaseScan();
  _releaseArea();
  clearP2eConfidence();
}

// ── Render ────────────────────────────────────────────────────────────────────

function _render(file, single) {
  const el = id('pdf2excelOptions');
  if (!el) return;

  const name = file.name.length > 35 ? file.name.slice(0, 32) + '…' : file.name;

  el.innerHTML = `
    <div class="compress-info">
      <span class="compress-info__name"></span>
      <span class="compress-info__dot">·</span>
      <span class="compress-info__meta">${tp(_pageCount, 'split_info_page', 'split_info_pages', { n: _pageCount })}</span>
    </div>

    <label class="p2e-number-format" for="p2eDecimalSeparator">
      ${t('p2e_number_format')}
      <select id="p2eDecimalSeparator">
        <option value="auto">${t('p2e_number_auto')}</option>
        <option value="dot">. (1.23)</option>
        <option value="comma">, (1,23)</option>
      </select>
    </label>

    ${single ? '<div id="p2eAreaPicker"></div>' : ''}

    <div id="p2eModeHint" class="compress-scan compress-scan--ok" role="status" aria-live="polite">
      ${t('p2e_mode_hint')}
    </div>
  `;
  const nameEl = el.querySelector('.compress-info__name');
  nameEl.title = file.name;
  nameEl.textContent = name;
  id('p2eDecimalSeparator')?.addEventListener('change', _invalidateExcelResult);
  const picker = el.querySelector('#p2eAreaPicker');
  if (picker) {
    _disposeArea = mountExcelAreaPicker(picker, {
      pageCount: _pageCount,
      currentArea: _area,
      openDocument: isCurrent => _openPreviewDocument(file, isCurrent),
      onChange: area => {
        _area = area;
        _invalidateExcelResult();
      },
    });
  }
}

function _invalidateExcelResult() {
  clearP2eConfidence();
  document.dispatchEvent(new Event('pdfree:excel-format-changed'));
}

function _esc(str) {
  const d = document.createElement('div'); d.textContent = str; return d.innerHTML.replace(/"/g, '&quot;');
}

// ── Background table scanner ──────────────────────────────────────────────────
// Runs detectTables() on first N pages after PDF loads.
// Shows a compact info badge in the UI when tables are found — same technique
// as pdf2wordUI.js's _scanTablesBackground (kept separate rather than shared
// since the two tools' UI markup/hint text genuinely differ).
const SCAN_PAGES = 5;   // scan only first N pages to keep init snappy

async function _scanTablesBackground(doc, gen) {
  const pageLimit = Math.min(doc.numPages, SCAN_PAGES);
  let totalTables    = 0;
  let totalTextItems = 0;

  for (let p = 1; p <= pageLimit; p++) {
    const page    = await doc.getPage(p);
    const content = await page.getTextContent({ normalizeWhitespace: false });
    page.cleanup?.();

    const items = content.items
      .filter(item => 'str' in item && item.str.trim())
      .map(item => ({
        str:      item.str,
        x:        item.transform[4],
        y:        item.transform[5],
        fontSize: (item.height > 0 ? item.height : Math.abs(item.transform[3])) || 10,
      }));

    totalTextItems += items.length;

    const lines = groupItemsIntoLines(items);

    totalTables += detectTables(lines, { keepRepeatedRows: true }).length;
  }

  if (gen !== _scanGen) return;

  const el = id('pdf2excelOptions');
  if (!el) return;

  const hint = id('p2eModeHint');

  // ── OCR hint: pure-image PDF has no extractable text layer ───────────────
  const ocrHintEl   = el.querySelector('#p2eOcrHint');
  const noExtractableText = totalTextItems === 0;
  if (noExtractableText) {
    if (!ocrHintEl && hint) {
      const div = document.createElement('div');
      div.id        = 'p2eOcrHint';
      div.className = 'compress-scan compress-scan--found';
      div.style.cssText = 'margin-top:8px;font-size:13px;padding:10px 12px';
      div.setAttribute('role', 'alert');
      div.innerHTML =
        t('p2e_ocr_hint') +
        `<a href="${_crossToolHref(OCR_SLUGS)}" style="color:inherit;font-weight:600;white-space:nowrap">` +
        `${t('p2e_ocr_scans')}</a>`;
      hint.before(div);
    }
  } else if (ocrHintEl) {
    ocrHintEl.remove();
  }

  // ── Table badge / no-tables nudge ─────────────────────────────────────────
  const badge = el.querySelector('#p2eTableBadge');
  if (totalTables > 0) {
    const msg = tp(totalTables, 'p2e_tables_detected_one', 'p2e_tables_detected_many', { n: totalTables });
    if (badge) {
      badge.textContent = msg;
    } else if (hint) {
      const div = document.createElement('div');
      div.id        = 'p2eTableBadge';
      div.className = 'compress-scan';
      div.style.cssText = 'margin-top:8px;font-size:12px;color:var(--text3);padding:6px 10px';
      div.textContent   = msg;
      hint.after(div);
    }
  } else {
    if (badge) badge.remove();
    if (!noExtractableText && !el.querySelector('#p2eNoTableHint') && hint) {
      const div = document.createElement('div');
      div.id        = 'p2eNoTableHint';
      div.className = 'compress-scan';
      div.style.cssText = 'margin-top:8px;font-size:12px;color:var(--text3);padding:6px 10px';
      div.innerHTML =
        t('p2e_no_table_hint') +
        `<a href="${_crossToolHref(PDF2WORD_SLUGS)}" style="color:var(--green-text);font-weight:600">${t('p2e_pdf_to_word_link')}</a>${t('p2e_instead_suffix')}`;
      hint.after(div);
    }
  }
}

// ── Confidence report ─────────────────────────────────────────────────────────

export function renderP2eConfidence({ tableCount, skippedPages = [], imagePages = [], previews = [] }) {
  const el = id('p2eConfidence');
  if (!el) return;

  el.replaceChildren();
  el.style.display = tableCount || skippedPages.length || imagePages.length ? '' : 'none';
  if (tableCount) {
    const count = document.createElement('div');
    count.className = 'p2w-confidence__row';
    count.textContent = tp(tableCount, 'p2e_table_count_one', 'p2e_table_count_many', { n: tableCount });
    el.append(count);
  }

  for (const [pages, key] of [[skippedPages, 'p2e_skipped_pages'], [imagePages, 'p2e_image_pages']]) {
    if (!pages.length) continue;
    const warning = document.createElement('div');
    warning.className = 'compress-scan compress-scan--found';
    const message = document.createElement('span');
    message.textContent = t(key, { pages: `\u2066${pagesToRangeString(pages)}\u2069` }) + ' ';
    const link = document.createElement('a');
    link.href = _crossToolHref(OCR_SLUGS);
    link.textContent = t('p2e_ocr_scans');
    warning.append(message, link);
    el.append(warning);
  }

  if (previews.length) {
    const preview = document.createElement('div');
    preview.id = 'p2ePreview';
    preview.className = 'p2e-preview';
    previews.forEach(({ name, rows, rowCount, pages, headerRows = 1, merges = [], cellStyles = [], columnWidths = [], rowHeights = [] }, i) => {
      const details = document.createElement('details');
      details.open = i === 0;
      const summary = document.createElement('summary');
      const pageRange = `\u2066${pagesToRangeString(pages)}\u2069`;
      summary.textContent = `${name} · ${t('p2e_preview_meta', { n: rowCount, pages: pageRange })}`;
      const scroll = document.createElement('div');
      scroll.className = 'p2e-preview-scroll';
      scroll.tabIndex = 0;
      scroll.setAttribute('role', 'region');
      scroll.setAttribute('aria-label', summary.textContent);
      const table = document.createElement('table');
      if (columnWidths.length) {
        table.style.width = `${columnWidths.reduce((sum, width) => sum + width * 7, 0)}px`;
        table.style.tableLayout = 'fixed';
        const group = document.createElement('colgroup');
        columnWidths.forEach(width => {
          const column = document.createElement('col');
          column.style.width = `${width * 7}px`;
          group.append(column);
        });
        table.append(group);
      }
      const spansHeader = merges.some(({ row, rowSpan = 1 }) => row < headerRows && row + rowSpan > headerRows);
      const head = headerRows > 0 && !spansHeader ? table.createTHead() : null;
      const body = table.createTBody();
      rows.forEach((row, index) => {
        const isHeader = index < headerRows;
        const tr = (isHeader && head ? head : body).insertRow();
        if (rowHeights[index]) tr.style.height = rowHeights[index] + 'pt';
        for (let col = 0; col < row.length; col++) {
          if (merges.some(span => span.row < index && index < span.row + (span.rowSpan ?? 1) &&
            col >= span.from && col <= span.to)) continue;
          const merge = merges.find(span => span.row === index && span.from === col);
          const cell = document.createElement(isHeader ? 'th' : 'td');
          if (isHeader) cell.scope = merge ? 'colgroup' : 'col';
          cell.textContent = row[col];
          if (columnWidths.length) cell.style.minWidth = '0';
          previewExcelStyle(cell, cellStyles[index]?.[col]);
          if (merge) {
            cell.colSpan = merge.to - merge.from + 1;
            cell.rowSpan = Math.min(merge.rowSpan ?? 1, rows.length - index);
            col = merge.to;
          }
          tr.append(cell);
        }
      });
      scroll.append(table);
      details.append(summary, scroll);
      preview.append(details);
    });
    el.append(preview);
  }
}

export function clearP2eConfidence() {
  const el = id('p2eConfidence');
  if (!el) return;
  el.innerHTML    = '';
  el.style.display = 'none';
}
