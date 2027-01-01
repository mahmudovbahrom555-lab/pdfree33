// SPDX-License-Identifier: AGPL-3.0-only
// ============================================================
//  tests/e2e/clean-scan-dark.e2e.mjs — Clean Scan, light text on a dark
//  or coloured background
//
//  A user's case (2026-10-30, a phone): a dark-blue page with white text.
//  Clean Scan kept the background as "coloured ink" — a <1 MB file came back
//  over 50 MB after 9.5 min — and they wrote "text only, not the blue
//  background". Such regions are now found (js/cleanScanWorker.js,
//  _darkRegionMask) and OFFERED — a switch above the preview, off by default
//  (the owner, 2026-11-04: turned over unasked, a photo on a book cover and
//  letters by a dark scanner edge were lost). Since 2026-12-15 a page dark as
//  a whole with no photo in it (sure) turns the switch on by itself and says
//  so; a dark part of a page is still only offered. Checked here, Keep
//  colours on (the default):
//   - sure: on by itself, the file white, counted; turned off: as before;
//   - unsure (a black box on a white page): offered, off;
//   - on: the "after" preview changes, and in the downloaded PDF OCR reads
//     ≥ 90 % of the text, nothing but white paper and dark ink is left, and
//     the file is at most twice the size of the same text on white paper;
//   - a black box on a white page, on: the caption beside it keeps its ink;
//   - white lines over a photograph: no switch offered;
//   - a navy slide with a picture, a black slide photographed with the wall
//     around it (2026-12-19): offered; on, the picture / wall kept as it is;
//   - a dark-mode chat (2026-12-19): offered; on, its light bubbles kept.
//  Fixtures: tests/fixtures/clean-scan/dark (make.mjs, truth.json); the
//  white-paper twins are built at run time (make.mjs --twin).
//  CLEANSCAN_CORPUS=1 (local, not CI): also the real corpus pages where
//  turning over lost information (corpus-pages.json — names and SHA-256s,
//  the documents aren't ours to commit): with the switch off each comes out
//  exactly as on PDFREE_PROD_URL (default https://pdfree.io); whether the
//  switch is offered is printed.
//  Also (2026-12-04): a photo of a page — taken, not scanned — is cleaned
//  like a scan, on one A4 page (whole, centred), turned upright by its
//  EXIF (~30 people in 90 days dropped a photo here and were turned away).
//  Needs the tesseract CLI (CI installs tesseract-ocr).
//  Requires dist/ served at PDFREE_BASE_URL (default http://localhost:8934).
//  Run: node tests/e2e/clean-scan-dark.e2e.mjs
// ============================================================

import { chromium } from 'playwright';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { PDFDocument, StandardFonts, PDFName } from 'pdf-lib';

const BASE_URL = process.env.PDFREE_BASE_URL || 'http://localhost:8934';
const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'clean-scan', 'dark');
const TRUTH = JSON.parse(fs.readFileSync(path.join(FIX, 'truth.json'), 'utf8'));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-dark-'));
execFileSync('node', [path.join(FIX, 'make.mjs'), '--twin', TMP]);

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); failed++; }
}

const browser = await chromium.launch();
// Runs Clean Scan on `file`, the light-on-dark switch turned on when `invert`;
// returns whether the switch was offered, whether the "after" preview changed
// with it, the output's size, its page as a PNG file (for OCR) and the shares
// of white and in-between pixels.
async function clean(file, { keep = true, invert, base = BASE_URL, outputPage = 1, surroundOff = false } = {}) {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const notices = [];
  await context.route('**/api/analytics', r => {
    for (const m of (r.request().postData() || '').matchAll(/(?:dark|surround)_[a-z_]+/g)) notices.push(m[0]);
    r.fulfill({ status: 204, body: '' });
  });
  await context.addInitScript(() => Object.defineProperty(navigator, 'webdriver', { get: () => false }));   // counted, as for a person
  const page = await context.newPage();
  await page.addInitScript(() => {
    const orig = URL.createObjectURL.bind(URL);
    URL.createObjectURL = b => { if (b instanceof Blob && /pdf/.test(b.type)) window.__pdf = b; return orig(b); };
  });
  await page.goto(base + '/clean-scan/', { waitUntil: 'load' });
  await page.setInputFiles('#fileInput', file);
  await page.waitForSelector('#csKeepColor', { state: 'attached', timeout: 60000 });
  if (!keep) await page.click('label:has(#csKeepColor)');
  await page.waitForFunction(() => document.querySelector('#csAfterImg')?.src, null, { timeout: 60000 });
  await page.waitForTimeout(2500);   // a sure page turns the switch on and draws the preview again
  const offered = await page.isVisible('#csDarkHint').catch(() => false);
  const auto = offered && await page.isChecked('#csLightOnDark');
  const hint = offered ? (await page.locator('#csDarkHint small').innerText()).trim() : '';
  const around = await page.isVisible('#csSurroundHint').catch(() => false);
  const aroundOn = around && await page.isChecked('#csRemoveSurround');
  if (surroundOff && aroundOn) {
    const before = await page.getAttribute('#csAfterImg', 'src');
    await page.click('label:has(#csRemoveSurround)');
    await page.waitForFunction(b => document.querySelector('#csAfterImg')?.src !== b, before, { timeout: 30000 }).catch(() => {});
  }
  // invert: true / false sets the switch by hand (a click only when it isn't so already)
  let previewChanged = null;
  if (invert !== undefined && offered && auto !== invert) {
    const before = await page.getAttribute('#csAfterImg', 'src');
    await page.click('label:has(#csLightOnDark)');
    await page.waitForFunction(b => document.querySelector('#csAfterImg')?.src !== b, before, { timeout: 30000 }).catch(() => {});
    previewChanged = (await page.getAttribute('#csAfterImg', 'src')) !== before;
  }
  await page.waitForFunction(() => !document.querySelector('#mergeBtn')?.disabled);
  await page.click('#mergeBtn');
  await page.waitForFunction(() => window.__pdf, null, { timeout: 120000 });
  const r = await page.evaluate(async outputPage => {
    await (await import('/js/pdf2jpgUI.js')).loadPdfJs();
    const bytes = new Uint8Array(await window.__pdf.arrayBuffer());
    const doc = await window.pdfjsLib.getDocument({ data: bytes.slice() }).promise;
    const p = await doc.getPage(outputPage);
    const vp = p.getViewport({ scale: 1240 / p.getViewport({ scale: 1 }).width });
    const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    await p.render({ canvasContext: ctx, viewport: vp }).promise;
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let white = 0, dark = 0, blue = 0, green = 0;
    for (let i = 0; i < d.length; i += 4) {
      const lo = Math.min(d[i], d[i + 1], d[i + 2]), hi = Math.max(d[i], d[i + 1], d[i + 2]);
      if (d[i + 2] > d[i] + 60) blue++;
      if (d[i + 1] > d[i] + 40 && d[i + 1] > d[i + 2] + 20) green++;
      if (lo >= 230) white++;
      else if (hi <= 110) dark++;
    }
    const n = d.length / 4;
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', d))).slice(0, 8).map(x => x.toString(16).padStart(2, '0')).join('');
    const vp1 = p.getViewport({ scale: 1 });
    return { w: Math.round(vp1.width), h: Math.round(vp1.height), size: bytes.length, white: white / n, blue: blue / n, green: green / n, between: 1 - (white + dark) / n, hash, png: c.toDataURL('image/png') };
  }, outputPage);
  await page.waitForTimeout(1500);   // analytics go in batches
  await context.close();
  const png = path.join(TMP, `${path.basename(file, '.pdf')}-${keep ? 'keep' : 'nokeep'}-${invert ? 'on' : 'off'}.png`);
  fs.writeFileSync(png, Buffer.from(r.png.split(',')[1], 'base64'));
  return { ...r, offered, auto, hint, previewChanged, notices, png, around, aroundOn };
}

const norm = s => s.replace(/\s+/g, '').toLowerCase();
// share of the truth's characters found in order in the OCR text (longest common subsequence)
function recall(truth, text) {
  const a = norm(truth), b = norm(text);
  let prev = new Uint16Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Uint16Array(b.length + 1);
    for (let j = 1; j <= b.length; j++) cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    prev = cur;
  }
  return prev[b.length] / Math.max(1, a.length);
}
const ocr = (png, lang = 'eng') => execFileSync('tesseract', [png, '-', '-l', lang, '--psm', '3'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

console.log(`\nclean scan — light text on dark backgrounds (${BASE_URL}):`);
try {
  // 2026-12-15 (owner): a page that is dark as a whole — a board, a slide —
  // turns the switch on by itself and says so; a dark part of a page is
  // only offered (zh user: "底色是黑的，需要变白底" — off, the page came back blotchy)
  await test('a dark page (sure): the switch is on by itself and says so, the file is white, counted dark_auto_on', async () => {
    const r = await clean(path.join(FIX, 'navy-white.pdf'));
    if (!r.offered || !r.auto) throw new Error(`offered ${r.offered}, on ${r.auto}`);
    if (!/made white/.test(r.hint)) throw new Error(`the hint doesn't say it: "${r.hint}"`);
    if (r.between > 0.03) throw new Error(`${(r.between * 100).toFixed(1)} % of the page is neither paper nor ink`);
    if (!r.notices.includes('dark_auto_on')) throw new Error(`counted: ${r.notices.join()}`);
  });
  await test('the same page, turned off by hand: cleaned as before, counted dark_auto_turned_off', async () => {
    const r = await clean(path.join(FIX, 'navy-white.pdf'), { invert: false });
    if (!r.previewChanged) throw new Error('the "after" preview did not change');
    if (r.between < 0.1) throw new Error(`the background is gone though the switch is off (${(r.between * 100).toFixed(1)} % left)`);
    if (!r.notices.includes('dark_auto_turned_off')) throw new Error(`counted: ${r.notices.join()}`);
  });
  await test('a phone photo of a green board (uneven light, noise, tilt): sure — on by itself, white', async () => {
    const r = await clean(path.join(FIX, 'board-photo.pdf'));
    if (!r.auto) throw new Error(`offered ${r.offered}, on ${r.auto}`);
    if (r.between > 0.03) throw new Error(`${(r.between * 100).toFixed(1)} % of the page is neither paper nor ink`);
  });
  await test('a black box on a white page (unsure): offered, off, counted dark_offered', async () => {
    const r = await clean(path.join(FIX, 'mixed-box.pdf'));
    if (!r.offered || r.auto) throw new Error(`offered ${r.offered}, on ${r.auto}`);
    if (!r.notices.includes('dark_offered')) throw new Error(`counted: ${r.notices.join()}`);
  });

  // 2026-12-19: refused whole before for their "photo" — a picture box on a navy slide,
  // the room around a phone photo of a black slide; now kept as they are, the rest turned over
  await test('a phone photo of a navy slide with a picture: offered, off; on: the background white, the picture still blue', async () => {
    const off = await clean(path.join(FIX, 'slide-navy-photo.pdf'));
    if (!off.offered || off.auto) throw new Error(`offered ${off.offered}, on ${off.auto}`);
    const r = await clean(path.join(FIX, 'slide-navy-photo.pdf'), { invert: true });
    console.log(`    white ${(r.white * 100).toFixed(1)} %, blue ${(r.blue * 100).toFixed(2)} % (off: blue ${(off.blue * 100).toFixed(1)} %)`);
    if (r.white < 0.6) throw new Error(`only ${(r.white * 100).toFixed(1)} % white`);
    if (r.blue < 0.02) throw new Error(`the picture lost its blue: ${(r.blue * 100).toFixed(2)} % of the page blue`);
  });
  await test('a phone photo of a black slide (a wall around it): offered; on: the slide white', async () => {
    const r = await clean(path.join(FIX, 'slide-black-photo.pdf'), { invert: true });
    if (!r.offered) throw new Error('the switch was not offered');
    console.log(`    white ${(r.white * 100).toFixed(1)} %`);
    if (r.white < 0.6) throw new Error(`only ${(r.white * 100).toFixed(1)} % white`);
  });

  // 2026-12-19: a dark-mode chat — light bubbles with dark text refused it whole
  await test('a dark-mode chat (green bubbles, grey bubbles): offered, off; on: light, the green bubbles still green', async () => {
    const off = await clean(path.join(FIX, 'darkmode-chat.pdf'));
    if (!off.offered || off.auto) throw new Error(`offered ${off.offered}, on ${off.auto}`);
    const r = await clean(path.join(FIX, 'darkmode-chat.pdf'), { invert: true });
    console.log(`    white ${(r.white * 100).toFixed(1)} %, green ${(r.green * 100).toFixed(2)} % (off: white ${(off.white * 100).toFixed(1)} %)`);
    if (r.white < 0.7) throw new Error(`only ${(r.white * 100).toFixed(1)} % white`);
    if (r.green < 0.02) throw new Error(`the green bubbles lost their colour: ${(r.green * 100).toFixed(2)} %`);
  });

  // 2026-12-19: a page on a desk, a photocopy with black edges — the frame came back dark and noisy
  for (const name of ['desk-paper', 'photocopy-edges']) {
    await test(`${name}: the dark surroundings are made white by themselves, said so, counted; turned off they stay`, async () => {
      const r = await clean(path.join(FIX, `${name}.pdf`));
      if (!r.around || !r.aroundOn) throw new Error(`shown ${r.around}, on ${r.aroundOn}`);
      if (!r.notices.includes('surround_auto_on')) throw new Error(`counted: ${r.notices.join()}`);
      const off = await clean(path.join(FIX, `${name}.pdf`), { surroundOff: true });
      console.log(`    white ${(r.white * 100).toFixed(1)} % (off ${(off.white * 100).toFixed(1)} %), neither paper nor ink ${(r.between * 100).toFixed(1)} % (off ${(off.between * 100).toFixed(1)} %)`);
      if (!(r.white > off.white + 0.1)) throw new Error('not whiter than with the switch off');
      if (r.between > 0.03) throw new Error(`${(r.between * 100).toFixed(1)} % of the page is neither paper nor ink`);
      if (!off.notices.includes('surround_turned_off')) throw new Error(`turning off not counted: ${off.notices.join()}`);
    });
  }
  await test('pages without surroundings: no switch (navy-white, mixed-box, photo-title)', async () => {
    for (const name of ['navy-white', 'mixed-box', 'photo-title']) {
      const r = await clean(path.join(FIX, `${name}.pdf`));
      if (r.around) throw new Error(`${name}: the switch was shown`);
    }
  });

  await test('a dark second page turns white without opening it in the preview', async () => {
    const combined = await PDFDocument.create();
    for (const name of ['mixed-box', 'black-white']) {
      const source = await PDFDocument.load(fs.readFileSync(path.join(FIX, name + '.pdf')));
      const [page] = await combined.copyPages(source, [0]);
      combined.addPage(page);
    }
    const file = path.join(TMP, 'dark-second.pdf');
    fs.writeFileSync(file, await combined.save());
    const r = await clean(file, { outputPage: 2 });
    if (r.auto) throw new Error('the first page should only offer the switch');
    if (r.white < 0.85) throw new Error(`page 2 has only ${(r.white * 100).toFixed(1)} % white pixels`);
    if (recall(TRUTH['black-white'].text, ocr(r.png)) < 0.9) throw new Error('page 2 text was lost');
  });

  const cases = [['navy-white', true], ['navy-white', false], ['black-white', true], ['green-cream', true],
    ['maroon-white', true], ['gradient', true], ['textured', true], ['stamp-dark', true]];
  for (const [name, keep] of cases) {
    await test(`${name}${keep ? '' : ' (Keep colours off)'}, switched on: the preview changes; the text reads, the background is gone, the file is small`, async () => {
      const r = await clean(path.join(FIX, `${name}.pdf`), { keep, invert: true });
      const twin = await clean(path.join(TMP, `${name}.pdf`), { keep });
      if (!r.offered) throw new Error('the switch was not offered');
      if (!r.auto && !r.previewChanged) throw new Error('the "after" preview did not change');
      const rec = recall(TRUTH[name].text, ocr(r.png));
      if (rec < 0.9) throw new Error(`OCR read ${(rec * 100).toFixed(1)} % of the text`);
      if (r.between > 0.03) throw new Error(`${(r.between * 100).toFixed(1)} % of the page is neither paper nor ink (background left)`);
      if (r.size > 2 * twin.size) throw new Error(`${r.size} B, the same text on white paper ${twin.size} B`);
    });
  }

  await test('a black box on a white page, switched on: the box is read, the caption beside it keeps its ink', async () => {
    const r = await clean(path.join(FIX, 'mixed-box.pdf'), { invert: true });
    const text = ocr(r.png), lines = TRUTH['mixed-box'].text.split('\n').filter(l => l.trim());
    for (const l of [lines[0], lines[2], lines.at(-1)]) {
      if (recall(l, text) < 0.9) throw new Error(`not read: "${l}"`);
    }
  });

  await test('a photo of a page (JPG, uneven grey light): cleaned to white paper, on one A4 page', async () => {
    const r = await clean(path.join(FIX, '..', 'photo-page.jpg'));
    if (r.w !== 595 || r.h !== 842) throw new Error(`page ${r.w}×${r.h}, not A4`);
    if (r.white < 0.8) throw new Error(`white paper ${(r.white * 100).toFixed(0)} % (the photo has none)`);
    const ink = 1 - r.white - r.between;   // the photo has 6.6 % dark ink
    if (ink < 0.04) throw new Error(`ink ${(ink * 100).toFixed(1)} %: the text faded`);
    console.log(`      white ${(r.white * 100).toFixed(0)} %, ink ${(ink * 100).toFixed(1)} %`);
  });

  await test('a photo the camera turned (EXIF 6): its page comes upright', async () => {
    const r = await clean(path.join(FIX, '..', '..', 'merge_exif_rot6.jpg'));
    if (r.w !== 595 || r.h !== 842) throw new Error(`page ${r.w}×${r.h}, not portrait A4`);
  });

  await test('white lines over a photograph: the switch is not offered', async () => {
    const r = await clean(path.join(FIX, 'photo-title.pdf'));
    if (r.offered) throw new Error('offered — turned over, the photo would be lost');
  });

  // What kind of file arrives (2026-12-08, after "字体模糊了，看不清"): a page
  // that is a whole-page picture is a scan — even with an invisible OCR text
  // layer, which used to raise "doesn't look like a scan"; a page with text
  // and no such picture is digital. Counted once a file as Tool Notice
  // input_digital / input_mixed (the request is caught here, never sent).
  {
    const jpg = fs.readFileSync(path.join(FIX, '..', 'photo-page.jpg'));
    const line = 'Quarterly report of the water board, second section, page text that a reader can select. ';
    async function kinds(pages) {
      const doc = await PDFDocument.create();
      const font = await doc.embedFont(StandardFonts.Helvetica);
      const img = await doc.embedJpg(jpg);
      for (const kind of pages) {
        const page = doc.addPage([595, 842]);
        if (kind !== 'digital') page.drawImage(img, { x: 0, y: 0, width: 595, height: 842 });
        if (kind !== 'scan') for (let k = 0; k < 6; k++) page.drawText(line, { x: 40, y: 780 - k * 18, size: 9, font, opacity: kind === 'ocr' ? 0 : 1 });
      }
      const file = path.join(TMP, `kinds-${pages.join('-')}.pdf`);
      fs.writeFileSync(file, await doc.save());
      const ctx = await browser.newContext({ serviceWorkers: 'block' });
      const notices = [];
      await ctx.route('**/api/analytics', r => {
        const d = JSON.parse(r.request().postData() || '{}');
        if (d.event === 'Tool Notice') notices.push(d.props.notice);
        return r.fulfill({ status: 204, body: '' });
      });
      try {
        const page = await ctx.newPage();
        await page.addInitScript(() => Object.defineProperty(navigator, 'webdriver', { get: () => false }));
        await page.goto(BASE_URL + '/clean-scan/', { waitUntil: 'load' });
        await page.setInputFiles('#fileInput', file);
        await page.waitForSelector('#cleanScanOptions input[name="csMode"]', { state: 'attached', timeout: 30000 });
        await page.waitForTimeout(800);
        const warned = await page.locator('#cleanScanOptions .cs-warning--info').count();
        return { warned: warned > 0, notices };
      } finally { await ctx.close(); }
    }
    for (const [pages, warned, notice] of [
      [['digital'], true, 'input_digital'],
      [['scan'], false, null],
      [['ocr', 'ocr'], false, null],
      [['scan', 'digital'], true, 'input_mixed'],
    ]) {
      await test(`input ${pages.join(' + ')}: ${warned ? 'warned' : 'no warning'}, counted ${notice || 'nothing'}`, async () => {
        const r = await kinds(pages);
        if (r.warned !== warned) throw new Error(`warning shown: ${r.warned}`);
        const counted = r.notices.filter(n => n.startsWith('input_'));
        if ((counted[0] || null) !== notice || counted.length > (notice ? 1 : 0)) throw new Error(`notices: ${counted.join()}`);
      });
    }
  }

  // Start comes on before the scan-or-digital check, which only adds a
  // warning (a phone took about a minute to it, 2026-12-30) — pressed at
  // once it still gives every page; and the assembly moves the progress page
  // by page (it jumped 90 → 97, the button saying "< 1 min left" for minutes).
  await test('a 12-page scan, Start pressed the moment it is on: 12 pages out; the assembly moves the bar page by page', async () => {
    const doc = await PDFDocument.create();
    const img = await doc.embedJpg(fs.readFileSync(path.join(FIX, '..', 'photo-page.jpg')));
    for (let k = 0; k < 12; k++) doc.addPage([595, 842]).drawImage(img, { x: 0, y: 0, width: 595, height: 842 });
    const file = path.join(TMP, 'twelve-scans.pdf');
    fs.writeFileSync(file, await doc.save());
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    try {
      const page = await ctx.newPage();
      await page.addInitScript(() => {
        const o = URL.createObjectURL.bind(URL); URL.createObjectURL = x => { if (x instanceof Blob && /pdf/.test(x.type)) window.__out = x; return o(x); };
        window.__fills = new Set();
        new MutationObserver(() => { const w = parseFloat(document.getElementById('progressFill')?.style.width); if (w >= 90 && w < 100) window.__fills.add(w); })
          .observe(document, { attributes: true, subtree: true, attributeFilter: ['style'] });
      });
      await page.goto(BASE_URL + '/clean-scan/', { waitUntil: 'load' });
      await page.setInputFiles('#fileInput', file);
      await page.waitForFunction(() => !document.getElementById('mergeBtn').disabled, null, { timeout: 30000, polling: 50 });
      await page.click('#mergeBtn');
      await page.waitForFunction(() => window.__out, null, { timeout: 120000 });
      const bytes = Buffer.from(await page.evaluate(async () => Array.from(new Uint8Array(await window.__out.arrayBuffer()))));
      const n = (await PDFDocument.load(bytes)).getPageCount();
      if (n !== 12) throw new Error(`${n} pages`);
      const fills = await page.evaluate(() => [...window.__fills].sort((a, b) => a - b));
      if (fills.length < 4) throw new Error(`assembly progress values: ${fills.join(', ')}`);
      console.log(`      assembly progress: ${fills.join(', ')}`);
    } finally { await ctx.close(); }
  });

  // Small text at Standard quality (2027-01-01): a page with lines under
  // ~20 px at 144 dpi lost thin strokes in cleaning (Song 7 pt: 3 → 145 OCR
  // errors), so it is cleaned at 216 dpi; a scan with normal-size text stays
  // at 144. fixtures/clean-scan/small-zh-text.pdf: synthetic Noto Sans SC 7.5 pt.
  async function outputPpi(file) {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    try {
      const page = await ctx.newPage();
      await page.addInitScript(() => { const o = URL.createObjectURL.bind(URL); URL.createObjectURL = x => { if (x instanceof Blob && x.type === 'application/pdf') window.__out = x; return o(x); }; });
      await page.goto(BASE_URL + '/clean-scan/', { waitUntil: 'load' });
      await page.setInputFiles('#fileInput', file);
      await page.waitForFunction(() => !document.getElementById('mergeBtn').disabled, null, { timeout: 30000 });
      await page.click('#mergeBtn');
      await page.waitForFunction(() => window.__out, null, { timeout: 120000 });
      const doc = await PDFDocument.load(Buffer.from(await page.evaluate(async () => Array.from(new Uint8Array(await window.__out.arrayBuffer())))));
      const pg = doc.getPage(0), { width } = pg.getSize();
      let widest = 0;
      doc.context.enumerateIndirectObjects().forEach(([, o]) => { const w = o?.dict?.get?.(PDFName.of('Width'))?.asNumber?.(); if (w > widest) widest = w; });
      return Math.round(widest / (width / 72));
    } finally { await ctx.close(); }
  }
  await test('small Chinese text at Standard quality is cleaned at 216 dpi; normal-size text stays at 144', async () => {
    const small = await outputPpi(path.join(FIX, '..', 'small-zh-text.pdf'));
    const normal = await outputPpi(path.join(FIX, '..', '..', 'ppocr', 'zh-scan.pdf'));
    if (small < 200 || normal > 160) throw new Error(`small ${small} ppi, normal ${normal} ppi`);
    console.log(`      small text → ${small} ppi, normal → ${normal} ppi`);
  });

  if (process.env.CLEANSCAN_CORPUS) {
    const PROD = process.env.PDFREE_PROD_URL || 'https://pdfree.io';
    const pages = JSON.parse(fs.readFileSync(path.join(FIX, 'corpus-pages.json'), 'utf8'));
    const dir = path.join(TMP, 'corpus');
    execFileSync('python3', [path.join(FIX, '..', '..', '..', '..', 'scripts', 'corpus-cloud', 'cache.py'), 'materialize', dir, ...pages.map(p => p.name)], { stdio: 'ignore' });
    for (const p of pages) {
      await test(`corpus ${p.name} p.${p.page} (${p.why.split(':')[0]}), switch off: as on ${PROD}`, async () => {
        const src = await PDFDocument.load(fs.readFileSync(path.join(dir, p.name)), { ignoreEncryption: true });
        const one = await PDFDocument.create();
        one.addPage((await one.copyPages(src, [p.page - 1]))[0]);
        const file = path.join(TMP, `corpus-${p.name}`);
        fs.writeFileSync(file, await one.save());
        const ours = await clean(file), prod = await clean(file, { base: PROD });
        console.log(`      switch offered: ${ours.offered ? 'yes' : 'no'}`);
        if (ours.hash !== prod.hash) throw new Error('the page came out differently from production');
      });
    }
  }
} finally {
  await browser.close();
  fs.rmSync(TMP, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
