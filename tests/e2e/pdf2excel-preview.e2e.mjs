// SPDX-License-Identifier: AGPL-3.0-only
// ============================================================
//  tests/e2e/pdf2excel-preview.e2e.mjs — PDF→Excel result preview
//  (2026-11-17).
//
//  The file still downloads by itself like every tool's result; the card
//  shows the first rows of each table next to it. The number format
//  (Auto / comma / dot) decides how "1,234" is read: Auto follows the
//  table's own unambiguous numbers ("12,50" ⇒ comma is decimal ⇒ 1.234),
//  a choice overrides them. Changing the format hides the old result.
//  Values are read from the downloaded .xlsx itself.
//
//  Run: node tests/e2e/pdf2excel-preview.e2e.mjs   (dist/ served on :8934)
// ============================================================

import { chromium } from 'playwright';
import JSZip from 'jszip';
import { PDFDocument, StandardFonts, concatTransformationMatrix, degrees, rgb } from 'pdf-lib';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE_URL = process.env.PDFREE_BASE_URL || 'http://localhost:8934';
const PDF = path.join(__dirname, '..', 'fixtures', 'pdf2excel', 'amounts.pdf');

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); failed++; }
}

// Cell values keyed by address.
async function cells(file, sheet = 1) {
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  const shared = [...((await zip.file('xl/sharedStrings.xml')?.async('string')) ?? '').matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map(m => m[1]);
  const xml = await zip.file(`xl/worksheets/sheet${sheet}.xml`).async('string');
  const out = {};
  for (const m of xml.matchAll(/<c r="([A-Z]+\d+)"([^>]*?)(?:\/>|>(.*?)<\/c>)/g)) {
    const v = /<v>([^<]*)<\/v>/.exec(m[3] ?? '')?.[1];
    if (v === undefined) continue;
    out[m[1]] = /t="s"/.test(m[2]) ? shared[+v] : Number(v);
  }
  return out;
}

const browser = await chromium.launch(process.env.PDFREE_BROWSER_CHANNEL ? {channel:process.env.PDFREE_BROWSER_CHANNEL} : {});

async function convert(page) {
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 60000 }),
    page.click('#mergeBtn'),
  ]);
  const file = path.join(fs.mkdtempSync('/tmp/p2e-'), 'out.xlsx');
  await download.saveAs(file);
  await page.waitForSelector('#p2ePreview', { state: 'visible', timeout: 10000 });
  return file;
}

async function open(viewport, input = PDF, hasTouch = false) {
  const page = await (await browser.newContext({ serviceWorkers: 'block', acceptDownloads: true, hasTouch, ...(viewport ? { viewport } : {}) })).newPage();
  if (process.env.PDFREE_EXCELJS_PATH) await page.route('**/exceljs@4.4.0/dist/exceljs.min.js', route => route.fulfill({path:process.env.PDFREE_EXCELJS_PATH,contentType:'application/javascript',headers:{'access-control-allow-origin':'*'}}));
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(BASE_URL + '/pdf-to-excel/', { waitUntil: 'load' });
  await page.setInputFiles('#fileInput', input);
  await page.waitForFunction(() => !document.querySelector('#mergeBtn')?.disabled, null, { timeout: 30000 });
  await page.waitForTimeout(800);
  return { page, errors };
}

await test('the XLSX downloads by itself and the preview shows the table', async () => {
  const { page, errors } = await open();
  const file = await convert(page);
  const preview = await page.$eval('#p2ePreview', el => el.innerText);
  if (!/Paper/.test(preview) || !/Ink/.test(preview)) throw new Error(`preview: ${preview.slice(0, 200)}`);
  const c = await cells(file);
  // Auto: "12,50" in the same table says the comma is decimal
  if (c.B2 !== 1.234 || c.B3 !== 12.5) throw new Error(`Auto read B2=${c.B2} B3=${c.B3}`);
  if (errors.length) throw new Error(errors.join('; '));
});

await test('choosing "dot" hides the old result; converting again reads 1,234 as 1234', async () => {
  const { page } = await open();
  await convert(page);
  await page.selectOption('#p2eDecimalSeparator', 'dot');
  if (await page.isVisible('#successCard')) throw new Error('old result still shown after the format changed');
  const c = await cells(await convert(page));
  if (c.B2 !== 1234 || c.B3 !== 12.5) throw new Error(`dot read B2=${c.B2} B3=${c.B3}`);
});

// One spreadsheet table printed to PDF (LibreOffice, 2 pages): its heading
// repeated on each page, "Sheet1" above and "Page N of 2" below. Production
// gave one sheet per page and the heading on the Text sheet (2026-11-25).
await test('a spreadsheet printed over 2 pages comes back as ONE table, its heading in row 1', async () => {
  const { page } = await open(null, path.join(__dirname, '..', 'fixtures', 'pdf2excel', 'printed-sheet.pdf'));
  const file = await convert(page);
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  const names = [...(await zip.file('xl/workbook.xml').async('string')).matchAll(/<sheet [^>]*name="([^"]+)"/g)].map(m => m[1]);
  if (names.filter(n => n.startsWith('Table')).length !== 1) throw new Error(`sheets: ${names.join(', ')}`);
  const c = await cells(file);
  if (c.A1 !== 'ID' || c.F1 !== 'Rate') throw new Error(`heading A1=${c.A1} F1=${c.F1}`);
  if (c.A2 !== 1000 || c.A61 !== 1059 || c.A62 !== undefined) throw new Error(`rows A2=${c.A2} A61=${c.A61} A62=${c.A62}`);
});

// A statement continued on page 2 without its heading, income and expense
// filled only now and then (experiment 2, 2027-01-01): page 2 broke into
// four-column pieces and Text lines — 6 of 20 rows lost, income and expense in
// one column. Now one table: row 42 is page 2's first row, its income in C,
// its expense column D empty; row 61 the last, an expense in D.
await test('a statement continued without its heading comes back as ONE table, income and expense apart', async () => {
  const { page } = await open(null, path.join(__dirname, '..', 'fixtures', 'pdf2excel', 'statement-no-repeat-header.pdf'));
  const file = await convert(page);
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  const names = [...(await zip.file('xl/workbook.xml').async('string')).matchAll(/<sheet [^>]*name="([^"]+)"/g)].map(m => m[1]);
  if (names.filter(n => n.startsWith('Table')).length !== 1) throw new Error(`sheets: ${names.join(', ')}`);
  const c = await cells(file);
  if (c.C42 !== 1361.77 || (c.D42 ?? '') !== '' || c.E42 !== 23293.16) throw new Error(`row 42: ${JSON.stringify([c.A42, c.B42, c.C42, c.D42, c.E42])}`);
  if (c.D61 !== 623.54 || c.E61 !== 29889.61 || c.A62 !== undefined) throw new Error(`row 61: ${JSON.stringify([c.C61, c.D61, c.E61, c.A62])}`);
});

await test('Chinese invoice cells use the supplied character and keep wrapped text in one cell', async () => {
  const directory = path.join(__dirname, '..', 'corpus', 'groundtruth', 'tables');
  for (const [layout, lineBreak] of [['plain', ''], ['ruled', '\n']]) {
    const { page } = await open(null, path.join(directory, `zh-CN-${layout}.pdf`));
    const values = await cells(await convert(page));
    if (values.A8 !== '透明胶带' || values.A9 !== `带不干胶封条的A4大号邮寄信${lineBreak}封`) {
      throw new Error(`${layout}: item cells: ${JSON.stringify([values.A8, values.A9])}`);
    }
    if (values.B9 !== 100 || values.D9 !== 85 || values.D10 !== 2316) {
      throw new Error(`${layout}: wrapped item quantities or totals were shifted`);
    }
    await page.context().close();
  }
});

// A table too wide for the page (LibreOffice, 10 columns, A4): ID and Q1–Q5 on
// pages 1–2, Q6–Q9 on pages 3–4, the same rows at the same heights. The
// second band is numbers only: its labels must sit over their own numbers.
await test('a wide spreadsheet printed in two column bands comes back as ONE table of 10 columns', async () => {
  const { page } = await open(null, path.join(__dirname, '..', 'fixtures', 'pdf2excel', 'printed-wide.pdf'));
  const file = await convert(page);
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  const names = [...(await zip.file('xl/workbook.xml').async('string')).matchAll(/<sheet [^>]*name="([^"]+)"/g)].map(m => m[1]);
  if (names.filter(n => n.startsWith('Table')).length !== 1) throw new Error(`sheets: ${names.join(', ')}`);
  const c = await cells(file);
  const head = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'].map(col => c[col + '1']);
  if (head.join() !== 'ID,Q1,Q2,Q3,Q4,Q5,Q6,Q7,Q8,Q9') throw new Error(`heading ${head.join()}`);
  const r2 = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'].map(col => c[col + '2']);
  if (r2.join() !== '1000,5306,2472,6469,792,1187,8780,1543,5992,9549') throw new Error(`row 2 ${r2.join()}`);
  if (c.A61 !== 1059 || c.J61 !== 18 || c.A62 !== undefined) throw new Error(`last row A61=${c.A61} J61=${c.J61}`);
  const summary = await page.locator('#p2ePreview summary').first().innerText();
  if (!summary.includes('1-4')) throw new Error(`page range: ${summary}`);
});

// Later bands that hold one long text column each (2026-12-24, a council's
// 633-page payment list): no table on those pages, only lines at the rows'
// heights. Two bands of text after Order | Qty (LibreOffice, 9 pages).
await test('a wide sheet whose later bands are single text columns comes back as ONE table of 4 columns', async () => {
  const { page } = await open(null, path.join(__dirname, '..', 'fixtures', 'pdf2excel-strips', 'orders-wide.pdf'));
  const file = await convert(page);
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  const names = [...(await zip.file('xl/workbook.xml').async('string')).matchAll(/<sheet [^>]*name="([^"]+)"/g)].map(m => m[1]);
  if (names.join() !== 'Table 1') throw new Error(`sheets: ${names.join(', ')}`);
  const c = await cells(file);
  if ([c.A1, c.B1, c.C1, c.D1].join() !== 'Order,Qty,Customer,Delivery address') throw new Error(`heading ${[c.A1, c.B1, c.C1, c.D1]}`);
  if (c.A121 !== 'A1120' || !/ Ltd$/.test(c.C121) || !/ 120$/.test(c.D121) || c.A122 !== undefined) throw new Error(`last row ${[c.A121, c.C121, c.D121]}`);
});

// A sheet printed "fit to width" (LibreOffice, 16 columns, 5.2 pt text) — the
// detector's distances are in points, so rows merged and columns ran together:
// no table, or columns in pairs (2026-11-26). The page is now read enlarged.
await test('a spreadsheet printed "fit to width" in small print comes back as ONE table of 16 columns', async () => {
  const { page } = await open(null, path.join(__dirname, '..', 'fixtures', 'pdf2excel', 'printed-fit.pdf'));
  const file = await convert(page);
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  const names = [...(await zip.file('xl/workbook.xml').async('string')).matchAll(/<sheet [^>]*name="([^"]+)"/g)].map(m => m[1]);
  if (names.filter(n => n.startsWith('Table')).length !== 1) throw new Error(`sheets: ${names.join(', ')}`);
  const c = await cells(file);
  const head = ['A','B','C','D','E','F','G','H','I','J','K','L','M','N','O','P'].map(col => c[col + '1']).join();
  if (head !== 'ID,C1,C2,C3,C4,C5,C6,C7,C8,C9,C10,C11,C12,C13,C14,C15') throw new Error(`heading ${head}`);
  if (['A','B','C','D','E','F','G','H','I','J','K','L','M','N','O','P'].map(col => c[col + '2']).join() !== '5000,7511,9271,7729,7502,8420,9723,3211,3125,8487,7894,3150,1642,7416,5070,2423') throw new Error('row 2 wrong');
  if (c.A131 !== 5129 || c.P131 !== 5585 || c.A132 !== undefined) throw new Error(`last row A=${c.A131} P=${c.P131}`);
});

await test('a two-row heading (LibreOffice print, "Costs" over B–D, "Sales" over E–F) keeps both rows, frozen below them', async () => {
  const { page } = await open(null, path.join(__dirname, '..', 'fixtures', 'pdf2excel', 'printed-groups.pdf'));
  const file = await convert(page);
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  const names = [...(await zip.file('xl/workbook.xml').async('string')).matchAll(/<sheet [^>]*name="([^"]+)"/g)].map(m => m[1]);
  if (names.join() !== 'Table 1') throw new Error(`sheets: ${names.join(', ')}`);
  const c = await cells(file);
  const row = r => ['A','B','C','D','E','F'].map(col => c[col + r] ?? '').join();
  if (row(1) !== ',Costs,,,Sales,') throw new Error(`group row ${row(1)}`);
  if (row(2) !== 'ID,Rent,Staff,Travel,Units,Revenue') throw new Error(`heading ${row(2)}`);
  if (c.A3 !== 2000 || c.A72 !== 2069 || c.A73 !== undefined) throw new Error(`rows A3=${c.A3} A72=${c.A72}`);
  const xml = await zip.file('xl/worksheets/sheet1.xml').async('string');
  if (!/ySplit="2"/.test(xml) || !/<autoFilter ref="A2:F72"/.test(xml)) throw new Error('not frozen/filtered below both heading rows');
});

async function tableInput(tables, ruled, { boldFirstRow = ruled } = {}) {
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  for (const rows of tables) {
    const page = pdf.addPage([400, 740]);
    const top = 700, left = 36, width = 104, height = 18;
    rows.forEach((row, r) => {
      row.forEach((value, c) => {
        if (value === '') return;
        const font = boldFirstRow && r === 0 ? bold : regular;
        page.drawText(String(value), { x: left + c * width + 6, y: top - r * height - 13, size: 10, font });
      });
    });
    if (!ruled) continue;
    for (let r = 0; r <= rows.length; r++) {
      const y = top - r * height;
      page.drawLine({ start: { x: left, y }, end: { x: left + rows[0].length * width, y }, thickness: 0.8 });
    }
    for (let c = 0; c <= rows[0].length; c++) {
      const x = left + c * width;
      page.drawLine({ start: { x, y: top }, end: { x, y: top - rows.length * height }, thickness: 0.8 });
    }
  }
  return { name: 'records.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) };
}

await test('a multipage table without headings keeps every amount numeric and each record on one sheet', async () => {
  const rows = Array.from({ length: 75 }, (_, i) => [
    new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10),
    String(i + 1).padStart(5, '0'),
    i === 0 ? '12,50' : '1,234',
  ]);
  const input = await tableInput([rows.slice(0, 34), rows.slice(34, 68), rows.slice(68)], true, { boldFirstRow: false });
  const { page } = await open(null, input);
  const file = await convert(page);
  const values = await cells(file);
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  if (zip.file('xl/worksheets/sheet2.xml')) throw new Error('the table split across Excel sheets');
  for (const [i, [date, code]] of rows.entries()) {
    const row = i + 1;
    const serial = (Date.parse(date) - Date.UTC(1899, 11, 30)) / 86400000;
    if (values[`A${row}`] !== serial || values[`B${row}`] !== code || values[`C${row}`] !== (i === 0 ? 12.5 : 1.234)) {
      throw new Error(`wrong date, code or amount on Excel row ${row}: ${JSON.stringify([values[`A${row}`], values[`B${row}`], values[`C${row}`]])}`);
    }
  }
  if (Object.keys(values).length !== rows.length * 3) throw new Error('extra or missing cells in the download');
  const xml = await zip.file('xl/worksheets/sheet1.xml').async('string');
  if (/<autoFilter|state="frozen"/.test(xml)) throw new Error('the first record is treated as a heading');
  if (await page.locator('#p2ePreview th').count()) throw new Error('the preview treats the first record as a heading');
  const preview = await page.locator('#p2ePreview tbody tr').first().locator('td').allTextContents();
  if (preview.join('|') !== '2026-01-01|00001|12.5') throw new Error(`preview values: ${preview.join(', ')}`);
});

await test('unbolded year labels remain headers when the rows below contain numbers', async () => {
  const rows = [['Region', '2024', '2025'], ['North', 32, 45], ['East', 64, 55], ['West', 11, 14]];
  const { page } = await open(null, await tableInput([rows], true, { boldFirstRow: false }));
  const values = await cells(await convert(page));
  if (values.B1 !== '2024' || values.C1 !== '2025' || values.B2 !== 32) throw new Error('the year labels lost their header type');
  const headings = await page.locator('#p2ePreview thead th').allTextContents();
  if (headings.join('|') !== rows[0].join('|')) throw new Error(`preview headings: ${headings.join(', ')}`);
});

await test('a borderless export keeps identical entries and their order on the same page', async () => {
  const rows = [['Cable', 4, 18], ['Adapter', 6, 30], ['Cable', 4, 18], ['Case', 7, 21], ['Adapter', 6, 30]];
  const { page } = await open(null, await tableInput([rows], false));
  const values = await cells(await convert(page));
  const actual = Object.values(values).map(String);
  if (actual.join('|') !== rows.flat().join('|')) throw new Error(`downloaded cells: ${actual.join(', ')}`);
});

await test('a repeated ID in a printed column band cannot overwrite either record', async () => {
  const ids = Array.from({ length: 30 }, (_, r) => 1200 + r);
  const left = [['ID', 'Item', 'Qty'], ...ids.map(id => [id, 'Cable', 4])];
  const right = [['ID', 'Status', 'Tax'], ...ids.map(id => [id, 'Paid', 36])];
  right.splice(12, 0, [1210, 'Awaiting refund', 58]);
  const { page } = await open(null, await tableInput([left, right], true));
  const file = await convert(page);
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  const workbook = await zip.file('xl/workbook.xml').async('string');
  if (!workbook.includes('name="Table 2"')) throw new Error('ambiguous bands were joined');
  const actual = Object.values(await cells(file, 2)).map(String);
  if (actual.join('|') !== right.flat().join('|')) throw new Error('the right band lost or changed cells');
});

await test('phone 390×844: downloads by itself, preview visible', async () => {
  const { page } = await open({ width: 390, height: 844 });
  const c = await cells(await convert(page));
  if (c.A2 !== 'Paper') throw new Error(`A2=${c.A2}`);
});

async function documentWithTwoTables(rotated = false) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  pdf.addPage([600, 800]).drawText('FIRST PAGE NOTE', { x: 50, y: 700, font, size: 12 });
  const source = pdf.addPage(rotated ? [800, 600] : [600, 800]);
  if (rotated) {
    source.setRotation(degrees(90));
    source.pushOperators(concatTransformationMatrix(0, 1, -1, 0, 800, 0));
  }
  for (const [left, label] of [[40, 'Selected'], [320, 'Outside']]) {
    const top = 620, width = 96, height = 24;
    const rows = [['Item', 'Amount'], [`${label} pen`, '12.50'], [`${label} ink`, '7'], [`${label} pad`, '22.75']];
    rows.forEach((row, r) => row.forEach((text, c) => {
      source.drawRectangle({ x: left + c * width, y: top - (r + 1) * height, width, height,
        color: r === 0 ? rgb(.2, .4, .6) : rgb(1, 1, 1), borderColor: rgb(0, 0, 0), borderWidth: .8 });
      source.drawText(text, { x: left + c * width + 6, y: top - r * height - 16, size: 11,
        font: r === 0 ? bold : font, color: r === 0 ? rgb(1, 1, 1) : rgb(0, 0, 0) });
    }));
  }
  source.drawText('OUTSIDE AREA NOTE', { x: 45, y: 380, font, size: 12 });
  return { name: 'two-tables.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) };
}

async function areaPreview(page) {
  await page.locator('#p2eAreaPicker summary').click();
  const pageNumber = page.locator('#p2eAreaPage');
  await pageNumber.fill('2');
  await pageNumber.press('Tab');
  const preview = page.locator('#p2eAreaPreview canvas[data-page="2"]');
  await preview.scrollIntoViewIfNeeded();
  return preview;
}

async function selectArea(page, preview, corners, touch = false) {
  await preview.evaluate(el => el.scrollIntoView({ block: 'center' }));
  const bounds = await preview.boundingBox();
  const [from, to] = corners.map(([x, y]) => ({ x: bounds.x + x * bounds.width, y: bounds.y + y * bounds.height }));
  if (touch) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [to] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
  } else {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 4 });
    await page.mouse.up();
  }
  await page.waitForFunction(() => document.getElementById('p2eAreaSelection')?.textContent.includes('page 2'));
}

async function checkAreaWorkbook(file) {
  const values = await cells(file);
  if (values.A2 !== 'Selected pen' || values.B2 !== 12.5 || values.B4 !== 22.75 || values.A5 !== undefined) {
    throw new Error(`Selected cells: ${JSON.stringify(values)}`);
  }
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  const sheets = await zip.file('xl/workbook.xml').async('string');
  const strings = await zip.file('xl/sharedStrings.xml').async('string');
  const styles = await zip.file('xl/styles.xml').async('string');
  if ((sheets.match(/<sheet /g) || []).length !== 1 || /Outside|OUTSIDE|FIRST PAGE/.test(strings)) {
    throw new Error('The workbook contains data outside the selected table.');
  }
  if (!styles.includes('FF336699') || !styles.includes('FFFFFFFF')) throw new Error('The selected table lost its colors.');
}

const tableCorners = [[0.055, 0.20], [0.42, 0.38]];

await test('selecting one table on page two exports only its cells, and clearing the area restores the whole PDF', async () => {
  const { page, errors } = await open(null, await documentWithTwoTables());
  await selectArea(page, await areaPreview(page), tableCorners);
  await checkAreaWorkbook(await convert(page));
  await page.locator('#p2eAreaClear').click();
  if (await page.isVisible('#successCard')) throw new Error('Old selected-area workbook remains active.');
  const full = await JSZip.loadAsync(fs.readFileSync(await convert(page)));
  const strings = await full.file('xl/sharedStrings.xml').async('string');
  if (!strings.includes('FIRST PAGE NOTE') || !strings.includes('Outside pen')) {
    throw new Error('Clearing the selection did not restore the full export.');
  }
  if (errors.length) throw new Error(errors.join('; '));
  await page.context().close();
});

await test('phone touch selection on a rotated source page exports the same table', async () => {
  const { page } = await open({ width: 390, height: 664 }, await documentWithTwoTables(true), true);
  await selectArea(page, await areaPreview(page), tableCorners, true);
  await checkAreaWorkbook(await convert(page));
  await page.context().close();
});

await test('the table area can be selected with the keyboard', async () => {
  const { page } = await open(null, await documentWithTwoTables());
  await areaPreview(page);
  const surface = page.locator('#p2eAreaPreview');
  await surface.focus();
  for (let i = 0; i < 18; i++) await surface.press('ArrowLeft');
  for (let i = 0; i < 12; i++) await surface.press('ArrowUp');
  await surface.press('Enter');
  for (let i = 0; i < 15; i++) await surface.press('ArrowRight');
  for (let i = 0; i < 8; i++) await surface.press('ArrowDown');
  await surface.press('Enter');
  await checkAreaWorkbook(await convert(page));
  await page.context().close();
});

await test('a selected area without text shows an error and produces no XLSX', async () => {
  const { page } = await open(null, await documentWithTwoTables());
  await selectArea(page, await areaPreview(page), [[0.38, 0.78], [0.60, 0.89]]);
  let downloaded = false;
  page.on('download', () => { downloaded = true; });
  await page.click('#mergeBtn');
  await page.waitForFunction(() => document.getElementById('toast')?.textContent.includes('No extractable text in this area'));
  if (downloaded || await page.isVisible('#successCard')) throw new Error('An empty area generated an output.');
  await page.context().close();
});

await test('Arabic item names keep their original word boundaries in tables', async () => {
  const directory = path.join(__dirname, '..', 'corpus', 'groundtruth', 'tables');
  for (const layout of ['plain', 'ruled']) {
    for (const digits of ['', '-arab']) {
      const name = `ar-${layout}${digits}`;
      const { page } = await open(null, path.join(directory, `${name}.pdf`));
      const result = await cells(await convert(page));
      const lineBreak = layout === 'ruled' ? '\n' : ' ';
      if (result.E8 !== 'شريط لاصق شفاف' || result.E9 !== `مغلفات بريدية كبيرة مقاس A4 مع شريط${lineBreak}لاصق`) {
        throw new Error(`${name}: item cells: ${JSON.stringify([result.E8, result.E9])}`);
      }
      if (result.D9 !== 100 || result.C9 !== 0.85 || result.B9 !== 85 || result.B10 !== 2316) {
        throw new Error(`${name}: numbers were changed or shifted`);
      }
      await page.context().close();
    }
  }
});

await test('source fills, text colour and size reach a valid XLSX without changing numbers', async () => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const source = pdf.addPage([400,400]);
  [['Item','Qty'],['Paper','42'],['Ink','7']].forEach((row,r) => {
    row.forEach((text,c) => {
      source.drawRectangle({x:40+c*140,y:320-r*30,width:140,height:30,
        color:r===0 ? rgb(0.2,0.4,0.6) : rgb(1,1,1),borderColor:rgb(0,0,0),borderWidth:1});
      source.drawText(text,{x:45+c*140,y:330-r*30,size:12,font:r===0?bold:font,
        color:r===0?rgb(1,1,1):rgb(0,0,0)});
    });
  });
  const input={name:'styles.pdf',mimeType:'application/pdf',buffer:Buffer.from(await pdf.save())};
  const {page,errors}=await open(undefined,input);
  const file=await convert(page);
  const zip=await JSZip.loadAsync(fs.readFileSync(file));
  const styles=await zip.file('xl/styles.xml').async('string');
  if (!styles.includes('FF336699') || !styles.includes('FFFFFFFF')) throw new Error('source header colours missing');
  if (!styles.includes('<sz val="12"')) throw new Error('source font size missing');
  for (const match of styles.matchAll(/rgb="([^"]*)"/g)) if (!/^[0-9A-F]{8}$/i.test(match[1])) throw new Error('invalid XLSX colour: '+match[1]);
  const c=await cells(file);
  if(c.B2!==42||c.B3!==7)throw new Error('numeric cells changed');
  const paint=await page.locator('#p2ePreview th').first().evaluate(el=>({background:getComputedStyle(el).backgroundColor,color:getComputedStyle(el).color}));
  if(paint.background!=='rgb(51, 102, 153)'||paint.color!=='rgb(255, 255, 255)')throw new Error('preview does not match file: '+JSON.stringify(paint));
  if(errors.length)throw new Error(errors.join('; '));
  const {page:phone}=await open({width:390,height:844},input);
  await convert(phone);
  const layout=await phone.locator('.p2e-preview-scroll').evaluate(el=>{
    el.scrollLeft=el.scrollWidth;
    return {scroll:el.scrollLeft,pageWidth:document.documentElement.scrollWidth,viewport:innerWidth};
  });
  if(layout.scroll<=0||layout.pageWidth>layout.viewport)throw new Error('table must scroll inside the phone preview: '+JSON.stringify(layout));
});

await browser.close();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
