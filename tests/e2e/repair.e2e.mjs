// SPDX-License-Identifier: AGPL-3.0-only
// ============================================================
//  tests/e2e/repair.e2e.mjs — "Tap to repair it and try again" on the
//  damaged-file error, in a real browser (2026-10-14).
//
//  Two damages our tools really hit: a content stream cut short ("Bad
//  encoding in flate stream", Resize) and a catalog whose /Pages isn't the
//  page tree ("catalog.Pages(...).traverse is not a function", Compress).
//  Each must first fail with the repair offer — then one tap repairs the
//  file, re-runs the tool and produces the result, its text read back with
//  the page's own pdf.js. Plus: a file with leading bytes before %PDF- is
//  no longer rejected as "not a valid PDF".
//  Fixtures: tests/fixtures/repair/ (built by pdf-lib or by hand, no user
//  documents).
//  Run: node tests/e2e/repair.e2e.mjs   (dist/ served on :8934)
// ============================================================

import { chromium } from 'playwright';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE_URL = process.env.PDFREE_BASE_URL || 'http://localhost:8934';
const FIX = path.join(__dirname, '..', 'fixtures', 'repair');

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); failed++; }
}

const browser = await chromium.launch();
async function open(tool, file) {
  const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
  await page.addInitScript(() => {
    const orig = URL.createObjectURL.bind(URL);
    URL.createObjectURL = b => { if (b instanceof Blob && /pdf/.test(b.type) && b.size > 0) window.__pdf = b; return orig(b); };
  });
  await page.goto(BASE_URL + tool, { waitUntil: 'load' });
  await page.setInputFiles('#fileInput', file);
  await page.waitForFunction(() => !document.querySelector('#mergeBtn')?.disabled, null, { timeout: 30000 });
  await page.waitForTimeout(1500);
  return page;
}
const toast = page => page.evaluate(() => (document.querySelector('#toast')?.innerText || '').trim());
async function resultText(page) {
  await page.waitForFunction(() => window.__pdf, null, { timeout: 60000 });
  return page.evaluate(async () => {
    await (await import('/js/pdf2jpgUI.js')).loadPdfJs();
    const doc = await window.pdfjsLib.getDocument({ data: new Uint8Array(await window.__pdf.arrayBuffer()) }).promise;
    let text = '';
    for (let i = 1; i <= doc.numPages; i++) text += (await (await doc.getPage(i)).getTextContent()).items.map(t => t.str).join(' ') + ' | ';
    return { pages: doc.numPages, text };
  });
}
// process → the damaged-file error offering a repair → tap it
async function failThenRepair(page) {
  await page.click('#mergeBtn');
  // a real button that stays (2026-12-26: the old "tap the message" offer was tapped by no one)
  await page.waitForSelector('#toast.show .toast-action', { timeout: 60000 });
  const offer = await toast(page);
  if (/Bad encoding|catalog|traverse|kids object|parse number/i.test(offer)) throw new Error(`raw engine text shown: ${offer}`);
  await page.waitForTimeout(13000);   // longer than the old 12 s message
  if (!(await page.locator('#toast.show .toast-action').isVisible())) throw new Error('the repair offer went away by itself');
  // it never covers the Start button
  const covered = await page.evaluate(() => {
    const b = document.getElementById('mergeBtn').getBoundingClientRect();
    return document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.closest('#toast') !== null;
  });
  if (covered) throw new Error('the repair offer covers the Start button');
  await page.click('#toast .toast-action');
}

console.log(`\nrepair E2E (${BASE_URL}):`);
try {
  await test('Resize, a content stream cut short: error offers repair → tap → resized PDF with the text before the cut', async () => {
    const page = await open('/resize-pdf-for-printing/', path.join(FIX, 'cut-stream.pdf'));
    await failThenRepair(page);
    const { text } = await resultText(page);
    if (!/Line 1 of a long page/.test(text) || !/Line 200 of a long page/.test(text)) throw new Error(text.slice(0, 200));
  });

  await test('Compress, a catalog not pointing at the page tree: error offers repair → tap → all 3 pages', async () => {
    const page = await open('/compress-pdf/', path.join(FIX, 'bad-catalog.pdf'));
    await failThenRepair(page);
    const { pages, text } = await resultText(page);
    if (pages !== 3 || !/Repair page 3/.test(text)) throw new Error(`${pages} pages: ${text.slice(0, 120)}`);
  });

  // pdf.js's own word for a broken page tree reached users raw (found by
  // the nightly robustness run) — now offered the repair like the others
  await test('PDF→Word, the same broken page tree: error offers repair → tap → a .docx', async () => {
    const page = await open('/pdf-to-word/', path.join(FIX, 'bad-catalog.pdf'));
    await page.evaluate(() => {
      const orig = URL.createObjectURL.bind(URL);
      URL.createObjectURL = b => { if (b instanceof Blob && /officedocument/.test(b.type)) window.__docx = b; return orig(b); };
    });
    await failThenRepair(page);
    await page.waitForFunction(() => window.__docx, null, { timeout: 90000 });
  });

  // Split lists pages before anything runs: on a file its engine can't open
  // the panel now says it's damaged and offers the repair — it used to show
  // the engine's text and leave the button on, which then answered "select
  // at least one page". fixtures/repair/cut-short.pdf: a file cut off after
  // its first objects (like a real 285-byte one from the cloud corpus) —
  // nothing to rebuild, so the repair says so.
  await test('Split on a file cut short: damaged-file panel with a repair button, process button off', async () => {
    const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
    await page.goto(BASE_URL + '/split-pdf/', { waitUntil: 'load' });
    await page.setInputFiles('#fileInput', path.join(FIX, 'cut-short.pdf'));
    await page.waitForSelector('#splitOptions [role="alert"] button', { timeout: 30000 });
    if (!(await page.evaluate(() => document.querySelector('#mergeBtn').disabled))) throw new Error('process button left on');
    await page.click('#splitOptions [role="alert"] button');
    await page.waitForFunction(() => /repair/i.test(document.querySelector('#toast')?.innerText || ''), null, { timeout: 30000 });
  });

  // pdf-lib's "Failed to parse number (line… col… offset…): \"\"" — 13 Split
  // runs of one file in two days, raw text, no repair (2026-12-28). The preview
  // (pdf.js) opens such a file, the run (pdf-lib) didn't.
  // fixtures/repair/bad-startxref.pdf (built
  // by pdf-lib + hand): saved twice, the first save's startxref value is junk —
  // pdf-lib reads the file front to back and stops there; qpdf follows the
  // last xref and rewrites it, which is the repair here.
  await test('Split, a file with junk after startxref: damaged message with a repair button → a result', async () => {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    const page = await ctx.newPage();
    await page.addInitScript(() => { const o = URL.createObjectURL.bind(URL); URL.createObjectURL = x => { if (x instanceof Blob && /pdf|zip/.test(x.type)) window.__out = x; return o(x); }; });
    await page.goto(BASE_URL + '/split-pdf/', { waitUntil: 'load' });
    await page.setInputFiles('#fileInput', path.join(FIX, 'bad-startxref.pdf'));
    await page.waitForFunction(() => !document.getElementById('mergeBtn').disabled, null, { timeout: 30000 });
    await failThenRepair(page);
    await page.waitForFunction(() => window.__out, null, { timeout: 60000 });
    await ctx.close();
  });

  // 2027-01-01: a Split user on a signed Chinese PDF, "pages 1 and 2 have no
  // content" — the xref names older copies of their content than the last ones
  // in the file, which pdf-lib read (js/staleCopies.js). Rewritten when added.
  for (const [tool, url, copies] of [['Split', '/split-pdf/?mode=single', 1], ['Merge', '/merge-pdf/', 2]]) {
    await test(`${tool}, a file whose xref names older copies of pages 1-2 than the last ones: pages keep their text, counted`, async () => {
      const ctx = await browser.newContext({ serviceWorkers: 'block' });
      const page = await ctx.newPage();
      const notices = [];
      await page.route('**/api/analytics', r => { const b = r.request().postDataJSON?.(); if (b?.event === 'Tool Notice') notices.push(b.props?.notice); r.fulfill({ status: 204 }); });
      await page.addInitScript(() => { const o = URL.createObjectURL.bind(URL); URL.createObjectURL = x => { if (x instanceof Blob && /pdf/.test(x.type) && x.size) window.__pdf = x; return o(x); }; });
      await page.goto(BASE_URL + url, { waitUntil: 'load' });
      const file = { name: 'stale-copy.pdf', mimeType: 'application/pdf', buffer: fs.readFileSync(path.join(FIX, 'stale-copy.pdf')) };
      await page.setInputFiles('#fileInput', Array.from({ length: copies }, (_, i) => ({ ...file, name: `stale-copy-${i + 1}.pdf` })));
      await page.waitForFunction(() => !document.getElementById('mergeBtn').disabled, null, { timeout: 30000 });
      await page.waitForTimeout(1500);
      await page.click('#mergeBtn');
      const { pages, text } = await resultText(page);
      if (pages !== 3 * copies || !/Stale copy page 1/.test(text) || !/Stale copy page 2/.test(text) || !/Stale copy page 3/.test(text)) throw new Error(`${pages} pages: ${text}`);
      if (!notices.includes('stale_copies_rebuilt')) throw new Error(`notices: ${notices.join(', ')}`);
      await ctx.close();
    });
  }

  // N-up (2026-12-25: 11 failures of a damaged file from 2 people, no repair tapped)
  await test('Pages per sheet, a catalog that is not the page tree: repair button → a result', async () => {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    const page = await ctx.newPage();
    await page.addInitScript(() => { const o = URL.createObjectURL.bind(URL); URL.createObjectURL = x => { if (x instanceof Blob && /pdf/.test(x.type)) window.__out = x; return o(x); }; });
    await page.goto(BASE_URL + '/pages-per-sheet/', { waitUntil: 'load' });
    await page.setInputFiles('#fileInput', path.join(FIX, 'bad-catalog.pdf'));
    await page.waitForTimeout(1500);
    await failThenRepair(page);
    await page.waitForFunction(() => window.__out, null, { timeout: 60000 });
    await ctx.close();
  });

  // A report sent from an automated browser — an AI agent's among them —
  // says so (owner, 2026-12-30: agents that hit a problem can tell us).
  await test('a feedback report from an automated browser is marked automated', async () => {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    const page = await ctx.newPage();
    let sent = null;
    await page.route('**/api/feedback', r => { sent = JSON.parse(r.request().postData() || '{}'); return r.fulfill({ status: 200, body: 'OK' }); });
    await page.goto(BASE_URL + '/merge-pdf/', { waitUntil: 'load' });
    await page.evaluate(async () => (await import('/js/feedback.js')).openFeedback('bug', { tool: 'merge' }));
    await page.fill('#fbModalText', 'Merged file lost its last page (a test report).');
    await page.click('#fbModalSend');
    for (let i = 0; i < 20 && !sent; i++) await page.waitForTimeout(250);
    await ctx.close();
    if (!sent) throw new Error('no report sent');
    if (sent.automated !== 'yes' || sent.tool !== 'merge') throw new Error(JSON.stringify({ automated: sent.automated, tool: sent.tool }));
  });

  // Merge (feedback 2026-12-29, zh): none of the files would load → the raw
  // "All files failed to load: … (CORRUPT)" with no repair. Now the damaged-file
  // message and its repair button; repairing gives the merged PDF.
  await test('Merge, two files with a catalog that is not the page tree: the damaged-file message with a repair button → tap → a merged PDF', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-dmg-'));
    const a = path.join(dir, '公司章程.pdf'), b = path.join(dir, 'second.pdf');
    fs.copyFileSync(path.join(FIX, 'bad-catalog.pdf'), a); fs.copyFileSync(path.join(FIX, 'bad-catalog.pdf'), b);
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    const page = await ctx.newPage();
    await page.addInitScript(() => { const o = URL.createObjectURL.bind(URL); URL.createObjectURL = x => { if (x instanceof Blob && /pdf/.test(x.type)) window.__out = x; return o(x); }; });
    await page.goto(BASE_URL + '/merge-pdf/', { waitUntil: 'load' });
    await page.setInputFiles('#fileInput', [a, b]);
    await page.waitForTimeout(2000);
    await failThenRepair(page);
    if (/All files failed to load/.test(await toast(page))) throw new Error('raw merge text shown');
    await page.waitForFunction(() => window.__out, null, { timeout: 60000 });
    await ctx.close();
  });

  await test('bytes before %PDF- (a saved HTTP response): accepted, not "not a valid PDF"', async () => {
    const file = path.join(os.tmpdir(), 'leading-bytes.pdf');
    fs.writeFileSync(file, Buffer.concat([Buffer.from('HTTP/1.1 200 OK\r\nContent-Type: application/pdf\r\n\r\n'), fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'nup', 'five-pages.pdf'))]));
    const page = await open('/rotate-pdf/', file);
    const listed = await page.evaluate(() => document.querySelectorAll('#fileList > *').length);
    if (listed !== 1) throw new Error(`file list: ${listed}; toast: ${await toast(page)}`);
  });
} finally {
  await browser.close();
}
console.log(`\n${'─'.repeat(40)}`);
console.log(`Tests: ${passed + failed} | ✓ ${passed} | ${failed} failed`);
if (failed > 0) process.exit(1);
