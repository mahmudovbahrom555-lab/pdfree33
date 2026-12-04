// SPDX-License-Identifier: AGPL-3.0-only
// ============================================================
//  tests/e2e/file-added-analytics.e2e.mjs — "File Added" once per attempt
//  (2026-10-25). It fired only when the list held exactly one file, so Merge
//  and JPG→PDF — files several at a time — showed 11 % and 9 % of opens adding
//  one (Split 65 %). An attempt runs from a tool opening, or a result, to the
//  next result: one event however many files come, none more for removing and
//  adding again, a new one after a result or in another tool. The event holds
//  no file name. And Draw, which downloads its result itself, sends Tool
//  Success and Download like every other tool. Analytics calls are
//  intercepted here, never sent.
//  Run: node tests/e2e/file-added-analytics.e2e.mjs   (dist/ served on :8934)
// ============================================================

import { chromium } from 'playwright';
import path from 'path';
import { fileURLToPath } from 'url';

const BASE_URL = process.env.PDFREE_BASE_URL || 'http://localhost:8934';
const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const A = path.join(FIX, 'normal-1page.pdf'), B = path.join(FIX, 'normal-3page.pdf'), C = path.join(FIX, 'minimal.pdf');

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); failed++; }
}

const browser = await chromium.launch();
async function open(toolPath) {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  await context.addInitScript(() => Object.defineProperty(navigator, 'webdriver', { get: () => false }));
  const page = await context.newPage();
  const events = [];
  await page.route('**/api/analytics', r => { events.push(JSON.parse(r.request().postData())); r.fulfill({ status: 200, body: 'OK' }); });
  await page.goto(BASE_URL + toolPath, { waitUntil: 'load' });
  const added = () => events.filter(e => e.event === 'File Added');
  const settle = () => page.waitForTimeout(1500);
  return { context, page, events, added, settle };
}

console.log(`\nFile Added per attempt E2E (${BASE_URL}):`);

await test('Merge: three files at once count once; the event holds the tool and a size band, no file name', async () => {
  const s = await open('/merge-pdf/');
  try {
    await s.page.setInputFiles('#fileInput', [A, B, C]); await s.settle();
    const fa = s.added();
    if (fa.length !== 1) throw new Error(`${fa.length} File Added`);
    const keys = Object.keys(fa[0].props).sort().join(',');
    if (keys !== 'def,locale,session,size,tool') throw new Error(`props: ${keys}`);
    if (fa[0].props.tool !== 'merge' || fa[0].props.def !== 2) throw new Error(JSON.stringify(fa[0].props));
    if (JSON.stringify(fa[0]).includes('normal-')) throw new Error('a file name in the event');
  } finally { await s.context.close(); }
});

await test('Merge: one file, then two more — still one attempt', async () => {
  const s = await open('/merge-pdf/');
  try {
    await s.page.setInputFiles('#fileInput', A); await s.settle();
    await s.page.setInputFiles('#fileInput', [B, C]); await s.settle();
    if (s.added().length !== 1) throw new Error(`${s.added().length} File Added`);
  } finally { await s.context.close(); }
});

await test('Merge: files removed and added again before a result — still one attempt', async () => {
  const s = await open('/merge-pdf/');
  try {
    await s.page.setInputFiles('#fileInput', [A, B]); await s.settle();
    while (await s.page.$('.file-item-del')) { await s.page.click('.file-item-del'); await s.page.waitForTimeout(300); }
    await s.page.setInputFiles('#fileInput', [A, C]); await s.settle();
    if (s.added().length !== 1) throw new Error(`${s.added().length} File Added`);
  } finally { await s.context.close(); }
});

await test('Split: after a result, the next file starts a new attempt — one more event', async () => {
  const s = await open('/split-pdf/');
  try {
    await s.page.setInputFiles('#fileInput', B); await s.settle();
    await s.page.click('#mergeBtn');
    await s.page.waitForFunction(() => !document.querySelector('#successCard')?.hidden, null, { timeout: 60000 });
    await s.settle();
    if (!s.events.some(e => e.event === 'Tool Success')) throw new Error('no Tool Success — the test tests nothing');
    while (await s.page.$('.file-item-del')) { await s.page.click('.file-item-del'); await s.page.waitForTimeout(300); }
    await s.page.setInputFiles('#fileInput', A); await s.settle();
    if (s.added().length !== 2) throw new Error(`${s.added().length} File Added, expected 2`);
  } finally { await s.context.close(); }
});

await test('another tool opened in the page: its first file counts for it', async () => {
  const s = await open('/merge-pdf/');
  try {
    await s.page.setInputFiles('#fileInput', [A, B]); await s.settle();
    await s.page.evaluate(() => document.querySelector('a[data-tool="split"]')?.click());
    await s.page.waitForTimeout(1500);
    if (!s.events.some(e => e.event === 'Tool Open' && e.props.tool === 'split')) throw new Error('split not opened in the page');
    while (await s.page.$('.file-item-del')) { await s.page.click('.file-item-del'); await s.page.waitForTimeout(300); }
    await s.page.setInputFiles('#fileInput', C); await s.settle();
    const tools = s.added().map(e => e.props.tool).join(',');
    if (tools !== 'merge,split') throw new Error(`File Added for: ${tools}`);
  } finally { await s.context.close(); }
});

// Draw downloads its result itself: Tool Success and Download were never sent
// (verified on pdfree.io 2026-10-25: annotated.pdf saved, events Tool Open and
// File Added only).
async function drawStroke(page, dx = 0) {
  const bb = await (await page.$('#drawCanvas')).boundingBox();
  await page.mouse.move(bb.x + 80 + dx, bb.y + 80); await page.mouse.down();
  for (let k = 1; k <= 10; k++) await page.mouse.move(bb.x + 80 + dx + k * 15, bb.y + 80 + k * 8);
  await page.mouse.up(); await page.waitForTimeout(300);
}
await test('Draw: a downloaded drawing sends Tool Success and Download once per result, after the download — none with nothing drawn, none for the same drawing again', async () => {
  const s = await open('/draw-on-pdf/');
  const context = s.context;
  try {
    const at = {};
    s.page.on('download', () => { at.download ??= Date.now(); });
    await s.page.route('**/api/analytics', r => {
      const e = JSON.parse(r.request().postData()); s.events.push(e);
      if (e.event === 'Tool Success') at.success ??= Date.now();
      r.fulfill({ status: 200, body: 'OK' });
    });
    await s.page.setInputFiles('#fileInput', B); await s.page.waitForTimeout(5000);
    await s.page.click('#downloadPdfBtn'); await s.settle();   // nothing drawn: no result
    const count = name => s.events.filter(e => e.event === name && e.props.tool === 'draw-pdf').length;
    if (count('Tool Success')) throw new Error('a success with nothing drawn');
    await drawStroke(s.page);
    const [dl] = await Promise.all([s.page.waitForEvent('download', { timeout: 60000 }), s.page.click('#downloadPdfBtn')]);
    await s.settle();
    if (!dl) throw new Error('no download');
    if (count('Tool Success') !== 1 || count('Download') !== 1) throw new Error(`success ${count('Tool Success')}, download ${count('Download')}`);
    if (!(at.download <= at.success)) throw new Error('success sent before the download started');
    await Promise.all([s.page.waitForEvent('download', { timeout: 60000 }), s.page.click('#downloadPdfBtn')]);   // same drawing again
    await s.settle();
    if (count('Tool Success') !== 1 || count('Download') !== 1) throw new Error(`the same drawing again: success ${count('Tool Success')}, download ${count('Download')}`);
    await drawStroke(s.page, 120);   // a new stroke: a new result
    await Promise.all([s.page.waitForEvent('download', { timeout: 60000 }), s.page.click('#downloadPdfBtn')]);
    await s.settle();
    if (count('Tool Success') !== 2 || count('Download') !== 2) throw new Error(`a changed drawing: success ${count('Tool Success')}, download ${count('Download')}`);
    if (s.events.some(e => /normal-3page|annotated/.test(JSON.stringify(e)))) throw new Error('a file name in an event');
  } finally { await context.close(); }
});

// PDF to Word (2026-11-14): its success also says the page count as a range
// and whether text recognition ran — a quarter of 1–10 MB runs took over two
// minutes and nothing said why. Privacy page: "for PDF to Word".
for (const [name, fixture, pages, ocr] of [
  ['a text PDF: 3 pages, no recognition', B, '1–5', 'no'],
  ['a scan: recognition yes', path.join(FIX, 'pdf2word_scan_ar_no_text.pdf'), null, 'yes'],
]) {
  await test(`PDF to Word, ${name}`, async () => {
    const s = await open('/pdf-to-word/');
    try {
      await s.page.setInputFiles('#fileInput', fixture);
      await s.page.waitForFunction(() => !document.getElementById('mergeBtn').disabled, null, { timeout: 30000 });
      await s.page.click('#mergeBtn');
      await s.page.waitForFunction(() => document.getElementById('successCard')?.offsetParent, null, { timeout: 240000 });
      await s.settle();
      const ok = s.events.filter(e => e.event === 'Tool Success');
      if (ok.length !== 1) throw new Error(`${ok.length} Tool Success`);
      const p = ok[0].props;
      if (p.tool !== 'pdf2word' || p.mode !== 'text' || p.ocr !== ocr || (pages && p.pages !== pages) || !/^(1–5|6–20|21–100|> 100)$/.test(p.pages)) throw new Error(JSON.stringify(p));
    } finally { await s.context.close(); }
  });
}

// An unexpected error says which file and line of our own code it came from
// (2026-11-14) — never another site's script, never a field's value.
await test('an unhandled rejection names our file and line; an object without a stack names nothing more', async () => {
  const s = await open('/pages-per-sheet/');
  try {
    await s.page.route('**/js/__probe.js', r => r.fulfill({ contentType: 'text/javascript', body:
      "Promise.reject(new Error('probe one'));\nPromise.reject({ error: new Error('probe two') });\nPromise.reject({ secret: 'my-file.pdf' });\n" }));
    await s.page.evaluate(() => { const el = document.createElement('script'); el.src = '/js/__probe.js'; document.head.append(el); });
    await s.settle();
    const errs = s.events.filter(e => e.event === 'Tool Error').map(e => e.props.error_type);
    const want = ['unhandled_rejection: probe one @__probe.js:1', 'unhandled_rejection: Object {error} @__probe.js:2', 'unhandled_rejection: Object {secret}'];
    for (const w of want) if (!errs.includes(w)) throw new Error(`missing "${w}" in ${JSON.stringify(errs)}`);
    if (JSON.stringify(errs).includes('my-file.pdf')) throw new Error('a value went into an event');
  } finally { await s.context.close(); }
});

// A file a tool turns away: its extension goes into "File Rejected", never its name (2026-11-14).
await test('Word to PDF turns a .doc away: File Rejected {tool, ext} with no name', async () => {
  const s = await open('/word-to-pdf/');
  try {
    await s.page.setInputFiles('#fileInput', path.join(FIX, 'docx2pdf_legacy.doc'));
    await s.settle();
    const r = s.events.filter(e => e.event === 'File Rejected');
    if (r.length !== 1) throw new Error(`${r.length} File Rejected`);
    if (r[0].props.tool !== 'docx2pdf' || r[0].props.ext !== '.doc') throw new Error(JSON.stringify(r[0].props));
    if (JSON.stringify(r).includes('legacy')) throw new Error('a file name in the event');
  } finally { await s.context.close(); }
});

// A file whose name says nothing — "scan" from WeChat, "download.php" — is read
// before it is refused: 27 people in 90 days had a PDF or a photo turned away
// for its name alone, most of them on Merge (2026-12-04).
await test('Merge: a PDF and a photo without an extension are added as PDF and JPG; a Word file is still refused', async () => {
  const s = await open('/merge-pdf/');
  try {
    const fs = await import('fs');
    await s.page.setInputFiles('#fileInput', [
      { name: 'scan', mimeType: '', buffer: fs.readFileSync(A) },
      { name: 'download.php', mimeType: 'application/octet-stream', buffer: fs.readFileSync(path.join(FIX, 'merge_exif_rot6.jpg')) },
      { name: 'letter', mimeType: '', buffer: fs.readFileSync(path.join(FIX, 'docx2pdf_legacy.doc')) },
    ]);
    await s.settle();
    const names = await s.page.$$eval('.file-item-info', els => els.map(e => e.textContent));
    if (names.length !== 2 || !names[0].includes('scan.pdf') || !names[1].includes('download.jpg')) throw new Error(JSON.stringify(names));
    const n = s.events.filter(e => e.event === 'Tool Notice' && e.props.notice === 'file_type_from_content');
    if (n.length !== 1 || n[0].props.tool !== 'merge') throw new Error(`${n.length} notices`);
    const r = s.events.filter(e => e.event === 'File Rejected');
    if (r.length !== 1 || r[0].props.ext !== 'none') throw new Error(JSON.stringify(r.map(e => e.props)));
    if (!(await s.page.isVisible('#toast'))) throw new Error('no toast for the Word file');
    await s.page.click('#mergeBtn');
    await s.page.waitForFunction(() => document.getElementById('successCard')?.offsetParent, null, { timeout: 60000 });
  } finally { await s.context.close(); }
});

// A PDF dropped on JPG to PDF: 38 people in 90 days were told "select a JPG or
// PNG" (2026-12-04). Alone, one tap opens PDF to JPG with it; beside photos,
// one tap opens Merge with all of them.
await test('JPG to PDF: a PDF alone offers PDF to JPG; one tap opens it with the file', async () => {
  const s = await open('/jpg2pdf/');
  try {
    await s.page.setInputFiles('#fileInput', A); await s.settle();
    const text = await s.page.textContent('#toast');
    if (!/PDF to JPG/i.test(text) || !(await s.page.isVisible('#toast.toast--clickable'))) throw new Error(`toast: ${text}`);
    await s.page.click('#toast');
    await s.page.waitForFunction(() => /pdf2jpg/.test(location.pathname) && document.querySelectorAll('.file-item-info').length === 1, null, { timeout: 10000 });
    const notices = s.events.filter(e => e.event === 'Tool Notice').map(e => e.props.notice).join(',');
    if (notices !== 'pdf_offer_pdf2jpg,pdf_offer_pdf2jpg_taken') throw new Error(notices);
  } finally { await s.context.close(); }
});

await test('JPG to PDF: a PDF beside a photo offers Merge; one tap opens it with both, and they merge', async () => {
  const s = await open('/jpg2pdf/');
  try {
    await s.page.setInputFiles('#fileInput', path.join(FIX, 'merge_exif_rot6.jpg')); await s.settle();
    await s.page.setInputFiles('#fileInput', A); await s.settle();
    if (!/Merge/i.test(await s.page.textContent('#toast'))) throw new Error('no Merge offer');
    await s.page.click('#toast');
    await s.page.waitForFunction(() => /merge-pdf/.test(location.pathname) && document.querySelectorAll('.file-item-info').length === 2, null, { timeout: 10000 });
    await s.page.click('#mergeBtn');
    await s.page.waitForFunction(() => document.getElementById('successCard')?.offsetParent, null, { timeout: 60000 });
  } finally { await s.context.close(); }
});

await test('Merge: pressing the button sends one Tool Start before the success — tool and size band, no name', async () => {
  const s = await open('/merge-pdf/');
  try {
    await s.page.setInputFiles('#fileInput', [A, B]); await s.settle();
    await s.page.click('#mergeBtn');
    await s.page.waitForFunction(() => document.querySelector('#successCard')?.offsetParent, null, { timeout: 30000 });
    await s.settle();
    const names = s.events.map(e => e.event);
    const start = s.events.filter(e => e.event === 'Tool Start');
    if (start.length !== 1) throw new Error(`${start.length} Tool Start`);
    if (names.indexOf('Tool Start') > names.indexOf('Tool Success')) throw new Error(names.join(' > '));
    const keys = Object.keys(start[0].props).sort().join(',');
    if (keys !== 'locale,session,size,tool' || start[0].props.tool !== 'merge') throw new Error(JSON.stringify(start[0].props));
  } finally { await s.context.close(); }
});

await test('Compare: two files compared send Tool Start and Tool Success (it sent nothing before)', async () => {
  const s = await open('/compare-pdf/');
  try {
    await s.page.setInputFiles('#fileInput', [A, B]); await s.settle();   // the same file twice is one file
    await s.page.click('#mergeBtn');
    await s.page.waitForFunction(() => /Done/.test(document.querySelector('#progressLabel')?.textContent || '') || document.querySelector('#cmpAll, #cmpPrev'), null, { timeout: 60000 });
    await s.settle();
    const got = s.events.filter(e => e.props?.tool === 'compare').map(e => e.event);
    if (!got.includes('Tool Start') || !got.includes('Tool Success')) throw new Error(got.join(', ') || 'no compare events');
  } finally { await s.context.close(); }
});

await browser.close();
console.log(`\n${'─'.repeat(40)}`);
console.log(`Tests: ${passed + failed} | ✓ ${passed} | ${failed} failed`);
if (failed > 0) process.exit(1);
