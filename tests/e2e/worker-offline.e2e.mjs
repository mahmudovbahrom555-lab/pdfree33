// SPDX-License-Identifier: AGPL-3.0-only
// ============================================================
//  tests/e2e/worker-offline.e2e.mjs — a tool still starts when the connection
//  drops after it was opened (2026-10-16).
//
//  A tool's worker is only made when its button is pressed; its scripts
//  (the worker, pdf-lib) came over the network then, and a connection lost
//  meanwhile left Merge, Compress, Organize, PowerPoint unable to start —
//  "NetworkError: Failed to execute 'importScripts'", 10 people in 3 days,
//  shown as a bare "Worker error". Now they're fetched into the service
//  worker's cache when the tool opens (processor.js warmToolScripts), and a
//  worker that still can't load says what happened.
//  Run: node tests/e2e/worker-offline.e2e.mjs   (dist/ served on :8934)
// ============================================================

import { chromium } from 'playwright';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE_URL = process.env.PDFREE_BASE_URL || 'http://localhost:8934';
const FIX = path.join(__dirname, '..', 'fixtures');

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); failed++; }
}

async function open(ctx, url, files) {
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    const o = URL.createObjectURL.bind(URL);
    URL.createObjectURL = x => { if (x instanceof Blob && x.size > 500 && /pdf|zip/.test(x.type)) window.__result = x; return o(x); };
    document.addEventListener('pdfree:error', e => { window.__error = e.detail; });
  });
  await page.goto(BASE_URL + url, { waitUntil: 'load' });
  await page.setInputFiles('#fileInput', files);
  await page.waitForFunction(() => !document.querySelector('#mergeBtn')?.disabled, null, { timeout: 30000 });
  await page.waitForTimeout(3500);           // the page idles: its tool's scripts are fetched
  return page;
}
const outcome = page => page.waitForFunction(() => window.__result || window.__error, null, { timeout: 60000 })
  .then(() => page.evaluate(() => (window.__result ? null : window.__error)));

const browser = await chromium.launch();
console.log(`\nworker scripts and a dropped connection E2E (${BASE_URL}):`);
try {
  for (const [tool, url, files] of [
    ['Merge', '/merge-pdf/', [path.join(FIX, 'normal-3page.pdf'), path.join(FIX, 'normal-1page.pdf')]],
    ['Organize', '/organize-pdf/', [path.join(FIX, 'normal-3page.pdf')]],
  ]) {
    await test(`${tool} still runs when the connection drops after the tool was opened`, async () => {
      const ctx = await browser.newContext();
      const page = await open(ctx, url, files);
      await ctx.setOffline(true);
      await page.click('#mergeBtn');
      const error = await outcome(page);
      await ctx.close();
      if (error) throw new Error(JSON.stringify(error));
    });
  }

  // The connection drops BEFORE the files are added (analytics 2026-11-11: "importScripts failed:
  // /js/watermarkImage.js" on Merge, 3 people; "/js/pageTreeCounts.js" on Split): adding files starts
  // Merge's page-count scan in the shared worker, and Split's worker imports pageTreeCounts.js —
  // neither was fetched when the tool opened.
  for (const [tool, url, files] of [
    ['Merge', '/merge-pdf/', [path.join(FIX, 'normal-3page.pdf'), path.join(FIX, 'normal-1page.pdf')]],
    ['Split', '/split-pdf/', [path.join(FIX, 'normal-3page.pdf')]],
  ]) {
    await test(`${tool}: the connection drops before the files are added — no script fails to load, the tool runs`, async () => {
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      const failures = [];
      page.on('console', m => { if (/importScripts|NetworkError|Failed to fetch/i.test(m.text())) failures.push(m.text().slice(0, 140)); });
      page.on('pageerror', e => failures.push(e.message.slice(0, 140)));
      await page.addInitScript(() => {
        const o = URL.createObjectURL.bind(URL);
        URL.createObjectURL = x => { if (x instanceof Blob && x.size > 500 && /pdf|zip/.test(x.type)) window.__result = x; return o(x); };
        document.addEventListener('pdfree:error', e => { window.__error = e.detail; });
      });
      await page.goto(BASE_URL + url, { waitUntil: 'load' });
      await page.waitForTimeout(3500);           // the page idles: its tool's scripts are fetched
      await ctx.setOffline(true);
      await page.setInputFiles('#fileInput', files);
      await page.waitForFunction(() => !document.querySelector('#mergeBtn')?.disabled, null, { timeout: 30000 });
      await page.waitForTimeout(2000);
      // Split as one file: a ZIP needs JSZip, which by design loads only when a
      // tool needs it, retried on the next press (cdn-fallback.e2e.mjs) — not here
      if (tool === 'Split') await page.evaluate(() => { const r = document.querySelector('input[name="extMode"][value="single"]'); r.checked = true; r.dispatchEvent(new Event('change', { bubbles: true })); });
      await page.click('#mergeBtn');
      const error = await outcome(page);
      await ctx.close();
      if (error) throw new Error(JSON.stringify(error));
      if (failures.length) throw new Error(failures.join(' | '));
    });
  }

  await test('pdf.js does not load: Split says the connection dropped (not "damaged"), and Try again works', async () => {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    let block = true;
    await ctx.route('**/vendor/pdfjs-4.10.38/pdf.min.js*', r => (block ? r.abort() : r.continue()));   // its retry URLs too
    const page = await ctx.newPage();
    await page.goto(BASE_URL + '/split-pdf/', { waitUntil: 'load' });
    await page.setInputFiles('#fileInput', path.join(FIX, 'normal-3page.pdf'));
    const panel = page.locator('#splitOptions [role=alert]');
    await panel.waitFor({ timeout: 30000 });
    const text = await panel.innerText();
    if (!/connection/i.test(text) || /corrupt|unusual/i.test(text)) throw new Error(`panel: ${text.slice(0, 160)}`);
    block = false;
    await panel.locator('button').click();
    await page.waitForFunction(() => !document.querySelector('#mergeBtn')?.disabled && document.querySelector('#splitOptions .split-range, #splitOptions input'), null, { timeout: 30000 });
    await ctx.close();
  });

  await test('a worker whose script does not load says so, as worker_load_failed', async () => {
    // no service worker, the worker's own script refused: the case warming can't save
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    await ctx.route('**/organizeWorker.js', r => r.abort());
    const page = await open(ctx, '/organize-pdf/', [path.join(FIX, 'normal-3page.pdf')]);
    await page.click('#mergeBtn');
    const error = await outcome(page);
    await ctx.close();
    if (!error) throw new Error('no error');
    if (error.errorType !== 'worker_load_failed') throw new Error(`type ${error.errorType}`);
    if (!/connection/i.test(error.message) || /Worker error/.test(error.message)) throw new Error(`message: ${error.message}`);
  });

  // pdf.js whose worker can't start: its main-thread fallback fails too
  // ("Setting up fake worker failed"), and every later press failed the same
  // way until a reload — a Chinese Android user pressed 8 times (2026-12-02).
  // Now the message says to reload, and the tap does (counted).
  await test('pdf.js worker blocked: "reload the page" — the tap reloads it, counted; not the raw "fake worker" text', async () => {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    const events = [];
    await ctx.route('**/api/analytics', r => {
      const d = JSON.parse(r.request().postData() || '{}');
      if (d.event === 'Tool Error' || d.event === 'Tool Notice') events.push(d.props.error_type || d.props.notice);
      return r.fulfill({ status: 204, body: '' });
    });
    await ctx.route(/pdf\.worker/, r => r.abort());
    await ctx.addInitScript(() => Object.defineProperty(navigator, 'webdriver', { get: () => false }));
    try {
      const page = await ctx.newPage();
      await page.goto(BASE_URL + '/pdf-to-powerpoint/', { waitUntil: 'load' });
      await page.setInputFiles('#fileInput', path.join(__dirname, '..', 'fixtures', 'pdf2ppt', 'slide.pdf'));
      await page.waitForFunction(() => !document.querySelector('#mergeBtn').disabled, null, { timeout: 30000 });
      await page.waitForTimeout(1000);
      await page.click('#mergeBtn');
      await page.waitForFunction(() => /reload/i.test(document.querySelector('#toast.show')?.textContent || ''), null, { timeout: 30000 });
      const text = await page.locator('#toast').textContent();
      if (/fake worker/i.test(text)) throw new Error(`raw text shown: ${text}`);
      if (!events.includes('pdfjs_worker_failed')) throw new Error(`error counted as: ${events.join()}`);
      const reloaded = page.waitForNavigation({ timeout: 10000 }).then(() => true, () => false);
      await page.click('#toast');
      if (!(await reloaded)) throw new Error('the tap did not reload the page');
      if (!events.includes('reload_after_worker_failed')) throw new Error(`tap not counted: ${events.join()}`);
    } finally { await ctx.close(); }
  });
} finally {
  await browser.close();
}
console.log(`\n${'─'.repeat(40)}`);
console.log(`Tests: ${passed + failed} | ✓ ${passed} | ${failed} failed`);
if (failed > 0) process.exit(1);
