// SPDX-License-Identifier: AGPL-3.0-only
// A synthetic PDF with correctly drawn Persian glyphs whose ToUnicode names
// one letter U+FFFD. No user document or font is copied into the fixture.
// Run: node tests/fixtures/pdf2ppt/make-unmapped.mjs
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts, PDFName, PDFRawStream, decodePDFRawStream, rgb } from 'pdf-lib';

const root = new URL('../../../', import.meta.url);
// The same official fontkit build the browser uses; no extra dependency.
const mod = { exports: {} };
vm.runInNewContext(fs.readFileSync(new URL('js/vendor/fontkit.umd.js', root), 'utf8'), {
  module: mod, exports: mod.exports, TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, DataView,
  setTimeout, clearTimeout,
});
const doc = await PDFDocument.create();
doc.registerFontkit(mod.exports);
const arabic = await doc.embedFont(fs.readFileSync(new URL('js/vendor/noto/notosansarabic-v33.ttf', root)), { subset: true });
const latin = await doc.embedFont(StandardFonts.Helvetica);
const page = doc.addPage([600, 400]);
page.drawRectangle({ x: 0, y: 0, width: 600, height: 400, color: rgb(1, 1, 1) });
page.drawText('Keep this line editable 2026', { x: 40, y: 340, font: latin, size: 18 });
page.drawText('سلام فارسی ۱۳۹۸', { x: 300, y: 250, font: arabic, size: 20 });
page.drawText('Normal text below the preserved line', { x: 40, y: 170, font: latin, size: 18 });
await doc.flush();
let changed = false;
for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
  if (!(obj instanceof PDFRawStream) || obj.dict.has(PDFName.of('Subtype'))) continue;
  let text;
  try { text = new TextDecoder().decode(decodePDFRawStream(obj).decode()); } catch { continue; }
  if (!text.includes('beginbfchar')) continue;
  const next = text.replace(/(<[0-9a-f]+>\s*)<0633>/gi, '$1<FFFD>');
  if (next === text) continue;
  doc.context.assign(ref, doc.context.flateStream(next));
  changed = true;
}
if (!changed) throw new Error('No seen was mapped: the regression fixture would not exercise the bug');
const output = new URL('unmapped-persian.pdf', import.meta.url);
fs.writeFileSync(output, await doc.save());
console.log('wrote', fileURLToPath(output));
