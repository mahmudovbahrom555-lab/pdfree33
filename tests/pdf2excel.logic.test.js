// SPDX-License-Identifier: AGPL-3.0-only
// ============================================================
//  tests/pdf2excel.logic.test.js — Unit тесты логики pdf2excel
//  Cell types, table extraction, cancellation, and result messaging.
// ============================================================

// processor.js touches Worker/document at module load time (it's built for
// the browser), so stub the minimum needed to import it under plain Node —
// same approach integration.test.js uses for config.js.
global.document = {
  documentElement: { lang: 'en' },
  getElementById:  () => null,
  querySelector:   () => null,
  addEventListener: () => {},
  createElement:   () => ({ style: {}, setAttribute() {}, appendChild() {} }),
};
global.window    = globalThis;
global.Worker    = class { postMessage() {} terminate() {} addEventListener() {} };

const { _p2eHasUnrepresentedImage, _p2eCellValue, _p2eDecimalMark, _p2eTableMark, _p2eExtractPage, _p2eStitchTables, _p2eJoinColumnBands, _p2eJoinStrips, _p2eSmallPrintScale, _p2eJoinBandsByKey, _p2eWithGroupRows, _p2eBuildWorkbook, _p2eJoinStitchedBands, _p2eContinueColumns } = await import('../js/processor.js');
const { detectTables, groupItemsIntoLines } = await import('../js/pdf2wordTables.js');
const { excelAreaBounds, excelAreaContainsText } = await import('../js/pdf2excelArea.js');
const { arabicWordSpacing } = await import('../js/pdf2excelArabic.js');

const { initPdf2ExcelOptions, hidePdf2ExcelOptions, renderP2eConfidence } = await import('../js/pdf2excelUI.js');

let passed = 0, failed = 0;

function test(name, fn) {
  try   { fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); failed++; }
}

function expect(actual) {
  return {
    toBe:    (e) => { if (actual !== e) throw new Error(`Expected ${JSON.stringify(e)}, got ${JSON.stringify(actual)}`); },
    toEqual: (e) => { if (JSON.stringify(actual) !== JSON.stringify(e)) throw new Error(`Expected ${JSON.stringify(e)}, got ${JSON.stringify(actual)}`); },
};
}

test('area preview accounts for the PDF rotation and crop origin', () => {
  const viewport = { width: 800, height: 600, convertToPdfPoint: (x, y) => [y + 40, x + 70] };
  expect(excelAreaBounds(viewport, [0.25, 0.125, 0.5, 0.75])).toEqual([115, 270, 490, 470]);
});

test('only complete PDF text runs are eligible inside the selected area', () => {
  const bounds = [20, 10, 100, 60];
  const word = { transform: [12, 0, 0, 12, 26, 23], width: 25 };
  expect(excelAreaContainsText(bounds, word)).toBe(true);
  expect(excelAreaContainsText(bounds, { ...word, width: 90 })).toBe(false);
  expect(excelAreaContainsText(bounds, { ...word, transform: [0, 12, -12, 0, 80, 55] })).toBe(false);
});

test('Arabic marked glyphs repair spaces only when their text agrees with PDF.js', () => {
  const ops = { beginMarkedContent: 1, beginMarkedContentProps: 2, endMarkedContent: 3, showText: 4 };
  const tag = 'ReversedChars';
  const item = (str, x, y = 30) => ({ str, dir: 'rtl', transform: [12, 0, 0, 12, x, y] });
  const marked = (text, ...runs) => {
    const source = [{ type: 'beginMarkedContent', tag }, ...runs, { type: 'endMarkedContent' }];
    const glyphs = [...text].reverse().map(unicode => ({ unicode, width: 4 }));
    const operators = { fnArray: [1, 4, 3], argsArray: [[{ name: tag }], [glyphs], null] };
    return arabicWordSpacing(source, operators, ops);
  };
  const left = item('طر د', 10);
  const right = item('تسليم', 30);
  expect([...marked('تسليم طرد', left, right).values()]).toEqual(['تسليم ', 'طرد']);
  expect(marked('تسليم دفت', left, right).size).toBe(0);
  expect(marked('تسليم ١٢', item('١٢', 10), right).size).toBe(0);
  expect(marked('تسليم طرد', item('طر د', 10, 15), right).size).toBe(0);
});

// ── _p2eCellValue: числа ──────────────────────────────────
console.log('\n_p2eCellValue — числа:');

test('простое целое становится Number', () => {
  expect(_p2eCellValue('42')).toEqual({ value: 42 });
});

test('десятичное число с точкой становится Number', () => {
  expect(_p2eCellValue('1234.56')).toEqual({ value: 1234.56 });
});

test('число с разделителями тысяч парсится корректно', () => {
  expect(_p2eCellValue('1,234.56')).toEqual({ value: 1234.56 });
});

test('число с символом валюты парсится корректно', () => {
  expect(_p2eCellValue('$1,234.56')).toEqual({ value: 1234.56 });
});

test('отрицательное число парсится корректно', () => {
  expect(_p2eCellValue('-42')).toEqual({ value: -42 });
});

test('арабско-индийские цифры с ٬ и ٫ становятся тем же Number', () => {
  expect(_p2eCellValue('١٬٤٥٠٫٠٠')).toEqual({ value: 1450 });
  expect(_p2eCellValue('١٢')).toEqual({ value: 12 });
});

test('персидские цифры становятся Number', () => {
  expect(_p2eCellValue('۱۸٫۵۰')).toEqual({ value: 18.5 });
});

test('текст с арабскими цифрами остаётся исходным текстом', () => {
  expect(_p2eCellValue('فاتورة رقم ١٠٤٢')).toEqual({ value: 'فاتورة رقم ١٠٤٢' });
  expect(_p2eCellValue('٢٠٢٦/٠٩/١٤')).toEqual({ value: '٢٠٢٦/٠٩/١٤' });
});

// ── _p2eCellValue: проценты ────────────────────────────────
console.log('\n_p2eCellValue — проценты:');

test('простой процент конвертируется в долю с форматом', () => {
  expect(_p2eCellValue('12.5%')).toEqual({ value: 0.125, numFmt: '0.00%' });
});

test('процент с разделителем тысяч конвертируется корректно', () => {
  expect(_p2eCellValue('1,234.0%')).toEqual({ value: 12.34, numFmt: '0.00%' });
});

// ── _p2eCellValue: даты ────────────────────────────────────
console.log('\n_p2eCellValue — даты:');

test('ISO-дата (YYYY-MM-DD) распознаётся как дата', () => {
  const result = _p2eCellValue('2026-01-15');
  expect(result.numFmt).toBe('yyyy-mm-dd');
  expect(result.value instanceof Date).toBe(true);
});

test('дата в формате DD/MM/YYYY НЕ парсится как дата (неоднозначна)', () => {
  // Намеренное поведение: слэш-даты неоднозначны (DD/MM vs MM/DD), поэтому
  // остаются текстом, чтобы не подменить день и месяц молча.
  expect(_p2eCellValue('01/02/2026')).toEqual({ value: '01/02/2026' });
});

// DD.MM.YYYY was left as text here (6455bd2e recorded the behaviour, with no
// reason given). Changed 2026-11-25: a dotted date is day first in every
// locale that writes it, unlike DD/MM — see the dotted-date tests below.
test('дата в формате DD.MM.YYYY — дата (день первым), как напечатано', () => {
  expect(_p2eCellValue('15.01.2026').value.toISOString()).toBe('2026-01-15T00:00:00.000Z');
});

// ── _p2eCellValue: текст и края ─────────────────────────────
console.log('\n_p2eCellValue — текст и граничные случаи:');

test('обычный текст остаётся текстом', () => {
  expect(_p2eCellValue('Invoice #4471')).toEqual({ value: 'Invoice #4471' });
});

test('пустая строка возвращается как есть', () => {
  expect(_p2eCellValue('')).toEqual({ value: '' });
});

test('null/undefined не бросает исключение', () => {
  expect(_p2eCellValue(null)).toEqual({ value: null });
  expect(_p2eCellValue(undefined)).toEqual({ value: undefined });
});

test('строка с пробелами по краям обрезается при проверке, но число распознаётся', () => {
  expect(_p2eCellValue('  42  ')).toEqual({ value: 42 });
});

test('текст, похожий на число с буквой, остаётся текстом', () => {
  expect(_p2eCellValue('42kg')).toEqual({ value: '42kg' });
});

test('локальные суммы записываются числами без изменения значения', () => {
  for (const [source, value] of [
    ['12,50', 12.5], ['€1.234,56', 1234.56], ['−1 234,56', -1234.56],
    ['1.234.567', 1234567], ['1 234 567.89', 1234567.89],
    ['١٢٫٣٤٥', 12.345], ['١٢٬٣٤٥', 12345],
  ]) expect(_p2eCellValue(source)).toEqual({ value });
});

test('идентификаторы, неоднозначное и неточное число остаются текстом', () => {
  for (const source of [
    '00123', '۰۰۱۲۳', '12345678901234567', '1234567890123456',
    '1,23,456', '1,234 567.89', '123456789.1234567',
  ]) expect(_p2eCellValue(source)).toEqual({ value: source });
  for (const source of ['1.234', '12,345', '1,234%']) expect(_p2eCellValue(source, null)).toEqual({ value: source });
  expect(_p2eCellValue('0.123')).toEqual({ value: 0.123 });
});

test('одиночный разделитель читается по знаку дроби таблицы', () => {
  // по умолчанию — как инструмент читал всегда: запятая разделяет тысячи
  expect(_p2eCellValue('12,345')).toEqual({ value: 12345 });
  expect(_p2eCellValue('1.234')).toEqual({ value: 1.234 });
  expect(_p2eCellValue('1,234%')).toEqual({ value: 12.34, numFmt: '0.00%' });
  expect(_p2eCellValue('12,345', ',')).toEqual({ value: 12.345 });
  expect(_p2eCellValue('12.345', ',')).toEqual({ value: 12345 });
  // однозначные числа знак таблицы не меняет
  expect(_p2eCellValue('1,234.5', ',')).toEqual({ value: 1234.5 });
  expect(_p2eCellValue('12,5', '.')).toEqual({ value: 12.5 });
});

test('знак дроби таблицы — по её однозначным числам', () => {
  expect(_p2eDecimalMark([['Сумма'], ['1.234,56'], ['12,345']])).toBe(',');
  expect(_p2eDecimalMark([['Amount'], ['1,234.56'], ['12,345']])).toBe('.');
  expect(_p2eDecimalMark([['Amount'], ['12,345'], ['7']])).toBe(null);
  // заголовок не голосует
  expect(_p2eDecimalMark([['0,5'], ['12,345']])).toBe(null);
});

test('локальные проценты сохраняют значение и видимые знаки после запятой', () => {
  expect(_p2eCellValue('12,5%')).toEqual({ value: 0.125, numFmt: '0.00%' });
  expect(_p2eCellValue('12,3456%')).toEqual({ value: 0.123456, numFmt: '0.0000%' });
});

test('проверка календаря сохраняет невозможные даты как текст', () => {
  for (const source of ['2026-02-31', '2025-02-29', '1900-02-29', '1899-12-31']) {
    expect(_p2eCellValue(source)).toEqual({ value: source });
  }
  expect(_p2eCellValue('2024-02-29').value.toISOString()).toBe('2024-02-29T00:00:00.000Z');
});

// Day.month.year (2026-11-25): 94 % of dd.mm.yyyy cells of 60 printed
// spreadsheets stayed text, so they couldn't be sorted or filtered by date.
// A dotted date is day first wherever it is written (de, ru, pl, tr, …);
// a slashed one is ambiguous (01/02/2024) and stays text.
test('a dotted date (dd.mm.yyyy) is a date, shown as it was printed', () => {
  const v = _p2eCellValue('30.12.2024');
  expect(v.value.toISOString()).toBe('2024-12-30T00:00:00.000Z');
  expect(v.numFmt).toBe('dd.mm.yyyy');
  expect(_p2eCellValue('1.2.2024').value.toISOString()).toBe('2024-02-01T00:00:00.000Z');
  expect(_p2eCellValue('29.02.2024').value.toISOString()).toBe('2024-02-29T00:00:00.000Z');
});
test('impossible or ambiguous day-month dates stay text', () => {
  for (const source of ['31.02.2024', '29.02.2025', '13.13.2024', '01/02/2024', '30.12.24', '1.2.3.2024']) {
    expect(_p2eCellValue(source)).toEqual({ value: source });
  }
});

// Accounting negatives (2026-11-25): "(2,945.15)" is −2,945.15 — every such
// cell (48 % of an accounting-format column) stayed text in 60 printed
// spreadsheets. Only an amount: decimals, a thousands group or a currency
// sign inside; "(500)", "(2021)" stay text (a note number, a year).
test('an amount in brackets is negative: (2,945.15), ($1,200), $(1,200.50), (1.234,56)', () => {
  expect(_p2eCellValue('(2,945.15)')).toEqual({ value: -2945.15 });
  expect(_p2eCellValue('($1,200)')).toEqual({ value: -1200 });
  expect(_p2eCellValue('$(1,200.50)')).toEqual({ value: -1200.5 });
  expect(_p2eCellValue('(1.234,56)', ',')).toEqual({ value: -1234.56 });
  expect(_p2eCellValue('( 75.00 )')).toEqual({ value: -75 });
});
test('brackets around a bare number, a year or text stay text', () => {
  for (const source of ['(500)', '(2021)', '(see note 3)', '-(5.00)', '((5.00))', '(5.00']) {
    expect(_p2eCellValue(source)).toEqual({ value: source });
  }
});
test('bracket negatives vote for the decimal mark like any amount', () => {
  expect(_p2eDecimalMark([['Amount'], ['(1.234,56)'], ['(12,50)']])).toBe(',');
});

// ── groupItemsIntoLines (общая для preview-скана и реальной конвертации) ────
console.log('\ngroupItemsIntoLines:');

test('items на одной Y-высоте группируются в одну строку, отсортированную по X', () => {
  const items = [
    { str: 'B', x: 50, y: 700 },
    { str: 'A', x: 10, y: 700 },
  ];
  const lines = groupItemsIntoLines(items);
  expect(lines.length).toBe(1);
  expect(lines[0].items.map(i => i.str)).toEqual(['A', 'B']);
});

test('items за пределами допуска YTOL попадают в разные строки', () => {
  const items = [
    { str: 'Top',    x: 0, y: 700 },
    { str: 'Bottom', x: 0, y: 680 }, // разница 20px >> YTOL=6
  ];
  const lines = groupItemsIntoLines(items);
  expect(lines.length).toBe(2);
});

test('items в пределах допуска YTOL сливаются в одну строку', () => {
  const items = [
    { str: 'Base',    x: 0, y: 700 },
    { str: 'Baseline', x: 10, y: 704 }, // разница 4px < YTOL=6
  ];
  const lines = groupItemsIntoLines(items);
  expect(lines.length).toBe(1);
});

test('строки идут в порядке убывания Y (сверху вниз по странице)', () => {
  const items = [
    { str: 'Bottom', x: 0, y: 100 },
    { str: 'Top',    x: 0, y: 700 },
  ];
  const lines = groupItemsIntoLines(items);
  expect(lines.map(l => l.items[0].str)).toEqual(['Top', 'Bottom']);
});

// ── detectTables (используется и pdf2word, и pdf2excel) ─────
console.log('\ndetectTables:');

// Строим фейковые "строки" в формате, который ожидает detectTables:
// { y, items: [{ str, x, width }] }
function makeLine(y, cells) {
  let x = 0;
  const items = cells.map((str) => {
    const item = { str, x, width: str.length * 6 };
    x += item.width + 20; // зазор между колонками
    return item;
  });
  return { y, items };
}

test('явная таблица (3+ строки, 2+ выровненных колонки) детектируется', () => {
  const lines = [
    makeLine(700, ['Name', 'Amount']),
    makeLine(680, ['Alice', '100']),
    makeLine(660, ['Bob', '200']),
    makeLine(640, ['Carol', '300']),
  ];
  const tables = detectTables(lines);
  expect(tables.length > 0).toBe(true);
});

test('обычный текстовый абзац (без выровненных колонок) не детектируется как таблица', () => {
  const lines = [
    { y: 700, items: [{ str: 'This is a long paragraph of', x: 0, width: 200 }] },
    { y: 680, items: [{ str: 'regular prose text that should', x: 0, width: 210 }] },
    { y: 660, items: [{ str: 'not be mistaken for a table.', x: 0, width: 190 }] },
  ];
  const tables = detectTables(lines);
  expect(tables.length).toBe(0);
});

test('менее MIN_ROWS строк не формирует таблицу', () => {
  const lines = [
    makeLine(700, ['Name', 'Amount']),
    makeLine(680, ['Alice', '100']),
  ];
  const tables = detectTables(lines);
  expect(tables.length).toBe(0);
});

// Precise X control (makeLine's auto-increment is fragile to hand-verify for
// these) — same {y, items:[{str,x,width}]} shape detectTables expects.
function makeLineAt(y, cellsWithX) {
  return { y, items: cellsWithX.map(([str, x]) => ({ str, x, width: str.length * 6 })) };
}

// Real, confirmed case (Atlas_DR's md_corpus/003-multipage-ledger, a real
// debit/credit financial ledger): every data row is missing one of two
// mutually-exclusive numeric columns by design (a transaction is either a
// debit or a credit, never both), and the very first data row (an opening
// balance) has neither. The OLD _columnAlignScore
// (matched / Math.max(baseCols.length, lineCols.length)) scored the
// opening-balance row 3/5=0.6 -- below ALIGN_THRESHOLD -- collapsing the
// whole candidate to 1 row before it ever reached rows that WOULD have
// matched, so this real 16-row table went completely undetected in
// production. See _columnAlignScore's own comment for the fix.
test('a debit/credit-ledger shape (mutually exclusive sparse columns, one row missing both) is still detected as one table', () => {
  const lines = [
    makeLineAt(700, [['Date', 0], ['Description', 60], ['Debit', 200], ['Credit', 280], ['Balance', 360]]),
    makeLineAt(680, [['01', 0], ['Opening Balance', 60], ['1000.00', 360]]),               // neither debit nor credit
    makeLineAt(660, [['02', 0], ['Payment', 60], ['50.00', 200], ['950.00', 360]]),         // debit only
    makeLineAt(640, [['03', 0], ['Deposit', 60], ['200.00', 280], ['1150.00', 360]]),       // credit only
    makeLineAt(620, [['04', 0], ['Payment', 60], ['30.00', 200], ['1120.00', 360]]),        // debit only
  ];
  const tables = detectTables(lines);
  expect(tables.length).toBe(1);
  expect(tables[0].rows.length).toBe(5);
});

test('a genuinely unrelated line (matching only 1 of 4 base columns) is excluded, not absorbed — coverage floor still protects', () => {
  const lines = [
    makeLineAt(700, [['Name', 0], ['Role', 44], ['Score', 88], ['Year', 138]]),
    makeLineAt(680, [['Alice', 0], ['Eng', 44], ['92', 88], ['2024', 138]]),
    makeLineAt(660, [['Bob', 0], ['PM', 44], ['87', 88], ['2023', 138]]),
    makeLineAt(640, [['Carol', 0], ['QA', 44], ['81', 88], ['2022', 138]]),
    makeLineAt(620, [['Score', 88], ['Unrelated', 500]]), // only 1/4 base columns match (coverage 0.25) -- must end the table, not extend into it
  ];
  const tables = detectTables(lines);
  expect(tables.length).toBe(1);
  expect(tables[0].rows.length).toBe(4); // header + 3 real data rows only
});

// ── _p2eExtractPage: a right-aligned number column against the next column ──
// Round trip 2026-12-24 (a printed list of papers): "2018" ends 2 pt before
// "G. Saini" on every row; the column detector joined them, and the table,
// left with only names, was taken for prose and sent to the Text sheet.
console.log('\n_p2eExtractPage — right-aligned numbers glued to the next column:');

test('a year column printed against the names is cut off, and the table stays a table', () => {
  const names = [['G. Saini', 'P. Ashok', 'E. van Oort'], ['S. Anand', 'O. Ghalsasi', 'B. Zhang'], ['M.F. Milazzo', 'P. Bragatto', 'G. Ancione'],
    ['Y. Zheng', 'R. Tharma', 'A. Goel'], ['N. Wantia', 'S.J. Hatakeyama', 'D.W. Seal'], ['T. Gabor', 'L. Belzner', 'M. Kiermeier']];
  const years = ['2018', '2019', '2018', '2019', '2017', '2016'];
  // the printed positions (pt): a year 22.2 wide at 107.2, the names at 131.4, 211, 291
  const lines = names.map((row, r) => ({ y: 700 - r * 16, items: [{ str: years[r], x: 107.2, width: 22.2 },
    ...row.map((str, c) => ({ str, x: [131.4, 211, 291][c], width: str.length * 5 }))] }));
  const { tables } = _p2eExtractPage(lines, [], 1);
  expect(tables.length).toBe(1);
  expect(tables[0].rows.map(row => row.slice(0, 2))).toEqual(years.map((y, r) => [y, names[r][0]]));
});

test('prose lines starting with a number at different widths are not cut', () => {
  const lines = ['12 apples were sold at the market today', '7 pears went to the bakery down the road', '140 plums stayed in the cold store',
    '3 crates of figs were returned unopened', '95 lemons left with the morning lorry', '6 melons were kept back for Sunday']
    .map((text, r) => makeLineAt(700 - r * 16, [[text.split(' ')[0], 100], [text.split(' ').slice(1).join(' '), 100 + text.split(' ')[0].length * 6 + 2]]));
  const { tables } = _p2eExtractPage(lines, [], 1);
  expect(tables.length).toBe(0);
});

// ── Text tables matched by where their columns start (2026-12-25) ──
// A column's centre is the mean of every piece's left edge, second words
// included: a column of bank names moved 148–181 pt from page to page, and a
// 11 040-row list came back as 61 tables.
console.log('\n_p2eStitchTables / _p2eJoinColumnBands — columns by their edges:');
const textPage = (page, rows, centers, starts, ends) => ({ page, rows, colCenters: centers, colStarts: starts, colEnds: ends,
  rowBands: rows.map((_, r) => [780 - 14 * r, 770 - 14 * r]), confidence: 1, boldRows: new Set(),
  clearAbove: true, clearBelow: true, atTop: true, atBottom: true });
const yearRows = (n, from) => Array.from({ length: n }, (_, r) => [String(2017 + ((from + r) % 7)), `BPR NAME ${from + r}`, 'Provinsi Jawa Timur']);
test('pages whose name column centre moves 20 pt but starts at the same x are one table', () => {
  const out = _p2eStitchTables([textPage(1, yearRows(5, 0), [86, 150, 358], [75.2, 99.5, 357.8]),
    textPage(2, yearRows(5, 5), [86, 172, 358], [75.2, 99.5, 357.8])]);
  expect(out.length).toBe(1);
  expect(out[0].rows.length).toBe(10);
});
test('without the starts, a 20 pt move still keeps them apart', () => {
  const out = _p2eStitchTables([textPage(1, yearRows(5, 0), [86, 150, 358]), textPage(2, yearRows(5, 5), [86, 172, 358])]);
  expect(out.length).toBe(2);
});
// A sparse column empty on a page (2026-12-25: a "mort date" column of one
// 12-column sheet, mostly blank — 7, 8 or 9 columns from page to page).
const sparseRows = (n, from, cols) => Array.from({ length: n }, (_, r) => cols.map(c => `${c}${from + r}`));
test('a page a sparse column short goes on in the same table, that column empty', () => {
  const full = textPage(1, sparseRows(5, 0, ['A', 'B', 'C', 'D']), [100, 200, 300, 400], [90, 190, 290, 390], [110, 210, 310, 410]);
  const short = textPage(2, sparseRows(5, 5, ['A', 'B', 'D']), [100, 200, 400], [90, 190, 390], [110, 210, 410]);
  const out = _p2eStitchTables([full, short]);
  expect(out.length).toBe(1);
  expect(out[0].rows.length).toBe(10);
  expect(out[0].rows[5]).toEqual(['A5', 'B5', '', 'D5']);
});
test('a page with the sparse column after pages without it widens the earlier rows', () => {
  const short = textPage(1, sparseRows(5, 0, ['A', 'B', 'D']), [100, 200, 400], [90, 190, 390], [110, 210, 410]);
  const full = textPage(2, sparseRows(5, 5, ['A', 'B', 'C', 'D']), [100, 200, 300, 400], [90, 190, 290, 390], [110, 210, 310, 410]);
  const out = _p2eStitchTables([short, full]);
  expect(out.length).toBe(1);
  expect(out[0].rows[0]).toEqual(['A0', 'B0', '', 'D0']);
  expect(out[0].rows[5]).toEqual(['A5', 'B5', 'C5', 'D5']);
});
test('a page whose columns stand elsewhere is another table', () => {
  const a = textPage(1, sparseRows(5, 0, ['A', 'B', 'C', 'D']), [100, 200, 300, 400], [90, 190, 290, 390], [110, 210, 310, 410]);
  const b = textPage(2, sparseRows(5, 5, ['X', 'Y', 'Z']), [150, 250, 350], [140, 240, 340], [160, 260, 360]);
  expect(_p2eStitchTables([a, b]).length).toBe(2);
});
test('down, then over in equal runs: a heading page laid out like the band before still lands in its own band', () => {
  // 868 pages, 4 bands of 217 (2026-12-25): bands 2 and 3 both 10 numeric
  // columns, band 3's heading page laid out like band 2
  const K = 10;
  const a = Array.from({ length: K }, (_, k) => textPage(1 + k, yearRows(5, 5 * k), [86, 150, 358], [75.2, 99.5, 357.8]));
  const nums = (k, v) => Array.from({ length: 5 }, (_, r) => [`${9 + r}.${k}${v}`, `5.${r}${k}${v}`]);
  const b = Array.from({ length: K }, (_, k) => textPage(1 + K + k, nums(k, 1), [60, 130], [55.7, 126.1], [97.4, 145.6]));
  const c = Array.from({ length: K }, (_, k) => textPage(1 + 2 * K + k, nums(k, 2), [300, 380], [290.5, 366.8], [338.2, 386.3]));
  c[0] = { ...c[0], colCenters: [60, 130], colStarts: [55.7, 126.1], colEnds: [97.4, 145.6] };   // laid out like band 2
  const out = _p2eJoinColumnBands([...a, ...b, ...c]);
  expect(out.length).toBe(1);
  expect(out[0].rows.length).toBe(5 * K);
  expect(out[0].rows[0]).toEqual(['2017', 'BPR NAME 0', 'Provinsi Jawa Timur', '9.01', '5.001', '9.02', '5.002']);
});

// ── Column bands joined after their pages (2026-12-26) ──
// 811 × 7 then 811 × 9: one sheet, each band joined down its own pages, the
// bands never side by side.
console.log('\n_p2eJoinStitchedBands — bands of a long sheet side by side:');
const bandTable = (pages, cols, n, centers, dy = 0) => ({
  rows: Array.from({ length: n }, (_, r) => cols.map(c => `${c}${r}`)),
  rowPos: Array.from({ length: n }, (_, r) => ({ page: pages[Math.floor(r / 10)], top: 780 - 14 * (r % 10) + dy, bottom: 770 - 14 * (r % 10) + dy })),
  colCenters: centers, page: pages[pages.length - 1], sourcePages: pages, boldRows: new Set(), merges: [],
});
test('two bands of 20 rows, pages 1-2 and 3-4, rows at the same heights → one table of 5 columns', () => {
  const out = _p2eJoinStitchedBands([bandTable([1, 2], ['ID', 'A', 'B'], 20, [60, 160, 260]), bandTable([3, 4], ['C', 'D'], 20, [80, 220])]);
  expect(out.length).toBe(1);
  expect(out[0].rows[13]).toEqual(['ID13', 'A13', 'B13', 'C13', 'D13']);
});
test('the same columns on the next pages are one table going on, not a band — left apart here', () => {
  const out = _p2eJoinStitchedBands([bandTable([1, 2], ['ID', 'A'], 20, [60, 160]), bandTable([3, 4], ['ID', 'A'], 20, [60, 160])]);
  expect(out.length).toBe(2);
});
test('sheets of one template on their own pages (same heading, same row labels) stay apart', () => {
  const sheet = (pages, vals) => ({ ...bandTable(pages, ['N', 'Ct', 'DNA'], 20, [60, 160, 260]),
    rows: Array.from({ length: 20 }, (_, r) => (r === 0 ? ['Sample N', 'Ct', 'DNA'] : [String(r), `${vals}${r}`, `${vals}x${r}`])) });
  const out = _p2eJoinStitchedBands([sheet([1, 2], 'a'), { ...sheet([3, 4], 'b'), colCenters: [62, 175, 240] }]);
  expect(out.length).toBe(2);
});
test('two template sheets, each in a left and a right band (A-left, A-right, B-left, B-right) → two tables, not one of 14 columns', () => {
  const band = (pages, head, centers, v) => ({ ...bandTable(pages, head, 20, centers),
    rows: Array.from({ length: 20 }, (_, r) => (r === 0 ? head : head.map((_, c) => `${v}${c}-${r}`))) });
  const left = (p, v) => band(p, ['Sample', 'Ct', 'Ct2', 'Corr'], [60, 160, 260, 360], v);
  const right = (p, v) => band(p, ['log', 'copy', 'per'], [80, 200, 320], v);
  const out = _p2eJoinStitchedBands([left([1, 2], 'a'), right([3, 4], 'b'), left([5, 6], 'c'), right([7, 8], 'd')]);
  expect(out.length).toBe(2);
  expect(out[0].rows[0]).toEqual(['Sample', 'Ct', 'Ct2', 'Corr', 'log', 'copy', 'per']);
});
test('two short summaries of even rows, one page each, stand alike by chance → left apart', () => {
  const out = _p2eJoinStitchedBands([bandTable([7, 7], ['SumSq', 'DF', 'F'], 11, [60, 160, 260]), bandTable([8, 8], ['Group1', 'Group2'], 11, [80, 220])]);
  expect(out.length).toBe(2);
});
test('rows at other heights are no band of the same sheet', () => {
  const out = _p2eJoinStitchedBands([bandTable([1, 2], ['ID', 'A', 'B'], 20, [60, 160, 260]), bandTable([3, 4], ['C', 'D'], 20, [80, 220], 7)]);
  expect(out.length).toBe(2);
});

// ── _p2eExtractPage: ruled grids first ────────────────────
// Real case: a 41-page ruled attestation list where text-alignment column
// guessing got 574/842 records exact (spurious 9th column, wrapped names
// glued onto the previous record). With the drawn rules as cell
// boundaries: 842/842.
console.log('\n_p2eExtractPage — ruled grid:');

const GRID = { x: 0, y: 0, w: 300, h: 90, colXs: [0, 100, 200, 300], rowYs: [90, 60, 30, 0] };

test('a cell wrapped over two lines stays ONE cell in its own row, and an empty cell stays empty', () => {
  const lines = [
    makeLineAt(120, [['Report title', 0]]),                                // above the grid
    makeLineAt(75, [['No', 5], ['Name', 105], ['Group', 205]]),
    makeLineAt(50, [['1', 5], ['Long name', 105], ['89', 205]]),
    makeLineAt(40, [['continued', 105]]),                                  // wrap of row 1's Name
    makeLineAt(15, [['2', 5], ['90', 205]]),                               // Name cell empty
  ];
  const { tables, textRows } = _p2eExtractPage(lines, [GRID], 1);
  expect(tables.length).toBe(1);
  expect(tables[0].rows).toEqual([['No', 'Name', 'Group'], ['1', 'Long name\ncontinued', '89'], ['2', '', '90']]);
  expect(textRows.map(r => r.text)).toEqual(['Report title']);
});

test('two grids own only their cells and preserve notes at the same heights', () => {
  const left = { colXs: [40, 140, 240], rowYs: [90, 60, 30, 0] };
  const right = { colXs: [320, 420, 520], rowYs: [90, 60, 30, 0] };
  const lines = [
    makeLineAt(75, [['Item', 45], ['Qty', 145], ['Code', 325], ['Rate', 425]]),
    makeLineAt(50, [['Paper', 45], ['Memo', 245], ['A', 325], ['7', 425]]),
    makeLineAt(40, [['ream', 45], ['outside the right grid', 530]]),
    makeLineAt(15, [['Ink', 45], ['3', 145], ['B', 325], ['8', 425]]),
  ];
  const { tables, textRows } = _p2eExtractPage(lines, [left, right], 1);
  expect(tables.map(t => t.rows)).toEqual([
    [['Item', 'Qty'], ['Paper\nream', ''], ['Ink', '3']],
    [['Code', 'Rate'], ['A', '7'], ['B', '8']],
  ]);
  expect(textRows.map(row => row.text)).toEqual(['Memo', 'outside the right grid']);
});

test('a partial divider merges only the relevant row and preserves its left anchor', () => {
  const grid = { ...GRID, colDividers: [
    { x: 100, spans: [[0, 60]] }, { x: 200, spans: [[0, 90]] },
  ] };
  const lines = [
    makeLineAt(75, [['Item details', 105], ['Cost', 205]]),
    makeLineAt(45, [['Paper', 5], ['3', 105], ['12.5', 205]]),
    makeLineAt(15, [['Ink', 5], ['4', 105], ['8', 205]]),
  ];
  const [table] = _p2eExtractPage(lines, [grid], 1).tables;
  expect(table.rows[0]).toEqual(['Item details', '', 'Cost']);
  expect(table.merges).toEqual([{ row: 0, from: 0, to: 1 }]);
});

test('vertical cells move wrapped text to the top anchor and preserve blank rows', () => {
  const grid = { ...GRID, rowDividers: [
    { y: 60, spans: [[0, 300]] }, { y: 30, spans: [[100, 300]] },
  ] };
  const lines = [
    makeLineAt(75, [['Name', 5], ['Qty', 105], ['Cost', 205]]),
    makeLineAt(45, [['Long', 5], ['3', 105], ['12', 205]]),
    makeLineAt(15, [['name', 5], ['4', 105], ['8', 205]]),
  ];
  const table = _p2eExtractPage(lines, [grid], 1).tables[0];
  expect(table.rows).toEqual([['Name', 'Qty', 'Cost'], ['Long\nname', '3', '12'], ['', '4', '8']]);
  expect(table.merges).toEqual([{ row: 1, from: 0, to: 0, rowSpan: 2 }]);
  const blank = _p2eExtractPage(lines.slice(0, 2), [grid], 1).tables[0];
  expect(blank.rows.length).toBe(3);
  expect(blank.merges).toEqual(table.merges);
});

test('drawn separators preserve independent blank cells', () => {
  const grid = { ...GRID, rowDividers: [
    { y: 60, spans: [[0, 300]] }, { y: 30, spans: [[0, 300]] },
  ] };
  const lines = [
    makeLineAt(75, [['Name', 5], ['Qty', 105], ['Cost', 205]]),
    makeLineAt(45, [['Paper', 5], ['3', 105]]),
    makeLineAt(15, [['4', 105]]),
  ];
  const table = _p2eExtractPage(lines, [grid], 1).tables[0];
  expect(table.rows).toEqual([['Name', 'Qty', 'Cost'], ['Paper', '3', ''], ['', '4', '']]);
  expect(table.merges).toEqual([]);
});

test('a rectangular merge preserves text placed in its lower row', () => {
  const grid = { ...GRID,
    colDividers: [{ x: 100, spans: [[0, 30]] }, { x: 200, spans: [[0, 90]] }],
    rowDividers: [{ y: 60, spans: [[200, 300]] }, { y: 30, spans: [[0, 300]] }],
  };
  const lines = [
    makeLineAt(75, [['Cost', 205]]),
    makeLineAt(45, [['Combined', 105], ['12', 205]]),
    makeLineAt(15, [['Paper', 5], ['4', 105], ['8', 205]]),
  ];
  const table = _p2eExtractPage(lines, [grid], 1).tables[0];
  expect(table.rows).toEqual([['Combined', '', 'Cost'], ['', '', '12'], ['Paper', '4', '8']]);
  expect(table.merges).toEqual([{ row: 0, from: 0, to: 1, rowSpan: 2 }]);
});

test('a partial horizontal stroke prevents an ambiguous vertical merge', () => {
  const grid = { ...GRID, rowDividers: [
    { y: 60, spans: [[0, 300]] }, { y: 30, spans: [[20, 300]] },
  ] };
  const lines = [
    makeLineAt(75, [['Name', 5], ['Qty', 105]]),
    makeLineAt(45, [['Paper', 5], ['3', 105]]),
    makeLineAt(15, [['4', 105]]),
  ];
  expect(_p2eExtractPage(lines, [grid], 1).tables[0].merges).toEqual([]);
});

test('a lone ruled box with one line of text is not a table — its text goes to the Text sheet', () => {
  const box = { x: 0, y: 0, w: 300, h: 30, colXs: [0, 300], rowYs: [30, 0] };
  const { tables, textRows } = _p2eExtractPage([makeLineAt(15, [['Signature:', 5]])], [box], 1);
  expect(tables.length).toBe(0);
  expect(textRows.map(r => r.text)).toEqual(['Signature:']);
});

test('lines outside every grid still go through the text-alignment detector', () => {
  const lines = [
    makeLineAt(700, [['Name', 0], ['Role', 44], ['Score', 88]]),
    makeLineAt(680, [['Alice', 0], ['Eng', 44], ['92', 88]]),
    makeLineAt(660, [['Bob', 0], ['PM', 44], ['87', 88]]),
  ];
  const { tables } = _p2eExtractPage(lines, [GRID], 1);
  expect(tables.length).toBe(1);
  expect(tables[0].rows.length).toBe(3);
  expect(tables[0].colXs).toBe(undefined);
});

test('justified prose set word by word is not a table, though its words line up (Korean Wikipedia, 2026-10-06)', () => {
  const words = ['포스트스크립트는', '원래', '인쇄', '작업을', '출력', '장치로', '단방향', '선형', '전송하는', '매우',
    '다른', '유스', '케이스를', '위해', '설계되었으며'];
  const lines = [700, 685, 670, 655].map((y, r) => makeLineAt(y, words.slice(r, r + 10).map((w, k) => [w, k * 50])));
  const { tables, textRows } = _p2eExtractPage(lines, [], 1);
  expect(tables.length).toBe(0);
  expect(textRows.length).toBe(4);
});

test('a wrapped row\'s bold total is still bold: bold rows follow the rows, not the line count', () => {
  const B = (y, cells) => ({ y, items: cells.map(([str, x]) => ({ str, x, width: str.length * 6, fontSize: 11, bold: true })) });
  const lines = [
    makeLineAt(700, [['Paper', 0], ['12', 100], ['222.00', 150]]),
    makeLineAt(680, [['Ink', 0], ['10', 100], ['1,450.00', 150]]),
    { y: 663, items: [{ str: 'Large envelopes', x: 0, width: 90, fontSize: 11 }] },
    makeLineAt(656, [['100', 100], ['85.00', 150]]),
    { y: 649, items: [{ str: 'with a strip', x: 0, width: 70, fontSize: 11 }] },
    B(628, [['Total', 0], ['1,757.00', 150]]),
  ];
  const { tables } = _p2eExtractPage(lines, [], 1);
  expect(tables.length).toBe(1);
  expect(tables[0].rows.length).toBe(4);
  expect([...tables[0].boldRows]).toEqual([3]);
});

test('sparse right-aligned ledger preserves all columns and opening balance', () => {
  const lines = [{"y": 325.02734, "items": [{"str": "Date", "x": 33, "y": 325.02734, "width": 15.663719999999994, "fontSize": 8, "bold": false}, {"str": "Description", "x": 77, "y": 325.02734, "width": 39.27160000000001, "fontSize": 8, "bold": false}, {"str": "Withdrawals ($)", "x": 316.8877, "y": 325.02734, "width": 54.16670999999999, "fontSize": 8, "bold": false}, {"str": "Deposits ($)", "x": 419.58301, "y": 325.02734, "width": 41.455789999999936, "fontSize": 8, "bold": false}, {"str": "Balance ($)", "x": 543.63184, "y": 325.02734, "width": 38.399290000000065, "fontSize": 8, "bold": false}]}, {"y": 311.02734, "items": [{"str": "Opening balance", "x": 77.00001, "y": 311.02734, "width": 64.41231999999998, "fontSize": 9, "bold": false}, {"str": "4,247.14", "x": 546.63968, "y": 311.02734, "width": 35.361000000000004, "fontSize": 9, "bold": false}]}, {"y": 297.02734, "items": [{"str": "15 Mar", "x": 32.99995999999999, "y": 297.02729999999997, "width": 26.936840000000014, "fontSize": 9, "bold": false}, {"str": "Transfer", "x": 77.00977, "y": 297.02734, "width": 30.770479999999985, "fontSize": 9, "bold": false}, {"str": "85.00", "x": 438.30175, "y": 297.02734, "width": 22.698, "fontSize": 9, "bold": false}]}, {"y": 283.02734, "items": [{"str": "Interest paid", "x": 77.00109, "y": 283.02734, "width": 48.256889999999984, "fontSize": 9, "bold": false}, {"str": ".15", "x": 448.38192, "y": 283.02734, "width": 12.618000000000002, "fontSize": 9, "bold": false}]}, {"y": 269.02734, "items": [{"str": "ATM withdrawal", "x": 77, "y": 269.02734, "width": 60.11037999999998, "fontSize": 9, "bold": false}, {"str": "100.00", "x": 343.26160000000004, "y": 269.02734, "width": 27.738000000000003, "fontSize": 9, "bold": false}]}, {"y": 255.02734, "items": [{"str": "Interac purchase -1361 - Nasr Foods Inc.", "x": 77.00109, "y": 255.02734, "width": 153.08728000000002, "fontSize": 9, "bold": false}, {"str": "47.82", "x": 348.30174999999997, "y": 255.02734, "width": 22.698, "fontSize": 9, "bold": false}, {"str": "4,184.47", "x": 546.63964, "y": 255.02734, "width": 35.361000000000004, "fontSize": 9, "bold": false}]}, {"y": 241.02734, "items": [{"str": "17 Mar", "x": 33.00882, "y": 241.02734, "width": 26.936770000000003, "fontSize": 9, "bold": false}, {"str": "Overdraft interest", "x": 77.01855, "y": 241.02734, "width": 67.20206, "fontSize": 9, "bold": false}, {"str": "0.93", "x": 353.34182, "y": 241.02734, "width": 17.658, "fontSize": 9, "bold": false}, {"str": "4,183.54", "x": 546.63964, "y": 241.02734, "width": 35.361000000000004, "fontSize": 9, "bold": false}]}, {"y": 227.02734, "items": [{"str": "18 Mar", "x": 33.00882, "y": 227.02734, "width": 26.936770000000003, "fontSize": 9, "bold": false}, {"str": "Cheque #30", "x": 76.99987, "y": 227.02734, "width": 46.22400000000001, "fontSize": 9, "bold": false}, {"str": "40.00", "x": 348.30188, "y": 227.02734, "width": 22.698, "fontSize": 9, "bold": false}]}, {"y": 213.02734, "items": [{"str": "Cheque #31", "x": 77.00001, "y": 213.02734, "width": 46.22400000000001, "fontSize": 9, "bold": false}, {"str": "148.11", "x": 343.26175, "y": 213.02734, "width": 27.738000000000003, "fontSize": 9, "bold": false}, {"str": "3,995.43", "x": 546.63964, "y": 213.02734, "width": 35.361000000000004, "fontSize": 9, "bold": false}]}, {"y": 199.02734, "items": [{"str": "19 Mar", "x": 33.00882, "y": 199.02734, "width": 26.936770000000003, "fontSize": 9, "bold": false}, {"str": "ATM withdrawal", "x": 77.01855, "y": 199.02734, "width": 60.110379999999985, "fontSize": 9, "bold": false}, {"str": "60.00", "x": 348.30179, "y": 199.02734, "width": 22.698, "fontSize": 9, "bold": false}, {"str": "3,935.43", "x": 546.63964, "y": 199.02734, "width": 35.361000000000004, "fontSize": 9, "bold": false}]}, {"y": 185.02734, "items": [{"str": "22 Mar", "x": 32.999919999999975, "y": 185.0273, "width": 26.936880000000023, "fontSize": 9, "bold": false}, {"str": "ATM withdrawal", "x": 77.00977, "y": 185.02734, "width": 60.10987999999999, "fontSize": 9, "bold": false}, {"str": "20.00", "x": 348.30277, "y": 185.02734, "width": 22.698, "fontSize": 9, "bold": false}]}, {"y": 171.02734, "items": [{"str": "Interac purchase - 1361 - The Bay", "x": 77.00109, "y": 171.02734, "width": 126.78973, "fontSize": 9, "bold": false}, {"str": "125.13", "x": 343.2627, "y": 171.02734, "width": 27.738000000000003, "fontSize": 9, "bold": false}]}, {"y": 157.02734, "items": [{"str": "Interac purchase - 1361 - Highland Farms", "x": 77.00109, "y": 157.02734, "width": 156.55251000000004, "fontSize": 9, "bold": false}, {"str": "6.94", "x": 353.34182, "y": 157.02734, "width": 17.658, "fontSize": 9, "bold": false}, {"str": "3,783.36", "x": 546.63964, "y": 157.02734, "width": 35.361000000000004, "fontSize": 9, "bold": false}]}];
  const { tables } = _p2eExtractPage(lines, [], 1);
  expect(tables.length).toBe(1);
  expect(tables[0].rows.length).toBe(13);
  expect(tables[0].rows[0]).toEqual(['Date', 'Description', 'Withdrawals ($)', 'Deposits ($)', 'Balance ($)']);
  expect(tables[0].rows[1]).toEqual(['', 'Opening balance', '', '', '4,247.14']);
  expect(tables[0].rows[3]).toEqual(['', 'Interest paid', '', '.15', '']);
  expect(tables[0].rows[12]).toEqual(['', 'Interac purchase - 1361 - Highland Farms', '6.94', '', '3,783.36']);
  // the workbook keeps tables at confidence >= 0.85 — a lower one went to the Text sheet
  expect(tables[0].confidence >= 0.85).toBe(true);
});

test('fractions without a leading zero remain usable numbers', () => {
  expect(_p2eCellValue('.15')).toEqual({ value: 0.15 });
  expect(_p2eCellValue('-,15')).toEqual({ value: -0.15 });
});

// ── A spreadsheet printed to PDF (2026-11-25) ─────────────────
// Real geometry (LibreOffice 26.2, A4, 6 columns of width 14): heading
// labels sit at each cell's LEFT edge, numbers at its RIGHT edge, so "Date"
// starts 2 pt after the ID numbers end. The heading went to the Text sheet
// on every page, and a reprinted heading or a "Sheet1" / "Page 2 of 7" line
// above the table blocked the page-break join: 7 sheets for one table.
console.log('\n_p2eExtractPage + _p2eStitchTables — a printed spreadsheet:');
const SHEET_VIEW = [0, 0, 595, 842];
const at = (y, cells) => ({ y, items: cells.map(([str, x, right]) => ({ str, x, width: right - x, fontSize: 10 })) });
test('a page footer aligned to the columns is kept as text outside the table', () => {
  const cols = (y, a, b, c) => at(y, [[a, 35, 65], [b, 135, 170], [c, 240, 265]]);
  const lines = [
    at(160, [['ID', 35, 45], ['Item', 135, 155], ['Total', 240, 274]]),
    cols(140, '1201', 'Cable', '48'),
    cols(120, '1202', 'Case', '57'),
    cols(100, '1203', 'Adapter', '60'),
    cols(32, 'Page', '1 of', '12'),
  ];
  const { tables, textRows } = _p2eExtractPage(lines, [], 1, SHEET_VIEW);
  expect(tables.length).toBe(1);
  expect(tables[0].rows.length).toBe(4);
  expect(tables[0].rows[3]).toEqual(['1203', 'Adapter', '60']);
  expect(textRows).toEqual([{ page: 1, text: 'Page 1 of 12' }]);
});
const SHEET_HEAD = y => at(y, [['ID', 55, 66.6], ['Date', 132.7, 156.2], ['Category', 210.4, 255.3], ['Amount', 288.1, 328.5], ['Qty', 365.8, 383.3], ['Rate', 443.5, 466.5]]);
const SHEET_ROWS = (y0, n, first) => Array.from({ length: n }, (_, k) => at(y0 - 15 * k, [
  [String(first + k), 108.4, 130.6], [`2025-02-${String(10 + k).padStart(2, '0')}`, 157, 208.3], [k % 2 ? 'Food' : 'Software', 210.4, 250.4],
  [`${9000 + k}.98`, 327.5, 363.7], [String(400 + k), 424.7, 441.4], [`0.${600 + k}`, 494.1, 519.1]]));
test('the heading row of a printed spreadsheet is the table\'s first row, not a Text-sheet line', () => {
  const { tables, textRows } = _p2eExtractPage([SHEET_HEAD(769), ...SHEET_ROWS(754, 4, 1000)], [], 1, SHEET_VIEW);
  expect(tables.length).toBe(1);
  expect(tables[0].rows[0]).toEqual(['ID', 'Date', 'Category', 'Amount', 'Qty', 'Rate']);
  expect(tables[0].rows.length).toBe(5);
  expect(textRows.length).toBe(0);
});
// Small print, real geometry (2026-12-02; LibreOffice, fit to width, read at
// 10 pt): a word wider than its column runs on under the next label
// ("Hardware" past "Ink 3"), and a 6-character column of right-aligned
// percentages ends 2 pt before the next column's text ("24%" | "Office").
const rows3 = (y0, rows) => rows.flatMap((cells, k) => [0, 1].map(rep => at(y0 - 13.5 * (k + 3 * rep), cells)));
test('a word running on under the next column\'s label leaves that label in its own column ("Desk 2" | "Ink 3")', () => {
  const lines = [at(1332.2, [['ID', 42.8, 53.3], ['Hardware 1', 138.4, 192.9], ['Desk 2', 198.8, 229.8], ['Ink 3', 239, 262.6], ['Review 4', 374.9, 416.7]]),
    ...rows3(1318.8, [[['10000', 111.2, 136.5], ['Food', 138.4, 158.8], ['Lamp', 198.8, 221], ['Ink', 239, 251.3], ['366', 404, 416.7]],
      [['10001', 111.2, 136.5], ['Hardware', 138.4, 178.5], ['Hardware', 198.8, 238.9], ['Hardware', 239, 279.2], ['698', 404, 416.7]],
      [['10002', 111.2, 136.5], ['Hardware', 138.4, 178.5], ['Office', 198.8, 222.7], ['Ink', 239, 251.3], ['726', 404, 416.7]]])];
  const [table] = _p2eExtractPage(lines, [], 1, [0, 0, 1960, 1386]).tables;
  expect(table.rows[0]).toEqual(['ID', 'Hardware 1', 'Desk 2', 'Ink 3', 'Review 4']);
  expect(table.rows[1]).toEqual(['10000', 'Food', 'Lamp', 'Ink', '366']);
});
test('two columns read as one are cut at the second label: "24%" | "Office", each under its own heading', () => {
  const lines = [at(1895.9, [['ID', 45.9, 56.4], ['Audit 2', 200.7, 234.1], ['West 4', 350.5, 381.8], ['Cable 5', 475.4, 508.9], ['South 6', 520.3, 554.9], ['East 7', 615.2, 642.7]]),
    ...rows3(1882.6, [[['10000', 113.6, 138.9], ['23.04.2025', 243.2, 288.7], ['3,893.37', 438.1, 473.5], ['24%', 501.2, 518.5], ['Office', 520.3, 544.2], ['187', 625, 642.7]],
      [['10001', 113.6, 138.9], ['20.04.2025', 243.2, 288.7], ['(1,994.30)', 432.1, 473.5], ['98%', 501.2, 518.5], ['Ink', 520.3, 532.6], ['850', 625, 642.7]],
      [['10002', 113.6, 138.9], ['15.01.2024', 243.2, 288.7], ['4,681.80', 438.1, 473.5], ['80%', 501.2, 518.5], ['Lamp', 520.3, 542.6], ['628', 625, 642.7]]])];
  const [table] = _p2eExtractPage(lines, [], 1, [0, 0, 1960, 2000]).tables;
  expect(table.rows[0]).toEqual(['ID', 'Audit 2', 'West 4', 'Cable 5', 'South 6', 'East 7']);
  expect(table.rows[1]).toEqual(['10000', '23.04.2025', '3,893.37', '24%', 'Office', '187']);
});
test('a cut made under the heading on page 1 is made again on page 2, which has no heading: one table, columns in place', () => {
  const head = at(1895.9, [['ID', 45.9, 56.4], ['Audit 2', 200.7, 234.1], ['West 4', 350.5, 381.8], ['Cable 5', 475.4, 508.9], ['South 6', 520.3, 554.9], ['East 7', 615.2, 642.7]]);
  const data = (y0, first) => rows3(y0, [0, 1, 2].map(k => [[String(first + k), 113.6, 138.9], ['23.04.2025', 243.2, 288.7], ['3,893.37', 438.1, 473.5],
    [`${20 + k}%`, 501.2, 518.5], [['Office', 'Ink', 'Lamp'][k], 520.3, 540], [String(100 + k), 625, 642.7]]));
  const learned = [];
  const out = _p2eStitchTables([
    ..._p2eExtractPage([head, ...data(1882.6, 10000)], [], 1, [0, 1800, 1960, 1910], 1, learned).tables,
    ..._p2eExtractPage(data(1895.9, 10006), [], 2, [0, 1800, 1960, 1910], 1, learned).tables,
  ]);
  expect(out.length).toBe(1);
  expect(out[0].rows[0]).toEqual(['ID', 'Audit 2', 'West 4', 'Cable 5', 'South 6', 'East 7']);
  expect(out[0].rows[out[0].rows.length - 1]).toEqual(['10008', '23.04.2025', '3,893.37', '22%', 'Lamp', '102']);
});
test('no cut when the second label has data in under half the rows: "Cable 5 South 6" stays one column', () => {
  const lines = [at(1895.9, [['ID', 45.9, 56.4], ['Audit 2', 200.7, 234.1], ['West 4', 350.5, 381.8], ['Cable 5', 475.4, 508.9], ['South 6', 520.3, 554.9], ['East 7', 615.2, 642.7]]),
    ...rows3(1882.6, [[['10000', 113.6, 138.9], ['23.04.2025', 243.2, 288.7], ['3,893.37', 438.1, 473.5], ['24%', 501.2, 518.5], ['Office', 520.3, 544.2], ['187', 625, 642.7]],
      [['10001', 113.6, 138.9], ['20.04.2025', 243.2, 288.7], ['(1,994.30)', 432.1, 473.5], ['98%', 501.2, 518.5], ['850', 625, 642.7]],
      [['10002', 113.6, 138.9], ['15.01.2024', 243.2, 288.7], ['4,681.80', 438.1, 473.5], ['80%', 501.2, 518.5], ['628', 625, 642.7]]])];
  const [table] = _p2eExtractPage(lines, [], 1, [0, 0, 1960, 2000]).tables;
  expect(table.rows[0].length).toBe(5);
  expect(table.rows[1][3]).toBe('24% Office');
});
test('a heading reprinted on every page: one table, the heading once', () => {
  const out = _p2eStitchTables([
    ..._p2eExtractPage([SHEET_HEAD(769), ...SHEET_ROWS(754, 48, 1000)], [], 1, SHEET_VIEW).tables,
    ..._p2eExtractPage([SHEET_HEAD(769), ...SHEET_ROWS(754, 10, 1048)], [], 2, SHEET_VIEW).tables,
  ]);
  expect(out.length).toBe(1);
  expect(out[0].rows.length).toBe(59);
  expect(out[0].rows[0][0]).toBe('ID');
  expect(out[0].rows[49][0]).toBe('1048');
});
test('a running header ("Sheet1") and footer ("Page N of 2") on every page don\'t split the table', () => {
  const page = (n, first, count) => _p2eExtractPage([at(805, [['Sheet1', 280, 310]]), ...(n === 1 ? [SHEET_HEAD(769)] : []),
    ...SHEET_ROWS(n === 1 ? 754 : 769, count, first), at(30, [[`Page ${n} of 2`, 270, 325]])], [], n, SHEET_VIEW).tables;
  const out = _p2eStitchTables([...page(1, 1000, 48), ...page(2, 1048, 10)]);
  expect(out.length).toBe(1);
  expect(out[0].rows.length).toBe(59);
});
test('a title line above a table is not taken for its heading', () => {
  const { tables, textRows } = _p2eExtractPage([at(790, [['Quarterly', 55, 100], ['report', 104, 135]]), ...SHEET_ROWS(754, 4, 1000)], [], 1, SHEET_VIEW);
  expect(tables[0].rows[0][0]).toBe('1000');
  expect(textRows.length).toBe(1);
});
test('a line that is only on the next page still keeps the tables apart', () => {
  const out = _p2eStitchTables([
    ..._p2eExtractPage([SHEET_HEAD(769), ...SHEET_ROWS(754, 48, 1000)], [], 1, SHEET_VIEW).tables,
    ..._p2eExtractPage([at(805, [['Expenses', 55, 100]]), SHEET_HEAD(769), ...SHEET_ROWS(754, 10, 1048)], [], 2, SHEET_VIEW).tables,
  ]);
  expect(out.length).toBe(2);
});

// Two-row heading (2026-11-26): the group row above the heading ("Group A"
// over Date–Category, "Group B" over Amount–Rate, each from its first
// column's left) went to the Text sheet.
const GROUPS = y => at(y, [['Group A', 132.7, 170.2], ['Group B', 288.1, 325.6]]);
test('a two-row heading: the group row is kept above the heading, each label over its first column', () => {
  const { tables, textRows } = _p2eExtractPage([GROUPS(784), SHEET_HEAD(769), ...SHEET_ROWS(754, 4, 1000)], [], 1, SHEET_VIEW);
  expect(tables[0].groupRow).toEqual(['', 'Group A', '', 'Group B', '', '']);
  expect(tables[0].rows[0][0]).toBe('ID');
  expect(textRows.length).toBe(0);
  const [out] = _p2eWithGroupRows(tables);
  expect(out.rows.slice(0, 2).map(r => r[1])).toEqual(['Group A', 'Date']);
  expect(out.headerRows).toBe(2);
});
test('a group label printed as two words still starts at its column', () => {
  const split = at(784, [['Group', 132.7, 160], ['A', 162.5, 170.2], ['Group', 288.1, 316], ['B', 318.5, 325.6]]);
  expect(_p2eExtractPage([split, SHEET_HEAD(769), ...SHEET_ROWS(754, 4, 1000)], [], 1, SHEET_VIEW).tables[0].groupRow)
    .toEqual(['', 'Group A', '', 'Group B', '', '']);
});
test('not a group row: a title over the first column, a centred running header, a line of numbers', () => {
  for (const line of [at(784, [['Expenses', 55, 100]]), at(784, [['Sheet1', 280, 310]]), at(784, [['2024', 132.7, 150], ['2025', 288.1, 306]])]) {
    const { tables, textRows } = _p2eExtractPage([line, SHEET_HEAD(769), ...SHEET_ROWS(754, 4, 1000)], [], 1, SHEET_VIEW);
    expect(tables[0].groupRow).toBe(undefined);
    expect(textRows.length).toBe(1);
  }
});
test('a group line far above the heading stays text', () => {
  const { tables } = _p2eExtractPage([GROUPS(810), SHEET_HEAD(769), ...SHEET_ROWS(754, 4, 1000)], [], 1, SHEET_VIEW);
  expect(tables[0].groupRow).toBe(undefined);
});
test('a two-row heading reprinted on every page: one table, both heading rows once', () => {
  const page = (n, first, count) => _p2eExtractPage([GROUPS(784), SHEET_HEAD(769), ...SHEET_ROWS(754, count, first)], [], n, SHEET_VIEW).tables;
  const out = _p2eWithGroupRows(_p2eStitchTables([...page(1, 1000, 48), ...page(2, 1048, 10)]));
  expect(out.length).toBe(1);
  expect(out[0].rows.length).toBe(60);
  expect(out[0].rows[1][0]).toBe('ID');
  expect(out[0].rows[50][0]).toBe('1048');
});
test('group rows shift the table\'s bold rows, styles, heights and merges by one', () => {
  const [out] = _p2eWithGroupRows([{ rows: [['H'], ['1']], groupRow: ['G'], boldRows: new Set([0]),
    cellStyles: [[{ font: {} }], []], rowHeights: [12, 13], merges: [{ row: 1, from: 0, to: 0 }] }]);
  expect([...out.boldRows]).toEqual([0, 1]);
  expect(out.cellStyles.length).toBe(3);
  expect(out.rowHeights).toEqual([null, 12, 13]);
  expect(out.merges[0].row).toBe(2);
  expect('groupRow' in out).toBe(false);
});
test('the workbook freezes and filters below both heading rows, and keeps them as text', () => {
  const sheets = [];
  window.ExcelJS = { Workbook: class {
    addWorksheet(name) {
      const rows = [];
      const row = r => (rows[r - 1] ??= { values: null, cells: {}, getCell(c) { return (this.cells[c] ??= {}); } });
      const sheet = { name, rows, columns: [], addRow(values) { const r = row(rows.length + 1); r.values = values; return r; },
        getRow: row, getColumn: () => ({}), getCell: (r, c) => row(r).getCell(c), mergeCellsWithoutStyle() {} };
      sheets.push(sheet);
      return sheet;
    }
  } };
  try {
    _p2eBuildWorkbook([{ rows: [['', 'Group A'], ['ID', 'Amount'], ['1', '2.50']], headerRows: 2, confidence: 0.9, boldRows: new Set() }], [], 'auto');
  } finally { delete window.ExcelJS; }
  const [sheet] = sheets;
  expect(sheet.views).toEqual([{ state: 'frozen', ySplit: 2 }]);
  expect(sheet.autoFilter.from.row).toBe(2);
  expect(sheet.rows[1].values).toEqual(['ID', 'Amount']);
  expect(sheet.rows[2].values).toEqual([1, 2.5]);
  expect(sheet.rows.slice(0, 2).map(r => r.font?.bold)).toEqual([true, true]);
});

// ── A wide spreadsheet printed "down, then over" or "over, then down" ──
// (2026-11-25) Columns that don't fit the page width print on later pages, the
// same rows at the same heights. 14 columns came back as 4 sheets of 6, 6, 2.
console.log('\n_p2eJoinColumnBands — a wide printed spreadsheet:');
const band = (page, cols, first, n, head) => {
  const rows = [], rowBands = [];
  if (head) { rows.push(cols.map(c => `${c}`)); rowBands.push([780, 768]); }
  for (let k = 0; k < n; k++) { rows.push(cols.map(c => (c === 'ID' ? String(first + k) : `${c}${first + k}`))); rowBands.push([766 - 15 * k, 754 - 15 * k]); }
  const colXs = cols.map((_, i) => 50 + i * 80).concat(50 + cols.length * 80);
  return { page, rows, rowBands, colXs, confidence: 1, boldRows: new Set(head ? [0] : []), clearAbove: true, clearBelow: true, atTop: true, atBottom: n === 45 };
};
test('down, then over: pages 1–2 columns A–C, pages 3–4 columns D–E → one table of 5 columns', () => {
  const out = _p2eStitchTables(_p2eJoinColumnBands([
    band(1, ['ID', 'A', 'B'], 1000, 45, true), band(2, ['ID', 'A', 'B'], 1045, 10, false),
    band(3, ['D', 'E'], 1000, 45, true), band(4, ['D', 'E'], 1045, 10, false),
  ]));
  expect(out.length).toBe(1);
  expect(out[0].sourcePages).toEqual([1, 2, 3, 4]);
  expect(out[0].rows.length).toBe(56);
  expect(out[0].rows[0]).toEqual(['ID', 'A', 'B', 'D', 'E']);
  expect(out[0].rows[55]).toEqual(['1054', 'A1054', 'B1054', 'D1054', 'E1054']);
});
test('over, then down: the same table in the other page order → the same result', () => {
  const out = _p2eStitchTables(_p2eJoinColumnBands([
    band(1, ['ID', 'A', 'B'], 1000, 45, true), band(2, ['D', 'E'], 1000, 45, true),
    band(3, ['ID', 'A', 'B'], 1045, 10, false), band(4, ['D', 'E'], 1045, 10, false),
  ]));
  expect(out.length).toBe(1);
  expect(out[0].rows[0]).toEqual(['ID', 'A', 'B', 'D', 'E']);
  expect(out[0].rows[55][4]).toBe('E1054');
});
test('a repeated first column (print titles: ID on every page) is kept once', () => {
  const out = _p2eStitchTables(_p2eJoinColumnBands([
    band(1, ['ID', 'A'], 1000, 45, true), band(2, ['ID', 'D'], 1000, 45, true),
  ]));
  expect(out[0].rows[0]).toEqual(['ID', 'A', 'D']);
  expect(out[0].rows[45]).toEqual(['1044', 'A1044', 'D1044']);
});
test('a wide sheet skips the repeated heading only when all bands repeat it', () => {
  const parts = [
    band(1, ['ID', 'A'], 1000, 5, true), band(2, ['B', 'C'], 1000, 5, true),
    band(3, ['ID', 'A'], 1005, 5, true), band(4, ['B', 'C'], 1005, 5, true),
  ];
  const [joined] = _p2eJoinColumnBands(parts);
  expect(joined.rows.length).toBe(11);
  expect(joined.rows[6]).toEqual(['1005', 'A1005', 'B1005', 'C1005']);
  parts[3].rows[0] = ['73', '92'];
  parts[3].boldRows.clear();
  expect(_p2eJoinColumnBands(parts).flatMap(t => t.rows).some(row => row.includes('73') && row.includes('92'))).toBe(true);
});
test('a repeated group heading can be blank over one column band', () => {
  const a = (page, first) => band(page, ['Group A', 'Group B'], first, 5, true);
  const b = (page, first) => band(page, ['', '', ''], first, 5, true);
  const out = _p2eJoinColumnBands([a(1, 1000), b(2, 1000), a(3, 1005), b(4, 1005)]);
  expect(out.length).toBe(1);
  expect(out[0].rows.length).toBe(11);
  expect(out[0].rows[6]).toEqual(['Group A1005', 'Group B1005', '1005', '1005', '1005']);
});
test('two different tables on two pages that don\'t share their rows are left apart', () => {
  const a = band(1, ['ID', 'A', 'B'], 1000, 45, true), b = band(2, ['X', 'Y'], 1, 30, true);
  expect(_p2eJoinColumnBands([a, b]).length).toBe(2);
});
test('bands of different lengths are left apart', () => {
  const parts = [band(1, ['ID', 'A'], 1000, 45, true), band(2, ['ID', 'A'], 1045, 10, false), band(3, ['D'], 1000, 45, true)];
  expect(_p2eJoinColumnBands(parts).length).toBe(3);
});

// ── Bands whose later columns stand alone on their pages (2026-12-24) ──
// A council's payment list printed by LibreOffice "down, then over": Date |
// Amount on the first band's pages, Supplier Name alone on the next band's —
// no table there, only lines at the same heights (`spares`).
console.log('\n_p2eJoinStrips — later bands with one text column:');
const spareOf = (page, cells, n, head, skip = new Set()) => {
  const rows = [], rowBands = [];
  if (head) { rows.push([head]); rowBands.push([780, 768]); }
  for (let k = 0; k < n; k++) { if (skip.has(k)) continue; rows.push(cells.map(c => `${c}${k}`)); rowBands.push([766 - 15 * k, 754 - 15 * k]); }
  return { page, spare: true, rows, rowBands, boldRows: new Set() };
};
test('down, then over: Date | Amount on pages 1–2, Supplier alone on pages 3–4 → one table of 3 columns', () => {
  const used = new Set();
  const out = _p2eStitchTables(_p2eJoinStrips(_p2eJoinColumnBands([band(1, ['Date', 'Amount'], 0, 45, true), band(2, ['Date', 'Amount'], 45, 10, false)]),
    [spareOf(3, ['Supplier '], 45, 'Supplier'), spareOf(4, ['Supplier '], 10, null)], used));
  expect(out.length).toBe(1);
  expect(out[0].rows.length).toBe(56);
  expect(out[0].rows[0]).toEqual(['Date', 'Amount', 'Supplier']);
  expect(out[0].rows[1]).toEqual(['Date0', 'Amount0', 'Supplier 0']);
  expect([...used]).toEqual([3, 4]);
});
test('a sparse text column leaves its empty rows empty', () => {
  const out = _p2eJoinStrips([band(1, ['ID', 'A'], 0, 6, true)], [spareOf(2, ['Note '], 6, 'Note', new Set([1, 4]))]);
  expect(out.length).toBe(1);
  expect(out[0].rows[2]).toEqual(['1', 'A1', '']);
  expect(out[0].rows[3]).toEqual(['2', 'A2', 'Note 2']);
});
test('a band page cut in two by a tall row is one part', () => {
  const a = band(2, ['ID', 'A'], 0, 6, false);
  const top = { ...a, rows: a.rows.slice(0, 3), rowBands: a.rowBands.slice(0, 3), top: 770 };
  const bottom = { ...a, rows: a.rows.slice(3), rowBands: a.rowBands.slice(3), top: 700 };
  const out = _p2eJoinStrips([{ ...band(1, ['ID', 'A'], 0, 6, true), top: 790 }, top, bottom],
    [spareOf(3, ['N '], 6, 'N'), spareOf(4, ['N '], 6, null)]);
  expect(out.length).toBe(1);
  expect(out[0].rows.length).toBe(13);
  expect(out[0].rows[12]).toEqual(['5', 'A5', 'N 5']);
});
test('a text column first: titles alone on pages 1–2, Year | Author on pages 3–4 → one table of 3 columns', () => {
  // Round trip 2026-12-24: a list of papers (and a list of links, of article
  // titles) whose long first column took a band of pages of its own.
  const used = new Set();
  const out = _p2eStitchTables(_p2eJoinStrips([band(3, ['Year', 'Author'], 0, 45, true), band(4, ['Year', 'Author'], 45, 10, false)],
    [spareOf(1, ['Title '], 45, 'Title'), spareOf(2, ['Title '], 10, null)], used));
  expect(out.length).toBe(1);
  expect(out[0].rows.length).toBe(56);
  expect(out[0].rows[0]).toEqual(['Title', 'Year', 'Author']);
  expect(out[0].rows[1]).toEqual(['Title 0', 'Year0', 'Author0']);
  expect([...used]).toEqual([1, 2]);
});
test('one later page that does not line up leaves its columns empty, the rest still joined', () => {
  // 11 bands of 7 pages (2026-12-24): one page of a band came out as two
  // tables of other widths; the other 76 pages lined up.
  const used = new Set();
  const odd = { ...band(4, ['Z'], 0, 3, false), rowBands: [[300, 290], [280, 270], [260, 250]] };
  const out = _p2eJoinStrips([band(1, ['ID', 'A'], 0, 6, true), band(2, ['ID', 'A'], 6, 6, false), band(5, ['X', 'Y'], 0, 6, true), band(6, ['X', 'Y'], 6, 6, false), odd],
    [spareOf(3, ['N '], 6, 'N'), spareOf(7, ['M '], 6, 'M'), spareOf(8, ['M '], 6, null)], used);
  expect(out.filter(t => t.rows.length === 13).length).toBe(1);
});
test('a column of bare numbers on a page of its own is a band, not page numbers', () => {
  const lines = [['SiteReference', 0], ...[64519, 63067, 62728, 63168, 63095].map(n => [String(n), 0])].map(([str], r) => makeLineAt(780 - 21 * r, [[str, 50]]));
  const { spare } = _p2eExtractPage(lines, [], 1);
  expect(spare.rows.map(r => r[0])).toEqual(['SiteReference', '64519', '63067', '62728', '63168', '63095']);
});
test('a page of prose before a table is no band, even with a line at a row\'s height', () => {
  const used = new Set();
  const prose = { page: 1, spare: true, rows: ['Intro', 'This report lists', 'every payment made', 'in the year, by', 'supplier and date.', 'Totals are below.'].map(t => [t]),
    rowBands: [[780, 768], [758, 746], [736, 724], [714, 702], [692, 680], [670, 658]], boldRows: new Set() };
  const out = _p2eJoinStrips([band(2, ['ID', 'A'], 0, 6, true)], [prose], used);
  expect(out.length).toBe(1);
  expect(out[0].rows.length).toBe(7);
  expect(used.size).toBe(0);
});
test('a page of lines at other heights is no band: left apart, its lines stay text', () => {
  const used = new Set();
  const lines = { page: 2, spare: true, rows: [['Notes'], ['Paid on time'], ['Signed']], rowBands: [[700, 690], [671, 661], [642, 632]], boldRows: new Set() };
  const out = _p2eJoinStrips([band(1, ['ID', 'A'], 0, 6, true)], [lines], used);
  expect(out.length).toBe(1);
  expect(out[0].rows.length).toBe(7);
  expect(used.size).toBe(0);
});

// Right-aligned numbers of different lengths (2026-11-25): "649" starts 5.5 pt
// right of "5627" — the same right edge — and the column split in two by its
// left edges, shifting every value after it (LibreOffice print, a 14-column
// table's second band).
// A band of numbers only (LibreOffice, page 8 of a 14-column print): detectTables
// takes the heading in by left edges — "Q1" at the cell's left, its numbers at
// the right — so each label sat one column left of its numbers, a column held
// only the heading and another only numbers (2026-11-25).
const BAND2 = [at(768.8, [["Q1", 55.0, 69.1], ["Q2", 132.7, 146.8], ["Q3", 210.4, 224.5], ["Q4", 288.1, 302.2], ["Q5", 365.8, 379.9], ["Q6", 443.5, 457.6]]),
  at(754.2, [["7813", 108.4, 130.6], ["5627", 186.1, 208.3], ["6326", 263.8, 286.0], ["136", 347.0, 363.7], ["5847", 419.2, 441.4], ["1653", 496.9, 519.1]]),
  at(739.2, [["3358", 108.4, 130.6], ["9997", 186.1, 208.3], ["7756", 263.8, 286.0], ["4112", 341.5, 363.7], ["2578", 419.2, 441.4], ["9202", 496.9, 519.1]]),
  at(724.2, [["2770", 108.4, 130.6], ["649", 191.6, 208.3], ["2004", 263.8, 286.0], ["4207", 341.5, 363.7], ["7539", 419.2, 441.4], ["4158", 496.9, 519.1]]),
  at(709.2, [["2802", 108.4, 130.6], ["4460", 186.1, 208.3], ["1304", 263.8, 286.0], ["7358", 341.5, 363.7], ["8704", 419.2, 441.4], ["4541", 496.9, 519.1]]),
  at(694.2, [["6823", 108.4, 130.6], ["9342", 186.1, 208.3], ["649", 269.3, 286.0], ["2837", 341.5, 363.7], ["637", 424.7, 441.4], ["1322", 496.9, 519.1]]),
  at(679.2, [["6817", 108.4, 130.6], ["65", 197.2, 208.4], ["2986", 263.8, 286.0], ["1616", 341.5, 363.7], ["7000", 419.2, 441.4], ["3307", 496.9, 519.1]]),
  at(664.2, [["1264", 108.4, 130.6], ["6573", 186.1, 208.3], ["6410", 263.8, 286.0], ["1094", 341.5, 363.7], ["572", 424.7, 441.4], ["2672", 496.9, 519.1]]),
  at(649.2, [["8353", 108.4, 130.6], ["5942", 186.1, 208.3], ["7988", 263.8, 286.0], ["6291", 341.5, 363.7], ["7687", 419.2, 441.4], ["5938", 496.9, 519.1]]),
  at(634.2, [["8414", 108.4, 130.6], ["2783", 186.1, 208.3], ["120", 269.3, 286.0], ["9516", 341.5, 363.7], ["8774", 419.2, 441.4], ["4572", 496.9, 519.1]]),
  at(619.2, [["8285", 108.4, 130.6], ["294", 191.6, 208.3], ["6719", 263.8, 286.0], ["6332", 341.5, 363.7], ["4105", 419.2, 441.4], ["3241", 496.9, 519.1]]),
  at(604.2, [["6459", 108.4, 130.6], ["9674", 186.1, 208.3], ["2579", 263.8, 286.0], ["1033", 341.5, 363.7], ["177", 424.7, 441.4], ["2142", 496.9, 519.1]]),
  at(589.2, [["7264", 108.4, 130.6], ["5537", 186.1, 208.3], ["1533", 263.8, 286.0], ["8575", 341.5, 363.7], ["7222", 419.2, 441.4], ["2348", 496.9, 519.1]]),
  at(574.2, [["651", 114.0, 130.6], ["1814", 186.1, 208.3], ["4207", 263.8, 286.0], ["5106", 341.5, 363.7], ["4666", 419.2, 441.4], ["7205", 496.9, 519.1]])];
test('a numbers-only band: each label over its own numbers, no empty first column', () => {
  const { tables } = _p2eExtractPage(BAND2, [], 8, SHEET_VIEW);
  expect(tables.length).toBe(1);
  expect(tables[0].rows[0]).toEqual(['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6']);
  expect(tables[0].rows[3]).toEqual(['2770', '649', '2004', '4207', '7539', '4158']);
});

test('small print is read enlarged to 10 pt; ordinary text is left as it is', () => {
  const items = sizes => sizes.map(h => ({ height: h, transform: [h, 0, 0, h, 0, 0] }));
  expect(_p2eSmallPrintScale(items([3.2, 3.2, 3.2, 9]))).toBe(10 / 3.2);
  expect(_p2eSmallPrintScale(items([10, 10, 12]))).toBe(1);
  expect(_p2eSmallPrintScale(items([6, 6, 6]))).toBe(1);
  expect(_p2eSmallPrintScale([])).toBe(1);
});

// Sparse rows (2026-11-26, G5): a page whose first data row misses other
// cells than the next row's (10 of 13 filled, a different 10) fell below the
// detector's 80 % column match, so the table began one row later — that row
// and the heading above it went to the Text sheet, and the pages didn't join.
const W050 = [at(2406.5, [["ID", 226.0, 236.5], ["North", 296.5, 323.2], ["1", 325.4, 331.3], ["Desk", 447.4, 470.3], ["2", 472.5, 478.4], ["Hardware", 543.0, 589.4], ["3", 591.6, 597.6], ["Chair", 628.6, 653.4], ["4", 655.6, 661.5], ["Audit", 779.6, 804.8], ["5", 807.0, 812.9], ["Desk", 865.1, 888.0], ["6", 890.2, 896.1], ["Office", 995.9, 1022.6], ["7", 1024.8, 1030.7], ["South", 1086.5, 1112.9], ["8", 1115.1, 1121.1], ["Office", 1197.2, 1223.8], ["9", 1226.0, 1232.0], ["Hardware", 1302.9, 1349.3], ["10", 1351.5, 1363.4], ["Cable", 1368.3, 1393.7], ["11", 1395.9, 1407.8], ["Travel", 1509.2, 1539.3], ["12", 1541.5, 1553.3]]),
  at(2393.0, [["10159", 269.3, 294.6], ["306", 526.0, 541.2], ["$60,206", 593.8, 626.7], ["$35,113", 830.4, 863.2], ["Hardware", 865.1, 905.2], ["Ink", 1086.5, 1098.8], ["698", 1285.9, 1301.0], ["51,039.73", 1326.0, 1366.4], ["(4,798.10)", 1465.9, 1507.3], ["$38,693", 1585.2, 1618.1]]),
  at(2379.6, [["10160", 269.3, 294.6], ["433", 526.0, 541.2], ["$68,977", 593.8, 626.7], ["$80,811", 830.4, 863.2], ["Office", 865.1, 889.0], ["Review", 995.9, 1025.2], ["South", 1086.5, 1110.2], ["872", 1285.9, 1301.0], ["(3,941.87)", 1465.9, 1507.3], ["$21,196", 1585.2, 1618.1]]),
  at(2365.8, [["10161", 269.3, 294.6], ["(1,099.65)", 404.1, 445.5], ["603", 526.0, 541.2], ["$71,131", 593.8, 626.7], ["Audit", 628.6, 650.5], ["$10,943", 830.4, 863.2], ["North", 865.1, 888.9], ["North", 995.9, 1019.7], ["South", 1086.5, 1110.2], ["655", 1285.9, 1301.0], ["45,744.41", 1326.0, 1366.4], ["(1,687.77)", 1465.9, 1507.3], ["$3,962", 1590.3, 1618.1]]),
  at(2338.9, [["10163", 269.3, 294.6], ["565", 526.0, 541.2], ["$96,310", 593.8, 626.7], ["Chair", 628.6, 649.7], ["$55,988", 830.4, 863.2], ["South", 865.1, 888.8], ["Office", 1086.5, 1110.4], ["124", 1285.9, 1301.0], ["3,369.91", 1331.1, 1366.4], ["(4,441.58)", 1465.9, 1507.3], ["$48,744", 1585.2, 1618.1]]),
  at(2325.2, [["10164", 269.3, 294.6], ["(730.35)", 411.6, 445.5], ["765", 526.0, 541.2], ["$42,365", 593.8, 626.7], ["$11,779", 830.4, 863.2], ["Travel", 865.1, 890.0], ["North", 1086.5, 1110.3], ["552", 1285.9, 1301.0], ["1,795.07", 1472.0, 1507.3], ["$88,383", 1585.2, 1618.1]]),
  at(2311.7, [["10165", 269.3, 294.6], ["974", 526.0, 541.2], ["$80,982", 593.8, 626.7], ["$64,066", 830.4, 863.2], ["Audit", 865.1, 887.0], ["Audit", 1086.5, 1108.4], ["915", 1285.9, 1301.0], ["61,255.31", 1326.0, 1366.4], ["(2,492.78)", 1465.9, 1507.3], ["$84,980", 1585.2, 1618.1]]),
  at(2298.0, [["10166", 269.3, 294.6], ["1,181.76", 410.2, 445.5], ["955", 526.0, 541.2], ["$21,521", 593.8, 626.7], ["Audit", 628.6, 650.5], ["$29,176", 830.4, 863.2], ["Travel", 865.1, 890.0], ["Cable", 995.9, 1018.6], ["Lamp", 1086.5, 1108.7], ["127", 1285.9, 1301.0], ["(3,590.52)", 1465.9, 1507.3], ["$85,245", 1585.2, 1618.1]]),
  at(2284.5, [["10167", 269.3, 294.6], ["(1,475.21)", 404.1, 445.5], ["660", 526.0, 541.2], ["$50,241", 593.8, 626.7], ["Ink", 628.6, 640.9], ["$86,460", 830.4, 863.2], ["West", 865.1, 886.2], ["Paper", 1086.5, 1110.2], ["277", 1285.9, 1301.0], ["88,103.26", 1326.0, 1366.4], ["(1,550.01)", 1465.9, 1507.3], ["$5,316", 1590.3, 1618.1]]),
  at(2270.8, [["10168", 269.3, 294.6], ["1,541.85", 410.2, 445.5], ["414", 526.0, 541.2], ["$59,073", 593.8, 626.7], ["$50,464", 830.4, 863.2], ["Travel", 865.1, 890.0], ["North", 995.9, 1019.7], ["Lamp", 1086.5, 1108.7], ["218", 1285.9, 1301.0], ["1,746.48", 1472.0, 1507.3], ["$34,410", 1585.2, 1618.1]]),
  at(2257.3, [["10169", 269.3, 294.6], ["500", 526.0, 541.2], ["$34,994", 593.8, 626.7], ["West", 628.6, 649.7], ["$49,179", 830.4, 863.2], ["Review", 865.1, 894.4], ["Desk", 995.9, 1015.5], ["Travel", 1086.5, 1111.4], ["700", 1285.9, 1301.0], ["22,070.89", 1326.0, 1366.4], ["2,069.55", 1472.0, 1507.3], ["$39,794", 1585.2, 1618.1]]),
  at(2243.6, [["10170", 269.3, 294.6], ["2,982.90", 410.2, 445.5], ["932", 526.0, 541.2], ["$14,662", 593.8, 626.7], ["Review", 628.6, 657.9], ["$53,922", 830.4, 863.2], ["Food", 865.1, 885.5], ["Paper", 995.9, 1019.6], ["Chair", 1086.5, 1107.7], ["931", 1285.9, 1301.0], ["90,084.45", 1326.0, 1366.4], ["815.02", 1479.5, 1507.4], ["$22,527", 1585.2, 1618.1]]),
  at(2230.1, [["10171", 269.3, 294.6], ["(306.04)", 411.6, 445.5], ["31", 531.1, 541.2], ["$48,708", 593.8, 626.7], ["Ink", 628.6, 640.9], ["$73,496", 830.4, 863.2], ["West", 865.1, 886.2], ["Ink", 1086.5, 1098.8], ["538", 1285.9, 1301.0], ["4,006.72", 1472.0, 1507.3], ["$13,042", 1585.2, 1618.1]]),
  at(2216.4, [["10172", 269.3, 294.6], ["(4,945.42)", 404.1, 445.5], ["684", 526.0, 541.2], ["$15,915", 593.8, 626.7], ["$49,844", 830.4, 863.2], ["Paper", 865.1, 888.8], ["Paper", 995.9, 1019.6], ["North", 1086.5, 1110.3], ["727", 1285.9, 1301.0], ["(4,971.43)", 1465.9, 1507.3], ["$77,953", 1585.2, 1618.1]])];   // page 2 of a fit-to-width print, read ×3.13 (scaled geometry)
test('a real page: its sparse first row (10159) and the heading above it are the table\'s', () => {
  const { tables } = _p2eExtractPage(W050, [], 2, [0, 0, 595 * 3.127, 842 * 3.127], 3.127);
  expect(tables.length).toBe(1);
  expect(tables[0].rows[0][0]).toBe('ID');
  expect(tables[0].rows[1][0]).toBe('10159');
  expect(tables[0].rows[2][0]).toBe('10160');
});
test('a sparse first row stays in the table, and the heading above it too', () => {
  const X = [10, 60, 110, 160, 210, 260];
  const row = (y, vals) => at(y, vals.map((v, c) => [v, X[c], X[c] + 6 * v.length]).filter(([v]) => v));
  const lines = [
    at(800, ['ID', 'Amt', 'Qty', 'Cat', 'Day', 'Rate'].map((v, c) => [v, X[c], X[c] + 18])),
    row(785, ['101', '', '7', '', 'Mon', '0.1']),
    row(770, ['102', '5.5', '', 'Food', '', '0.2']),
    ...Array.from({ length: 8 }, (_, k) => row(755 - 15 * k, [String(103 + k), '4.5', '3', 'Ink', 'Tue', '0.3'])),
  ];
  const { tables, textRows } = _p2eExtractPage(lines, [], 1, SHEET_VIEW);
  expect(tables.length).toBe(1);
  expect(tables[0].rows[0]).toEqual(['ID', 'Amt', 'Qty', 'Cat', 'Day', 'Rate']);
  expect(tables[0].rows[1]).toEqual(['101', '', '7', '', 'Mon', '0.1']);
  expect(tables[0].rows[2]).toEqual(['102', '5.5', '', 'Food', '', '0.2']);
  expect(textRows.length).toBe(0);
});

// Wrapped cells (2026-11-26): a cell's text wrapped over several lines sits
// ABOVE the row's other values (cells align to the bottom — LibreOffice's and
// Excel's default). Each wrapped line became a row of its own and one table
// fell apart into dozens of sheets (71 for a 3-column sheet). Real geometry,
// LibreOffice print, 11 pt (w1_020 of the corpus study): "Notes" 6 wide.
const W020 = [at(509.3, [["ID", 73.0, 84.6], ["Food 1", 150.7, 184.8], ["Notes", 245.0, 273.7]]),
  at(495.6, [["audit", 245.0, 270.5]]),
  at(484.5, [["south", 245.0, 272.8]]),
  at(473.4, [["desk", 245.0, 268.0]]),
  at(462.3, [["chair", 245.0, 269.5]]),
  at(451.2, [["review", 245.0, 277.6]]),
  at(440.0, [["desk", 245.0, 268.0]]),
  at(428.9, [["cable", 245.0, 271.2]]),
  at(417.8, [["north", 245.0, 272.3]]),
  at(406.7, [["office", 245.0, 272.3]]),
  at(395.6, [["paper", 245.0, 273.6]]),
  at(384.5, [["lamp", 245.0, 269.8]]),
  at(373.4, [["10000", 120.8, 148.6], ["4,635.17", 204.0, 242.9], ["chair", 245.0, 267.0]]),
  at(359.7, [["food", 245.0, 268.2]]),
  at(348.5, [["audit", 245.0, 270.5]]),
  at(337.4, [["desk", 245.0, 268.0]]),
  at(326.3, [["office", 245.0, 272.3]]),
  at(315.2, [["travel", 245.0, 273.2]]),
  at(304.1, [["south", 245.0, 272.8]]),
  at(293.0, [["chair", 245.0, 269.5]]),
  at(281.9, [["hardwa", 245.0, 278.8]]),
  at(270.8, [["re chair", 245.0, 281.3]]),
  at(259.6, [["south", 245.0, 272.8]]),
  at(248.5, [["review", 245.0, 277.6]]),
  at(237.4, [["desk", 245.0, 268.0]]),
  at(226.3, [["review", 245.0, 277.6]]),
  at(215.2, [["10001", 120.8, 148.6], ["(4,585.63)", 197.4, 242.9], ["east", 245.0, 263.7]]),
  at(202.4, [["ink", 245.0, 260.8]]),
  at(191.3, [["west", 245.0, 268.8]]),
  at(180.2, [["10002", 120.8, 148.6], ["(185.28)", 205.7, 242.9], ["chair", 245.0, 267.0]]),
  at(167.0, [["review", 245.0, 277.6]]),
  at(155.9, [["food", 245.0, 268.2]]),
  at(144.8, [["office", 245.0, 272.3]]),
  at(133.7, [["ink", 245.0, 260.8]]),
  at(122.6, [["travel", 245.0, 273.2]]),
  at(111.5, [["cable", 245.0, 271.2]]),
  at(100.3, [["10003", 120.8, 148.6], ["(1,839.33)", 197.4, 242.9], ["chair", 245.0, 267.0]])];   // the whole page, text runs (spans) as pdf.js gives them
test('a wrapped cell joins its row: one row per record, the text in one cell', () => {
  const { tables, textRows } = _p2eExtractPage(W020, [], 1, SHEET_VIEW);
  expect(tables.length).toBe(1);
  expect(tables[0].rows[0]).toEqual(['ID', 'Food 1', 'Notes']);
  expect(tables[0].rows[1]).toEqual(['10000', '4,635.17', 'audit south desk chair review desk cable north office paper lamp chair']);
  expect(tables[0].rows[2][0]).toBe('10001');
  expect(textRows.length).toBe(0);
});
test('a paragraph line above a table is not glued into its first cell', () => {
  const lines = [at(820, [['Notes on the data below', 120.8, 230]]), ...W020];
  const { tables, textRows } = _p2eExtractPage(lines, [], 1, SHEET_VIEW);
  expect(textRows.map(r => r.text)).toEqual(['Notes on the data below']);
  expect(tables[0].rows[0][0]).toBe('ID');
});

// Bands joined by a repeated key column (2026-11-26): a wide sheet printed
// with its ID column repeated on every band (print titles). One band lost a
// row to another heuristic (172 rows vs 173), so the row-for-row band join
// refused and the table stayed two sheets with every ID twice. The repeated
// IDs are a better key than row positions.
const keyed = (pages, head, ids, tag, drop = []) => ({
  page: pages[pages.length - 1], sourcePages: pages, confidence: 1, boldRows: new Set([0]), merges: [],
  rows: [head, ...ids.filter(id => !drop.includes(id)).map(id => [id, ...head.slice(1).map(h => `${h}-${id}`)])],
  cellStyles: [], rowHeights: [],
});
const IDS = Array.from({ length: 40 }, (_, k) => String(10000 + k));
test('two bands sharing a repeated ID column join by ID, one row each, the ID once', () => {
  const out = _p2eJoinBandsByKey([keyed([1, 2], ['ID', 'A', 'B'], IDS, 'a', ['10038']), keyed([3, 4], ['ID', 'C', 'D'], IDS, 'c')]);
  expect(out.length).toBe(1);
  expect(out[0].rows[0]).toEqual(['ID', 'A', 'B', 'C', 'D']);
  expect(out[0].rows[1]).toEqual(['10000', 'A-10000', 'B-10000', 'C-10000', 'D-10000']);
  expect(out[0].rows.length).toBe(41);
  expect(out[0].rows.find(r => r[0] === '10038')).toEqual(['10038', '', '', 'C-10038', 'D-10038']);
});
test('a band starting with an empty ruled row (an empty group row) still joins by ID', () => {
  const b = keyed([3, 4], ['ID', 'C', 'D'], IDS, 'c');
  b.rows.unshift(['', '', '']);
  const out = _p2eJoinBandsByKey([keyed([1, 2], ['ID', 'A', 'B'], IDS, 'a'), b]);
  expect(out.length).toBe(1);
  expect(out[0].rows[0]).toEqual(['ID', 'A', 'B', 'C', 'D']);
  expect(out[0].rows.length).toBe(41);
});
test('rows with blank IDs and populated cells keep both bands separate', () => {
  const a = keyed([1, 2], ['ID', 'A', 'B'], IDS, 'a');
  const b = keyed([3, 4], ['ID', 'C', 'D'], IDS, 'c');
  b.rows.push(['', 'Unsigned', '35'], ['', 'Pending', '77']);
  expect(_p2eJoinBandsByKey([a, b])).toEqual([a, b]);
});
test('a repeated bold print heading after a blank group row is not a duplicate ID', () => {
  const a = keyed([1, 2], ['ID', 'A'], IDS, 'a');
  const b = keyed([3, 4], ['ID', 'C'], IDS, 'c');
  b.rows.unshift(['', '']);
  b.rows.splice(12, 0, ['', ''], ['ID', 'C']);
  b.boldRows = new Set([1, 13]);
  const out = _p2eJoinBandsByKey([a, b]);
  expect(out.length).toBe(1);
  expect(out[0].rows.length).toBe(41);
  expect(out[0].rows[40]).toEqual(['10039', 'A-10039', 'C-10039']);
});
test('tables sharing a key but also other column names are not joined (two reports, one ID)', () => {
  expect(_p2eJoinBandsByKey([keyed([1], ['ID', 'Total'], IDS, 'a'), keyed([2], ['ID', 'Total'], IDS, 'b')]).length).toBe(2);
});
test('tables whose keys mostly differ are not joined', () => {
  const other = Array.from({ length: 40 }, (_, k) => String(20000 + k));
  expect(_p2eJoinBandsByKey([keyed([1], ['ID', 'A'], IDS, 'a'), keyed([2], ['ID', 'C'], other, 'c')]).length).toBe(2);
});

// ── _p2eStitchTables: one table across pages → one worksheet ──
console.log('\n_p2eStitchTables:');

const T = (page, rows, colXs) => ({ page, rows, confidence: 1, boldRows: new Set(), colXs, clearBelow: true, clearAbove: true });

// Borderless tables (user report 2026-10-08: "put into multiple tabs Table1,
// Table 2"): pages run through _p2eExtractPage, then stitched.
const P = (page, lines) => _p2eExtractPage(lines, [], page).tables;
const HDR = y => makeLineAt(y, [['Item', 0], ['Qty', 100], ['Price', 150], ['Date', 220]]);
const ROWS = (y0, n, tag) => Array.from({ length: n }, (_, k) =>
  makeLineAt(y0 - 20 * k, [[`${tag}${k}`, 0], [String(k + 1), 100], [`${k}.50`, 150], ['2026-09-14', 220]]));

test('a borderless table continuing on the next page becomes one table — page number and reprinted header in between', () => {
  const out = _p2eStitchTables([
    ...P(1, [HDR(700), ...ROWS(680, 5, 'a'), makeLineAt(40, [['1', 150]])]),
    ...P(2, [HDR(780), ...ROWS(760, 4, 'b'), makeLineAt(40, [['Page 2 of 2', 120]])]),
  ]);
  expect(out.length).toBe(1);
  expect(out[0].rows.length).toBe(10); // header once + 5 + 4
  expect(out[0].rows.filter(r => r[0] === 'Item').length).toBe(1);
});

test('a heading over a same-column table on the next page keeps them apart ("Expenses")', () => {
  const out = _p2eStitchTables([
    ...P(1, [HDR(700), ...ROWS(680, 5, 'a')]),
    ...P(2, [makeLineAt(800, [['Expenses', 0]]), HDR(780), ...ROWS(760, 4, 'b')]),
  ]);
  expect(out.length).toBe(2);
});

test('a borderless table followed by text on its page, or with other columns on the next page, is not continued', () => {
  const textBelow = _p2eStitchTables([
    ...P(1, [HDR(700), ...ROWS(680, 5, 'a'), makeLineAt(500, [['These totals are subject to change and are provided for reference only.', 0]])]),
    ...P(2, [HDR(780), ...ROWS(760, 4, 'b')]),
  ]);
  expect(textBelow.length).toBe(2);
  const otherCols = _p2eStitchTables([
    ...P(1, [HDR(700), ...ROWS(680, 5, 'a')]),
    ...P(2, [makeLineAt(780, [['Category', 0], ['Amount', 300]]),
      ...Array.from({ length: 4 }, (_, k) => makeLineAt(760 - 20 * k, [[`c${k}`, 0], [`${k}00.00`, 300]]))]),
  ]);
  expect(otherCols.length).toBe(2);
});

test('a ruled table continuing on the next page becomes one table; a reprinted header is dropped', () => {
  const out = _p2eStitchTables([
    T(1, [['No', 'Name'], ['1', 'A']], [0, 100, 200]),
    { ...T(2, [['No', 'Name'], ['2', 'B']], [1, 101, 199]), atBottom: true },   // same columns within snap tolerance
    { ...T(3, [['3', 'C']], [0, 100, 200]), atTop: true },
  ]);
  expect(out.length).toBe(1);
  expect(out[0].rows).toEqual([['No', 'Name'], ['1', 'A'], ['2', 'B'], ['3', 'C']]);
});

test('repeated header is skipped and identical data rows keep their values and bold style', () => {
  const cols = [40, 140, 240];
  const head = ['Item', 'Qty'];
  const duplicate = ['Paper', '3'];
  const last = ['Ink', '8'];
  const out = _p2eStitchTables([
    T(1, [head, duplicate, ['Pens', '4']], cols),
    { ...T(2, [head, duplicate, last], cols), boldRows: new Set([1]) },
  ]);
  expect(out.map(table => table.rows)).toEqual([[head, duplicate, ['Pens', '4'], duplicate, last]]);
  expect([...out[0].boldRows]).toEqual([3]);
});

test('ruled tables with matching columns and a separate section title stay separate', () => {
  const grid = { colXs: [40, 140, 240], rowYs: [90, 60, 30, 0] };
  const rows = [
    makeLineAt(75, [['Item', 45], ['Qty', 145]]),
    makeLineAt(45, [['Paper', 45], ['3', 145]]),
    makeLineAt(15, [['Ink', 45], ['5', 145]]),
  ];
  const out = _p2eStitchTables([
    ..._p2eExtractPage(rows, [grid], 1).tables,
    ..._p2eExtractPage([makeLineAt(120, [['Expenses', 45]]), ...rows], [grid], 2).tables,
  ]);
  expect(out.length).toBe(2);
});

test('different headers keep tables with matching columns apart', () => {
  const cols = [40, 140, 240];
  const out = _p2eStitchTables([
    { ...T(1, [['Item', 'Qty'], ['Paper', '3']], cols), atBottom: true },
    { ...T(2, [['Code', 'Rate'], ['A', '7']], cols), atTop: true },
  ]);
  expect(out.length).toBe(2);
});

test('equal text rows without evidence of a header survive a continuation at the page break', () => {
  const cols = [40, 140, 240];
  const first = [['London', 'North'], ['Oslo', 'West']];
  const second = [['London', 'North'], ['Riga', 'East']];
  const out = _p2eStitchTables([
    { ...T(1, first, cols), atBottom: true },
    { ...T(2, second, cols), atTop: true },
  ]);
  expect(out.map(t => t.rows)).toEqual([[...first, ...second]]);
});

test('different columns, a skipped page, or a text-detected table are NOT stitched', () => {
  const out = _p2eStitchTables([
    T(1, [['a', 'b']], [0, 100, 200]),
    T(2, [['c', 'd', 'e']], [0, 60, 130, 200]),           // different column layout
    T(4, [['f', 'g', 'h']], [0, 60, 130, 200]),           // page 3 in between
    T(5, [['i', 'j', 'k']], undefined),                   // text-detected, no rules
  ]);
  expect(out.length).toBe(4);
});

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

async function testCancelThenRetry(stage) {
  const { doProcess, cancelProcess } = await import('../js/processor.js');
  const { selectedFiles, isFilesLocked } = await import('../js/files.js');
  const { registerTool } = await import('../js/toolRegistry.js');
  const { clearLongOpHint } = await import('../js/ui.js');
  registerTool('pdf2excel', { runner: 'pdf2excel' });
  const element = { style: { setProperty() {} }, classList: { add() {}, remove() {}, contains() { return false; } }, setAttribute() {}, replaceChildren() {}, querySelector() { return null; } };
  const files = name => ({ name, size: 8, _decryptedBuffer: new ArrayBuffer(8) });
  const reachedOld = deferred();
  const reachedNew = deferred();
  const oldWork = deferred();
  const newWrite = deferred();
  const successes = [];
  const destroyed = [];
  let loads = 0;
  let writes = 0;
  let graphicsReads = 0;
  let oldRun;
  let newRun;

  document.getElementById = key => key === 'toast' ? null : element;
  document.dispatchEvent = event => { if (event.type === 'pdfree:success') successes.push(event.detail.filename); };
  const oldFetch = global.fetch;
  const OldCustomEvent = global.CustomEvent;
  global.CustomEvent = class {
    constructor(type, { detail } = {}) { this.type = type; this.detail = detail; }
  };
  global.fetch = async () => new Response(new ArrayBuffer(0));
  window.pdfjsLib = {
    getDocument() {
      const index = ++loads;
      const doc = {
        numPages: index === 2 ? 1 : 0,
        getPage: async () => ({
          getTextContent: async () => ({ items: [], styles: {} }),
          getOperatorList: async () => { graphicsReads++; return { fnArray: [], argsArray: [] }; },
        }),
      };
      if (index === 1 && stage === 'loading') reachedOld.resolve();
      return {
        promise: index === 1 && stage === 'loading' ? oldWork.promise.then(() => doc) : Promise.resolve(doc),
        destroy: async () => { destroyed.push(index); },
      };
    },
  };
  window.ExcelJS = {
    Workbook: class {
      addWorksheet() { return { addRow() {} }; }
      get xlsx() {
        return { writeBuffer: () => {
          writes++;
          if (stage === 'writing' && writes === 1) {
            reachedOld.resolve();
            return oldWork.promise;
          }
          reachedNew.resolve();
          return newWrite.promise;
        } };
      }
    },
  };

  try {
    selectedFiles.push(files('first.pdf'));
    oldRun = doProcess('pdf2excel');
    await Promise.race([reachedOld.promise, oldRun.then(() => { throw new Error('First run exited before the pause'); })]);
    cancelProcess('pdf2excel');
    selectedFiles.splice(0, 1, files('second.pdf'));
    newRun = doProcess('pdf2excel');
    await Promise.race([reachedNew.promise, newRun.then(() => { throw new Error('Retry exited before the pause'); })]);
    oldWork.resolve(new ArrayBuffer(8));
    // On the old loading path the cancelled run may also wait on newWrite.
    // Give it a turn to reach that point without blocking the retry.
    await new Promise(resolve => setImmediate(resolve));
    const whileRetrying = { originalReleased: destroyed.includes(1), locked: isFilesLocked(), results: [...successes] };
    newWrite.resolve(new ArrayBuffer(8));
    await Promise.all([oldRun, newRun]);
    expect({ whileRetrying, successes, destroyed: [...destroyed].sort(), graphicsReads }).toEqual({
      whileRetrying: { originalReleased: true, locked: true, results: [] },
      successes: ['second.xlsx'],
      destroyed: [1, 2],
      graphicsReads: 0,
    });
  } finally {
    oldWork.resolve(new ArrayBuffer(8));
    newWrite.resolve(new ArrayBuffer(8));
    await Promise.allSettled([oldRun, newRun]);
    clearLongOpHint();
    selectedFiles.length = 0;
    global.fetch = oldFetch;
    global.CustomEvent = OldCustomEvent;
    delete window.ExcelJS;
    delete window.pdfjsLib;
    delete document.dispatchEvent;
    document.getElementById = () => null;
  }
}

for (const stage of ['loading', 'writing']) {
  const name = `cancel while ${stage} releases the original PDF and keeps the retry isolated`;
  try {
    await testCancelThenRetry(stage);
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (error) {
    console.error(`  ✗ ${name}\n    ${error.message}`);
    failed++;
  }
}

test('large image with only an outside heading needs a mixed-page warning', () => {
  expect(_p2eHasUnrepresentedImage(
    [{ x: 30, yTop: 700, width: 540, height: 600 }],
    [{ x: 40, y: 760, str: 'Payroll register', width: 100 }],
    [0, 0, 600, 800])).toBe(true);
});

test('logos, out-of-page images and searchable scans do not trigger the mixed-page warning', () => {
  const view = [0, 0, 600, 800];
  expect(_p2eHasUnrepresentedImage([{ x: 40, yTop: 760, width: 70, height: 50 }], [], view)).toBe(false);
  expect(_p2eHasUnrepresentedImage([{ x: 650, yTop: 700, width: 600, height: 700 }], [], view)).toBe(false);
  expect(_p2eHasUnrepresentedImage([{ x: 0, yTop: 800, width: 600, height: 800 }],
    [{ x: 50, y: 600, width: 150, str: 'Extractable table with values 123 456' }], view)).toBe(false);
  expect(_p2eHasUnrepresentedImage([], [], view)).toBe(false);
});

test('mixed-page warning stays visible without detected tables and links to OCR', () => {
  const root = { style: {}, children: [], replaceChildren() { this.children = []; },
    append(node) { this.children.push(node); } };
  const oldDocument = { ...document };
  const oldLocation = global.location;
  document.getElementById = id => id === 'p2eConfidence' ? root : null;
  document.createElement = () => ({ style: {}, children: [], append(...nodes) { this.children.push(...nodes); } });
  global.location = { pathname: '/pdf-to-excel/' };
  try {
    renderP2eConfidence({ tableCount: 0, imagePages: [171] });
    expect(root.style.display).toBe('');
    expect(root.children[0].children[0].textContent.includes('171')).toBe(true);
    expect(root.children[0].children[1].href).toBe('/ocr-pdf/');
    renderP2eConfidence({ tableCount: 0 });
    expect(root.children.length).toBe(0);
    expect(root.style.display).toBe('none');
  } finally {
    Object.assign(document, oldDocument);
    global.location = oldLocation;
  }
});

test('Excel result warns about skipped pages even when no table was found', () => {
  const root = { style: {}, innerHTML: '', children: [], replaceChildren() { this.children = []; },
    append(node) { this.children.push(node); } };
  const originalDocument = { ...document };
  const originalLocation = global.location;
  document.getElementById = id => id === 'p2eConfidence' ? root : null;
  document.createElement = () => ({ style: {}, children: [], append(...nodes) { this.children.push(...nodes); } });
  global.location = { pathname: '/ar/pdf-ila-excel/' };
  try {
    renderP2eConfidence({ tableCount: 0, skippedPages: [2, 3, 4, 7] });
    expect(root.style.display).toBe('');
    const [warning] = root.children;
    expect(warning.children[0].textContent.includes('2-4, 7')).toBe(true);
    expect(warning.children[1].href).toBe('/ar/taarruf-dawi-pdf/');
    renderP2eConfidence({ tableCount: 1, skippedPages: [], score: 100, level: 'high' });
    expect(root.children.length).toBe(1);
    expect(root.innerHTML.includes('100%')).toBe(false);
  } finally {
    Object.assign(document, originalDocument);
    global.location = originalLocation;
  }
});

const filenameFixture = '<b>NAME</b>.pdf';
try {
  const oldDocument = { ...document };
  const oldPdfJs = window.pdfjsLib;
  const nameNode = {};
  const panel = {
    style: {}, innerHTML: '',
    querySelector: selector => selector === '.compress-info__name' ? nameNode : null,
  };
  document.getElementById = key => key === 'pdf2excelOptions' ? panel : null;
  document.createElement = () => ({
    set textContent(text) { this.innerHTML = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); },
  });
  window.pdfjsLib = { getDocument: () => ({ promise: Promise.resolve({ numPages: 0 }), destroy: async () => {} }) };
  try {
    await initPdf2ExcelOptions({ name: filenameFixture, _decryptedBuffer: new ArrayBuffer(8) });
    expect(panel.innerHTML.includes(filenameFixture)).toBe(false);
    expect(nameNode.textContent).toBe(filenameFixture);
    expect(nameNode.title).toBe(filenameFixture);
  } finally {
    hidePdf2ExcelOptions();
    Object.assign(document, oldDocument);
    window.pdfjsLib = oldPdfJs;
  }
  console.log('  ✓ Excel preview treats the filename as text');
  passed++;
} catch (error) {
  console.error(`  ✗ Excel preview treats the filename as text\n    ${error.message}`);
  failed++;
}

test('an explicit decimal separator only resolves ambiguous values', () => {
  const comma = _p2eTableMark([['Amount'], ['1,234']], 'comma');
  const dot = _p2eTableMark([['Amount'], ['1,234']], 'dot');
  expect(_p2eCellValue('1,234', comma)).toEqual({ value: 1.234 });
  expect(_p2eCellValue('1,234', dot)).toEqual({ value: 1234 });
  expect(_p2eCellValue('12,50', dot)).toEqual({ value: 12.5 });
  expect(_p2eCellValue('00123', comma)).toEqual({ value: '00123' });
});

test('Auto reads a table by its own numbers; a choice overrides them', () => {
  const european = [['Summe'], ['1.234,56'], ['1,234']];
  expect(_p2eTableMark(european, 'auto')).toBe(',');
  expect(_p2eTableMark(european, 'dot')).toBe('.');
  expect(_p2eTableMark([['Amount'], ['1,234']], 'auto')).toBe('.');
});

test('a stitched table reports each source page once', () => {
  const cols = [40, 140, 240];
  const tables = [
    T(1, [['Item', 'Qty'], ['A', '1']], cols),
    T(2, [['Item', 'Qty'], ['B', '2']], cols),
  ];
  expect(_p2eStitchTables(tables).map(table => table.sourcePages)).toEqual([[1, 2]]);
});

// Formatting must travel with values, including repeated-header removal.
test('ruled table retains physical row bands for formatting', () => {
  const lines = [90,70].map((y,r) => ({ y, items: [
    {str:r ? 'A' : 'Item', x:10,y,width:20,fontSize:12,bold:false},
    {str:r ? '2' : 'Qty', x:110,y,width:15,fontSize:12,bold:false},
  ] }));
  const result = _p2eExtractPage(lines,[{colXs:[0,100,150],rowYs:[100,80,60]}],1);
  expect(result.tables[0].rowBands).toEqual([[100,80],[80,60]]);
});
test('continuation styles follow rows after removing repeated heading', () => {
  const a = T(1, [['Item','Qty'],['A','1']], [0,100,150]);
  const b = T(2, [['Item','Qty'],['B','2']], [0,100,150]);
  a.cellStyles = [[{font:{size:12}}],[{font:{size:10}}]];
  b.cellStyles = [[{font:{size:12}}],[{font:{size:9}}]];
  a.rowHeights = [20,18]; b.rowHeights = [20,17];
  const table = _p2eStitchTables([a,b])[0];
  expect(table.cellStyles.length).toBe(3);
  expect(table.cellStyles[2][0].font.size).toBe(9);
  expect(table.rowHeights).toEqual([20,18,17]);
});

const { readExcelPaint, styleExcelTable, applyExcelStyles } = await import('../js/pdf2excelStyles.js');
const paintOps = (...pairs) => ({fnArray:pairs.map(p=>p[0]),argsArray:pairs.map(p=>p[1])});
const glyphs = text => [...text].map(unicode=>({unicode}));
test('text colours require exact complete stream correspondence', () => {
  const ops = paintOps([59,new Uint8ClampedArray([255,0,0])],[44,[glyphs('AB')]],[59,[0,0,255]],[44,[glyphs('CD')]]);
  expect(readExcelPaint(ops,[{str:'AB'},{str:'CD'}]).colors).toEqual(['FF0000','0000FF']);
  expect(readExcelPaint(ops,[{str:'ABC'},{str:'D'}]).colors).toEqual([null,'0000FF']);
  expect(readExcelPaint(ops,[{str:'AXCD'}]).colors).toEqual([]);
});
test('rectangle fills respect transforms and graphics-state restore', () => {
  const ops = paintOps([10,[]],[12,[2,0,0,2,10,20]],[59,[128,0,255]],
    [91,[[19],[0,0,50,20]]],[22,[]],[11,[]],[44,[glyphs('A')]]);
  const paint = readExcelPaint(ops,[{str:'A'}]);
  expect(paint.fills[0]).toEqual({bounds:[10,20,110,60],color:'8000FF'});
  expect(paint.colors).toEqual(['000000']);
});
test('clipping-only paths do not become backgrounds or borders', () => {
  const paint = readExcelPaint(paintOps([91,[[19],[0,0,20,20]]],[29,[]],[28,[]]),[]);
  expect(paint.fills).toEqual([]);expect(paint.rules).toEqual([]);
});
test('rectangular clipping intersects subsequent fills', () => {
  const paint = readExcelPaint(paintOps([91,[[19],[0,0,20,20]]],[29,[]],[28,[]],
    [91,[[19],[-10,-10,50,50]]],[22,[]]),[]);
  expect(paint.fills[0].bounds).toEqual([0,0,20,20]);
});
test('transparency and hidden text never acquire invented opaque colours', () => {
  const paint = readExcelPaint(paintOps([9,[[['ca',0.5]]]],[59,[255,0,0]],
    [44,[glyphs('A')]],[91,[[19],[0,0,20,20]]],[22,[]]),[{str:'A'}]);
  expect(paint.colors).toEqual([null]);expect(paint.fills[0].color).toBe(null);
  expect(readExcelPaint(paintOps([38,[3]],[44,[glyphs('A')]]),[{str:'A'}]).colors).toEqual([null]);
});
test('small logo rectangle does not colour a larger table cell', () => {
  const table={rows:[['A']],colXs:[0,100],rowBands:[[100,80]]};
  styleExcelTable(table,[{str:'A',x:10,y:85,fontSize:12,bold:false}],{fills:[{bounds:[0,80,20,100],color:'FF0000'}]});
  expect(table.cellStyles[0][0].fill).toBe(undefined);
});
test('font and fill metadata never changes values or numerical format', () => {
  const table={rows:[['42']],colXs:[0,100],rowBands:[[100,80]]};
  styleExcelTable(table,[{str:'42',x:10,y:85,fontSize:12,bold:true,italic:true,color:'FFFFFF'}],{fills:[{bounds:[0,80,100,100],color:'8000FF'}]});
  const cell={value:42,numFmt:'0.00'};
  const row={getCell:()=>cell};const column={};
  applyExcelStyles({getRow:()=>row,getColumn:()=>column},table);
  expect(cell.value).toBe(42);expect(cell.numFmt).toBe('0.00');expect(cell.font.size).toBe(12);
  expect(cell.font.color.argb).toBe('FFFFFFFF');expect(cell.fill.fgColor.argb).toBe('FF8000FF');
  expect(row.height).toBe(20);expect(table.rows).toEqual([['42']]);
});
test('white text without a recognised background stays readable', () => {
  const table={rows:[['A']],colXs:[0,100],rowBands:[[100,80]]};
  styleExcelTable(table,[{str:'A',x:10,y:85,fontSize:12,color:'FFFFFF'}],{fills:[]});
  expect(table.cellStyles[0][0].font.color).toBe(undefined);
});
test('stroked rectangles transfer real border colour', () => {
  const paint=readExcelPaint(paintOps([58,[0,0,255]],[91,[[19],[0,80,100,20]]],[20,[]]),[]);
  const table={rows:[['A']],colXs:[0,100],rowBands:[[100,80]]};
  styleExcelTable(table,[],paint);
  expect(Object.keys(table.cellStyles[0][0].border).length).toBe(4);
  expect(table.cellStyles[0][0].border.top.color.argb).toBe('FF0000FF');
});

test('borderless full-row stripe applies but a one-word highlight does not', () => {
  const make=()=>({rows:[['Item','Qty']],colCenters:[20,120],rowBands:[[100,80]]});
  const items=[{str:'Item',x:10,y:85,width:25,fontSize:12},{str:'Qty',x:110,y:85,width:20,fontSize:12}];
  const table=make();styleExcelTable(table,items,{fills:[{bounds:[0,80,140,100],color:'336699'}]});
  expect(table.cellStyles[0].map(s=>s.fill.fgColor.argb)).toEqual(['FF336699','FF336699']);
  const highlighted=make();styleExcelTable(highlighted,items,{fills:[{bounds:[0,80,40,100],color:'FFFF00'}]});
  expect(highlighted.cellStyles[0][0].fill).toBe(undefined);
});
test('form placement and quarter-turn rotation preserve rectangle bounds', () => {
  const ops=paintOps([74,[[1,0,0,1,10,20],[0,0,100,100]]],[59,[20,40,60]],
    [91,[[19],[0,0,30,40]]],[22,[]],[75,[]]);
  const paint=readExcelPaint(ops,[],[0,1,-1,0,200,0]);
  expect(paint.fills[0]).toEqual({bounds:[140,10,180,40],color:'14283C'});
});
// A table going on at the top of the next page without its heading, read by
// the previous table's columns (experiment 2, 2027-01-01): income and expense
// filled in turn stay two columns; a first line with no amount, or a line
// that doesn't fit, ends it.
test('continuation rows are read by the previous table\'s columns; a heading line or a misfit ends them', () => {
  const carry = { colStarts: [50, 130, 280, 370, 460], colEnds: [102, 150, 340, 430, 520], colCenters: [50, 130, 304, 395, 480] };
  const row = (y, d, m, inc, exp, bal) => ({ y, items: [{ str: d, x: 50, width: 52 }, { str: m, x: 130, width: 10 },
    ...(inc ? [{ str: inc, x: 340 - inc.length * 5, width: inc.length * 5 }] : []),
    ...(exp ? [{ str: exp, x: 430 - exp.length * 5, width: exp.length * 5 }] : []),
    { str: bal, x: 520 - bal.length * 5, width: bal.length * 5 }] });
  const lines = [row(780, '2026-12-16', '餐饮', '1,361.77', '', '23,293.16'), row(764, '2026-12-17', '退款', '', '852.67', '22,440.49'),
    row(748, '2026-12-18', '交通', '', '683.02', '21,757.47'), { y: 700, items: [{ str: 'Total over every page of this statement', x: 50, width: 400 }] }];
  const got = _p2eContinueColumns(lines, carry);
  expect(got.rows.length).toBe(3);
  expect(got.rows[0]).toEqual(['2026-12-16', '餐饮', '1,361.77', '', '23,293.16']);
  expect(got.rows[1]).toEqual(['2026-12-17', '退款', '', '852.67', '22,440.49']);
  expect(got.endIdx).toBe(2);
  const heading = [{ y: 800, items: [{ str: '日期', x: 50, width: 20 }, { str: '摘要', x: 130, width: 20 }] }, ...lines];
  expect(_p2eContinueColumns(heading, carry)).toBe(null);
  expect(_p2eContinueColumns(lines, { ...carry, colXs: [1, 2] })).toBe(null);
});

test('optional formatting work is bounded without changing a large table', () => {
  const table={rows:Array.from({length:2000},()=>['42']),colXs:[0,100],rowBands:Array.from({length:2000},()=>[100,80])};
  styleExcelTable(table,Array.from({length:2000},()=>({str:'42',x:10,y:85})),{fills:[]});
  expect(table.cellStyles).toBe(undefined);expect(table.rows.length).toBe(2000);
});

test('a curve does not invent a straight border from its old start point', () => {
  const paint=readExcelPaint(paintOps([91,[[13,15,14],[0,80,0,80,100,80,100,100,0,100]]],[20,[]]),[]);
  expect(paint.rules).toEqual([]);
});

// ── Summary ────────────────────────────────────────────────
console.log(`\n${'─'.repeat(40)}`);
console.log(`Tests: ${passed + failed} | ✓ ${passed} | ${failed > 0 ? '✗ ' + failed : '0 failed'}`);
if (failed > 0) process.exit(1);
