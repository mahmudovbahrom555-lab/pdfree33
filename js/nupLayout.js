// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// ============================================================
//  nupLayout.js — the geometry of "pages per sheet" (N-up), no PDF
//  library and no DOM: which source page goes where on which sheet.
//  js/nupWorker.js draws it with pdf-lib; js/nupUI.js previews it.
//
//  Why the tool exists: on-site searches that found nothing — "Put
//  multiple pages on one page", "combine every two pages in one",
//  "QUATRO", "Booklet", "Make into a book" — and the Chinese office chore of printing e-invoices two
//  or four to an A4 sheet (发票合并打印) (Analytics Engine, 2026-10-13).
//
//  A plain script, like pdfEncrypt.js: importScripts() in the worker,
//  `import` in the page and in tests — both find it on self.NupLayout.
// ============================================================

(function () {
  // PDF points; the same A4/Letter/A3 values as resizeWorker.js.
  const PAPER = {
    a4:     [595.28, 841.89],
    a3:     [841.89, 1190.55],
    letter: [612, 792],
  };
  // A grid's two sides; each is tried both ways (2 = 1×2 or 2×1).
  const GRID = { 2: [1, 2], 4: [2, 2], 6: [2, 3], 9: [3, 3], 16: [4, 4] };

  // A page as it shows: /Rotate 90 or 270 swaps its sides.
  function shownSize(page) {
    return page.rotate % 180 ? [page.height, page.width] : [page.width, page.height];
  }

  function pageScale(page, cellW, cellH, maxScale) {
    const [w, h] = shownSize(page);
    return Math.min(maxScale, cellW / w, cellH / h);
  }

  // Sheet orientation and grid: every combination allowed, the one whose
  // smallest page comes out largest — then, on a tie, the largest on
  // average. Choosing orientation by the pages' own shape got the commonest
  // case wrong — two portrait pages stacked on a portrait sheet at ~50 %,
  // where side by side on a landscape one they print at ~70 %; and one
  // landscape page among portrait ones tied both ways on the smallest and
  // stacked them all.
  function chooseSheet(pages, opts) {
    const [a, b] = opts.booklet ? [1, 2] : GRID[opts.perSheet];
    const [shortSide, longSide] = [...PAPER[opts.paper]].sort((x, y) => x - y);
    const orientations = opts.orientation === 'auto' ? ['portrait', 'landscape'] : [opts.orientation];
    let best = null;
    for (const orientation of orientations) {
      const [sheetW, sheetH] = orientation === 'portrait' ? [shortSide, longSide] : [longSide, shortSide];
      // a booklet folds down the middle: always two pages side by side
      for (const [rows, cols] of a === b || opts.booklet ? [[a, b]] : [[a, b], [b, a]]) {
        const cellW = (sheetW - opts.marginLeft - opts.margin - (cols - 1) * opts.gutter) / cols;
        const cellH = (sheetH - 2 * opts.margin - (rows - 1) * opts.gutter) / rows;
        if (cellW <= 0 || cellH <= 0) continue;
        const scales = pages.map(p => pageScale(p, cellW, cellH, opts.maxScale));
        const score = Math.min(...scales), mean = scales.reduce((a, v) => a + v, 0) / scales.length;
        if (!best || score > best.score + 1e-9 || (Math.abs(score - best.score) <= 1e-9 && mean > best.mean + 1e-9)) {
          best = { score, mean, sheetW, sheetH, rows, cols, cellW, cellH };
        }
      }
    }
    if (!best) throw new Error('NUP_NO_ROOM');
    return best;
  }

  // Slot → [row, col], rows counted from the top. 'column' fills down
  // first; rtl mirrors the columns (Arabic, Persian, Hebrew read right to
  // left, and so do their page sequences).
  function slotCell(slot, rows, cols, order, rtl) {
    let row, col;
    if (order === 'column') { col = Math.floor(slot / rows); row = slot % rows; }
    else                    { row = Math.floor(slot / cols); col = slot % cols; }
    return [row, rtl ? cols - 1 - col : col];
  }

  // Booklet (saddle stitch): pages padded with blanks to a multiple of 4;
  // each sheet of paper holds 4 pages, two on each side, so that the
  // printed stack — double-sided, flipped on the short edge — folded in
  // the middle reads 1, 2, 3… Side by side, [left, right] for a left-bound
  // book: sheet s front [n−1−2s, 2s], back [2s+1, n−2−2s]. A right-bound
  // book (Arabic, Persian, Hebrew) is the same mirrored — slotCell's rtl.
  // null = a blank page.
  function bookletSides(count) {
    const n = Math.ceil(count / 4) * 4;
    const page = i => (i < count ? i : null);
    const sides = [];
    for (let s = 0; s < n / 4; s++) {
      sides.push([page(n - 1 - 2 * s), page(2 * s)]);
      sides.push([page(2 * s + 1), page(n - 2 - 2 * s)]);
    }
    return sides;
  }

  // pdf-lib's drawPage() draws the page's own (unrotated) content and
  // rotates it counter-clockwise about its bottom-left corner. For a page
  // shown at /Rotate r (clockwise), the content turns by −r, and that
  // corner moves so the turned page fills its box.
  function drawSpec(box, page, scale) {
    const w = page.width * scale, h = page.height * scale;
    const r = ((page.rotate % 360) + 360) % 360;
    if (r === 90)  return { x: box.x,         y: box.y + box.h, width: w, height: h, rotate: -90 };
    if (r === 180) return { x: box.x + box.w, y: box.y + box.h, width: w, height: h, rotate: -180 };
    if (r === 270) return { x: box.x + box.w, y: box.y,         width: w, height: h, rotate: -270 };
    return { x: box.x, y: box.y, width: w, height: h, rotate: 0 };
  }

  // Where an invoice's number goes (编号, to match the expense report it is
  // listed on; owner, 2026-12-05): never over the invoice — its top-left
  // corner holds the QR code. Above it when the cell leaves room, else to its
  // left, else (no room at all) a small white tag in its corner. Baseline
  // point in pt; align 'right' = x is where the text ends.
  const LABEL_PT = 8;
  function labelSpot(box, freeAbove, freeLeft) {
    if (freeAbove >= LABEL_PT + 3) return { x: box.x, y: box.y + box.h + 3, size: LABEL_PT };
    if (freeLeft >= 3 * LABEL_PT) return { x: box.x - 3, y: box.y + box.h - LABEL_PT, size: LABEL_PT, align: 'right' };
    return { x: box.x + 3, y: box.y + box.h - LABEL_PT - 2, size: LABEL_PT, tag: true };
  }

  /**
   * pages: [{ width, height, rotate }] in reading order (CropBox size, the
   *   page's /Rotate in degrees).
   * opts: perSheet 2|4|6|9|16, paper 'a4'|'a3'|'letter', orientation
   *   'auto'|'portrait'|'landscape', order 'row'|'column', rtl, margin and
   *   gutter in pt, marginLeft (pt; a binding edge — defaults to margin),
   *   maxScale (1 = never enlarge; Infinity = fill the cell), booklet
   *   (true: perSheet and order are ignored, see bookletSides()), numbers
   *   (each page's number placed beside it: label, see labelSpot()).
   * → { width, height, rows, cols, sheets: [[{ page, box, draw, label? }]] }
   *   (a booklet's blank pages are simply absent from their side):
   *   box — where the page shows (bottom-left origin, pt); draw — what to
   *   pass to pdf-lib's drawPage() for it.
   */
  function layout(pages, options) {
    const opts = {
      orientation: 'auto', order: 'row', rtl: false, margin: 18, gutter: 8, maxScale: Infinity,
      ...options,
    };
    if (!opts.booklet && !GRID[opts.perSheet]) throw new Error('NUP_BAD_GRID');
    if (!PAPER[opts.paper]) throw new Error('NUP_BAD_PAPER');
    if (!pages.length) throw new Error('NUP_NO_PAGES');
    if (opts.marginLeft == null) opts.marginLeft = opts.margin;

    const sheet = chooseSheet(pages, opts);
    const { rows, cols, cellW, cellH, sheetW, sheetH } = sheet;
    // the page indexes on each sheet (side), slot by slot
    const order = [];
    if (opts.booklet) order.push(...bookletSides(pages.length));
    else for (let first = 0; first < pages.length; first += opts.perSheet) {
      order.push([...pages.keys()].slice(first, first + opts.perSheet));
    }
    const sheets = order.map(indexes => {
      const placed = [];
      indexes.forEach((index, slot) => {
        if (index == null) return;
        const page = pages[index];
        const [row, col] = slotCell(slot, rows, cols, opts.order, opts.rtl);
        const scale = pageScale(page, cellW, cellH, opts.maxScale);
        const [shownW, shownH] = shownSize(page).map(v => v * scale);
        const cellX = opts.marginLeft + col * (cellW + opts.gutter);
        const cellY = sheetH - opts.margin - (row + 1) * cellH - row * opts.gutter;
        // a booklet's pages meet at the fold; elsewhere centered in the cell
        const x = !opts.booklet ? cellX + (cellW - shownW) / 2 : col === 0 ? cellX + cellW - shownW : cellX;
        const box = { x, y: cellY + (cellH - shownH) / 2, w: shownW, h: shownH };
        placed.push({ page: index, box, draw: drawSpec(box, page, scale),
          ...(opts.numbers ? { label: labelSpot(box, (cellH - shownH) / 2, (cellW - shownW) / 2) } : {}) });
      });
      return placed;
    });
    // Cut lines (裁切线): through the middle of each gap between rows and
    // between columns, edge to edge — invoices printed several to a sheet are
    // cut apart for an expense report. None for a booklet: it folds.
    const cuts = [];
    if (!opts.booklet) {
      for (let r = 1; r < rows; r++) {
        const y = sheetH - opts.margin - r * cellH - (r - 1) * opts.gutter - opts.gutter / 2;
        cuts.push({ x1: 0, y1: y, x2: sheetW, y2: y });
      }
      for (let c = 1; c < cols; c++) {
        const x = opts.marginLeft + c * cellW + (c - 1) * opts.gutter + opts.gutter / 2;
        cuts.push({ x1: x, y1: 0, x2: x, y2: sheetH });
      }
    }
    return { width: sheet.sheetW, height: sheet.sheetH, rows, cols, sheets, cuts };
  }

  // ── Fit as many as possible (owner, 2026-12-03) ─────────────────────────
  // Receipts and invoices of any size, each at its real size, as many to a
  // sheet as fit, the rest on the next — the way glass or chipboard is cut:
  // guillotine packing, every cut straight across the piece of paper it
  // divides, so a paper cutter or scissors along a ruler separates them.
  // Free rectangles per sheet; each piece goes where it leaves the least
  // (best short side fit), turned 90° when that fits better; a piece larger
  // than the sheet is shrunk to fit it. The free rectangle is then split
  // along its shorter leftover side, and the split is a cut line.
  //   items: [{ w, h }] in pt (the size to print, before turning)
  //   opts: sheetW, sheetH, margin, gutter, keepOrder (place in the given
  //     order; otherwise largest first), rotate (allow 90°, default true)
  //   → { sheets: [{ placed: [{ index, x, y, w, h, turned, scale }], cuts }], scale }
  //   (scale on a piece: the one all pieces share, times its own shrink when
  //   it is larger than the sheet)
  //   x, y from the sheet's top-left; cuts [{ x1, y1, x2, y2 }] the same way.
  // One scale for every piece, the largest that needs the fewest sheets —
  // between real size and MIN_PACK_SCALE. Real size alone was wrong for the
  // commonest case: a Chinese e-invoice is 240 × 140 mm, wider than A4's
  // 210 mm, so at real size each goes turned, one to a sheet — where every
  // tool (ours too) prints two to an A4 at 83 %. 70 % keeps an invoice's text
  // and QR code readable (hypothesis, to be checked on paper).
  const MIN_PACK_SCALE = 0.7;
  const PACK_SCALES = [1, 0.95, 0.9, 0.85, 0.8, 0.75, MIN_PACK_SCALE];
  // A piece is turned only when that saves a sheet: a turned receipt is read
  // with the paper turned (first runs turned a photo and a ticket that fitted
  // upright as well). Fewest sheets first, then upright, then the larger scale.
  function pack(items, opts) {
    let best = null;
    for (const k of PACK_SCALES) {
      const scaled = items.map(it => ({ w: it.w * k, h: it.h * k }));
      const upright = packAt(scaled, { ...opts, rotate: false });
      const run = opts.rotate === false ? upright : packAt(scaled, opts);
      const pick = run.sheets.length < upright.sheets.length ? run : upright;
      if (!best || pick.sheets.length < best.sheets.length) best = { ...pick, k };
    }
    for (const sheet of best.sheets) for (const p of sheet.placed) p.scale *= best.k;
    return { sheets: best.sheets, scale: best.k };
  }

  function packAt(items, opts) {
    const { sheetW, sheetH, margin, gutter } = opts;
    const rotate = opts.rotate !== false;
    // the gutter is laid after every piece; the area grows by one gutter so
    // the last piece in a row or column needs none
    const areaW = sheetW - 2 * margin + gutter, areaH = sheetH - 2 * margin + gutter;
    if (areaW <= gutter || areaH <= gutter) throw new Error('NUP_NO_ROOM');
    const order = items.map((it, index) => ({ ...it, index }));
    if (!opts.keepOrder) order.sort((a, b) => Math.max(b.w, b.h) - Math.max(a.w, a.h) || b.w * b.h - a.w * a.h || a.index - b.index);
    const sheets = [];
    const open = () => {
      const sheet = { free: [{ x: 0, y: 0, w: areaW, h: areaH }], placed: [], cuts: [] };
      sheets.push(sheet);
      return sheet;
    };
    for (const it of order) {
      // larger than an empty sheet either way it can lie: shrink to fit
      const fit = (w, h) => Math.min(1, (areaW - gutter) / w, (areaH - gutter) / h);
      const s0 = fit(it.w, it.h), s1 = rotate ? fit(it.h, it.w) : 0;
      const scale = Math.max(s0, s1);
      const options = [[it.w * scale, it.h * scale, false]];
      if (rotate) options.push([it.h * scale, it.w * scale, true]);
      let best = null;
      // with keepOrder only the last sheet takes pieces: the order runs on
      for (const sheet of opts.keepOrder ? sheets.slice(-1) : sheets) {
        sheet.free.forEach((f, fi) => {
          for (const [w, h, turned] of options) {
            const W = w + gutter, H = h + gutter;
            if (W > f.w + 1e-6 || H > f.h + 1e-6) continue;
            const short = Math.min(f.w - W, f.h - H), long = Math.max(f.w - W, f.h - H);
            if (!best || short < best.short - 1e-6 || (Math.abs(short - best.short) <= 1e-6 && long < best.long - 1e-6)) {
              best = { sheet, fi, w, h, W, H, turned, short, long };
            }
          }
        });
        if (best && opts.keepOrder) break;
      }
      if (!best) {
        const sheet = open();
        const f = sheet.free[0];
        for (const [w, h, turned] of options) {
          const W = w + gutter, H = h + gutter;
          if (W > f.w + 1e-6 || H > f.h + 1e-6) continue;
          const short = Math.min(f.w - W, f.h - H), long = Math.max(f.w - W, f.h - H);
          if (!best || short < best.short - 1e-6) best = { sheet, fi: 0, w, h, W, H, turned, short, long };
        }
      }
      const { sheet, fi, w, h, W, H, turned } = best;
      const f = sheet.free[fi];
      sheet.placed.push({ index: it.index, x: f.x + margin, y: f.y + margin, w, h, turned, scale });
      // split the rest of f: along the shorter leftover side first
      const restW = f.w - W, restH = f.h - H;
      const right = { x: f.x + W, y: f.y, w: restW, h: 0 }, below = { x: f.x, y: f.y + H, w: 0, h: restH };
      const half = gutter / 2;
      if (restW < restH) {          // cut across under the piece's row, then beside the piece
        right.h = H; below.w = f.w;
        if (restH > 1e-6) sheet.cuts.push({ x1: f.x + margin - half, y1: f.y + H + margin - half, x2: f.x + f.w + margin - half, y2: f.y + H + margin - half });
        if (restW > 1e-6) sheet.cuts.push({ x1: f.x + W + margin - half, y1: f.y + margin - half, x2: f.x + W + margin - half, y2: f.y + H + margin - half });
      } else {                      // cut down beside the piece's column, then under the piece
        right.h = f.h; below.w = W;
        if (restW > 1e-6) sheet.cuts.push({ x1: f.x + W + margin - half, y1: f.y + margin - half, x2: f.x + W + margin - half, y2: f.y + f.h + margin - half });
        if (restH > 1e-6) sheet.cuts.push({ x1: f.x + margin - half, y1: f.y + H + margin - half, x2: f.x + W + margin - half, y2: f.y + H + margin - half });
      }
      sheet.free.splice(fi, 1);
      for (const r of [right, below]) if (r.w > gutter + 1 && r.h > gutter + 1) sheet.free.push(r);
    }
    // a cut runs to the paper's edge where it starts on the margin (a straight
    // cut across), and none is drawn past the last piece's own gutter
    for (const sheet of sheets) {
      const lo = margin - gutter / 2;
      for (const c of sheet.cuts) {
        if (c.y1 === c.y2) { if (c.x1 <= lo + 1e-6) c.x1 = 0; if (c.x2 >= areaW + margin - gutter / 2 - 1e-6) c.x2 = sheetW; }
        else { if (c.y1 <= lo + 1e-6) c.y1 = 0; if (c.y2 >= areaH + margin - gutter / 2 - 1e-6) c.y2 = sheetH; }
      }
      // a cut that only separates empty paper from the edge isn't needed
      sheet.cuts = sheet.cuts.filter(c => sheet.placed.some(p => (c.y1 === c.y2
        ? p.x < c.x2 && p.x + p.w > c.x1 && (Math.abs(p.y + p.h + gutter / 2 - c.y1) < 0.5 || Math.abs(p.y - gutter / 2 - c.y1) < 0.5)
        : p.y < c.y2 && p.y + p.h > c.y1 && (Math.abs(p.x + p.w + gutter / 2 - c.x1) < 0.5 || Math.abs(p.x - gutter / 2 - c.x1) < 0.5))));
      delete sheet.free;
    }
    return { sheets };
  }

  // layout() for the "fit as many" mode: pages at their real size (times an
  // optional per-page scale — a photo's real size), packed on portrait (or
  // the chosen) sheets; the same { width, height, sheets, cuts } as layout(),
  // cuts per sheet (sheetCuts).
  function packLayout(pages, options) {
    const opts = { orientation: 'portrait', margin: 14, gutter: 10, keepOrder: false, ...options };
    if (!PAPER[opts.paper]) throw new Error('NUP_BAD_PAPER');
    if (!pages.length) throw new Error('NUP_NO_PAGES');
    const [shortSide, longSide] = [...PAPER[opts.paper]].sort((x, y) => x - y);
    const [sheetW, sheetH] = opts.orientation === 'landscape' ? [longSide, shortSide] : [shortSide, longSide];
    const items = pages.map(p => { const [w, h] = shownSize(p); const k = p.scale || 1; return { w: w * k, h: h * k }; });
    const packed = pack(items, { sheetW, sheetH, margin: opts.margin, gutter: opts.gutter, keepOrder: opts.keepOrder });
    const sheets = packed.sheets.map(sheet => sheet.placed.map(pl => {
      const page = pages[pl.index];
      const turned = pl.turned ? { ...page, rotate: (page.rotate + 90) % 360 } : page;
      const box = { x: pl.x, y: sheetH - pl.y - pl.h, w: pl.w, h: pl.h };
      return { page: pl.index, box, turned: pl.turned, draw: drawSpec(box, turned, (page.scale || 1) * pl.scale) };
    }));
    const sheetCuts = packed.sheets.map(sheet => sheet.cuts.map(c => ({ x1: c.x1, y1: sheetH - c.y1, x2: c.x2, y2: sheetH - c.y2 })));
    return { width: sheetW, height: sheetH, sheets, cuts: [], sheetCuts };
  }

  const NupLayout = { PAPER, GRID, layout, pack, packLayout };
  if (typeof self !== 'undefined') self.NupLayout = NupLayout;
})();
