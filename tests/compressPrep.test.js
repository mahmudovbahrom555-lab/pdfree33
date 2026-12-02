// tests/compressPrep.test.js — js/compressPrepWorker.js's XMP pass, in Node.
//
// InDesign and Photoshop put XMP metadata on each placed image; Compress
// removed only the catalog's, so 12.2 of 29.5 MB stayed in a Maximum output
// (2026-11-04). The pass removes /Metadata from every object but the catalog
// (handleCompress removes that one) AND the streams — pdf-lib writes
// unreferenced objects, so dropping the keys alone saved nothing.
// Same extraction as tests/cleanScanWorker.integration.test.js: the worker's
// source without importScripts/self.onmessage, pdf-lib from node_modules.
//
// Run: node tests/compressPrep.test.js

import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import * as PDFLib from 'pdf-lib';
import { deflateSync, inflateSync } from 'zlib';

const { PDFDocument, PDFName, PDFRawStream, PDFRef } = PDFLib;
globalThis.PDFLib = PDFLib;
const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../js/compressPrepWorker.js'), 'utf8')
  .replace(/importScripts\([^)]+\);?/g, 'void 0;')
  .replace(/self\.onmessage\s*=[\s\S]*?^};/m, '');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const { _encodeRawImages, _scanBytes, _afterWorker } = await new AsyncFunction(src + '\nreturn { _encodeRawImages, _scanBytes, _afterWorker };')();
const _mayHaveObjectXmp = bytes => _scanBytes(bytes, { objectXmp: true }).objectXmp;

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.stack || e.message}`); failed++; }
}
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

// A page with a JPEG-like image; XMP on the catalog, and optionally on the
// image and the page (each 200 KB of unfiltered XML, as InDesign writes it).
async function build({ objectXmp, catalogXmpBytes = 200000, mc0Only = false, objectStreams = false }) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([200, 200]);
  const xmp = (n = 200000) => pdf.context.register(PDFRawStream.of(
    pdf.context.obj({ Type: 'Metadata', Subtype: 'XML' }), new TextEncoder().encode('<x:xmpmeta>' + 'h'.repeat(n) + '</x:xmpmeta>')));
  pdf.catalog.set(PDFName.of('Metadata'), xmp(catalogXmpBytes));
  const imgDict = pdf.context.obj({ Type: 'XObject', Subtype: 'Image', Width: 1, Height: 1, ColorSpace: 'DeviceGray', BitsPerComponent: 8, Filter: 'FlateDecode' });
  if (objectXmp && !mc0Only) imgDict.set(PDFName.of('Metadata'), xmp());
  const img = pdf.context.register(PDFRawStream.of(imgDict, pdf.context.flateStream(new Uint8Array([128])).contents));
  page.node.set(PDFName.of('Resources'), pdf.context.obj({ XObject: { Im0: img } }));
  if (objectXmp && !mc0Only) page.node.set(PDFName.of('Metadata'), xmp());
  // InDesign: a placed image's XMP on the marked-content properties inside the page's resources
  if (objectXmp) page.node.Resources().set(PDFName.of('Properties'), pdf.context.obj({ MC0: pdf.context.obj({ Metadata: xmp() }) }));
  return (await pdf.save({ useObjectStreams: objectStreams })).buffer;
}

console.log('\n🗜️  compressPrepWorker — XMP on objects:');

await test('XMP on the catalog, an image, a page and marked-content properties: keys and streams gone, the file smaller', async () => {
  const input = await build({ objectXmp: true });
  const before = input.byteLength;
  const out = await _encodeRawImages(input.slice(0), true);
  assert(out.xmp === 4, `removed ${out.xmp}, expected 4 (catalog, image, page, marked-content properties)`);
  assert(out.result.byteLength < before - 750000, `${before} → ${out.result.byteLength}: the streams were not dropped`);
  const pdf = await PDFDocument.load(out.result);
  // handleCompress unhooks the catalog's XMP on Standard/Maximum anyway, but pdf-lib then still
  // wrote the stream; removed here, it goes (C24, 2026-11-11)
  assert(!pdf.catalog.has(PDFName.of('Metadata')), 'the catalog still has /Metadata');
  const page = pdf.getPage(0);
  assert(!page.node.has(PDFName.of('Metadata')), 'the page still has /Metadata');
  const img = pdf.context.lookup(page.node.Resources().lookup(PDFName.of('XObject')).get(PDFName.of('Im0')));
  assert(!img.dict.has(PDFName.of('Metadata')), 'the image still has /Metadata');
  const mc0 = page.node.Resources().lookup(PDFName.of('Properties')).lookup(PDFName.of('MC0'));
  assert(!mc0.has(PDFName.of('Metadata')), 'the marked-content properties still have /Metadata');
});

await test('Light (stripXmp off): the input comes back as it is', async () => {
  const input = await build({ objectXmp: true });
  const out = await _encodeRawImages(input, false);
  assert(out.result === input && out.xmp === 0, 'the file was changed on Light');
});

await test('only a small catalog XMP: no parse, the input comes back as it is', async () => {
  const input = await build({ objectXmp: false, catalogXmpBytes: 4000 });
  assert(!_mayHaveObjectXmp(new Uint8Array(input)), 'the scan saw object XMP where there is none');
  const out = await _encodeRawImages(input, true);
  assert(out.result === input && out.xmp === 0, 'the file was changed');
});

await test('the scan sees XMP on objects', async () => {
  assert(_mayHaveObjectXmp(new Uint8Array(await build({ objectXmp: true }))), 'missed');
});

await test('marked-content XMP whose keys sit in compressed object streams is seen and removed (C24, USGS InDesign files)', async () => {
  const input = await build({ objectXmp: true, mc0Only: true, catalogXmpBytes: 4000, objectStreams: true });
  // the old scan looked for "/Metadata n 0 R" in plain text — inside object streams it saw none
  assert(!/\/Metadata\s+\d+\s+\d+\s+R/.test(Buffer.from(input).toString('latin1')), 'the fixture must hide its references');
  assert(_mayHaveObjectXmp(new Uint8Array(input)), 'missed');
  const out = await _encodeRawImages(input.slice(0), true);
  assert(out.xmp === 2 && out.result.byteLength < input.byteLength - 190000, `removed ${out.xmp}, ${input.byteLength} → ${out.result.byteLength}`);
});

await test('one big catalog XMP alone (≥ 64 KB): removed with its stream on Standard/Maximum', async () => {
  const input = await build({ objectXmp: false, catalogXmpBytes: 200000 });
  assert(_mayHaveObjectXmp(new Uint8Array(input)), 'missed');
  const out = await _encodeRawImages(input.slice(0), true);
  assert(out.xmp === 1 && out.result.byteLength < input.byteLength - 190000, `removed ${out.xmp}, ${input.byteLength} → ${out.result.byteLength}`);
});

// ── Flate L for CMYK images (criteria v0.2, owner 2026-11-05) ─────────────
// A CMYK Flate image deflated again — the same decoded samples, fewer bytes —
// on Standard/Maximum, never on Light or a signed file (T12).
console.log('\n🗜️  compressPrepWorker — CMYK Flate images, lossless:');

const W = 300, H = 200;
function cmykSamples() {                     // smooth photo-like CMYK, deterministic
  const a = new Uint8Array(W * H * 4);
  let r = 7;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    r = (r * 1103515245 + 12345) & 0x7fffffff;
    const i = (y * W + x) * 4, n = r % 7;
    a[i] = 128 + 100 * Math.sin(x / 40) + n; a[i + 1] = 100 + 80 * Math.cos(y / 30) + n;
    a[i + 2] = 90 + 60 * Math.sin((x + y) / 50) + n; a[i + 3] = 20 + n;
  }
  return a;
}
const pngUp = (a, rowLen) => {               // PNG "Up" predictor rows, as a writer stores them
  const out = new Uint8Array((rowLen + 1) * H);
  for (let y = 0; y < H; y++) {
    out[y * (rowLen + 1)] = 2;
    for (let x = 0; x < rowLen; x++) out[y * (rowLen + 1) + 1 + x] = (a[y * rowLen + x] - (y ? a[(y - 1) * rowLen + x] : 0)) & 255;
  }
  return out;
};

// one CMYK image (stored at zlib level 1, as some writers do), used twice on a page
async function cmykPdf({ data = deflateSync(cmykSamples(), { level: 1 }), extra = {}, cs = 'DeviceCMYK' } = {}) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([400, 400]);
  const dict = pdf.context.obj({ Type: 'XObject', Subtype: 'Image', Width: W, Height: H, ColorSpace: cs, BitsPerComponent: 8, Filter: 'FlateDecode', Decode: [1, 0, 1, 0, 1, 0, 1, 0], ...extra });
  const img = pdf.context.register(PDFRawStream.of(dict, data));
  page.node.set(PDFName.of('Resources'), pdf.context.obj({ XObject: { Im0: img, Im1: img } }));
  return (await pdf.save({ useObjectStreams: false })).buffer;
}
const imageOf = async buf => {
  const pdf = await PDFDocument.load(buf);
  const xo = pdf.getPage(0).node.Resources().lookup(PDFName.of('XObject'));
  return { pdf, ref0: xo.get(PDFName.of('Im0')), ref1: xo.get(PDFName.of('Im1')), img: pdf.context.lookup(xo.get(PDFName.of('Im0'))) };
};

await test('a CMYK Flate image: fewer bytes, the same samples, the dictionary as it was, still one shared object', async () => {
  const input = await cmykPdf();
  const before = (await imageOf(input)).img;
  const out = await _encodeRawImages(input.slice(0), true, true);
  assert(out.cmyk === 1, `repacked ${out.cmyk}, expected 1`);
  const { img, ref0, ref1 } = await imageOf(out.result);
  assert(img.contents.length < before.contents.length, `${before.contents.length} → ${img.contents.length} bytes`);
  assert(Buffer.compare(inflateSync(img.contents), inflateSync(before.contents)) === 0, 'decoded samples differ');
  for (const k of ['ColorSpace', 'BitsPerComponent', 'Decode', 'Filter', 'Width', 'Height'])
    assert(String(img.dict.get(PDFName.of(k))) === String(before.dict.get(PDFName.of(k))), `/${k} changed`);
  assert(ref0 instanceof PDFRef && ref0 === ref1, 'the two uses no longer share one object');
});

await test('a PNG predictor (/DecodeParms) is kept and the stored rows stay identical', async () => {
  const rows = pngUp(cmykSamples(), W * 4);
  const input = await cmykPdf({ data: deflateSync(rows, { level: 1 }), extra: { DecodeParms: { Predictor: 15, Colors: 4, Columns: W, BitsPerComponent: 8 } } });
  const out = await _encodeRawImages(input.slice(0), true, true);
  assert(out.cmyk === 1, `repacked ${out.cmyk}`);
  const { img } = await imageOf(out.result);
  assert(String(img.dict.get(PDFName.of('DecodeParms'))).includes('/Predictor 15'), 'DecodeParms lost');
  assert(Buffer.compare(inflateSync(img.contents), Buffer.from(rows)) === 0, 'stored rows differ');
});

await test('Light, or a signed file (cmykFlate off): the input comes back as it is', async () => {
  const input = await cmykPdf();
  const out = await _encodeRawImages(input, true, false);
  assert(out.result === input && out.cmyk === 0, 'the file was changed');
});

await test('a damaged stream (cut short) is left byte for byte', async () => {
  const good = deflateSync(cmykSamples(), { level: 1 });
  const input = await cmykPdf({ data: good.subarray(0, Math.floor(good.length * 0.6)) });
  const out = await _encodeRawImages(input, true, true);
  assert(out.cmyk === 0, 'a cut stream was repacked — its missing rows would be baked in as "the image"');
});

await test('a whole stream one row short of /Width × /Height is left as it is', async () => {
  // inflates without an error, so only the length check stands between it and a repack
  const input = await cmykPdf({ data: deflateSync(cmykSamples().subarray(0, W * (H - 1) * 4), { level: 1 }) });
  const out = await _encodeRawImages(input, true, true);
  assert(out.cmyk === 0, 'repacked a stream whose length doesn\'t match the image');
});

await test('not CMYK, or CMYK with a soft mask: not touched', async () => {
  for (const [label, opts] of [
    ['DeviceRGB', { cs: 'DeviceRGB', data: deflateSync(cmykSamples().subarray(0, W * H * 3), { level: 1 }) }],
    ['SMask', { extra: { SMask: PDFName.of('None') } }],
  ]) {
    const input = await cmykPdf(opts);
    const out = await _encodeRawImages(input, true, true);
    assert(out.cmyk === 0, `${label} repacked`);
  }
});

await test('two images, same samples, different /Decode: never left with the same bytes', async () => {
  // handleCompress merges images by their stream bytes alone (worker.js _deduplicateImages):
  // re-deflating both to identical bytes would hand one the other's /Decode — an inverted picture
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([400, 400]);
  const mk = (level, decode) => pdf.context.register(PDFRawStream.of(pdf.context.obj({ Type: 'XObject', Subtype: 'Image', Width: W, Height: H, ColorSpace: 'DeviceCMYK', BitsPerComponent: 8, Filter: 'FlateDecode', Decode: decode }), deflateSync(cmykSamples(), { level })));
  const a = mk(1, [0, 1, 0, 1, 0, 1, 0, 1]), b = mk(2, [1, 0, 1, 0, 1, 0, 1, 0]);
  page.node.set(PDFName.of('Resources'), pdf.context.obj({ XObject: { Im0: a, Im1: b } }));
  const out = await _encodeRawImages((await pdf.save({ useObjectStreams: false })).buffer, true, true);
  const doc = await PDFDocument.load(out.result);
  const xo = doc.getPage(0).node.Resources().lookup(PDFName.of('XObject'));
  const ca = doc.context.lookup(xo.get(PDFName.of('Im0'))).contents, cb = doc.context.lookup(xo.get(PDFName.of('Im1'))).contents;
  assert(Buffer.compare(Buffer.from(ca), Buffer.from(cb)) !== 0, 'the two streams now have identical bytes');
  assert(out.cmyk === 1, `repacked ${out.cmyk}: one may go, the second would collide`);
});

await test('already as small as the encoder makes it: not touched', async () => {
  // stored by the very encoder the pass uses (pdf-lib's deflate), so nothing can be gained —
  // not by Node's zlib at level 9: its output differs between Node versions (on CI's Node 20
  // pdf-lib's level 6 came out smaller, a valid repack, and this test failed on it, 2026-11-05)
  const input = await cmykPdf({ data: (await PDFDocument.create()).context.flateStream(cmykSamples()).contents });
  const out = await _encodeRawImages(input, true, true);
  assert(out.cmyk === 0, 'repacked to no gain');
});

// C38 (2026-11-25): the worker removes /PieceInfo and the like after this
// pass, and pdf-lib writes every object it holds — a Maximum output kept
// 31 of 32 MB nothing referenced (Illustrator private data). _afterWorker
// runs on the worker's result.
console.log('\n_afterWorker (after the worker):');
async function withOrphan(kb) {
  const pdf = await PDFDocument.create();
  pdf.addPage([200, 200]).drawText('kept', { x: 20, y: 100, size: 20 });
  if (kb) pdf.context.register(PDFRawStream.of(pdf.context.obj({}), new Uint8Array(kb * 1024).fill(7)));
  return (await pdf.save({ useObjectStreams: true, addDefaultPage: false })).buffer;
}
await test('an orphaned 300 KB stream is gone; the page and its text stay', async () => {
  const before = await withOrphan(300);
  const out = await _afterWorker(before.slice(0));
  assert(out.dropped === 1, `dropped ${out.dropped}`);
  assert(out.result.byteLength < before.byteLength - 300 * 1024, `${before.byteLength} → ${out.result.byteLength}`);
  const doc = await PDFDocument.load(out.result);
  assert(doc.getPageCount() === 1, 'page count');
  assert(doc.getPage(0).node.Contents(), 'page content kept');
});
await test('nothing orphaned: the very same bytes, no re-save', async () => {
  const before = await withOrphan(0);
  const out = await _afterWorker(before);
  assert(out.dropped === 0, `dropped ${out.dropped}`);
  assert(out.result === before, 'same buffer');
});
await test('not a PDF: the same bytes back, no throw', async () => {
  const junk = new Uint8Array([1, 2, 3]).buffer;
  const out = await _afterWorker(junk);
  assert(out.result === junk && out.dropped === 0, 'unchanged');
});

await test('one pass: a dict across a 1 MB chunk edge is seen, and each key is answered as if asked alone', async () => {
  const edge = (1 << 20) - 3;   // "/Image" starts 3 bytes before the first chunk ends
  const head = '%PDF-1.7\n1 0 obj\n<< /Type /XObject /Subtype';
  const pad = ' '.repeat(edge - head.length);
  const tail = '/Image /Width 800 /Height 600 /BitsPerComponent 8 /ColorSpace /DeviceCMYK /Length 4 >>\nstream\nabcd\nendstream\nendobj\n%%EOF\n';
  const bytes = new Uint8Array(Buffer.from(head + pad + ' ' + tail, 'latin1'));
  const all = _scanBytes(bytes, { rawImage: true, bigImage: true, cmyk: true, jpx: true, dimRefs: true, bitonal: true });
  assert(all.rawImage && all.bigImage && all.cmyk, `missed at the edge: ${JSON.stringify(all)}`);
  assert(!all.jpx && !all.dimRefs && !all.bitonal, `false yes: ${JSON.stringify(all)}`);
  for (const k of Object.keys(all)) assert(_scanBytes(bytes, { [k]: true })[k] === all[k], `${k} differs when asked alone`);
  assert(!('cmyk' in _scanBytes(bytes, { rawImage: true })), 'a key not asked is not answered');
});

console.log(`\n${'─'.repeat(50)}`);
console.log(`Tests: ${passed + failed} | ✓ ${passed} | ${failed} failed`);
if (failed > 0) process.exit(1);
