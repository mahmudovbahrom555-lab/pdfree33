// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { PDFDocument } from 'pdf-lib';

const base = process.env.PDFREE_BASE_URL || 'http://127.0.0.1:8934';
const pdf = await PDFDocument.create();
pdf.addPage([350, 200]).drawText('First page with fine text', { x: 25, y: 120, size: 7 });
pdf.addPage([200, 350]).drawText('Second page', { x: 25, y: 200, size: 8 });
const buffer = Buffer.from(await pdf.save());
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 700 }, serviceWorkers: 'block' });
  await page.addInitScript(() => {
    document.addEventListener('pdfree:success', e => { window.cleanScanResult = e.detail; });
  });
  await page.goto(base + '/zh/qingli-saomiao-pdf/');
  await page.setInputFiles('#fileInput', { name: 'preview.pdf', mimeType: 'application/pdf', buffer });
  await page.waitForFunction(() => document.querySelector('#csAfterImg')?.naturalWidth === 700);

  // Changing modes and page selection in quick succession keeps only the last pair.
  await page.locator('label:has(input[name="csMode"][value="enhance"])').click();
  await page.locator('label:has(input[name="csQuality"][value="high"])').click();
  await page.selectOption('#csPreviewPage', '2');
  await page.selectOption('#csPreviewPage', '1');
  await page.waitForFunction(() => ['csBeforeImg', 'csAfterImg'].every(name => {
    const img = document.getElementById(name);
    return img?.naturalWidth === 1050 && img.naturalHeight === 600;
  }));
  const types = await page.evaluate(async () => Promise.all(['csBeforeImg', 'csAfterImg'].map(async name => {
    const response = await fetch(document.getElementById(name).src);
    return (await response.blob()).type;
  })));
  assert.deepEqual(types, ['image/png', 'image/png']);

  await page.locator('#csZoom').click();
  const viewport = page.locator('#csZoomViewport');
  await viewport.evaluate(el => { el.scrollLeft = 100; });
  await page.locator('#csZoomBefore').click();
  assert.equal(await page.locator('#csZoomBefore').getAttribute('aria-pressed'), 'true');
  assert.equal(await viewport.evaluate(el => el.scrollLeft), 100);
  assert.equal(await page.locator('#csZoomImg').evaluate(el => el.getBoundingClientRect().width), 1050);
  await page.keyboard.press('Escape');

  await page.evaluate(() => {
    window.cleanScanResult = null;
    const create = window.createImageBitmap.bind(window);
    let injected = false;
    window.createImageBitmap = (...args) => {
      if (!injected && args[0]?.width === 1050 && args[0]?.height === 600) {
        injected = true;
        return Promise.reject(new DOMException('The ImageBitmap could not be allocated', 'InvalidStateError'));
      }
      return create(...args);
    };
  });
  await page.locator('#mergeBtn').click();
  const result = await (await page.waitForFunction(() => window.cleanScanResult)).evaluate(async event => ({
    description: event.desc,
    bytes: [...new Uint8Array(await event.blob.arrayBuffer())],
  }));
  assert.match(result.description, /108–216 DPI/);
  const output = await PDFDocument.load(Uint8Array.from(result.bytes));
  assert.deepEqual(output.getPages().map(p => p.getSize()), [{ width: 350, height: 200 }, { width: 200, height: 350 }]);
  console.log('Clean Scan preview PNG pair, 1:1 comparison, and actual DPI after export retry passed.');
} finally {
  await browser.close();
}
