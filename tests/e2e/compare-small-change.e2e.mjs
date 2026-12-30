// SPDX-License-Identifier: AGPL-3.0-only

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { chromium } from 'playwright';

const baseURL = process.env.PDFREE_BASE_URL || 'http://localhost:8934';

async function invoice(total, { insert = false, offset = 0, blank = false } = {}) {
  const pages = ['Invoice cover', ...(insert ? ['New appendix'] : []), `Invoice total: ${total}`];
  return createPdf(pages, { offset, blank });
}

async function scan(status) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const image = await doc.embedJpg(await readFile(new URL('../fixtures/merge_scan_a4_200dpi.jpg', import.meta.url)));
  for (const text of ['Scanned invoice', `Payment is ${status}`]) {
    const page = doc.addPage([595, 842]);
    page.drawImage(image, { x: 40, y: 40, ...image.scaleToFit(515, 720) });
    page.drawText(text, { x: 70, y: 780, size: 12, font });
  }
  return Buffer.from(await doc.save());
}

const browser = await chromium.launch();
const page = await browser.newPage({ serviceWorkers: 'block' });
async function loadComparison(left, right, textOnly = false, route = '/compare-pdf/') {
  await page.goto(`${baseURL}${route}`, { waitUntil: 'domcontentloaded' });
  await page.locator('#fileInput').setInputFiles([
    { name: 'original.pdf', mimeType: 'application/pdf', buffer: left },
    { name: 'revised.pdf', mimeType: 'application/pdf', buffer: right },
  ]);
  await page.locator('#compareTextOnly').waitFor();
  if (textOnly) await page.locator('#compareTextOnly').check();
}

async function runComparison() {
  await page.locator('#mergeBtn').click();
  await page.waitForFunction(() => document.querySelector('#compareSummary')?.textContent.trim() &&
    !document.querySelector('#mergeBtn').disabled);
  return page.locator('#compareSummary').innerText();
}

async function compare(left, right, textOnly, route) {
  await loadComparison(left, right, textOnly, route);
  return runComparison();
}

try {
  const original = await invoice(100);
  const revised = await invoice(101);
  assert.match(await compare(original, revised), /1 identical.*1 changed/s);
  await page.locator('#cmpFilterBtn').click();
  const changed = page.locator('.compare-page-card:visible');
  assert.equal(await changed.count(), 1);
  assert.equal(await changed.getAttribute('data-page'), '2');
  assert.match(await changed.innerText(), /< 0\.1% changed/);
  await page.locator('#cmpNext').click();
  assert.match(await page.locator('#cmpNavPos').innerText(), /1 \/ 1/);
  console.log('Compare PDF shows a one-digit change in the summary, filter, and navigation.');

  const scannedInvoice = await scan('pending');
  await loadComparison(scannedInvoice, scannedInvoice);
  for (let run = 1; run <= 5; run++) {
    const summary = await runComparison();
    assert.match(summary, /^2 pages compared\s*·\s*✓ 2 identical$/, `JPEG scan run ${run}`);
  }
  console.log('Compare PDF reports identical JPEG scans on five consecutive comparisons.');

  await loadComparison(scannedInvoice, scannedInvoice);
  await page.evaluate(async () => {
    // Reproduce a one-pixel raster discrepancy on page 2 of the independently
    // opened right-hand PDF, after the low-resolution alignment render.
    const { loadPdfJs } = await import('/js/pdfjsLoader.js');
    await loadPdfJs();
    const library = window.pdfjsLib;
    let opened = 0;
    function getDocument(options) {
      const task = library.getDocument(options);
      if (++opened !== 2) return task;
      const promise = task.promise.then(async doc => {
        const pdfPage = await doc.getPage(2);
        const render = pdfPage.render.bind(pdfPage);
        pdfPage.render = params => {
          const renderTask = render(params);
          if (params.viewport.scale <= 1) return renderTask;
          const finished = renderTask.promise.then(() => {
            const pixel = new ImageData(new Uint8ClampedArray([0, 0, 0, 255]), 1, 1);
            params.canvasContext.putImageData(pixel, 1, 1);
          });
          Object.defineProperty(renderTask, 'promise', { value: finished });
          return renderTask;
        };
        return doc;
      });
      Object.defineProperty(task, 'promise', { value: promise });
      return task;
    }
    window.pdfjsLib = Object.create(library, { getDocument: { value: getDocument } });
  });
  assert.match(await runComparison(), /^2 pages compared\s*·\s*✓ 2 identical$/);
  console.log('Compare PDF gives identical inputs the same result despite a forced raster discrepancy.');

  const clearedInvoice = await scan('cleared');
  const equalSize = Math.max(scannedInvoice.length, clearedInvoice.length);
  const pad = bytes => Buffer.concat([bytes, Buffer.alloc(equalSize - bytes.length, 0x20)]);
  assert.match(await compare(pad(scannedInvoice), pad(clearedInvoice)), /1 identical.*1 changed/s);
  await page.locator('#cmpFilterBtn').click();
  assert.equal(await changed.count(), 1);
  assert.equal(await changed.getAttribute('data-page'), '2');
  console.log('Compare PDF finds the page with one changed word over a JPEG scan.');

  const inserted = await invoice(100, { insert: true });
  assert.match(await compare(original, inserted), /2 identical.*1 only in revised\.pdf/s);
  assert.match(await page.locator('[data-page="2"]').innerText(), /Only in revised\.pdf/);
  assert.match(await page.locator('[data-page="3"]').innerText(), /original\.pdf · Page 2 → revised\.pdf · Page 3/);
  assert.match(await compare(inserted, original), /2 identical.*1 only in original\.pdf/s);
  console.log('Compare PDF aligns the unchanged pages after a middle insertion or deletion.');

  const insertedAndEdited = await invoice(101, { insert: true });
  for (const textOnly of [false, true]) {
    assert.match(await compare(original, insertedAndEdited, textOnly), /1 identical.*1 changed.*1 only in revised\.pdf/s);
    assert.match(await page.locator('[data-page="2"]').innerText(), /Only in revised\.pdf/);
    assert.match(await page.locator('[data-page="3"]').innerText(), /original\.pdf · Page 2 → revised\.pdf · Page 3/);
    if (textOnly) {
      assert.deepEqual(await page.locator('[data-page="3"] mark').allTextContents(), ['0', '1']);
    } else {
      assert.match(await page.locator('[data-page="3"]').innerText(), /< 0\.1% changed/);
    }

    assert.match(await compare(insertedAndEdited, original, textOnly), /1 identical.*1 changed.*1 only in original\.pdf/s);
    assert.match(await page.locator('[data-page="2"]').innerText(), /Only in original\.pdf/);
    assert.match(await page.locator('[data-page="3"]').innerText(), /original\.pdf · Page 3 → revised\.pdf · Page 2/);
    if (textOnly) {
      assert.deepEqual(await page.locator('[data-page="3"] mark').allTextContents(), ['1', '0']);
    }
  }
  console.log('Compare PDF keeps the one-digit edit paired next to an insertion or deletion in both modes.');

  const forms = await createPdf([
    'Cover', 'Invoice 27182. North Clinic. Total 100.', 'Invoice 31415. West Clinic. Total 200.', 'Terms',
  ]);
  const revisedForms = await createPdf([
    'Cover', 'Invoice 16180. East Clinic. Total 300.', 'Invoice 27182. North Clinic. Total 101.',
    'Invoice 31415. West Clinic. Total 201.', 'Terms',
  ]);
  for (const textOnly of [false, true]) {
    assert.match(await compare(forms, revisedForms, textOnly), /2 identical.*2 changed.*1 only in revised\.pdf/s);
    assert.match(await page.locator('[data-page="2"]').innerText(), /Only in revised\.pdf/);
    assert.match(await page.locator('[data-page="3"]').innerText(), /original\.pdf · Page 2 → revised\.pdf · Page 3/);
    assert.match(await page.locator('[data-page="4"]').innerText(), /original\.pdf · Page 3 → revised\.pdf · Page 4/);
  }
  console.log('Compare PDF pairs both edited invoices with their own revisions when a lookalike invoice was inserted.');

  const shifted = await invoice(100, { offset: 12 });
  assert.match(await compare(original, shifted), /2 changed/);
  assert.match(await compare(original, shifted, true), /2 identical/);
  assert.match(await compare(original, await invoice(101, { offset: 12 }), true), /1 identical.*1 changed/s);
  assert.match(await page.locator('[data-page="2"]').innerText(), /Text changed/);
  assert.deepEqual(await page.locator('[data-page="2"] mark').allTextContents(), ['0', '1']);
  assert.equal(await page.locator('#comparePages img').count(), 0);
  assert.match(await compare(original, inserted, true), /2 identical.*1 only in revised\.pdf/s);
  assert.match(await compare(original, await invoice(100, { blank: true }), true), /2 without comparable text/);
  console.log('Text mode ignores position, highlights changed text, and flags unavailable text.');

  assert.match(await compare(original, revised, false, '/zh/duibi-pdf/'), /已对比 2 页.*1 页有变化/s);
  assert.equal(await page.locator('#compareOptions').getAttribute('aria-label'), 'PDF 对比选项');
  assert.equal(await page.getByRole('button', { name: '移除 original.pdf' }).count(), 1);
  const theme = page.locator('#themeToggle');
  const darkLabel = await theme.getAttribute('aria-label');
  assert.match(darkLabel, /^切换[深浅]色主题$/);
  await theme.click();
  assert.notEqual(await theme.getAttribute('aria-label'), darkLabel);
  await page.route('**/js/vendor/pdfjs-4.10.38/pdf.min.js*', route => route.abort());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('#fileInput').setInputFiles([
    { name: 'original.pdf', mimeType: 'application/pdf', buffer: original },
    { name: 'revised.pdf', mimeType: 'application/pdf', buffer: revised },
  ]);
  await page.locator('#mergeBtn').click();
  await page.waitForFunction(() => document.querySelector('#toast')?.textContent.includes('无法对比这两个 PDF'));
  console.log('Chinese Compare localizes its controls, results, and error message.');
} finally {
  await browser.close();
}

async function createPdf(pages, { offset = 0, blank = false } = {}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const text of pages) {
    const page = doc.addPage([595, 842]);
    if (!blank) page.drawText(text, { x: 70 + offset, y: 760, size: 12, font });
  }
  return Buffer.from(await doc.save());
}
