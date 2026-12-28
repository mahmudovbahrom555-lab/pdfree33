// SPDX-License-Identifier: AGPL-3.0-only
// js/excel2pdfCore.js — Excel → PDF: CSV cells, a cell's text as Excel shows
// it, and the page plan (2026-12-23)
import { createRequire } from 'module';
import { parseCsv, csvDelimiter, cellText, excelSerial, planPages, MIN_TEXT_PT, rangeOf, sheetModels, workbookPrintAreas } from '../js/excel2pdfCore.js';

const require = createRequire(import.meta.url);
const ssf = require('./fixtures/excel2pdf/ssf-0.11.2.cjs');

let passed = 0, failed = 0;
function eq(name, got, want) {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name}: got ${a}, want ${b}`); }
}

console.log('\nexcel2pdf — CSV:');
eq('comma, quotes, a doubled quote, a line break inside quotes',
  parseCsv('Name,Note\n"Smith, J","said ""hi""\nthen left"\n'),
  [['Name', 'Note'], ['Smith, J', 'said "hi"\nthen left']]);
eq('a BOM and semicolons (a European CSV, comma as the decimal mark)',
  parseCsv('﻿Artikel;Preis\nTee;3,50\r\nKaffee;4,20'),
  [['Artikel', 'Preis'], ['Tee', '3,50'], ['Kaffee', '4,20']]);
eq('tabs', parseCsv('a\tb\tc\n1\t2\t3\n'), [['a', 'b', 'c'], ['1', '2', '3']]);
eq('Chinese text, an empty cell kept', parseCsv('姓名,成绩,备注\n张三,95,\n'), [['姓名', '成绩', '备注'], ['张三', '95', '']]);
eq('a comma inside a semicolon file does not decide the delimiter', csvDelimiter('a;b;c\n"1,5";2;3\n4;5;6'), ';');

console.log('\nexcel2pdf — a cell as Excel shows it:');
eq('#,##0.00', cellText(1234.5, '#,##0.00', ssf), '1,234.50');
eq('0%', cellText(0.25, '0%', ssf), '25%');
eq('0.00%', cellText(0.1234, '0.00%', ssf), '12.34%');
eq('#,##0 rounds', cellText(9999.6, '#,##0', ssf), '10,000');
eq('General keeps 0.1 + 0.2 short', cellText(0.1 + 0.2, null, ssf), '0.3');
eq('a Date with a date format', cellText(new Date(Date.UTC(2024, 2, 1)), 'd-mmm-yy', ssf), '1-Mar-24');
eq('a Chinese date format', cellText(new Date(Date.UTC(2024, 2, 1)), 'yyyy"年"m"月"d"日"', ssf), '2024年3月1日');
eq('a Date with no format', cellText(new Date(Date.UTC(2024, 11, 23)), null, ssf), '2024-12-23');
eq('a currency', cellText(12.5, '[$€-407] #,##0.00', ssf), '€ 12.50');
eq('a negative in brackets', cellText(-42, '#,##0;(#,##0)', ssf), '(42)');
eq('a formula shows its cached result, formatted', cellText({ formula: 'SUM(A1:A2)', result: 1500 }, '#,##0', ssf), '1,500');
eq('a formula with no cached result is empty, never recomputed', cellText({ formula: 'A1*2' }, null, ssf), '');
eq('rich text joined', cellText({ richText: [{ text: 'Total ' }, { text: 'due', font: { bold: true } }] }, null, ssf), 'Total due');
eq('a hyperlink shows its text', cellText({ text: 'pdfree.io', hyperlink: 'https://pdfree.io' }, null, ssf), 'pdfree.io');
eq('an error value', cellText({ error: '#DIV/0!' }, null, ssf), '#DIV/0!');
eq('a boolean', cellText(true, null, ssf), 'TRUE');
eq('the 1904 date system', Math.round(excelSerial(new Date(Date.UTC(2024, 2, 1)), true)), 45352 - 1462);

console.log('\nexcel2pdf — worksheet print areas:');
const nameAttribute = name => ({ getAttribute: () => name });
const namedArea = (index, textContent) => ({
  textContent,
  getAttribute: key => key === 'localSheetId' ? index : '_xlnm.Print_Area',
});
const xml = {
  getElementsByTagNameNS: (_, name) => name === 'sheet'
    ? [nameAttribute("Quarter, East's copy"), nameAttribute('Other')]
    : [
        namedArea('0', "'Quarter, East''s copy'!$B$3:$C$4,'Quarter, East''s copy'!$F$7:$G$8"),
        namedArea('0', "'Quarter, East''s copy'!$I$2:$I$8"),
        namedArea('1', '#REF!'),
      ],
};
eq('keeps every area in order, handles quoted names, rejects an invalid area',
  [...workbookPrintAreas(xml)], [["Quarter, East's copy", ['B3:C4', 'F7:G8', 'I2:I8'].map(rangeOf)], ['Other', []]]);
eq('whole-row print area', rangeOf('$3:$4'), { left: 0, top: 2, right: 16383, bottom: 3 });
eq('whole-column print area', rangeOf('$B:$C'), { left: 1, top: 0, right: 2, bottom: 1048575 });
const printedData = [
  [3, 2, 'North'], [5, 4, 'خارج الطباعة'], [5, 5, { formula: '1+2' }], [7, 6, 'South'],
];
const fakeSheet = {
  name: 'Quarter, East',
  pageSetup: { printArea: 'B3:C4&&F7:G8' },
  eachRow: (_, fn) => printedData.forEach(([row, column, value]) => fn({ eachCell: (_, cell) => cell({ value }, column) }, row)),
  getRow: () => ({}),
  getColumn: () => ({}),
};
const notes = new Set();
const sections = sheetModels(fakeSheet, ssf, {}, notes);
eq('both areas convert locally even with omitted RTL cells and uncached formulas between them',
  [sections.map(section => section.grid[0][0].text), [...notes]], [['North', 'South'], []]);
eq('an explicit unreadable print area never falls back to the whole sheet',
  sheetModels(fakeSheet, ssf, { printAreas: [] }).length, 0);

console.log('\nexcel2pdf — the page plan:');
const narrow = planPages([80, 80, 80], Array(10).fill(15));
eq('a narrow short table: portrait, full size, one page', [narrow.landscape, narrow.scale, narrow.pages.length], [false, 1, 1]);
const wide = planPages(Array(12).fill(60), Array(10).fill(15));
eq('12 columns of 60 pt (720 pt): landscape', wide.landscape, true);
eq('… every column on the page, at full size (never enlarged)', [wide.pages.map(p => p.cols), wide.scale], [[[0, 12]], 1]);
const wider = planPages(Array(16).fill(60), Array(10).fill(15));
eq('16 columns of 60 pt: landscape, scaled down to fit the width', Math.round(wider.scale * 1000) / 1000, Math.round(((841.89 - 72) / 960) * 1000) / 1000);
const long = planPages([100, 100], Array(200).fill(15));
eq('200 rows: several pages, header repeated after the first', [long.pages.length > 1, long.pages[0].repeatRows, long.pages[1].repeatRows], [true, null, [0, 1]]);
eq('… every row on exactly one page', long.pages.reduce((n, p) => n + p.rows[1] - p.rows[0], 0), 200);
const huge = planPages(Array(40).fill(70), Array(30).fill(15), { bodyPt: 11 });
eq('40 columns of 70 pt: never below the readable size', huge.scale * 11 >= MIN_TEXT_PT - 1e-9, true);
eq('… split into column strips, all columns kept', [huge.pages.length > 1, huge.pages.flatMap(p => [p.cols]).reduce((n, [a, b]) => n + (b - a), 0) >= 40], [true, true]);
eq('… the narrow first column repeated on later strips', huge.pages.filter(p => p.cols[0] > 0).every(p => p.repeatCol), true);
const forced = planPages(Array(12).fill(60), Array(5).fill(15), { orientation: 'portrait' });
eq('the file\'s portrait is kept', forced.landscape, false);
const fit1 = planPages(Array(20).fill(70), Array(5).fill(15), { fitToWidth: 1, bodyPt: 11 });
eq('the file\'s "fit to 1 page wide" is kept below the readable size: one strip', [fit1.pages.length, fit1.scale < MIN_TEXT_PT / 11], [1, true]);
const fit1huge = planPages(Array(40).fill(70), Array(5).fill(15), { fitToWidth: 1, bodyPt: 11 });
eq('… but never below half of it (then strips)', [fit1huge.scale >= MIN_TEXT_PT / 11 / 2 - 1e-9, fit1huge.pages.length > 1], [true, true]);
const actual = planPages(Array(12).fill(60), Array(5).fill(15), { fit: 'actual' });
eq('actual size: no scaling, portrait, strips', [actual.scale, actual.landscape, actual.pages.length > 1], [1, false, true]);
const letter = planPages([80], [15], { paper: 'letter' });
eq('Letter paper', letter.paper, [612, 792]);

console.log(`\n${'─'.repeat(40)}\nTests: ${passed + failed} | ✓ ${passed} | ${failed} failed`);
if (failed) process.exit(1);
