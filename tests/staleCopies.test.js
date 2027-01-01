// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2027 PDFree Contributors

// ============================================================
//  tests/staleCopies.test.js — js/staleCopies.js: a file whose xref names an
//  older copy of an object than the last one in the file (pdf-lib reads the
//  last: empty pages, 2027-01-01) is found; files saved with ordinary
//  updates (signatures) are not. The fixture: tests/fixtures/repair/
//  make-stale-copy.py. The whole flow in a browser: tests/e2e/repair.e2e.mjs.
// ============================================================

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { hasUpdate, staleObjectCopies } from '../js/staleCopies.js';

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const read = name => new Uint8Array(fs.readFileSync(path.join(FIX, name)));

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); failed++; }
}
function expect(actual) {
  return { toBe: e => { if (actual !== e) throw new Error(`Expected ${JSON.stringify(e)}, got ${JSON.stringify(actual)}`); } };
}

console.log('\nstaleCopies:');
await test('the content of pages 1-2 named by the xref is not the last copy in the file: 2 stale objects', async () => {
  const bytes = read('repair/stale-copy.pdf');
  expect(await hasUpdate(new Blob([bytes]))).toBe(true);
  expect(await staleObjectCopies(bytes)).toBe(2);
});
await test('signed files (incremental updates, xref streams or tables) have no stale copy', async () => {
  for (const name of ['signed/signed-one.pdf', 'signed/signed-two.pdf', 'signed/signed-certified.pdf']) {
    const bytes = read(name);
    expect(await hasUpdate(new Blob([bytes]))).toBe(true);
    expect(await staleObjectCopies(bytes)).toBe(0);
  }
});
await test('a file saved once has no update and is not scanned', async () => {
  const bytes = read('nup/five-pages.pdf');
  expect(await hasUpdate(new Blob([bytes]))).toBe(false);
  expect(await staleObjectCopies(bytes)).toBe(0);
});
await test('a damaged file (junk after startxref) is no error, only no verdict', async () => {
  expect(await staleObjectCopies(read('repair/bad-startxref.pdf'))).toBe(0);
});

console.log(`\n${'─'.repeat(40)}\nTests: ${passed + failed} | ✓ ${passed} | ${failed} failed`);
if (failed > 0) process.exit(1);
