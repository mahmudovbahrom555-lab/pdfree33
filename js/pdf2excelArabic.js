// SPDX-License-Identifier: AGPL-3.0-only

const ARABIC_LETTERS = /^(?:(?=\p{Script=Arabic})\p{L}|\p{M}|\s)+$/u;
const withoutSpaces = text => text.replace(/\s+/g, '');

// Collect the glyphs in each simple ReversedChars span in drawing order.
// Numeric operands in showText are positioning adjustments, not word spaces.
function markedGlyphs({ fnArray, argsArray }, ops) {
  const spans = [];
  const stack = [];
  fnArray.forEach((fn, i) => {
    if (fn === ops.beginMarkedContent || fn === ops.beginMarkedContentProps) {
      const arg = argsArray[i]?.[0];
      const tag = arg?.name ?? arg;
      const parent = stack[stack.length - 1];
      if (parent) parent.glyphs = null;
      const span = { tag, glyphs: tag === 'ReversedChars' && parent?.tag !== tag ? [] : null };
      spans.push(span);
      stack.push(span);
    } else if (fn === ops.endMarkedContent) {
      stack.pop();
    } else if (fn === ops.showText) {
      const span = stack[stack.length - 1];
      if (!span?.glyphs) return;
      const shown = argsArray[i]?.[0];
      if (Array.isArray(shown)) {
        for (const glyph of shown) if (typeof glyph === 'object') span.glyphs.push(glyph);
      } else span.glyphs = null;
    }
  });
  return spans;
}

function restoreSpanSpacing(items, glyphs, replacements) {
  if (!glyphs.every(glyph => glyph?.unicode && ARABIC_LETTERS.test(glyph.unicode) &&
    (glyph.unicode.trim() || glyph.width > 0))) return;
  // One monotonic Arabic run. Reverse whole glyphs so a ligature keeps its
  // letters together. Tagged PDF records word breaks explicitly (ISO 32000-1,
  // 14.8.2.5). Require a drawn space and exact letter agreement with PDF.js
  // before using that spacing.
  const text = [...glyphs].reverse().map(glyph => glyph.unicode).join('').trim().replace(/\s+/g, ' ');
  const reading = items.filter(item => item.str.trim()).reverse();
  const baseline = reading[0]?.transform[5];
  if (!text.includes(' ') || !reading.every((item, i) => item.dir === 'rtl' &&
    Math.abs(item.transform[5] - baseline) < 1 && (i === 0 || item.transform[4] <= reading[i - 1].transform[4])) ||
    withoutSpaces(text) !== reading.map(item => withoutSpaces(item.str)).join('')) return;

  let offset = 0;
  reading.forEach((item, i) => {
    let end = offset;
    for (let left = withoutSpaces(item.str).length; left > 0; end++) {
      if (text[end] !== ' ') left--;
    }
    if (text[end] === ' ') end++;
    const leading = i === 0 ? item.str.match(/^\s*/)[0] : '';
    const trailing = i === reading.length - 1 ? item.str.match(/\s*$/)[0] : '';
    const value = leading + text.slice(offset, end) + trailing;
    if (value !== item.str) replacements.set(item, value);
    offset = end;
  });
}

// Pair the text markers with the same marked-content sequence in the
// operator list. Return substitutions on the original items so their
// positions, font and colour are still available to the table extractor.
export function arabicWordSpacing(items, operators, ops) {
  const replacements = new Map();
  if (!operators?.fnArray || !items.some(item => item.tag === 'ReversedChars')) return replacements;
  const spans = markedGlyphs(operators, ops);
  const starts = items.flatMap((item, i) => item.type === 'beginMarkedContent' || item.type === 'beginMarkedContentProps' ? [i] : []);
  if (starts.length !== spans.length || starts.some((start, i) => items[start].tag !== spans[i].tag)) return replacements;
  starts.forEach((start, i) => {
    const glyphs = spans[i].glyphs;
    if (!glyphs?.length) return;
    let end = start + 1;
    while (typeof items[end]?.str === 'string') end++;
    if (items[end]?.type === 'endMarkedContent') restoreSpanSpacing(items.slice(start + 1, end), glyphs, replacements);
  });
  return replacements;
}
