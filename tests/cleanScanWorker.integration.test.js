// ============================================================
//  tests/cleanScanWorker.integration.test.js
//
//  Node-testable slice of js/cleanScanWorker.js: _buildIntegralImage and
//  _windowStats are plain pixel-array math with no Canvas dependency —
//  every other function in that file (_toGrayscaleCanvas, _applyClean,
//  _applyEnhance, etc.) needs a real OffscreenCanvas 2D context, which
//  doesn't exist in Node and isn't worth adding a canvas-polyfill
//  devDependency for. Those are verified instead via a real-browser
//  Playwright script against a real photographed page — not part of
//  `npm test`, same precedent as the other *Worker.js integration tests
//  needing something Node can't provide.
//
//  Same extraction technique as tests/fillOrderWorker.integration.test.js:
//  read the worker source as text, strip importScripts/self.onmessage,
//  eval via AsyncFunction, pull out just the pure functions we need.
//
//  Run: node tests/cleanScanWorker.integration.test.js
// ============================================================

const { readFileSync } = await import('fs');
const { lineHeightPx, CS_SMALL_LINE_PX } = await import('../js/cleanScanTextSize.js');
const { join, dirname } = await import('path');
const { fileURLToPath } = await import('url');
const __dir = dirname(fileURLToPath(import.meta.url));

const workerSrc = readFileSync(join(__dir, '../js/cleanScanWorker.js'), 'utf8')
  .replace(/importScripts\([^)]+\);?/g, 'void 0;') // a statement left in its place: `if (…) importScripts(…)` stays valid
  .replace(/self\.onmessage\s*=[\s\S]*?^};/m, '');

const AsyncFunction = Object.getPrototypeOf(async function(){}).constructor;
const workerModule = new AsyncFunction(workerSrc + '\nreturn { _buildIntegralImage, _windowStats, _darkRegionMask, _medianFilterGray, _faintInkLayer, _recoverFaintInk, _selectFaintInkTiles, _boxBlurGray };');
const { _buildIntegralImage, _windowStats, _darkRegionMask, _medianFilterGray, _faintInkLayer, _recoverFaintInk, _selectFaintInkTiles, _boxBlurGray } = await workerModule();

// ── Test runner ───────────────────────────────────────────────

let passed = 0, failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (e) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${e.stack || e.message}`);
    failed++;
  }
}

function expect(actual) {
  return {
    toBe: (e) => { if (actual !== e) throw new Error(`Expected ${JSON.stringify(e)}, got ${JSON.stringify(actual)}`); },
    toBeCloseTo: (e, eps = 0.01) => { if (Math.abs(actual - e) > eps) throw new Error(`Expected ${actual} ≈ ${e} (±${eps})`); },
    toBeGreaterThan: (n) => { if (!(actual > n)) throw new Error(`Expected ${actual} > ${n}`); },
    toBeLessThan: (n) => { if (!(actual < n)) throw new Error(`Expected ${actual} < ${n}`); },
  };
}

// Builds a fake RGBA buffer (data[i] used as gray level, R=G=B) from a
// row-major grid of grayscale pixel values — _buildIntegralImage only
// reads data[i] (the R channel) at stride 4, matching real ImageData.
function fakeRGBA(values) {
  const d = new Uint8ClampedArray(values.length * 4);
  values.forEach((v, i) => { d[i * 4] = v; d[i * 4 + 1] = v; d[i * 4 + 2] = v; d[i * 4 + 3] = 255; });
  return d;
}

// Brute-force mean/stddev over the same clipped window _windowStats
// computes via the integral image — the independent reference this
// suite checks the O(1) summed-area-table path against.
function bruteForceStats(values, w, h, cx, cy, r) {
  const x0 = Math.max(0, cx - r), y0 = Math.max(0, cy - r);
  const x1 = Math.min(w - 1, cx + r), y1 = Math.min(h - 1, cy + r);
  let sum = 0, sumSq = 0, n = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const v = values[y * w + x];
      sum += v; sumSq += v * v; n++;
    }
  }
  const mean = sum / n;
  return { mean, std: Math.sqrt(Math.max(0, sumSq / n - mean * mean)) };
}

test('Clean Scan median keeps one-pixel strokes in four directions but removes isolated dust', () => {
  const width = 21, height = 21, center = 10 * width + 10;
  for (const step of [1, width, width - 1, width + 1]) {
    const pixels = new Array(width * height).fill(238);
    for (let i = -4; i <= 4; i++) pixels[center + i * step] = 150;
    pixels[3 * width + 3] = 45;
    const source = fakeRGBA(pixels);
    const filtered = _medianFilterGray(source, width, height, true);
    for (let i = -4; i <= 4; i++) expect(filtered[center + i * step]).toBe(150);
    expect(filtered[3 * width + 3]).toBe(238);
    expect(_medianFilterGray(source, width, height)[center]).toBe(238);
  }
});

test('Clean Scan median leaves the two sides of a paper shadow on the denoise path', () => {
  const width = 15, height = 15;
  const pixels = Array.from({ length: width * height }, (_, i) => i % width < 7 ? 160 : 238);
  pixels[7 * width + 7] = 156;
  const source = fakeRGBA(pixels);
  const baseline = _medianFilterGray(source, width, height);
  const filtered = _medianFilterGray(source, width, height, true);
  expect(filtered.every((value, index) => value === baseline[index])).toBe(true);
});

test('Clean Scan restores faint ink only where the source has multiple stroke directions', () => {
  const width = 72, height = 40;
  const values = new Array(width * height).fill(238);
  for (let x = 8; x < 21; x++) values[9 * width + x] = 226;
  for (let y = 14; y < 25; y++) values[y * width + 14] = 226;
  for (let y = 3; y < 30; y++) values[y * width + 50] = 226;
  values[16 * width + 23] = 220;
  const layer = _faintInkLayer(width, height);
  _medianFilterGray(fakeRGBA(values), width, height, true, layer);
  const fallback = (x, y, strength) => _recoverFaintInk(layer, x, y, y * width + x, strength);
  expect(fallback(14, 9, 0.5)).toBe(219);
  expect(fallback(14, 18, 1)).toBe(231);
  expect(fallback(23, 16, 0.5)).toBe(255);
  expect(fallback(50, 18, 0.5)).toBe(255);
  expect(fallback(9, 10, 0.5)).toBe(255);
  const existingInk = new Uint8Array(values.length);
  existingInk[8 * width + 14] = 1;
  expect(_recoverFaintInk(layer, 14, 9, 9 * width + 14, 0.5, existingInk, width)).toBe(255);
});

test('Clean Scan keeps ordinary output in a tile whose strokes mostly survived', () => {
  const width = 64, height = 32;
  const layer = _faintInkLayer(width, height);
  const mask = new Uint8Array(width * height);
  layer.tiles.fill(3);
  for (let i = 2; i < 18; i++) {
    const left = width * 8 + i;
    const right = left + 32;
    layer.contrast[left] = layer.contrast[right] = 20;
    if (i < 13) mask[left] = 1;
    if (i < 6) mask[right] = 1;
  }
  _selectFaintInkTiles(layer, mask, width);
  expect(_recoverFaintInk(layer, 17, 8, width * 8 + 17, 0.5)).toBe(255);
  expect(_recoverFaintInk(layer, 49, 8, width * 8 + 49, 0.5)).toBe(195);
});

console.log('\n🧼 cleanScanWorker — _buildIntegralImage / _windowStats:');

test('uniform image: local mean equals the constant value, stddev is 0', () => {
  const w = 10, h = 10;
  const values = Array(w * h).fill(200);
  const ii = _buildIntegralImage(fakeRGBA(values), w, h);
  const { mean, std } = _windowStats(ii, 5, 5, 3);
  expect(mean).toBeCloseTo(200);
  expect(std).toBeCloseTo(0);
});

test('matches brute-force mean/stddev on a random grid, interior window (no clipping)', () => {
  const w = 20, h = 20;
  const values = Array.from({ length: w * h }, () => Math.floor(Math.random() * 256));
  const ii = _buildIntegralImage(fakeRGBA(values), w, h);
  const { mean, std } = _windowStats(ii, 10, 10, 4);
  const ref = bruteForceStats(values, w, h, 10, 10, 4);
  expect(mean).toBeCloseTo(ref.mean, 1e-6);
  expect(std).toBeCloseTo(ref.std, 1e-6);
});

test('matches brute-force stats at a corner, where the window must clip to the image edge', () => {
  const w = 20, h = 20;
  const values = Array.from({ length: w * h }, () => Math.floor(Math.random() * 256));
  const ii = _buildIntegralImage(fakeRGBA(values), w, h);
  const { mean, std } = _windowStats(ii, 0, 0, 5);
  const ref = bruteForceStats(values, w, h, 0, 0, 5);
  expect(mean).toBeCloseTo(ref.mean, 1e-6);
  expect(std).toBeCloseTo(ref.std, 1e-6);
});

test('the whole point of a LOCAL window: a dark patch surrounded by light reads differently near vs far from it', () => {
  // 30x30, all 240 (bright page) except a 6x6 dark block (200..210) in
  // the top-left — same idea as real ink on paper. A pixel just inside
  // the dark block should see a low local mean; a pixel far away in the
  // bright region should see a local mean near the page's own brightness
  // — exactly the property a single global threshold can't express.
  const w = 30, h = 30;
  const values = Array(w * h).fill(240);
  for (let y = 2; y < 8; y++) for (let x = 2; x < 8; x++) values[y * w + x] = 200;
  const ii = _buildIntegralImage(fakeRGBA(values), w, h);
  const nearDark = _windowStats(ii, 4, 4, 3);
  const farBright = _windowStats(ii, 25, 25, 3);
  expect(nearDark.mean).toBeLessThan(farBright.mean);
  expect(farBright.std).toBeCloseTo(0);
});

// _darkRegionMask: a 480×480 page, background `bg`, with "letters" — short
// strokes of value `ink`, 2 px wide and 12 tall, as text is — in rows; `box` limits background and letters to a
// rectangle (the rest white paper with dark letters).
function page({ bg, ink, box = [0, 0, 480, 480], letters = true }) {
  const w = 480, h = 480, v = new Array(w * h).fill(255);
  const [bx0, by0, bx1, by1] = box;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const inBox = x >= bx0 && x < bx1 && y >= by0 && y < by1;
    const letter = letters && y % 24 < 12 && x % 10 < 2 && x > 20 && x < 460;
    v[y * w + x] = inBox ? (letter ? ink : bg) : (letter ? 20 : 255);
  }
  return { d: fakeRGBA(v), w, h };
}
const share = (mask, w, [x0, y0, x1, y1]) => { let k = 0, n = 0; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { n++; k += mask[y * w + x]; } return k / n; };

console.log('\n🌑 _darkRegionMask (light text on a dark background):');

test('a dark page with light letters: the whole page is turned', () => {
  const { d, w, h } = page({ bg: 30, ink: 235 });
  const m = _darkRegionMask(d, w, h);
  expect(share(m, w, [0, 0, 480, 480])).toBeGreaterThan(0.99);
});

test('an ordinary page (dark letters on white): nothing found', () => {
  const { d, w, h } = page({ bg: 255, ink: 20 });
  expect(_darkRegionMask(d, w, h)).toBe(null);
});

test('a dark area without light letters (a photo, a desk): nothing found', () => {
  const { d, w, h } = page({ bg: 25, ink: 25, box: [60, 60, 420, 300] });
  expect(_darkRegionMask(d, w, h)).toBe(null);
});

test('a dark box with light letters on a white page: the box is turned, the paper around it is not', () => {
  const { d, w, h } = page({ bg: 15, ink: 240, box: [100, 100, 380, 340] });
  const m = _darkRegionMask(d, w, h);
  expect(share(m, w, [110, 110, 370, 330])).toBeGreaterThan(0.99);
  expect(share(m, w, [0, 400, 480, 480])).toBe(0);
  expect(share(m, w, [0, 0, 480, 80])).toBe(0);
});

test('a dark area with light letters AND a photograph (patches of grey): left as it is', () => {
  const { d, w, h } = page({ bg: 25, ink: 235 });
  // a "photo" in the lower half: patches of grey 20 px wide, between background and letters
  for (let y = 260; y < 460; y++) for (let x = 40; x < 440; x++) {
    const g = ((x / 20 | 0) + (y / 20 | 0)) % 2 ? 75 : 25;
    const i = (y * w + x) * 4; d[i] = d[i + 1] = d[i + 2] = g;
  }
  expect(_darkRegionMask(d, w, h)).toBe(null);
});

// ── Faster blur and median: the very same values (2026-12-30) ──────────
// The window-by-window versions they replaced, kept here as the reference.
function refBoxBlur(data, w, h, radius) {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let sum = 0, count = 0;
    for (let dy = -radius; dy <= radius; dy++) { const ny = y + dy; if (ny < 0 || ny >= h) continue;
      for (let dx = -radius; dx <= radius; dx++) { const nx = x + dx; if (nx < 0 || nx >= w) continue; sum += data[(ny * w + nx) * 4]; count++; } }
    out[y * w + x] = sum / count;
  }
  return out;
}
function refMedian(data, w, h) {   // plain median (preserveStrokes off), every pixel
  const out = new Uint8ClampedArray(w * h); const win = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    win.length = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const nx = x + dx, ny = y + dy; if (nx >= 0 && nx < w && ny >= 0 && ny < h) win.push(data[(ny * w + nx) * 4]); }
    win.sort((a, b) => a - b); out[y * w + x] = win[win.length >> 1];
  }
  return out;
}
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
function rgba(w, h, levels) { const d = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < w * h; i++) d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = Math.floor(rnd() * levels) * Math.floor(256 / levels); return d; }
const SIZES = [[1, 1], [2, 3], [3, 2], [5, 1], [1, 7], [4, 4], [9, 6], [37, 23], [128, 64]];
test('box blur: the very same Float32 values as the window-by-window sum, every size and radius', () => {
  for (const [w, h] of SIZES) for (const r of [1, 2, 3, 8]) for (const levels of [2, 7, 256]) {
    const d = rgba(w, h, levels), a = refBoxBlur(d, w, h, r), b = _boxBlurGray(d, w, h, r);
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) throw new Error(`${w}x${h} r${r} levels${levels} pixel ${i}: ${a[i]} vs ${b[i]}`);
  }
});
test('median: the very same value as a full sort of the 3×3 window, every size (ties included)', () => {
  for (const [w, h] of SIZES) for (const levels of [2, 3, 256]) for (let k = 0; k < 4; k++) {
    const d = rgba(w, h, levels), a = refMedian(d, w, h), b = _medianFilterGray(d, w, h, false);
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) throw new Error(`${w}x${h} levels${levels} pixel ${i}: ${a[i]} vs ${b[i]}`);
  }
});

// ── Small text → Clean Scan at 216 dpi (2027-01-01) ─────────────────────
// Bands of dark rows stand for text lines; the detector returns their height.
function bandsImage(w, lines, lineH, gap, { red = false } = {}) {
  const h = lines * (lineH + gap) + gap, d = new Uint8ClampedArray(w * h * 4).fill(235);
  for (let k = 0; k < lines; k++) for (let y = gap + k * (lineH + gap); y < gap + k * (lineH + gap) + lineH; y++)
    for (let x = 0; x < w; x += 3) { const i = (y * w + x) * 4; d[i] = red ? 210 : 30; d[i + 1] = red ? 30 : 30; d[i + 2] = red ? 35 : 30; }
  return { d, w, h };
}
test('line height: 8 lines of 14 px → 14 (small at 144 dpi); 26 px lines → 26 (not small)', () => {
  const a = bandsImage(300, 8, 14, 10); expect(lineHeightPx(a.d, a.w, a.h)).toBe(14);
  const b = bandsImage(300, 8, 26, 14); expect(lineHeightPx(b.d, b.w, b.h)).toBe(26);
  expect(14 < CS_SMALL_LINE_PX).toBe(true); expect(26 < CS_SMALL_LINE_PX).toBe(false);
});
test('line height: red ink (a seal) is no text line; fewer than 5 lines decide nothing', () => {
  const red = bandsImage(300, 8, 14, 10, { red: true }); expect(lineHeightPx(red.d, red.w, red.h)).toBe(null);
  const few = bandsImage(300, 3, 14, 10); expect(lineHeightPx(few.d, few.w, few.h)).toBe(null);
});

console.log('\n' + '─'.repeat(50));
console.log(`cleanScanWorker integration tests: ${passed + failed} | ✓ ${passed} | ${failed} failed`);
if (failed > 0) process.exit(1);
