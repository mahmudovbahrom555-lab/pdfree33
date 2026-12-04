// SPDX-License-Identifier: AGPL-3.0-only
// tests/nupPhoto.test.js — finding a paper receipt in a photo (js/nupPhoto.js)
import { strict as assert } from 'assert';
import { paperQuad, homography, applyHomography } from '../js/nupPhoto.js';

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); failed++; }
}
let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
// a grey image: background level ± noise, a convex quad filled with `paper` level
function photo(w, h, quad, { background = 90, paper = 235, noise = 12 } = {}) {
  const g = new Uint8Array(w * h);
  const inside = (x, y) => quad.every((p, i) => { const q = quad[(i + 1) % 4]; return (q.x - p.x) * (y - p.y) - (q.y - p.y) * (x - p.x) >= 0; });
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const base = inside(x + 0.5, y + 0.5) ? paper : background;
    g[y * w + x] = Math.max(0, Math.min(255, Math.round(base + (rnd() - 0.5) * 2 * noise)));
  }
  return g;
}
const near = (a, b, tol, label) => assert.ok(Math.hypot(a.x - b.x, a.y - b.y) <= tol, `${label}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);

console.log('\npaperQuad:');
test('a receipt in perspective on a darker table: its four corners, within 2 px', () => {
  const quad = [{ x: 112, y: 88 }, { x: 280, y: 101 }, { x: 291, y: 416 }, { x: 101, y: 405 }];   // tl tr br bl, clockwise
  const q = paperQuad(photo(400, 500, quad), 400, 500);
  assert.ok(q, 'not found');
  near(q.tl, quad[0], 2, 'tl'); near(q.tr, quad[1], 2, 'tr'); near(q.br, quad[2], 2, 'br'); near(q.bl, quad[3], 2, 'bl');
});
test('a white receipt on a white table: left alone (null)', () => {
  const quad = [{ x: 100, y: 80 }, { x: 300, y: 80 }, { x: 300, y: 420 }, { x: 100, y: 420 }];
  assert.equal(paperQuad(photo(400, 500, quad, { background: 228, paper: 240, noise: 6 }), 400, 500), null);
});
test('a photo that is all paper (a scan): left alone (null)', () => {
  const quad = [{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 500 }, { x: 0, y: 500 }];
  assert.equal(paperQuad(photo(400, 500, quad), 400, 500), null);
});
test('a small glare on a dark photo: not a sheet (null)', () => {
  const quad = [{ x: 180, y: 220 }, { x: 220, y: 220 }, { x: 220, y: 260 }, { x: 180, y: 260 }];
  assert.equal(paperQuad(photo(400, 500, quad), 400, 500), null);
});
test('a light region that is not a sheet\'s shape (a ring of light): null', () => {
  const g = new Uint8Array(400 * 500).fill(80);
  for (let y = 0; y < 500; y++) for (let x = 0; x < 400; x++) { const r = Math.hypot(x - 200, y - 250); if (r > 120 && r < 180) g[y * 400 + x] = 240; }
  assert.equal(paperQuad(g, 400, 500), null);
});

console.log('\nhomography:');
test('takes each corner exactly where it should go', () => {
  const from = [{ x: 0, y: 0 }, { x: 600, y: 0 }, { x: 600, y: 1100 }, { x: 0, y: 1100 }];
  const to = [{ x: 420, y: 330 }, { x: 1050, y: 380 }, { x: 1090, y: 1560 }, { x: 380, y: 1520 }];
  const H = homography(from, to);
  from.forEach((p, i) => near(applyHomography(H, p.x, p.y), to[i], 1e-6, `corner ${i}`));
});

console.log(`\n${'─'.repeat(40)}`);
console.log(`Tests: ${passed + failed} | ✓ ${passed} | ${failed > 0 ? '✗ ' + failed : '0 failed'}`);
if (failed > 0) process.exit(1);
