// SPDX-License-Identifier: AGPL-3.0-only
// ============================================================
//  tests/e2e/file-unreadable.e2e.mjs — a file that changed after it was
//  selected (2026-10-13).
//
//  A user's Merge failed with Chrome's raw "The requested file could not be
//  read, typically due to permission problems that have occurred after a
//  reference to a file was acquired." (MERGE-C308 — the unclassified bucket).
//  Chrome refuses to read a File whose file on disk changed since it was
//  picked: saved again by another app, moved, deleted, a cloud-drive file not
//  on the device. Since 2026-10-16 every added file is copied when it is
//  added, and such a file is simply processed: change or delete it on disk
//  after adding it, press the button — the result comes out.
//
//  And a file removed from the list right after the button was pressed (the
//  click waits a frame and the password check, the list not locked yet):
//  PDF→JPG ran on an empty list — "Cannot read properties of undefined
//  (reading 'size')", PDF2JPG-2431, 8 times in two weeks from India.
//
//  And when a file can't be copied (past the copy budget: 150 MB on a device
//  with under 4 GB of memory) and then can't be read, the error says why in
//  a "File Unreadable" event (SPLIT-DFCC, 2026-10-23: the cause couldn't be
//  told). Here: 2 GB, a 160 MB PDF, deleted after it was added → copy=over_budget;
//  then the file is marked in the list, a second press doesn't repeat the error,
//  and "choose again" puts a new file in its place, which runs.
//
//  Run: node tests/e2e/file-unreadable.e2e.mjs   (dist/ served on :8934)
// ============================================================

import { chromium } from 'playwright';
import { appendFileSync, readFileSync, closeSync, copyFileSync, mkdtempSync, openSync, rmSync, writeSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE_URL = process.env.PDFREE_BASE_URL || 'http://localhost:8934';
const GT = path.join(__dirname, '..', 'corpus', 'groundtruth');
const JPG = path.join(__dirname, '..', 'fixtures', 'gray-scan.jpg');

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); failed++; }
}

const dir = mkdtempSync(path.join(tmpdir(), 'pdfree-unreadable-'));
// a real PDF of `mb` MB: one page, its content stream all spaces
function bigPdf(name, mb) {
  const file = path.join(dir, name), N = mb * 1048576, fd = openSync(file, 'w');
  const head = '%PDF-1.4\n', objs = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 4 0 R>>'];
  let at = 0; const offs = []; const put = t => { writeSync(fd, t); at += Buffer.byteLength(t); };
  put(head);
  objs.forEach((o, i) => { offs.push(at); put(`${i + 1} 0 obj ${o} endobj\n`); });
  offs.push(at); put(`4 0 obj <</Length ${N}>> stream\n`);
  const chunk = Buffer.alloc(8 * 1048576, 0x20);
  for (let k = 0; k < N / chunk.length; k++) { writeSync(fd, chunk); at += chunk.length; }
  put('\nendstream endobj\n');
  const xref = at;
  put(`xref\n0 5\n0000000000 65535 f \n${offs.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer <</Size 5/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`);
  closeSync(fd);
  return file;
}

const browser = await chromium.launch();
try {
  // Each added file is copied when it is added (files.js _keepCopy), so a file
  // changed, deleted or swapped on disk afterwards is still processed — the
  // error above (MERGE-C308), and ORGANIZE-1455 (2026-10-16: a merged PDF
  // opened in Organize, pages arranged, then "Couldn't read"), never come up.
  const result = async (page, run) => {
    await page.addInitScript(() => {
      const o = URL.createObjectURL.bind(URL);
      URL.createObjectURL = x => { if (x instanceof Blob && x.size > 500 && /pdf|zip/.test(x.type)) window.__result = x; return o(x); };
      document.addEventListener('pdfree:error', e => { window.__error = e.detail.message; });
    });
    await run();
    await page.waitForFunction(() => window.__result || window.__error, null, { timeout: 90000 });
    const error = await page.evaluate(() => window.__error);
    if (error) throw new Error(error);
  };

  await test('Merge still merges a file changed on disk after it was added', async () => {
    const changed = path.join(dir, 'report.pdf'), other = path.join(dir, 'second.pdf');
    copyFileSync(path.join(GT, 'en-web.pdf'), changed);
    copyFileSync(path.join(GT, 'ru-web.pdf'), other);
    const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
    await result(page, async () => {
      await page.goto(`${BASE_URL}/merge-pdf/`, { waitUntil: 'load' });
      await page.setInputFiles('#fileInput', [changed, other]);
      await page.waitForFunction(() => !document.querySelector('#mergeBtn')?.disabled, null, { timeout: 30000 });
      await page.waitForTimeout(1500);
      appendFileSync(changed, '\n% saved again by another app\n');
      await page.click('#mergeBtn');
    });
  });

  for (const [tool, url, prep] of [
    ['Organize', '/organize-pdf/', null],
    ['Compress (the file goes to a worker)', '/compress-pdf/', () => {
      const i = document.querySelector('input[name="compressPreset"][value="medium"]');
      i.checked = true; i.dispatchEvent(new Event('change', { bubbles: true }));
    }],
  ]) {
    await test(`${tool} still runs on a file deleted from disk after it was added`, async () => {
      const gone = path.join(dir, `gone-${url.replace(/\W/g, '')}.pdf`);
      copyFileSync(path.join(GT, 'en-web.pdf'), gone);
      const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
      await result(page, async () => {
        await page.goto(BASE_URL + url, { waitUntil: 'load' });
        await page.setInputFiles('#fileInput', gone);
        await page.waitForFunction(() => !document.querySelector('#mergeBtn')?.disabled, null, { timeout: 30000 });
        await page.waitForTimeout(2000);
        rmSync(gone);
        if (prep) await page.evaluate(prep);
        await page.click('#mergeBtn');
      });
    });
  }

  await test('a file removed right after Convert was pressed is not processed — no error', async () => {
    const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.goto(`${BASE_URL}/pdf2jpg/`, { waitUntil: 'load' });
    await page.setInputFiles('#fileInput', path.join(GT, 'en-web.pdf'));
    await page.waitForFunction(() => !document.querySelector('#mergeBtn')?.disabled, null, { timeout: 60000 });
    await page.waitForTimeout(1500);
    await page.evaluate(() => { document.querySelector('#mergeBtn').click(); document.querySelector('.file-item-del').click(); });
    await page.waitForTimeout(3000);
    const toast = await page.evaluate(() => document.querySelector('#toast')?.innerText || '');
    if (/reading 'size'|Error ID/.test(toast) || errors.length) throw new Error(`toast: ${toast} | errors: ${errors}`);
  });
  await test('a file past the copy budget, then unreadable: the error says why (copy=over_budget)', async () => {
    const big = bigPdf('big.pdf', 160);
    const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
    const events = [];
    await page.route('**/api/analytics', r => { events.push(JSON.parse(r.request().postData() || '{}')); r.fulfill({ status: 204 }); });
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false });   // analytics on
      Object.defineProperty(Navigator.prototype, 'deviceMemory', { get: () => 2 });    // the 150 MB budget
      document.addEventListener('pdfree:error', e => { window.__error = e.detail.message; });
    });
    await page.goto(`${BASE_URL}/split-pdf/`, { waitUntil: 'load' });
    await page.setInputFiles('#fileInput', big);
    await page.waitForFunction(() => !document.querySelector('#mergeBtn')?.disabled, null, { timeout: 60000 });
    await page.waitForTimeout(2000);
    rmSync(big);
    await page.click('#mergeBtn');
    await page.waitForFunction(() => window.__error, null, { timeout: 60000 });
    await page.waitForTimeout(500);
    const ev = events.find(e => e.event === 'File Unreadable');
    if (!ev) throw new Error(`no File Unreadable event: ${JSON.stringify(events.map(e => e.event))}`);
    if (ev.props.tool !== 'split' || ev.props.copy !== 'over_budget' || ev.props.size !== '150–600 MB') throw new Error(JSON.stringify(ev.props));
    const err = events.find(e => e.event === 'Tool Error');
    if (err?.props.error_type !== 'file_unreadable' || 'copy' in err.props) throw new Error(`Tool Error changed: ${JSON.stringify(err?.props)}`);

    // and the way back: the file is marked in the list; the button doesn't
    // repeat the error; "choose again" puts a new file in its place, which runs
    if (!await page.locator('[data-reselect="0"]').count()) throw new Error('no "choose again" on the unreadable file');
    await page.evaluate(() => { window.__error = null; });
    await page.click('#mergeBtn');
    await page.waitForTimeout(1500);
    if (events.filter(e => e.event === 'Tool Error').length !== 1) throw new Error('the press repeated the error');
    const toast = await page.evaluate(() => document.querySelector('#toast')?.innerText || '');
    if (!toast.includes('big.pdf')) throw new Error(`no pointer to the file: ${toast}`);
    const again = path.join(dir, 'again.pdf'); copyFileSync(path.join(GT, 'en-web.pdf'), again);
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('[data-reselect="0"]')]);
    await chooser.setFiles(again);
    await page.waitForFunction(() => !document.querySelector('[data-reselect]') && document.querySelector('.file-item-name')?.textContent === 'again.pdf', null, { timeout: 30000 });
    await page.evaluate(() => {
      const o = URL.createObjectURL.bind(URL);
      URL.createObjectURL = x => { if (x instanceof Blob && x.size > 500 && /pdf|zip/.test(x.type)) window.__result = x; return o(x); };
    });
    await page.waitForTimeout(1500);
    await page.click('#mergeBtn');
    await page.waitForFunction(() => window.__result || window.__error, null, { timeout: 60000 });
    const after = await page.evaluate(() => window.__error);
    if (after) throw new Error(`the chosen-again file failed: ${after}`);
  });
  // The copy's stream breaks midway (a lapsed Android pick, a big file): a
  // streamed copy reports it as "TypeError: Failed to fetch", not
  // NotReadableError — the file stayed listed and failed later as "damaged"
  // (Split and Compress, Android/Edge, analytics 2026-11-11).
  const addBroken = (page, fileBroken) => page.evaluate(async ([b64, fileBroken]) => {
    const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const f = new File([bytes], 'scan.pdf', { type: 'application/pdf' });
    Object.defineProperty(f, 'stream', { configurable: true, value: () => new ReadableStream({ start(c) { c.enqueue(bytes.slice(0, 10)); }, pull(c) { c.error(new DOMException('x', 'NotReadableError')); } }) });
    if (fileBroken) {
      const err = () => Promise.reject(new DOMException('gone', 'NotReadableError'));
      Object.defineProperty(f, 'arrayBuffer', { configurable: true, value: err });
      const realSlice = f.slice.bind(f);
      Object.defineProperty(f, 'slice', { configurable: true, value: (...a) => { const s = realSlice(...a); Object.defineProperty(s, 'arrayBuffer', { value: err }); return s; } });
    }
    const dt = new DataTransfer(); dt.items.add(f);
    const input = document.getElementById('fileInput'); input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true }));
  }, [readFileSync(path.join(GT, 'en-web.pdf')).toString('base64'), fileBroken]);

  await test('the copy breaks midway and the file is gone: taken off the list at once, with why (not "damaged" later)', async () => {
    const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
    await page.goto(`${BASE_URL}/split-pdf/`, { waitUntil: 'load' });
    // every toast text from the moment the file is added (a slow CI runner missed a one-off poll, 2026-11-12)
    await page.evaluate(() => {
      window.__toasts = new Set();
      setInterval(() => { const t = document.querySelector('#toast')?.innerText; if (t) window.__toasts.add(t); }, 50);
    });
    await addBroken(page, true);
    // the outcome first: the file leaves the list
    await page.waitForFunction(() => document.querySelectorAll('#fileList .file-item').length === 0 && window.__toasts.size > 0, null, { timeout: 30000 })
      .catch(() => {});
    const toasts = await page.evaluate(() => [...window.__toasts]);
    if (!toasts.some(t => /Couldn't read/.test(t))) throw new Error('no "Couldn\'t read" toast; seen: ' + JSON.stringify(toasts));
    const listed = await page.evaluate(() => document.querySelectorAll('#fileList .file-item').length);
    const panel = await page.evaluate(() => document.querySelector('#splitOptions')?.innerText || '');
    await page.context().close();
    if (listed !== 0) throw new Error(`still listed: ${listed}`);
    if (/corrupt|unusual/i.test(panel)) throw new Error(`called damaged: ${panel.slice(0, 120)}`);
  });

  await test('the copy breaks midway but the file reads fine: it stays and the tool works', async () => {
    const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
    await result(page, async () => {
      await page.goto(`${BASE_URL}/split-pdf/`, { waitUntil: 'load' });
      await addBroken(page, false);
      await page.waitForFunction(() => !document.querySelector('#mergeBtn')?.disabled, null, { timeout: 30000 });
      await page.waitForTimeout(1000);
      await page.click('#mergeBtn');
    });
    await page.context().close();
  });
  // Pressed while the private copy is still being made (jpg2pdf, Android, analytics 2026-11-11:
  // copy=copying, file_unreadable 3 s after adding): the tool waits for the copy, then uses it.
  await test('pressed while the copy is still being made: the tool waits and uses the copy', async () => {
    const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
    await result(page, async () => {
      await page.goto(`${BASE_URL}/jpg2pdf/`, { waitUntil: 'load' });
      await page.evaluate(async b64 => {
        const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
        const f = new File([bytes], 'photo.jpg', { type: 'image/jpeg' });
        // the copy streams slowly; the file itself can no longer be read (a lapsed Android pick)
        Object.defineProperty(f, 'stream', { configurable: true, value: () => new ReadableStream({ async start(c) { await new Promise(r => setTimeout(r, 3000)); c.enqueue(bytes); c.close(); } }) });
        const err = () => Promise.reject(new DOMException('gone', 'NotReadableError'));
        Object.defineProperty(f, 'arrayBuffer', { configurable: true, value: err });
        const realSlice = f.slice.bind(f);
        Object.defineProperty(f, 'slice', { configurable: true, value: (...a) => { const s = realSlice(...a); Object.defineProperty(s, 'arrayBuffer', { value: err }); return s; } });
        const dt = new DataTransfer(); dt.items.add(f);
        const input = document.getElementById('fileInput'); input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true }));
      }, readFileSync(JPG).toString('base64'));
      await page.waitForFunction(() => !document.querySelector('#mergeBtn')?.disabled, null, { timeout: 10000 });
      await page.click('#mergeBtn');
    });
    await page.context().close();
  });
  // Over the limit is said when the file is added, on its row and in a message
  // with what can be done — it was said only after Start, for 8 s, and 17 of
  // 18 sessions pressing Start again and again with no result had such a file
  // (2026-12-20..26). Inside Split there is no "use Split PDF first".
  await test('a file over the limit: marked on its row and told at once, no Start; Split never says "split first"', async () => {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, 'deviceMemory', { get: () => 2 }));   // the base limits
    const at = async (tool, file) => {
      const page = await ctx.newPage();
      await page.goto(`${BASE_URL}/${tool}/`, { waitUntil: 'load' });
      await page.setInputFiles('#fileInput', file);
      await page.waitForSelector('.file-item-name', { timeout: 30000 });
      await page.waitForTimeout(500);
      const got = await page.evaluate(() => ({ row: document.querySelector('.file-item-unreadable')?.innerText || '',
        toast: document.querySelector('#toast.show')?.innerText || '' }));
      await page.close();
      return got;
    };
    const split = await at('split-pdf', bigPdf('split210.pdf', 210));
    if (!split.row.includes('200')) throw new Error(`Split row: ${split.row}`);
    if (!split.toast.includes('200') || /Split PDF first/.test(split.toast) || !/computer.*500 MB/.test(split.toast)) throw new Error(`Split toast: ${split.toast}`);
    const compress = await at('compress-pdf', bigPdf('compress180.pdf', 180));
    if (!compress.row.includes('150') || !/Split PDF first/.test(compress.toast)) throw new Error(`Compress: ${JSON.stringify(compress)}`);
    const fits = await at('split-pdf', path.join(GT, 'en-web.pdf'));
    if (fits.row || /limit/.test(fits.toast)) throw new Error(`a small file was marked: ${JSON.stringify(fits)}`);
    await ctx.close();
  });
  // A phone that says 2 GB (Redmi 8): Android closed the tab under Compress at
  // 140 MB, twice (2026-12-27). A file of 100 MB or more under the limit is
  // said as a risk when it is added — the button still works.
  await test('a phone with little memory: a 120 MB file is said to be a risk on its row and in a message, Start still enabled', async () => {
    const ctx = await browser.newContext({ serviceWorkers: 'block', isMobile: true, hasTouch: true, viewport: { width: 360, height: 628 },
      userAgent: 'Mozilla/5.0 (Linux; Android 10; Redmi 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36' });
    await ctx.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'deviceMemory', { get: () => 2 });
      Object.defineProperty(Navigator.prototype, 'userAgentData', { get: () => ({ mobile: true, brands: [], platform: 'Android' }) });
    });
    const page = await ctx.newPage();
    await page.goto(`${BASE_URL}/compress-pdf/`, { waitUntil: 'load' });
    await page.setInputFiles('#fileInput', bigPdf('phone120.pdf', 120));
    await page.waitForSelector('.file-item-name', { timeout: 30000 });
    await page.waitForTimeout(500);
    const got = await page.evaluate(() => ({ row: document.querySelector('.file-item-unreadable')?.innerText || '',
      toast: document.querySelector('#toast.show')?.innerText || '', disabled: document.getElementById('mergeBtn').disabled }));
    if (!/memory/.test(got.row) || !/120(\.0)? MB/.test(got.toast) || !/close the page/.test(got.toast) || !/Split PDF first/.test(got.toast) || got.disabled)
      throw new Error(JSON.stringify(got));
    await page.close();
    const small = await ctx.newPage();
    await small.goto(`${BASE_URL}/compress-pdf/`, { waitUntil: 'load' });
    await small.setInputFiles('#fileInput', path.join(GT, 'en-web.pdf'));
    await small.waitForSelector('.file-item-name', { timeout: 30000 });
    await small.waitForTimeout(500);
    const none = await small.evaluate(() => (document.querySelector('.file-item-unreadable')?.innerText || '') + (document.querySelector('#toast.show')?.innerText || ''));
    if (/memory/.test(none)) throw new Error(`a small file was warned: ${none}`);
    await ctx.close();
  });
  // The browser closing the tab under a run (as Android did on the Redmi): the
  // page came back empty and said nothing. Now, at the next load of the same
  // tab, it says the last run didn't finish and why; a run left by the person
  // (reload, another page) says nothing. A killed renderer fires no pagehide —
  // here the page gets none (headless Chromium can't reload a crashed page;
  // the real kill was checked on a phone).
  await test('a tab the browser closed during a run says so when it opens again; a page the person left does not', async () => {
    const big = bigPdf('run80.pdf', 80);   // a run of some seconds, still going at the reload
    const runThenReload = async ctx => {
      const page = await ctx.newPage();
      await page.goto(`${BASE_URL}/compress-pdf/`, { waitUntil: 'load' });
      await page.setInputFiles('#fileInput', big);
      await page.waitForFunction(() => !document.getElementById('mergeBtn').disabled, null, { timeout: 30000 });
      await page.click('#mergeBtn');
      await page.waitForFunction(() => sessionStorage.getItem('pdfree-run') === 'compress', null, { timeout: 10000 });
      await page.reload({ waitUntil: 'load' });
      await page.waitForTimeout(1000);
      return page.evaluate(() => ({ toast: document.querySelector('#toast.show')?.innerText || '', mark: sessionStorage.getItem('pdfree-run') }));
    };
    const leftCtx = await browser.newContext({ serviceWorkers: 'block' });
    const left = await runThenReload(leftCtx);
    await leftCtx.close();
    if (/didn't finish/.test(left.toast) || left.mark) throw new Error(`said after a reload by the person: ${JSON.stringify(left)}`);
    const killedCtx = await browser.newContext({ serviceWorkers: 'block' });
    await killedCtx.addInitScript(() => {
      const add = EventTarget.prototype.addEventListener;
      EventTarget.prototype.addEventListener = function (type, ...rest) { if (type === 'pagehide' && this === window) return; return add.call(this, type, ...rest); };
    });
    const killed = await runThenReload(killedCtx);
    await killedCtx.close();
    if (!/didn't finish/.test(killed.toast) || !/out of memory/.test(killed.toast) || !/Split PDF first/.test(killed.toast) || killed.mark)
      throw new Error(JSON.stringify(killed));
  });
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${'─'.repeat(40)}`);
console.log(`Tests: ${passed + failed} | ✓ ${passed} | ${failed} failed`);
if (failed > 0) process.exit(1);
