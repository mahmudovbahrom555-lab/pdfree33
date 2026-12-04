// tests/nupLayout.test.js — js/nupLayout.js, the geometry of pages per sheet.
// Run: node tests/nupLayout.test.js

import { strict as assert } from 'assert';

globalThis.self = globalThis;
await import('../js/nupLayout.js');
const { layout } = self.NupLayout;

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); failed++; }
}

const A4 = { width: 595.28, height: 841.89, rotate: 0 };
const A4L = { width: 841.89, height: 595.28, rotate: 0 };
// a Chinese e-invoice: 240 × 140 mm
const INVOICE = { width: 680.31, height: 396.85, rotate: 0 };
const near = (a, b, eps = 0.05) => Math.abs(a - b) <= eps;
const placed = l => l.sheets.flat();

test('sheets = ⌈pages / per sheet⌉, every page placed exactly once, in order', () => {
  for (const [n, k] of [[1, 2], [9, 4], [16, 16], [17, 16], [10, 6], [5, 9]]) {
    const l = layout(Array(n).fill(A4), { perSheet: k, paper: 'a4' });
    assert.equal(l.sheets.length, Math.ceil(n / k), `${n} pages, ${k} per sheet`);
    assert.deepEqual(placed(l).map(p => p.page), [...Array(n).keys()]);
  }
});

test('every page stays on the sheet, inside the margins, without distortion', () => {
  for (const k of [2, 4, 6, 9, 16]) {
    for (const pages of [[A4, A4L, A4], [INVOICE, A4, INVOICE, A4L]]) {
      const l = layout(pages, { perSheet: k, paper: 'a4', margin: 18 });
      for (const { page, box } of placed(l)) {
        assert.ok(box.x >= 18 - 1e-6 && box.y >= 18 - 1e-6, `k=${k} page ${page} inside the margin`);
        assert.ok(box.x + box.w <= l.width - 18 + 1e-6 && box.y + box.h <= l.height - 18 + 1e-6, `k=${k} page ${page}`);
        const src = pages[page];
        assert.ok(near(box.w / box.h, src.width / src.height, 1e-6), `k=${k} page ${page} keeps its proportions`);
      }
    }
  }
});

test('two portrait pages: side by side on a landscape sheet (~70 %), not stacked (~50 %)', () => {
  const l = layout([A4, A4], { perSheet: 2, paper: 'a4' });
  assert.ok(l.width > l.height, 'landscape sheet');
  assert.deepEqual([l.rows, l.cols], [1, 2]);
  const scale = placed(l)[0].box.w / A4.width;
  assert.ok(scale > 0.65, `scale ${scale.toFixed(2)}`);
});

test('one landscape page among portrait ones: still side by side (tie on the smallest → larger on average)', () => {
  const l = layout([A4, A4, A4, A4L, A4], { perSheet: 2, paper: 'a4' });
  assert.ok(l.width > l.height, 'landscape sheet');
});

test('four portrait pages: 2 × 2 on a portrait sheet', () => {
  const l = layout(Array(4).fill(A4), { perSheet: 4, paper: 'a4' });
  assert.ok(l.height > l.width);
  assert.deepEqual([l.rows, l.cols], [2, 2]);
});

test('two invoices on A4: stacked on a portrait sheet, at their own size (never enlarged)', () => {
  const l = layout([INVOICE, INVOICE], { perSheet: 2, paper: 'a4', margin: 14, gutter: 10, maxScale: 1 });
  assert.ok(l.height > l.width, 'portrait sheet');
  assert.deepEqual([l.rows, l.cols], [2, 1]);
  const scale = placed(l)[0].box.w / INVOICE.width;
  assert.ok(scale <= 1 && scale > 0.8, `scale ${scale.toFixed(2)}`);
  // first invoice on top
  assert.ok(placed(l)[0].box.y > placed(l)[1].box.y);
});

test('a small page is not enlarged with maxScale 1, fills its cell without it', () => {
  const card = { width: 200, height: 120, rotate: 0 };
  const capped = layout([card, card], { perSheet: 2, paper: 'a4', maxScale: 1 });
  assert.ok(near(placed(capped)[0].box.w, 200));
  const filled = layout([card, card], { perSheet: 2, paper: 'a4' });
  assert.ok(placed(filled)[0].box.w > 300);
});

test('row order fills left to right, then down; column order fills down first', () => {
  const row = layout(Array(4).fill(A4), { perSheet: 4, paper: 'a4' }).sheets[0];
  assert.ok(row[0].box.x < row[1].box.x && near(row[0].box.y, row[1].box.y), 'page 2 right of page 1');
  assert.ok(row[2].box.y < row[0].box.y, 'page 3 on the next row');
  const col = layout(Array(4).fill(A4), { perSheet: 4, paper: 'a4', order: 'column' }).sheets[0];
  assert.ok(near(col[0].box.x, col[1].box.x) && col[1].box.y < col[0].box.y, 'page 2 under page 1');
});

test('right to left: page 1 in the top-right cell (Arabic, Persian, Hebrew)', () => {
  const s = layout(Array(4).fill(A4), { perSheet: 4, paper: 'a4', rtl: true }).sheets[0];
  assert.ok(s[0].box.x > s[1].box.x && near(s[0].box.y, s[1].box.y));
  assert.ok(s[0].box.y > s[2].box.y);
});

test('a page shown at /Rotate 90 is laid out by its shown size and drawn turned', () => {
  const turned = { width: 595.28, height: 841.89, rotate: 90 };   // shows landscape
  const l = layout([turned, turned], { perSheet: 2, paper: 'a4' });
  const { box, draw } = placed(l)[0];
  assert.ok(box.w > box.h, 'shown landscape');
  assert.equal(draw.rotate, -90);
  assert.ok(near(draw.x, box.x) && near(draw.y, box.y + box.h), 'turned about its corner into the box');
  assert.ok(near(draw.width, box.h) && near(draw.height, box.w), 'content drawn at its own (unturned) size');
  for (const [r, dx, dy] of [[180, 1, 1], [270, 1, 0]]) {
    const d = placed(layout([{ ...turned, rotate: r }], { perSheet: 2, paper: 'a4' }))[0];
    assert.equal(d.draw.rotate, -r);
    assert.ok(near(d.draw.x, d.box.x + dx * d.box.w) && near(d.draw.y, d.box.y + dy * d.box.h), `rotate ${r}`);
  }
});

test('a binding margin moves the pages right by its width', () => {
  const plain = placed(layout(Array(2).fill(INVOICE), { perSheet: 2, paper: 'a4', orientation: 'portrait', margin: 14, maxScale: 1 }))[0];
  const bound = placed(layout(Array(2).fill(INVOICE), { perSheet: 2, paper: 'a4', orientation: 'portrait', margin: 14, marginLeft: 14 + 85, maxScale: 1 }))[0];
  assert.ok(bound.box.x > plain.box.x);
  assert.ok(bound.box.x >= 99 - 1e-6, 'clear of the binding strip');
});

// The reading order of a printed booklet, by folding it, not by the
// formula: sheets stacked (sheet 0 outside), printed double-sided flipped
// on the short edge (a side's right half backs the other side's left half),
// folded in the middle. Left-bound: the cover is sheet 0's front right half;
// reading goes in through each sheet's front-right then back-left, and out
// through back-right then front-left. Right-bound mirrors left and right.
function readBooklet(l, rtl) {
  const half = (side, wantRight) => {
    const p = l.sheets[side].find(({ box }) => (box.x + box.w / 2 > l.width / 2) === wantRight);
    return p ? p.page : null;
  };
  const [outer, inner] = rtl ? [false, true] : [true, false];
  const m = l.sheets.length / 2, seq = [];
  for (let k = 0; k < m; k++) seq.push(half(2 * k, outer), half(2 * k + 1, inner));
  for (let k = m - 1; k >= 0; k--) seq.push(half(2 * k + 1, outer), half(2 * k, inner));
  return seq;
}

test('booklet: folded, the printed sheets read 1, 2, 3… — blanks only at the end', () => {
  for (const n of [1, 2, 3, 4, 5, 8, 10, 13, 16]) {
    for (const rtl of [false, true]) {
      const l = layout(Array(n).fill(A4), { booklet: true, paper: 'a4', rtl, margin: 18, gutter: 0 });
      const padded = Math.ceil(n / 4) * 4;
      assert.equal(l.sheets.length, padded / 2, `${n} pages: ${padded / 4} sheets of paper, two sides each`);
      const expected = [...Array(padded).keys()].map(i => (i < n ? i : null));
      assert.deepEqual(readBooklet(l, rtl), expected, `${n} pages, rtl ${rtl}`);
    }
  }
});

test('booklet: two pages side by side on a landscape sheet, meeting at the fold', () => {
  const l = layout(Array(4).fill(A4), { booklet: true, paper: 'a4', margin: 18, gutter: 0 });
  assert.ok(l.width > l.height);
  assert.deepEqual([l.rows, l.cols], [1, 2]);
  const [left, right] = [...l.sheets[0]].sort((a, b) => a.box.x - b.box.x);
  assert.ok(near(left.box.x + left.box.w, l.width / 2) && near(right.box.x, l.width / 2), 'both touch the fold');
  // landscape pages too: still side by side (a booklet can't fold the other way)
  const wide = layout(Array(4).fill(A4L), { booklet: true, paper: 'a4', margin: 18, gutter: 0 });
  assert.deepEqual([wide.rows, wide.cols], [1, 2]);
});

test('unknown grid, paper or no pages is an error, not a broken PDF', () => {
  assert.throws(() => layout([A4], { perSheet: 3, paper: 'a4' }), /NUP_BAD_GRID/);
  assert.throws(() => layout([A4], { perSheet: 2, paper: 'b5' }), /NUP_BAD_PAPER/);
  assert.throws(() => layout([], { perSheet: 2, paper: 'a4' }), /NUP_NO_PAGES/);
});

test('cut lines: two invoices on A4 — one line edge to edge through the middle of the gap between them', () => {
  const l = layout([INVOICE, INVOICE], { perSheet: 2, paper: 'a4', margin: 14, gutter: 10, maxScale: 1 });
  assert.equal(l.cuts.length, 1);
  const [cut] = l.cuts, [top, bottom] = l.sheets[0].map(p => p.box);
  assert.equal(cut.y1, cut.y2);
  assert.ok(cut.y1 < top.y && cut.y1 > bottom.y + bottom.h, `cut at ${cut.y1} between ${bottom.y + bottom.h} and ${top.y}`);
  assert.equal(cut.x1, 0); assert.equal(Math.round(cut.x2), Math.round(l.width));
});

test('cut lines: four invoices on A4 — one across, one down; none for a booklet', () => {
  const l = layout([INVOICE, INVOICE, INVOICE, INVOICE], { perSheet: 4, paper: 'a4', margin: 14, gutter: 10, maxScale: 1 });
  assert.equal(l.cuts.length, l.rows - 1 + l.cols - 1);
  assert.equal(layout([A4, A4, A4, A4], { booklet: true, paper: 'a4' }).cuts.length, 0);
});

// ── Fit as many as possible (guillotine packing) ─────────────
const { pack, packLayout } = self.NupLayout;
// a small seeded random, so a failure repeats
let seed = 12345;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const SHEET = { sheetW: 595.28, sheetH: 841.89, margin: 14, gutter: 10 };
function checkPacking(items, opts, label) {
  const { sheets } = pack(items, opts);
  const seen = new Map();
  sheets.forEach((sheet, si) => sheet.placed.forEach(p => {
    assert.ok(!seen.has(p.index), `${label}: piece ${p.index} placed twice`);
    seen.set(p.index, si);
    const it = items[p.index], [w0, h0] = p.turned ? [it.h, it.w] : [it.w, it.h];
    assert.ok(p.scale <= 1 + 1e-9, `${label}: enlarged`);
    // the shared scale never goes below 70 %; only a piece larger than the sheet goes smaller
    const areaW = opts.sheetW - 2 * opts.margin, areaH = opts.sheetH - 2 * opts.margin;
    const own = Math.min(1, Math.max(Math.min(areaW / it.w, areaH / it.h), Math.min(areaW / it.h, areaH / it.w)));
    assert.ok(p.scale >= 0.7 * own - 1e-6, `${label}: shrunk below 70 % (${p.scale})`);
    assert.ok(Math.abs(p.w - w0 * p.scale) < 1e-6 && Math.abs(p.h - h0 * p.scale) < 1e-6, `${label}: size not kept`);
    if (p.scale < 1 - 1e-9) assert.ok(Math.min(it.w, it.h) > 0, 'ok');
    assert.ok(p.x >= opts.margin - 1e-6 && p.y >= opts.margin - 1e-6, `${label}: past the top/left margin`);
    assert.ok(p.x + p.w <= opts.sheetW - opts.margin + 1e-6 && p.y + p.h <= opts.sheetH - opts.margin + 1e-6, `${label}: past the bottom/right margin`);
  }));
  assert.equal(seen.size, items.length, `${label}: ${items.length - seen.size} pieces lost`);
  for (const sheet of sheets) {
    const ps = sheet.placed;
    for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
      const a = ps[i], b = ps[j], g = opts.gutter - 1e-6;
      const apart = a.x + a.w + g <= b.x || b.x + b.w + g <= a.x || a.y + a.h + g <= b.y || b.y + b.h + g <= a.y;
      assert.ok(apart, `${label}: pieces ${a.index} and ${b.index} overlap or touch`);
    }
    for (const c of sheet.cuts) for (const p of ps) {   // a cut never runs through a piece
      const through = c.y1 === c.y2
        ? c.y1 > p.y + 1e-6 && c.y1 < p.y + p.h - 1e-6 && Math.min(c.x1, c.x2) < p.x + p.w - 1e-6 && Math.max(c.x1, c.x2) > p.x + 1e-6
        : c.x1 > p.x + 1e-6 && c.x1 < p.x + p.w - 1e-6 && Math.min(c.y1, c.y2) < p.y + p.h - 1e-6 && Math.max(c.y1, c.y2) > p.y + 1e-6;
      assert.ok(!through, `${label}: a cut runs through piece ${p.index}`);
    }
  }
  return { sheets, sheetOf: seen };
}

test('fit as many: 2,000 random sets — every piece once, real size, inside the margins, no overlap, no cut through a piece', () => {
  for (let t = 0; t < 2000; t++) {
    const n = 1 + Math.floor(rnd() * 14);
    const items = Array.from({ length: n }, () => ({ w: 40 + rnd() * 700, h: 30 + rnd() * 900 }));
    checkPacking(items, { ...SHEET, keepOrder: rnd() < 0.3 }, `set ${t}`);
  }
});

test('fit as many: keep order — a later piece never lands on an earlier sheet', () => {
  for (let t = 0; t < 300; t++) {
    const items = Array.from({ length: 2 + Math.floor(rnd() * 12) }, () => ({ w: 80 + rnd() * 400, h: 60 + rnd() * 500 }));
    const { sheetOf } = checkPacking(items, { ...SHEET, keepOrder: true }, `ordered ${t}`);
    for (let i = 1; i < items.length; i++) assert.ok(sheetOf.get(i) >= sheetOf.get(i - 1), `ordered ${t}: piece ${i} before ${i - 1}`);
  }
});

test('fit as many: a piece larger than the sheet is shrunk to fit, the others stay real size', () => {
  const { sheets, scale } = pack([{ w: 2000, h: 1000 }, { w: 200, h: 100 }], SHEET);
  assert.equal(scale, 1);
  const big = sheets.flatMap(s => s.placed).find(p => p.index === 0), small = sheets.flatMap(s => s.placed).find(p => p.index === 1);
  assert.ok(big.scale < 1 && big.w <= SHEET.sheetW - 2 * SHEET.margin + 1e-6);
  assert.equal(small.scale, 1);
});

test('fit as many: eight 240×140 mm e-invoices (wider than A4) — fewer sheets than two to an A4, never below 70 %', () => {
  const inv = { w: 240 * 2.8346, h: 140 * 2.8346 };
  const { sheets, scale } = pack(Array(8).fill(inv), SHEET);
  assert.ok(sheets.length <= 3, `${sheets.length} sheets (two to an A4 takes 4)`);
  assert.ok(scale >= 0.7, `scale ${scale}`);
});

test('fit as many: small receipts fill a sheet the grid would spread over several', () => {
  // taxi receipts 80×120 mm and train tickets 86×54 mm, mixed
  const mm = 2.8346, taxi = { w: 80 * mm, h: 120 * mm }, train = { w: 86 * mm, h: 54 * mm };
  const items = [taxi, train, taxi, train, train, taxi, train, train];
  const { sheets } = pack(items, SHEET);
  assert.ok(sheets.length <= 2, `${sheets.length} sheets`);
  const grid6 = Math.ceil(items.length / 6);
  assert.ok(sheets.length <= grid6 + 0, `pack ${sheets.length} vs grid-6 ${grid6}`);
});

test('fit as many: nothing is turned when turning saves no sheet (a turned receipt is read with the paper turned)', () => {
  const mm = 2.8346;
  const { sheets } = pack([{ w: 80 * mm, h: 147 * mm }, { w: 100 * mm, h: 60 * mm }, { w: 120 * mm, h: 70 * mm }], SHEET);
  assert.equal(sheets.length, 1);
  assert.ok(sheets[0].placed.every(p => !p.turned), 'turned without need');
});

test('packLayout: boxes inside a portrait A4, drawn at real size (a turned piece too)', () => {
  const l = packLayout([{ width: 680, height: 397, rotate: 0 }, { width: 226, height: 340, rotate: 0 }, { width: 700, height: 100, rotate: 0 }], { paper: 'a4' });
  assert.equal(Math.round(l.width), 595); assert.equal(Math.round(l.height), 842);
  for (const sheet of l.sheets) for (const { box, draw } of sheet) {
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.w <= l.width + 1e-6 && box.y + box.h <= l.height + 1e-6);
    assert.ok(Math.abs(Math.abs(draw.rotate) % 180 === 90 ? draw.width - box.h : draw.width - box.w) < 1e-6, 'drawn size = box size');
  }
  assert.equal(l.sheetCuts.length, l.sheets.length);
});

// 编号 (2026-12-05): each invoice's number beside it, never over it — an
// e-invoice's top-left corner holds its QR code
const INV = { perSheet: 2, paper: 'a4', orientation: 'portrait', margin: 14, gutter: 10, maxScale: 1, numbers: true };
const over = (lab, box) => lab.x >= box.x && lab.x <= box.x + box.w && lab.y >= box.y && lab.y <= box.y + box.h;
test('numbers: an e-invoice two to an A4 sheet — above it, outside it; no labels unless asked', () => {
  const l = layout([INVOICE, INVOICE], INV);
  for (const { box, label } of placed(l)) {
    assert.ok(label && !label.tag && !label.align, JSON.stringify(label));
    assert.ok(label.y > box.y + box.h && !over(label, box), 'above the invoice');
  }
  assert.ok(placed(layout([INVOICE], { ...INV, numbers: false })).every(p => !p.label));
});
test('numbers: an A4 page two to a sheet (room only at its side) — to its left, ending before it', () => {
  const l = layout([A4, A4], INV);
  for (const { box, label } of placed(l)) {
    assert.equal(label.align, 'right');
    assert.ok(label.x <= box.x && !over(label, box));
  }
});
test('numbers: a page filling its cell (no room around it) — a small tag inside its corner', () => {
  const l = layout([{ width: 567.28, height: 402.95, rotate: 0 }], INV);
  const [{ box, label }] = placed(l);
  assert.ok(label.tag && over(label, box), JSON.stringify(label));
});

console.log(`\n${'─'.repeat(50)}`);
console.log(`Tests: ${passed + failed} | ✓ ${passed} | ${failed} failed`);
if (failed > 0) process.exit(1);
