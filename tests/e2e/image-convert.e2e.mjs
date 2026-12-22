// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import JSZip from 'jszip';

const fixture = name => fileURLToPath(new URL('../fixtures/' + name, import.meta.url));
const base = process.env.PDFREE_BASE_URL || 'http://localhost:8934';
const browser = await chromium.launch(process.env.PDFREE_BROWSER_CHANNEL ? { channel: process.env.PDFREE_BROWSER_CHANNEL } : {});
const sizes = { desktop: { width: 1440, height: 900 }, mobile: { width: 390, height: 664 } };
const signature = {
  jpg: bytes => bytes.subarray(0, 3).toString('hex') === 'ffd8ff',
  png: bytes => bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a',
  webp: bytes => bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP',
};
let passed = 0;
let failed = 0;

async function test(name, fn, options = {}) {
  const { route = '/image-converter/', viewport = sizes.desktop, colorScheme = 'light', init } = options;
  const context = await browser.newContext({ viewport, colorScheme, serviceWorkers: 'block' });
  if (init) await context.addInitScript(init);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(base + route, { waitUntil: 'load' });
    await fn(page);
    assert.deepEqual(errors, []);
    console.log('  ✓ ' + name);
    passed++;
  } catch (error) {
    console.error('  ✗ ' + name + '\n    ' + error.stack);
    failed++;
  } finally {
    await context.close();
  }
}

async function convert(page, files, format = 'jpg') {
  await page.locator('#fileInput').setInputFiles(files);
  await page.locator('#imageConvertFormat').selectOption(format);
  return download(page);
}

async function download(page) {
  const pending = page.waitForEvent('download', { timeout: 25000 });
  await page.locator('#mergeBtn').click();
  const result = await pending;
  const path = await result.path();
  return { name: result.suggestedFilename(), path, bytes: await readFile(path) };
}

async function readImage(page, bytes, type) {
  assert(signature[type](bytes), 'file signature must match requested format ' + type);
  return page.evaluate(async encoded => {
    const buffer = Uint8Array.from(atob(encoded), ch => ch.charCodeAt(0));
    const image = await createImageBitmap(new Blob([buffer]));
    const canvas = new OffscreenCanvas(image.width, image.height);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    const { width, height } = image;
    const corner = Array.from(ctx.getImageData(0, 0, 1, 1).data);
    image.close();
    return { width, height, corner };
  }, bytes.toString('base64'));
}

function pillowImage(file) {
  const script = [
    'import json, sys',
    'from PIL import Image',
    'with Image.open(sys.argv[1]) as i: i.verify()',
    'with Image.open(sys.argv[1]) as i:',
    '    i.load()',
    "    print(json.dumps({'dpi': i.info.get('dpi'), 'size': i.size, 'format': i.format, 'exif': bool(i.getexif())}))",
  ].join('\n');
  return JSON.parse(execFileSync(process.env.PDFREE_PYTHON || 'python3', ['-c', script, file.path], { encoding: 'utf8' }));
}

function checkDpi({ dpi }, expected) {
  assert(dpi?.length === 2, 'download had no usable DPI metadata');
  assert(dpi.every(value => Math.abs(value - expected) < 0.01), `expected ${expected} DPI, got ${dpi}`);
}

async function detailedImage(page, width, height) {
  // Generate deterministic fine detail with broad RGB variation independently of the encoder.
  const encoded = await page.evaluate(async ({ width, height }) => {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    const pixels = ctx.createImageData(width, height);
    let random = 0x642e7518;
    for (let i = 0; i < pixels.data.length; i += 4) {
      random ^= random << 13;
      random ^= random >>> 17;
      random ^= random << 5;
      pixels.data[i] = random & 255;
      pixels.data[i + 1] = (random >>> 8) & 255;
      pixels.data[i + 2] = (random >>> 16) & 255;
      pixels.data[i + 3] = 255;
    }
    ctx.putImageData(pixels, 0, 0);
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.onerror = reject;
      canvas.convertToBlob({ type: 'image/png' }).then(blob => reader.readAsDataURL(blob), reject);
    });
  }, { width, height });
  return { name: 'detailed.png', mimeType: 'image/png', buffer: Buffer.from(encoded, 'base64') };
}

async function readZip(file, expected) {
  assert.equal(file.name, 'converted-images.zip');
  const zip = await JSZip.loadAsync(file.bytes, { checkCRC32: true });
  assert.deepEqual(Object.keys(zip.files), expected);
  return Promise.all(expected.map(name => zip.file(name).async('nodebuffer')));
}

try {
  await test('one JPEG downloads directly, with EXIF rotation applied and GPS removed', async page => {
    const source = await readFile(fixture('image-exif-gps-rot6.jpg'));
    assert(source.includes(Buffer.from('Exif\0\0')));
    const result = await convert(page, fixture('image-exif-gps-rot6.jpg'));
    assert.equal(result.name, 'image-exif-gps-rot6.jpg');
    assert(!result.bytes.includes(Buffer.from('Exif\0\0')));
    const { width, height } = await readImage(page, result.bytes, 'jpg');
    assert.deepEqual([width, height], [100, 200]);
  });

  await test('one three-page TIFF yields three correctly sized PNGs in a ZIP', async page => {
    const result = await convert(page, fixture('tiff/fax-g4-3p.tif'), 'png');
    const members = await readZip(result, [1, 2, 3].map(n => 'fax-g4-3p-p' + n + '.png'));
    assert.equal(new Set(members.map(bytes => bytes.toString('base64'))).size, 3);
    for (const bytes of members) {
      const { width, height } = await readImage(page, bytes, 'png');
      assert.deepEqual([width, height], [420, 594]);
    }
  });

  await test('all eight TIFF orientations produce the same upright raster', async page => {
    const names = Array.from({ length: 8 }, (_, i) => 'orient-' + (i + 1));
    const result = await convert(page, names.map(name => fixture('tiff/' + name + '.tif')), 'png');
    const images = await readZip(result, names.map(name => name + '.png'));
    const { width, height } = await readImage(page, images[0], 'png');
    assert.deepEqual([width, height], [420, 594]);
    for (const [index, bytes] of images.entries()) assert(bytes.equals(images[0]), names[index]);
  });

  await test('three JPEGs yield one ZIP with collision-free filenames and WebP bytes', async page => {
    const buffer = await readFile(fixture('merge_exif_rot6.jpg'));
    const files = ['photo.jpg', 'photo.jpeg', 'Photo.JPG'].map(name => ({ name, mimeType: 'image/jpeg', buffer }));
    const archive = await convert(page, files, 'webp');
    const members = await readZip(archive, ['photo.webp', 'photo-2.webp', 'Photo-3.webp']);
    for (const bytes of members) assert(signature.webp(bytes));
  });

  await test('real HEIC retains its dimensions when exported as JPG on the Chinese page', async page => {
    const result = await convert(page, fixture('heic/sample.heic'));
    const { width, height } = await readImage(page, result.bytes, 'jpg');
    assert.deepEqual([width, height], [400, 300]);
  }, { route: '/zh/tupian-geshi-zhuanhuan/' });

  await test('PNG and WebP keep transparency, JPEG uses white', async page => {
    await page.locator('#fileInput').setInputFiles(fixture('merge_alpha.png'));
    for (const format of ['png', 'webp', 'jpg']) {
      await page.locator('#imageConvertFormat').selectOption(format);
      const result = await download(page);
      const actual = await readImage(page, result.bytes, format);
      assert.deepEqual(actual.corner, format === 'jpg' ? [255, 255, 255, 255] : [0, 0, 0, 0]);
      assert.deepEqual([actual.width, actual.height], [160, 120]);
    }
  });

  await test('JPEG download meets the selected 100 KB limit after lowering quality and pixel size', async page => {
    const file = await detailedImage(page, 1200, 800);
    await page.locator('#fileInput').setInputFiles(file);
    await page.locator('#imageConvertTarget').selectOption('100');
    const result = await download(page);
    assert(signature.jpg(result.bytes));
    assert(result.bytes.length <= 100000, `downloaded ${result.bytes.length} bytes`);
    const { width, height } = await readImage(page, result.bytes, 'jpg');
    assert(width < 1200 && width >= 320);
    assert.equal(height, Math.round(800 * width / 1200));
  });

  await test('PNG explains the resize rule and reports the measured smallest result if the limit is missed', async page => {
    const file = await detailedImage(page, 320, 240);
    const normal = await convert(page, file, 'png');
    assert(normal.bytes.length > 1000);
    await page.locator('#imageConvertTarget').selectOption('custom');
    await page.locator('#imageConvertTargetKb').fill('1');
    await page.locator('#imageConvertTargetHint').waitFor();
    assert.match(await page.locator('#imageConvertTargetHint').textContent(), /PNG fits/);
    let downloaded = false;
    page.on('download', () => { downloaded = true; });
    await page.locator('#mergeBtn').click();
    await page.waitForFunction(() => document.querySelector('#toast')?.textContent.includes('could not fit under 1 KB'));
    // The previous successful run's delayed download toast must not replace the new error.
    await page.waitForTimeout(450);
    const toast = await page.locator('#toast').textContent();
    // rounded up to a tenth of a KB: it did not fit, so never shown smaller (2026-12-22)
    const size = new Intl.NumberFormat('en', { maximumFractionDigits: 1 }).format(Math.ceil(normal.bytes.length / 100) / 10);
    assert(toast.includes(size + ' KB at 320 × 240 px'), toast);
    // an answer about the setting, not a fault: no "Error", no report link, no error ID
    assert(!/Error|report|IMAGECONVERT-/.test(toast), toast);
    assert.equal(downloaded, false);
  });

  await test('Pillow reads 300 DPI from both downloaded JPG and PNG', async page => {
    await page.locator('#fileInput').setInputFiles(fixture('merge_alpha.png'));
    await page.locator('#imageConvertDpi').selectOption('300');
    await page.locator('#imageConvertTarget').selectOption('100');
    for (const format of ['jpg', 'png']) {
      await page.locator('#imageConvertFormat').selectOption(format);
      const result = await download(page);
      assert(result.bytes.length <= 100000);
      assert(signature[format](result.bytes));
      const independent = pillowImage(result);
      assert.deepEqual(independent.size, [160, 120]);
      assert.equal(independent.exif, false);
      checkDpi(independent, 300);
    }
  });

  await test('the default preserves known source DPI from genuine HEIC', async page => {
    const result = await convert(page, fixture('heic/density-144.heic'), 'png');
    const independent = pillowImage(result);
    checkDpi(independent, 144);
    assert.equal(independent.exif, false);
  });

  await test('exact physical dimensions use the requested DPI and preserve aspect ratio', async page => {
    await page.locator('#fileInput').setInputFiles(fixture('merge_alpha.png'));
    await page.locator('#imageConvertFormat').selectOption('png');
    await page.locator('#imageConvertDpi').selectOption('300');
    await page.locator('#imageConvertSizeUnit').selectOption('cm');
    await page.locator('#imageConvertWidth').fill('2.54');
    await page.locator('#imageConvertHeight').fill('1.27');
    const result = await download(page);
    const independent = pillowImage(result);
    assert.deepEqual(independent.size, [300, 150]);
    checkDpi(independent, 300);
    assert.deepEqual((await readImage(page, result.bytes, 'png')).corner, [0, 0, 0, 0]);
  });

  await test('exact pixel dimensions remain fixed when the requested byte limit is impossible', async page => {
    const file = await detailedImage(page, 640, 480);
    await page.locator('#fileInput').setInputFiles(file);
    await page.locator('#imageConvertDpi').selectOption('300');
    await page.locator('#imageConvertSizeUnit').selectOption('px');
    await page.locator('#imageConvertWidth').fill('600');
    await page.locator('#imageConvertHeight').fill('450');
    await page.locator('#imageConvertTarget').selectOption('custom');
    await page.locator('#imageConvertTargetKb').fill('1');

    let downloaded = false;
    const onDownload = () => { downloaded = true; };
    page.on('download', onDownload);
    await page.locator('#mergeBtn').click();
    await page.waitForFunction(() => document.querySelector('#toast')?.textContent.includes('1 KB at 600 × 450 px'));
    assert.equal(downloaded, false);
    assert.equal(await page.locator('#imageConvertWidth').inputValue(), '600');
    assert.equal(await page.locator('#imageConvertHeight').inputValue(), '450');
    page.off('download', onDownload);

    await page.locator('#imageConvertTarget').selectOption('');
    const independent = pillowImage(await download(page));
    assert.deepEqual(independent.size, [600, 450]);
    checkDpi(independent, 300);
  });

  await test('WebP disables DPI and keeps the equivalent dimensions in pixels when switching format', async page => {
    await page.locator('#fileInput').setInputFiles(fixture('merge_alpha.png'));
    await page.locator('#imageConvertDpi').selectOption('150');
    await page.locator('#imageConvertSizeUnit').selectOption('mm');
    await page.locator('#imageConvertWidth').fill('25.4');
    await page.locator('#imageConvertHeight').fill('12.7');
    await page.locator('#imageConvertFormat').selectOption('webp');
    assert(await page.locator('#imageConvertDpi').isDisabled());
    await page.locator('#imageConvertDpiHint').waitFor();
    assert.match(await page.locator('#imageConvertDpiHint').textContent(), /DPI is saved in JPG and PNG/);
    assert.equal(await page.locator('#imageConvertSizeUnit').inputValue(), 'px');
    const result = await download(page);
    assert(signature.webp(result.bytes));
    const independent = pillowImage(result);
    assert.deepEqual(independent.size, [150, 75]);
    assert.equal(independent.dpi, null);
  });

  await test('a partial batch downloads the fitting image and keeps the size warning visible', async page => {
    const detailed = await detailedImage(page, 640, 480);
    const small = { name: 'small.png', mimeType: 'image/png', buffer: await readFile(fixture('merge_alpha.png')) };
    await page.locator('#fileInput').setInputFiles([detailed, small]);
    await page.locator('#imageConvertFormat').selectOption('png');
    await page.locator('#imageConvertTarget').selectOption('50');
    const result = await download(page);
    assert.equal(result.name, 'small.png');
    assert(signature.png(result.bytes) && result.bytes.length <= 50000);
    await page.waitForFunction(() => document.querySelector('#toast')?.textContent.includes('could not fit under 50 KB'));
    await page.waitForTimeout(450);
    assert.match(await page.locator('#toast').textContent(), /detailed could not fit under 50 KB/);
  });

  await test('drop-zone recommendation opens the converter with the selected file on a small phone', async page => {
    await page.locator('#heroFileInput').setInputFiles(fixture('merge_green.png'));
    const recommendation = page.locator('.hero-rec-card').nth(1);
    await recommendation.getByText('Image Converter', { exact: true }).waitFor();
    await recommendation.click();
    const format = page.locator('#imageConvertFormat');
    await format.scrollIntoViewIfNeeded();
    assert(await format.evaluate(element => {
      const { left, top, width, height } = element.getBoundingClientRect();
      return height >= 44 && document.elementFromPoint(left + width / 2, top + height / 2) === element;
    }), 'format control must remain reachable above the sticky action');
    assert(signature.jpg((await download(page)).bytes));
  }, { route: '/', viewport: sizes.mobile, colorScheme: 'dark' });
  // A browser that can't write WebP (canvas gives PNG for it): WebP not offered, said why
  await test('WebP is not offered where the browser cannot write it', async page => {
    await page.locator('#fileInput').setInputFiles(fixture('image-exif-gps-rot6.jpg'));
    const webp = page.locator('#imageConvertFormat option[value="webp"]');
    assert.equal(await webp.isDisabled(), true);
    assert.match(await webp.textContent(), /not supported/);
  }, { init: () => {
    const real = HTMLCanvasElement.prototype.toDataURL;
    HTMLCanvasElement.prototype.toDataURL = function (type, ...rest) { return real.call(this, type === 'image/webp' ? 'image/png' : type, ...rest); };
  } });
} finally {
  await browser.close();
}
console.log(`\nImage Converter: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
