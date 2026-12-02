// SPDX-License-Identifier: AGPL-3.0-only

import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { chromium } from 'playwright';

const baseURL = process.env.PDFREE_BASE_URL || 'http://localhost:8934';

async function invoice(total) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const text of ['Invoice cover', `Invoice total: ${total}`]) {
    const page = doc.addPage([595, 842]);
    page.drawText(text, { x: 70, y: 760, size: 12, font });
  }
  return Buffer.from(await doc.save());
}

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ serviceWorkers: 'block' });
  await page.goto(`${baseURL}/compare-pdf/`, { waitUntil: 'domcontentloaded' });
  await page.locator('#fileInput').setInputFiles([
    { name: 'original.pdf', mimeType: 'application/pdf', buffer: await invoice(100) },
    { name: 'revised.pdf', mimeType: 'application/pdf', buffer: await invoice(101) },
  ]);
  await page.waitForFunction(() => document.querySelector('#mergeBtn')?._compareBound);
  await page.locator('#mergeBtn').click();
  await page.waitForFunction(() => document.querySelector('#compareSummary')?.textContent.trim());
  assert.match(await page.locator('#compareSummary').innerText(), /1 identical.*1 changed/s);
  await page.locator('#cmpFilterBtn').click();
  const changed = page.locator('.compare-page-card:visible');
  assert.equal(await changed.count(), 1);
  assert.equal(await changed.getAttribute('data-page'), '2');
  assert.match(await changed.innerText(), /< 0\.1% changed/);
  await page.locator('#cmpNext').click();
  assert.match(await page.locator('#cmpNavPos').innerText(), /1 \/ 1/);
  console.log('Compare PDF shows a one-digit change in the summary, filter, and navigation.');
} finally {
  await browser.close();
}
