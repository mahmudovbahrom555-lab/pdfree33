// ============================================================
//  tests/utils.test.js — Unit tests for utils.js
//  Запуск: node --experimental-vm-modules tests/utils.test.js
//  Или через Vitest/Jest (подключи как ES module)
// ============================================================

// Минимальный test runner (без зависимостей)
let passed = 0, failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (e) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${e.message}`);
    failed++;
  }
}

function expect(actual) {
  return {
    toBe:      (expected) => { if (actual !== expected) throw new Error(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`); },
    toContain: (str)      => { if (!actual.includes(str)) throw new Error(`Expected "${actual}" to contain "${str}"`); },
    toBeTruthy:()         => { if (!actual) throw new Error(`Expected truthy, got ${actual}`); },
    toBeFalsy: ()         => { if (actual)  throw new Error(`Expected falsy, got ${actual}`); },
  };
}

// ── Mock DOM для fmtSize и esc ──
global.document = {
  createElement: (tag) => {
    let _text = '';
    return {
      get textContent() { return _text; },
      set textContent(v) { _text = v; },
      get innerHTML() {
        // Простая эмуляция HTML-эскейпинга
        return _text.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
      }
    };
  }
};

// Импортируем тестируемые функции (CommonJS-совместимый вариант для node)
// В реальном проекте используй: import { fmtSize, esc, isFileAccepted } from '../js/utils.js'
const { fmtSize, esc, isFileAccepted, throwIfAborted, abortReason, startWatchdog } = await import('../js/utils.js');

// ── fmtSize ────────────────────────────────────────────────
console.log('\nfmtSize:');

test('форматирует байты', ()      => expect(fmtSize(500)).toBe('500 B'));
test('форматирует килобайты', ()  => expect(fmtSize(2048)).toBe('2 KB'));
test('форматирует мегабайты', ()  => expect(fmtSize(1_572_864)).toBe('1.5 MB'));
test('граница KB/MB', ()          => expect(fmtSize(1_048_576)).toBe('1.0 MB'));
test('0 байт', ()                 => expect(fmtSize(0)).toBe('0 B'));

// ── esc (XSS protection) ───────────────────────────────────
console.log('\nesc (XSS):');

test('экранирует <script>',  () => expect(esc('<script>')).toContain('&lt;'));
test('экранирует >',          () => expect(esc('a>b')).toContain('&gt;'));
test('экранирует &',          () => expect(esc('a&b')).toContain('&amp;'));
test('экранирует кавычки',    () => expect(esc('"test"')).toContain('&quot;'));
test('обычная строка без изменений', () => expect(esc('hello world')).toBe('hello world'));
test('пустая строка',         () => expect(esc('')).toBe(''));
test('XSS атака onload',      () => {
  const result = esc('<img onload="alert(1)">');
  expect(result).toContain('&lt;');
});

// ── isFileAccepted ─────────────────────────────────────────
console.log('\nisFileAccepted:');

const MIME_MAP = {
  '.pdf':           ['application/pdf'],
  '.jpg,.jpeg,.png':['image/jpeg', 'image/png'],
};

function makeFile(name, type) {
  return { name, type };
}

test('принимает PDF по MIME',              () => expect(isFileAccepted(makeFile('doc.pdf', 'application/pdf'), '.pdf', MIME_MAP)).toBeTruthy());
test('принимает PDF по расширению',        () => expect(isFileAccepted(makeFile('doc.pdf', ''), '.pdf', MIME_MAP)).toBeTruthy());
test('принимает JPG по MIME',              () => expect(isFileAccepted(makeFile('img.jpg', 'image/jpeg'), '.jpg,.jpeg,.png', MIME_MAP)).toBeTruthy());
test('отклоняет EXE как PDF',              () => expect(isFileAccepted(makeFile('virus.exe', 'application/x-msdownload'), '.pdf', MIME_MAP)).toBeFalsy());
test('отклоняет DOCX как PDF',             () => expect(isFileAccepted(makeFile('doc.docx', 'application/vnd.openxmlformats'), '.pdf', MIME_MAP)).toBeFalsy());
test('отклоняет PDF как image',            () => expect(isFileAccepted(makeFile('doc.pdf', 'application/pdf'), '.jpg,.jpeg,.png', MIME_MAP)).toBeFalsy());
test('пропускает если нет карты для accept',() => expect(isFileAccepted(makeFile('any.xyz', ''), '.xyz', MIME_MAP)).toBeTruthy());

// ── throwIfAborted: AbortSignal.throwIfAborted() is Chrome 100+ — an older
// browser's signal, without it or signal.reason, must still stop the run ──
console.log('\nthrowIfAborted:');
test('a live signal goes on', () => { throwIfAborted({ aborted: false }); throwIfAborted(null); });
test('an aborted signal without throwIfAborted or reason throws an AbortError', () => {
  let err = null;
  try { throwIfAborted({ aborted: true }); } catch (e) { err = e; }
  expect(err?.name).toBe('AbortError');
});
test('the signal\'s own reason is thrown when it has one', () => {
  const reason = new Error('timed out');
  let err = null;
  try { throwIfAborted({ aborted: true, reason }); } catch (e) { err = e; }
  expect(err).toBe(reason);
  expect(abortReason({ aborted: true, reason })).toBe(reason);
});

// ── startWatchdog ──────────────────────────────────────────
// Compress timed out for 14 of 15 people with the tab in the background
// (Analytics, 2026-11-24): a hidden tab's time must not count.
console.log('\nstartWatchdog:');
function fakeDoc(hidden) {
  const listeners = new Set();
  return {
    hidden,
    addEventListener: (type, fn) => listeners.add(fn),
    removeEventListener: (type, fn) => listeners.delete(fn),
    show() { this.hidden = false; for (const fn of [...listeners]) fn(); },
    hide() { this.hidden = true; for (const fn of [...listeners]) fn(); },
    listeners,
  };
}
const wait = ms => new Promise(r => setTimeout(r, ms));
{
  const doc = fakeDoc(false); let fired = 0;
  startWatchdog(() => fired++, 20, doc);
  await wait(40);
  test('a visible tab: fires after its time', () => expect(fired).toBe(1));
}
{
  const doc = fakeDoc(true); let fired = 0;
  startWatchdog(() => fired++, 20, doc);
  await wait(60);
  test('a hidden tab: does not fire however long it stays hidden', () => expect(fired).toBe(0));
  doc.show();
  await wait(10);
  test('back in view: the full time again, not at once', () => expect(fired).toBe(0));
  await wait(25);
  test('back in view and still silent: fires after one full time, not two', () => expect(fired).toBe(1));
  test('no listener left behind', () => expect(doc.listeners.size).toBe(0));
}
{
  const doc = fakeDoc(false); let fired = 0;
  const w = startWatchdog(() => fired++, 30, doc);
  doc.hide(); await wait(10); doc.show(); await wait(30);
  test('hidden for a while, back before the time ran out: that time does not count', () => expect(fired).toBe(0));
  await wait(35);   // due at 60 ms from the start (30 after the return); checked at 75, not on the edge
  test('then a full visible time of silence: fires', () => expect(fired).toBe(1));
  w.stop();
  test('stop: no listener left', () => expect(doc.listeners.size).toBe(0));
}
{
  const doc = fakeDoc(false); let fired = 0;
  const w = startWatchdog(() => fired++, 30, doc);
  await wait(20); w.reset(); await wait(20);
  test('reset: progress restarts the time', () => expect(fired).toBe(0));
  w.stop(); await wait(40);
  test('stop: never fires', () => expect(fired).toBe(0));
}
{
  const doc = fakeDoc(true); let fired = 0;
  const w = startWatchdog(() => fired++, 10, doc);
  await wait(20); w.stop(); doc.show(); await wait(20);
  test('stopped while waiting for the tab: never fires, no listener left', () => {
    expect(fired).toBe(0); expect(doc.listeners.size).toBe(0);
  });
}

// ── deviceSlowness: compress time budgets on a slower device (2026-12-02) ──
{
  const { slownessFrom, cpuBenchmarkMs, deviceSlowness } = await import('../js/utils.js');
  test('slownessFrom: 1 on the reference machine or faster, proportional when slower, at most 6', () => {
    if (slownessFrom(5) !== 1 || slownessFrom(14) !== 1) throw new Error('faster or equal must be 1');
    if (Math.abs(slownessFrom(56) - 4) > 1e-9) throw new Error(`56 ms → ${slownessFrom(56)}`);
    if (slownessFrom(1000) !== 6) throw new Error('capped at 6');
  });
  test('cpuBenchmarkMs is a positive time, and deviceSlowness is measured once', () => {
    const ms = cpuBenchmarkMs();
    if (!(ms > 0 && ms < 5000)) throw new Error(`${ms} ms`);
    const first = deviceSlowness();
    if (!(first >= 1 && first <= 6) || deviceSlowness() !== first) throw new Error(`${first}`);
  });
}

// ── sniffFileType: what a file is by its first bytes (2026-12-04) ──
{
  const { sniffFileType } = await import('../js/utils.js');
  const b = (...xs) => new Uint8Array(xs);
  const ascii = str => new TextEncoder().encode(str);
  test('sniffFileType: JPEG, PNG, WebP and PDF by their first bytes', () => {
    expect(sniffFileType(b(0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10)).ext).toBe('jpg');
    expect(sniffFileType(b(0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)).type).toBe('image/png');
    expect(sniffFileType(ascii('RIFF\x10\x00\x00\x00WEBPVP8 ')).ext).toBe('webp');
    expect(sniffFileType(ascii('%PDF-1.7\n')).type).toBe('application/pdf');
  });
  test('sniffFileType: a PDF header after leading bytes still counts (as _preflightPDF reads it)', () => {
    expect(sniffFileType(ascii('\r\n\x00junk %PDF-1.4\n')).ext).toBe('pdf');
  });
  test('sniffFileType: a Word file, a RIFF that is not WebP, text and nothing are none of them', () => {
    expect(sniffFileType(b(0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1))).toBe(null);
    expect(sniffFileType(ascii('RIFF\x10\x00\x00\x00WAVEfmt '))).toBe(null);
    expect(sniffFileType(ascii('<html><body>%PD F</body></html>'))).toBe(null);
    expect(sniffFileType(new Uint8Array(0))).toBe(null);
  });
}

// ── Summary ────────────────────────────────────────────────
console.log(`\n${'─'.repeat(40)}`);
console.log(`Tests: ${passed + failed} | ✓ ${passed} passed | ${failed > 0 ? '✗ ' + failed + ' failed' : '0 failed'}`);
if (failed > 0) process.exit(1);
