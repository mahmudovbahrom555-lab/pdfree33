// SPDX-License-Identifier: AGPL-3.0-only
// Exercise the actual crop job with deferred browser work. Replacing files
// while pdf.js is loading/rendering must not alter the new stack's geometry.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { test } from 'node:test';

const source = fs.readFileSync(new URL('../js/nupUI.js', import.meta.url), 'utf8');
const cropJob = source.slice(source.indexOf('async function _measureCrops()'), source.indexOf('async function _cropOf('));
const deferred = () => {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
};
function harness({ load = async () => {}, crop = async () => ({ pdf: { x: 1 } }), destroy = async () => {} } = {}) {
  const button = { disabled: false };
  let opened = 0, destroyed = 0, renders = 0;
  const context = vm.createContext({
    id: () => button, loadPdfJs: load, _cropOf: crop,
    _renderPreview: () => { renders++; },
    window: { pdfjsLib: { getDocument: () => {
      opened++;
      return { promise: Promise.resolve({
        getPage: async () => ({}), destroy: async () => { destroyed++; await destroy(); },
      }) };
    } } },
  });
  vm.runInContext(`
    let _pages = [{}], _refs = [{ file: 0, index: 0 }], _bufs = [new ArrayBuffer(4)];
    let _crops = new Map(), _gen = 0, _measuring = null;
    ${cropJob}
    globalThis.run = _measureCrops;
    globalThis.replace = () => { _gen++; _pages = [{}]; _refs = [{ file: 0, index: 0 }];
      _bufs = [new ArrayBuffer(8)]; _crops = new Map(); _measuring = null; };
    globalThis.snapshot = () => ({ cropCount: _crops.size, measuring: !!_measuring });
  `, context);
  return { ...context, button, stats: () => ({ opened, destroyed, renders }) };
}

test('replacing files while pdf.js loads never opens a new-stack document for the old job', async () => {
  const loading = deferred();
  const h = harness({ load: () => loading.promise });
  const job = h.run();
  h.replace(); loading.resolve(); await job;
  assert.equal(h.stats().opened, 0);
  assert.equal(h.snapshot().cropCount, 0);
  assert.equal(h.stats().renders, 0);
});

test('a late old crop cannot overwrite a new stack and its PDF document is released', async () => {
  const entered = deferred(), rendering = deferred();
  const h = harness({ crop: async () => { entered.resolve(); return rendering.promise; } });
  const oldJob = h.run();
  await entered.promise;
  h.replace();
  rendering.resolve({ pdf: { x: 99 } }); await oldJob;
  assert.equal(h.snapshot().cropCount, 0);
  assert.equal(h.stats().destroyed, 1);
  assert.equal(h.stats().renders, 0);
  assert.equal(h.button.disabled, true, 'the stale job cannot unlock the new stack');
});

test('a render failure leaves the whole page, frees its document, and unlocks processing', async () => {
  const h = harness({ crop: async () => { throw new Error('bad page'); } });
  await h.run();
  assert.equal(h.snapshot().cropCount, 0);
  assert.equal(h.stats().destroyed, 1);
  assert.equal(h.snapshot().measuring, false);
  assert.equal(h.button.disabled, false);
});

test('a document cleanup failure cannot permanently lock processing', async () => {
  const h = harness({ destroy: async () => { throw new Error('worker already stopped'); } });
  await h.run();
  assert.equal(h.snapshot().cropCount, 1);
  assert.equal(h.snapshot().measuring, false);
  assert.equal(h.button.disabled, false);
});
