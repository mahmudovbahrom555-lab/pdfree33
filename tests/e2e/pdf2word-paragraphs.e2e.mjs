// SPDX-License-Identifier: AGPL-3.0-only
// ============================================================
//  tests/e2e/pdf2word-paragraphs.e2e.mjs — PDF to Word keeps a paragraph set at
//  double spacing one paragraph, aligned left or justified (2026-12-22).
//
//  tests/fixtures/pdf2word/double-{ragged,justified}.pdf (make-double-spaced.py):
//  four paragraphs of 12 pt text at 27.6 pt leading, first lines indented.
//  Justified text came back right since C47 (2026-12-03); text aligned left
//  came back one line per paragraph on pdfree.io (37 for 8 on a longer copy) —
//  its wrapped lines stop 2–3 em short of the column's edge.
//  Run: node tests/e2e/pdf2word-paragraphs.e2e.mjs   (dist/ on :8934)
// ============================================================

import { chromium } from 'playwright';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE_URL = process.env.PDFREE_BASE_URL || 'http://localhost:8934';

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); failed++; }
}

const browser = await chromium.launch();
async function paragraphs(fixture) {
  const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
  await page.addInitScript(() => {
    const orig = URL.createObjectURL.bind(URL);
    URL.createObjectURL = b => { if (b instanceof Blob && /officedocument/.test(b.type)) window.__docx = b; return orig(b); };
  });
  await page.goto(BASE_URL + '/pdf-to-word/', { waitUntil: 'load' });
  await page.setInputFiles('#fileInput', path.join(__dirname, '..', 'fixtures', 'pdf2word', fixture));
  await page.waitForFunction(() => !document.querySelector('#mergeBtn')?.disabled, null, { timeout: 30000 });
  await page.waitForTimeout(1500);
  await page.click('#mergeBtn');
  await page.waitForFunction(() => window.__docx, null, { timeout: 90000 });
  const paras = await page.evaluate(async () => {
    await (await import('/js/lazyLibs.js')).loadJSZip();
    const zip = await window.JSZip.loadAsync(await window.__docx.arrayBuffer());
    const xml = await zip.file('word/document.xml').async('string');
    return [...xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)].map(m => [...m[0].matchAll(/<w:t[^>]*>([^<]*)/g)].map(t => t[1]).join('').trim()).filter(Boolean);
  });
  await page.context().close();
  return paras;
}

console.log(`\npdf2word — paragraphs at double spacing E2E (${BASE_URL}):`);
try {
  for (const [fixture, label] of [['double-ragged.pdf', 'aligned left'], ['double-justified.pdf', 'justified']]) {
    await test(`four paragraphs at double spacing, ${label}, come back as four`, async () => {
      const paras = await paragraphs(fixture);
      if (paras.length !== 4) throw new Error(`${paras.length} paragraphs: ${paras.map(p => '«…' + p.slice(-30) + '»').join(' ')}`);
      paras.forEach((p, i) => {
        if (!p.startsWith(['The committee met', 'Its findings', 'Several respondents', 'In conclusion'][i]) || !p.endsWith(`End of paragraph ${i + 1}.`)) throw new Error(`paragraph ${i + 1}: ${p}`);
      });
    });
  }
} finally {
  await browser.close();
}
console.log(`\n${'─'.repeat(40)}`);
console.log(`Tests: ${passed + failed} | ✓ ${passed} | ${failed} failed`);
if (failed > 0) process.exit(1);
