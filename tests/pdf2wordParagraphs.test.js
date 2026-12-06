// SPDX-License-Identifier: AGPL-3.0-only
// ============================================================
//  tests/pdf2wordParagraphs.test.js — regression tests for
//  _p2wBuildParagraphs() (js/processor.js), the pass-2 heuristic that
//  turns grouped pdf.js text lines into docx.js Paragraph/Table
//  instances. Previously module-private with zero coverage.
//
//  Fixtures are inline arrays shaped like _p2wBuildPageData()'s output
//  (lines of {y, rtl, items:[{str,x,width,fontSize,bold,italic}]}),
//  matching tests/pdf2wordTables.test.js's established precedent of
//  hand-built line/row fixtures rather than parsing a real PDF —
//  _p2wBuildParagraphs never re-parses the PDF itself, so a real PDF
//  isn't needed to exercise it.
//
//  Cases below match _p2wBuildParagraphs()'s actual documented rules
//  (js/processor.js:2990-3480), not invented thresholds:
//    heading (font size)   — maxFont >= median*1.3/1.7/2.2 -> H3/H2/H1
//    heading (bold line)   — _isBoldHeadingLine: whole line bold, text
//                             length in (3, 100] -> H2, or H1 if all-caps
//    paragraph-break gap   — lastMaxFont * 2.0 (LTR/Cyrillic),
//                             lastMaxFont * 1.3 (RTL),
//                             lastMaxFont * 3.5 (CJK continuation, no
//                             terminal punctuation), else lastMaxFont*2.0
//                             (including CJK that DOES end in 。！？…)
//    list detection         — BULLET_RE / NUMBERED_RE never merge into
//                             the surrounding paragraph, marker stripped
//    numbered-clause guard  — detectTables() candidates filtered by
//                             looksLikeProseNotData/looksLikeEnumeratedList
//                             before ever becoming a Table (real fix,
//                             see tests/pdf2wordTables.test.js)
//    useTables:false        — ERI retry path; no Table instances result
//    decimal-number guard   — NUMBERED_RE's (?!\d) lookahead: "3.14 is pi"
//                             must stay prose, pinned here at the full
//                             pipeline level too, not just the regex
//                             (see tests/pdf2wordLists.test.js)
//    border-grid gridSpan   — a hand-built borderGrids entry (shaped like
//                             real detectTableGrids() output, colDividers
//                             included) drives the 'grid' event handler
//                             end-to-end, confirming a row with a missing
//                             internal divider becomes a real docx
//                             columnSpan (see tests/pdf2wordBorders.test.js
//                             for the lower-level detectTableGrids()/
//                             _activeDividersForY coverage)
//
// Run: node tests/pdf2wordParagraphs.test.js
//
// js/processor.js eagerly touches window/document/Worker at module-load
// time (a real, non-test-specific worker-readiness pattern, not something
// to change) — minimal stubs let it import cleanly under plain Node.
// _p2wBuildParagraphs also gates its per-page loop on the module-level
// isProcessing flag (only ever true inside the real doProcess()
// orchestration) — _setProcessingFlag() is a small test-only seam
// added alongside it for exactly this purpose (js/processor.js:89-95).
global.window = { PDFREE_LOCALE: {} };
global.document = {
  addEventListener: () => {},
  removeEventListener: () => {},
  getElementById: () => null,
  createElement: () => ({ style: {}, classList: { add(){}, remove(){}, contains(){ return false; } }, appendChild(){}, removeChild(){}, setAttribute(){} }),
  body: { appendChild(){}, removeChild(){} },
};
global.Worker = class { postMessage(){} terminate(){} addEventListener(){} };

const docx = await import('docx');
// js/lazyLibs.js's loadDocx() sets window.__pdfreeDocxBuilder (not plain
// window.docx) the instant its own <script> loads — see its own header
// comment for the window.docx namespace collision this avoids (docx@8.5.0
// and docx-preview@0.4.0 both export as window.docx). _p2wBuildParagraphs
// reads from the dedicated global now, so the mock must match.
global.window.__pdfreeDocxBuilder = docx;

const { _p2wBuildParagraphs, _setProcessingFlag } = await import('../js/processor.js');
_setProcessingFlag(true);

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); failed++; }
}
function expect(actual) {
  return {
    toBe: (e) => { if (actual !== e) throw new Error(`Expected ${JSON.stringify(e)}, got ${JSON.stringify(actual)}`); },
    toContain: (e) => { if (!actual.includes(e)) throw new Error(`Expected ${JSON.stringify(actual)} to contain ${JSON.stringify(e)}`); },
    toBeUndefined: () => { if (actual !== undefined) throw new Error(`Expected undefined, got ${JSON.stringify(actual)}`); },
  };
}

// ── Fixture builders ────────────────────────────────────────────────────
const mkItem = (str, x, fontSize = 12, extra = {}) => ({
  str, x, width: str.length * fontSize * 0.5, fontSize, bold: false, italic: false, ...extra,
});
const mkLine = (items, y, rtl = false) => ({ y, rtl, items: Array.isArray(items) ? items : [items] });
const baseCs = (totalPages = 1) => ({
  totalPages, fullPageFallbacks: 0, totalLines: 0, rtlLines: 0,
  mathChars: 0, totalChars: 0, totalTables: 0, totalGapVisuals: 0, totalInlineVisuals: 0,
});
function mkPageData(lines, pageH = 792, borderGrids = [], pageW = undefined) {
  return [{ lines, rotatedItems: [], borderGrids, pageH, pageW, items: lines.flatMap(l => l.items) }];
}
async function build(lines, median = 12, opts = {}, borderGrids = [], pageW = undefined) {
  return _p2wBuildParagraphs({}, mkPageData(lines, 792, borderGrids, pageW), median, new Set(), baseCs(1), opts);
}

// ── docx.js internal-shape helpers ──────────────────────────────────────
// docx.js Paragraph/Table instances expose their OOXML tree via
// {rootKey, root}. These walk that tree to pull out what the tests need,
// rather than re-serializing to XML.
const isTable = (x) => x && x.rootKey === 'w:tbl';
function pPr(paragraph) {
  return paragraph.root.find(n => n && n.rootKey === 'w:pPr');
}
function headingStyle(paragraph) {
  const pr = pPr(paragraph);
  const styleNode = pr?.root.find(n => n && n.rootKey === 'w:pStyle');
  return styleNode?.root?.[0]?.root?.val;
}
function isListItem(paragraph) {
  const pr = pPr(paragraph);
  return !!pr?.root.some(n => n && n.rootKey === 'w:numPr');
}
function paragraphText(paragraph) {
  return paragraph.root
    .filter(n => n && n.rootKey === 'w:r')
    .map(r => {
      const t = r.root.find(n => n && n.rootKey === 'w:t');
      return t?.root.find(x => typeof x === 'string') || '';
    })
    .join('');
}
// tbl (a Table instance) -> [[{text, span}]] — one array of cells per row.
function tableRows(tbl) {
  return tbl.root
    .filter(n => n && n.rootKey === 'w:tr')
    .map(tr => tr.root
      .filter(n => n && n.rootKey === 'w:tc')
      .map(tc => {
        const tcPr = tc.root.find(n => n && n.rootKey === 'w:tcPr');
        const gsNode = tcPr?.root.find(n => n && n.rootKey === 'w:gridSpan');
        const span = gsNode?.root?.[0]?.root?.val ?? 1;
        const p = tc.root.find(n => n && n.rootKey === 'w:p');
        return { text: p ? paragraphText(p) : '', span };
      }));
}

// ══════════════════════════════════════════════════════════════════════
console.log('\n_p2wBuildParagraphs — heading detection by font size (median=12):');

await test('font exactly 1.3x median promotes to Heading3', async () => {
  // 12*1.3 !== 15.6 in JS float math (15.600000000000001) — use the same
  // expression the source computes, not a hand-typed decimal, so this
  // actually tests the inclusive ">=" boundary instead of tripping over
  // float precision.
  const lines = [mkLine(mkItem('Section Title', 50, 12 * 1.3), 700)];
  const { paragraphs } = await build(lines);
  expect(headingStyle(paragraphs[0])).toBe('Heading3');
});

await test('font just under 1.3x median (15.59) does NOT promote', async () => {
  const lines = [mkLine(mkItem('Section Title', 50, 15.59), 700)];
  const { paragraphs } = await build(lines);
  expect(headingStyle(paragraphs[0])).toBeUndefined();
});

await test('font exactly 1.7x median promotes to Heading2', async () => {
  const lines = [mkLine(mkItem('Chapter Title', 50, 12 * 1.7), 700)];
  const { paragraphs } = await build(lines);
  expect(headingStyle(paragraphs[0])).toBe('Heading2');
});

await test('font exactly 2.2x median promotes to Heading1', async () => {
  const lines = [mkLine(mkItem('Document Title', 50, 12 * 2.2), 700)];
  const { paragraphs } = await build(lines);
  expect(headingStyle(paragraphs[0])).toBe('Heading1');
});

console.log('\n_p2wBuildParagraphs — heading detection via _isBoldHeadingLine (same-size-bold):');

await test('whole-line bold, non-all-caps, length in (3,100] -> Heading2', async () => {
  const lines = [mkLine(mkItem('Клиент не вправе:', 50, 12, { bold: true }), 700)];
  const { paragraphs } = await build(lines);
  expect(headingStyle(paragraphs[0])).toBe('Heading2');
});

await test('whole-line bold, all-caps -> Heading1', async () => {
  const lines = [mkLine(mkItem('ФОРС-МАЖОР', 50, 12, { bold: true }), 700)];
  const { paragraphs } = await build(lines);
  expect(headingStyle(paragraphs[0])).toBe('Heading1');
});

await test('boundary: 4-char bold line (len>3) promotes to heading', async () => {
  const lines = [mkLine(mkItem('Тест', 50, 12, { bold: true }), 700)];
  const { paragraphs } = await build(lines);
  expect(headingStyle(paragraphs[0])).toBe('Heading2');
});

await test('boundary: 3-char bold line (len==3) does NOT promote', async () => {
  const lines = [mkLine(mkItem('Тес', 50, 12, { bold: true }), 700)];
  const { paragraphs } = await build(lines);
  expect(headingStyle(paragraphs[0])).toBeUndefined();
});

await test('non-boundary: partial-line bold (inline emphasis) does NOT trigger heading', async () => {
  const lines = [mkLine([
    mkItem('Important: ', 50, 12, { bold: true }),
    mkItem('the rest of this sentence is plain body text, not a heading.', 120, 12, { bold: false }),
  ], 700)];
  const { paragraphs } = await build(lines);
  expect(headingStyle(paragraphs[0])).toBeUndefined();
});

await test('whole-line bold but over 100 chars does NOT promote', async () => {
  const longText = 'Б'.repeat(101);
  const lines = [mkLine(mkItem(longText, 50, 12, { bold: true }), 700)];
  const { paragraphs } = await build(lines);
  expect(headingStyle(paragraphs[0])).toBeUndefined();
});

await test('a bold line containing a comma-grouped currency amount does NOT promote — financial ledger subtotal row, not a heading', async () => {
  // Real case: Atlas_DR's md_corpus/003-multipage-ledger had
  // "Subtotal thru 04/23 28,971.05 21,945.70" wrongly promoted to Heading2
  // before this guard (same failure mode, same source document as
  // tests/pdf2excel.logic.test.js's sparse-column detectTables() fix).
  const lines = [mkLine(mkItem('Subtotal thru 04/23 28,971.05 21,945.70', 50, 12, { bold: true }), 700)];
  const { paragraphs } = await build(lines);
  expect(headingStyle(paragraphs[0])).toBeUndefined();
});

console.log('\n_p2wBuildParagraphs — paragraph-break Y-gap thresholds (median=12, fontSize=12):');

await test('LTR/Cyrillic: gap just under 2.0x (23.99) merges into one paragraph', async () => {
  const lines = [
    mkLine(mkItem('Первая строка абзаца здесь.', 50, 12), 700),
    mkLine(mkItem('Продолжение того же абзаца.', 50, 12), 700 - 23.99),
  ];
  const { paragraphs } = await build(lines);
  expect(paragraphs.length).toBe(1);
  const txt = paragraphText(paragraphs[0]);
  expect(txt).toContain('Первая строка абзаца здесь.');
  expect(txt).toContain('Продолжение того же абзаца.');
});

await test('LTR/Cyrillic: gap just over 2.0x (24.01) breaks into two paragraphs', async () => {
  const lines = [
    mkLine(mkItem('Первая строка абзаца здесь.', 50, 12), 700),
    mkLine(mkItem('Это уже новый абзац текста.', 50, 12), 700 - 24.01),
  ];
  const { paragraphs } = await build(lines);
  expect(paragraphs.length).toBe(2);
});

// RTL used its own 1.3× threshold until 2026-10-01; real Arabic/Hebrew/Persian
// line spacing is ~1.3–1.8×, so wrapped lines became separate Word paragraphs
// (ground truth: paragraph-break precision 44–47%). RTL now follows the 2.0× rule.
await test('RTL: a wrapped line at real Arabic line spacing (1.5x = 18) stays in the same paragraph', async () => {
  const lines = [
    mkLine(mkItem('السطر الأول من الفقرة هنا', 50, 12), 700, true),
    mkLine(mkItem('استمرار نفس الفقرة يظهر هنا', 50, 12), 700 - 18, true),
  ];
  const { paragraphs } = await build(lines);
  expect(paragraphs.length).toBe(1);
});

await test('RTL: gap just over 2.0x (24.01) breaks into two paragraphs, same as LTR', async () => {
  const lines = [
    mkLine(mkItem('السطر الأول من الفقرة هنا', 50, 12), 700, true),
    mkLine(mkItem('هذه فقرة جديدة تماما هنا', 50, 12), 700 - 24.01, true),
  ];
  const { paragraphs } = await build(lines);
  expect(paragraphs.length).toBe(2);
});

await test('CJK continuation (no terminal punctuation): gap just under 3.5x (41.99) merges', async () => {
  const lines = [
    mkLine(mkItem('これは最初の行のテキストです', 50, 12), 700),
    mkLine(mkItem('これは同じ段落の続きの行です', 50, 12), 700 - 41.99), // no 。！？ at end of line 1
  ];
  const { paragraphs } = await build(lines);
  expect(paragraphs.length).toBe(1);
});

await test('CJK continuation (no terminal punctuation): gap just over 3.5x (42.01) breaks', async () => {
  const lines = [
    mkLine(mkItem('これは最初の行のテキストです', 50, 12), 700),
    mkLine(mkItem('これは新しい段落のようです', 50, 12), 700 - 42.01),
  ];
  const { paragraphs } = await build(lines);
  expect(paragraphs.length).toBe(2);
});

await test('CJK paragraph spacing is recognized after a sentence inside full-width parentheses', async () => {
  const lines = [
    mkLine(mkItem('用于填写和签署您自己的表单，可以', 50), 700),
    mkLine(mkItem('发送给其他人。（也可以自己填写表单。）', 50), 684),
    mkLine(mkItem('这取决于展平字段选项，默认状态下会', 50), 661),
    mkLine(mkItem('将填写的内容锁定为普通页面内容。', 50), 645),
    mkLine(mkItem('打开后仍然可以查看之前的内容。', 50), 629),
  ];
  const { paragraphs } = await build(lines, 12, { useTables: false });
  expect(paragraphs.length).toBe(2);
  expect(paragraphText(paragraphs[0])).toContain('自己填写表单。）');
  expect(paragraphText(paragraphs[1])).toContain('这取决于展平字段选项');
});

await test('CJK line ending in terminal punctuation uses the 2.0x threshold, not 3.5x', async () => {
  // Regression target: if the !lastEndsSent check were dropped, this gap
  // (30, which is > 2.0x=24 but < 3.5x=42) would wrongly merge instead of
  // breaking — this pins the branch selection, not just the multiplier.
  const lines = [
    mkLine(mkItem('これは文の最初の行です。', 50, 12), 700), // ends with 。
    mkLine(mkItem('これは明らかに新しい段落です', 50, 12), 700 - 30),
  ];
  const { paragraphs } = await build(lines);
  expect(paragraphs.length).toBe(2);
});

console.log('\n_p2wBuildParagraphs — list detection never merges into surrounding paragraphs:');

await test('a bullet line between two prose lines stays a separate list Paragraph, marker stripped', async () => {
  const lines = [
    mkLine(mkItem('Первый абзац текста здесь.', 50, 12), 700),
    mkLine(mkItem('• Пункт списка один', 50, 12), 690),   // gap=10, well under merge threshold
    mkLine(mkItem('Второй абзац продолжается тут.', 50, 12), 680),
  ];
  const { paragraphs } = await build(lines);
  expect(paragraphs.length).toBe(3);
  expect(isListItem(paragraphs[1])).toBe(true);
  const txt = paragraphText(paragraphs[1]);
  expect(txt).toContain('Пункт списка один');
  if (txt.includes('•')) throw new Error('bullet marker should be stripped from list paragraph text');
});

await test('a list item\'s pieces keep the space their gap stands for', async () => {
  // A Word bullet (U+F0B7), its item, and a picture caption at the same height
  // in the next column: pdf.js gives three items with no space characters.
  // The item text joined them as "Distribution CentersLEED-Certified…"
  // (7759542) where a plain paragraph line had a space.
  const lines = [
    mkLine(mkItem('Uses of this area are listed below.', 50, 12), 700),
    mkLine([mkItem('\uF0B7', 50, 12, { width: 4 }), mkItem('Distribution Centers', 68, 12, { width: 110 }),
            mkItem('LEED-Certified Research Building', 330, 12, { width: 170 })], 686),
    mkLine(mkItem('More text follows here.', 50, 12), 672),
  ];
  const { paragraphs } = await build(lines);
  const item = paragraphs.find(isListItem);
  if (!item) throw new Error('the bullet line should be a list item');
  expect(paragraphText(item)).toBe('Distribution Centers LEED-Certified Research Building');
});

await test('a numbered line between two prose lines stays separate, marker stripped', async () => {
  const lines = [
    mkLine(mkItem('Первый абзац текста здесь.', 50, 12), 700),
    mkLine(mkItem('1. Пункт номер один тут', 50, 12), 690),
    mkLine(mkItem('Второй абзац продолжается тут.', 50, 12), 680),
  ];
  const { paragraphs } = await build(lines);
  expect(paragraphs.length).toBe(3);
  expect(isListItem(paragraphs[1])).toBe(true);
  const txt = paragraphText(paragraphs[1]);
  expect(txt).toContain('Пункт номер один тут');
  if (/^\d/.test(txt)) throw new Error('numbered marker should be stripped from list paragraph text');
});

await test('a numbered line that is ALSO a heading (bold, or a real font-size jump) is kept as a heading, not downgraded to a list', async () => {
  // The debatable finding from the pdf2word-vs-pdf2docx benchmark
  // (pdf2word_pdf2excel_quality_benchmark_2026_08): "1. Section Heading 1"
  // was silently converted into a numbered-list Paragraph, stripping the
  // "1. " prefix, because the numbered-marker check ran BEFORE heading
  // detection and always won. A numbered SECTION TITLE should stay a
  // heading, "1. " and all — real numbered ITEMS in body text (covered by
  // the sibling test above, non-bold/body-sized) must still become lists.
  const boldLines = [
    mkLine(mkItem('1. Section Heading 1', 50, 12, { bold: true }), 700),
    mkLine(mkItem('Body text right after the heading.', 50, 12), 680),
  ];
  const { paragraphs: boldResult } = await build(boldLines);
  expect(isListItem(boldResult[0])).toBe(false);
  expect(headingStyle(boldResult[0])).toBe('Heading2');
  expect(paragraphText(boldResult[0])).toBe('1. Section Heading 1');

  const bigFontLines = [
    mkLine(mkItem('2. Section Heading 2', 50, 20), 700),   // 20 >= 12*1.3 -> Heading3
    mkLine(mkItem('Body text right after the heading.', 50, 12), 670),
  ];
  const { paragraphs: bigFontResult } = await build(bigFontLines);
  expect(isListItem(bigFontResult[0])).toBe(false);
  expect(headingStyle(bigFontResult[0])).toBe('Heading3');
  expect(paragraphText(bigFontResult[0])).toBe('2. Section Heading 2');
});

await test('a numbered line where the marker and text are SEPARATE items with no space between them still becomes a list item', async () => {
  // Real-world pdf.js extraction shape found via scripts/pdf2word_capability_map.mjs:
  // LibreOffice's rendered auto-number and the item text often come out as two
  // separate text items whose visual gap is purely positional (X-offset), with
  // no space character joining them — "1." immediately followed by "Numbered
  // item 1" once concatenated. This used to fall through to plain-paragraph
  // text (js/processor.js's NUMBERED_RE required a literal trailing \s+).
  const lines = [
    mkLine(mkItem('Первый абзац текста здесь.', 50, 12), 700),
    mkLine([mkItem('1.', 50, 12), mkItem('Пункт номер один тут', 65, 12)], 690),
    mkLine(mkItem('Второй абзац продолжается тут.', 50, 12), 680),
  ];
  const { paragraphs } = await build(lines);
  expect(paragraphs.length).toBe(3);
  expect(isListItem(paragraphs[1])).toBe(true);
  const txt = paragraphText(paragraphs[1]);
  expect(txt).toContain('Пункт номер один тут');
});

await test('a decimal number at the start of a line is NOT treated as a numbered-list marker', async () => {
  // Regression guard for the NUMBERED_RE fix above: loosening the marker
  // regex to also match a no-space "1.Text" shape must NOT also start
  // matching ordinary decimal numbers like "3.14 is pi" — that's exactly
  // why the fix used a negative lookahead (?!\d) instead of just widening
  // \s+ to \s*. Pinned here at the full _p2wBuildParagraphs level, not
  // just the regex in isolation (already covered in
  // tests/pdf2wordLists.test.js), so a future regression in how lines get
  // fed into NUMBERED_RE would be caught too, not only a regex-level one.
  const lines = [
    mkLine(mkItem('Первый абзац текста здесь.', 50, 12), 700),
    mkLine(mkItem('3.14 is the value of pi used throughout this section', 50, 12), 690),
    mkLine(mkItem('Второй абзац продолжается тут.', 50, 12), 680),
  ];
  const { paragraphs } = await build(lines);
  expect(isListItem(paragraphs.find(p => paragraphText(p).includes('3.14')))).toBe(false);
  // Also confirm it didn't get split into its own paragraph as a false
  // "heading" or "list" boundary — normal Y-gap merging still applies.
  expect(paragraphs.length).toBe(1);
});

console.log('\n_p2wBuildParagraphs — lettered sub-list items ("a.", "b.") split when indented, real gap fix:');

// Real, competitor-verified gap: a lettered sub-list under a numbered
// parent item had its sub-items silently merged into ONE paragraph, since
// neither BULLET_RE nor NUMBERED_RE recognized "a."/"b." as a list marker
// at all — competitors A and B both correctly split them. Fixed via
// LETTERED_RE (textLayoutUtils.js), gated on indentation past the page's
// baseline left margin (mkItem's x=50 here matches the numbered parent
// item, x=75 the indented sub-items — a 25pt indent, comfortably past the
// 10pt gate).
await test('indented lettered sub-items become separate list Paragraphs, not merged into one', async () => {
  const lines = [
    mkLine(mkItem('1. Complete the account setup form', 50, 12), 700),
    mkLine(mkItem('a. Verify your email address', 75, 12), 680),
    mkLine(mkItem('b. Choose a workspace name', 75, 12), 660),
    mkLine(mkItem('2. Invite your team members', 50, 12), 640),
  ];
  const { paragraphs } = await build(lines);
  expect(paragraphs.length).toBe(4);
  expect(isListItem(paragraphs[0])).toBe(true); // "1. Complete..." (NUMBERED_RE)
  expect(isListItem(paragraphs[1])).toBe(true);
  expect(isListItem(paragraphs[2])).toBe(true);
  expect(paragraphText(paragraphs[1])).toBe('Verify your email address');
  expect(paragraphText(paragraphs[2])).toBe('Choose a workspace name');
  if (paragraphText(paragraphs[1]).includes('a.')) throw new Error('lettered marker should be stripped, like bullet/numbered markers already are');
});

await test('a single-letter initial at the SAME left margin as body text is NOT treated as a list item (indent gate holds)', async () => {
  // The exact false-positive LETTERED_RE's own exclusion note warns about:
  // "A. Smith wrote..." sits flush with ordinary body text (x=50, same as
  // every other line here) — no real PDF indent, unlike a genuine
  // sub-item — so it must stay plain prose.
  const lines = [
    mkLine(mkItem('Project History', 50, 16), 720), // heading, font jump
    mkLine(mkItem('A. Smith wrote the original proposal in 2019.', 50, 12), 690),
    mkLine(mkItem('B. Chen reviewed it and added the budget section.', 50, 12), 675),
    mkLine(mkItem('The final version was approved later that year.', 50, 12), 660),
  ];
  const { paragraphs } = await build(lines);
  const bodyParas = paragraphs.filter(p => !headingStyle(p));
  for (const p of bodyParas) {
    if (isListItem(p)) throw new Error(`"${paragraphText(p)}" was wrongly treated as a list item — indent gate failed`);
  }
  const joined = bodyParas.map(paragraphText).join(' ');
  expect(joined).toContain('A. Smith wrote the original proposal in 2019.');
  expect(joined).toContain('B. Chen reviewed it and added the budget section.');
});

console.log('\n_p2wBuildParagraphs — numbered-legal-clause false positive stays prose, not a table:');

// Same shape as tests/pdf2wordTables.test.js's rows_clause6 fixture (copied
// from a real 19-page contract), but expressed as pdf.js line items (clause
// number + prose as two separately-positioned items per line) and run
// through the full _p2wBuildParagraphs pipeline this time, not just the
// underlying guard in isolation.
await test('numbered legal clauses (2-column X-aligned) never become a Table', async () => {
  const clauses = [
    ['2.4.15.', 'имеются санкционные, комплаенс- или иные правовые ограничения.'],
    ['2.5.', 'Инвестиционный посредник не имеет право:'],
    ['2.5.1.', 'Оказывать услуги Инвестиционного посредника на рынке ценных бумаг без соответствующей лицензии или'],
  ];
  const lines = clauses.map(([num, text], i) =>
    mkLine([mkItem(num, 50, 12), mkItem(text, 120, 12)], 700 - i * 20));
  const { paragraphs, cs } = await build(lines);
  expect(paragraphs.some(isTable)).toBe(false);
  expect(cs.totalTables).toBe(0);
});

// Double spacing (round-trip corpus 2026-12-03: 11 of 100 documents, 12 pt text
// 27.6 pt apart = 2.3 em) broke at every line against the fixed 2 em gap.
const full = w => `${w} `.repeat(40).slice(0, 80);
const dbl = (words, y0, step = 27.6) => words.map((w, i) => mkLine(mkItem(full(w), 72, 12), y0 - i * step));
await test('a paragraph set at double spacing stays one paragraph', async () => {
  const { paragraphs } = await build(dbl(['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot'], 700), 12);
  expect(paragraphs.filter(p => !isTable(p) && paragraphText(p).trim()).length).toBe(1);
});
await test('double-spaced prose wraps at its own edge beside wider text', async () => {
  const body = Array.from({ length: 8 }, (_, i) =>
    mkLine(mkItem(`continuation ${i} in a narrower block of ordinary document prose`, 72, 12, { width: 430 }), 350 - i * 27.6));
  const wideText = dbl(Array(12).fill('wider'), 750);
  const { paragraphs } = await build([...wideText, ...body], 12, { useTables: false });
  expect(paragraphs.map(paragraphText).find(text => text.includes('continuation 4')))
    .toContain('continuation 7');
});

await test('large running text stays body text when small table type dominates the document median', async () => {
  const body = Array.from({ length: 8 }, (_, i) => mkLine(
    mkItem(`the passage continues across line ${i} in the same font and with the same margins`,
      72, 11, { width: 448 }), 690 - i * 25.3));
  const title = mkLine(mkItem('Results', 72, 15, { bold: true }), 743);
  const { paragraphs } = await build([title, ...body], 7.8, { useTables: false });
  expect(headingStyle(paragraphs[0])).toBe('Heading2');
  expect(headingStyle(paragraphs[1])).toBeUndefined();
  expect(paragraphText(paragraphs[1])).toContain('across line 7');
});

await test('at double spacing a wider gap still starts a paragraph', async () => {
  const lines = [...dbl(['alpha', 'bravo', 'charlie'], 700), ...dbl(['delta', 'echo', 'foxtrot'], 700 - 2 * 27.6 - 45)];
  const { paragraphs } = await build(lines, 12);
  expect(paragraphs.filter(p => !isTable(p) && paragraphText(p).trim()).length).toBe(2);
});

await test('at double spacing short form lines ("Name: …", "Email: …") stay paragraphs of their own', async () => {
  // real geometry (round-trip corpus 4718680): 12 pt, lines 30 pt apart, a body running to 523
  const body = dbl(['alpha', 'bravo', 'charlie'], 760, 30);
  const form = [['Name: Dr. Reaz Mahmud', 144], ['Institution: Dhaka Medical College', 144], ['Email: reazdmc22@yahoo.com', 144]]
    .map(([t, x], i) => mkLine(mkItem(t, x, 12), 640 - i * 30));
  const { paragraphs } = await build([...body, ...form], 12);
  const texts = paragraphs.filter(p => !isTable(p)).map(paragraphText).filter(t => t.trim());
  expect(texts.filter(t => /Name:|Institution:|Email:/.test(t)).length).toBe(3);
});

console.log('\n_p2wBuildParagraphs — useTables:false (ERI retry path) never produces a Table:');

await test('a genuine 2-column table becomes a Table when useTables is true', async () => {
  const rows = [['Name', 'Amount'], ['Alice', '100'], ['Bob', '200'], ['Carol', '300']];
  const lines = rows.map(([a, b], i) =>
    mkLine([mkItem(a, 50, 12), mkItem(b, 200, 12)], 700 - i * 20));
  const { paragraphs, cs } = await build(lines, 12, { useTables: true });
  expect(paragraphs.some(isTable)).toBe(true);
  expect(cs.totalTables).toBe(1);
});

// A table run over a page is one table (round-trip corpus 2026-12-03: a 3-page
// table came back as 17 tables, a page break and a new table at every page).
const tablePage = (rows, top = 700) => rows.map(([a, b, c], i) =>
  mkLine([mkItem(a, 50, 12), mkItem(b, 200, 12), mkItem(c, 350, 12)], top - i * 20));
const twoPages = pages => _p2wBuildParagraphs({}, pages.map(lines => mkPageData(lines)[0]), 12, new Set(), baseCs(pages.length), { useTables: true });

await test('a table continued on the next page is one table; its heading row repeated there is dropped', async () => {
  const head = ['Name', 'Amount', 'Date'];
  const p1 = tablePage([head, ['Alice', '100', '2024'], ['Bob', '200', '2025'], ['Carol', '300', '2026']]);
  const p2 = tablePage([head, ['Dan', '400', '2027'], ['Eve', '500', '2028'], ['Finn', '600', '2029']]);
  const { paragraphs } = await twoPages([p1, p2]);
  const tables = paragraphs.filter(isTable);
  expect(tables.length).toBe(1);
  const rows = tableRows(tables[0]).map(r => r.map(c => c.text));
  expect(rows.length).toBe(7);
  expect(JSON.stringify(rows[6])).toBe(JSON.stringify(['Finn', '600', '2029']));
});

await test('a table with a heading of its own on the next page, same columns, stays a table of its own', async () => {
  const p1 = tablePage([['Code', 'Energy (kcal)', 'Protein (g)'], ['HK 53', '680.8', '19.2'], ['HK 54', '702.1', '21.0'], ['HK 55', '655.4', '18.7']]);
  const p2 = tablePage([['Code', 'Zinc (mg)', 'Iron (mg)'], ['HK 53', '0.9', '1.6'], ['HK 54', '1.1', '1.9'], ['HK 55', '1.0', '1.7']]);
  const { paragraphs } = await twoPages([p1, p2]);
  expect(paragraphs.filter(isTable).length).toBe(2);
});

await test('tables on two pages with different columns stay two tables', async () => {
  const p1 = tablePage([['Name', 'Amount', 'Date'], ['Alice', '100', '2024'], ['Bob', '200', '2025'], ['Carol', '300', '2026']]);
  const p2 = [['Code', 'Qty'], ['A1', '5'], ['B2', '7'], ['C3', '9']].map(([a, b], i) => mkLine([mkItem(a, 50, 12), mkItem(b, 420, 12)], 700 - i * 20));
  const { paragraphs } = await twoPages([p1, p2]);
  expect(paragraphs.filter(isTable).length).toBe(2);
});

await test('text between the tables keeps them apart, even with the same columns', async () => {
  const p1 = tablePage([['Name', 'Amount', 'Date'], ['Alice', '100', '2024'], ['Bob', '200', '2025'], ['Carol', '300', '2026']]);
  const p2 = [mkLine([mkItem('Table 2. The second survey, a separate table with its own rows.', 50, 12)], 740),
    ...tablePage([['Name', 'Amount', 'Date'], ['Dan', '400', '2027'], ['Eve', '500', '2028'], ['Finn', '600', '2029']], 700)];
  const { paragraphs } = await twoPages([p1, p2]);
  expect(paragraphs.filter(isTable).length).toBe(2);
});

await test('the same table fixture with useTables:false produces zero Table instances', async () => {
  const rows = [['Name', 'Amount'], ['Alice', '100'], ['Bob', '200'], ['Carol', '300']];
  const lines = rows.map(([a, b], i) =>
    mkLine([mkItem(a, 50, 12), mkItem(b, 200, 12)], 700 - i * 20));
  const { paragraphs, cs } = await build(lines, 12, { useTables: false });
  expect(paragraphs.some(isTable)).toBe(false);
  expect(cs.totalTables).toBe(0);
  if (paragraphs.length === 0) throw new Error('text content should not be silently dropped in the paragraphs-only retry');
});

console.log('\n_p2wBuildParagraphs — border-grid merged cell becomes a real gridSpan (end-to-end):');

// End-to-end regression for the gridSpan fix (js/pdf2wordBorders.js +
// js/processor.js's _activeDividersForY/_groupGridCellsWithSpans): a
// hand-built borderGrids entry shaped like the real detectTableGrids()
// output for a 3-row/3-col table whose middle row has a cell merged across
// the first two columns (colDividers' x=200 divider is present for rows 1
// and 3 but absent for row 2) — the exact real-page-18-tariff-table shape
// tests/pdf2wordBorders.test.js already covers at the detectTableGrids()
// level. This drives it through the FULL _p2wBuildParagraphs pipeline
// instead, confirming the 'grid' event handler actually wires
// _activeDividersForY/_groupGridCellsWithSpans's output into a real docx
// Table with a genuine columnSpan, not just that the helpers work in
// isolation.
await test('a border-grid row with a missing internal divider renders as one spanning ' +
     'cell (real w:gridSpan), and unmerged rows stay as separate cells', async () => {
  const lines = [
    mkLine([mkItem('Header', 80, 11), mkItem('Q1', 220, 11), mkItem('Q2', 380, 11)], 700),
    mkLine([mkItem('Merged Region', 80, 11), mkItem('Note', 380, 11)], 680),
    mkLine([mkItem('Row3A', 80, 11), mkItem('Row3B', 220, 11), mkItem('Row3C', 380, 11)], 660),
  ];
  const grid = {
    x: 60, y: 650, w: 400, h: 60, colCount: 3, rowCount: 3,
    colXs: [60, 200, 340, 460],
    rowYs: [710, 690, 670, 650],
    colDividers: [
      { x: 200, spans: [[690, 710], [650, 670]] }, // present for row1 & row3, absent for row2
      { x: 340, spans: [[650, 710]] },              // present for all rows
    ],
  };
  const { paragraphs } = await build(lines, 11, {}, [grid]);
  const tbl = paragraphs.find(isTable);
  if (!tbl) throw new Error('expected a Table instance in the output');
  const rows = tableRows(tbl);
  expect(rows.length).toBe(3);

  expect(rows[0].length).toBe(3);
  expect(rows[0].map(c => c.text).join('|')).toBe('Header|Q1|Q2');
  if (rows[0].some(c => c.span > 1)) throw new Error('row 1 has no merge — every cell should have span 1');

  expect(rows[1].length).toBe(2);
  expect(rows[1][0].text).toBe('Merged Region');
  expect(rows[1][0].span).toBe(2);
  expect(rows[1][1].text).toBe('Note');
  expect(rows[1][1].span).toBe(1);

  expect(rows[2].length).toBe(3);
  expect(rows[2].map(c => c.text).join('|')).toBe('Row3A|Row3B|Row3C');
  if (rows[2].some(c => c.span > 1)) throw new Error('row 3 has no merge — every cell should have span 1');
});

console.log('\n_p2wBuildParagraphs — variable page-number footers/headers (repeatPatternSet):');

// Real, competitor-verified gap (js/pdf2wordColumns.js's sibling day-8
// finding): a page-number footer like "Page 1 of 4" differs per page by
// design, so it never matches repeatTextSet's exact-string check and used
// to leak into the body as its own paragraph on every page — competitors A
// and B both strip it, pdfree didn't. Fixed via a digit-normalized
// ("Page # of #") pattern set, built in _p2wBuildPageData from lines near
// the page edges that recur across most pages once digits are stripped,
// consumed here in _p2wBuildParagraphs via the same edge-of-page (first/
// last 3 lines) position check the existing bare-integer page-number skip
// already uses.
await test('a "Page N of M"-shaped footer near the bottom of the page is suppressed when its digit-normalized form is a known repeat pattern', async () => {
  const lines = [
    mkLine(mkItem('Body paragraph text goes here for this page.', 50, 12), 650),
    mkLine(mkItem('Page 3 of 4', 270, 9), 40),
  ];
  const { paragraphs } = await build(lines, 12, { repeatPatternSet: new Set(['Page # of #']) });
  expect(paragraphs.length).toBe(1);
  expect(paragraphText(paragraphs[0])).toContain('Body paragraph text goes here for this page.');
});

await test('the same "Page N of M" text is NOT suppressed when repeatPatternSet is empty (never confirmed to repeat)', async () => {
  const lines = [
    mkLine(mkItem('Body paragraph text goes here for this page.', 50, 12), 650),
    mkLine(mkItem('Page 3 of 4', 270, 9), 40),
  ];
  const { paragraphs } = await build(lines, 12, {});
  expect(paragraphs.length).toBe(2);
  expect(paragraphText(paragraphs[1])).toBe('Page 3 of 4');
});

await test('a page-number-shaped line in the MIDDLE of the page (not near an edge) is never suppressed, even with a matching pattern', async () => {
  const lines = [
    mkLine(mkItem('Intro line at the top of the page.', 50, 12), 700),
    mkLine(mkItem('Another intro line right after it.', 50, 12), 685),
    mkLine(mkItem('A third line still near the top.', 50, 12), 670),
    mkLine(mkItem('Page 3 of 4', 270, 9), 400), // same text, but mid-page — must survive
    mkLine(mkItem('More body content continues below it here.', 50, 12), 300),
    mkLine(mkItem('Another line of body content follows.', 50, 12), 285),
    mkLine(mkItem('Final closing line of the page here.', 50, 12), 270),
  ];
  const { paragraphs } = await build(lines, 12, { repeatPatternSet: new Set(['Page # of #']) });
  const found = paragraphs.some(p => paragraphText(p).includes('Page 3 of 4'));
  if (!found) throw new Error('a mid-page line must never be suppressed by the edge-only page-number filter');
});

// ── Numbered lines: Word's own count must show the source's number ─────
// One list for the whole document renumbered a form's fields "10.", "12."
// as "3.", "5." (1674614): a "1." starts a list of its own, the next number
// continues it, any other keeps its number as text.
function numRef(paragraph) {
  const np = pPr(paragraph)?.root.find(n => n && n.rootKey === 'w:numPr');
  const id = np?.root.find(n => n && n.rootKey === 'w:numId');
  return id?.root?.[0]?.root?.val;
}
console.log('\n_p2wBuildParagraphs — numbered lines keep their numbers:');
await test('a form numbered from 10 keeps "10.", "11." as text; "1." "2." are a list, a later "1." a new one; "4." after "2." stays text', async () => {
  const lines = [
    mkLine(mkItem('10. Nationality', 72), 700),
    mkLine(mkItem('11. Date of birth', 72), 680),
    mkLine(mkItem('1. First step', 72), 640),
    mkLine(mkItem('2. Second step', 72), 620),
    mkLine(mkItem('4. Fourth step', 72), 600),
    mkLine(mkItem('1. Again first', 72), 560),
    mkLine(mkItem('2. Again second', 72), 540),
  ];
  const { paragraphs } = await build(lines);
  const ps = paragraphs.filter(p => !isTable(p) && paragraphText(p).trim());
  const got = ps.map(p => [paragraphText(p).trim(), isListItem(p) ? numRef(p) : null]);
  const byText = t => got.find(([x]) => x.includes(t));
  expect(byText('Nationality')[1] === null && byText('Nationality')[0].startsWith('10.')).toBe(true);
  expect(byText('Date of birth')[1] === null && byText('Date of birth')[0].startsWith('11.')).toBe(true);
  expect(byText('Fourth step')[1] === null && byText('Fourth step')[0].startsWith('4.')).toBe(true);
  const first = byText('First step')[1], second = byText('Second step')[1], again = byText('Again first')[1];
  expect(!!first && first === second).toBe(true);
  expect(!!again && again !== first && again === byText('Again second')[1]).toBe(true);
});

// ── Summary ──────────────────────────────────────────────────
console.log(`\n${'─'.repeat(40)}`);
console.log(`Tests: ${passed + failed} | ✓ ${passed} | ${failed > 0 ? '✗ ' + failed : '0 failed'}`);
if (failed > 0) process.exit(1);
