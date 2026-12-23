// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 PDFree Contributors

import { openOriginalPdf, originalLines, planOriginalCopies, prepareOriginalCopy, writeOriginalCopy } from './quickEditOriginal.js';
import { _rasterCover } from './pdf2readCore.js';
import { translatePage } from './pdfTranslationCore.js';

const visibleText = value => value.normalize('NFKC').replace(/\s/gu, '');

// reason: a short code counted when no PDF can be made (never the text)
function refuseLayout(page, reason) {
  throw Object.assign(new Error('Cannot place the translation within the source layout'), { page, reason });
}

// A sentence wrapped onto the next line is one paragraph: translated line by
// line, "…не били друг" / "друга." became "…do not beat a friend" / "friend."
// and the lengths no longer fit (2026-12-22). Lines join when the one above
// had no room left for the next line's first word, the next is just below it in the same size,
// starts no further left than the paragraph and doesn't open a new item.
const NEW_ITEM = /^\s*(?:[●•▪◦‣∙·\-–—*]|\d+[.)]|[a-zа-я][.)])\s/iu;
function paragraphs(lines, textRight) {
  const groups = [];
  for (const line of lines) {
    const group = groups.at(-1), last = group?.at(-1);
    const joins = last && Math.abs(last.size - line.size) < 0.6
      && last.y - line.y > last.size * 0.8 && last.y - line.y < last.size * 1.9
      // wrapped: the next line's first word (at ~0.55 em a character) would not have fit after it
      && last.right + (Array.from(line.text.trim().split(/\s/)[0]).length + 1) * last.size * 0.55 > textRight
      && line.x >= group[0].x - 2 && line.x - group[0].x < line.size * 4
      && !NEW_ITEM.test(line.text)
      && !lines.some(other => other !== last && Math.abs(other.y - last.y) < 0.5 && other.x > last.x);
    if (joins) group.push(line); else groups.push([line]);
  }
  return groups;
}

// The translation of a paragraph laid back over its lines, in shares of the
// original's length; every line gets at least one word. null when there are
// fewer words than lines.
// Words to lay out, each with the spaces after it. Chinese and Japanese have no
// spaces: split on spaces, "1. 关于几何猫…约翰。" was two words, "1." alone on the
// first line and the whole sentence on the second (2026-12-22). The browser's
// own word segmenter knows them; without it, CJK goes character by character.
function layoutWords(text, language) {
  const trimmed = text.trim();
  const Segmenter = globalThis.Intl?.Segmenter;
  if (Segmenter) {
    const words = [];
    for (const { segment } of new Segmenter(language || undefined, { granularity: 'word' }).segment(trimmed)) {
      if (/^\s+$/u.test(segment) && words.length) words[words.length - 1] += segment;
      else words.push(segment);
    }
    return words;
  }
  return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(trimmed)
    ? Array.from(trimmed) : trimmed.match(/\S+\s*/g) ?? [];
}

function spread(text, lines, language) {
  const words = layoutWords(text, language);
  if (words.length < lines.length) return null;
  const lengths = lines.map(line => Array.from(line.text.trim()).length);
  const total = lengths.reduce((a, b) => a + b, 0), size = Array.from(text).length;
  const out = [];
  let index = 0, done = 0, share = 0;
  for (let i = 0; i < lines.length; i++) {
    share += lengths[i];
    if (i === lines.length - 1) { out.push(words.slice(index).join('').trim()); break; }
    const goal = size * share / total;
    let piece = '';
    do { piece += words[index]; done += Array.from(words[index]).length; index++; }
    while (index < words.length - (lines.length - 1 - i) && done + Array.from(words[index]).length / 2 <= goal);
    out.push(piece.trim());
  }
  // no line starts with closing punctuation ("、每一列"): Chinese and Japanese
  // typesetting keep it at the end of the line before
  const CLOSING = /^[、，。．：；！？）」』】〉》〕｝％,.:;!?)\]}%]+/u;
  for (let i = 1; i < out.length; i++) {
    const head = out[i].match(CLOSING)?.[0];
    if (head && out[i].length > head.length) { out[i - 1] += head; out[i] = out[i].slice(head.length).trimStart(); }
  }
  return out;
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
    if ((scan && !runs.length) || modes.some(mode => mode >= 3)) refuseLayout(number, 'hidden_text');
    if (runs.some(item => item.dir === 'rtl')) refuseLayout(number, 'rtl_source');

    const lines = originalLines(items);
    // Refuse if the line reader would omit unsupported text. A line in more
    // than one font or size ("1." apart from its sentence, a space in another
    // font) is written whole in its first run's font: Quick Edit refuses such
    // lines because it keeps each piece's style, but a translated line is new
    // text anyway — refused, nearly every numbered or headed page came back as
    // TXT only (owner's 2nd-grade olympiad, ru → en, 2026-12-22).
    const sourceGlyphs = visibleText(runs.map(item => item.str).join('')).split('').sort().join('');
    const lineGlyphs = visibleText(lines.map(line => line.text).join('')).split('').sort().join('');
    if (sourceGlyphs !== lineGlyphs) refuseLayout(number, 'unread_text');
    // A translation may run longer than its line ("Гуфи с краю," → "Goofy is on the
    // edge,"): up to the right edge of the page's text when nothing else stands to
    // its right on that baseline — boxed in at its own end, +15 % refused every
    // page of a Russian worksheet (2026-12-22)
    const textRight = Math.max(...lines.map(line => line.right));
    const placed = lines.map(line => ({ ...line, page: number - 1,
      maxRight: lines.some(other => other !== line && Math.abs(other.y - line.y) < 0.5 && other.x > line.x)
        ? line.right : Math.max(line.right, textRight) }));
    pages.push(paragraphs(placed, textRight).map(group => ({
      type: 'paragraph',
      text: group.map(line => line.text.trim()).join(' '),
      line: group[0],
      lines: group,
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
      for (const block of translated) {
        let pieces = block.lines.length > 1 ? spread(block.text, block.lines, translator.targetLanguage) : [block.text];
        if (!pieces) {
          // fewer words than lines: each line on its own after all
          pieces = (await translatePage(block.lines.map(line => ({ type: 'paragraph', text: line.text, line })), translator, signal))
            .map(item => item.text);
        }
        block.lines.forEach((line, n) => {
          const text = pieces[n] ?? '';
          if (!/[\p{L}\p{N}]/u.test(line.text) || text === line.text) return;
          if (!text.trim()) refuseLayout(index + 1, 'empty_line');
          if (/[\r\n]/u.test(text)) refuseLayout(index + 1, 'line_break');
          if (/[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(text)) refuseLayout(index + 1, 'rtl_target');
          changes.push({ line, text: text.trim() });
        });
      }
    }
    signal.throwIfAborted();
    if (!changes.length) return file;
    onProgress(null, pages.length);
    const prepared = await prepareOriginalCopy(original, changes.map(change => change.line), { allowMixed: true });
    signal.throwIfAborted();
    const planned = await planOriginalCopies(prepared, [{ recipientIndex: null, changes }], true, () => signal.aborted,
      { readableCjk: true });
    signal.throwIfAborted();
    return await writeOriginalCopy(prepared, planned[0]);
  } finally {
    await original.pdf.destroy();
  }
}
