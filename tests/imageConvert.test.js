// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fitImageTarget } from '../js/imageConvertTarget.js';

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
