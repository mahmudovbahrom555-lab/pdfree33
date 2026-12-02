// SPDX-License-Identifier: AGPL-3.0-only
// ============================================================
//  tests/pdf2wordTables.test.js — regression tests for the two
//  "is this actually a table?" guards in js/pdf2wordTables.js:
//
//    looksLikeProseNotData()   — two unrelated prose columns
//                                 (existing, used by pdf2md; had no
//                                 dedicated test file before this one)
//    looksLikeEnumeratedList() — numbered legal clause lists
//                                 (new — see below)
//
// Both guards were added/wired into pdf2word after testing it against a
// real 19-page Uzbek investment-brokerage contract
// (iia_contract_21057.pdf). detectTables() found 4 false-positive
// "tables" in that document that were never gated before pdf2word's own
// call site (pdf2md already gated on looksLikeProseNotData; pdf2word did
// not gate on anything):
//   • 3 numbered legal clause lists — clause number in column 1
//     ("2.5.1.", "5.11.", "6.15." …), full clause prose in column 2 —
//     e.g. "5.11. | а) при биржевых торгах с эмиссионными ценными
//     бумагами - 0,01% от суммы сделки;"
//   • 1 coincidental X-alignment between a wrapped address paragraph and
//     an unrelated label/value signature block
// The exact row shapes below (rows_clause6, rows_clause9, rows_clause11)
// are copied verbatim from detectTables()'s real output on that PDF
// (pages 6, 9, 11 — dumped via a throwaway Playwright script driving the
// live pdf-to-word tool against the real file), not invented — this is
// the regression net for that specific finding.
//
// Run: node tests/pdf2wordTables.test.js

const { looksLikeProseNotData, looksLikeEnumeratedList, detectTables } =
  await import('../js/pdf2wordTables.js');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); failed++; }
}
function expect(actual) {
  return {
    toBe: (e) => { if (actual !== e) throw new Error(`Expected ${JSON.stringify(e)}, got ${JSON.stringify(actual)}`); },
  };
}

// ── looksLikeEnumeratedList: real false positives from the contract ────────
console.log('\nlooksLikeEnumeratedList — real false positives (iia_contract_21057.pdf):');

// detectTables() output on page 6, verbatim.
const rows_clause6 = [
  ['2.4.15.', 'имеются санкционные, комплаенс- или иные правовые ограничения.'],
  ['2.5.', 'Инвестиционный посредник не имеет право:'],
  ['2.5.1.', 'Оказывать услуги Инвестиционного посредника на рынке ценных бумаг без соответствующей лицензии или'],
];

// detectTables() output on page 9, verbatim — note row 2's clause text
// contains an inline percentage ("0,01%"). This is exactly the shape that
// can defeat looksLikeProseNotData's numeric-anchor check if the anchor
// ever ends up isolated in its own cell (see the adversarial case below) —
// here it doesn't (the "0,01%" is embedded in a full sentence, not a bare
// cell), so both guards agree, but the fixture is kept close to the real
// data as the primary regression record.
const rows_clause9 = [
  ['5.11.', 'а) при биржевых торгах с эмиссионными ценными бумагами - 0,01% от суммы сделки;'],
  ['5.12.', 'б) при организованных внебиржевых торгах - 0,3% от суммы сделки.'],
  ['5.13.', 'Налоговый режим доходов продавца определяется законодательством и может зависеть от вида торгов и'],
];

// detectTables() output on page 11, verbatim.
const rows_clause11 = [
  ['6.15.', 'рамках настоящего Договора ИИС и действующего законодательства;'],
  ['6.16.', 'рамках поручения Клиента на покупку-продажу ценных бумаг;'],
  ['6.17.', 'рамках разработанного им Регламента, с которым Клиент ознакомлен;'],
  ['6.18.', 'соответствии с принятой рыночной практикой;'],
  ['6.19.', 'соответствии с правовыми нормами, применяемыми на месте исполнения сделки;'],
  ['6.20.', 'при наступлении рискового случая, связанного со сделками с ценными бумагами.'],
  ['6.21.', 'В соответствии с настоящим Договором ИИС и поручением на совершение сделок покупки-продажи ценных'],
];

test('page 6 clause list ("2.4.15." / "2.5." / "2.5.1.") is recognised as an enumerated list', () => {
  expect(looksLikeEnumeratedList(rows_clause6)).toBe(true);
});

test('page 9 clause list ("5.11." / "5.12." / "5.13.", Cyrillic "а)"/"б)" sub-markers) is recognised', () => {
  expect(looksLikeEnumeratedList(rows_clause9)).toBe(true);
});

test('page 11 clause list ("6.15."–"6.21.") is recognised', () => {
  expect(looksLikeEnumeratedList(rows_clause11)).toBe(true);
});

// ── Defense in depth: catches what looksLikeProseNotData alone would miss ──
console.log('\nlooksLikeEnumeratedList — defeats looksLikeProseNotData\'s blind spot:');

test('a clause row whose text IS a bare percentage still reads as a list, even though ' +
     'that defeats looksLikeProseNotData\'s numeric-anchor check', () => {
  const rows = [
    ['1.', 'Оказывать услуги на рынке ценных бумаг без соответствующей лицензии'],
    ['2.', '5%'], // bare number — a real cell that could be mistaken for tabular data
    ['3.', 'Возврат ценных бумаг из залога в соответствии с законодательством'],
  ];
  // looksLikeProseNotData is fooled: cell "5%" matches its numeric-anchor
  // regex, so it reports "this has a numeric anchor, might be real data"
  // and does NOT flag it — demonstrating why a second, structural guard
  // (column-1 marker shape) is needed independently.
  expect(looksLikeProseNotData(rows)).toBe(false);
  expect(looksLikeEnumeratedList(rows)).toBe(true);
});

// ── Must NOT exclude genuine numbered tables ────────────────────────────────
console.log('\nlooksLikeEnumeratedList — leaves genuine numbered tables alone:');

test('a genuine numbered price list ("1. | Widget A | $10.00") is NOT flagged as a list', () => {
  const rows = [
    ['№', 'Item', 'Price'],
    ['1.', 'Widget A', '$10.00'],
    ['2.', 'Widget B', '$25.00'],
    ['3.', 'Widget C', '$5.00'],
  ];
  // Column 1 markers ("1.", "2.", "3.") match the same clause-numbering
  // shape, but the OTHER columns are short (item name + price), not
  // prose — the words-per-cell gate must keep this a real table.
  expect(looksLikeEnumeratedList(rows)).toBe(false);
});

test('a plain non-numbered table is NOT flagged', () => {
  const rows = [
    ['Name', 'Amount'],
    ['Alice', '100'],
    ['Bob', '200'],
    ['Carol', '300'],
  ];
  expect(looksLikeEnumeratedList(rows)).toBe(false);
});

test('fewer than 2 rows never qualifies', () => {
  expect(looksLikeEnumeratedList([['1.', 'Some clause text here']])).toBe(false);
  expect(looksLikeEnumeratedList([])).toBe(false);
});

test('a table with no marker-shaped column 1 at all is NOT flagged', () => {
  const rows = [
    ['Alpha', 'A very long descriptive sentence about the first item in this list'],
    ['Beta', 'A very long descriptive sentence about the second item in this list'],
    ['Gamma', 'A very long descriptive sentence about the third item in this list'],
  ];
  expect(looksLikeEnumeratedList(rows)).toBe(false);
});

// ── looksLikeProseNotData: existing guard, previously untested ─────────────
console.log('\nlooksLikeProseNotData:');

test('two unrelated prose columns (e.g. resume Skills/Interests) are flagged as prose', () => {
  const rows = [
    ['Skills', 'Interests'],
    ['Fluent in JavaScript and Python programming', 'Hiking in the mountains every weekend'],
    ['Experienced with cloud infrastructure design', 'Playing chess competitively since childhood'],
    ['Strong background in distributed systems work', 'Cooking traditional regional recipes at home'],
  ];
  expect(looksLikeProseNotData(rows)).toBe(true);
});

test('a real data table with a numeric anchor is NOT flagged as prose', () => {
  const rows = [
    ['Product', 'Revenue'],
    ['Widgets', '$1,234.56'],
    ['Gadgets', '$789.00'],
  ];
  expect(looksLikeProseNotData(rows)).toBe(false);
});

test('fewer than 2 rows never qualifies', () => {
  expect(looksLikeProseNotData([['A', 'B']])).toBe(false);
});

// ── Wide implausible tables from over-fragmented prose (2026-09) ───────────
// Real bug found via overnight document-skeleton/stress testing: pdfmake's
// rendering of a paragraph built from multiple styled TextRuns (e.g. a bold
// marker prefix + regular sentence text — extremely common in real
// documents) can emit many small separate text items per line. When several
// such paragraphs word-wrap similarly, detectTables()'s column-clustering
// mistook their word-boundary positions for real table columns, producing
// an implausibly wide (8-10+ column) "table" out of ordinary prose that the
// general wordCount/cellCount>=2.0 check missed (individual fragment cells
// averaged under 2 words each). Reproduced on a real 342-marker synthetic
// business-report fixture: 44 fake tables / 2969 cells before this fix, 0
// after.
console.log('\nWide implausible tables from over-fragmented prose:');

test('a 9-column "table" of word-wrapped prose fragments (no numeric anchor) is flagged as prose', () => {
  const rows = [
    ['[P-EXEC-0001]', 'The', 'committee', 'reviewed', 'quarterly', 'throughput', 'against', 'the baseline', ''],
    ['established', 'in the prior', 'fiscal', 'cycle. Follow-', 'up items', 'are', 'tracked separately', 'in', 'the appendix.'],
    ['[P-EXEC-0002]', 'Regional', 'variance', 'remained', 'within', 'tolerance', 'except', 'for the northeastern', ''],
    ['distribution', 'corridor.', 'Follow-', 'up items', 'are tracked', 'separately', 'in the', 'appendix.', ''],
  ];
  expect(looksLikeProseNotData(rows)).toBe(true);
});

test('a narrow (< 8 col) table with the same low words-per-cell ratio is NOT caught by the wide-table guard '
   + '(the general 2.0 threshold still governs narrower tables, unchanged)', () => {
  const rows = [
    ['Item', 'Qty', 'Note'],
    ['Widgets', '4', 'ok'],
    ['Gadgets', '2', 'ok'],
  ];
  expect(looksLikeProseNotData(rows)).toBe(false);
});

// ── CJK word density: real bug found via a synthetic Japanese contract ─────
// "Word count via whitespace split" returns 1 for an entire CJK sentence,
// since Chinese/Japanese prose has no spaces between words at all. A
// synthetic Japanese contract fixture (heading "第二条　委託業務の内容" +
// a 3-item numbered clause list, each clause a single long sentence with
// zero whitespace) got detected as a table by detectTables(), and NEITHER
// guard caught it before this fix: every clause's prose cell counted as
// "1 word", far under both functions' word-per-cell thresholds despite
// being obviously prose. Fixed by counting CJK ideographs/kana/hangul
// directly (see _wordCount() in pdf2wordTables.js) instead of only
// whitespace-delimited tokens.
console.log('\nCJK word density (no whitespace between words):');

test('a Japanese heading + numbered-clause table (no real tabular data) is caught ' +
     'by looksLikeProseNotData once CJK sentences count as multi-word', () => {
  const rows = [
    ['第二条', '委託業務の内容'],
    ['1.', '乙は、甲の指示に従い、本契約に定める業務を誠実に遂行するものとする。'],
    ['2.', '乙は、業務の遂行にあたり、善良な管理者の注意義務を負うものとする。'],
    ['3.', '乙は、本契約に定める業務以外の業務を行ってはならないものとする。'],
    ['第三条', '料金表'],
  ];
  expect(looksLikeProseNotData(rows)).toBe(true);
});

test('a real Japanese price table (short CJK cells, real numeric data) is NOT ' +
     'flagged by either guard', () => {
  const rows = [
    ['No.', '項目', '数量', '金額（円）'],
    ['1', '基本コンサルティング', '10時間', '100,000'],
    ['2', '追加サポート', '5時間', '50,000'],
    ['3', '資料作成', '1式', '30,000'],
  ];
  expect(looksLikeProseNotData(rows)).toBe(false);
  expect(looksLikeEnumeratedList(rows)).toBe(false);
});

// ── detectTables: wrap-continuation + repeated-header (2026-09) ────────────
// Both found via a real multi-page purchase-order PDF fed through pdf2excel
// as part of a documented-user-pain-point-driven competitor comparison
// (see the "PDF to Excel" competitor-comparison memory) — pdfree.io's own
// output silently dropped 3 of 30 rows and let a re-printed page-2 header
// row leak into the data as if it were row 16. Fixture columns below use
// the same #/Description/Qty/Price shape as the real PDF, at representative
// X positions (col1=50, col2=90 — a materially WIDER col2 so its own wrapped
// continuation lands well past COL_TOLERANCE=25 from col1, same real-world
// shape a Description column has relative to a narrow # column).
console.log('\ndetectTables — wrap-continuation and repeated-header (real multi-page PO bug):');

function mkRow(y, cells) {
  // cells: [x, str] pairs
  return { y, items: cells.map(([x, str]) => ({ x, str })) };
}

test('a long Description cell wrapped onto its own line is merged into the same row, not dropped or split', () => {
  const lines = [
    mkRow(700, [[50, '1'], [90, 'Premium bracket set with mounting'], [260, '4'], [340, '13.87']]),
    mkRow(688, [[90, 'hardware included for industrial use']]), // wrap continuation — single item, col2 X
    mkRow(670, [[50, '2'], [90, 'Cable ties'], [260, '7'], [340, '15.24']]),
    mkRow(652, [[50, '3'], [90, 'Steel bolt M6x20'], [260, '10'], [340, '16.61']]),
  ];
  const tables = detectTables(lines);
  expect(tables.length).toBe(1);
  expect(tables[0].rows.length).toBe(3); // NOT 4 — the wrap line merges into row 1, doesn't become its own row
  const row1Desc = tables[0].rows[0][1];
  if (!row1Desc.includes('Premium bracket set with mounting') || !row1Desc.includes('hardware included for industrial use')) {
    throw new Error(`Expected merged wrapped text in row 1's Description cell, got: ${JSON.stringify(row1Desc)}`);
  }
  // startIdx/endIdx must still span the wrap line so the caller (which marks
  // every index in that range "consumed") doesn't leak it into textRows too.
  expect(tables[0].endIdx).toBe(3);
});

test('a single stray item in the LEFTMOST column is NOT treated as a wrap-continuation (sparse-row case, not text wrap)', () => {
  // Mirrors a real sparse-column-region fixture shape (tests/pdf2wordColumns.test.js's
  // _splitCrossColumnLines fixture) — a lone leftmost-column item on its own
  // line must not silently merge into the previous row and inflate this
  // into one long confident "table", since that's what a real 2-column body
  // text page legitimately looks like too.
  const lines = [
    mkRow(700, [[50, 'A'], [90, 'B']]),
    mkRow(688, [[50, 'C']]), // single item, leftmost column only
    mkRow(676, [[50, 'D'], [90, 'E']]),
  ];
  const tables = detectTables(lines);
  // The lone leftmost-only line breaks table extension (as before this
  // change) rather than merging — table candidate is just the first 1 row,
  // below MIN_ROWS=3, so no table at all should be reported here.
  expect(tables.length).toBe(0);
});

test('a header row re-printed on page 2 of a multi-page table is consumed, not absorbed as a data row', () => {
  const lines = [
    mkRow(700, [[50, '#'], [90, 'Description'], [260, 'Qty'], [340, 'Price']]),
    mkRow(688, [[50, '16'], [90, 'Widget'], [260, '49'], [340, '34.42']]),
    mkRow(676, [[50, '17'], [90, 'Bracket'], [260, '2'], [340, '35.79']]),
    // Re-printed header, exact same text — must be skipped, not become row 4
    mkRow(664, [[50, '#'], [90, 'Description'], [260, 'Qty'], [340, 'Price']]),
    mkRow(652, [[50, '18'], [90, 'Ties'], [260, '5'], [340, '37.16']]),
    mkRow(640, [[50, '19'], [90, 'Bolt'], [260, '8'], [340, '38.53']]),
  ];
  const tables = detectTables(lines);
  expect(tables.length).toBe(1);
  expect(tables[0].rows.length).toBe(5); // header + 4 data rows — NOT 6 (the repeat is dropped)
  const headerReappearances = tables[0].rows.filter(r => r[0] === '#').length;
  expect(headerReappearances).toBe(1); // only the real header, once
  // Still must span the repeated-header line's index for consumed-range bookkeeping.
  expect(tables[0].endIdx).toBe(5);
});

// ── detectTables: borderless invoice tables (table ground truth 2026-10-06) ──
// Shapes measured on tests/corpus/groundtruth/tables/*-plain.pdf: centred
// header, right-aligned numbers, an item name wrapping above and below its row,
// a total row with two of five cells, a note under the table, RTL item names
// aligned on their right edge, a word split at its "fi" ligature.
console.log('\ndetectTables — borderless invoice tables:');

// cells: [x, str, width] — fontSize 11, like the ground-truth invoices
function mkLine(y, cells) {
  return { y, items: cells.map(([x, str, width]) => ({ x, str, width, fontSize: 11 })) };
}
const ROW = (y, name, nameW = 90) => mkLine(y, [[66, name, nameW], [243, '12', 13], [302, '18.50', 28], [359, '222.00', 35], [414, '2026-09-14', 57]]);

test('a centred header row above left-aligned data is the table\'s first row', () => {
  const lines = [
    mkLine(739, [[128, 'Item', 26], [236, 'Qty', 20], [276, 'Unit price', 54], [358, 'Total', 27], [429, 'Date', 26]]),
    ROW(717, 'Paper'), ROW(696, 'Ink'), ROW(675, 'Folders'),
  ];
  const [t] = detectTables(lines);
  expect(t.startIdx).toBe(0);
  expect(JSON.stringify(t.rows[0])).toBe(JSON.stringify(['Item', 'Qty', 'Unit price', 'Total', 'Date']));
  expect(t.rows.length).toBe(4);
});

test('a word split at a ligature ("Scienti" "fi" "c calculator") is one cell, not a column of its own', () => {
  const lines = [ROW(717, 'Paper'), ROW(696, 'Ink'),
    mkLine(675, [[66, 'Scienti', 34], [100, 'fi', 7], [107, 'c calculator', 58], [243, '12', 13], [302, '18.50', 28], [359, '222.00', 35], [414, '2026-09-14', 57]])];
  const [t] = detectTables(lines);
  expect(t.colCount).toBe(5);
  expect(t.rows[2][0]).toBe('Scientific calculator');
});

test('a ligature split repeated row after row ("Scienti" "fi" "c") still joins: its pieces never follow a gap', () => {
  const sci = (y, q, d) => mkLine(y, [[66, 'Scienti', 34], [100, 'fi', 7], [107, 'c calculator', 58], [243, q, 13], [302, '18.50', 28], [359, '222.00', 35], [414, d, 57]]);
  const [t] = detectTables([ROW(738, 'Paper'), sci(717, '12', '2026-09-14'), sci(696, '3', '2026-09-15'), sci(675, '7', '2026-09-16')]);
  expect(t.colCount).toBe(5);
  expect(t.rows[1][0]).toBe('Scientific calculator');
});

test('a word clipped at its cell\'s edge, touching the next column\'s text, stays out of that cell ("Hardware" | "South")', () => {
  // a printed sheet: "Hardware" runs to 238.9, the next column starts at 239 on every row
  const row = (y, a, b, aw, bw) => mkLine(y, [[111, String(y), 25], [138, 'Food', 20], [198.8, a, aw], [239, b, bw], [404, '366', 13]]);
  const lines = [row(717, 'Lamp', 'Ink', 22, 12), row(696, 'Food', 'Paper', 20, 24), row(675, 'Hardware', 'South', 40.1, 24), row(654, 'Office', 'Ink', 24, 12)];
  const [t] = detectTables(lines);
  expect(t.colCount).toBe(5);
  expect(t.rows[2][2]).toBe('Hardware');
  expect(t.rows[2][3]).toBe('South');
});

test('blank " " items pdf.js puts in the gaps between columns don\'t hide a table (a paper\'s rules-only table)', () => {
  // real geometry (round-trip corpus, Zenodo 24757302): a space item fills every gap, 142 pt between name and numbers
  const sp = (x, w) => [x, ' ', w];
  const row = (y, n, name, a, b, c) => mkLine(y, [[104, n, 5], sp(109, 11), [120, name, 76], sp(196, 153), [349, a, 15], sp(364, 19), [383, b, 15], sp(398, 24), [422, c, 10]]);
  const lines = [
    mkLine(760, [[91, 'NN', 14], sp(105, 15), [120, 'Species', 31], sp(151, 201), [352, 'D1', 12], sp(364, 22), [386, 'D2', 12], sp(398, 22), [420, 'D3', 12]]),
    row(746, '1', 'Antirrhinum majus', '182', '257', '41'), row(732, '2', 'Sisymbrium erysimoides', '73', '80', '143'),
    row(718, '3', 'Sonchus tenerrimus', '82', '100', '94'), row(704, '4', 'Mercurialis annua', '31', '84', '112'),
  ];
  const [t] = detectTables(lines);
  expect(t?.rows.length).toBe(5);
  expect(JSON.stringify(t.rows[1].slice(-3))).toBe(JSON.stringify(['182', '257', '41']));
  expect(JSON.stringify(t.rows[0].slice(-3))).toBe(JSON.stringify(['D1', 'D2', 'D3']));
});

test('justified prose with pdf.js word spaces is not cut into a table word by word', () => {
  // real geometry (round-trip corpus, Zenodo 10428263, 12 pt Russian, justified): a " " item in every gap, 0.7–1.2 em
  const L = (y, cells) => ({ y, items: cells.map(([x, str, width]) => ({ x, str, width, fontSize: 12 })) });
  const lines = [
    L(595.1, [[85.2, '', 0], [85.2, 'отобраны', 48.8], [133.9, ' ', 8.4], [142.3, 'новейшие', 50.7], [193.1, ' ', 8.4], [201.4, 'статьи', 32.8], [234.2, ' ', 8.4], [242.7, 'и', 6.4], [249.1, ' ', 8.4], [257.4, 'главы', 29.3], [286.8, ' ', 8.4], [295.1, 'из', 11.2], [306.3, ' ', 8.4], [314.7, 'книг', 23.6], [338.3, ' ', 8.4], [346.7, 'по', 12.4], [359.1, ' ', 8.4], [367.5, 'нейропедагогике', 86], [453.4, ' ', 8.4], [461.8, 'и', 6.4], [468.2, ' ', 8.4], [476.6, 'нейрометодам.', 75.5]]),
    L(581.3, [[85.2, '', 0], [85.2, 'Полученные', 64], [149.2, ' ', 14.6], [163.7, 'результаты', 56.1], [219.8, ' ', 14.6], [234.4, 'включают', 51.4], [285.8, ' ', 14.6], [300.3, 'различные', 54.3], [354.6, ' ', 14.6], [369.2, 'нейрометодики,', 81.3], [450.5, ' ', 14.6], [465.1, 'доступные', 55], [520.1, ' ', 14.6], [534.6, 'для', 17.6]]),
    L(567.5, [[85.2, '', 0], [85.2, 'использования', 75.3], [160.4, ' ', 9.3], [169.7, 'в', 5.7], [175.4, ' ', 9.4], [184.8, 'классе:', 36.5], [221.3, ' ', 9.4], [230.7, 'мультисенсорное', 88.1], [318.7, ' ', 9.3], [328.1, 'обучение', 47.1], [375.2, ' ', 9.4], [384.6, 'и', 6.4], [391, ' ', 9.3], [400.3, 'когнитивную', 67.7], [468, ' ', 9.3], [477.3, 'визуализацию.', 75.1]]),
    L(553.7, [[85.2, '', 0], [85.2, 'Нейрометодики', 80.6], [165.7, ' ', 8.7], [174.4, 'тесно', 28.6], [203, ' ', 8.7], [211.7, 'связаны', 40.9], [252.6, ' ', 8.7], [261.3, 'с', 5.3], [266.6, ' ', 8.8], [275.4, 'текущим', 45.5], [320.9, ' ', 8.7], [329.6, 'технологическим', 88.8], [418.4, ' ', 8.7], [427.1, 'контекстом,', 60.5], [487.6, ' ', 8.7], [496.3, 'таким', 30.5], [526.8, ' ', 8.7], [535.6, 'как', 16.8]]),
    L(539.9, [[85.2, '', 0], [85.2, 'мобильное обучение и будут актуальны в современной школе.', 318.2]]),
  ];
  expect(detectTables(lines).length).toBe(0);
});

test('a cell wrapping above and below its vertically centred row joins that row, in order', () => {
  const lines = [ROW(717, 'Paper'), ROW(696, 'Ink'),
    mkLine(670.6, [[66, 'Large A4 mailing envelopes', 142]]),
    mkLine(663.1, [[237, '100', 19], [308, '0.85', 22], [366, '85.00', 28], [414, '2026-09-22', 57]]),
    mkLine(655.6, [[66, 'with an adhesive strip', 113]]),
    ROW(634, 'Tape')];
  const [t] = detectTables(lines);
  expect(t.rows.length).toBe(4);
  expect(t.rows[2][0]).toBe('Large A4 mailing envelopes with an adhesive strip');
  expect(t.rows[2][1]).toBe('100');
  expect(JSON.stringify(t.rowLines[2])).toBe(JSON.stringify([2, 3, 4]));
});

test('RTL: a long item name (aligned on its right edge) stays in its column; its first line goes to its own row', () => {
  const ar = (y, name, w) => mkLine(y, [[143, '2026/09/14', 55], [218, '222.00', 33], [279, '18.50', 27], [340, '12', 12], [530 - w, name, w]]);
  const lines = [ar(708, 'ورق طباعة A4', 55), ar(683, 'حبر طابعة أسود', 56), ar(658, 'ملفات بلاستيكية', 61),
    mkLine(534.6, [[381, 'مغلفات بريدية كبيرة مقاس A4 مع', 149]]),
    mkLine(524.9, [[143, '2026/09/22', 55], [218, '85.00', 27], [279, '0.85', 21], [340, '100', 18]]),
    mkLine(515.9, [[508, 'لاصق', 22]])];
  lines[3].y = 633.6; lines[4].y = 623.9; lines[5].y = 614.9;
  const [t] = detectTables(lines);
  expect(t.colCount).toBe(5);
  expect(t.rows.length).toBe(4);
  expect(t.rows[2][4]).toBe('ملفات بلاستيكية'); // not glued onto the record above
  expect(t.rows[3][4]).toBe('مغلفات بريدية كبيرة مقاس A4 مع لاصق');
});

test('Arabic-Indic amounts (left-aligned like any number) stay one column', () => {
  const ar = (y, amount, w) => mkLine(y, [[218, amount, w], [340, '١٢', 12], [475, 'ورق', 55]]);
  const [t] = detectTables([ar(708, '٢٢٢٫٠٠', 33), ar(683, '١٬٤٥٠٫٠٠', 41), ar(658, '٣٠٫٠٠', 27)]);
  expect(t.colCount).toBe(3);
});

test('a total row with 2 of 5 cells at the table\'s own row pitch is its last row; a note under the table is not glued into it', () => {
  const lines = [ROW(717, 'Paper'), ROW(696, 'Ink'), ROW(675, 'Folders'),
    mkLine(654, [[66, 'Total', 27], [350, '2,316.00', 44]]),
    mkLine(624, [[359, 'All amounts in USD.', 102]])];
  const [t] = detectTables(lines);
  expect(t.rows.length).toBe(4);
  expect(JSON.stringify(t.rows[3])).toBe(JSON.stringify(['Total', '', '', '2,316.00', '']));
  expect(t.endIdx).toBe(3);
});

test('a header one group label above the first row ("2-GPU Execution") — label kept as its own row', () => {
  const r = (y, m) => mkLine(y, [[105, m, 40], [221, '0.27', 17], [254, '35.67', 23], [293, '0.22', 17]]);
  const lines = [
    mkLine(711, [[223, 'SR', 13], [256, 'Step', 19], [295, 'SR', 13]]),
    mkLine(695, [[269, '2-GPU Execution', 74]]),
    r(679, 'ResNet'), r(666, 'RCLIP'), r(653, 'BLIP2'),
  ];
  const [t] = detectTables(lines);
  expect(t.startIdx).toBe(0);
  expect(JSON.stringify(t.rows[0])).toBe(JSON.stringify(['', 'SR', 'Step', 'SR']));
  expect(t.rows[1].join('')).toBe('2-GPU Execution');
  expect(t.rows.length).toBe(5);
});

test('a rejected candidate leaves the caller\'s lines untouched (no text glued into their items)', () => {
  // two prose lines and a continuation at a column position — too few rows for a table
  const lines = [mkRow(700, [[50, 'one'], [300, 'two']]), mkRow(688, [[300, 'three']])];
  detectTables(lines);
  expect(lines[0].items[1].str).toBe('two');
});

// ── Summary ──────────────────────────────────────────────────
console.log(`\n${'─'.repeat(40)}`);
console.log(`Tests: ${passed + failed} | ✓ ${passed} | ${failed > 0 ? '✗ ' + failed : '0 failed'}`);
if (failed > 0) process.exit(1);
