// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// ============================================================
//  excel2pdfCore.js — Excel → PDF without the DOM: a CSV's cells, a cell's
//  text as Excel shows it, and which rows and columns go on which page.
//  Used by js/excel2pdfUI.js / processor.js (reading) and
//  js/excel2pdfWorker.js (drawing); tested in tests/excel2pdf.test.js.
// ============================================================

// ── CSV ─────────────────────────────────────────────────────────────────
// UTF-8 with or without a BOM; the delimiter is the one of ; , tab that splits
// the first lines into the most equal columns (a European CSV uses ; because ,
// is its decimal mark). Quotes, doubled quotes and line breaks inside quotes.
export function csvDelimiter(text) {
  const lines = [];
  let line = '', quoted = false;
  for (const char of text) {
    if (char === '"') quoted = !quoted;
    if ((char === '\n' || char === '\r') && !quoted) {
      if (line) lines.push(line);
      line = '';
      if (lines.length >= 20) break;
    } else line += char;
  }
  if (line) lines.push(line);
  let best = ',', bestScore = -1;
  for (const delimiter of [';', ',', '\t']) {
    const counts = lines.map(value => value.replace(/"[^"]*"/g, '').split(delimiter).length - 1);
    if (!counts.length || !counts[0]) continue;
    const same = counts.filter(count => count === counts[0]).length;
    const score = same * 1000 + counts[0];
    if (score > bestScore) { best = delimiter; bestScore = score; }
  }
  return best;
}

export function parseCsv(input) {
  const text = input.replace(/^\uFEFF/, '');
  const delimiter = csvDelimiter(text);
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell === '') quoted = true;
    else if (char === delimiter) { row.push(cell); cell = ''; }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += char;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

// ── A cell's text as Excel shows it ─────────────────────────────────────
// ExcelJS gives the stored value and the number format; the shown text is the
// format applied (SSF, the formatter of SheetJS): 1234.5 with "#,##0.00" is
// "1,234.50". A formula shows its cached result — never recomputed.
const DAY_MS = 86400000;
export function excelSerial(date, date1904 = false) {
  // ExcelJS reads a date as UTC midnight of the serial's day
  return (date.getTime() - Date.UTC(1899, 11, 30)) / DAY_MS - (date1904 ? 1462 : 0);
}

export function cellText(value, numFmt, ssf, { date1904 = false } = {}) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object' && !(value instanceof Date)) {
    if (Array.isArray(value.richText)) return value.richText.map(part => part.text).join('');
    if ('result' in value || 'formula' in value || 'sharedFormula' in value) {
      return value.result === undefined ? '' : cellText(value.result, numFmt, ssf, { date1904 });
    }
    if ('text' in value) return String(value.text ?? '');
    if ('error' in value) return String(value.error);
    return '';
  }
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'string') return value;
  const number = value instanceof Date ? excelSerial(value, date1904) : value;
  if (!Number.isFinite(number)) return String(value);
  const format = numFmt || (value instanceof Date ? 'yyyy-mm-dd' : 'General');
  try {
    return ssf.format(format, number, { date1904 });
  } catch {
    // a date format with a bare "." or "," between its parts ("dd.mm.yyyy", as
    // LibreOffice and openpyxl write it; Excel writes "dd\.mm\.yyyy") — SSF
    // reads the dot as a decimal point and gives up
    try {
      return ssf.format(format.replace(/(^|[^\\])([.,])/g, '$1\\$2'), number, { date1904 });
    } catch {
      return String(number);
    }
  }
}

// ── Which rows and columns go on which page ──────────────────────────────
// All columns fit the page width (a cut column is the worst result): portrait
// while the table fits it at ≥ 90 %, else landscape; the text never goes below
// a readable size (MIN_TEXT_PT) — past it, the columns are split into strips,
// the first column repeated on each (as Excel prints "down, then over").
// Rows that don't fit run on to the next page with the header rows repeated.
// The file's own print settings win: an orientation, "fit to N pages wide".
export const MIN_TEXT_PT = 7;
export const PAPER = { a4: [595.28, 841.89], letter: [612, 792] };
const PORTRAIT_KEEP = 0.9;

// cols: [width pt], rows: [height pt]; options: { paper, orientation: 'auto' |
// 'portrait' | 'landscape', fit: 'width' | 'actual', margins: { left, right,
// top, bottom } pt, header: rows repeated, fitToWidth: 1 (the file asks) | 0,
// bodyPt: the body text size }
export function planPages(cols, rows, options = {}) {
  const [paperW, paperH] = PAPER[options.paper] || PAPER.a4;
  const margins = { left: 36, right: 36, top: 36, bottom: 42, ...options.margins };
  const header = Math.min(options.header ?? 1, rows.length);
  const tableW = cols.reduce((sum, width) => sum + width, 0) || 1;
  const usable = landscape => (landscape ? paperH : paperW) - margins.left - margins.right;
  const minScale = Math.min(1, MIN_TEXT_PT / (options.bodyPt || 11));
  const wantsFit = options.fit !== 'actual';

  let landscape;
  if (options.orientation === 'portrait') landscape = false;
  else if (options.orientation === 'landscape') landscape = true;
  else landscape = wantsFit && tableW * PORTRAIT_KEEP > usable(false);

  let scale = wantsFit ? Math.min(1, usable(landscape) / tableW) : 1;
  // the file's "fit to 1 page wide" is the author's choice — kept even below
  // the readable size, but never below half of it; and a table that misses
  // the readable size by under 10 % stays on its pages: one column alone on a
  // page of its own was worse (25 columns on Letter, 2026-12-23)
  if (options.fitToWidth === 1) scale = Math.max(scale, minScale / 2);
  else if (scale < minScale * 0.9) scale = minScale;

  // column strips: as many columns as fit, the first column repeated after the
  // first strip when it is narrow (a name or number column) — not a wide one
  const width = usable(landscape) / scale;
  const repeatFirst = cols.length > 1 && cols[0] <= width * 0.3;
  const strips = [];
  for (let start = 0; start < cols.length;) {
    let used = strips.length && repeatFirst ? cols[0] : 0, end = start;
    while (end < cols.length && (end === start || used + cols[end] <= width + 0.01)) used += cols[end++];
    strips.push([start, end]);
    start = end;
  }

  const height = ((landscape ? paperW : paperH) - margins.top - margins.bottom) / scale;
  const headerH = rows.slice(0, header).reduce((sum, h) => sum + h, 0);
  const pages = [];
  for (const [colStart, colEnd] of strips) {
    let start = 0;
    while (start < rows.length) {
      // the header rows stand on top of every page after the first
      let used = start ? headerH : 0, end = start;
      while (end < rows.length && (end === start || used + rows[end] <= height + 0.01)) used += rows[end++];
      pages.push({
        rows: [start, end], cols: [colStart, colEnd],
        repeatRows: start && header ? [0, header] : null,
        repeatCol: colStart > 0 && repeatFirst,
      });
      start = end;
    }
  }
  return { landscape, scale, paper: landscape ? [paperH, paperW] : [paperW, paperH], margins, pages };
}

// ── A worksheet as plain data (from ExcelJS, for the drawing worker) ─────
// Widths in points: an Excel column is measured in characters of the default
// font (7 px each at Calibri 11, plus 5 px of padding; 96 px = 72 pt).
export const colWidthPt = chars => Math.max(0, Math.trunc(((256 * chars + Math.trunc(128 / 7)) / 256) * 7)) * 0.75;
const DEFAULT_COL_CHARS = 8.43, DEFAULT_ROW_PT = 15;
// The Office theme's colours, for a colour given as theme + tint (ExcelJS
// leaves themes unresolved)
const THEME = ['FFFFFF', '000000', 'E7E6E6', '44546A', '4472C4', 'ED7D31', 'A5A5A5', 'FFC000', '5B9BD5', '70AD47'];
function colour(value) {
  if (!value) return null;
  let hex = value.argb ? value.argb.slice(-6) : value.theme !== undefined ? THEME[value.theme] : null;
  if (!hex || !/^[0-9A-Fa-f]{6}$/.test(hex)) return null;
  let [r, g, b] = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
  const tint = value.tint || 0;
  if (tint) [r, g, b] = [r, g, b].map(c => (tint < 0 ? c * (1 + tint) : c + (1 - c) * tint));
  return [r, g, b];
}
const edge = side => (side?.style ? { width: /thick/.test(side.style) ? 1.5 : /medium/.test(side.style) ? 1 : 0.5, color: colour(side.color) || [0, 0, 0] } : null);
const MAX_ROW = 1048576, MAX_COL = 16384;
const columnIndex = letters => [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

// "A1:C3" or a whole row/column range → inclusive, zero-based coordinates.
export function rangeOf(ref) {
  const address = String(ref || '').trim().split('!').pop().replace(/\$/g, '');
  const cells = /^([A-Z]+)([1-9]\d*)(?::([A-Z]+)([1-9]\d*))?$/.exec(address);
  const rows = /^([1-9]\d*):([1-9]\d*)$/.exec(address);
  const cols = /^([A-Z]+):([A-Z]+)$/.exec(address);
  let a, b;
  if (cells) {
    a = [columnIndex(cells[1]), +cells[2] - 1];
    b = cells[3] ? [columnIndex(cells[3]), +cells[4] - 1] : a;
  } else if (rows) {
    a = [0, +rows[1] - 1];
    b = [MAX_COL - 1, +rows[2] - 1];
  } else if (cols) {
    a = [columnIndex(cols[1]), 0];
    b = [columnIndex(cols[2]), MAX_ROW - 1];
  } else return null;
  const [right, bottom] = [Math.max(a[0], b[0]), Math.max(a[1], b[1])];
  if (right >= MAX_COL || bottom >= MAX_ROW) return null;
  return { left: Math.min(a[0], b[0]), top: Math.min(a[1], b[1]), right, bottom };
}

// ExcelJS 4.4 keeps only the first range of each Print_Area defined name.
// Read the original ranges in order, including commas inside quoted names.
export function workbookPrintAreas(xml) {
  const sheets = [...xml.getElementsByTagNameNS('*', 'sheet')];
  const areas = new Map();
  for (const definition of xml.getElementsByTagNameNS('*', 'definedName')) {
    const index = definition.getAttribute('localSheetId');
    if (definition.getAttribute('name') !== '_xlnm.Print_Area' || !/^\d+$/.test(index ?? '')) continue;
    const name = sheets[Number(index)]?.getAttribute('name');
    if (!name) continue;
    const ranges = definition.textContent.match(/(?:'(?:[^']|'')*'|[^,'])+/g) || [];
    if (!areas.has(name)) areas.set(name, []);
    areas.get(name).push(...ranges.map(rangeOf).filter(Boolean));
  }
  return areas;
}

const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;

// What a sheet leaves out of the PDF is said, never silently: pictures, right-
// to-left text, formulas with no saved result (left: Set of codes).
export function sheetModels(ws, ssf, { date1904 = false, printAreas } = {}, left = new Set()) {
  let lastRow = -1, lastCol = -1;
  const cells = [];
  ws.eachRow({ includeEmpty: false }, (row, r) => {
    row.eachCell({ includeEmpty: false }, (cell, c) => {
      const value = cell.value;
      const missingFormula = value && typeof value === 'object' &&
        ('formula' in value || 'sharedFormula' in value) && value.result === undefined;
      const text = cellText(value, cell.numFmt, ssf, { date1904 });
      const fill = cell.fill?.type === 'pattern' && cell.fill.pattern === 'solid' ? colour(cell.fill.fgColor) : null;
      const border = cell.border || {};
      const style = {
        bold: !!cell.font?.bold, italic: !!cell.font?.italic, size: cell.font?.size || 11, color: colour(cell.font?.color) || [0, 0, 0],
        serif: /times|serif|song|ming|georgia|garamond|cambria/i.test(cell.font?.name || ''), mono: /courier|mono|consolas/i.test(cell.font?.name || ''),
        align: cell.alignment?.horizontal || (typeof value === 'number' || value instanceof Date || (typeof value?.result === 'number') ? 'right' : 'left'),
        valign: cell.alignment?.vertical || 'bottom', wrap: !!cell.alignment?.wrapText,
      };
      const lines = { top: edge(border.top), right: edge(border.right), bottom: edge(border.bottom), left: edge(border.left) };
      if (!text && !fill && !missingFormula && !Object.values(lines).some(Boolean)) return;
      (cells[r - 1] ||= [])[c - 1] = { text, fill, lines, ...style, missingFormula: !!missingFormula };
      lastRow = Math.max(lastRow, r - 1);
      lastCol = Math.max(lastCol, c - 1);
    });
  });
  if (ws.getImages?.().length) left.add('pictures_skipped');

  const saved = (ws.pageSetup?.printArea || '').split('&&').map(rangeOf).filter(Boolean);
  const areas = printAreas ?? (saved.length ? saved : [{ top: 0, left: 0, bottom: lastRow, right: lastCol }]);
  const merges = (ws.model?.merges || []).map(rangeOf).filter(Boolean);
  return areas.map(area => printAreaModel(ws, area, { cells, lastRow, lastCol, merges }, left));
}

function printAreaModel(ws, area, { cells, lastRow, lastCol, merges: sheetMerges }, left) {
  const rowIds = [], colIds = [];
  for (let r = area.top; r <= Math.min(area.bottom, lastRow); r++) if (!ws.getRow(r + 1).hidden) rowIds.push(r);
  for (let c = area.left; c <= Math.min(area.right, lastCol); c++) if (!ws.getColumn(c + 1).hidden) colIds.push(c);
  const cols = colIds.map(c => colWidthPt(ws.getColumn(c + 1).width ?? ws.properties?.defaultColWidth ?? DEFAULT_COL_CHARS));
  const rows = rowIds.map(r => ws.getRow(r + 1).height ?? ws.properties?.defaultRowHeight ?? DEFAULT_ROW_PT);
  // a row with no height in the file is sized by Excel to its wrapped text
  // when shown — js/excel2pdfWorker.js grows it the same way
  const autoRows = rowIds.map(r => ws.getRow(r + 1).height === undefined);
  const rowAt = new Map(rowIds.map((r, i) => [r, i])), colAt = new Map(colIds.map((c, i) => [c, i]));
  const grid = rowIds.map(r => colIds.map(c => {
    const cell = cells[r]?.[c];
    if (!cell) return null;
    if (cell.missingFormula) left.add('formula_no_result');
    if (RTL.test(cell.text)) left.add('rtl_unsupported');
    return cell;
  }));
  const merges = sheetMerges.flatMap(m => {
    const top = rowAt.get(m.top), left = colAt.get(m.left);
    if (top === undefined || left === undefined) return [];
    const bottom = Math.max(...[...rowAt].filter(([r]) => r <= m.bottom).map(([, i]) => i));
    const right = Math.max(...[...colAt].filter(([c]) => c <= m.right).map(([, i]) => i));
    return [{ top, left, bottom, right }];
  });
  // print titles ("1:2") — else the first row repeats when it looks like a header
  const titles = /^\$?(\d+):\$?(\d+)$/.exec(ws.pageSetup?.printTitlesRow || '');
  const header = titles ? Math.max(0, +titles[2] - area.top) : 1;
  const bodySizes = grid.flat().filter(Boolean).map(cell => cell.size);
  const setup = ws.pageSetup || {};
  return {
    name: ws.name, cols, rows, autoRows, grid, merges, header,
    bodyPt: bodySizes.sort((a, b) => a - b)[Math.floor(bodySizes.length / 2)] || 11,
    orientation: setup.orientation === 'landscape' || setup.orientation === 'portrait' ? setup.orientation : 'auto',
    fitToWidth: setup.fitToPage && setup.fitToWidth === 1 ? 1 : 0,
    margins: setup.margins ? { left: setup.margins.left * 72, right: setup.margins.right * 72, top: setup.margins.top * 72, bottom: setup.margins.bottom * 72 } : null,
  };
}

// A CSV as the same plain data: every cell plain text, numbers aligned right
export function csvModel(rows, name) {
  const width = Math.max(0, ...rows.map(row => row.length));
  const grid = rows.map(row => Array.from({ length: width }, (_, c) => {
    const text = row[c] ?? '';
    if (!text) return null;
    const numeric = /^[-+]?[\d\s.,]+%?$/.test(text.trim());
    return { text, fill: null, lines: {}, bold: false, italic: false, size: 11, color: [0, 0, 0], serif: false, mono: false,
      align: numeric ? 'right' : 'left', valign: 'bottom', wrap: false };
  }));
  // a column as wide as its longest text, in characters, within 6–50
  const cols = Array.from({ length: width }, (_, c) => colWidthPt(Math.min(50, Math.max(6, ...rows.map(row => [...(row[c] || '')].reduce((n, ch) => n + (/[⺀-￯]/.test(ch) ? 2 : 1), 0) + 1)))));
  return { name, cols, rows: rows.map(() => DEFAULT_ROW_PT), autoRows: rows.map(() => true), grid, merges: [], header: 1, bodyPt: 11, orientation: 'auto', fitToWidth: 0, margins: null };
}
