// tests/ofdRender.test.js — js/ofdRender.js's pure parts: DeltaX in "g N v"
// form, paths, BaseLoc resolution, the seal's picture in an SES signature
// value, a JBIG2 file's page size, font names → system font lists.
// Drawing is checked in a browser by tests/e2e/nup.e2e.mjs.
// Run: node tests/ofdRender.test.js

import { strict as assert } from 'assert';
import fs from 'fs';
import JSZip from 'jszip';
import { expandDeltas, parsePath, parseBox, resolvePath, sesPicture, jbig2ForPdf, cssFamily, imageDetailPatch } from '../js/ofdRender.js';

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); failed++; }
}

await test('DeltaX: "g N v" repeats, plain numbers stay, mixed as real invoices write them', () => {
  assert.deepEqual(expandDeltas('g 3 2.5'), [2.5, 2.5, 2.5]);
  assert.deepEqual(expandDeltas('g 2 3.175 1.5875 g 2 1'), [3.175, 3.175, 1.5875, 1, 1]);
  assert.deepEqual(expandDeltas('g 27 2.5 -67.5').length, 28);
  assert.deepEqual(expandDeltas(''), []);
});

await test('paths: S/M L Q B A C, a malformed command skipped, not the rest', () => {
  assert.deepEqual(parsePath('S 0 0 L 10 0 Q 1 2 3 4 B 1 2 3 4 5 6 A 5 5 0 1 1 10 10 C'),
    [['M', 0, 0], ['L', 10, 0], ['Q', 1, 2, 3, 4], ['B', 1, 2, 3, 4, 5, 6], ['A', 5, 5, 0, 1, 1, 10, 10], ['C']]);
  assert.deepEqual(parsePath('M 0 0 L x 1 L 2 2'), [['M', 0, 0], ['L', 2, 2]]);
  assert.deepEqual(parseBox('69 7 72 7.6749'), { x: 69, y: 7, w: 72, h: 7.6749 });
});

await test('BaseLoc: relative to the naming file, absolute from the root, ".." and backslashes', () => {
  assert.equal(resolvePath('Doc_0/Document.xml', 'Pages/Page_0/Content.xml'), 'Doc_0/Pages/Page_0/Content.xml');
  assert.equal(resolvePath('Doc_0/Document.xml', '/Doc_0/Tpls/Tpl_0/Content.xml'), 'Doc_0/Tpls/Tpl_0/Content.xml');
  assert.equal(resolvePath('Doc_0/Signs/Signatures.xml', '../Res\\a.png'), 'Doc_0/Res/a.png');
});

await test('the seal: an OFD inside the SES signature value, found and opened (fixture fapiao.ofd)', async () => {
  const zip = await JSZip.loadAsync(fs.readFileSync(new URL('./fixtures/nup/fapiao.ofd', import.meta.url)));
  const value = await zip.file('Doc_0/Signs/Sign_0/SignedValue.dat').async('uint8array');
  const pic = sesPicture(value);
  assert.equal(pic?.kind, 'ofd');
  const seal = await JSZip.loadAsync(pic.data);
  assert.ok(seal.file('OFD.xml'), 'the seal is an OFD');
});

await test('the seal: a PNG picture is found; DER that is not ours finds nothing', () => {
  const png = Uint8Array.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, ...Array(20).fill(7)]);
  const ses = Uint8Array.from([0x30, 5 + 2 + png.length, 0x16, 3, 0x70, 0x6E, 0x67, 0x04, png.length, ...png]);
  assert.equal(sesPicture(ses)?.kind, 'png');
  assert.equal(sesPicture(Uint8Array.from([0x30, 0x80, 1, 2, 3])), null);
});

await test('JBIG2: the file header dropped, the page size read from its page information segment', () => {
  const head = [0x97, 0x4A, 0x42, 0x32, 0x0D, 0x0A, 0x1A, 0x0A, 0x01, 0, 0, 0, 1];
  // segment 0, type 48 (page information), page 1, length 19: width 100, height 100
  const seg = [0, 0, 0, 0, 0x30, 0x00, 0x01, 0, 0, 0, 19, 0, 0, 0, 100, 0, 0, 0, 100, ...Array(11).fill(0)];
  const j = jbig2ForPdf(Uint8Array.from([...head, ...seg]));
  assert.deepEqual([j.width, j.height, j.data.length], [100, 100, seg.length]);
});

await test('fonts: 楷体/KaiTi, 宋体/SimSun, 黑体, Courier New → system families, the original name kept first', () => {
  assert.match(cssFamily('KaiTi', 'KaiTi'), /^"KaiTi".*STKaiti/);
  assert.match(cssFamily('宋体', '宋体'), /SimSun.*Songti SC/);
  assert.match(cssFamily('黑体'), /SimHei/);
  assert.match(cssFamily('Courier New'), /Courier New.*monospace/);
  assert.match(cssFamily('方正小标宋简体'), /SimSun/);
});

await test('native image detail: a dense QR gets a small lossless patch, not a whole high-DPI page', () => {
  const box = { x: 0, y: 0, w: 210, h: 297 };
  const p = imageDetailPatch(1200, 1200, { a: 20, b: 0, c: 0, d: 20, e: 5, f: 7 }, 1, 1, box);
  assert.equal(p.k, 60);
  assert.ok(p.w < 21 && p.h < 21);
  assert.ok(p.w * p.k >= 1200 && p.h * p.k >= 1200);
  assert.equal(imageDetailPatch(100, 100, { a: 20, b: 0, c: 0, d: 20, e: 5, f: 7 }, 1, 1, box), null);
});
await test('native image detail: rotation, skew, crop origin and an off-page image', () => {
  const box = { x: 20, y: 30, w: 210, h: 297 };
  const p = imageDetailPatch(1200, 600, { a: 0, b: 20, c: -10, d: 0, e: 40, f: 40 }, 1, 1, box);
  assert.equal(p.k, 60);
  assert.ok(p.x >= 20 && p.y >= 30);
  const skew = imageDetailPatch(1200, 1200, { a: 20, b: 0, c: 19, d: 2, e: 40, f: 40 }, 1, 1, box);
  assert.ok(skew.k > 600);
  assert.equal(imageDetailPatch(1200, 1200, { a: 20, b: 0, c: 0, d: 20, e: -100, f: -100 }, 1, 1, box), null);
});

console.log(`\n${'─'.repeat(50)}\nTests: ${passed + failed} | ✓ ${passed} | ${failed} failed`);
process.exit(failed ? 1 : 0);
