// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { fitImageTarget } from '../js/imageConvertTarget.js';
import { readImageDpi, writeImageDpi, tiffDensity, readRasterDimensions } from '../js/imageConvertMetadata.js';

function stubEncoder({ overhead = 0, bias = 0 } = {}) {
  const attempts = [];
  return {
    attempts,
    encode: async (width, height, quality) => {
      const size = Math.floor(width * height * quality) + overhead + bias;
      attempts.push({ width, height, quality, size });
      return new Blob([new Uint8Array(size)]);
    },
  };
}

test('checks complete file bytes, including increased size from metadata', async () => {
  const { attempts, encode } = stubEncoder({ overhead: 150 });
  const result = await fitImageTarget({ width: 500, height: 300, targetBytes: 60000, format: 'jpg', encode });
  assert(result.blob.size <= 60000);
  assert(attempts.some(attempt => attempt.size === 60150));
  assert(attempts.some(attempt => attempt.width < 500));
});

test('lossy output first searches quality while keeping source dimensions', async () => {
  const { attempts, encode } = stubEncoder();
  const result = await fitImageTarget({ width: 500, height: 300, targetBytes: 100000, format: 'webp', encode });
  assert(result.blob.size <= 100000);
  assert(result.blob.size >= 98000);
  assert(attempts.every(({ width, height, quality }) => width === 500 && height === 300 && quality >= 0.4));
});

test('PNG remains lossless and scales proportionally to a bounded floor', async () => {
  const { attempts, encode } = stubEncoder();
  const result = await fitImageTarget({ width: 1400, height: 700, targetBytes: 1000, format: 'png', encode });
  assert.deepEqual({ ...result }, { code: 'target', width: 320, height: 160, size: 46080 });
  assert(attempts.every(({ width, height, quality }) => width >= 320 && width === 2 * height && quality === 0.9));
  assert(attempts.length < 10);
});

test('a source under the floor is never enlarged', async () => {
  const { attempts, encode } = stubEncoder({ bias: 100 });
  const result = await fitImageTarget({ width: 150, height: 100, targetBytes: 1000, format: 'jpg', encode });
  assert.deepEqual(result, { code: 'target', width: 150, height: 100, size: 6100 });
  assert(attempts.every(({ width, height }) => width === 150 && height === 100));
});

test('an exact size can fail the byte target without changing its pixel dimensions', async () => {
  const { attempts, encode } = stubEncoder();
  const result = await fitImageTarget({ width: 1200, height: 800, targetBytes: 100000, format: 'jpg', canResize: false, encode });
  assert.deepEqual(result, { code: 'target', width: 1200, height: 800, size: 384000 });
  assert(attempts.every(({ width, height }) => width === 1200 && height === 800));
});

test('with no target, only the default quality is encoded', async () => {
  const { attempts, encode } = stubEncoder();
  await fitImageTarget({ width: 600, height: 1200, format: 'jpg', encode });
  assert.deepEqual(attempts, [{ width: 600, height: 1200, quality: 0.9, size: 648000 }]);
});


async function imageFixture(path, type) {
  return new Blob([await readFile(new URL('./fixtures/' + path, import.meta.url))], { type });
}

test('the JPEG JFIF writer stores two integer inch densities, replacing the old values', async () => {
  const original = await imageFixture('merge_exif_rot6.jpg', 'image/jpeg');
  const first = await writeImageDpi(original, [72, 150]);
  const result = await writeImageDpi(first, [300, 300]);
  assert.equal(result.size, first.size);
  const bytes = Buffer.from(await result.arrayBuffer());
  const jfif = bytes.indexOf('JFIF\0');
  assert(jfif >= 6);
  assert.equal(bytes[jfif + 7], 1);
  assert.equal(bytes.readUInt16BE(jfif + 8), 300);
  assert.equal(bytes.readUInt16BE(jfif + 10), 300);
});

test('the PNG pHYs writer stores pixels per metre and replaces the original chunk', async () => {
  const original = await imageFixture('merge_alpha.png', 'image/png');
  const edit = await writeImageDpi(original, [72, 72]);
  const result = await writeImageDpi(edit, [300, 300]);
  const bytes = Buffer.from(await result.arrayBuffer());
  const offset = bytes.indexOf('pHYs');
  assert(offset > 8);
  assert.equal(bytes.indexOf('pHYs', offset + 4), -1);
  assert.equal(bytes.readUInt32BE(offset + 4), 11811);
  assert.equal(bytes.readUInt32BE(offset + 8), 11811);
  assert.equal(bytes[offset + 12], 1);
  assert.equal(result.size, edit.size);
  assert((await readImageDpi(result)).every(value => Math.abs(value - 300) < 0.001));
});

test('TIFF density follows its physical unit and transposes with 90-degree orientations', () => {
  assert.deepEqual(tiffDensity(72, 144, 2, 6), [144, 72]);
  assert.deepEqual(tiffDensity(50, 100, 3, 1), [127, 254]);
  assert.equal(tiffDensity(72, 72, 1, 1), null);
});


test('native image dimensions are read before the browser allocates a raster', async () => {
  const jpg = await imageFixture('merge_exif_rot6.jpg', 'image/jpeg');
  const png = await imageFixture('merge_alpha.png', 'image/png');
  assert.deepEqual(await readRasterDimensions(jpg), [200, 100]);
  assert.deepEqual(await readRasterDimensions(png), [160, 120]);
  for (const name of ['merge_alpha_lossy.webp', 'merge_alpha_lossless.webp']) {
    assert.deepEqual(await readRasterDimensions(await imageFixture(name, 'image/webp')), [160, 120]);
  }
  assert.equal(await readRasterDimensions(new Blob([new Uint8Array(4)])), null);
});
