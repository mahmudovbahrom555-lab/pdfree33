// SPDX-License-Identifier: AGPL-3.0-only
// ============================================================
//  tests/e2e/excel2pdf.e2e.mjs — Excel → PDF in a real browser (2026-12-23).
//  Fixtures: tests/fixtures/excel2pdf/make.py (invented data).
//  Every column on the page, the header row on every page, cells as Excel
//  shows them, Chinese and Cyrillic as text, a hidden sheet left out, an
//  .xls told what to do, file + one press on a phone, a workbook dropped on
//  the homepage offered this tool.
//  Run: node tests/e2e/excel2pdf.e2e.mjs   (dist/ on :8934)
// ============================================================

import { chromium, devices } from 'playwright';
import path from 'path';
import { fileURLToPath } from 'url';
import { readFile } from 'node:fs/promises';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE_URL = process.env.PDFREE_BASE_URL || 'http://localhost:8934';
const fixture = name => path.join(__dirname, '..', 'fixtures', 'excel2pdf', name);

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); failed++; }
}
const assert = (ok, message) => { if (!ok) throw new Error(message); };

const browser = await chromium.launch();
// converts on the tool page; → [{ text, width, height }] per page of the PDF
async function convert(file, { context = {}, before } = {}) {
  const ctx = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: true, locale: 'en-GB', ...context });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(`${BASE_URL}/excel-to-pdf/`, { waitUntil: 'load' });
    await page.setInputFiles('#fileInput', fixture(file));
    if (before) await before(page);
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 90000 }), page.click('#mergeBtn')]);
    assert(download.suggestedFilename().endsWith('.pdf'), download.suggestedFilename());
    const bytes = await readFile(await download.path());
    const pages = await page.evaluate(async encoded => {
      const { loadPdfJs } = await import('/js/pdfjsLoader.js');
      await loadPdfJs();
      const doc = await window.pdfjsLib.getDocument({ data: Uint8Array.from(atob(encoded), c => c.charCodeAt(0)), isEvalSupported: false }).promise;
      const out = [];
      for (let i = 1; i <= doc.numPages; i++) {
        const p = await doc.getPage(i);
        const { width, height } = p.getViewport({ scale: 1 });
        // dark pixels to the right of x = 150 pt, 90–135 pt from the top
        // (a note below a two-column table: drawn there, or cut at column B)
        const canvas = document.createElement('canvas');
        canvas.width = width; canvas.height = height;
        await p.render({ canvasContext: canvas.getContext('2d'), viewport: p.getViewport({ scale: 1 }) }).promise;
        const px = canvas.getContext('2d').getImageData(150, 90, Math.max(1, width - 190), 45).data;
        let inkRight = 0;
        for (let k = 0; k < px.length; k += 4) if (px[k] < 128) inkRight++;
        out.push({ text: (await p.getTextContent()).items.map(item => item.str).join(' ').replace(/\s+/g, ' ').trim(), width, height, inkRight });
      }
      return out;
    }, bytes.toString('base64'));
    assert(!errors.length, errors.join('; '));
    return { pages, desc: await page.locator('#successDesc').textContent() };
  } finally {
    await ctx.close();
  }
}

console.log(`\nexcel2pdf E2E (${BASE_URL}):`);
try {
  await test('two sheets (Russian, Chinese): one section each, cells as Excel shows them, the hidden sheet left out', async () => {
    const { pages } = await convert('two-sheets.xlsx');
    assert(pages.length === 2, `${pages.length} pages`);
    const [ru, zh] = pages.map(p => p.text);
    for (const s of ['Ведомость за четверть', 'Иванова Анна', '1,234.50', '25%', '01.03.2024', '23.12.2024', 'Оценки']) assert(ru.includes(s), `missing "${s}": ${ru}`);
    for (const s of ['姓名', '张三', '88.5', '2024年3月1日', '成绩']) assert(zh.replace(/\s/g, '').includes(s.replace(/\s/g, '')), `missing "${s}": ${zh}`);
    assert(!pages.some(p => p.text.includes('NOT PRINTED')), 'the hidden sheet was printed');
  });

  await test('both disjoint print areas export on separate pages without the cells in between', async () => {
    const { pages } = await convert('print-areas.xlsx');
    assert(pages.length === 2, `${pages.length} pages`);
    const [north, south] = pages.map(page => page.text);
    assert(north.includes('North invoice') && north.includes('125.50'), north);
    assert(south.includes('South invoice') && south.includes('240.00'), south);
    assert(!north.includes('South') && !south.includes('North'), `${north} | ${south}`);
    assert(north.includes('1 / 2') && south.includes('2 / 2'), `${north} | ${south}`);
    assert(!/Worksheet review|OUTSIDE PRINT AREA/.test(north + south), 'a cell outside the print areas was exported');
  });

  await test('25 columns: one landscape A4 page, every column header on it', async () => {
    const { pages } = await convert('wide.xlsx');
    assert(pages.length === 1, `${pages.length} pages`);
    assert(pages[0].width > pages[0].height, 'not landscape');
    for (let c = 1; c <= 25; c++) assert(pages[0].text.includes(`Col${String(c).padStart(2, '0')}`), `Col${c} missing`);
  });

  await test('500 rows: every row once, the header row on top of every page', async () => {
    const { pages } = await convert('long.xlsx');
    assert(pages.length > 5, `${pages.length} pages`);
    assert(pages.every(p => p.text.startsWith('Item Region Qty Price')), 'a page without the header row');
    const rows = new Set(pages.flatMap(p => [...p.text.matchAll(/Item (\d+)\b/g)].map(m => m[1])));
    assert(rows.size === 500, `${rows.size} rows`);
  });

  await test('a CSV with a BOM and semicolons: the cells apart, a quoted ";" kept', async () => {
    const { pages } = await convert('prices-semicolon.csv');
    for (const s of ['Artikel', 'Preis', 'Tee', '3,50', 'grün; lose', 'Kaffee']) assert(pages[0].text.includes(s), `missing "${s}": ${pages[0].text}`);
  });

  await test('a note under a short table runs on past its last column, nothing said cut', async () => {
    const { pages, desc } = await convert('note-past-table.xlsx');
    assert(pages[0].text.includes('re-invested into the service'), pages[0].text);
    // drawn past column B: the text itself, not only the text layer
    assert(pages[0].inkRight > 50, `ink right of the table: ${pages[0].inkRight}`);
    assert(!/cut at the cell/.test(desc), desc);
  });

  await test('a label cut at its cell edge by the number beside it is said with the result', async () => {
    const { desc } = await convert('cut-cell.xlsx');
    assert(/cut at the cell/.test(desc), desc);
  });

  await test('Letter and portrait chosen by hand are kept', async () => {
    const { pages } = await convert('two-sheets.xlsx', { before: async page => {
      await page.selectOption('#excel2pdfPaper', 'letter');
      await page.selectOption('#excel2pdfOrientation', 'portrait');
    } });
    assert(Math.round(pages[0].width) === 612 && Math.round(pages[0].height) === 792, `${pages[0].width}×${pages[0].height}`);
  });

  await test('an .xls is told to be saved as .xlsx, not refused as an image', async () => {
    const page = await browser.newPage();
    try {
      await page.goto(`${BASE_URL}/excel-to-pdf/`);
      await page.setInputFiles('#fileInput', fixture('old.xls'));
      await page.locator('#toast').filter({ hasText: '.xlsx' }).waitFor({ timeout: 5000 });
    } finally {
      await page.close();
    }
  });

  await test('a phone: the file and one press give the PDF', async () => {
    const { pages } = await convert('two-sheets.xlsx', { context: { ...devices['iPhone 13'] } });
    assert(pages.length === 2, `${pages.length} pages`);
  });

  await test('a workbook dropped on the homepage is offered Excel to PDF', async () => {
    const page = await browser.newPage();
    try {
      await page.goto(`${BASE_URL}/`);
      const bytes = (await readFile(fixture('two-sheets.xlsx'))).toString('base64');
      await page.evaluate(b64 => {
        const dt = new DataTransfer();
        dt.items.add(new File([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], 'grades.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
        document.getElementById('heroDropZone').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
      }, bytes);
      // the best recommendation is the one tool for a workbook
      const best = page.locator('#heroDetected .hero-rec-card--best .hero-rec-name');
      await best.waitFor({ timeout: 5000 });
      assert((await best.textContent()).includes('Excel to PDF'), await best.textContent());
    } finally {
      await page.close();
    }
  });
} finally {
  await browser.close();
}
console.log(`\n${'─'.repeat(40)}\nTests: ${passed + failed} | ✓ ${passed} | ${failed} failed`);
if (failed) process.exit(1);
