// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2027 PDFree Contributors

// ============================================================
//  tests/pdf2wordVertical.test.js — js/pdf2wordVertical.js: vertical CJK
//  columns turned into lines in reading order (right column first, top of a
//  column first); horizontal CJK — even on a square grid — left as it was.
//  The whole flow in a browser: tests/e2e/pdf2word-designed.e2e.mjs.
// ============================================================

import { uprightVerticalText } from '../js/pdf2wordVertical.js';

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); failed++; }
}
function expect(actual) {
  return { toBe: e => { if (actual !== e) throw new Error(`Expected ${JSON.stringify(e)}, got ${JSON.stringify(actual)}`); } };
}

// columns of text, right to left, top down, as a PDF draws them: one item a character
function vertical(cols, { x = 500, top = 700, pitch = 18.7, colPitch = 18.8, fs = 14, seq = 0 } = {}) {
  const items = [];
  cols.forEach((col, c) => [...col].forEach((ch, r) => items.push({ seq: seq++, str: ch, x: x - c * colPitch, y: top - r * pitch, width: fs, fontSize: fs })));
  return items;
}
function horizontal(lines, { x = 40, top = 780, pitch = 18.8, linePitch = 18.7, fs = 14, seq = 0 } = {}) {
  const items = [];
  lines.forEach((ln, l) => [...ln].forEach((ch, c) => items.push({ seq: seq++, str: ch, x: x + c * pitch, y: top - l * linePitch, width: fs, fontSize: fs })));
  return items;
}
// what the line grouping reads: by height, then left to right
function read(items) {
  const rows = new Map();
  for (const it of items) { const k = Math.round(it.y); rows.set(k, [...(rows.get(k) || []), it]); }
  return [...rows.entries()].sort((a, b) => b[0] - a[0]).map(([, r]) => r.sort((a, b) => a.x - b.x).map(i => i.str).join(''));
}

const COLS = ['各位同学本学期的', '春季运动会将于四', '月十五日在学校操', '场举行请大家提前', '做好准备。'];

test('vertical columns on a square grid (LibreOffice) become lines, right column first', () => {
  const items = vertical(COLS);
  expect(uprightVerticalText(items, 595).vertical).toBe(COLS.join('').length);
  expect(read(items).join('|')).toBe(COLS.join('|'));
});
test('vertical columns spaced wider than the characters (Chrome) too', () => {
  const items = vertical(COLS, { pitch: 18, colPitch: 32 });
  uprightVerticalText(items, 595);
  expect(read(items).join('|')).toBe(COLS.join('|'));
});
test('horizontal CJK on the same square grid is left as it was', () => {
  const items = horizontal(COLS);
  const before = JSON.stringify(items);
  expect(uprightVerticalText(items, 595).vertical).toBe(0);
  expect(JSON.stringify(items)).toBe(before);
});
test('a horizontal title above vertical text keeps its place and comes first', () => {
  const title = horizontal(['春季活动通知'], { top: 780 });
  const body = vertical(COLS, { top: 740, seq: title.length });
  const items = [...title, ...body];
  uprightVerticalText(items, 595);
  expect(read(items).join('|')).toBe(['春季活动通知', ...COLS].join('|'));
});
test('two tiers: the top tier\'s columns first, then the lower tier\'s', () => {
  const upper = vertical(['上段第一列文字', '上段第二列文字', '上段第三列文字'], { top: 780 });
  const lower = vertical(['下段第一列文字', '下段第二列文字', '下段第三列文字'], { top: 500, seq: upper.length });
  const items = [...upper, ...lower];
  uprightVerticalText(items, 595);
  expect(read(items).join('|')).toBe('上段第一列文字|上段第二列文字|上段第三列文字|下段第一列文字|下段第二列文字|下段第三列文字');
});
test('vertical punctuation forms read as the usual ones; a comma drawn off the column middle stays in its column', () => {
  const items = vertical(['各位同学︑本学期', '春季运动会将于四', '月十五日在学校操︒']);
  const comma = items.find(i => i.str === '︑'); comma.x += 7;   // top right of its cell
  uprightVerticalText(items, 595);
  expect(read(items).join('|')).toBe('各位同学、本学期|春季运动会将于四|月十五日在学校操。');
});

test('a vertical font: each column one item pdf.js marks ttb (a gazette) — columns become lines in order', () => {
  const items = COLS.map((col, c) => ({ seq: c, str: col, x: 500 - c * 12, y: 700, width: 8, fontSize: 8, ttb: col.length * 8 }));
  expect(uprightVerticalText(items, 595).vertical).toBe(COLS.length);
  expect(read(items).join('|')).toBe(COLS.join('|'));
  expect(items.some(i => 'ttb' in i)).toBe(false);
});

test('characters spaced down a column (line spacing) touch once upright — no gap read as a space', () => {
  const items = vertical(COLS, { pitch: 20, fs: 14 });
  uprightVerticalText(items, 595);
  const line = items.filter(i => Math.round(i.y) === Math.round(Math.max(...items.map(j => j.y)))).sort((a, b) => a.x - b.x);
  for (let i = 0; i + 1 < line.length; i++) if (line[i].x + line[i].width < line[i + 1].x - 0.01) throw new Error(`gap after ${line[i].str}`);
});

test('a caption written across beside the columns comes after the vertical text, not inside its lines', () => {
  const body = vertical(COLS, { top: 700 });
  const caption = horizontal(['会员数37名'], { x: 80, top: 650, seq: body.length });
  const items = [...body, ...caption];
  uprightVerticalText(items, 595);
  expect(read(items).join('|')).toBe([...COLS, '会员数37名'].join('|'));
});

test('a horizontal page whose narrow table cells wrap a word a character a line is left as it was', () => {
  const text = horizontal(['工作内容与学经历条件说明如下所述', '具备相关工作经验者优先录取', '熟悉程序设计与资料库管理技术', '具有良好的沟通能力与团队合作', '能配合出差及轮班工作安排'], { top: 780 });
  const cell = vertical(['电信研究院', '桃园市'], { x: 40, top: 600, seq: text.length });
  const items = [...text, ...cell];
  const before = JSON.stringify(items);
  expect(uprightVerticalText(items, 595).vertical).toBe(0);
  expect(JSON.stringify(items)).toBe(before);
});

console.log(`\n${'─'.repeat(40)}\nTests: ${passed + failed} | ✓ ${passed} | ${failed} failed`);
if (failed > 0) process.exit(1);
