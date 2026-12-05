// tests/cmykD.test.js — js/cmykD.js (Compress mode D300 for print images), in Node.
//
// The real chain: pdf-lib from node_modules, pdf.js's image decoders (the
// devDependency the vendored copy must equal — check_vendor_sync.py), and the
// site's own qpdf WASM (js/vendor/qpdf/lib). Checks:
//   - the row-band downsample gives the same bytes as the whole-image
//     version the research prototype measured (chain.mjs);
//   - placements: the largest drawing decides, forms' /Matrix is followed;
//   - an image also used outside the page content (a pattern) is left alone;
//   - a 600-ppi CMYK photo becomes a 300-ppi DeviceCMYK JPEG, close to the source;
//   - pure-K text stays free of C/M/Y; pure K against colour → the guard keeps
//     the original; an image over the device limit is left alone;
//   - JPEG 2000 (class JPX): RGB / grey / ICCBased become JPEG at the mode's
//     dpi under the same colour space; CMYK JPX and /Decode are left alone;
//   - Standard/Maximum/Light/signed options (processor.js _cmykDOptions);
//   - 1-bit scans (C36): CCITT G4 / Flate / image masks above the target → the
//     target, still 1 bit, the area average cut half-way; at the target or a G4
//     variant UTIF.js doesn't read → left alone; the target never below 200 dpi;
//   - text scans to black and white on a size target's strongest steps (C37):
//     ink kept, a coloured stamp keeps its colour (/Indexed), a page with a
//     picture, under 200 dpi or without the option → left alone; the passes
//     of one run reuse the work (cacheKey).
//
// Run: node tests/cmykD.test.js

import { readFileSync, writeFileSync, mkdtempSync } from 'fs';
import { dirname, join } from 'path';
import { tmpdir } from 'os';
import { fileURLToPath, pathToFileURL } from 'url';
import { createRequire } from 'module';
import { runInNewContext } from 'vm';
import { deflateSync } from 'zlib';
import * as PDFLib from 'pdf-lib';

const { PDFDocument, PDFName, PDFRawStream } = PDFLib;
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
globalThis.PDFLib = PDFLib;
globalThis.self = globalThis;

// the site's qpdf: its factory is a CommonJS module; this package is ESM, so a .cjs copy
const tmp = mkdtempSync(join(tmpdir(), 'cmykd-'));
writeFileSync(join(tmp, 'qpdf.cjs'), readFileSync(join(ROOT, 'js/vendor/qpdf/lib/qpdf.js')));
globalThis.Module = createRequire(import.meta.url)(join(tmp, 'qpdf.cjs'));
globalThis.importScripts = () => {};
// UTIF.js (the G4 decoder) as a worker gets it: on self
{ const sandbox = { self: { pako: {} } }; runInNewContext(readFileSync(join(ROOT, 'js/vendor/UTIF.js'), 'utf8'), sandbox); globalThis.UTIF = sandbox.self.UTIF; }
const URLS = {
  decoders: pathToFileURL(join(ROOT, 'node_modules/pdfjs-dist/legacy/image_decoders/pdf.image_decoders.mjs')).href,
  qpdfJs: '', qpdfWasm: join(ROOT, 'js/vendor/qpdf/lib/qpdf.wasm'),
};

// the file is one function scope (see its header); the test reads its inner functions
const src = readFileSync(join(ROOT, 'js/cmykD.js'), 'utf8').replace(/^\(\(\) => \{$/m, '').replace(/^\}\)\(\);\s*$/m, '');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const D = await new AsyncFunction(src + '\nreturn { cmykD, _cmykdDownsample, _cmykdPlacements, _cmykdUsedElsewhere, _cmykdLutRgb, _cmykdEncodeJob };')();
// the Screen & email table, loaded as the prep worker loads it
runInNewContext(readFileSync(join(ROOT, 'js/cmykRgbLut.js'), 'utf8'), { self: globalThis, atob, Uint8Array });
const LUT = globalThis.cmykRgbLut;

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.stack || e.message}`); failed++; }
}
const assert = (c, m) => { if (!c) throw new Error(m); };

// The prototype's whole-image downsample (chain.mjs), kept here as the reference.
function referenceDownsample(src, w, h, nc, nw, nh) {
  const sx = w / nw, sy = h / nh;
  const tmpRows = new Float32Array(nw * h * nc);
  for (let x = 0; x < nw; x++) {
    const x0 = x * sx, x1 = x0 + sx;
    for (let xs = Math.floor(x0); xs < Math.min(w, Math.ceil(x1)); xs++) {
      const wt = (Math.min(x1, xs + 1) - Math.max(x0, xs)) / sx;
      for (let y = 0; y < h; y++) {
        const si = (y * w + xs) * nc, di = (y * nw + x) * nc;
        for (let c = 0; c < nc; c++) tmpRows[di + c] += src[si + c] * wt;
      }
    }
  }
  const out = new Uint8Array(nw * nh * nc), acc = new Float32Array(nw * nc);
  for (let y = 0; y < nh; y++) {
    acc.fill(0);
    const y0 = y * sy, y1 = y0 + sy;
    for (let ys = Math.floor(y0); ys < Math.min(h, Math.ceil(y1)); ys++) {
      const wt = (Math.min(y1, ys + 1) - Math.max(y0, ys)) / sy;
      for (let i = 0; i < nw * nc; i++) acc[i] += tmpRows[ys * nw * nc + i] * wt;
    }
    for (let i = 0; i < nw * nc; i++) out[y * nw * nc + i] = Math.min(255, Math.max(0, Math.round(acc[i])));
  }
  return out;
}

// A photo-like CMYK field (noisy, so JPEG beats Flate); with pureK, a pure-K
// block in one corner, right against the colour.
function photo(w, h, pureK = false) {
  const a = new Uint8Array(w * h * 4);
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    if (pureK && x < w / 4 && y < h / 4) { a[i + 3] = 220; continue; }
    for (let c = 0; c < 4; c++) a[i + c] = Math.max(0, Math.min(255, 110 + 80 * Math.sin((x * (c + 1)) / 37 + (y * (4 - c)) / 53) + (rnd() - 0.5) * 30));
  }
  return a;
}

// Pure-K "text" (noisy strokes) on white: C, M and Y are 0 everywhere.
function kText(w, h) {
  const a = new Uint8Array(w * h * 4);
  let seed = 11;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if ((x % 9 < 3 || y % 13 < 2) && rnd() > 0.2) a[(y * w + x) * 4 + 3] = 150 + Math.floor(rnd() * 105);
  return a;
}

async function onePage(w, h, samples, ops) {
  const pdf = await PDFDocument.create();
  const img = cmykImage(pdf, w, h, samples);
  const page = pdf.addPage([600, 800]);
  page.node.set(PDFName.of('Resources'), pdf.context.obj({ XObject: { Im0: img } }));
  page.node.set(PDFName.of('Contents'), content(pdf, ops));
  return { pdf, img };
}

function cmykImage(pdf, w, h, samples) {
  const s = PDFRawStream.of(pdf.context.obj({ Type: 'XObject', Subtype: 'Image', Width: w, Height: h, ColorSpace: 'DeviceCMYK', BitsPerComponent: 8, Filter: 'FlateDecode' }), deflateSync(samples));
  return pdf.context.register(s);
}

const content = (pdf, ops) => pdf.context.register(PDFRawStream.of(pdf.context.obj({}), new TextEncoder().encode(ops)));

console.log('\nCompress — D300 (js/cmykD.js)');

await test('row-band downsample = the prototype\'s whole-image downsample, byte for byte', () => {
  for (const [w, h, nw, nh] of [[97, 61, 48, 30], [600, 400, 300, 200], [301, 299, 100, 99], [50, 7, 17, 3]]) {
    const a = new Uint8Array(w * h * 4).map((_, i) => (i * 2654435761) >>> 24);
    const x = D._cmykdDownsample(a, w, h, 4, nw, nh), y = referenceDownsample(a, w, h, 4, nw, nh);
    assert(x.length === y.length && x.every((v, i) => v === y[i]), `${w}×${h}→${nw}×${nh} differs`);
  }
});

await test('placements: the largest drawing decides; a form\'s /Matrix is followed', async () => {
  const pdf = await PDFDocument.create();
  const img = cmykImage(pdf, 64, 64, photo(64, 64));
  const form = pdf.context.register(PDFRawStream.of(pdf.context.obj({ Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1], Matrix: [2, 0, 0, 2, 0, 0], Resources: { XObject: { Im0: img } } }), new TextEncoder().encode('/Im0 Do')));
  const page = pdf.addPage([600, 800]);
  page.node.set(PDFName.of('Resources'), pdf.context.obj({ XObject: { Im0: img, Fm0: form } }));
  page.node.set(PDFName.of('Contents'), content(pdf, 'q 72 0 0 36 10 10 cm /Im0 Do Q q 72 0 0 72 0 0 cm /Fm0 Do Q'));
  const { minInch } = await D._cmykdPlacements(pdf);
  const p = minInch.get(img.tag);
  assert(p && Math.abs(p.inchX - 2) < 1e-9 && Math.abs(p.inchY - 2) < 1e-9, JSON.stringify(p));
});

await test('placements: numbers, names and operators read from the bytes as before; strings, comments and inline images skipped', async () => {
  const pdf = await PDFDocument.create();
  const img = cmykImage(pdf, 64, 64, photo(64, 64));
  const page = pdf.addPage([600, 800]);
  page.node.set(PDFName.of('Resources'), pdf.context.obj({ XObject: { Im0: img } }));
  // ".5" and "5." are numbers; "1e5" is not (that cm is skipped); "cm" and "Do" inside a
  // string, a comment or inline image data are not operators
  page.node.set(PDFName.of('Contents'), content(pdf, [
    'q (1 0 0 1 0 0 cm /Im0 Do) Tj 1e5 0 0 1 0 0 cm % 9 0 0 9 0 0 cm /Im0 Do',
    'BI /W 1 /H 1 /BPC 8 /CS /G ID 1 0 0 1 cm /Im0 Do EI',
    '144. 0 0 .5 0 0 cm /Im0 Do Q',
  ].join('\n')));
  const p = (await D._cmykdPlacements(pdf)).minInch.get(img.tag);
  assert(p && Math.abs(p.inchX - 2) < 1e-9 && Math.abs(p.inchY - 0.5 / 72) < 1e-9, JSON.stringify(p));
});

await test('placements: a page-by-page callback for the progress bar', async () => {
  const pdf = await PDFDocument.create();
  for (let i = 0; i < 3; i++) pdf.addPage([600, 800]);
  const seen = [];
  await D._cmykdPlacements(pdf, (n, total) => seen.push(`${n}/${total}`));
  assert(seen.join() === '1/3,2/3,3/3', seen.join());
});

await test('placements: page content the browser\'s zlib refuses (a wrong checksum) is read by pdf-lib, as before', async () => {
  const pdf = await PDFDocument.create();
  const img = cmykImage(pdf, 64, 64, photo(64, 64));
  const page = pdf.addPage([600, 800]);
  page.node.set(PDFName.of('Resources'), pdf.context.obj({ XObject: { Im0: img } }));
  const ops = deflateSync(new TextEncoder().encode('q 144 0 0 72 0 0 cm /Im0 Do Q'));
  // the Adler-32 at the end made wrong: zlib checks it (Node 20 and 26, Chromium), pdf-lib does not.
  // (Bytes after the end don't do: Node 20 takes them — and gives pdf-lib's bytes.)
  const bad = Uint8Array.from(ops); bad[bad.length - 1] ^= 0xff;
  page.node.set(PDFName.of('Contents'), pdf.context.register(PDFRawStream.of(pdf.context.obj({ Filter: 'FlateDecode' }), bad)));
  let refused = false;
  try { await new Response(new Blob([bad]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer(); } catch { refused = true; }
  assert(refused, 'the native inflate took it: this test no longer tests the fallback');
  const p = (await D._cmykdPlacements(pdf)).minInch.get(img.tag);
  assert(p && Math.abs(p.inchX - 2) < 1e-9 && Math.abs(p.inchY - 1) < 1e-9, JSON.stringify(p));
});

await test('an image also used in a pattern is left alone', async () => {
  const pdf = await PDFDocument.create();
  const img = cmykImage(pdf, 64, 64, photo(64, 64));
  const pattern = pdf.context.register(PDFRawStream.of(pdf.context.obj({ Type: 'Pattern', PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 10, 10], XStep: 10, YStep: 10, Resources: { XObject: { P0: img } } }), new TextEncoder().encode('q 10 0 0 10 0 0 cm /P0 Do Q')));
  const page = pdf.addPage([600, 800]);
  page.node.set(PDFName.of('Resources'), pdf.context.obj({ XObject: { Im0: img }, Pattern: { Pa0: pattern } }));
  page.node.set(PDFName.of('Contents'), content(pdf, 'q 72 0 0 72 0 0 cm /Im0 Do Q'));
  const { xobjectDicts } = await D._cmykdPlacements(pdf);
  const out = D._cmykdUsedElsewhere(pdf, new Set([img.tag]), xobjectDicts);
  assert(out.has(img.tag), 'not flagged');
});

for (const [mode, quality] of [['Maximum', 75], ['Standard', 82]]) {
  await test(`${mode}: a 600-ppi CMYK photo → 300 ppi DeviceCMYK JPEG, close to the source`, async () => {
    const w = 600, h = 400, a = photo(w, h);
    const { pdf, img } = await onePage(w, h, a, 'q 72 0 0 48 0 0 cm /Im0 Do Q');   // 1 × 0.667 in → 600 ppi
    const r = await D.cmykD(pdf, { target: 300, quality, maxMegapixels: 64, urls: URLS });
    assert(r.replaced === 1, JSON.stringify(r));
    const o = pdf.context.lookup(img);
    const d = o.dict;
    assert(d.get(PDFName.of('Filter')).toString() === '/DCTDecode', 'filter');
    assert(d.get(PDFName.of('ColorSpace')).toString() === '/DeviceCMYK', 'colour space');
    assert(d.get(PDFName.of('Width')).asNumber() === 300 && d.get(PDFName.of('Height')).asNumber() === 200, 'size');
    const { JpegImage } = await import(URLS.decoders);
    const j = new JpegImage({ decodeTransform: null, colorTransform: -1 }); j.parse(o.contents);
    assert(j.numComponents === 4 && j.adobe, 'not an Adobe 4-channel JPEG');
    const back = j.getData({ width: 300, height: 200, forceRGB: false, isSourcePDF: true });
    const ref = referenceDownsample(a, w, h, 4, 300, 200);
    let sum = 0; for (let i = 0; i < ref.length; i++) sum += Math.abs(ref[i] - back[i]);
    assert(sum / ref.length < 4, `mean |Δ| ${(sum / ref.length).toFixed(2)}`);
  });
}

await test('pure-K text on white: re-encoded, and C, M, Y stay 0', async () => {
  const w = 600, h = 400, a = kText(w, h);
  const { pdf, img } = await onePage(w, h, a, 'q 72 0 0 48 0 0 cm /Im0 Do Q');
  const r = await D.cmykD(pdf, { target: 300, quality: 75, maxMegapixels: 64, urls: URLS });
  if (r.replaced === 0) { assert(r.skipped['not smaller'] === 1, JSON.stringify(r)); return; }   // Flate may win on line art: then it stays
  const { JpegImage } = await import(URLS.decoders);
  const j = new JpegImage({ decodeTransform: null, colorTransform: -1 }); j.parse(pdf.context.lookup(img).contents);
  const back = j.getData({ width: 300, height: 200, forceRGB: false, isSourcePDF: true });
  let cmy = 0; for (let i = 0; i < back.length; i += 4) cmy = Math.max(cmy, back[i], back[i + 1], back[i + 2]);
  assert(cmy <= 2, `C/M/Y up to ${cmy}`);
});

await test('pure K right against colour: the guard keeps the original', async () => {
  const w = 600, h = 400;
  const { pdf, img } = await onePage(w, h, photo(w, h, true), 'q 72 0 0 48 0 0 cm /Im0 Do Q');
  const before = pdf.context.lookup(img).contents;
  const r = await D.cmykD(pdf, { target: 300, quality: 75, maxMegapixels: 64, urls: URLS });
  assert(r.replaced === 0 && r.skipped['pure-K guard'] === 1, JSON.stringify(r));
  assert(pdf.context.lookup(img).contents === before, 'the image changed');
});

await test('a device limit: a larger image is left alone', async () => {
  const { pdf } = await onePage(600, 400, photo(600, 400), 'q 72 0 0 48 0 0 cm /Im0 Do Q');
  const r = await D.cmykD(pdf, { target: 300, quality: 75, maxMegapixels: 0.2, urls: URLS });
  assert(r.replaced === 0 && r.skipped['too large for this device'] === 1, JSON.stringify(r));
});

await test('options: Light and signed files never; manual dpi never below 300; manual quality only from 75', () => {
  const p = readFileSync(join(ROOT, 'js/processor.js'), 'utf8');
  const body = p.slice(p.indexOf('function _cmykDOptions'), p.indexOf('function _compressPrep('));
  const isLargeDevice = () => false, imageLanes = () => 1;
  const f = new Function('isLargeDevice', 'imageLanes', body + '\nreturn _cmykDOptions;')(isLargeDevice, imageLanes);
  assert(f('low', {}) === null && f('medium', { _signed: true }) === null, 'Light/signed');
  assert(JSON.stringify(f('medium', {}, {})) === JSON.stringify({ target: 300, quality: 82, maxMegapixels: 16, lanes: 1, rgb: { target: 150, quality: 82, maxMegapixels: 4 }, bitonal: { target: 300, maxMegapixels: 64 } }), 'Standard');
  assert(JSON.stringify(f('high', {}, { targetDpi: 96, quality: 0.72 })) === JSON.stringify({ target: 300, quality: 75, maxMegapixels: 16, lanes: 1, rgb: { target: 96, quality: 72, maxMegapixels: 4 }, bitonal: { target: 200, maxMegapixels: 64 } }), 'Maximum defaults');
  // 1-bit: the chosen resolution, never below 200; "Original" keeps them
  assert(f('medium', {}, { targetDpi: 300, quality: 0.85 }).bitonal.target === 300 && f('medium', {}, { targetDpi: 72, quality: 0.3 }).bitonal.target === 200, '1-bit floor');
  assert(f('medium', {}, { targetDpi: null, quality: 0.9 }).bitonal.target === null && f('high', {}, { targetDpi: 400 }).bitonal.target === 400, '1-bit manual');
  // text scans to black and white: only a size target's steps that say so
  assert(f('medium', {}, { targetDpi: 72, quality: 0.3, scanDpi: 200 }).scan.dpi === 200 && !('scan' in f('medium', {}, { targetDpi: 72, quality: 0.3 })), 'scan');
  // JPX follows the chosen resolution and quality, as worker.js does for RGB; "Original" (null) keeps its pixels
  assert(f('medium', {}, { targetDpi: null, quality: 0.9 }).rgb.target === null && f('medium', {}, { targetDpi: null, quality: 0.9 }).rgb.quality === 90, 'JPX manual');
  assert(f('high', {}, { targetDpi: 400, quality: 0.8 }).target === 400 && f('high', {}, { quality: 0.8 }).quality === 80, 'manual above the floor');
});

// ── JPEG 2000 ────────────────────────────────────────────────────────────────
const JPX = name => readFileSync(join(ROOT, 'tests/fixtures/jpx', name));
async function jpxPage(name, w, h, colorSpace, extra = {}) {
  const pdf = await PDFDocument.create();
  const img = pdf.context.register(PDFRawStream.of(pdf.context.obj({ Type: 'XObject', Subtype: 'Image', Width: w, Height: h, ColorSpace: colorSpace, BitsPerComponent: 8, Filter: 'JPXDecode', ...extra }), JPX(name)));
  const page = pdf.addPage([600, 800]);
  page.node.set(PDFName.of('Resources'), pdf.context.obj({ XObject: { Im0: img } }));
  page.node.set(PDFName.of('Contents'), content(pdf, 'q 288 0 0 192 0 0 cm /Im0 Do Q'));   // 4 × 2.67 in → 300 dpi
  return { pdf, img };
}
const JPX_OPTS = { target: 300, quality: 82, maxMegapixels: 64, rgb: { target: 150, quality: 82, maxMegapixels: 24 }, urls: URLS };
const dims = (pdf, img) => { const d = pdf.context.lookup(img).dict; return [d.get(PDFName.of('Width')).asNumber(), d.get(PDFName.of('Height')).asNumber(), d.get(PDFName.of('Filter')).toString()]; };

await test('JPX RGB at 300 dpi → a JPEG at 150 dpi, DeviceRGB kept, smaller', async () => {
  const { pdf, img } = await jpxPage('rgb-1200x800.jp2', 1200, 800, 'DeviceRGB');
  const r = await D.cmykD(pdf, JPX_OPTS);
  assert(r.replaced === 1 && r.jpx === 1 && r.after < r.before, JSON.stringify(r));
  assert(dims(pdf, img).join() === '600,400,/DCTDecode', dims(pdf, img).join());
  assert(pdf.context.lookup(img).dict.get(PDFName.of('ColorSpace')).toString() === '/DeviceRGB', 'colour space');
  const { JpegImage, JpxImage } = await import(URLS.decoders);
  const j = new JpegImage(); j.parse(pdf.context.lookup(img).contents);
  assert(j.numComponents === 3 && j.width === 600, 'the JPEG itself');
  // the same picture: the source, downsampled the same way, against the JPEG — the noisy
  // fixture measures ~6 of 255 here; swapped channels or a shift measure tens
  const src = D._cmykdDownsample(JpxImage.decode(new Uint8Array(JPX('rgb-1200x800.jp2')), { numComponents: 3, isIndexedColormap: false, smaskInData: false }), 1200, 800, 3, 600, 400);
  const back = j.getData({ width: 600, height: 400, forceRGB: true, isSourcePDF: true });
  let diff = 0; for (let i = 0; i < src.length; i++) diff += Math.abs(src[i] - back[i]);
  assert(diff / src.length < 12, `mean difference ${(diff / src.length).toFixed(2)} of 255`);
});

await test('JPX grey under an ICC profile (N 1): the profile stays the colour space', async () => {
  const pdf0 = await PDFDocument.create();
  const icc = pdf0.context.register(PDFRawStream.of(pdf0.context.obj({ N: 1 }), new Uint8Array(128)));
  const img = pdf0.context.register(PDFRawStream.of(pdf0.context.obj({ Type: 'XObject', Subtype: 'Image', Width: 1200, Height: 800, ColorSpace: [PDFName.of('ICCBased'), icc], BitsPerComponent: 8, Filter: 'JPXDecode' }), JPX('gray-1200x800.jp2')));
  const page = pdf0.addPage([600, 800]);
  page.node.set(PDFName.of('Resources'), pdf0.context.obj({ XObject: { Im0: img } }));
  page.node.set(PDFName.of('Contents'), content(pdf0, 'q 288 0 0 192 0 0 cm /Im0 Do Q'));
  const r = await D.cmykD(pdf0, JPX_OPTS);
  assert(r.jpx === 1, JSON.stringify(r));
  const cs = pdf0.context.lookup(img).dict.get(PDFName.of('ColorSpace'));
  assert(cs.get(0).toString() === '/ICCBased' && cs.get(1).tag === icc.tag && dims(pdf0, img).join() === '600,400,/DCTDecode', cs.toString());
});

await test('JPX: "Original" resolution re-encodes at full size; an identity /Decode is as none; another /Decode, CMYK JPX or no jpx option leave it alone', async () => {
  let { pdf, img } = await jpxPage('rgb-1200x800.jp2', 1200, 800, 'DeviceRGB');
  let r = await D.cmykD(pdf, { ...JPX_OPTS, rgb: { target: null, quality: 82, maxMegapixels: 24 } });
  assert(r.jpx === 1 && dims(pdf, img).join() === '1200,800,/DCTDecode', JSON.stringify(r));
  ({ pdf, img } = await jpxPage('rgb-1200x800.jp2', 1200, 800, 'DeviceRGB', { Decode: [1, 0, 1, 0, 1, 0] }));
  r = await D.cmykD(pdf, JPX_OPTS);
  assert(r.replaced === 0 && r.skipped['JPX: /Decode or /SMaskInData'] === 1, JSON.stringify(r));
  ({ pdf, img } = await jpxPage('rgb-1200x800.jp2', 1200, 800, 'DeviceRGB', { Decode: [0, 1, 0, 1, 0, 1] }));   // the identity: as none
  r = await D.cmykD(pdf, JPX_OPTS);
  assert(r.jpx === 1 && !pdf.context.lookup(img).dict.has(PDFName.of('Decode')), JSON.stringify(r));
  ({ pdf, img } = await jpxPage('cmyk-600x400.jp2', 600, 400, 'DeviceCMYK'));
  r = await D.cmykD(pdf, JPX_OPTS);
  assert(r.replaced === 0 && dims(pdf, img)[2] === '/JPXDecode', JSON.stringify(r));
  ({ pdf, img } = await jpxPage('rgb-1200x800.jp2', 1200, 800, 'DeviceRGB'));   // its own device cap (0.96 MP here)
  r = await D.cmykD(pdf, { ...JPX_OPTS, rgb: { ...JPX_OPTS.rgb, maxMegapixels: 0.9 } });
  assert(r.replaced === 0 && r.skipped['too large for this device'] === 1, JSON.stringify(r));
  ({ pdf, img } = await jpxPage('rgb-1200x800.jp2', 1200, 800, 'DeviceRGB'));
  r = await D.cmykD(pdf, { ...JPX_OPTS, rgb: null });
  assert(r.replaced === 0 && dims(pdf, img)[2] === '/JPXDecode', JSON.stringify(r));
});

await test('JPX checks codestream dimensions before decoding; a soft mask with /Matte keeps its image at full size', async () => {
  let { pdf, img } = await jpxPage('rgb-1200x800.jp2', 12, 8, 'DeviceRGB');
  let r = await D.cmykD(pdf, JPX_OPTS);
  assert(r.replaced === 0 && r.skipped['JPX: codestream does not match PDF image'] === 1, JSON.stringify(r));
  assert(dims(pdf, img)[2] === '/JPXDecode', 'dictionary unchanged');

  ({ pdf, img } = await jpxPage('rgb-1200x800.jp2', 1200, 800, 'DeviceRGB'));
  const mask = pdf.context.register(PDFRawStream.of(pdf.context.obj({
    Type: 'XObject', Subtype: 'Image', Width: 1, Height: 1, ColorSpace: 'DeviceGray', BitsPerComponent: 8,
  }), new Uint8Array([255])));
  pdf.context.lookup(img).dict.set(PDFName.of('SMask'), mask);
  r = await D.cmykD(pdf, JPX_OPTS);
  // a soft mask may differ in size from its image (PDF 1.4+; readers scale it): downsampled as usual
  assert(r.jpx === 1 && dims(pdf, img).join() === '600,400,/DCTDecode', JSON.stringify(r));

  ({ pdf, img } = await jpxPage('rgb-1200x800.jp2', 1200, 800, 'DeviceRGB'));
  const matte = pdf.context.register(PDFRawStream.of(pdf.context.obj({
    Type: 'XObject', Subtype: 'Image', Width: 1200, Height: 800, ColorSpace: 'DeviceGray', BitsPerComponent: 8, Matte: [0, 0, 0],
  }), new Uint8Array(1200 * 800).fill(255)));
  pdf.context.lookup(img).dict.set(PDFName.of('SMask'), matte);
  r = await D.cmykD(pdf, JPX_OPTS);
  // /Matte: the mask must keep the image's size — re-encoded at full size, never downsampled
  assert(dims(pdf, img).join() === '1200,800,/DCTDecode' || dims(pdf, img).join() === '1200,800,/JPXDecode', JSON.stringify(r) + dims(pdf, img).join());
});

// ── C35: RGB/grey figures drawn smaller than the page ────────────────────────
const FIG = readFileSync(join(ROOT, 'tests/fixtures/placed/rgb-1200x800.jpg'));
async function figurePage({ inches = 2, extra = {}, raw = null } = {}) {
  const pdf = await PDFDocument.create();
  const dict = raw ? { Type: 'XObject', Subtype: 'Image', Width: raw.w, Height: raw.h, ColorSpace: 'DeviceGray', BitsPerComponent: 8, Filter: 'FlateDecode', ...extra }
    : { Type: 'XObject', Subtype: 'Image', Width: 1200, Height: 800, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Filter: 'DCTDecode', ...extra };
  const img = pdf.context.register(PDFRawStream.of(pdf.context.obj(dict), raw ? deflateSync(raw.samples) : FIG));
  const page = pdf.addPage([612, 792]);
  page.node.set(PDFName.of('Resources'), pdf.context.obj({ XObject: { Im0: img } }));
  const w = inches * 72, h = raw ? w * raw.h / raw.w : w * 800 / 1200;
  page.node.set(PDFName.of('Contents'), content(pdf, `q ${w} 0 0 ${h} 36 36 cm /Im0 Do Q`));
  return { pdf, img };
}
const RGB_OPTS = { target: 300, quality: 82, maxMegapixels: 64, rgb: { target: 150, quality: 82, maxMegapixels: 24 }, urls: URLS };

await test('C35: a 1200-px RGB JPEG drawn 2 in wide (600 dpi) → 300×200 at 150 dpi, DeviceRGB kept, the same picture', async () => {
  const { pdf, img } = await figurePage();
  const r = await D.cmykD(pdf, RGB_OPTS);
  assert(r.placed === 1 && r.replaced === 1 && r.after < r.before, JSON.stringify(r));
  assert(dims(pdf, img).join() === '300,200,/DCTDecode', dims(pdf, img).join());
  assert(pdf.context.lookup(img).dict.get(PDFName.of('ColorSpace')).toString() === '/DeviceRGB', 'colour space');
  const { JpegImage } = await import(URLS.decoders);
  const a = new JpegImage(); a.parse(new Uint8Array(FIG));
  const src = D._cmykdDownsample(a.getData({ width: 1200, height: 800, forceRGB: true, isSourcePDF: true }), 1200, 800, 3, 300, 200);
  const b = new JpegImage(); b.parse(pdf.context.lookup(img).contents);
  const back = b.getData({ width: 300, height: 200, forceRGB: true, isSourcePDF: true });
  // the noisy fixture measures ~6.7 of 255 here with no bias per channel (≤ 0.2); swapped R/B measure ~50
  let diff = 0; for (let i = 0; i < src.length; i++) diff += Math.abs(src[i] - back[i]);
  assert(diff / src.length < 12, `mean difference ${(diff / src.length).toFixed(2)} of 255`);
});

await test('C35: the same image drawn 8 in wide (150 dpi) is left to worker.js, not decoded; no rgb option → untouched', async () => {
  let { pdf, img } = await figurePage({ inches: 8 });
  let r = await D.cmykD(pdf, RGB_OPTS);
  assert(r.replaced === 0 && r.skipped['placed: at or below the target'] === 1 && dims(pdf, img)[0] === 1200, JSON.stringify(r));
  ({ pdf, img } = await figurePage());
  r = await D.cmykD(pdf, { ...RGB_OPTS, rgb: { ...RGB_OPTS.rgb, target: null } });   // "Original" resolution
  assert(r.replaced === 0 && dims(pdf, img)[0] === 1200, JSON.stringify(r));
});

await test('C35: a grey Flate image drawn small → downsampled; an inverted /Decode or an image mask → left alone', async () => {
  const gw = 900, gh = 600, samples = new Uint8Array(gw * gh).map((_, i) => 128 + 100 * Math.sin((i % gw) / 23) * Math.cos(Math.floor(i / gw) / 31));
  let { pdf, img } = await figurePage({ inches: 1.5, raw: { w: gw, h: gh, samples } });   // 600 dpi
  let r = await D.cmykD(pdf, RGB_OPTS);
  assert(r.placed === 1 && dims(pdf, img).join() === '225,150,/DCTDecode', JSON.stringify(r) + dims(pdf, img).join());
  ({ pdf, img } = await figurePage({ extra: { Decode: [1, 0, 1, 0, 1, 0] } }));
  r = await D.cmykD(pdf, RGB_OPTS);
  assert(r.replaced === 0 && dims(pdf, img)[2] === '/DCTDecode' && dims(pdf, img)[0] === 1200, JSON.stringify(r));
  ({ pdf, img } = await figurePage({ extra: { Mask: [0, 10, 0, 10, 0, 10] } }));
  r = await D.cmykD(pdf, RGB_OPTS);
  assert(r.replaced === 0 && dims(pdf, img)[0] === 1200, JSON.stringify(r));
});

await test('target-size prep leaves page-sized RGB JPEGs to the browser encoder', async () => {
  const options = {
    ...RGB_OPTS, rgb: {...RGB_OPTS.rgb, target: 200, preferNativeScans: true},
  };
  const { pdf, img } = await figurePage({ inches: 3 });
  pdf.getPage(0).setSize(216, 144);
  const result = await D.cmykD(pdf, options);
  assert(result.deferred === 1 && result.replaced === 0, JSON.stringify(result));
  assert(dims(pdf, img).join() === '1200,800,/DCTDecode', dims(pdf, img).join());

  const profile = pdf.context.register(PDFRawStream.of(pdf.context.obj({ N: 3 }), new Uint8Array()));
  const colour = pdf.context.register(pdf.context.obj(['ICCBased', profile]));
  pdf.context.lookup(img).dict.set(PDFName.of('ColorSpace'), colour);
  const icc = await D.cmykD(pdf, options);
  assert(icc.deferred === 1 && pdf.context.lookup(img).dict.get(PDFName.of('ColorSpace')) === colour,
    JSON.stringify(icc));

  const figure = await figurePage();
  const placed = await D.cmykD(figure.pdf, options);
  assert(placed.placed === 1 && !placed.deferred, JSON.stringify(placed));
});

// ── 1-bit scans (C36) ────────────────────────────────────────────────────────
// The fixture's black pixels, by formula (tests/fixtures/ccitt/pattern-1200x800.g4
// is this pattern as CCITT G4 — MuPDF decodes it to exactly these pixels):
// strokes 1–3 px wide, as a scan's text.
const G4 = readFileSync(join(ROOT, 'tests/fixtures/ccitt/pattern-1200x800.g4'));
const patternBlack = (x, y) => (((Math.floor(x / 7) + Math.floor(y / 11)) % 5 === 0) && (y % 40 < 28)) || ((x % 97 < 2) && (y % 61 < 50)) || ((y % 53 === 0) && (x % 3 !== 0));
// The PDF samples (1 = white unless /Decode says otherwise), area-averaged to nw × nh and cut half-way
function expectedBits(w, h, nw, nh, black = patternBlack) {
  const grey = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) grey[y * w + x] = black(x, y) ? 0 : 255;
  const avg = D._cmykdDownsample(grey, w, h, 1, nw, nh), bpl = Math.ceil(nw / 8), out = new Uint8Array(bpl * nh);
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) if (avg[y * nw + x] >= 128) out[y * bpl + (x >> 3)] |= 0x80 >> (x & 7);
  return out;
}
function packed(w, h, black = patternBlack) {   // 1-bit DeviceGray samples, 1 = white
  const bpl = Math.ceil(w / 8), out = new Uint8Array(bpl * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (!black(x, y)) out[y * bpl + (x >> 3)] |= 0x80 >> (x & 7);
  return out;
}
async function bitonalPage(dict, bytes, ops = 'q 144 0 0 96 0 0 cm /Im0 Do Q') {   // 1200×800 drawn 2 × 1.33 in → 600 dpi
  const pdf = await PDFDocument.create();
  const img = pdf.context.register(PDFRawStream.of(pdf.context.obj({ Type: 'XObject', Subtype: 'Image', Width: 1200, Height: 800, ...dict }), bytes));
  const page = pdf.addPage([600, 800]);
  page.node.set(PDFName.of('Resources'), pdf.context.obj({ XObject: { Im0: img } }));
  page.node.set(PDFName.of('Contents'), content(pdf, ops));
  return { pdf, img };
}
const BITONAL_OPTS = { target: 300, quality: 82, maxMegapixels: 16, rgb: null, bitonal: { target: 300, maxMegapixels: 64 }, urls: URLS };
const samplesOf = (pdf, img) => PDFLib.decodePDFRawStream(pdf.context.lookup(img)).decode();
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

await test('1-bit: a 600 dpi CCITT G4 scan → 300 dpi, still 1-bit DeviceGray, the area average cut half-way', async () => {
  const { pdf, img } = await bitonalPage({ ColorSpace: 'DeviceGray', BitsPerComponent: 1, Filter: 'CCITTFaxDecode', DecodeParms: { K: -1, Columns: 1200 } }, G4);
  const r = await D.cmykD(pdf, BITONAL_OPTS);
  assert(r.replaced === 1 && r.bitonal === 1 && r.after < r.before, JSON.stringify(r));
  const d = pdf.context.lookup(img).dict;
  assert(dims(pdf, img).join() === '600,400,/FlateDecode', dims(pdf, img).join());
  assert(d.get(PDFName.of('BitsPerComponent')).asNumber() === 1 && d.get(PDFName.of('ColorSpace')).toString() === '/DeviceGray' && !d.has(PDFName.of('DecodeParms')), 'dictionary');
  assert(same(samplesOf(pdf, img), expectedBits(1200, 800, 600, 400)), 'samples differ from the area average of the source');
});

await test('1-bit: /BlackIs1 true reads the same codes the other way round', async () => {
  const { pdf, img } = await bitonalPage({ ColorSpace: 'DeviceGray', BitsPerComponent: 1, Filter: 'CCITTFaxDecode', DecodeParms: { K: -1, Columns: 1200, BlackIs1: true } }, G4);
  const r = await D.cmykD(pdf, BITONAL_OPTS);
  assert(r.bitonal === 1, JSON.stringify(r));
  assert(same(samplesOf(pdf, img), expectedBits(1200, 800, 600, 400, (x, y) => !patternBlack(x, y))), 'samples');
});

await test('1-bit: an image mask (Flate) stays an image mask, its /Decode kept', async () => {
  const { pdf, img } = await bitonalPage({ ImageMask: true, Decode: [1, 0], Filter: 'FlateDecode' }, deflateSync(packed(1200, 800)));
  const r = await D.cmykD(pdf, BITONAL_OPTS);
  assert(r.bitonal === 1, JSON.stringify(r));
  const d = pdf.context.lookup(img).dict;
  assert(d.get(PDFName.of('ImageMask')).toString() === 'true' && d.get(PDFName.of('Decode')).toString() === '[ 1 0 ]', d.toString());
  assert(same(samplesOf(pdf, img), expectedBits(1200, 800, 600, 400)), 'samples');
});

await test('1-bit: at 300 dpi, or a G4 stream UTIF.js does not read (byte-aligned rows), left as it was', async () => {
  const at300 = await bitonalPage({ ColorSpace: 'DeviceGray', BitsPerComponent: 1, Filter: 'CCITTFaxDecode', DecodeParms: { K: -1, Columns: 1200 } }, G4, 'q 288 0 0 192 0 0 cm /Im0 Do Q');
  const r = await D.cmykD(at300.pdf, BITONAL_OPTS);
  assert(r.replaced === 0 && r.skipped['1-bit: at or below the target'] === 1, JSON.stringify(r));
  const aligned = await bitonalPage({ ColorSpace: 'DeviceGray', BitsPerComponent: 1, Filter: 'CCITTFaxDecode', DecodeParms: { K: -1, Columns: 1200, EncodedByteAlign: true } }, G4);
  const before = aligned.pdf.context.lookup(aligned.img).contents;
  const r2 = await D.cmykD(aligned.pdf, BITONAL_OPTS);
  assert(r2.replaced === 0 && aligned.pdf.context.lookup(aligned.img).contents === before, JSON.stringify(r2));
});

await test('1-bit: without the bitonal option (Light, a signed file) nothing 1-bit is touched', async () => {
  const { pdf, img } = await bitonalPage({ ColorSpace: 'DeviceGray', BitsPerComponent: 1, Filter: 'CCITTFaxDecode', DecodeParms: { K: -1, Columns: 1200 } }, G4);
  const before = pdf.context.lookup(img).contents;
  const r = await D.cmykD(pdf, { ...BITONAL_OPTS, bitonal: null });
  assert(r.replaced === 0 && pdf.context.lookup(img).contents === before, JSON.stringify(r));
});

// ── Text scans to black and white (C37) ──────────────────────────────────────
// A text page as a scanner gives it: the pattern's strokes in near-black on
// off-white paper, a little noise; 1500×1800 drawn 5 × 6 in → 300 dpi.
function scanPage(w, h, { stamp = false, photo = false } = {}) {
  const a = new Uint8Array(w * h * 3);
  let seed = 5;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 3, n = (rnd() - 0.5) * 8;
    let rgb = patternBlack(x, y) ? [30, 30, 34] : [244, 241, 232];
    if (stamp && Math.abs(Math.hypot(x - 1100, y - 1400) - 120) < 6) rgb = [200, 40, 50];   // a red ring
    if (photo && x >= 200 && x < 600 && y >= 200 && y < 600) rgb = Array(3).fill(130 + 50 * Math.sin(x / 23) * Math.cos(y / 17));   // a grey photo
    for (let c = 0; c < 3; c++) a[i + c] = Math.max(0, Math.min(255, rgb[c] + n));
  }
  return a;
}
async function scanPdf(w, h, samples, ops = 'q 360 0 0 432 0 0 cm /Im0 Do Q') {
  const pdf = await PDFDocument.create();
  const img = pdf.context.register(PDFRawStream.of(pdf.context.obj({ Type: 'XObject', Subtype: 'Image', Width: w, Height: h, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Filter: 'FlateDecode' }), deflateSync(samples)));
  const page = pdf.addPage([612, 792]);
  page.node.set(PDFName.of('Resources'), pdf.context.obj({ XObject: { Im0: img } }));
  page.node.set(PDFName.of('Contents'), content(pdf, ops));
  return { pdf, img };
}
const SCAN_OPTS = { target: 300, quality: 82, maxMegapixels: 16, rgb: { target: 72, quality: 30, maxMegapixels: 4 }, scan: { dpi: 200, maxMegapixels: 16 }, urls: URLS };

await test('C37: a 300 dpi text scan on a strong target step → 200 dpi black and white, the ink where the text is', async () => {
  const { pdf, img } = await scanPdf(1500, 1800, scanPage(1500, 1800));
  const r = await D.cmykD(pdf, SCAN_OPTS);
  assert(r.scans === 1 && r.replaced === 1 && r.after < r.before, JSON.stringify(r));
  const d = pdf.context.lookup(img).dict;
  assert(dims(pdf, img).join() === '1000,1200,/FlateDecode' && d.get(PDFName.of('ColorSpace')).toString() === '/DeviceGray' && d.get(PDFName.of('BitsPerComponent')).asNumber() === 1, d.toString());
  const got = samplesOf(pdf, img), want = expectedBits(1500, 1800, 1000, 1200);
  let same = 0;
  for (let i = 0; i < want.length; i++) for (let b = 0; b < 8; b++) if (((got[i] ^ want[i]) >> b & 1) === 0) same++;
  assert(same / (want.length * 8) > 0.97, `${(100 * same / (want.length * 8)).toFixed(1)} % of pixels as the source`);
});

await test('C37: a red stamp keeps its colour — 2-bit /Indexed: white, black and the stamp\'s colour', async () => {
  const { pdf, img } = await scanPdf(1500, 1800, scanPage(1500, 1800, { stamp: true }));
  const r = await D.cmykD(pdf, SCAN_OPTS);
  assert(r.scans === 1, JSON.stringify(r));
  const d = pdf.context.lookup(img).dict, cs = d.get(PDFName.of('ColorSpace'));
  assert(d.get(PDFName.of('BitsPerComponent')).asNumber() === 2 && cs.get(0).toString() === '/Indexed' && cs.get(1).toString() === '/DeviceRGB', cs.toString());
  const pal = cs.get(3).asBytes();
  assert([...pal.slice(0, 6)].join() === '255,255,255,0,0,0', 'white, black first');
  assert([6, 9].some(o => pal[o] > 150 && pal[o + 1] < 90 && pal[o + 2] < 90), `no red in ${[...pal]}`);
  // the stamp's pixels are a mark colour (index 2 or 3), at 200 dpi: (1100, 1280)·2/3
  const s = samplesOf(pdf, img), bpl = Math.ceil(1000 / 4), at = (x, y) => (s[y * bpl + (x >> 2)] >> (6 - 2 * (x & 3))) & 3;
  assert(at(Math.round(1100 * 2 / 3), Math.round(1280 * 2 / 3)) >= 2, 'stamp pixel');
});

await test('C37: a page with a picture, a 150 dpi scan, or no scan option → not turned black and white', async () => {
  const pic = await scanPdf(1500, 1800, scanPage(1500, 1800, { photo: true }));
  const r1 = await D.cmykD(pic.pdf, SCAN_OPTS);
  assert(!r1.scans && r1.skipped['scan: has a picture'] === 1, JSON.stringify(r1));
  const low = await scanPdf(750, 900, scanPage(750, 900));   // 5 × 6 in → 150 dpi
  const r2 = await D.cmykD(low.pdf, SCAN_OPTS);
  assert(!r2.scans && r2.skipped['scan: under 200 dpi'] === 1, JSON.stringify(r2));
  const none = await scanPdf(1500, 1800, scanPage(1500, 1800));
  const r3 = await D.cmykD(none.pdf, { ...SCAN_OPTS, scan: null });
  assert(!r3.scans && pdfCs(none) === '/DeviceRGB', JSON.stringify(r3));
});
function pdfCs({ pdf, img }) { return pdf.context.lookup(img).dict.get(PDFName.of('ColorSpace')).toString(); }

await test('the passes of one size-target run share their black-and-white pages (cacheKey); a new run works them out again', async () => {
  const bytes = await (await scanPdf(1500, 1800, scanPage(1500, 1800))).pdf.save({ useObjectStreams: false });
  const once = async key => {
    const pdf = await PDFDocument.load(bytes);
    const t0 = Date.now();
    const r = await D.cmykD(pdf, { ...SCAN_OPTS, cacheKey: key });
    const img = firstImageRef(pdf);
    return { r, ms: Date.now() - t0, data: pdf.context.lookup(img).contents };
  };
  const a = await once('runA'), b = await once('runA'), c = await once('runB');
  assert(a.r.scans === 1 && b.r.scans === 1 && c.r.scans === 1, JSON.stringify([a.r, b.r, c.r]));
  assert(same(a.data, b.data) && same(a.data, c.data), 'the same bytes every time');
  assert(b.ms * 3 < a.ms && c.ms * 3 > a.ms, `first ${a.ms} ms, cached ${b.ms} ms, new run ${c.ms} ms`);
});
function firstImageRef(pdf) {
  for (const [ref, o] of pdf.context.enumerateIndirectObjects()) if (o instanceof PDFRawStream && o.dict.get(PDFName.of('Subtype'))?.toString() === '/Image') return ref;
  return null;
}

// Screen & email (2026-11-25, owner): CMYK becomes RGB through the ICC table
// (js/cmykRgbLut.js), then the usual area average and JPEG — 150 dpi, q72.
console.log('\nScreen & email — CMYK → RGB:');
await test('the table: white stays white, pure cyan is ICC cyan (0,174,239), K 100 % is near black', () => {
  const px = D._cmykdLutRgb(new Uint8Array([0, 0, 0, 0, 255, 0, 0, 0, 0, 0, 0, 255]), 3, LUT);
  assert(px[0] === 255 && px[1] === 255 && px[2] === 255, `white → ${px.slice(0, 3)}`);
  assert(px[3] === 0 && px[4] === 174 && px[5] === 239, `cyan → ${px.slice(3, 6)}`);
  assert(px[6] < 50 && px[7] < 50 && px[8] < 50, `black → ${px.slice(6, 9)}`);
});
async function screenRun(colorSpace, decode) {
  const w = 600, h = 400, a = photo(w, h);
  const { pdf, img } = await onePage(w, h, a, 'q 72 0 0 48 0 0 cm /Im0 Do Q');   // 1 × 0.667 in → 600 ppi
  const d = pdf.context.lookup(img).dict;
  if (colorSpace) d.set(PDFName.of('ColorSpace'), colorSpace(pdf));
  if (decode) {
    d.set(PDFName.of('Decode'), pdf.context.obj([1, 0, 1, 0, 1, 0, 1, 0]));
    for (let i = 0; i < a.length; i++) a[i] = 255 - a[i];
    pdf.context.assign(img, PDFRawStream.of(d, deflateSync(a)));
    for (let i = 0; i < a.length; i++) a[i] = 255 - a[i];
  }
  const r = await D.cmykD(pdf, { target: 300, quality: 75, maxMegapixels: 64, urls: URLS, screen: { target: 150, quality: 72, lut: LUT } });
  return { r, o: pdf.context.lookup(img), a, w, h };
}
async function checkRgb({ r, o, a, w, h }) {
  assert(r.replaced === 1, JSON.stringify(r));
  const d = o.dict;
  assert(d.get(PDFName.of('ColorSpace')).toString() === '/DeviceRGB', `colour space ${d.get(PDFName.of('ColorSpace'))}`);
  assert(!d.has(PDFName.of('Decode')), '/Decode kept');
  assert(d.get(PDFName.of('Width')).asNumber() === 150 && d.get(PDFName.of('Height')).asNumber() === 100, 'size: 150 dpi');
  const { JpegImage } = await import(URLS.decoders);
  const j = new JpegImage(); j.parse(o.contents);
  assert(j.numComponents === 3, `${j.numComponents} channels`);
  const back = j.getData({ width: 150, height: 100, forceRGB: true, isSourcePDF: true });
  const ref = referenceDownsample(D._cmykdLutRgb(a, w * h, LUT), w, h, 3, 150, 100);
  let sum = 0; for (let i = 0; i < ref.length; i++) sum += Math.abs(ref[i] - back[i]);
  assert(sum / ref.length < 6, `mean |Δ| ${(sum / ref.length).toFixed(2)} from the table's colours`);
}
await test('a 600-ppi DeviceCMYK photo → a 150-dpi DeviceRGB JPEG, the table\'s colours', async () => checkRgb(await screenRun()));
await test('ICCBased CMYK (N 4) is converted too, and becomes DeviceRGB', async () => checkRgb(await screenRun(pdf =>
  pdf.context.obj([PDFName.of('ICCBased'), pdf.context.register(PDFRawStream.of(pdf.context.obj({ N: 4 }), new Uint8Array(16)))]))));
await test('inverted /Decode [1 0 …] is read the way a reader shows it', async () => checkRgb(await screenRun(null, true)));
await test('without the screen option, CMYK stays CMYK (print modes unchanged)', async () => {
  const w = 600, h = 400;
  const { pdf, img } = await onePage(w, h, photo(w, h), 'q 72 0 0 48 0 0 cm /Im0 Do Q');
  await D.cmykD(pdf, { target: 300, quality: 75, maxMegapixels: 64, urls: URLS });
  assert(pdf.context.lookup(img).dict.get(PDFName.of('ColorSpace')).toString() === '/DeviceCMYK', 'converted without asking');
});


// ── Images on a pool of workers (opts.lanes) ─────────────────────────────────
console.log('\nImages on a pool of workers:');

// Node has no Worker: a stand-in that does what js/cmykdPoolWorker.js does —
// the job crosses a structured clone both ways — or fails as a crashed worker would.
function fakeWorker(fail = false) {
  const made = [];
  class FakeWorker {
    constructor(url) { this.url = url; this.closed = false; made.push(this); }
    postMessage(msg, transfer) {
      const m = structuredClone(msg, { transfer });
      setTimeout(async () => {
        if (fail) { this.onerror({ preventDefault() {} }); return; }
        const r = await D._cmykdEncodeJob(m.job, m.urls, LUT);
        this.onmessage({ data: structuredClone(r) });
      });
    }
    terminate() { this.closed = true; }
  }
  return { FakeWorker, made };
}
async function sixImages() {
  const pdf = await PDFDocument.create();
  const imgs = [];
  for (let k = 0; k < 6; k++) {
    const img = cmykImage(pdf, 600, 400, photo(600, 400, k % 2 === 1));   // every other one: pure K the guard keeps
    const page = pdf.addPage([600, 800]);
    page.node.set(PDFName.of('Resources'), pdf.context.obj({ XObject: { Im0: img } }));
    page.node.set(PDFName.of('Contents'), content(pdf, 'q 72 0 0 48 0 0 cm /Im0 Do Q'));
    imgs.push(img);
  }
  return { pdf, imgs };
}
const imagesOf = ({ pdf, imgs }) => imgs.map(r => { const o = pdf.context.lookup(r); return `${o.dict.toString()}|${Buffer.from(o.contents).toString('base64')}`; });

await test('two lanes: the same images, byte for byte, as one after another; the workers closed after', async () => {
  const one = await sixImages(), two = await sixImages();
  const r1 = await D.cmykD(one.pdf, { target: 300, quality: 82, maxMegapixels: 64, urls: URLS });
  const { FakeWorker, made } = fakeWorker();
  globalThis.Worker = FakeWorker;
  try {
    const r2 = await D.cmykD(two.pdf, { target: 300, quality: 82, maxMegapixels: 64, lanes: 2, urls: { ...URLS, pool: 'pool.js' } });
    assert(made.length === 2 && made.every(w => w.closed), `${made.length} workers, closed: ${made.map(w => w.closed)}`);
    assert(r1.replaced === 3 && JSON.stringify(r1) === JSON.stringify(r2), `${JSON.stringify(r1)} vs ${JSON.stringify(r2)}`);
    assert(imagesOf(one).join() === imagesOf(two).join(), 'the images differ');
  } finally { delete globalThis.Worker; }
});

await test('Screen & email on two lanes: the same RGB images as one after another (the table loaded in the worker)', async () => {
  const one = await sixImages(), two = await sixImages();
  const opts = { screen: { target: 150, quality: 72, lut: LUT }, target: 150, quality: 72, maxMegapixels: 64 };
  await D.cmykD(one.pdf, { ...opts, urls: URLS });
  globalThis.Worker = fakeWorker().FakeWorker;
  try { await D.cmykD(two.pdf, { ...opts, lanes: 2, urls: { ...URLS, pool: 'pool.js' } }); }
  finally { delete globalThis.Worker; }
  assert(imagesOf(one).join() === imagesOf(two).join(), 'the images differ');
});

await test('a worker that fails: its images are worked on here, the result the same', async () => {
  const one = await sixImages(), two = await sixImages();
  await D.cmykD(one.pdf, { target: 300, quality: 75, maxMegapixels: 64, urls: URLS });
  globalThis.Worker = fakeWorker(true).FakeWorker;
  try { await D.cmykD(two.pdf, { target: 300, quality: 75, maxMegapixels: 64, lanes: 2, urls: { ...URLS, pool: 'pool.js' } }); }
  finally { delete globalThis.Worker; }
  assert(imagesOf(one).join() === imagesOf(two).join(), 'the images differ');
});

await test('no pool without its address or without Worker (lanes asked, one after another)', async () => {
  const one = await sixImages();
  const r = await D.cmykD(one.pdf, { target: 300, quality: 82, maxMegapixels: 64, lanes: 4, urls: URLS });
  assert(r.replaced === 3, JSON.stringify(r));
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);