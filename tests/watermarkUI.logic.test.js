// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors

import '../js/watermarkGeometry.js';
import '../js/watermarkWrap.js';

const { imageLayout, textLayout, visiblePage } = globalThis.pdfreeWatermarkGeometry;

let passed = 0, failed = 0;

function test(name, fn) {
  try {
    const r = fn();
    if (r instanceof Promise) {
      r.then(() => { console.log(`  ✓ ${name}`); passed++; })
       .catch(e => { console.error(`  ✗ ${name}\n    ${e.message}`); failed++; });
    } else {
      console.log(`  ✓ ${name}`); passed++;
    }
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e.message}`); failed++;
  }
}

function expect(actual) {
  return {
    toBe:              (e) => { if (actual !== e)  throw new Error(`Expected ${JSON.stringify(e)}, got ${JSON.stringify(actual)}`); },
    toEqual:           (e) => { if (JSON.stringify(actual) !== JSON.stringify(e)) throw new Error(`Expected ${JSON.stringify(e)}, got ${JSON.stringify(actual)}`); },
    toBeTruthy:        ()  => { if (!actual)       throw new Error(`Expected truthy, got ${JSON.stringify(actual)}`); },
    toBeFalsy:         ()  => { if (actual)        throw new Error(`Expected falsy, got ${JSON.stringify(actual)}`); },
    toBeNull:          ()  => { if (actual !== null) throw new Error(`Expected null, got ${JSON.stringify(actual)}`); },
    toBeCloseTo:       (e, p = 5) => {
      const d = Math.abs(actual - e);
      if (d >= Math.pow(10, -p) / 2) throw new Error(`Expected ~${e}, got ${actual}`);
    },
    toContain:         (v) => { if (!actual.includes(v)) throw new Error(`Expected to contain ${JSON.stringify(v)}, got ${JSON.stringify(actual)}`); },
    toHaveLength:      (n) => { if (actual.length !== n)  throw new Error(`Expected length ${n}, got ${actual.length}`); },
    toBeGreaterThan:   (n) => { if (actual <= n)  throw new Error(`Expected ${actual} > ${n}`); },
    toBeLessThan:      (n) => { if (actual >= n)  throw new Error(`Expected ${actual} < ${n}`); },
    toBeLessThanOrEqualTo: (n) => { if (actual > n) throw new Error(`Expected ${actual} <= ${n}`); },
    toBeGreaterThanOrEqualTo: (n) => { if (actual < n) throw new Error(`Expected ${actual} >= ${n}`); },
  };
}

// ── Pure copies from watermarkUI.js ───────────────────────────

// Color map — copied verbatim from watermarkUI.js
const COLOR_MAP = {
  gray: 'rgba(128,128,128,',
  red:  'rgba(200,0,0,',
  blue: 'rgba(0,60,200,',
};

// Attribute-safe HTML escaping — copied from watermarkUI.js
function _escAttr(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// Opacity normalization: slider integer (0–100) → PDF decimal (0–1)
function normalizeOpacity(sliderValue) {
  return sliderValue / 100;
}

// Opacity display: internal decimal → percentage string label
function opacityDisplay(opacity) {
  return Math.round(opacity * 100) + '%';
}

// Build full rgba() color string (as used in preview and PDF)
function buildColor(colorName, opacity) {
  return (COLOR_MAP[colorName] || COLOR_MAP.gray) + opacity + ')';
}

// Validate watermark params — copied from toolRegistrations.js
function validateWatermark(p) {
  return !p.text?.trim() ? 'Please enter watermark text' : null;
}

// Font size parse with radix + NaN fallback — from watermarkUI.js
function parseFontSize(rawValue, fallback = 40) {
  return parseInt(rawValue, 10) || fallback;
}

// Default params shape (mirrors getWatermarkParams() at module initialisation)
function defaultParams() {
  return {
    text:     'CONFIDENTIAL',
    opacity:  0.3,
    position: 'center',
    fontSize: 40,
    color:    'gray',
  };
}

// Geometry tests exercise the same code as the preview and both PDF exports.
const textOptions = {
  width: 595, height: 842, text: 'WATERMARK', fontSize: 40,
  measure: line => ({ width: line.length * 0.6, left: -line.length * 0.3,
    right: line.length * 0.3, top: 0.8, bottom: -0.25 }),
};

for (const [position, y, deg] of [['center', 421, -25], ['top', 792, 0], ['bottom', 30, 0]]) {
  test(`${position}: a short text keeps its anchor, size and default angle`, () => {
    const layout = textLayout({ ...textOptions, position });
    expect(layout.anchors).toEqual([{ x: 297.5, y }]);
    expect(layout.size).toBe(40);
    expect(layout.deg).toBe(deg);
  });
}

for (const [position, rotation, page] of [
  ['tile', 'auto', { width: 595, height: 842 }],
  ['tile', '45', { width: 145, height: 78, text: 'A'.repeat(60) }],
  ['top', '90', { width: 107, height: 96, text: 'A long watermark with several words' }],
  ['bottom', '270', { width: 137, height: 70, text: 'A'.repeat(60) }],
]) {
  test(`${position}, ${rotation}: the whole text stays inside the page`, () => {
    const { width, height } = page;
    const { anchors, lines, offset, size } = textLayout({ ...textOptions, ...page, position, rotation });
    expect(anchors.length).toBeGreaterThan(rotation === 'auto' ? 2 : 0);
    if (rotation === 'auto') expect(size).toBe(28);
    for (const anchor of anchors) {
      for (const { ink, baseline } of lines) {
        for (const x of [ink.left, ink.right]) {
          for (const y of [ink.bottom, ink.top]) {
            const [dx, dy] = offset(x * size, baseline + y * size);
            expect(anchor.x + dx).toBeGreaterThan(3.99);
            expect(anchor.x + dx).toBeLessThan(width - 3.99);
            expect(anchor.y + dy).toBeGreaterThan(3.99);
            expect(anchor.y + dy).toBeLessThan(height - 3.99);
          }
        }
      }
    }
  });
}

for (const [turn, size, origin, opposite] of [
  [0, [170, 85], [30, 45], [200, 130]],
  [90, [85, 170], [200, 45], [30, 130]],
  [180, [170, 85], [200, 130], [30, 45]],
  [270, [85, 170], [30, 130], [200, 45]],
]) {
  test(`visible box: clips CropBox to offset MediaBox at ${turn}°`, () => {
    const { width, height, at } = visiblePage({
      getMediaBox: () => ({ x: 30, y: -20, width: 200, height: 150 }),
      getCropBox: () => ({ x: 0, y: 45, width: 200, height: 150 }),
      getRotation: () => ({ angle: turn }),
    });
    expect([width, height]).toEqual(size);
    expect(at(0, 0)).toEqual(origin);
    expect(at(width, height)).toEqual(opposite);
  });
}

test('visible box: falls back to MediaBox when CropBox is disjoint', () => {
  const { width, height, at } = visiblePage({
    getMediaBox: () => ({ x: -30, y: -20, width: 200, height: 150 }),
    getCropBox: () => ({ x: 500, y: 45, width: 200, height: 150 }),
    getRotation: () => ({ angle: 0 }),
  });
  expect([width, height]).toEqual([200, 150]);
  expect(at(0, 0)).toEqual([-30, -20]);
});

for (const position of ['center', 'top', 'bottom', 'tile']) {
  test(`${position}: a tall logo fits without distorting or clipping`, () => {
    const items = imageLayout({ width: 320, height: 100, size: 0.5, aspect: 5, position });
    expect(items.length).toBeGreaterThan(position === 'tile' ? 1 : 0);
    for (const { x, y, width, height } of items) {
      expect(height / width).toBeCloseTo(5);
      expect(x).toBeGreaterThan(3.99);
      expect(y).toBeGreaterThan(3.99);
      expect(x + width).toBeLessThan(316.01);
      expect(y + height).toBeLessThan(96.01);
    }
  });
}

// ── _escAttr ──────────────────────────────────────────────────

console.log('\n_escAttr (attribute-safe HTML escaping):');

test('plain string passes through unchanged', () => expect(_escAttr('hello world')).toBe('hello world'));
test('& → &amp;',                            () => expect(_escAttr('a&b')).toBe('a&amp;b'));
test('" → &quot;',                           () => expect(_escAttr('"quoted"')).toBe('&quot;quoted&quot;'));
test('< → &lt;',                             () => expect(_escAttr('<tag>')).toBe('&lt;tag&gt;'));
test('> → &gt;',                             () => expect(_escAttr('a>b')).toBe('a&gt;b'));
test('null → ""',                            () => expect(_escAttr(null)).toBe(''));
test('undefined → ""',                       () => expect(_escAttr(undefined)).toBe(''));
test('number coerced to string',             () => expect(_escAttr(42)).toBe('42'));
test('empty string stays empty',             () => expect(_escAttr('')).toBe(''));
test('XSS payload fully escaped', () => {
  const r = _escAttr('<img src=x onerror="alert(1)">');
  expect(r).toContain('&lt;');
  expect(r).toContain('&gt;');
  expect(r).toContain('&quot;');
});
test('text with all special chars', () => {
  expect(_escAttr('a&b"c<d>e')).toBe('a&amp;b&quot;c&lt;d&gt;e');
});
test('Unicode passthrough (no escaping needed)', () => {
  expect(_escAttr('Ünïcödé 汉字 العربية')).toBe('Ünïcödé 汉字 العربية');
});
test('emoji passthrough',  () => expect(_escAttr('🔒 DRAFT 🔒')).toBe('🔒 DRAFT 🔒'));

// ── Opacity normalisation ─────────────────────────────────────

console.log('\nOpacity normalisation (slider → decimal):');

test('30 → 0.30', () => expect(normalizeOpacity(30)).toBeCloseTo(0.30));
test('5  → 0.05', () => expect(normalizeOpacity(5)).toBeCloseTo(0.05));
test('80 → 0.80', () => expect(normalizeOpacity(80)).toBeCloseTo(0.80));
test('100 → 1.00', () => expect(normalizeOpacity(100)).toBeCloseTo(1.00));
test('0 → 0.00',  () => expect(normalizeOpacity(0)).toBeCloseTo(0.00));
test('50 → 0.50', () => expect(normalizeOpacity(50)).toBeCloseTo(0.50));

// ── Opacity display ───────────────────────────────────────────

console.log('\nOpacity display (decimal → label string):');

test('0.3 → "30%"',  () => expect(opacityDisplay(0.3)).toBe('30%'));
test('0.05 → "5%"',  () => expect(opacityDisplay(0.05)).toBe('5%'));
test('0.80 → "80%"', () => expect(opacityDisplay(0.80)).toBe('80%'));
test('0 → "0%"',     () => expect(opacityDisplay(0)).toBe('0%'));
test('1 → "100%"',   () => expect(opacityDisplay(1)).toBe('100%'));
test('round-trip: slider 30 → 30%', () => {
  expect(opacityDisplay(normalizeOpacity(30))).toBe('30%');
});
test('round-trip: slider 5 → 5%', () => {
  expect(opacityDisplay(normalizeOpacity(5))).toBe('5%');
});

// ── Color construction ────────────────────────────────────────

console.log('\nColor construction (COLOR_MAP + opacity → rgba):');

test('gray at 0.3 → correct rgba string', () =>
  expect(buildColor('gray', 0.3)).toBe('rgba(128,128,128,0.3)'));
test('red at 0.5 → correct rgba string', () =>
  expect(buildColor('red', 0.5)).toBe('rgba(200,0,0,0.5)'));
test('blue at 0.1 → correct rgba string', () =>
  expect(buildColor('blue', 0.1)).toBe('rgba(0,60,200,0.1)'));
test('unknown color falls back to gray', () =>
  expect(buildColor('purple', 0.4)).toBe('rgba(128,128,128,0.4)'));
test('null color falls back to gray', () =>
  expect(buildColor(null, 0.3)).toBe('rgba(128,128,128,0.3)'));
test('opacity=0 produces transparent color', () =>
  expect(buildColor('gray', 0)).toBe('rgba(128,128,128,0)'));
test('opacity=1 produces fully opaque color', () =>
  expect(buildColor('red', 1)).toBe('rgba(200,0,0,1)'));
test('color string starts with rgba(', () => {
  expect(buildColor('blue', 0.5).startsWith('rgba(')).toBeTruthy();
});
test('color string ends with )', () => {
  expect(buildColor('blue', 0.5).endsWith(')')).toBeTruthy();
});

// ── Validation ────────────────────────────────────────────────

console.log('\nValidation (getParams.validate from toolRegistrations):');

test('"CONFIDENTIAL" → null (valid)',          () => expect(validateWatermark({ text: 'CONFIDENTIAL' })).toBeNull());
test('"DRAFT" → null (valid)',                 () => expect(validateWatermark({ text: 'DRAFT' })).toBeNull());
test('"" → error message',                    () => expect(validateWatermark({ text: '' })).toBe('Please enter watermark text'));
test('whitespace-only → error message',       () => expect(validateWatermark({ text: '   ' })).toBe('Please enter watermark text'));
test('null text → error message',             () => expect(validateWatermark({ text: null })).toBe('Please enter watermark text'));
test('undefined text → error message',        () => expect(validateWatermark({ text: undefined })).toBe('Please enter watermark text'));
test('missing text key → error message',      () => expect(validateWatermark({})).toBe('Please enter watermark text'));
test('single char → valid',                   () => expect(validateWatermark({ text: 'X' })).toBeNull());
test('60-char string → valid (max length)',   () => {
  expect(validateWatermark({ text: 'A'.repeat(60) })).toBeNull();
});
test('Unicode text → valid',                  () => expect(validateWatermark({ text: '机密' })).toBeNull());
test('emoji text → valid',                    () => expect(validateWatermark({ text: '🔒 PRIVATE' })).toBeNull());
test('tab-only text → error message',         () => expect(validateWatermark({ text: '\t\t' })).toBe('Please enter watermark text'));

// ── Default params shape ──────────────────────────────────────

console.log('\nDefault params shape (getWatermarkParams() output):');

const DEF = defaultParams();

test('text defaults to "CONFIDENTIAL"',   () => expect(DEF.text).toBe('CONFIDENTIAL'));
test('opacity defaults to 0.3',           () => expect(DEF.opacity).toBeCloseTo(0.3));
test('position defaults to "center"',     () => expect(DEF.position).toBe('center'));
test('fontSize defaults to 40',           () => expect(DEF.fontSize).toBe(40));
test('color defaults to "gray"',          () => expect(DEF.color).toBe('gray'));
test('has exactly 5 keys', () => {
  expect(Object.keys(DEF)).toHaveLength(5);
});
test('opacity is a number in range [0, 1]', () => {
  expect(DEF.opacity >= 0 && DEF.opacity <= 1).toBeTruthy();
});
test('fontSize is within allowed range [16, 80]', () => {
  expect(DEF.fontSize >= 16 && DEF.fontSize <= 80).toBeTruthy();
});
test('position is one of the 4 valid values', () => {
  expect(['center', 'top', 'bottom', 'tile'].includes(DEF.position)).toBeTruthy();
});
test('color is one of the 3 valid values', () => {
  expect(['gray', 'red', 'blue'].includes(DEF.color)).toBeTruthy();
});

// ── Font size parsing (parseInt fix) ─────────────────────────

console.log('\nFont size parsing (parseInt with radix + NaN fallback):');

test('"40" → 40',          () => expect(parseFontSize('40')).toBe(40));
test('"16" → 16 (min)',    () => expect(parseFontSize('16')).toBe(16));
test('"80" → 80 (max)',    () => expect(parseFontSize('80')).toBe(80));
test('"36" → 36',          () => expect(parseFontSize('36')).toBe(36));
test('NaN string → 40 (fallback)', () => expect(parseFontSize('abc')).toBe(40));
test('empty string → 40 (fallback)', () => expect(parseFontSize('')).toBe(40));
test('"0" → 40 (falsy 0 → fallback)', () => expect(parseFontSize('0')).toBe(40));
test('custom fallback used on NaN', () => expect(parseFontSize('xyz', 24)).toBe(24));
test('integer number passed as string', () => expect(parseFontSize('52')).toBe(52));
test('leading zeros: "040" → 40 (base 10 explicit)', () => expect(parseFontSize('040')).toBe(40));

// ── Edge cases ────────────────────────────────────────────────

console.log('\nEdge cases:');

test('opacity 0 → rgba string is transparent', () => {
  expect(buildColor('gray', 0)).toContain(',0)');
});
test('opacity 1 → fully opaque', () => {
  expect(buildColor('red', 1)).toBe('rgba(200,0,0,1)');
});
test('escaping "CONFIDENTIAL" has no special chars', () => {
  expect(_escAttr('CONFIDENTIAL')).toBe('CONFIDENTIAL');
});
test('escaping text with ampersand (e.g. "R&D")', () => {
  expect(_escAttr('R&D')).toBe('R&amp;D');
});
test('very long text validates as valid (no length check in validate)', () => {
  expect(validateWatermark({ text: 'X'.repeat(200) })).toBeNull();
});
test('text with leading/trailing spaces is valid (trim only for empty check)', () => {
  expect(validateWatermark({ text: '  DRAFT  ' })).toBeNull();
});
test('RTL text validates as valid', () => {
  expect(validateWatermark({ text: 'سري' })).toBeNull();
});
test('newline-only text → error (trims to empty)', () => {
  expect(validateWatermark({ text: '\n\n' })).toBe('Please enter watermark text');
});
test('zero opacity round-trips correctly', () => {
  expect(opacityDisplay(normalizeOpacity(0))).toBe('0%');
});
// ── Summary ───────────────────────────────────────────────────

setTimeout(() => {
  console.log(`\n${'─'.repeat(50)}`);
  console.log(`Tests: ${passed + failed} | ✓ ${passed} | ${failed > 0 ? '✗ ' + failed : '0 failed'}`);
  if (failed > 0) process.exit(1);
}, 50);
