// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// ============================================================
//  excel2pdfWorker.js — draws Excel → PDF off the page's main thread.
//  Gets each sheet as plain data (js/excel2pdfCore.js sheetModels/csvModel),
//  plans its pages (planPages) and draws them with pdf-lib: fills, real text,
//  borders. Latin, Cyrillic, Greek and digits in Liberation, Chinese and
//  Japanese in Noto Sans SC, piece by piece — fontkit lays a digit inside
//  Chinese text out as another glyph in Noto SC (read back as 盬, 2026-12-23).
//  Noto SC is embedded whole and subset by MuPDF afterwards, as Quick Edit
//  does (fontkit's own Noto SC subset can hold invisible glyphs).
//  → { bytes, left: [codes of what was left out], pages }
// ============================================================

import { planPages } from './excel2pdfCore.js';

let PDFLib, fontkit, mupdf;
const ready = Promise.all([
  import('./vendor/pdf-lib.min.js'), import('./vendor/fontkit.umd.js'), import('./vendor/mupdf-1.28.1/mupdf.js'),
]).then(([, , engine]) => { ({ PDFLib, fontkit } = self); mupdf = engine.default; });
const CHINESE_FONT = './vendor/noto/notosanssc-v40.ttf';
const PAD = 2;   // pt inside a cell, before scaling — Excel's ~2 px

const fontBytes = new Map();
function loadFont(path) {
  if (!fontBytes.has(path)) {
    fontBytes.set(path, fetch(new URL(path, import.meta.url)).then(response => {
      if (!response.ok) throw new Error('font');
      return response.arrayBuffer();
    }).catch(error => { fontBytes.delete(path); throw error; }));
  }
  return fontBytes.get(path);
}
const latinPath = ({ serif, mono, bold, italic }) =>
  `./vendor/liberation-fonts/Liberation${mono ? 'Mono' : serif ? 'Serif' : 'Sans'}-${(bold ? 'Bold' : '') + (italic ? 'Italic' : '') || 'Regular'}.ttf`;

async function draw({ sheets, options }, progress) {
  const doc = await PDFLib.PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setProducer('PDFree (pdfree.io)');
  doc.setCreator('PDFree Excel to PDF');
  const fonts = new Map();
  const font = async path => {
    if (!fonts.has(path)) {
      const embedded = await doc.embedFont(await loadFont(path), { subset: path !== CHINESE_FONT });
      fonts.set(path, { embedded, has: new Set(embedded.getCharacterSet()) });
    }
    return fonts.get(path);
  };
  const left = new Set();
  // how the text fitted: cells drawn, made smaller to fit, still cut at the
  // cell's edge (the quality loop's measure, and a notice when any is cut)
  const fit = { cells: 0, shrunk: 0, clipped: 0, minPt: Infinity };
  // a text in pieces, each in a font that has its characters
  async function pieces(text, style) {
    const latin = await font(latinPath(style));
    const out = [];
    for (const char of text) {
      const point = char.codePointAt(0);
      let path = latin.has.has(point) || /\s/.test(char) ? latinPath(style) : CHINESE_FONT;
      let shown = char;
      if (path === CHINESE_FONT && !(await font(CHINESE_FONT)).has.has(point)) { left.add('chars_missing'); shown = '?'; path = latinPath(style); }
      if (out.at(-1)?.path === path) out.at(-1).text += shown; else out.push({ path, text: shown });
    }
    for (const piece of out) piece.font = (await font(piece.path)).embedded;
    return out;
  }
  const widthOf = (parts, size) => parts.reduce((sum, part) => sum + part.font.widthOfTextAtSize(part.text, size), 0);

  // A row the file gives no height grows to its wrapped text, as Excel sizes
  // it when shown: every wrapped cell of a survey table at 15 pt showed one
  // line of three, cut (dev corpus, 2026-12-24). A height the author set stays.
  // In the sheet's own points — the page scale shrinks everything alike.
  for (const sheet of sheets) {
    const spans = new Map(sheet.merges.map(m => [`${m.top},${m.left}`, m]));
    for (const [r, row] of sheet.grid.entries()) {
      if (!sheet.autoRows?.[r]) continue;
      for (const [c, cell] of row.entries()) {
        if (!cell?.text || !(cell.wrap || cell.text.includes('\n'))) continue;
        const merge = spans.get(`${r},${c}`);
        if (merge && merge.bottom > merge.top) continue;   // a tall merge has its own room
        const width = merge ? sheet.cols.slice(c, merge.right + 1).reduce((a, w) => a + w, 0) : sheet.cols[c];
        const lines = await wrap(cell.text, cell, cell.size, cell.wrap ? width - 2 * PAD : Infinity);
        sheet.rows[r] = Math.max(sheet.rows[r], lines.length * cell.size * 1.2 + 2 * PAD);
      }
    }
    sheet.planned = planPages(sheet.cols, sheet.rows, {
      paper: options.paper, orientation: options.orientation === 'auto' ? sheet.orientation : options.orientation,
      fit: options.fit, header: sheet.header, bodyPt: sheet.bodyPt, fitToWidth: sheet.fitToWidth, margins: sheet.margins || undefined,
    });
  }

  const pageCounts = new Map();
  const pageNumbers = new Map();
  let total = 0;
  for (const sheet of sheets) {
    const count = sheet.planned.pages.length;
    pageCounts.set(sheet.name, (pageCounts.get(sheet.name) || 0) + count);
    total += count;
  }
  let done = 0;
  for (const sheet of sheets) {
    const { planned } = sheet;
    const s = planned.scale;
    const [pageW, pageH] = planned.paper;
    const { left: marginL, top: marginT, bottom: marginB } = planned.margins;
    const covered = new Map();   // "r,c" → its merge, for cells inside one
    for (const merge of sheet.merges) {
      for (let r = merge.top; r <= merge.bottom; r++) for (let c = merge.left; c <= merge.right; c++) covered.set(`${r},${c}`, merge);
    }
    for (const plan of planned.pages) {
      const page = doc.addPage([pageW, pageH]);
      const rowIds = [...(plan.repeatRows ? range(...plan.repeatRows) : []), ...range(...plan.rows)];
      const colIds = [...(plan.repeatCol ? [0] : []), ...range(...plan.cols)];
      const xs = new Map(), ys = new Map();
      let x = marginL;
      for (const c of colIds) { xs.set(c, x); x += sheet.cols[c] * s; }
      let y = pageH - marginT;
      for (const r of rowIds) { ys.set(r, y); y -= sheet.rows[r] * s; }
      // the box a cell (or the merge it begins) takes on this page
      const box = (r, c) => {
        const merge = covered.get(`${r},${c}`);
        const [r2, c2] = merge ? [merge.bottom, merge.right] : [r, c];
        let right = xs.get(c) + sheet.cols[c] * s, bottom = ys.get(r) - sheet.rows[r] * s;
        for (let k = c + 1; k <= c2; k++) if (xs.has(k)) right = xs.get(k) + sheet.cols[k] * s;
        for (let k = r + 1; k <= r2; k++) if (ys.has(k)) bottom = ys.get(k) - sheet.rows[k] * s;
        return { x: xs.get(c), top: ys.get(r), right, bottom };
      };
      const visible = [];
      for (const r of rowIds) for (const c of colIds) {
        const merge = covered.get(`${r},${c}`);
        if (merge && (merge.top !== r || merge.left !== c)) continue;   // drawn with its merge
        const cell = sheet.grid[r]?.[c];
        if (cell) visible.push({ r, c, cell, ...box(r, c) });
      }
      for (const v of visible) if (v.cell.fill) {
        page.drawRectangle({ x: v.x, y: v.bottom, width: v.right - v.x, height: v.top - v.bottom, color: PDFLib.rgb(...v.cell.fill) });
      }
      for (const v of visible) if (v.cell.text) await text(page, v, s, sheet, colIds, xs, pageW - planned.margins.right);
      for (const v of visible) {
        const { lines } = v.cell;
        const line = (side, from, to) => side && page.drawLine({ start: from, end: to, thickness: side.width * s, color: PDFLib.rgb(...side.color) });
        line(lines.top, { x: v.x, y: v.top }, { x: v.right, y: v.top });
        line(lines.bottom, { x: v.x, y: v.bottom }, { x: v.right, y: v.bottom });
        line(lines.left, { x: v.x, y: v.top }, { x: v.x, y: v.bottom });
        line(lines.right, { x: v.right, y: v.top }, { x: v.right, y: v.bottom });
      }
      // "Sheet · page n of m"
      const pageNumber = (pageNumbers.get(sheet.name) || 0) + 1;
      pageNumbers.set(sheet.name, pageNumber);
      const footer = await pieces(`${sheet.name} · ${pageNumber} / ${pageCounts.get(sheet.name)}`, {});
      const fsize = 8;
      let fx = (pageW - widthOf(footer, fsize)) / 2;
      for (const part of footer) {
        page.drawText(part.text, { x: fx, y: marginB / 2, size: fsize, font: part.font, color: PDFLib.rgb(0.45, 0.45, 0.45) });
        fx += part.font.widthOfTextAtSize(part.text, fsize);
      }
      progress(++done, total);
    }
  }

  // a cell's text: aligned, wrapped when the cell says so, clipped to its box —
  // a left-aligned line runs on over empty cells to its right, as in Excel
  async function text(page, v, s, sheet, colIds, xs, pageRight) {
    const { cell } = v;
    let size = cell.size * s;
    const parts = await pieces(cell.text.replace(/\r\n?/g, '\n'), cell);
    const pad = PAD * s;
    let right = v.right;
    if (!cell.wrap && cell.align !== 'right' && cell.align !== 'center') {
      let open = true;
      for (const c of colIds.slice(colIds.indexOf(v.c) + 1)) {
        if (widthOf(parts, size) <= right - v.x - 2 * pad) break;
        if (sheet.grid[v.r]?.[c]?.text) { open = false; break; }
        right = xs.get(c) + sheet.cols[c] * s;
      }
      // past the table's last column the page is empty: a note below a table
      // ("Each year any surplus through the car parking account…") runs on to
      // the right margin, as Excel and LibreOffice print it — it was cut at
      // the last column (dev corpus, 2026-12-24)
      if (open && widthOf(parts, size) > right - v.x - 2 * pad) right = Math.max(right, pageRight);
    }
    const room = right - v.x - 2 * pad;
    // A text a little too wide for its box is made smaller before anything is
    // clipped: Excel's default Calibri is narrower than Liberation Sans, so a
    // column that shows "Item 100" in Excel cut it to "Item 1" here — down to
    // 82 % (Calibri's width against Arial's); a number (Excel would show ####)
    // down to 70 %
    fit.cells++;
    if (!cell.wrap && widthOf(parts, size) > room) {
      size = Math.max(size * (cell.align === 'right' ? 0.7 : 0.82), size * room / widthOf(parts, size));
      fit.shrunk++;
    }
    fit.minPt = Math.min(fit.minPt, size);
    const rows = cell.wrap || cell.text.includes('\n') ? await wrap(cell.text, cell, size, cell.wrap ? room : Infinity) : [parts];
    const lineH = size * 1.2;
    const blockH = rows.length * lineH;
    const height = v.top - v.bottom;
    if (rows.some(line => widthOf(line, size) > room + 0.5) || blockH > height + size * 0.3) fit.clipped++;
    let baseline = cell.valign === 'top' ? v.top - pad - size * 0.85
      : cell.valign === 'middle' || cell.valign === 'center' ? v.bottom + (height + blockH) / 2 - size * 0.85
        : v.bottom + pad + size * 0.25 + (rows.length - 1) * lineH;
    page.pushOperators(PDFLib.pushGraphicsState(), PDFLib.rectangle(v.x, v.bottom, right - v.x, height), PDFLib.clip(), PDFLib.endPath());
    for (const line of rows) {
      const w = widthOf(line, size);
      let x = cell.align === 'right' ? right - pad - w : cell.align === 'center' || cell.align === 'centerContinuous' ? v.x + (right - v.x - w) / 2 : v.x + pad;
      for (const part of line) {
        // PDF viewers show the embedded variable Noto SC in its Thin face: a
        // thin outline keeps Chinese readable and a bold cell bold (as Quick
        // Edit does, quickEditWorker.js)
        const stroke = part.path === CHINESE_FONT ? size * (cell.bold ? 0.025 : 0.012) : 0;
        const paint = PDFLib.rgb(...cell.color);
        if (stroke) page.pushOperators(PDFLib.pushGraphicsState(), PDFLib.setStrokingColor(paint), PDFLib.setLineWidth(stroke),
          PDFLib.setTextRenderingMode(PDFLib.TextRenderingMode.FillAndOutline));
        page.drawText(part.text, { x, y: baseline, size, font: part.font, color: paint });
        if (stroke) page.pushOperators(PDFLib.popGraphicsState());
        x += part.font.widthOfTextAtSize(part.text, size);
      }
      baseline -= lineH;
    }
    page.pushOperators(PDFLib.popGraphicsState());
  }

  // lines of pieces, broken between words — Chinese and Japanese between any
  // two characters — so that each fits the room
  async function wrap(textValue, style, size, room) {
    const out = [];
    for (const paragraph of textValue.replace(/\r\n?/g, '\n').split('\n')) {
      const tokens = paragraph.match(/[⺀-鿿豈-﫿＀-￯]|[^\s⺀-鿿豈-﫿＀-￯]+|\s+/g) || [''];
      let line = '';
      for (const token of tokens) {
        const next = line + token;
        if (line && widthOf(await pieces(next.trimEnd(), style), size) > room) { out.push(line.trimEnd()); line = token.trimStart(); }
        else line = next;
      }
      out.push(line.trimEnd());
    }
    return Promise.all(out.map(line => pieces(line, style)));
  }

  let bytes = await doc.save();
  if (fonts.has(CHINESE_FONT)) {
    const output = mupdf.Document.openDocument(bytes, 'application/pdf');
    try {
      output.subsetFonts();
      const buffer = output.saveToBuffer('garbage=compact,compress');
      try { bytes = buffer.asUint8Array().slice(); } finally { buffer.destroy(); }
    } finally {
      output.destroy();
    }
  }
  if (fit.clipped) left.add('text_clipped');
  return { bytes, left: [...left], pages: total, fit: { ...fit, minPt: Number.isFinite(fit.minPt) ? Math.round(fit.minPt * 10) / 10 : null } };
}

function range(start, end) {
  return Array.from({ length: Math.max(0, end - start) }, (_, i) => start + i);
}

self.onmessage = async ({ data }) => {
  try {
    await ready;
    const result = await draw(data, (page, count) => self.postMessage({ type: 'progress', page, count }));
    const buffer = result.bytes.byteOffset || result.bytes.byteLength !== result.bytes.buffer.byteLength ? result.bytes.slice().buffer : result.bytes.buffer;
    self.postMessage({ type: 'done', bytes: buffer, left: result.left, pages: result.pages, fit: result.fit }, [buffer]);
  } catch (error) {
    self.postMessage({ type: 'error', message: String(error?.message || error) });
  }
};
