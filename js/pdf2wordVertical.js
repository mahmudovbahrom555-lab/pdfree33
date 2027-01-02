// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2027 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// ============================================================
//  pdf2wordVertical.js — vertical Japanese / Chinese text, turned upright
//
//  Written top to bottom, columns right to left: each character placed on
//  its own in the PDF, or — with a vertical font — a whole column one item
//  pdf.js marks 'ttb' (a Japanese gazette). Lines were built by height (pdf2readCore.js): every
//  row ran across all the columns — a Word file of shuffled characters, one
//  "paragraph" per row (synthetic pages from Chrome and LibreOffice: in order
//  19–29 %, 57–90 paragraphs for 4; a Japanese gazette 34 %, a newsletter
//  23 %, all characters there — 2027-01-02).
//
//  Columns of characters stacked one under another are found; columns side
//  by side whose heights overlap are one block (a tier of a newspaper page);
//  each block is turned a quarter: its right column becomes its first line,
//  the top of a column the start of it. The blocks are laid one under
//  another in reading order — top tier first — and what is written across
//  (a title above) keeps its place. Lines, paragraphs, indents and breaks
//  are then found as for any page.
// ============================================================

const CJK = /^[\u3000-\u30FF\u3400-\u9FFF\uF900-\uFAFF\uFE10-\uFE19\uFE30-\uFE4F\uFF00-\uFFEF]{1,2}$/;
// punctuation in vertical text: drawn in the top right of its cell
const PUNCT = /^[\u3001\u3002\uFF0C\uFF0E\uFE10-\uFE19\uFE30-\uFE4F]$/;
// vertical forms (\uFE11 \uFE12 \uFE35 …) as the characters they stand for
const FLAT = /[\uFE10-\uFE19\uFE30-\uFE4F]/g;

// Each character after the one before it in the content stream: under it
// (vertical text) or beside it (horizontal). Their places alone can't tell:
// on a square grid (LibreOffice: 18.7 pt down a column, 18.8 between
// columns) a character has neighbours at the same distance both ways.
function _steps(chars) {
  let v = 0, h = 0;
  const bySeq = [...chars].sort((a, b) => a.seq - b.seq);
  for (let i = 1; i < bySeq.length; i++) {
    const a = bySeq[i - 1], b = bySeq[i], fs = a.fontSize;
    const dx = b.x - a.x, dy = a.y - b.y;
    if (Math.abs(dx) < 0.3 * fs && dy > 0.5 * fs && dy < 1.8 * fs) v++;
    else if (Math.abs(dy) < 0.3 * fs && Math.abs(dx) > 0.5 * fs && Math.abs(dx) < 1.8 * fs) h++;
  }
  return { v, h };
}

// columns: chains of characters, each under the one before (x within 0.35 of
// a character, the gap under it at most 1.8 characters)
function _columns(chars) {
  const sorted = [...chars].sort((a, b) => b.y - a.y);
  const cols = [];
  for (const c of sorted) {
    const fs = c.fontSize;
    const col = cols.find(k => Math.abs(k.x - c.x) < (PUNCT.test(c.str.trim()) ? 0.8 : 0.35) * fs && k.bottom - c.y > 0.5 * fs && k.bottom - c.y < 1.8 * fs);
    if (col) { col.items.push(c); col.bottom = c.y; }
    else cols.push({ x: c.x, top: c.y, bottom: c.y, fs, items: [c] });
  }
  return cols.filter(k => k.items.length >= 3);
}

// a vertical font's items: each one a column, or a piece of one
function _ttbColumns(items) {
  const cols = [];
  for (const it of [...items].sort((a, b) => b.y - a.y)) {
    const fs = it.fontSize;
    const col = cols.find(k => Math.abs(k.x - it.x) < 0.35 * fs && k.bottom - it.y > -0.5 * fs && k.bottom - it.y < 1.8 * fs);
    if (col) { col.items.push(it); col.bottom = it.y - it.ttb; }
    else cols.push({ x: it.x, top: it.y, bottom: it.y - it.ttb, fs, items: [it] });
  }
  return cols;
}

/**
 * Items of a page with vertical CJK text turned upright, so that line
 * grouping by height reads it in order; other pages' items as they were.
 *
 * @param {object[]} items - pdf2readCore's mapped items ({ str, x, y, width, fontSize, ttb?, … }, y up)
 * @param {number} pageW
 * @returns {{ items: object[], vertical: number }} vertical: items turned
 */
export function uprightVerticalText(items, pageW) {
  const cols = [];
  const ttb = items.filter(i => i.ttb > 0 && i.str.trim() && i.fontSize > 0);
  if (ttb.length >= 3) cols.push(..._ttbColumns(ttb));
  const chars = items.filter(i => !i.ttb && CJK.test(i.str.trim()) && i.fontSize > 0 && !i.ocr);
  if (chars.length >= 20) {
    const { v, h } = _steps(chars);
    if (v >= 3 * h && v >= 15) cols.push(..._columns(chars));
  }
  if (!cols.length) return { items, vertical: 0 };
  // the page's text is mostly vertical — not a table whose narrow cells wrap
  // a word a character a line (a Taiwanese job list: "電信研究院" down a
  // cell; turning those reordered the table and lost a number)
  const han = s => (s.match(/[\u3040-\u30FF\u3400-\u9FFF\uF900-\uFAFF]/g) || []).length;
  const down = cols.reduce((n, c) => n + c.items.reduce((m, it) => m + han(it.str), 0), 0);
  if (down < 0.5 * items.reduce((n, it) => n + han(it.str), 0)) return { items, vertical: 0 };

  // blocks: columns whose heights overlap, tier by tier
  cols.sort((a, b) => b.top - a.top);
  const blocks = [];
  for (const col of cols) {
    const blk = blocks.find(b => col.top > b.bottom && col.bottom < b.top);
    if (blk) { blk.cols.push(col); blk.top = Math.max(blk.top, col.top); blk.bottom = Math.min(blk.bottom, col.bottom); }
    else blocks.push({ cols: [col], top: col.top, bottom: col.bottom });
  }
  // reading order: the top tier first; side by side, the right one first
  blocks.forEach(b => { b.x0 = Math.min(...b.cols.map(c => c.x)); b.x1 = Math.max(...b.cols.map(c => c.x + c.fs)); });
  blocks.sort((a, b) => (Math.abs(a.top - b.top) < 2 * a.cols[0].fs ? b.x1 - a.x1 : b.top - a.top));

  const moved = new Set();
  const vTop = Math.max(...blocks.map(b => b.top));
  let cursor = vTop;
  for (const b of blocks) {
    const fs = Math.max(...b.cols.map(c => c.fs));
    const tall = b.top - b.bottom + fs;
    // upright, the block is as wide as it was tall: kept inside the page
    const s = Math.min(1, Math.max(0.3, (pageW - b.x0 - 10) / tall));
    for (const col of b.cols) {
      for (const it of col.items) {
        it.x = b.x0 + (b.top - it.y) * s;
        it.y = cursor - (b.x1 - (col.x + col.fs)) * s;
        it.width = (it.ttb || it.fontSize * it.str.length) * s;
        it.fontSize *= s;
        it.str = it.str.replace(FLAT, ch => ch.normalize('NFKC'));
        delete it.ttb;
        moved.add(it);
      }
      // a column's characters stand apart by the line spacing: upright, that
      // gap isn't one between words (no space read into it)
      const run = [...col.items].sort((a, c) => a.x - c.x);
      for (let i = 0; i + 1 < run.length; i++) run[i].width = Math.max(run[i].width, run[i + 1].x - run[i].x);
    }
    cursor -= (b.x1 - b.x0) * s + 2 * fs;
  }
  // what is written across beside or under the vertical text (a caption, a
  // box on the side, a footer) comes after it, in its own order — left where
  // it was, it fell into the turned lines (a newsletter: "セミナ 現会員数 37名ーでは")
  const drop = vTop - cursor;
  for (const it of items) if (!moved.has(it) && it.y <= vTop) it.y -= drop;
  return { items, vertical: moved.size };
}
