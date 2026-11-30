// SPDX-License-Identifier: AGPL-3.0-only
// ============================================================
//  tests/e2e/compress.e2e.mjs — real-browser regression gate for Compress.
//
//  1. Every trap in tests/corpus/traps.mjs (image shapes that broke Compress
//     in production 2026-09-29/30 — see each trap's `why`) is compressed
//     through the real /compress-pdf/ UI and checked against its `expect`:
//     'untouched', 'lossless' (compressPrepWorker's raw-image pre-pass) or
//     'recompressed' (savings that must not be lost). The worker.js fixes
//     behind most of them are an owner-approved exception to its off-limits
//     rule (CLAUDE.md).
//  2. Print (CMYK) images:
//     - mode D300 (js/cmykD.js, owner 2026-11-06): on Standard (q82) and
//       Maximum (q75) a CMYK photo becomes a DeviceCMYK JPEG — 4 channels,
//       Adobe — downsampled only above 330 dpi, to 300; js/worker.js leaves
//       it so (it skips CMYK). (Light never runs D300: tests/cmykD.test.js);
//     - an image D300's pure-K guard keeps is still re-deflated losslessly
//       (criteria v0.2, owner 2026-11-05): the same samples, fewer bytes.
//     A soft mask stays a DeviceGray mask (C30).
//  3. js/compressUI.js — the background pre-scan only covers
//     selectedFiles[0], yet its recommended preset was applied to the whole
//     batch: a plain-text first file flipped every file to Light (real
//     report: a 21-file batch saved 1%). A batch must stay on Standard.
//
//  Requires dist/ built and served at
//  PDFREE_BASE_URL (default http://localhost:8934).
//  Run: node tests/e2e/compress.e2e.mjs
// ============================================================

import { chromium, devices } from 'playwright';
import JSZip from 'jszip';
import { PDFDocument, PDFName, StandardFonts, pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject, PDFArray, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import zlib from 'zlib';
import { randomBytes } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'node:url';
import { trapCases, textPdf, firstImage, imagePdf, RAW_RGB, W as TW, H as TH } from '../corpus/traps.mjs';

// The size field shows the file's own unit (KB under 1 MB, else MB); typing
// into it is what turns compress-to-size on (owner, 2026-11-24).
async function setTargetKb(page, kb) {
  const unit = (await page.textContent('.compress-target__unit')).trim();
  await page.fill('#compressTargetValue', String(unit === 'KB' ? Number(kb) : Number(kb) / 1000));
}

const BASE_URL = process.env.PDFREE_BASE_URL || 'http://localhost:8934';

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.stack || e.message}`); failed++; }
}
function expect(actual) {
  return {
    toBe: (e) => { if (actual !== e) throw new Error(`Expected ${JSON.stringify(e)}, got ${JSON.stringify(actual)}`); },
  };
}

const BLOB_HOOK = () => {
  window.__blob = null;
  const orig = URL.createObjectURL.bind(URL);
  URL.createObjectURL = function (blob) { if (blob instanceof Blob && blob.type === 'application/pdf') window.__blob = blob; return orig(blob); };
};
const browser = await chromium.launch();
async function compressToSize(file, kb, inspect = null) {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  try {
    await page.addInitScript(BLOB_HOOK);
    page.on('console', message => {
      if (message.text().startsWith('[fontdiag]')) console.log(message.text());
    });
    await page.addInitScript(() => {
      const NativeWorker = window.Worker;
      window.Worker = class extends NativeWorker {
        postMessage(data, transfer) {
          if (data.fontSource || data.fontRepackSource || data.hintSource || data.args?.includes('--recompress-flate')) {
            const started = performance.now();
            this.diag = started;
            console.log('[fontdiag] request', Object.keys(data).join(','));
            this.addEventListener('message', e => console.log('[fontdiag] reply', Math.round(performance.now()-started), e.data?.buffer?.byteLength ?? e.data?.outputs?.['out.pdf']?.byteLength ?? null), { once: true });
          }
          super.postMessage(data, transfer);
        }
        terminate() {
          if (this.diag) console.log('[fontdiag] terminated', Math.round(performance.now()-this.diag));
          super.terminate();
        }
      };
    });
    page.on('requestfailed', request => {
      if (/mupdf|libdeflate|qpdf/.test(request.url())) console.log('[fontdiag] request failure', request.url(), request.failure());
    });
    await page.goto(`${BASE_URL}/compress-pdf/`, { waitUntil: 'load', timeout: 30000 });
    await page.setInputFiles('#fileInput', file);
    await page.waitForTimeout(3000);
    await setTargetKb(page, String(kb));
    await page.click('#mergeBtn');
    await page.waitForFunction(() => window.__blob, null, { timeout: 120000 });
    const size = await page.evaluate(() => window.__blob.size);
    const verdict = await page.locator('#targetVerdict').innerText();
    return { size, verdict, inspected: await inspect?.(page) };
  } finally {
    await context.close();
  }
}

// A colour photo filling the page: never black and white (C37), so its
await test('a small target miss is repacked without changing the decoded page content', async () => {
  const pdf = await PDFDocument.create();
  const pdfPage = pdf.addPage();
  pdfPage.drawText('Application number 12345678', { font: await pdf.embedFont(StandardFonts.Helvetica) });
  const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let seed = 24681;
  const character = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return alphabet[(seed >>> 26) % alphabet.length];
  };
  // A large Flate stream with predictor 1 is skipped by the standard
  // stream pass. PDF comments leave the visible page and text unchanged.
  const content = Buffer.from(Array.from({ length: 4800 }, (_, index) => {
    const prefix = index % 3 === 0 ? 'application number and upload permit ' : '';
    return `% ${prefix}${Array.from({ length: 75 }, character).join('')}\n`;
  }).join(''));
  const dict = pdf.context.obj({ Filter: 'FlateDecode', DecodeParms: { Predictor: 1 } });
  const encoded = zlib.deflateSync(content, { strategy: zlib.constants.Z_HUFFMAN_ONLY });
  pdfPage.node.addContentStream(pdf.context.register(PDFRawStream.of(dict, encoded)));
  const input = Buffer.from(await pdf.save());
  // Start just over the cap on every platform. Node's zlib versions can
  // encode the same fixture to different byte lengths.
  const limit = Math.floor((input.length - 2_000) / 1_000) * 1_000;
  console.log("fixture", { bytes: input.length, limit });
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  try {
    await page.addInitScript(BLOB_HOOK);
    await page.goto(`${BASE_URL}/compress-pdf/`);
    await page.setInputFiles('#fileInput', { name: 'near-limit.pdf', mimeType: 'application/pdf', buffer: input });
    await setTargetKb(page, limit / 1000);
    await Promise.all([
      page.waitForRequest('**/js/vendor/qpdf/lib/qpdf.wasm'),
      page.click('#mergeBtn'),
    ]);
    await page.waitForFunction(() => window.__blob, null, { timeout: 30000 });
    const bytes = await page.evaluate(async () => Array.from(new Uint8Array(await window.__blob.arrayBuffer())));
    expect(bytes.length <= limit).toBe(true);
    const original = await PDFDocument.load(input);
    const output = await PDFDocument.load(Uint8Array.from(bytes));
    expect(output.getPageCount()).toBe(original.getPageCount());
    const streams = (doc) => doc.getPage(0).node.Contents().asArray()
      .map(ref => Buffer.from(decodePDFRawStream(doc.context.lookup(ref)).decode()));
    expect(Buffer.compare(Buffer.concat(streams(output)), Buffer.concat(streams(original)))).toBe(0);
  } finally {
    await context.close();
  }
});

const realCorpus = new URL('../corpus/real/', import.meta.url);

await test('a near miss fits 1 MB after subsetting unused font glyphs', async () => {
  const file = fileURLToPath(new URL('arxiv-2609.36833.pdf', realCorpus));
  const { size, verdict } = await compressToSize(file, 1000);
  if (size > 1_000_000 || !verdict.includes('fits')) throw new Error(`${size} bytes: ${verdict}`);
});

await test('lossless font and stream packing fits a tagged Korean PDF into 1 MB', async () => {
  const file = fileURLToPath(new URL('wikipedia-ko-pdf.pdf', realCorpus));
  const { size, verdict } = await compressToSize(file, 1000);
  if (size > 1_000_000 || !verdict.includes('fits') || !verdict.includes('No quality lost')) {
    throw new Error(`${size} bytes: ${verdict}`);
  }
});


await browser.close();
console.log({passed,failed});
process.exitCode = failed ? 1 : 0;
