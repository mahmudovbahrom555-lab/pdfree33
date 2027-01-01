// SPDX-License-Identifier: AGPL-3.0-only
// ============================================================
//  tests/e2e/extract-noblank.e2e.mjs — Extract's "Without blank pages" in
//  a real browser (2026-10-14).
//
//  tests/fixtures/blank/mixed.pdf: 1 text, 2 white, 3 a scanned blank sheet
//  (grey noise, a dark strip at the edge), 4 text, 5 only a page number.
//  Pages 2 and 3 must be left out; 5 kept — a page with anything on it is
//  never dropped. The saved PDF read back with pdf.js.
//  Run: node tests/e2e/extract-noblank.e2e.mjs   (dist/ served on :8934)
// ============================================================

import { chromium } from 'playwright';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import os from 'os';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import crypto from 'crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE_URL = process.env.PDFREE_BASE_URL || 'http://localhost:8934';

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); failed++; }
}

// 40 pages of 2 MB each (an uncompressible comment in each page's content) —
// for the previews that read a file in pieces
async function bigPagesPdf() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let n = 1; n <= 40; n++) {
    const pg = doc.addPage([300, 400]);
    pg.drawText(`Page ${n}`, { x: 40, y: 340, size: 24, font });
    const filler = doc.context.stream(`% ${crypto.randomBytes(1536 * 1024).toString('base64')}\n`);
    pg.node.addContentStream(doc.context.register(filler));
  }
  const file = path.join(os.tmpdir(), `pdfree-ranges-${process.pid}.pdf`);
  fs.writeFileSync(file, await doc.save({ useObjectStreams: false }));
  return file;
}
// a page that adds up the bytes pdf.js is given in pieces (window.__rangeBytes)
async function rangeCountingPage() {
  const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
  await page.addInitScript(() => {
    window.__rangeBytes = 0;
    const hook = setInterval(() => {
      const T = window.pdfjsLib?.PDFDataRangeTransport;
      if (!T) return;
      clearInterval(hook);
      const on = T.prototype.onDataRange;
      T.prototype.onDataRange = function (begin, chunk) { window.__rangeBytes += chunk?.byteLength || 0; return on.call(this, begin, chunk); };
    }, 5);
  });
  return page;
}

const browser = await chromium.launch();
console.log(`\nextract — without blank pages, split by parts E2E (${BASE_URL}):`);
try {
  await test('blank and scanned-blank pages left out, a page-number-only page kept → pages 1, 4, 5', async () => {
    const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
    await page.addInitScript(() => {
      const orig = URL.createObjectURL.bind(URL);
      URL.createObjectURL = b => { if (b instanceof Blob && /pdf/.test(b.type)) window.__pdf = b; return orig(b); };
    });
    await page.goto(BASE_URL + '/extract-pdf/', { waitUntil: 'load' });
    await page.setInputFiles('#fileInput', path.join(__dirname, '..', 'fixtures', 'blank', 'mixed.pdf'));
    await page.waitForSelector('.ext-quick-btn[data-preset="noblank"]', { timeout: 30000 });
    await page.click('.ext-quick-btn[data-preset="noblank"]');
    // the button is disabled while it checks, then the selection is applied at once
    await page.waitForFunction(() => {
      const b = document.querySelector('.ext-quick-btn[data-preset="noblank"]');
      return b && !b.disabled && (document.getElementById('extRangeInput')?.value || '') !== '';
    }, null, { timeout: 30000 });
    const range = (await page.inputValue('#extRangeInput')).replace(/\s/g, '');
    if (range !== '1,4-5' && range !== '1,4,5') throw new Error(`selected ${range}`);
    await page.click('#mergeBtn');
    await page.waitForFunction(() => window.__pdf, null, { timeout: 60000 });
    const texts = await page.evaluate(async () => {
      await (await import('/js/pdf2jpgUI.js')).loadPdfJs();
      const doc = await window.pdfjsLib.getDocument({ data: new Uint8Array(await window.__pdf.arrayBuffer()) }).promise;
      const out = [];
      for (let i = 1; i <= doc.numPages; i++) out.push((await (await doc.getPage(i)).getTextContent()).items.map(t => t.str).join(' ').slice(0, 20));
      return out;
    });
    if (texts.length !== 3 || !/Text page one/.test(texts[0]) || !/Text page four/.test(texts[1]) || texts[2].trim() !== '5') throw new Error(JSON.stringify(texts));
  });

  // A form's fields are in the catalog, not the pages: an extract kept every
  // field of every page, its value too — not shown, but in the file
  // (2027-01-01). pdf.js's getFieldObjects() lists what any reader finds.
  await test('extract page 2 of a filled 3-page form: only page 2\'s field and value are in the file', async () => {
    const form3 = await PDFDocument.create();
    const font3 = await form3.embedFont(StandardFonts.Helvetica);
    const form = form3.getForm();
    for (let i = 1; i <= 3; i++) {
      const pg = form3.addPage([300, 420]);
      pg.drawText(`Form page ${i}`, { x: 40, y: 380, size: 18, font: font3 });
      const f = form.createTextField(`field${i}`);
      f.setText(`SECRET-${i}`);
      f.addToPage(pg, { x: 40, y: 300, width: 200, height: 24 });
    }
    const file = path.join(os.tmpdir(), `pdfree-form3-${process.pid}.pdf`);
    fs.writeFileSync(file, await form3.save());
    const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
    await page.addInitScript(() => {
      const orig = URL.createObjectURL.bind(URL);
      URL.createObjectURL = b => { if (b instanceof Blob && /pdf/.test(b.type)) window.__pdf = b; return orig(b); };
    });
    await page.goto(BASE_URL + '/extract-pdf/', { waitUntil: 'load' });
    await page.setInputFiles('#fileInput', file);
    await page.waitForSelector('#extRangeInput', { timeout: 30000 });
    await page.fill('#extRangeInput', '2');
    await page.locator('#extRangeInput').dispatchEvent('change');
    await page.waitForFunction(() => !document.getElementById('mergeBtn').disabled, null, { timeout: 30000 });
    await page.click('#mergeBtn');
    await page.waitForFunction(() => window.__pdf, null, { timeout: 60000 });
    const found = await page.evaluate(async () => {
      await (await import('/js/pdf2jpgUI.js')).loadPdfJs();
      const doc = await window.pdfjsLib.getDocument({ data: new Uint8Array(await window.__pdf.arrayBuffer()) }).promise;
      const fields = await doc.getFieldObjects() || {};
      const p1 = await doc.getPage(1);
      const text = (await p1.getTextContent()).items.map(t => t.str).join(' ');
      const shown = (await p1.getAnnotations()).map(a => `${a.fieldName}=${a.fieldValue}`);
      return { pages: doc.numPages, text, fields: Object.keys(fields).sort(), shown };
    });
    if (found.pages !== 1 || !/Form page 2/.test(found.text) || JSON.stringify(found.fields) !== '["field2"]' || JSON.stringify(found.shown) !== '["field2=SECRET-2"]') throw new Error(JSON.stringify(found));
  });

  // Split by parts (2026-12-25): people re-ran Split up to 69 times on one
  // file, one range per run. Scissors between pages, "pages per file", or the
  // parts typed — one ZIP, a PDF per part.
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= 20; i++) doc.addPage([300, 420]).drawText(`Page ${i}`, { x: 60, y: 200, size: 30, font });
  const twenty = path.join(os.tmpdir(), `pdfree-twenty-${process.pid}.pdf`);
  fs.writeFileSync(twenty, await doc.save());
  const openParts = async () => {
    const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
    await page.addInitScript(() => {
      const orig = URL.createObjectURL.bind(URL);
      URL.createObjectURL = b => { if (b instanceof Blob && /zip/.test(b.type)) window.__zip = b; return orig(b); };
    });
    await page.goto(BASE_URL + '/split-pdf/', { waitUntil: 'load' });
    await page.setInputFiles('#fileInput', twenty);
    await page.locator('label.ext-mode:has(input[value="parts"])').click({ timeout: 30000 });
    await page.waitForSelector('.ext-cut-btn');
    return page;
  };
  // A link picks the mode — for AI agents and shared links (2027-01-01).
  await test('a link /split-pdf/?mode=parts: "split into parts" chosen (not the default), the address cleaned', async () => {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    try {
      const page = await ctx.newPage();
      await page.goto(`${BASE_URL}/split-pdf/?mode=parts`, { waitUntil: 'load' });
      await page.setInputFiles('#fileInput', path.join(__dirname, '..', 'fixtures', 'blank', 'mixed.pdf'));
      await page.waitForSelector('input[name="extMode"]', { state: 'attached', timeout: 30000 });
      await page.waitForTimeout(800);
      const got = await page.evaluate(() => ({ mode: document.querySelector('input[name="extMode"]:checked')?.value, search: location.search }));
      if (got.mode !== 'parts' || got.search) throw new Error(JSON.stringify(got));
    } finally { await ctx.close(); }
  });

  await test('split by parts: two cuts with the scissors → a ZIP of pages 1-3, 4-7, 8-20', async () => {
    const page = await openParts();
    await page.click('.ext-thumb-card[data-page="3"] .ext-cut-btn');
    await page.click('.ext-thumb-card[data-page="7"] .ext-cut-btn');
    const range = (await page.inputValue('#extRangeInput')).replace(/\s/g, '');
    if (range !== '1-3,4-7,8-20') throw new Error(`parts ${range}`);
    if (await page.locator('#extReverseRow').isVisible()) throw new Error('reverse order offered in parts mode');
    await page.click('#mergeBtn');
    await page.waitForFunction(() => window.__zip, null, { timeout: 60000 });
    const files = await page.evaluate(async () => {
      await (await import('/js/pdf2jpgUI.js')).loadPdfJs();
      const zip = await window.JSZip.loadAsync(await window.__zip.arrayBuffer());
      const out = [];
      for (const name of Object.keys(zip.files).sort()) {
        const pdf = await window.pdfjsLib.getDocument({ data: await zip.files[name].async('uint8array') }).promise;
        const first = (await (await pdf.getPage(1)).getTextContent()).items.map(t => t.str).join(' ');
        out.push(`${name}:${pdf.numPages}:${first}`);
      }
      return out;
    });
    const want = ['part_1_pages_1-3.pdf:3:Page 1', 'part_2_pages_4-7.pdf:4:Page 4', 'part_3_pages_8-20.pdf:13:Page 8'];
    if (JSON.stringify(files) !== JSON.stringify(want)) throw new Error(JSON.stringify(files));
  });
  await test('split by parts: "pages per file" 10 → 1-10, 11-20; typed "1-5, 6-" → 1-5, 6-20', async () => {
    const page = await openParts();
    await page.fill('#extEveryN', '10');
    await page.click('#extEveryApply');
    let range = (await page.inputValue('#extRangeInput')).replace(/\s/g, '');
    if (range !== '1-10,11-20') throw new Error(`every 10: ${range}`);
    await page.fill('#extRangeInput', '1-5, 6-');
    await page.press('#extRangeInput', 'Enter');
    await page.waitForTimeout(200);
    range = (await page.inputValue('#extRangeInput')).replace(/\s/g, '');
    const count = await page.textContent('#extSelCount');
    if (!/2/.test(count)) throw new Error(`count ${count}`);
    const cut = await page.getAttribute('.ext-thumb-card[data-page="5"] .ext-cut-btn', 'aria-pressed');
    if (cut !== 'true') throw new Error('no cut after page 5');
  });
  await test('split by parts, paint: pages 1 and 5 into file 1, pages 2-3 into file 2 → two PDFs with those pages', async () => {
    const page = await openParts();
    await page.click('.ext-part-tool[data-tool="paint"]');
    await page.click('#extClearSel');
    await page.click('.ext-thumb-card[data-page="1"]');
    await page.click('.ext-thumb-card[data-page="5"]');
    await page.click('.ext-palette-add');
    await page.click('.ext-thumb-card[data-page="2"]');
    await page.click('.ext-thumb-card[data-page="3"]', { modifiers: ['Shift'] });
    // the keyboard paints too: a page is a button, Enter paints it into the file in hand
    await page.focus('.ext-thumb-card[data-page="11"]');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');   // and again takes it out
    const shown = (await page.inputValue('#extRangeInput')).replace(/\s/g, '');
    if (shown !== '1,5|2-3') throw new Error(`files ${shown}`);
    if (await page.locator('#extQuickBtns').isVisible()) throw new Error('odd/even buttons shown while cutting into files');
    const badges = await page.locator('.ext-thumb-card[data-page="5"] .ext-part-badge').textContent();
    if (!/1/.test(badges)) throw new Error(`page 5 badge ${badges}`);
    await page.click('#mergeBtn');
    await page.waitForFunction(() => window.__zip, null, { timeout: 60000 });
    const files = await page.evaluate(async () => {
      await (await import('/js/pdf2jpgUI.js')).loadPdfJs();
      const zip = await window.JSZip.loadAsync(await window.__zip.arrayBuffer());
      const out = [];
      for (const name of Object.keys(zip.files).sort()) {
        const pdf = await window.pdfjsLib.getDocument({ data: await zip.files[name].async('uint8array') }).promise;
        const texts = [];
        for (let i = 1; i <= pdf.numPages; i++) texts.push((await (await pdf.getPage(i)).getTextContent()).items.map(t => t.str).join(' '));
        out.push(`${name}:${texts.join('/')}`);
      }
      return out;
    });
    const want = ['part_1_pages_1_5.pdf:Page 1/Page 5', 'part_2_pages_2-3.pdf:Page 2/Page 3'];
    if (JSON.stringify(files) !== JSON.stringify(want)) throw new Error(JSON.stringify(files));
  });
  // The preview reads the file in pieces, only those its pages need — a copy
  // of the whole file sat in pdf.js all along (a 484 MB PDF: the tab 1 074 →
  // 377 MB after adding it, 2026-12-26). 40 pages of 2 MB each; 16 thumbnails.
  await test('the page previews read only the pieces they draw — not the whole 80 MB file', async () => {
    const file = await bigPagesPdf();
    try {
      const page = await rangeCountingPage();
      await page.goto(BASE_URL + '/split-pdf/', { waitUntil: 'load' });
      await page.setInputFiles('#fileInput', file);
      await page.waitForFunction(() => { const c = [...document.querySelectorAll('#extThumbsGrid .ext-thumb-card')]; return c.length === 16 && c.every(x => x.querySelector('canvas')); }, null, { timeout: 60000 });
      const read = await page.evaluate(() => window.__rangeBytes), size = fs.statSync(file).size;
      if (!(read > 0 && read < size / 2)) throw new Error(`previews read ${read} of ${size} bytes`);
    } finally { fs.rmSync(file, { force: true }); }
  });
  await test('Organize: the thumbnails read only the pieces they draw — not the whole 80 MB file', async () => {
    const file = await bigPagesPdf();
    try {
      const page = await rangeCountingPage();
      await page.goto(BASE_URL + '/organize-pdf/', { waitUntil: 'load' });
      await page.setInputFiles('#fileInput', file);
      await page.waitForFunction(() => document.querySelectorAll('#orgGrid .rot-thumb img').length >= 4, null, { timeout: 60000 });
      const read = await page.evaluate(() => window.__rangeBytes), size = fs.statSync(file).size;
      if (!(read > 0 && read < size / 2)) throw new Error(`thumbnails read ${read} of ${size} bytes`);
    } finally { fs.rmSync(file, { force: true }); }
  });
  // the other previews read the same way (pdfRange.js)
  for (const [tool, open, ready] of [
    ['Rotate', null, () => document.querySelectorAll('#rotGrid .rot-thumb img').length >= 4],
    ['Merge', '[data-merge-rotation="pages"]', () => document.querySelectorAll('.mpage__img img').length >= 2],
    // drawn as they come into view; the panel can draw itself again meanwhile
    // (the encryption check ends), so the placeholder is looked up each time
    ['PDF to JPG', null, () => { document.querySelector('.p2j-thumb-ph')?.scrollIntoView(); return document.querySelectorAll('.p2j-thumb-canvas').length >= 4; }],
    ['PDF to Word', null, () => !!document.querySelector('#pdf2wordOptions .compress-info__meta')],
    ['Watermark', null, () => {
      const c = document.getElementById('wmPreview'); if (!c || !c.width) return false;
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let lo = 255, hi = 0; for (let i = 0; i < d.length; i += 4 * 97) { lo = Math.min(lo, d[i]); hi = Math.max(hi, d[i]); }
      return hi - lo > 40;   // the page is drawn
    }],
    ['Resize', null, () => !!document.querySelector('#resizeOptions img[src^="blob:"]')],
    ['PDF to Excel', null, () => !!document.querySelector('#pdf2excelOptions .compress-info__meta')],
    ['PDF to PowerPoint', null, () => !!document.querySelector('#pdf2pptOptions .compress-info__meta')],
    ['PDF to Markdown', null, () => !!document.querySelector('#pdf2mdOptions .compress-info__meta')],
    ['Pages per Sheet', null, () => !!document.querySelector('#nupSheets image[href^="data:"]')],
    ['OCR', null, () => {   // it looks at up to 3 pages: the button says so, then is ready again
      const b = document.getElementById('mergeBtn'); if (!b) return false;
      if (b.disabled) { window.__busy = true; return false; }
      return !!window.__busy;
    }],
    ['Clean Scan', null, () => !!document.getElementById('csZoom')],
    // ready once the panel's own loading line has come and gone
    ['Form Fields', null, () => { const c = document.getElementById('formFieldsOptions'); if (!c) return false; const busy = !!c.querySelector('.compress-loading') || c.textContent.includes('⏳'); if (busy) window.__busy = true; return !!window.__busy && !busy && c.children.length > 0; }],
    ['Fill', null, () => { const c = document.getElementById('fillOptions'); if (!c) return false; const busy = !!c.querySelector('.compress-loading') || c.textContent.includes('⏳'); if (busy) window.__busy = true; return !!window.__busy && !busy && c.children.length > 0; }],
    ['eReader', null, () => { const c = document.getElementById('ereaderOptions'); if (!c) return false; const busy = !!c.querySelector('.compress-loading') || c.textContent.includes('⏳'); if (busy) window.__busy = true; return !!window.__busy && !busy && c.children.length > 0; }],
    ['Redact', null, () => { const c = document.getElementById('redactOptions'); if (!c) return false; const busy = !!c.querySelector('.compress-loading') || c.textContent.includes('⏳'); if (busy) window.__busy = true; return !!window.__busy && !busy && c.children.length > 0; }],
    ['Split Manga', null, () => { const c = document.getElementById('mangaSplitOptions'); if (!c) return false; const busy = !!c.querySelector('.compress-loading') || c.textContent.includes('⏳'); if (busy) window.__busy = true; return !!window.__busy && !busy && c.children.length > 0; }],
  ]) {
    await test(`${tool}: the page previews read only the pieces they draw — not the whole 80 MB file`, async () => {
      const file = await bigPagesPdf();
      try {
        const page = await rangeCountingPage();
        await page.goto(BASE_URL + { Rotate: '/rotate-pdf/', Merge: '/merge-pdf/', 'PDF to JPG': '/pdf2jpg/', 'PDF to Word': '/pdf-to-word/', Watermark: '/watermark-pdf/', Resize: '/resize-pdf-for-printing/', 'PDF to Excel': '/pdf-to-excel/', 'PDF to PowerPoint': '/pdf-to-powerpoint/', 'PDF to Markdown': '/pdf-to-markdown/', 'Pages per Sheet': '/pages-per-sheet/', OCR: '/ocr-pdf/', 'Clean Scan': '/clean-scan/', 'Form Fields': '/add-form-fields/', Fill: '/fill/', eReader: '/optimize-pdf-for-ereader/', Redact: '/redact-pdf/', 'Split Manga': '/split-manga-pages/' }[tool], { waitUntil: 'load' });
        await page.setInputFiles('#fileInput', file);
        if (open) await page.locator(open).first().click({ timeout: 60000 });
        await page.waitForFunction(ready, null, { timeout: 60000 });
        const read = await page.evaluate(() => window.__rangeBytes), size = fs.statSync(file).size;
        if (!(read > 0 && read < size / 2)) throw new Error(`previews read ${read} of ${size} bytes`);
      } finally { fs.rmSync(file, { force: true }); }
    });
  }
  // a file that may be encrypted keeps the whole-file way (qpdf for owner-only
  // locks, preprocessPdfBuffer) — and still shows its pages
  await test('PDF to JPG: an owner-locked PDF still goes in whole, and its thumbnails show', async () => {
    const page = await rangeCountingPage();
    await page.goto(BASE_URL + '/pdf2jpg/', { waitUntil: 'load' });
    await page.setInputFiles('#fileInput', path.join(__dirname, '..', 'fixtures', 'unlock', 'owner-locked-link-encrypted.pdf'));
    await page.waitForFunction(() => { document.querySelector('.p2j-thumb-ph')?.scrollIntoView(); return document.querySelectorAll('.p2j-thumb-canvas').length >= 1; }, null, { timeout: 60000 });
    const read = await page.evaluate(() => window.__rangeBytes);
    if (read !== 0) throw new Error(`an encrypted file was read in pieces (${read} bytes)`);
  });
} finally {
  await browser.close();
}
console.log(`\n${'─'.repeat(40)}`);
console.log(`Tests: ${passed + failed} | ✓ ${passed} | ${failed} failed`);
if (failed > 0) process.exit(1);
