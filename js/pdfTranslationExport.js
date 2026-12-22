// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 PDFree Contributors

import { openOriginalPdf, originalLines, planOriginalCopies, prepareOriginalCopy, writeOriginalCopy } from './quickEditOriginal.js';
import { _rasterCover } from './pdf2readCore.js';
import { translatePage } from './pdfTranslationCore.js';

const visibleText = value => value.normalize('NFKC').replace(/\s/gu, '');

function refuseLayout(page) {
  throw Object.assign(new Error('Cannot place the translation within the source layout'), { page });
}

async function translationLines(original, signal) {
  const pages = [];
  const { OPS } = window.pdfjsLib;
  for (let number = 1; number <= original.pdf.numPages; number++) {
    signal.throwIfAborted();
    const page = await original.pdf.getPage(number);
    const [{ items }, operations] = await Promise.all([page.getTextContent(), page.getOperatorList()]);
    const modes = operations.fnArray.flatMap((operator, index) =>
      operator === OPS.setTextRenderingMode ? [operations.argsArray[index][0]] : []);
    const runs = items.filter(item => item.str?.trim());
    // A searchable scan has hidden glyphs over a single picture. Replacing
    // those glyphs leaves the original words visible in the picture.
    const scan = _rasterCover(operations, page.view) >= .5;
    if ((scan && !runs.length) || modes.some(mode => mode >= 3)) refuseLayout(number);
    if (runs.some(item => item.dir === 'rtl')) refuseLayout(number);

    const lines = originalLines(items);
    // Refuse if the line reader would omit unsupported text.
    const sourceGlyphs = visibleText(runs.map(item => item.str).join('')).split('').sort().join('');
    const lineGlyphs = visibleText(lines.map(line => line.text).join('')).split('').sort().join('');
    if (sourceGlyphs !== lineGlyphs || lines.some(line => line.mixed)) refuseLayout(number);
    pages.push(lines.map(line => ({
      type: 'paragraph',
      text: line.text,
      line: { ...line, page: number - 1, maxRight: line.right },
    })));
    page.cleanup();
  }
  return pages;
}

export async function exportTranslatedLayout(file, translator, { signal, onProgress }) {
  const original = await openOriginalPdf(file);
  try {
    signal.throwIfAborted();
    const pages = await translationLines(original, signal);
    const changes = [];
    for (const [index, blocks] of pages.entries()) {
      signal.throwIfAborted();
      onProgress(index + 1, pages.length);
      const translated = await translatePage(blocks, translator, signal);
      for (const { text, line } of translated) {
        if (!/[\p{L}\p{N}]/u.test(line.text) || text === line.text) continue;
        if (!text.trim() || /[\r\n\p{Script=Arabic}\p{Script=Hebrew}]/u.test(text)) refuseLayout(index + 1);
        changes.push({ line, text: text.trim() });
      }
    }
    signal.throwIfAborted();
    if (!changes.length) return file;
    onProgress(null, pages.length);
    const prepared = await prepareOriginalCopy(original, changes.map(change => change.line));
    signal.throwIfAborted();
    const planned = await planOriginalCopies(prepared, [{ recipientIndex: null, changes }], true, () => signal.aborted,
      { readableCjk: true });
    signal.throwIfAborted();
    return await writeOriginalCopy(prepared, planned[0]);
  } finally {
    await original.pdf.destroy();
  }
}
