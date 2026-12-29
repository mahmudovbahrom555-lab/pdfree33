// tests/fileLimits.test.js — js/fileLimits.js: one table of per-tool file-size caps,
// with a larger tier for a desktop Chromium browser reporting 8 GB+ of memory.
// Run: node tests/fileLimits.test.js

import { strict as assert } from 'assert';
import { maxFileMb, imageLanes, tooLargeTip, mayRunShort } from '../js/fileLimits.js';

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); failed++; }
}

const desktop8 = { deviceMemory: 8, userAgentData: { mobile: false } };
const android8 = { deviceMemory: 8, userAgentData: { mobile: true } };
const desktop4 = { deviceMemory: 4, userAgentData: { mobile: false } };
const safari = {}; // no deviceMemory, no userAgentData

console.log('\nfileLimits.js — maxFileMb:');

test('every device keeps the caps the runners had before the table (no silent change)', () => {
  const before = { merge: 300, split: 200, extract: 200, organize: 200, resize: 200, mangaSplit: 200, fill: 200,
    watermark: 200, formFields: 200, pagenum: 200, meta: 200, protect: 200, flatten: 200, rotate: 150, redact: 150,
    compress: 150, glossary: 150, cleanScan: 150, ereader: 150, pdf2word: 150, pdf2excel: 150, pdf2ppt: 150,
    pdf2md: 150, unlock: 150, ocr: 200, pdf2jpg: 100, docx2pdf: 60, jpg2pdf: 50 };
  for (const [tool, mb] of Object.entries(before)) assert.equal(maxFileMb(tool, safari), mb, tool);
});

test('a desktop Chromium browser with 8 GB+ gets the measured larger caps', () => {
  for (const tool of ['merge', 'split', 'extract', 'compress']) assert.equal(maxFileMb(tool, desktop8), 500, tool);
});

test('tools not measured on a large device keep their base cap there too', () => {
  assert.equal(maxFileMb('pdf2word', desktop8), 150);
  assert.equal(maxFileMb('jpg2pdf', desktop8), 50);
});

test('an Android phone reporting 8 GB, a 4 GB desktop and Safari/Firefox stay on the base caps', () => {
  for (const nav of [android8, desktop4, safari]) assert.equal(maxFileMb('compress', nav), 150);
});

test('7.9 GB remains at BASE; 8 GB enables LARGE only for measured tools', () => {
  const desktop79 = { deviceMemory: 7.9, userAgentData: { mobile: false } };
  const base = { merge: 300, split: 200, extract: 200, compress: 150 };
  for (const [tool, mb] of Object.entries(base)) {
    assert.equal(maxFileMb(tool, desktop79), mb, `${tool}: below 8 GB`);
    assert.equal(maxFileMb(tool, desktop8), 500, `${tool}: at 8 GB`);
  }
});

test('a desktop reporting 16 GB gets the LARGE tier for measured tools', () => {
  const desktop16 = { deviceMemory: 16, userAgentData: { mobile: false } };
  for (const tool of ['merge', 'split', 'extract', 'compress']) {
    assert.equal(maxFileMb(tool, desktop16), 500, tool);
  }
});

test('8 GB without an explicit desktop mobile=false signal stays on BASE', () => {
  const ambiguous = [
    { deviceMemory: 8 },
    { deviceMemory: 8, userAgentData: {} },
    { deviceMemory: 8, userAgentData: { mobile: null } },
  ];
  for (const nav of ambiguous) {
    assert.equal(maxFileMb('merge', nav), 300);
    assert.equal(maxFileMb('compress', nav), 150);
  }
});

test('a null navigator uses the BASE tier without throwing', () => {
  assert.equal(maxFileMb('merge', null), 300);
  assert.equal(maxFileMb('compress', null), 150);
});

test('an unmeasured nup tool keeps its BASE cap on a large desktop', () => {
  const desktop16 = { deviceMemory: 16, userAgentData: { mobile: false } };
  assert.equal(maxFileMb('nup', desktop16), 200);
});

test('an unknown tool falls back to 200 MB', () => {
  assert.equal(maxFileMb('someNewTool', safari), 200);
});

console.log('\nfileLimits.js — imageLanes (Compress images at once):');

test('a phone, or a weak machine: one image at a time', () => {
  assert.equal(imageLanes({ hardwareConcurrency: 8, deviceMemory: 8, userAgent: 'Mozilla/5.0 (Linux; Android 14) Mobile' }), 1);
  assert.equal(imageLanes({ hardwareConcurrency: 8, deviceMemory: 8, userAgentData: { mobile: true } }), 1);
  assert.equal(imageLanes({ hardwareConcurrency: 6, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile' }), 1);
  assert.equal(imageLanes({ hardwareConcurrency: 2, deviceMemory: 8 }), 1);
  assert.equal(imageLanes({ hardwareConcurrency: 8, deviceMemory: 2 }), 1);
  assert.equal(imageLanes(null), 1);   // no navigator at all
});

test('a desktop: 4 with 8+ cores and 8 GB; 2 with 4+ cores when memory is not said; under 8 GB, 1', () => {
  assert.equal(imageLanes({ hardwareConcurrency: 8, deviceMemory: 8, userAgentData: { mobile: false } }), 4);
  assert.equal(imageLanes({ hardwareConcurrency: 4, deviceMemory: 8 }), 2);
  assert.equal(imageLanes({ hardwareConcurrency: 10 }), 2);   // Safari, Firefox: no deviceMemory
  assert.equal(imageLanes({ hardwareConcurrency: 4 }), 2);
  assert.equal(imageLanes({ hardwareConcurrency: 8, deviceMemory: 4 }), 1);
  assert.equal(imageLanes({ hardwareConcurrency: 16, deviceMemory: 2 }), 1);
});

console.log('\nfileLimits.js — tooLargeTip:');
const MiB = 1048576;
test('inside Split there is no "split it first" (8 of 18 stuck sessions were in Split, 2026-12-26)', () => {
  assert.notEqual(tooLargeTip('split', 250 * MiB, safari)?.key, 'too_large_tip_split');
  assert.notEqual(tooLargeTip('split', 250 * MiB, desktop8)?.key, 'too_large_tip_split');
});
test('split first only when Split takes the file on this device', () => {
  assert.equal(tooLargeTip('pdf2word', 180 * MiB, safari)?.key, 'too_large_tip_split');      // Split 200 here
  assert.equal(tooLargeTip('pdf2word', 400 * MiB, desktop8)?.key, 'too_large_tip_split');   // Split 500 here
  assert.notEqual(tooLargeTip('organize', 250 * MiB, safari)?.key, 'too_large_tip_split');   // Split 200 < 250
  assert.notEqual(tooLargeTip('extract', 210 * MiB, safari)?.key, 'too_large_tip_split');    // same limit as Split
});
test('a computer, when the tool has a larger limit there and the file fits it', () => {
  assert.deepEqual(tooLargeTip('split', 300 * MiB, android8), { key: 'too_large_tip_computer', max: 500 });
  assert.deepEqual(tooLargeTip('compress', 250 * MiB, safari), { key: 'too_large_tip_computer', max: 500 });
  assert.equal(tooLargeTip('split', 300 * MiB, desktop8), null);             // already the larger tier
  assert.equal(tooLargeTip('split', 700 * MiB, android8), null);             // over 500 too: no false hope
  assert.equal(tooLargeTip('organize', 250 * MiB, safari), null);            // no larger tier measured
});

console.log('\nfileLimits.js — mayRunShort:');
test('a phone saying 2 GB and a file of 100 MB or more: said (Redmi 8 lost the tab at 140 MB)', () => {
  const redmi = { deviceMemory: 2, userAgentData: { mobile: true } };
  assert.equal(mayRunShort(140 * MiB, redmi), true);
  assert.equal(mayRunShort(100 * MiB, redmi), true);
  assert.equal(mayRunShort(99 * MiB, redmi), false);
  assert.equal(mayRunShort(140 * MiB, { deviceMemory: 1, userAgent: 'Mozilla/5.0 (Linux; Android 9)' }), true);   // no userAgentData
});
test('not said on a computer, a phone with more memory, or a browser that doesn\'t tell', () => {
  assert.equal(mayRunShort(140 * MiB, { deviceMemory: 2, userAgentData: { mobile: false } }), false);
  assert.equal(mayRunShort(140 * MiB, { deviceMemory: 4, userAgentData: { mobile: true } }), false);
  assert.equal(mayRunShort(140 * MiB, android8), false);
  assert.equal(mayRunShort(140 * MiB, { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)' }), false);   // Safari: no deviceMemory
  assert.equal(mayRunShort(140 * MiB, safari), false);
});

console.log(`\n${'─'.repeat(40)}`);
console.log(`Tests: ${passed + failed} | ✓ ${passed} | ${failed > 0 ? '✗ ' + failed : '0 failed'}`);
if (failed > 0) process.exit(1);
