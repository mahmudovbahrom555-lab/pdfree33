// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { PDFDocument, degrees } from 'pdf-lib';
import { chromium } from 'playwright';

const baseURL = process.env.PDFREE_BASE_URL || 'http://127.0.0.1:8934';
const doc = await PDFDocument.create();
for (let n = 1; n <= 6; n++) {
  const sheet = doc.addPage(n === 2 ? [595, 420] : [420, 595]);
  sheet.drawText(`Control page ${n}`, { x: 24, y: 55, size: 12 });
}
const input = Buffer.from(await doc.save());
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 664 }, serviceWorkers: 'block' });
  await page.goto(baseURL + '/watermark-pdf/');
  const originalName = 'range-check-' + 'long-document-name-'.repeat(4) + '.pdf';
  await page.setInputFiles('#fileInput', { name: originalName, mimeType: 'application/pdf', buffer: input });
  await page.getByText('Page 1 of 6', { exact: true }).waitFor();
  assert.equal(await page.locator('#wmPreviewFile').innerText(), originalName);
  assert.ok((await page.locator('#dropZone').boundingBox()).height < 100, 'file picker shrinks after upload');
  assert.equal(await page.locator('#mergeBtn').evaluate(el => getComputedStyle(el).position), 'static');

  const replace = page.getByRole('button', { name: 'Replace PDF' });
  const checkPreviewHeader = () => replace.evaluate(button => {
    const file = document.querySelector('#wmPreviewFile');
    const header = button.parentElement.getBoundingClientRect();
    const buttonBox = button.getBoundingClientRect();
    const fileBox = file.getBoundingClientRect();
    const text = document.createRange();
    text.selectNodeContents(button);
    return {
      oneLine: text.getClientRects().length === 1,
      textFits: text.getBoundingClientRect().width < buttonBox.width,
      separated: fileBox.right < buttonBox.left,
      fitsHeader: buttonBox.right <= header.right + 1,
      fullName: file.title,
    };
  });
  for (const width of [390, 794]) {
    await page.setViewportSize({ width, height: 664 });
    assert.deepEqual(await checkPreviewHeader(), {
      oneLine: true, textFits: true, separated: true, fitsHeader: true, fullName: originalName,
    });
  }
  await page.setViewportSize({ width: 390, height: 664 });

  const chooser = page.waitForEvent('filechooser');
  await replace.click();
  await (await chooser).setFiles({ name: 'replacement.pdf', mimeType: 'application/pdf', buffer: input });
  await page.locator('#wmPreviewFile').getByText('replacement.pdf', { exact: true }).waitFor();
  assert.ok(!(await page.locator('#fileList').innerText()).includes(originalName));

  assert.equal(await page.locator('#wmAdvanced').evaluate(el => el.open), false);
  await page.getByText('Advanced settings', { exact: true }).click();
  assert.equal(await page.locator('#wmAdvanced').evaluate(el => el.open), true);
  await page.getByText('Advanced settings', { exact: true }).click();
  assert.equal(await page.locator('#wmUpload').isVisible(), false);
  await page.locator('#wmText').fill('X'.repeat(60));
  await page.locator('#wmCopies').check();
  assert.equal(await page.locator('#wmUpload').isVisible(), true);
  assert.match(await page.locator('#wmText').inputValue(), /\{name\}$/);
  await page.locator('#wmNames').fill('Anna\nBoris');
  assert.equal(await page.locator('#wmNamesCount').innerText(), '2 copies');
  await page.locator('#wmCopies').uncheck();

  await page.locator('#wmText').fill('DRAFT');
  await page.locator('label.wm-color[data-value="red"]').click();
  await page.locator('#wmFromInput').fill('2');
  await page.locator('#wmToInput').fill('5');
  await page.getByText('Page 2 of 6', { exact: true }).waitFor();
  await page.locator('#wmPreviewZoom:enabled').waitFor();
  assert.match(await page.locator('#wmApplySummary').innerText(), /2–5 · 4 pages/);
  await page.locator('#wmPreviewZoom').click();
  assert.equal(await page.locator('#wmPreviewDialog').evaluate(el => el.open), true);
  await page.keyboard.press('Escape');
  await page.locator('#wmPreviewPrev').click();
  await page.getByText('This page is outside the selected range.', { exact: true }).waitFor();
  await page.locator('#wmPreviewNext').click();
  await page.locator('#wmPreviewZoom:enabled').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#mergeBtn').click(),
  ]);
  const bytes = await readFile(await download.path());
  const result = await page.evaluate(async data => {
    const scanRed = canvas => {
      const { width, height } = canvas;
      const pixels = canvas.getContext('2d').getImageData(0, 0, width, height).data;
      let x = 0, y = 0, count = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] - pixels[i + 1] < 18) continue;
        x += (i / 4) % width;
        y += Math.floor(i / 4 / width);
        count++;
      }
      return count ? [x / count / width, y / count / height] : null;
    };
    const preview = document.querySelector('#wmPreview');
    const position = scanRed(preview);
    const pdf = await window.pdfjsLib.getDocument({ data: Uint8Array.from(data) }).promise;
    try {
      const texts = [];
      for (let n = 1; n <= pdf.numPages; n++) {
        const sheet = await pdf.getPage(n);
        texts.push((await sheet.getTextContent()).items.map(item => item.str).join(' '));
      }
      const target = await pdf.getPage(2);
      const base = target.getViewport({ scale: 1 });
      const viewport = target.getViewport({ scale: preview.width / base.width });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      await target.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
      return { texts, position, exported: scanRed(canvas) };
    } finally { await pdf.destroy(); }
  }, Array.from(bytes));
  assert.deepEqual(result.texts.map(text => text.includes('DRAFT')), [false, true, true, true, true, false]);
  assert.ok(result.position && result.exported, 'the second sheet has a red stamp in preview and export');
  for (const axis of [0, 1]) assert.ok(Math.abs(result.position[axis] - result.exported[axis]) < 0.035);
  await page.setViewportSize({ width: 1200, height: 800 });
  const preview = page.locator('.wm-preview-wrap');
  assert.equal(await preview.evaluate(el => getComputedStyle(el).position), 'sticky');
  assert.ok((await preview.boundingBox()).width > 250, 'preview has room on desktop');
  await page.reload();
  await page.setInputFiles('#fileInput', { name: 'copies.pdf', mimeType: 'application/pdf', buffer: input });
  await page.locator('#wmPreviewZoom:enabled').waitFor();
  await page.locator('#wmText').fill('For');
  await page.locator('#wmCopies').check();
  await page.setInputFiles('#wmRecipientFile', {
    name: 'recipients.csv', mimeType: 'text/csv', buffer: Buffer.from('Name\nAnna\nBoris\n'),
  });
  await page.locator('[data-import-apply]').click();
  assert.equal(await page.locator('#wmNamesCount').innerText(), '2 copies');
  const [copiesDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#mergeBtn').click(),
  ]);
  const zip = await JSZip.loadAsync(await readFile(await copiesDownload.path()));
  const names = Object.keys(zip.files).sort();
  assert.equal(names.length, 2);
  for (const name of ['Anna', 'Boris']) {
    const entry = names.find(filename => filename.endsWith(`-${name}.pdf`));
    assert.ok(entry, `ZIP contains a PDF for ${name}`);
    const data = await zip.file(entry).async('uint8array');
    const firstPageText = await page.evaluate(async bytes => {
      const task = window.pdfjsLib.getDocument({ data: Uint8Array.from(bytes) });
      try {
        const pdf = await task.promise;
        return (await (await pdf.getPage(1)).getTextContent()).items.map(item => item.str).join(' ');
      } finally { await task.destroy(); }
    }, Array.from(data));
    assert.ok(firstPageText.includes(name), `PDF contains the watermark for ${name}`);
  }
  await page.reload();
  const cropped = await PDFDocument.create();
  const sheet = cropped.addPage([720, 820]);
  sheet.setCropBox(185, 155, 430, 550);
  sheet.setRotation(degrees(90));
  await page.setInputFiles('#fileInput', {
    name: 'cropped.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await cropped.save()),
  });
  await page.locator('#wmPreviewZoom:enabled').waitFor();
  await page.locator('#wmText').fill('TILE');
  await page.locator('label.wm-color[data-value="red"]').click();
  await page.locator('label[data-name="wmPos"][data-value="tile"]').click();
  const [tileDownload] = await Promise.all([page.waitForEvent('download'), page.locator('#mergeBtn').click()]);
  const tileBytes = await readFile(await tileDownload.path());
  const tile = await page.evaluate(async data => {
    const task = window.pdfjsLib.getDocument({ data: Uint8Array.from(data) });
    try {
      const pdf = await task.promise;
      const sheet = await pdf.getPage(1);
      const copies = (await sheet.getTextContent()).items.map(item => item.str).join(' ').match(/TILE/g)?.length;
      const viewport = sheet.getViewport({ scale: 1 });
      const canvas = document.createElement('canvas');
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      const ctx = canvas.getContext('2d');
      await sheet.render({ canvasContext: ctx, viewport }).promise;
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let margin = Infinity;
      for (let y = 0; y < canvas.height; y++) {
        for (let x = 0; x < canvas.width; x++) {
          const i = (y * canvas.width + x) * 4;
          if (pixels[i] - pixels[i + 1] > 18) {
            margin = Math.min(margin, x, y, canvas.width - 1 - x, canvas.height - 1 - y);
          }
        }
      }
      return { copies, margin };
    } finally { await task.destroy(); }
  }, Array.from(tileBytes));
  assert.ok(tile.copies >= 4, 'tile repeats on a cropped and rotated page');
  assert.ok(Number.isFinite(tile.margin) && tile.margin >= 3, 'the rendered tiles clear all four visible edges');

  console.log('Watermark file replacement, preview, page range, personalized ZIP, and complete tiles passed.');
} finally {
  await browser.close();
}
