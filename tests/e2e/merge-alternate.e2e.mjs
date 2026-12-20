// SPDX-License-Identifier: AGPL-3.0-only
// ============================================================
//  tests/e2e/merge-alternate.e2e.mjs — Merge's "Alternate pages" in a real
//  browser (2026-10-14, Search Miss "interleave").
//
//  A duplex document scanned on a one-sided scanner: fronts (1, 3, 5),
//  then the turned-over stack of backs (6, 4, 2). Alternating with the
//  backs reversed must give 1…6 — from two files, and from one scan that
//  holds both stacks. The default (one file after another) is unchanged.
//  Output read back with the page's own pdf.js.
//  Also the ↻ on a file in the list (2026-12-11, a user idea: "it would be
//  great if PDF can rotate"): that file's pages turn, the others don't.
//  Run: node tests/e2e/merge-alternate.e2e.mjs   (dist/ served on :8934)
// ============================================================

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PDFDocument, degrees } from 'pdf-lib';
import { chromium } from 'playwright';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE_URL = process.env.PDFREE_BASE_URL || 'http://localhost:8934';
const FIX = path.join(__dirname, '..', 'fixtures', 'merge-alternate');

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); failed++; }
}

const browser = await chromium.launch();
// Adds the files, optionally picks Alternate pages, merges; returns the
// page numbers ("Sheet page N") of the result in order.
async function merge(files, alternate, turns = {}) {
  const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
  const notices = [];
  await page.route('**/api/analytics', r => {
    const body = r.request().postData() || '';
    if (body.includes('rotate_file')) notices.push(body);
    r.fulfill({ status: 204, body: '' });
  });
  await page.addInitScript(() => Object.defineProperty(navigator, 'webdriver', { get: () => false }));   // count, as for a person
  await page.addInitScript(() => {
    const orig = URL.createObjectURL.bind(URL);
    URL.createObjectURL = b => { if (b instanceof Blob && /pdf/.test(b.type)) window.__pdf = b; return orig(b); };
  });
  await page.goto(BASE_URL + '/merge-pdf/', { waitUntil: 'load' });
  await page.setInputFiles('#fileInput', files.map(f => path.join(FIX, f)));
  await page.waitForSelector('label[data-name="mergePageOrder"]', { timeout: 30000 });
  if (alternate) {
    await page.click('label[data-name="mergePageOrder"][data-value="alternate"]');
    if (!(await page.isVisible('#mergeReverseOthers + *, label:has(#mergeReverseOthers)'))) throw new Error('reverse option not shown');
    if (await page.isVisible('#mergeBookmarksToggle + *, label:has(#mergeBookmarksToggle)')) throw new Error('bookmarks still shown in alternate mode');
  }
  for (const [index, presses] of Object.entries(turns)) {
    if (index === 'pages') continue;
    for (let k = 0; k < presses; k++) await page.click(`#fileList .file-item[data-i="${index}"] [data-merge-rotation="file-right"]`);
  }
  // { pages: { file: [page indices to tap] } } — opens that file's strip first
  for (const [file, taps] of Object.entries(turns.pages || {})) {
    await page.click(`#fileList .file-item[data-i="${file}"] [data-merge-rotation="pages"]`);
    await page.waitForSelector(`#fileList [data-strip="${file}"] .mpage img`, { timeout: 30000 });
    for (const p of taps) await page.click(`#fileList [data-strip="${file}"] [data-page="${p}"] [data-merge-rotation="page-right"]`);
  }
  const labels = await page.$$eval('#fileList [data-merge-angle]', b => b.map(x => x.textContent.trim()).join('|'));
  await page.waitForFunction(() => !document.querySelector('#mergeBtn')?.disabled);
  await page.waitForTimeout(1000);
  await page.click('#mergeBtn');
  await page.waitForFunction(() => window.__pdf, null, { timeout: 60000 });
  if (Object.keys(turns).length) {
    const order = await read(page, 'rotate');
    // a turn after the result: the result goes, the button merges again
    await page.click('#fileList .file-item[data-i="0"] [data-merge-rotation="file-right"]');
    const after = await page.evaluate(() => ({ card: getComputedStyle(document.getElementById('successCard')).display, mode: document.getElementById('mergeBtn').dataset.mode }));
    await page.waitForTimeout(1500);   // analytics are sent in batches
    return { order, labels, after, notices: notices.length };
  }
  return read(page, 'number');
}

// "number": the "Sheet page N" of each page; "rotate": each page's turn
async function read(page, what) {
  return page.evaluate(async what => {
    await (await import('/js/pdf2jpgUI.js')).loadPdfJs();
    const doc = await window.pdfjsLib.getDocument({ data: new Uint8Array(await window.__pdf.arrayBuffer()) }).promise;
    const out = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const p = await doc.getPage(i);
      if (what === 'rotate') { out.push(p.rotate); continue; }
      const text = (await p.getTextContent()).items.map(t => t.str).join(' ');
      out.push(Number((text.match(/Sheet page (\d+)/) || [])[1]));
    }
    return out.join(',');
  }, what);
}

console.log(`\nmerge — alternate pages E2E (${BASE_URL}):`);
try {
  await test('fronts + reversed backs, Alternate pages (backs reversed by default): 1…6', async () => {
    const got = await merge(['fronts.pdf', 'backs-reversed.pdf'], true);
    if (got !== '1,2,3,4,5,6') throw new Error(got);
  });
  await test('one scan holding both stacks: split in half and alternated → 1…6', async () => {
    const got = await merge(['one-scan.pdf'], true);
    if (got !== '1,2,3,4,5,6') throw new Error(got);
  });
  await test('default stays one file after another', async () => {
    const got = await merge(['fronts.pdf', 'backs-reversed.pdf'], false);
    if (got !== '1,3,5,6,4,2') throw new Error(got);
  });
  await test('↻ on the second file: only its pages turn, by a quarter per press; a turn after the result resets it', async () => {
    const got = await merge(['fronts.pdf', 'backs-reversed.pdf'], false, { 1: 1 });
    if (got.order !== '0,0,0,90,90,90') throw new Error(`rotations ${got.order}`);
    if (got.labels !== '0°|90°') throw new Error(`labels ${got.labels}`);
    if (got.after.card !== 'none' || got.after.mode !== 'process') throw new Error(`after a turn: ${JSON.stringify(got.after)}`);
    if (got.notices < 1) throw new Error('the turn was not counted');
  });
  await test('Pages on the first file: the strip shows its pages; a tap turns that page only, on top of the file\'s ↻', async () => {
    const got = await merge(['fronts.pdf', 'backs-reversed.pdf'], false, { 0: 1, pages: { 0: [1, 1], 1: [2] } });
    if (got.order !== '90,270,90,0,0,90') throw new Error(`rotations ${got.order}`);
  });
  await test('↻ three times, then Alternate pages: 270° follows each page of that file', async () => {
    const got = await merge(['fronts.pdf', 'backs-reversed.pdf'], true, { 0: 3 });
    if (got.order !== '270,0,270,0,270,0') throw new Error(`rotations ${got.order}`);
  });
  await test('keyboard focus, strip position, page preview and undo stay in sync with the download', async () => {
    const source = await PDFDocument.create();
    for (let i = 0; i < 18; i++) {
      const sheet = source.addPage([330, 535]);
      if (i === 13) sheet.setRotation(degrees(90));
      sheet.drawText(`Page ${i + 1}`, { x: 55, y: 360 });
    }
    const context = await browser.newContext({ viewport: { width: 900, height: 760 }, serviceWorkers: 'block' });
    try {
      const page = await context.newPage();
      await page.goto(BASE_URL + '/merge-pdf/');
      await page.setInputFiles('#fileInput', [
        { name: 'turns.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await source.save()) },
        { name: 'fronts.pdf', mimeType: 'application/pdf', buffer: await readFile(path.join(FIX, 'fronts.pdf')) },
      ]);
      const row = page.locator('#fileList .file-item[data-i="0"]');
      const pages = row.getByRole('button', { name: 'Rotate pages', exact: true });
      await pages.press('Enter');
      assert.ok(await pages.evaluate(el => el === document.activeElement));
      const strip = row.locator('.mpages');
      const cell = strip.locator('[data-page="13"]');
      const thumb = cell.locator('[data-merge-rotation="preview"]');
      await thumb.scrollIntoViewIfNeeded();
      await cell.locator('img').waitFor();
      const scroll = await strip.evaluate(el => el.scrollLeft);
      assert.ok(scroll > 0);

      const left = row.locator('[data-merge-rotation="file-left"]');
      await left.press('Space');
      assert.ok(await left.evaluate(el => el === document.activeElement));
      assert.equal(await strip.evaluate(el => el.scrollLeft), scroll);
      await cell.locator('[data-merge-rotation="page-right"]').press('Space');
      assert.equal(await row.locator('[data-merge-angle]').innerText(), '270°');
      await thumb.press('Enter');
      const dialog = page.getByRole('dialog', { name: 'Page preview' });
      const canvas = dialog.locator('canvas');
      await canvas.waitFor();
      assert.ok(await canvas.evaluate(el => el.width > el.height), 'source /Rotate is included in the landscape preview');
      const close = dialog.getByRole('button', { name: 'Close preview' });
      assert.ok(await close.evaluate(el => el === document.activeElement));
      await page.keyboard.press('Shift+Tab');
      assert.ok(await dialog.locator('[data-preview-action="right"]').evaluate(el => el === document.activeElement));
      await page.keyboard.press('Tab');
      assert.ok(await close.evaluate(el => el === document.activeElement));
      await dialog.locator('[data-preview-action="left"]').click();
      await page.waitForFunction(() => {
        const el = document.querySelector('.merge-page-preview canvas');
        return !el.hidden && el.height > el.width;
      });
      await page.keyboard.press('ArrowRight');
      assert.equal(await dialog.locator('output').textContent(), '15 / 18');
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      assert.ok(await thumb.evaluate(el => el === document.activeElement));
      const undo = row.locator('[data-merge-rotation="undo"]');
      await thumb.press('Enter');
      await dialog.waitFor();
      assert.ok(await undo.evaluate(el => new Promise(resolve => {
        const preview = document.querySelector('.merge-page-preview');
        preview.addEventListener('close', () => resolve(el === document.activeElement), { once: true });
        preview.close();
        el.focus();
      })), 'a queued close event leaves the new focus alone');
      await undo.press('Space');
      assert.ok(await undo.evaluate(el => el === document.activeElement));
      assert.match(await cell.locator('.mpage__num').innerText(), /90°/);
      await pages.press('Enter');
      await pages.press('Enter');
      assert.equal(await strip.evaluate(el => el.scrollLeft), scroll);

      const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#mergeBtn').click()]);
      const output = await PDFDocument.load(await readFile(await download.path()));
      assert.deepEqual(output.getPages().map(sheet => sheet.getRotation().angle),
        [...Array(13).fill(270), 90, ...Array(4).fill(270), 0, 0, 0]);
    } finally { await context.close(); }
  });
  await test('file order buttons work with keyboard and pointer and regenerate the actual PDF', async () => {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    try {
      const page = await context.newPage();
      await page.goto(BASE_URL + '/merge-pdf/');
      await page.setInputFiles('#fileInput', ['fronts.pdf', 'backs-reversed.pdf'].map(file => path.join(FIX, file)));
      const order = () => page.locator('#fileList .file-item-name').allTextContents();
      await page.getByRole('button', { name: 'Move fronts.pdf down' }).click();
      assert.deepEqual(await order(), ['backs-reversed.pdf', 'fronts.pdf']);
      const [first] = await Promise.all([page.waitForEvent('download'), page.locator('#mergeBtn').click()]);
      assert.ok(await first.path());
      assert.ok(await page.locator('#successCard').isVisible());

      const move = page.getByRole('button', { name: 'Move fronts.pdf up' });
      await move.press('Space');
      assert.deepEqual(await order(), ['fronts.pdf', 'backs-reversed.pdf']);
      assert.ok(await move.evaluate(el => el === document.activeElement));
      assert.equal(await move.getAttribute('aria-disabled'), 'true');
      assert.match(await page.locator('#mergeFileOrderStatus').textContent(), /fronts\.pdf.*1 of 2/);
      assert.ok(await page.locator('#successCard').isHidden());

      const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#mergeBtn').click()]);
      const bytes = Array.from(await readFile(await download.path()));
      await page.evaluate(bytes => { window.__pdf = new Blob([Uint8Array.from(bytes)], { type: 'application/pdf' }); }, bytes);
      assert.equal(await read(page, 'number'), '1,3,5,6,4,2');
    } finally { await context.close(); }
  });
  // which way people reorder (2026-12-21): counted once each a page load, nothing about the file
  await test('reordering is counted: order_buttons for the ↑/↓ buttons, order_drag for dragging, once each', async () => {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    try {
      const notices = [];
      await context.route('**/api/analytics', r => {
        for (const m of (r.request().postData() || '').matchAll(/order_(?:buttons|drag)/g)) notices.push(m[0]);
        r.fulfill({ status: 204, body: '' });
      });
      await context.addInitScript(() => Object.defineProperty(navigator, 'webdriver', { get: () => false }));
      const page = await context.newPage();
      await page.goto(BASE_URL + '/merge-pdf/');
      await page.setInputFiles('#fileInput', ['fronts.pdf', 'backs-reversed.pdf'].map(file => path.join(FIX, file)));
      await page.getByRole('button', { name: 'Move fronts.pdf down' }).click();
      await page.getByRole('button', { name: 'Move fronts.pdf up' }).click();
      await page.evaluate(() => document.dispatchEvent(new CustomEvent('pdfree:merge-order-changed', { detail: { via: 'drag' } })));
      await page.waitForTimeout(2500);   // analytics go in batches
      assert.deepEqual(notices.sort(), ['order_buttons', 'order_drag']);
    } finally { await context.close(); }
  });
  await test('keyboard controls stay above the sticky Merge button at 320 CSS pixels', async () => {
    const source = await PDFDocument.create();
    for (let i = 0; i < 12; i++) {
      const sheet = source.addPage([330, 535]);
      sheet.drawText(`Page ${i + 1}`, { x: 55, y: 360 });
    }
    const context = await browser.newContext({
      viewport: { width: 320, height: 700 }, isMobile: true, hasTouch: true,
      reducedMotion: 'reduce', serviceWorkers: 'block',
    });
    try {
      const page = await context.newPage();
      await page.goto(BASE_URL + '/merge-pdf/');
      await page.setInputFiles('#fileInput', [
        { name: 'scan.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await source.save()) },
        { name: 'fronts.pdf', mimeType: 'application/pdf', buffer: await readFile(path.join(FIX, 'fronts.pdf')) },
      ]);
      await page.getByRole('button', { name: 'Rotate pages', exact: true }).first().press('Enter');
      const thumb = page.locator('#fileList [data-strip="0"] img').first();
      await thumb.waitFor();
      assert.equal(await thumb.evaluate(el => getComputedStyle(el).transitionDuration), '0s');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
      for (let i = 0; i < 21; i++) {
        await page.keyboard.press('Tab');
        const visible = await page.evaluate(() => {
          const el = document.activeElement;
          if (!el.closest('#fileList')) return true;
          const r = el.getBoundingClientRect();
          return [0.15, 0.5, 0.85].some(x => [0.15, 0.5, 0.85].some(y =>
            el.contains(document.elementFromPoint(r.left + r.width * x, r.top + r.height * y))));
        });
        assert.ok(visible, 'a focused control in the file list is visible');
      }
    } finally { await context.close(); }
  });
  await test('one PDF can open in Rotate without selecting it again', async () => {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    try {
      const page = await context.newPage();
      await page.goto(BASE_URL + '/merge-pdf/');
      await page.setInputFiles('#fileInput', path.join(FIX, 'fronts.pdf'));
      assert.ok(await page.locator('#mergeBtn').isDisabled());
      await page.locator('[data-merge-rotation="file-left"]').click();
      await page.locator('[data-merge-rotation="pages"]').click();
      await page.locator('[data-page="1"] [data-merge-rotation="page-right"]').click();
      await page.getByRole('button', { name: 'Open in Rotate PDF' }).click();
      await page.waitForURL('**/rotate-pdf/');
      await page.locator('#rotGrid .rot-card').first().waitFor();
      assert.equal(await page.locator('#rotGrid .rot-card').count(), 3);
      assert.equal(await page.locator('#rotGrid .rot-card--changed').count(), 2);
      const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#mergeBtn').click()]);
      const output = await PDFDocument.load(await readFile(await download.path()));
      assert.deepEqual(output.getPages().map(sheet => sheet.getRotation().angle), [270, 0, 270]);
    } finally { await context.close(); }
  });
} finally {
  await browser.close();
}
console.log(`\n${'─'.repeat(40)}`);
console.log(`Tests: ${passed + failed} | ✓ ${passed} | ${failed} failed`);
if (failed > 0) process.exit(1);
