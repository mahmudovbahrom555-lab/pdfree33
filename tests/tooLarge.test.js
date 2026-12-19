// js/analytics.js trackTooLarge: a file over the device's size limit is
// counted (Tool Notice too_large) with its size in a rough band and the limit
// that applied — before 2026-12-19 it was an 8 s toast and nothing else, so
// people pressing Start ten times with a 300 MB file left no trace.
const sent = [];
globalThis.window = globalThis;
Object.defineProperty(globalThis, 'navigator', { value: { webdriver: false, userAgent: 'node' }, configurable: true });
globalThis.location = { pathname: '/merge-pdf/', search: '', hostname: 'pdfree.io' };
globalThis.document = { documentElement: { lang: 'en' }, referrer: '', visibilityState: 'visible', addEventListener() {} };
globalThis.addEventListener = () => {};
globalThis.fetch = async (url, opts) => { sent.push(JSON.parse(opts.body)); return { ok: true }; };
const { trackTooLarge } = await import('../js/analytics.js');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { failed++; console.log(`  ✗ ${name}\n    ${e.message}`); }
}
const MB = 1048576;

console.log('\ntrackTooLarge:');
for (const [bytes, limit, band] of [[319 * MB, 300, '300–500 MB'], [210 * MB, 200, '200–300 MB'], [160 * MB, 150, '100–200 MB'],
  [1.4 * 1024 * MB, 500, '> 1 GB'], [61 * MB, 60, '50–100 MB'], [52 * MB, 50, '50–100 MB']]) {
  test(`${Math.round(bytes / MB)} MB over ${limit} MB → ${band}`, () => {
    trackTooLarge('merge', bytes, limit);
    const flat = JSON.stringify(sent.at(-1));
    if (!/Tool Notice/.test(flat)) throw new Error(`event: ${flat}`);
    for (const want of ['too_large', band, `${limit} MB`, 'merge']) if (!flat.includes(want)) throw new Error(`missing ${want}: ${flat}`);
  });
}
console.log(`\nTests: ${passed + failed} | ✓ ${passed} | ${failed} failed`);
if (failed) process.exit(1);
