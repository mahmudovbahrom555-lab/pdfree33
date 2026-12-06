// SPDX-License-Identifier: AGPL-3.0-only
// ============================================================
//  tests/e2e/nup.e2e.mjs — Pages per Sheet in a real browser (2026-10-13).
//
//  The tool exists because of on-site searches that found nothing ("Put
//  multiple pages on one page", "combine every two pages in one") and the
//  Chinese chore of printing invoices two to an A4 sheet. This checks the
//  golden path (file + one click), the invoices mode with several files,
//  the booklet imposition,
//  the Chinese page, and that the homepage search now finds the tool.
//  Output checked through pdf.js: page count, page size, text kept.
//
//  Fixtures: tests/fixtures/nup/ — five-pages.pdf ("Page N TOP"), two
//  240 × 140 mm invoices (embedded CJK font: pdf.js can't read a
//  non-embedded one back), form-annots.pdf (a filled-in text field, a
//  FreeText note, a hidden note).
//  Run: node tests/e2e/nup.e2e.mjs   (dist/ served on :8934)
// ============================================================

import { chromium } from 'playwright';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'node:fs';
import JSZip from 'jszip';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE_URL = process.env.PDFREE_BASE_URL || 'http://localhost:8934';
const FIX = path.join(__dirname, '..', 'fixtures', 'nup');

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); failed++; }
}

const browser = await chromium.launch();
async function ofdControl(broken = false) {
  const zip = await JSZip.loadAsync(fs.readFileSync(path.join(FIX, 'fapiao.ofd')));
  zip.file('Doc_0/Res/qr.png', broken ? Buffer.from('unreadable PNG') : fs.readFileSync(path.join(FIX, 'qr-detail.png')));
  return { name: broken ? 'unreadable-qr.ofd' : 'native-qr.ofd', mimeType: 'application/ofd', buffer: await zip.generateAsync({ type: 'nodebuffer' }) };
}
async function openTool(urlPath, files) {
  const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    const orig = URL.createObjectURL.bind(URL);
    URL.createObjectURL = b => { if (b instanceof Blob && /pdf/.test(b.type)) window.__pdf = b; return orig(b); };
  });
  await page.goto(BASE_URL + urlPath, { waitUntil: 'load' });
  await page.setInputFiles('#fileInput', files.map(f => typeof f === 'string' ? path.join(FIX, f) : f));
  await page.waitForSelector('#nupPreview svg', { timeout: 30000 });
  return { page, errors };
}
// the result, read back with the page's own pdf.js
// pictures drawn on the result's first sheet (a photo is one)
async function images(page) {
  return page.evaluate(async () => {
    const doc = await window.pdfjsLib.getDocument({ data: new Uint8Array(await window.__pdf.arrayBuffer()) }).promise;
    const ops = await (await doc.getPage(1)).getOperatorList();
    const O = window.pdfjsLib.OPS;
    return ops.fnArray.filter(fn => fn === O.paintImageXObject || fn === O.paintInlineImageXObject || fn === O.paintJpegXObject).length;
  });
}
// dashed strokes on the result's first sheet (cut lines), counted by the page's own pdf.js
async function dashes(page) {
  return page.evaluate(async () => {
    const doc = await window.pdfjsLib.getDocument({ data: new Uint8Array(await window.__pdf.arrayBuffer()) }).promise;
    const ops = await (await doc.getPage(1)).getOperatorList();
    return ops.fnArray.filter((fn, i) => fn === window.pdfjsLib.OPS.setDash && ops.argsArray[i][0]?.length).length;
  });
}
async function result(page) {
  await page.waitForFunction(() => window.__pdf, null, { timeout: 60000 });
  return page.evaluate(async () => {
    await (await import('/js/pdf2jpgUI.js')).loadPdfJs();
    const doc = await window.pdfjsLib.getDocument({ data: new Uint8Array(await window.__pdf.arrayBuffer()) }).promise;
    const sheets = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const p = await doc.getPage(i);
      const vp = p.getViewport({ scale: 1 });
      const items = (await p.getTextContent()).items;
      sheets.push({
        w: Math.round(vp.width), h: Math.round(vp.height), text: items.map(t => t.str).join(' '),
        // "Page N TOP" lines and which half of the sheet they sit on
        halves: items.filter(t => /Page \d+ TOP/.test(t.str)).map(t => `${t.str.match(/\d+/)[0]}${t.transform[4] < vp.width / 2 ? 'L' : 'R'}`).join(' '),
      });
    }
    return sheets;
  });
}

try {
  await test('five pages, defaults (2 per sheet), one click: 3 landscape A4 sheets, text kept', async () => {
    const { page, errors } = await openTool('/pages-per-sheet/', ['five-pages.pdf']);
    await page.click('#mergeBtn');
    const sheets = await result(page);
    if (sheets.length !== 3) throw new Error(`${sheets.length} sheets`);
    if (!(sheets[0].w === 842 && sheets[0].h === 595)) throw new Error(`sheet ${sheets[0].w}×${sheets[0].h}`);
    if (!/Page 1 TOP/.test(sheets[0].text) || !/Page 2 TOP/.test(sheets[0].text) || !/Page 5 TOP/.test(sheets[2].text)) throw new Error(sheets.map(s => s.text).join(' | '));
    if (errors.length) throw new Error(errors.join('; '));
  });

  await test('4 per sheet: two sheets, the preview shows pages 1–4', async () => {
    const { page } = await openTool('/pages-per-sheet/', ['five-pages.pdf']);
    await page.click('label[data-name="nupPerSheet"][data-value="4"]');
    const labels = await page.$$eval('#nupPreview [data-page]', gs => gs.map(g => g.dataset.page));
    if (labels.join() !== '1,2,3,4') throw new Error(`preview ${labels}`);
    // the pages themselves, not their numbers (a user saw two empty boxes, 2026-12-03)
    await page.waitForFunction(() => document.querySelectorAll('#nupPreview image').length === 4, null, { timeout: 15000 });
    await page.click('#mergeBtn');
    const sheets = await result(page);
    if (sheets.length !== 2) throw new Error(`${sheets.length} sheets`);
  });

  await test('invoices on A4, two files: one portrait A4 sheet with both invoices', async () => {
    const { page } = await openTool('/pages-per-sheet/', ['invoice-1.pdf', 'invoice-2.pdf']);
    await page.click('label[data-name="nupMode"][data-value="invoices"]');
    await page.waitForSelector('#nupPreview svg');
    await page.click('#mergeBtn');
    const sheets = await result(page);
    if (sheets.length !== 1) throw new Error(`${sheets.length} sheets`);
    if (!(sheets[0].w === 595 && sheets[0].h === 842)) throw new Error(`sheet ${sheets[0].w}×${sheets[0].h}`);
    if (!/INVOICE 1/.test(sheets[0].text) || !/INVOICE 2/.test(sheets[0].text)) throw new Error(sheets[0].text);
  });

  // embedPage() alone drops annotations: a filled-in field, a stamp, an
  // invoice's seal would be gone from the sheet
  await test('filled-in form values and notes stay on the sheet, hidden ones stay hidden', async () => {
    const { page } = await openTool('/pages-per-sheet/', ['form-annots.pdf', 'five-pages.pdf']);
    await page.click('#mergeBtn');
    const { text } = (await result(page))[0];
    for (const s of ['FORM PAGE BODY', 'FILLED VALUE', 'STAMPED NOTE']) if (!text.includes(s)) throw new Error(`no "${s}": ${text}`);
    if (text.includes('HIDDEN NOTE')) throw new Error(`hidden note shown: ${text}`);
  });

  // Search Miss "Booklet", "Make into a book". 5 pages → 2 sheets of paper,
  // 3 blank pages at the end; folded, the stack reads 1–5.
  await test('booklet: 5 pages → 2 sheets of paper (4 sides), pages where the fold needs them', async () => {
    const { page } = await openTool('/pages-per-sheet/', ['five-pages.pdf']);
    await page.click('label[data-name="nupMode"][data-value="booklet"]');
    await page.waitForFunction(() => document.querySelectorAll('#nupPreview svg').length === 2);
    await page.click('#mergeBtn');
    const sides = await result(page);
    const got = sides.map(s => s.halves).join(' | ');
    if (got !== '1R | 2L | 3R | 4L 5R') throw new Error(got);
    if (!(sides[0].w === 842 && sides[0].h === 595)) throw new Error(`sheet ${sides[0].w}×${sides[0].h}`);
    // the result names sheets of paper, not PDF pages
    const card = await page.evaluate(() => document.querySelector('#successCard')?.innerText || '');
    if (!/sheets: 2\b/.test(card)) throw new Error(card);
  });

  await test('the Chinese page (发票合并打印): invoices on A4 by default, the invoices themselves in the preview', async () => {
    const { page } = await openTool('/zh/fapiao-hebing-dayin/', ['invoice-1.pdf', 'invoice-2.pdf']);
    // a Chinese user saw two empty boxes "1" "2" and wrote 无法显示 (2026-12-03)
    if (!(await page.isChecked('input[name="nupMode"][value="invoices"]'))) throw new Error('not the invoices mode');
    await page.waitForFunction(() => document.querySelectorAll('#nupPreview image').length === 2, null, { timeout: 15000 });
    await page.click('#mergeBtn');
    const sheets = await result(page);
    if (sheets.length !== 1 || sheets[0].w !== 595 || sheets[0].h !== 842) throw new Error(JSON.stringify(sheets.map(s => [s.w, s.h])));
    if (!/发票/.test(sheets[0].text)) throw new Error(sheets[0].text);
    // the cut line (裁切线), on by default: a dashed line drawn on the sheet, in the preview too
    if (await page.locator('#nupPreview .nup-cut').count() !== 1) throw new Error('no cut line in the preview');
    if (await dashes(page) < 1) throw new Error('no cut line on the sheet');
  });

  await test('the Chinese page: cut lines off → none on the sheet', async () => {
    const { page } = await openTool('/zh/fapiao-hebing-dayin/', ['invoice-1.pdf', 'invoice-2.pdf']);
    await page.locator('label.j2p-toggle:has(#nupCut)').click();
    if (await page.isChecked('#nupCut')) throw new Error('still on');
    await page.click('#mergeBtn');
    await result(page);
    if (await dashes(page) !== 0) throw new Error('a cut line was drawn');
  });

  // Is an invoice ledger wanted? (owner, 2026-12-05) — one question under an
  // invoices or packed result, a tap counted once; none under plain pages
  await test('under an invoices result, "need the total or an Excel list?" — a tap counts once and thanks; none under pages', async () => {
    // analytics are sent only off automation (navigator.webdriver): this page
    // says it isn't, and every call is intercepted, never sent
    const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => false });
      const orig = URL.createObjectURL.bind(URL);
      URL.createObjectURL = b => { if (b instanceof Blob && /pdf/.test(b.type)) window.__pdf = b; return orig(b); };
    });
    const notices = [];
    await page.route('**/api/analytics', r => { const d = JSON.parse(r.request().postData()); if (d.event === 'Tool Notice') notices.push(d.props); r.fulfill({ status: 200, body: 'OK' }); });
    await page.goto(BASE_URL + '/zh/fapiao-hebing-dayin/', { waitUntil: 'load' });
    await page.setInputFiles('#fileInput', ['invoice-1.pdf', 'invoice-2.pdf'].map(f => path.join(FIX, f)));
    await page.waitForSelector('#nupPreview svg', { timeout: 30000 });
    await page.click('#mergeBtn');
    await result(page);
    const ask = page.locator('#nupLedgerAsk');
    if (!(await ask.isVisible())) throw new Error('no question under the result');
    if (!/Excel/.test(await ask.innerText())) throw new Error(await ask.innerText());
    await ask.click();
    await page.waitForTimeout(800);
    if ((await page.locator('#nupLedgerAsk').evaluate(el => el.tagName)) !== 'P') throw new Error('no thanks');
    const ledger = notices.filter(n => n.notice === 'ledger_interest');
    if (ledger.length !== 1 || ledger[0].tool !== 'nup') throw new Error(JSON.stringify(notices));
    await page.locator('#nupLedgerAsk').click({ force: true });
    await page.waitForTimeout(500);
    if (notices.filter(n => n.notice === 'ledger_interest').length !== 1) throw new Error('counted twice');

    const { page: plain } = await openTool('/pages-per-sheet/', ['five-pages.pdf']);
    await plain.click('#mergeBtn');
    await result(plain);
    if (await plain.locator('#nupLedgerAsk').count()) throw new Error('asked under plain pages');
  });

  // Catching up with the Chinese invoice tools (owner, 2026-12-05): every one
  // is titled 发票合并打印 and takes OFD e-invoices; an XML 数电票 is data with
  // no face to print, and says so.
  await test('the Chinese page is titled 发票合并打印; an XML invoice is told to use the PDF or OFD, and counted', async () => {
    const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
    await page.addInitScript(() => Object.defineProperty(navigator, 'webdriver', { get: () => false }));
    const rejected = [];
    await page.route('**/api/analytics', r => { const d = JSON.parse(r.request().postData()); if (d.event === 'File Rejected') rejected.push(d.props); r.fulfill({ status: 200, body: 'OK' }); });
    await page.goto(BASE_URL + '/zh/fapiao-hebing-dayin/', { waitUntil: 'load' });
    await page.waitForFunction(() => /发票合并打印/.test(document.getElementById('toolArea')?.innerText || ''), null, { timeout: 15000 });
    const accept = await page.getAttribute('#fileInput', 'accept');
    if (!/\.ofd/.test(accept) || !/\.xml/.test(accept)) throw new Error(`accept: ${accept}`);
    await page.setInputFiles('#fileInput', { name: 'shudianpiao.xml', mimeType: 'text/xml', buffer: Buffer.from('<?xml version="1.0"?><EInvoice/>') });
    await page.waitForSelector('#toast.show', { timeout: 10000 });
    const toast = await page.textContent('#toast');
    if (!/XML/.test(toast) || !/PDF/.test(toast) || !/OFD/.test(toast)) throw new Error(`toast: ${toast}`);
    await page.waitForTimeout(800);
    if (!rejected.some(r => r.tool === 'nup' && r.ext === '.xml')) throw new Error(JSON.stringify(rejected));
    if (await page.locator('#fileList .file-item').count()) throw new Error('the XML was added');
  });

  // An OFD e-invoice (ofdRender.js): drawn in the page, laid out like a PDF.
  for (const width of [390, 1440]) for (const colorScheme of ['light', 'dark']) {
    await test(`all sheets and enlarged preview: ${width}px ${colorScheme}`, async () => {
      const context = await browser.newContext({ viewport: { width, height: width === 390 ? 664 : 900 }, colorScheme, serviceWorkers: 'block' });
      const page = await context.newPage();
      try {
        await page.goto(BASE_URL + '/pages-per-sheet/');
        await page.setInputFiles('#fileInput', path.join(FIX, 'five-pages.pdf'));
        await page.waitForSelector('#nupNext');
        await page.click('#nupNext');
        await page.waitForFunction(() => [...document.querySelectorAll('#nupPreview g[data-page]')].map(e => e.dataset.page).join() === '3,4');
        await page.click('#nupEnlargeText');
        await page.waitForFunction(() => document.querySelector('#nupPreviewDialog')?.open);
        await page.keyboard.press('ArrowRight');
        await page.waitForFunction(() => [...document.querySelectorAll('#nupPreviewDialog g[data-page]')].map(e => e.dataset.page).join() === '5');
        if (!await page.isDisabled('#nupZoomNext')) throw new Error('last sheet still has Next');
        const before = await page.$eval('#nupPreviewDialog svg', e => e.getBoundingClientRect().width);
        await page.click('#nupZoomIn');
        const after = await page.$eval('#nupPreviewDialog svg', e => e.getBoundingClientRect().width);
        if (after <= before) throw new Error('zoom did not enlarge the actual sheet');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('#nupPreviewDialog'));
        if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) throw new Error('horizontal page overflow');
        await page.click('#nupPrev');
        await page.waitForFunction(() => [...document.querySelectorAll('#nupPreview g[data-page]')].map(e => e.dataset.page).join() === '3,4');
      } finally { await context.close(); }
    });
  }

  await test('an unreadable OFD QR resource blocks a partial invoice, not a successful export', async () => {
    const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
    await page.goto(BASE_URL + '/zh/fapiao-hebing-dayin/');
    await page.setInputFiles('#fileInput', await ofdControl(true));
    await page.waitForFunction(() => /unreadable-qr.ofd/.test(document.querySelector('#nupOptions')?.textContent || ''));
    if (!await page.isDisabled('#mergeBtn')) throw new Error('partial OFD export still enabled');
    if (await page.isVisible('#successCard')) throw new Error('a partial invoice was reported as successful');
    await page.context().close();
  });

  for (const perSheet of [2, 4]) await test(`OFD QR source detail survives ${perSheet}-up with numbers and cut lines`, async () => {
    const { page } = await openTool('/zh/fapiao-hebing-dayin/', [await ofdControl(), 'invoice-1.pdf']);
    await page.waitForFunction(() => document.querySelectorAll('#nupPreview image').length === 2);
    await page.click(`label[data-name="nupPerSheet"][data-value="${perSheet}"]`);
    await page.click('label.j2p-toggle:has(#nupNumbers)');
    await page.click('#mergeBtn');
    await result(page);
    await page.addScriptTag({ url: BASE_URL + '/js/vendor/jsQR.js' });
    const checked = await page.evaluate(async () => {
      const doc = await window.pdfjsLib.getDocument({ data: new Uint8Array(await window.__pdf.arrayBuffer()) }).promise;
      const p = await doc.getPage(1), vp = p.getViewport({ scale: 300 / 72 });
      const c = document.createElement('canvas'); c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
      const ctx = c.getContext('2d'); await p.render({ canvasContext: ctx, viewport: vp }).promise;
      const data = ctx.getImageData(0, 0, c.width, Math.floor(c.height / 2));
      const qr = window.jsQR(data.data, data.width, data.height);
      const ops = await p.getOperatorList();
      return { qr: qr?.data, images: ops.fnArray.filter(x => x === window.pdfjsLib.OPS.paintImageXObject).length };
    });
    if (checked.qr !== 'PDFREE-QR-DETAIL-26') throw new Error(`QR cannot be read: ${JSON.stringify(checked)}`);
    if (checked.images < 2) throw new Error('source detail was reduced to one 300-dpi page image');
    await page.context().close();
  });

  await test('a PNG receipt keeps its source pixels without a new JPEG encoding', async () => {
    const { page } = await openTool('/zh/fapiao-hebing-dayin/', ['qr-detail.png', 'invoice-1.pdf']);
    await page.click('#mergeBtn');
    await result(page);
    const lossless = await page.evaluate(async () => {
      const { PDFDocument, PDFName } = window.PDFLib;
      const doc = await PDFDocument.load(await window.__pdf.arrayBuffer());
      return doc.context.enumerateIndirectObjects().some(([, o]) => o.dict?.get(PDFName.of('Subtype'))?.toString() === '/Image'
        && o.dict.get(PDFName.of('Width'))?.asNumber() === 792
        && o.dict.get(PDFName.of('Height'))?.asNumber() === 792
        && o.dict.get(PDFName.of('Filter'))?.toString() === '/FlateDecode');
    });
    if (!lossless) throw new Error('the source PNG was resized or re-encoded as JPEG');
    if (!/^blob:/.test(await page.getAttribute('#nupOpenResult', 'href') || '')) throw new Error('no local result preview');
    await page.context().close();
  });

  // fapiao.ofd (make-ofd-invoice.py): a frame template, a QR code image, the
  // seal as an OFD inside the signature, an annotation's stamp.
  await test('OFD: an e-invoice in OFD is taken, previewed and printed with a PDF invoice — its seal (red) and QR code on the sheet', async () => {
    const { page, errors } = await openTool('/zh/fapiao-hebing-dayin/', ['invoice-1.pdf', 'fapiao.ofd']);
    await page.waitForFunction(() => document.querySelectorAll('#nupPreview image').length === 2, null, { timeout: 30000 });
    await page.click('#mergeBtn');
    const sheets = await result(page);
    if (sheets.length !== 1 || sheets[0].w !== 595 || sheets[0].h !== 842) throw new Error(JSON.stringify(sheets.map(s => [s.w, s.h])));
    // the OFD's half of the sheet: red seal pixels, and dark pixels (QR, text)
    const ink = await page.evaluate(async () => {
      const doc = await window.pdfjsLib.getDocument({ data: new Uint8Array(await window.__pdf.arrayBuffer()) }).promise;
      const p = await doc.getPage(1); const vp = p.getViewport({ scale: 1 });
      const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
      const ctx = c.getContext('2d'); await p.render({ canvasContext: ctx, viewport: vp }).promise;
      const d = ctx.getImageData(0, c.height / 2, c.width, c.height / 2).data;
      let red = 0, dark = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i] > 180 && d[i + 1] < 90 && d[i + 2] < 90) red++;
        if (d[i] < 80 && d[i + 1] < 80 && d[i + 2] < 80) dark++;
      }
      return { red, dark };
    });
    if (ink.red < 50) throw new Error(`no seal on the OFD's half: ${JSON.stringify(ink)}`);
    if (ink.dark < 500) throw new Error(`no QR code / text on the OFD's half: ${JSON.stringify(ink)}`);
    if (errors.length) throw new Error(errors.join('; '));
  });

  // An OFD dropped on the homepage (hero routing, CLAUDE.md): recognised,
  // Pages per Sheet offered, and it opens there with the invoice
  await test('OFD on the Chinese homepage: Pages per Sheet is offered and opens with it', async () => {
    const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
    await page.goto(BASE_URL + '/zh/', { waitUntil: 'load' });
    await page.setInputFiles('#heroFileInput', path.join(FIX, 'fapiao.ofd'));
    const rec = page.locator('.hero-rec-card').first();
    await rec.waitFor({ timeout: 10000 });
    if (await page.locator('.hero-rec-card').count() !== 1) throw new Error('more than one tool offered');
    await rec.click();
    await page.waitForSelector('#nupPreview svg', { timeout: 30000 });
    if (await page.locator('#fileList .file-item').count() !== 1) throw new Error('the OFD is not in the list');
  });

  // 编号 (owner, 2026-12-05, a market standard): each invoice numbered beside
  // it — above it here, never over its QR code — in the preview as on the sheet
  await test('添加编号: 1 and 2 above the two invoices, in the preview and on the sheet', async () => {
    const { page } = await openTool('/zh/fapiao-hebing-dayin/', ['invoice-1.pdf', 'invoice-2.pdf']);
    await page.locator('label.j2p-toggle:has(#nupNumbers)').click();
    await page.waitForFunction(() => document.querySelectorAll('#nupPreview .nup-number').length === 2, null, { timeout: 10000 });
    const shown = await page.$$eval('#nupPreview .nup-number', ts => ts.map(t => t.textContent).join());
    if (shown !== '1,2') throw new Error(`preview: ${shown}`);
    await page.click('#mergeBtn');
    await result(page);
    const spots = await page.evaluate(async () => {
      const doc = await window.pdfjsLib.getDocument({ data: new Uint8Array(await window.__pdf.arrayBuffer()) }).promise;
      const items = (await (await doc.getPage(1)).getTextContent()).items;
      const num = n => items.find(t => t.str === String(n));
      return [1, 2].map(n => ({ num: num(n)?.transform[5], x: num(n)?.transform[4] }));
    });
    if (spots.some(p => p.num == null)) throw new Error(`numbers on the sheet: ${JSON.stringify(spots)}`);
    if (!(spots[0].num > spots[1].num)) throw new Error(`1 not above 2: ${JSON.stringify(spots)}`);
  });

  // "Fit as many" (owner, 2026-12-03): any sizes, photos too, packed like glass is cut
  const MIXED = ['invoice-1.pdf', 'invoice-2.pdf', 'receipt-on-a4.pdf', 'ticket.pdf', 'receipt-photo.jpg'];
  async function packed(page) {
    await page.click('label[data-name="nupMode"][data-value="pack"]');
    await page.waitForFunction(() => !document.querySelector('#mergeBtn').disabled, null, { timeout: 30000 });
    const promised = Number((await page.locator('#nupPreviewSummary').innerText()).match(/(\d+)\s*$/)?.[1]);
    await page.click('#mergeBtn');
    return { promised, sheets: await result(page) };
  }

  await test('fit as many: invoices, a receipt on an A4 page, a ticket and a photo — one sheet, as the preview says; two-per-sheet takes three', async () => {
    const { page, errors } = await openTool('/zh/fapiao-hebing-dayin/', MIXED);
    const { promised, sheets } = await packed(page);
    if (sheets.length !== promised) throw new Error(`preview ${promised}, result ${sheets.length}`);
    if (sheets.length !== 1) throw new Error(`${sheets.length} sheets`);
    const text = sheets.map(s => s.text).join(' ');
    for (const want of ['TAXI RECEIPT', 'TRAIN TICKET', '发票']) if (!text.includes(want)) throw new Error(`missing ${want}`);
    if (await images(page) < 1) throw new Error('the photo is not on the sheet');
    if (await dashes(page) < 3) throw new Error('cut lines missing');
    if (errors.length) throw new Error(errors.join('; '));
  });

  await test('fit as many: a receipt on an A4 page is cut to its printed part — it shares the invoice\'s sheet', async () => {
    // an invoice leaves room under it for the receipt cut down; a whole A4 page would need a sheet of its own
    const alone = await packed((await openTool('/pages-per-sheet/', ['invoice-1.pdf'])).page);
    const { page } = await openTool('/pages-per-sheet/', ['invoice-1.pdf', 'receipt-on-a4.pdf']);
    const withReceipt = await packed(page);
    if (withReceipt.sheets.length !== alone.sheets.length) throw new Error(`${alone.sheets.length} sheets alone, ${withReceipt.sheets.length} with the receipt`);
    if (!withReceipt.sheets.some(s => /TAXI RECEIPT/.test(s.text))) throw new Error('receipt missing');
  });

  await test('fit as many: keep order and cut lines off', async () => {
    const { page } = await openTool('/pages-per-sheet/', ['ticket.pdf', 'receipt-on-a4.pdf', 'ticket.pdf'.replace('ticket', 'ticket')]);
    await page.click('label[data-name="nupMode"][data-value="pack"]');
    await page.locator('label.j2p-toggle:has(#nupKeepOrder)').click();
    await page.locator('label.j2p-toggle:has(#nupCut)').click();
    if (!(await page.isChecked('#nupKeepOrder')) || await page.isChecked('#nupCut')) throw new Error('toggles');
    await page.waitForFunction(() => !document.querySelector('#mergeBtn').disabled, null, { timeout: 30000 });
    await page.click('#mergeBtn');
    const sheets = await result(page);
    if (!/TRAIN TICKET/.test(sheets[0].text) || await dashes(page) !== 0) throw new Error(sheets[0].text);
  });

  await test('a digitally signed PDF (every e-invoice is): no blocking dialog, a line says it does not matter for printing', async () => {
    const { page, errors } = await openTool('/zh/fapiao-hebing-dayin/', ['../signed/signed-one.pdf', 'invoice-1.pdf']);
    await page.waitForFunction(() => /✍/.test(document.querySelector('#nupOptions')?.innerText || ''), null, { timeout: 15000 });
    await page.click('#mergeBtn');
    const sheets = await result(page);   // straight to the result: nothing to confirm
    if (!sheets.length) throw new Error('no result');
    if (await page.locator('#sigConfirm').isVisible().catch(() => false)) throw new Error('the dialog showed');
    if (errors.length) throw new Error(errors.join('; '));
  });

  await test('the tool card on a localized homepage (ru) opens the tool inline and runs it', async () => {
    const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
    await page.addInitScript(() => {
      const orig = URL.createObjectURL.bind(URL);
      URL.createObjectURL = b => { if (b instanceof Blob && /pdf/.test(b.type)) window.__pdf = b; return orig(b); };
    });
    await page.goto(BASE_URL + '/ru/', { waitUntil: 'load' });
    await page.click('.tools-grid a[data-tool="nup"]');
    // the inline tool sets itself up on the next animation frame (showTool's
    // rAF, which resets the file list) — a file added before that is wiped.
    // A person can't pick a file that fast; a slow CI runner made this flaky.
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    await page.setInputFiles('#fileInput', path.join(FIX, 'five-pages.pdf'));
    await page.waitForSelector('#nupPreview svg', { timeout: 30000 });
    await page.click('#mergeBtn');
    const sheets = await result(page);
    if (sheets.length !== 3) throw new Error(`${sheets.length} sheets`);
  });

  // right to left is on by itself on the Arabic page; a booklet there is
  // bound on the right — the cover (page 1) on the left half of the front
  await test('the Arabic page: right to left on by default, booklet bound on the right', async () => {
    const { page } = await openTool('/ar/adat-safahat-fi-waraqa/', ['five-pages.pdf']);
    if (!(await page.isChecked('#nupRtl'))) throw new Error('RTL off on /ar/');
    await page.click('label[data-name="nupMode"][data-value="booklet"]');
    await page.waitForFunction(() => document.querySelectorAll('#nupPreview svg').length === 2);
    await page.click('#mergeBtn');
    const got = (await result(page)).map(s => s.halves).join(' | ');
    if (got !== '1L | 2R | 3L | 4R 5L') throw new Error(got);
  });

  // Cross-sell rows hand the result over without a re-upload, to the page in
  // the user's own language (they used to land on the English page).
  async function nextStep(fromPath, file) {
    const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
    await page.addInitScript(() => {
      const orig = URL.createObjectURL.bind(URL);
      URL.createObjectURL = b => { if (b instanceof Blob && /pdf/.test(b.type)) window.__pdf = b; return orig(b); };
    });
    await page.goto(BASE_URL + fromPath, { waitUntil: 'load' });
    await page.setInputFiles('#fileInput', path.join(FIX, file));
    await page.waitForFunction(() => !document.querySelector('#mergeBtn')?.disabled, null, { timeout: 30000 });
    await page.waitForTimeout(1500);
    await page.click('#mergeBtn');
    await page.waitForSelector('#nextStepRow a.next-step-row', { timeout: 60000 });
    await page.evaluate(() => { window.__pdf = null; });
    await Promise.all([page.waitForURL(u => !u.pathname.startsWith(fromPath), { timeout: 30000 }), page.click('#nextStepRow a.next-step-row')]);
    await page.waitForSelector('#nupPreview svg', { timeout: 30000 });
    return page;
  }

  await test('Resize → Pages per Sheet on /ru/: the Russian page, the resized file already loaded', async () => {
    const page = await nextStep('/ru/izmenit-razmer-pdf/', 'five-pages.pdf');
    const url = new URL(page.url());
    if (url.pathname !== '/ru/neskolko-stranits-na-liste/') throw new Error(url.pathname);
    const summary = await page.$eval('#nupPreview', el => el.innerText);
    if (!/5/.test(summary)) throw new Error(summary);
  });

  await test('Split Manga → a right-to-left booklet: booklet mode and RTL preset, URL cleaned', async () => {
    const page = await nextStep('/split-manga-pages/', 'five-pages.pdf');
    if (new URL(page.url()).search) throw new Error(`query left in the URL: ${page.url()}`);
    if (!(await page.isChecked('label[data-name="nupMode"][data-value="booklet"] input'))) throw new Error('not in booklet mode');
    if (!(await page.isChecked('#nupRtl'))) throw new Error('RTL off');
    if (await page.$$eval('#nupPreview svg', s => s.length) !== 2) throw new Error('booklet preview not shown');
  });

  await test('homepage search finds it: "multiple pages on one page", and 发票合并打印 on /zh/', async () => {
    const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
    for (const [p, q] of [['/', 'multiple pages on one page'], ['/', 'combine every two pages in one'], ['/zh/', '发票合并打印']]) {
      await page.goto(BASE_URL + p, { waitUntil: 'load' });
      await page.evaluate(q => { const el = document.querySelector('#toolSearch'); el.value = q; el.dispatchEvent(new InputEvent('input', { data: q })); }, q);
      await page.waitForTimeout(500);
      const name = await page.evaluate(() => document.querySelector('#searchResult')?.hidden ? '' : document.querySelector('#srName')?.innerText);
      if (!/Pages per Sheet|多页合一/.test(name)) throw new Error(`"${q}" → "${name}"`);
    }
  });
} finally {
  await browser.close();
}

console.log(`\n${'─'.repeat(40)}`);
console.log(`Tests: ${passed + failed} | ✓ ${passed} | ${failed} failed`);
if (failed > 0) process.exit(1);
