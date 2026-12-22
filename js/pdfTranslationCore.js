// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 PDFree Contributors

const PAGE_SEPARATOR = '\n\n';
const LETTER = /\p{L}/u;
const COPY_PERMISSION = 16; // PDF.js PermissionFlag.COPY
const isOnlyNumber = /^[\p{N}\s.,+−%‰()\p{Sc}-]+$/u;

export async function readTranslationPages(file, { signal, onProgress, onOcr }) {
  const [{ loadPdfJs }, { _p2wBuildPageData, _rasterCover, _rpBuildPageBlocks }, { createActualTextReader }] = await Promise.all([
    import('./pdfjsLoader.js'),
    import('./pdf2readCore.js'),
    import('./pdfActualText.js'),
  ]);
  const [buffer] = await Promise.all([file.arrayBuffer(), loadPdfJs()]);
  signal.throwIfAborted();

  const task = window.pdfjsLib.getDocument({
    data: new Uint8Array(buffer),
    isEvalSupported: false,
    disableJavaScript: true,
    verbosity: 0,
  });
  let cleanup;
  let ocr;
  const scannedPages = new Set();
  const close = () => { cleanup ??= task.destroy().catch(() => {}); };
  signal.addEventListener('abort', close, { once: true });

  try {
    const pdf = await task.promise;
    const permissions = await pdf.getPermissions();
    signal.throwIfAborted();
    if (permissions && !permissions.includes(COPY_PERMISSION)) {
      throw new globalThis.DOMException('PDF text copying is restricted', 'NotAllowedError');
    }
    const { pageData, median, repeatTextSet, repeatPatternSet } = await _p2wBuildPageData(pdf, {
      actualText: createActualTextReader(pdf),
      onProgress,
      isCancelled: () => signal.aborted,
      useTaggedHeadings: true,
      async ocrPage(page, number) {
        // Blank pages and small logos should not load OCR models.
        if (_rasterCover(await page.getOperatorList(), page.view) < .5) return null;
        signal.throwIfAborted();
        scannedPages.add(number);
        if (!ocr) {
          onOcr();
          const { createOcrLayer } = await import('./pdf2wordOcr.js');
          signal.throwIfAborted();
          ocr = createOcrLayer(pdf, {
            onDetect: loaded => onOcr(null, loaded),
            onPage: current => onOcr(current),
          });
        }
        return ocr.ocrPage(page, number);
      },
    });
    signal.throwIfAborted();

    const pages = pageData.map(page => {
      const { blocks } = _rpBuildPageBlocks(page, median, repeatTextSet, repeatPatternSet);
      return joinContinuations(blocks.filter(block => block.type === 'table' || block.text?.trim()));
    });
    return { pages, scannedPages: [...scannedPages] };
  } finally {
    await ocr?.close().catch(() => {});
    signal.removeEventListener('abort', close);
    close();
    await cleanup;
  }
}

// A numbered item's sentence wrapped under its own text (a hanging indent)
// comes from the reader as the item, then a paragraph with the rest ("1. …
// Гуфи и" / "Джон.", "…не били друг" / "друга."): translated apart, the
// sentence came back in pieces — "do not beat a friend" / "friend." (the
// owner's worksheet, 2026-12-22). A paragraph right after a list item or
// paragraph that doesn't end its sentence is that block's continuation.
const SENTENCE_END = /[.!?…:;。！？：；»"”)\]]\s*$/u;
export function joinContinuations(blocks) {
  const out = [];
  for (const block of blocks) {
    const last = out.at(-1);
    if (block.type === 'paragraph' && (last?.type === 'paragraph' || last?.type === 'list-item')
        && last.text?.trim() && !SENTENCE_END.test(last.text)) {
      out[out.length - 1] = { ...last, text: `${last.text.trimEnd()} ${block.text.trimStart()}` };
      continue;
    }
    out.push(block);
  }
  return out;
}

function splitText(text, locale) {
  const Segmenter = globalThis.Intl.Segmenter;
  const segments = granularity => Array.from(new Segmenter(locale, { granularity }).segment(text), part => part.segment);
  const sentences = Segmenter ? segments('sentence') : [];
  if (sentences.length > 1) {
    const middle = Math.ceil(sentences.length / 2);
    return [sentences.slice(0, middle).join(''), sentences.slice(middle).join('')];
  }
  const characters = Segmenter ? segments('grapheme') : Array.from(text);
  const middle = Math.ceil(characters.length / 2);
  if (characters.length < 2) return null;
  return [characters.slice(0, middle).join(''), characters.slice(middle).join('')];
}

// "4х4" written with a Cyrillic х (or a Latin x) between digits: the translator
// dropped it as an unknown word ("на поле 4х4" → "on the field", 2026-12-22)
const DIMENSION = /(\d)\s*[хХxX]\s*(?=\d)/gu;

async function translateText(session, text, signal) {
  signal.throwIfAborted();
  if (!text.trim()) return text;
  text = text.replace(DIMENSION, '$1×');
  try {
    const oversized = Number.isFinite(session.inputQuota) && typeof session.measureInputUsage === 'function'
      && await session.measureInputUsage(text, { signal }) > session.inputQuota;
    if (!oversized) return await session.translate(text, { signal });
  } catch (error) {
    if (error.name !== 'QuotaExceededError') throw error;
  }

  const chunks = splitText(text, session.sourceLanguage);
  if (!chunks) throw new globalThis.DOMException('Translation input exceeds the browser limit', 'QuotaExceededError');
  const first = await translateText(session, chunks[0], signal);
  const second = await translateText(session, chunks[1], signal);
  const separator = /\s$/u.test(chunks[0]) || /^\s/u.test(chunks[1]) ? ' ' : '';
  return first.trimEnd() + separator + second.trimStart();
}

export async function translatePage(blocks, session, signal) {
  const translated = [];
  for (const block of blocks) {
    if (block.type !== 'table') {
      const text = block.line && !LETTER.test(block.text) ? block.text : await translateText(session, block.text, signal);
      translated.push({ ...block, text });
      continue;
    }
    const rows = [];
    for (const row of block.rows) {
      const cells = [];
      for (const cell of row) {
        const text = isOnlyNumber.test(cell.text)
          ? cell.text : await translateText(session, cell.text, signal);
        cells.push({ ...cell, text });
      }
      rows.push(cells);
    }
    translated.push({ ...block, rows });
  }
  return translated;
}

export function translationAsText(pages, pageLabel, missingText) {
  return pages.map((blocks, index) => {
    const lines = blocks.map(block => {
      if (block.type === 'table') {
        return block.rows.map(row => row.map(cell => cell.text).join('\t')).join('\n');
      }
      return block.type === 'list-item' && block.ordinal !== 'number' ? '• ' + block.text : block.text;
    });
    return [pageLabel(index + 1, pages.length), lines.length ? lines.join(PAGE_SEPARATOR) : missingText].join('\n');
  }).join(PAGE_SEPARATOR);
}
