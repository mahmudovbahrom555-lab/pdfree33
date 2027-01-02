// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// ============================================================
//  pdf2readCore.js — Read PDF's extraction/reflow core, browser-independent
//
//  Moved out of processor.js so this logic can be reused outside the browser
//  tool (packages/pdf2read-core/, a standalone npm package/CLI/API) without
//  pulling in processor.js's own Worker orchestration / DOM progress+cancel
//  UI — same reasoning, same shape, as js/pdf2mdCore.js's own extraction
//  (see that file's header). Takes a plain pdf.js PDFDocumentProxy-shaped
//  object (NOT a browser File/Blob) — the caller (processor.js's
//  _runPdf2Word/_runPdf2Ppt, js/readUI.js in the browser, or
//  packages/pdf2read-core/src/index.js in Node) owns loading the PDF and
//  producing that object.
//
//  Browser-coupling is limited to 4 injectable seams on _p2wBuildPageData,
//  all optional, same no-op-by-default pattern pdf2mdCore.js's
//  _p2mdExtractText already established:
//    onProgress(pct, label)   — UI progress callback; no-op by default.
//    isCancelled()            — mid-run cancellation check; never-cancel default.
//    ocrPage(page, pageNum)   — text items for a page with no text layer (the
//                               browser passes its OCR engine); none by default.
//    actualText(pageNum)      — the page's marked-content /ActualText, one
//                               entry per BDC/BMC (js/pdfActualText.js in the
//                               browser); none by default.
//    digitFix(pageNum)        — { fixes, drawn }: the page's digits whose
//                               ToUnicode names them wrongly, per font, and the
//                               fonts that draw Latin-named digits Persian
//                               (js/pdfDigitFix.js in the browser); none by default.
//  No canvasFactory seam is needed here (unlike pdf2mdCore.js) — this module
//  never renders a canvas itself. An `image`-type block from
//  _rpBuildRegionBlocks/_rpBuildPageBlocks carries only a bounding-box
//  (`region: {x0,x1,y0,y1}`), not pixel data — actual cropping is the
//  caller's job (processor.js's _p2pCropCanvasRegion + a real page.render()),
//  same as it already was before this extraction. In Node, callers that
//  don't crop simply get an image block with no picture — the same
//  graceful-degradation shape pdf2mdCore.js already uses for its own
//  no-canvas-in-Node case.
// ============================================================

import { uprightVerticalText } from './pdf2wordVertical.js';
import { detectTables, looksLikeProseNotData, looksLikeEnumeratedList } from './pdf2wordTables.js';
import { pageIsRtl, linesInRegion } from './pdf2wordColumns.js';
import { detectTableGrids, lineInGrid, gridRowsOfLines, gridHoldsTable } from './pdf2wordBorders.js';
import { markTaggedHeadings } from './pdf2wordHeadings.js';
import { applyDigitFix, markDrawnDigits } from './pdfDigitFix.js';
import { BULLET_RE, NUMBERED_RE, LETTERED_RE, BOLD_FONT_NAME_RE, MONEY_TOKEN_RE,
         _visualRTLToLogical, rtlItemsAreVisual, reorderVisualRtlLine, toArabicBaseLetters, toUnifiedIdeographs, _splitCrossColumnLines, textLayerLooksBroken, joinSpacedItems, dropCjkGapSpaces, applyActualText, restoreDroppedSpaces, restoreGlyphOrder, joinSplitNumbers, dropOverprintedText, markLetterSpacing } from './textLayoutUtils.js';

// XML 1.0's Char production disallows most C0 control characters (only
// tab/LF/CR are valid: #x9 | #xA | #xD | [#x20-...]) — pdf.js text
// extraction can return these from a PDF whose embedded font has a
// ToUnicode CMap gap (found via a real macOS Arabic system font, not
// purely synthetic). Passing one straight through into docx.js's TextRun
// produces a literally invalid Office file.
// eslint-disable-next-line no-control-regex -- intentional: stripping control chars
const _XML_ILLEGAL_CONTROL_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F]/g;

// The glyphs of each text-showing operator in pdf.js's operator list, as
// their letters, a space glyph as " " (restoreDroppedSpaces); and, as
// `.words`, the same with only the word spaces (restoreGlyphOrder, which
// puts back the ones pdf.js dropped). 44: OPS.showText — pdf.js 3.x folds TJ
// (showSpacedText) into it, numbers between the glyphs.
// In `.words` a space glyph is a word space only where it has a width and,
// drawn alone, the text moves on after it: Word sets Urdu Nastaleeq glyph by
// glyph, and the font names some joining pieces " " — zero wide, drawn
// lifted off the line (a mark), or with the next glyph put down at the very
// same point ("وزیر اعظم": the " " inside each word advances 0, the one
// between them 0.6pt). Those are left out of `.words` only: elsewhere a zero
// wide space glyph can be a real word space (3540977), and
// restoreDroppedSpaces keeps reading it as one.
const _TEXT_OPS = { beginText: 31, setLeading: 36, moveText: 40, setLeadingMoveText: 41, setTextMatrix: 42, nextLine: 43, showText: 44 };
const _OPS_SHOW_TEXT = _TEXT_OPS.showText;
function _glyphRuns(opList) {
  if (!opList?.fnArray) return null;
  const runs = [];         // as pdf.js names the glyphs (restoreDroppedSpaces)
  const words = [];        // word spaces only (restoreGlyphOrder): runs.words
  let lm = [1, 0, 0, 1, 0, 0], leading = 0, moved = false;
  let prev = null;          // the last showText's origin, when a move placed it
  let space = null;         // the last run when it was one space glyph: { at, x, y }
  const move = (tx, ty) => { lm = [lm[0], lm[1], lm[2], lm[3], lm[4] + tx * lm[0] + ty * lm[2], lm[5] + tx * lm[1] + ty * lm[3]]; moved = true; };
  opList.fnArray.forEach((fn, k) => {
    const a = opList.argsArray[k];
    if (fn === _TEXT_OPS.beginText) { lm = [1, 0, 0, 1, 0, 0]; moved = true; return; }
    if (fn === _TEXT_OPS.setTextMatrix) { lm = Array.isArray(a[0]) ? [...a[0]] : [...a]; moved = true; return; }
    if (fn === _TEXT_OPS.moveText) { move(a[0], a[1]); return; }
    if (fn === _TEXT_OPS.setLeadingMoveText) { leading = -a[1]; move(a[0], a[1]); return; }
    if (fn === _TEXT_OPS.setLeading) { leading = a[0]; return; }
    if (fn === _TEXT_OPS.nextLine) { move(0, -leading); return; }
    if (fn !== _OPS_SHOW_TEXT) return;
    const glyphs = a?.[0];
    if (!Array.isArray(glyphs)) return;
    const here = moved ? { x: lm[4], y: lm[5] } : null;
    // the space before this glyph: the text didn't move on from it
    if (space && here && Math.abs(here.y - space.y) < 0.5 && Math.abs(here.x - space.x) < 0.1) words[space.at] = [''];
    // the space glyph as its font names it when that is no space ("۽",
    // 2262154 — a font whose " " is drawn inside words, see restoreGlyphOrder)
    // and a glyph named " " that is zero wide is no space: a dot or a joining
    // piece the font misnames (codes 460–471, 1649–1654 in Word's Urdu
    // Nastaleeq — hundreds a page, all inside words)
    const shown = glyphs.filter(g => g && typeof g === 'object');
    runs.push(shown.map(g => (g.isSpace ? ' ' : g.unicode ?? '')));
    const run = shown.map(g => {
      const name = g.isSpace ? (g.unicode && /\S/.test(g.unicode) ? g.unicode : ' ') : g.unicode ?? '';
      return /^\s+$/.test(name) && !(g.width > 0) ? '' : name;
    });
    const lone = run.length === 1 && /^\s$/.test(run[0]);
    // a space put off the line the text is on: a mark the font names " "
    if (lone && here && prev && Math.abs(here.y - prev.y) > 0.5) run[0] = '';
    space = lone && here && run[0] ? { at: words.length, x: here.x, y: here.y } : null;
    if (!lone || here) prev = here ?? prev;
    words.push(run);
    moved = false;
  });
  runs.words = words;
  return runs;
}

// A page with /Rotate is shown turned, its content stream is not: text drawn
// to read upright on screen is turned in the page's own space, and read there
// it was taken for rotated labels — a scanned or "rotate and save" page came
// out of PDF→Word with no text at all (corpus class C1, 2026-10-18). The
// matrix from the page's own space to the page as shown, y up, origin at its
// lower left — everything measured on a page (text, rules, images) goes
// through it. null for an unrotated page: its own coordinates, as always.
export function uprightMatrix(page) {
  if (!((page.rotate || 0) % 360)) return null;
  const vp = page.getViewport({ scale: 1 });
  return mulMatrix([1, 0, 0, -1, 0, vp.height], vp.transform);
}
// m after n: the point n maps, mapped by m (pdf.js's Util.transform order)
function mulMatrix(m, n) {
  return [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
}
// A box { x, yTop, width, height } (y up) through `m`: the box around its corners
export function uprightBox(m, { x, yTop, width, height, ...rest }) {
  const pts = [[x, yTop], [x + width, yTop], [x, yTop - height], [x + width, yTop - height]]
    .map(([px, py]) => [m[0] * px + m[2] * py + m[4], m[1] * px + m[3] * py + m[5]]);
  const xs = pts.map(q => q[0]), ys = pts.map(q => q[1]);
  return { ...rest, x: Math.min(...xs), yTop: Math.max(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
}

// The share of the page that raster images cover (their bounding boxes, in
// the page's own view box, overlaps not subtracted, capped at 1), from pdf.js's
// operator list: save/restore/transform and Form XObject matrices tracked.
const _OPS = { save: 10, restore: 11, transform: 12, formBegin: 74, formEnd: 75, imageMask: 83, image: 85, inlineImage: 86 };
export function _rasterCover(opList, view) {
  if (!opList?.fnArray || !view) return 0;
  const [vx0, vy0, vx1, vy1] = view;
  const pageArea = (vx1 - vx0) * (vy1 - vy0);
  if (!(pageArea > 0)) return 0;
  const mul = (m, [a, b, c, d, e, f]) => [m[0] * a + m[2] * b, m[1] * a + m[3] * b, m[0] * c + m[2] * d, m[1] * c + m[3] * d,
    m[0] * e + m[2] * f + m[4], m[1] * e + m[3] * f + m[5]];
  const stack = [[1, 0, 0, 1, 0, 0]];
  let area = 0;
  opList.fnArray.forEach((fn, k) => {
    const m = stack[stack.length - 1], args = opList.argsArray[k];
    if (fn === _OPS.save || (fn === _OPS.formBegin)) stack.push(fn === _OPS.formBegin && Array.isArray(args?.[0]) && args[0].length === 6 ? mul(m, args[0]) : m);
    else if ((fn === _OPS.restore || fn === _OPS.formEnd) && stack.length > 1) stack.pop();
    else if (fn === _OPS.transform && Array.isArray(args) && args.length === 6) stack[stack.length - 1] = mul(m, args);
    else if (fn === _OPS.image || fn === _OPS.inlineImage || fn === _OPS.imageMask) {
      const xs = [m[4], m[0] + m[4], m[2] + m[4], m[0] + m[2] + m[4]], ys = [m[5], m[1] + m[5], m[3] + m[5], m[1] + m[3] + m[5]];
      const w = Math.min(vx1, Math.max(...xs)) - Math.max(vx0, Math.min(...xs));
      const h = Math.min(vy1, Math.max(...ys)) - Math.max(vy0, Math.min(...ys));
      if (w > 0 && h > 0) area += w * h;
    }
  });
  return Math.min(1, area / pageArea);
}

// The share of the page that pictures and coloured shapes cover: raster
// images and filled paths in a colour other than near-white (a certificate's
// coloured plates, a poster's red ground, a flyer's boxes), counted on a
// 48×48 grid of the page's view box so overlaps count once. A shading (a
// gradient) covers the box of the path before it — the clip it fills. A
// shape narrower or lower than a grid cell (a rule, a table's border) is no
// ground and is left out: a table's grid measured up to 1.0. What
// PDF→Word's designed-page check reads (_rasterCover sees pictures only: a
// race certificate of coloured plates measured 0.49, a poster on a red
// vector ground 0.47 — cloud corpus, 2026-11-17).
const _PAINT_OPS = { constructPath: 91, fills: new Set([22, 23, 24, 25, 26, 27]), fillRgb: 59, shading: 62 };
const _GRID = 48;
export function _paintCover(opList, view) {
  if (!opList?.fnArray || !view) return 0;
  const [vx0, vy0, vx1, vy1] = view;
  const cw = (vx1 - vx0) / _GRID, ch = (vy1 - vy0) / _GRID;
  if (!(cw > 0 && ch > 0)) return 0;
  const mul = (m, [a, b, c, d, e, f]) => [m[0] * a + m[2] * b, m[1] * a + m[3] * b, m[0] * c + m[2] * d, m[1] * c + m[3] * d,
    m[0] * e + m[2] * f + m[4], m[1] * e + m[3] * f + m[5]];
  const cells = new Uint8Array(_GRID * _GRID);
  const mark = (m, x0, y0, x1, y1) => {
    const xs = [x0, x1, x0, x1].map((x, i) => m[0] * x + m[2] * [y0, y0, y1, y1][i] + m[4]);
    const ys = [x0, x1, x0, x1].map((x, i) => m[1] * x + m[3] * [y0, y0, y1, y1][i] + m[5]);
    // a rule, a table's border: no ground — only a shape a cell wide and high counts
    if (Math.max(...xs) - Math.min(...xs) < cw || Math.max(...ys) - Math.min(...ys) < ch) return;
    const c0 = Math.max(0, Math.floor((Math.min(...xs) - vx0) / cw)), c1 = Math.min(_GRID - 1, Math.ceil((Math.max(...xs) - vx0) / cw) - 1);
    const r0 = Math.max(0, Math.floor((Math.min(...ys) - vy0) / ch)), r1 = Math.min(_GRID - 1, Math.ceil((Math.max(...ys) - vy0) / ch) - 1);
    for (let r = r0; r <= r1; r++) cells.fill(1, r * _GRID + c0, r * _GRID + c1 + 1);
  };
  const stack = [{ m: [1, 0, 0, 1, 0, 0], light: false }];
  let box = null;
  opList.fnArray.forEach((fn, k) => {
    const top = stack[stack.length - 1], m = top.m, args = opList.argsArray[k];
    if (fn === _OPS.save || fn === _OPS.formBegin) stack.push({ ...top, m: fn === _OPS.formBegin && Array.isArray(args?.[0]) && args[0].length === 6 ? mul(m, args[0]) : m });
    else if ((fn === _OPS.restore || fn === _OPS.formEnd) && stack.length > 1) stack.pop();
    else if (fn === _OPS.transform && Array.isArray(args) && args.length === 6) top.m = mul(m, args);
    else if (fn === _PAINT_OPS.fillRgb) {
      // pdf.js 4 passes r, g, b (0–255) in a Uint8ClampedArray; a hex string elsewhere
      const rgb = typeof args?.[0] === 'string' ? [1, 3, 5].map(i => parseInt(args[0].slice(i, i + 2), 16)) : [args?.[0], args?.[1], args?.[2]];
      top.light = rgb.every(v => v >= 0xF0);
    } else if (fn === _PAINT_OPS.constructPath) box = Array.isArray(args?.[2]) && args[2].length === 4 ? args[2] : null;
    else if (_PAINT_OPS.fills.has(fn) && box && !top.light) mark(m, ...box);
    else if (fn === _PAINT_OPS.shading && box) mark(m, ...box);
    else if (fn === _OPS.image || fn === _OPS.inlineImage || fn === _OPS.imageMask) mark(m, 0, 0, 1, 1);
  });
  return cells.reduce((s, c) => s + c, 0) / cells.length;
}

// A font whose size pdf.js reports far too large for the room its text takes:
// the factor that sets it right, by font, for a page's text items. A PDF from
// wkhtmltopdf (Qt) gave 62 for body text 9 pt high — its words 5.5× narrower
// than that size makes them — and the Word file came out in 52 pt, 10 pages
// grown to 169 (multi-page judge, Common Crawl, 2026-11-18). The width a size
// gives: half an em a letter, a full em a CJK character; over 745 fonts of 266
// documents the median width / that is 1.01, and 612 sit at 0.8–1.2 — those 3
// fonts at 0.18, the next one at 0.40. Below 0.3 (5+ items of 3+ letters) the
// size is that factor times what pdf.js says; rotated text is left out.
const _WIDE_CHAR_RE = /[\u1100-\u11FF\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/;
const _SIZE_TOO_BIG = 0.3;
export function _fontSizeScale(items) {
  const byFont = new Map();
  for (const it of items) {
    const text = (it.str || '').replace(/\s/g, '');
    const t = it.transform || [];
    const size = it.height > 0 ? it.height : Math.abs(t[3] || 0);
    if (text.length < 3 || !(size > 0) || !(it.width > 0) || Math.abs(t[1] || 0) > Math.abs(t[0] || 0) * 0.5) continue;
    const advance = [...text].reduce((a, ch) => a + (_WIDE_CHAR_RE.test(ch) ? 1 : 0.5), 0);
    if (!byFont.has(it.fontName)) byFont.set(it.fontName, []);
    byFont.get(it.fontName).push(it.width / (size * advance));
  }
  const scale = new Map();
  for (const [font, ratios] of byFont) {
    if (ratios.length < 5) continue;
    ratios.sort((a, b) => a - b);
    const median = ratios[ratios.length >> 1];
    if (median < _SIZE_TOO_BIG) scale.set(font, median);
  }
  return scale;
}

// ── Small private helpers ────────────────────────────────────────────────
// Local copies, not imports — the originals in js/processor.js are still
// used by other, unrelated call sites there (pdf2word's own paragraph
// builder, pdf2ppt's slide builder, various other runners' yield-budget
// loops) and extracting THOSE out from under their own callers is a
// separate, larger refactor than this one. These are small, pure, and
// already stable — duplicating them here is a deliberate, bounded tradeoff,
// not an oversight. If one of these ever needs a real bug fix, both copies
// need it (js/processor.js's own copy, and this one).

// Repeated stamps/watermarks/footers inserted by an external tool (a
// download-tracking site's own script, a scan/OCR pipeline, CamScanner)
// often look byte-identical across pages to a human but aren't: (1) some
// tracking stamps deliberately vary an invisible Unicode character per
// occurrence as an anti-redistribution fingerprint, so exact-string
// matching never sees them as "the same" text at all; (2) plain formatting
// jitter (NBSP vs regular space, double- vs single-space, a differently-
// composed accent) from a script re-rendering the same stamp text per page.
// Both defeat the repeat-detection Set-based exact match below (and the
// digit-pattern variant) unless stripped/normalized first. A real report:
// a pirated textbook's per-page "downloaded from <site>" stamp rendered as
// a heading on every single page instead of being suppressed — this was
// the fix, verified to leave ordinary running text completely unaffected
// (NFKC/whitespace-collapse are no-ops on already-clean text).
const _INVISIBLE_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF\u00AD]/g;
export const _normWatermark = t =>
  t.normalize('NFKC')
   .replace(_INVISIBLE_RE, '')
   .replace(/\s+/g, ' ')
   .trim()
   .replace(/^(CamScanner)+$/i, 'CamScanner')
   .replace(/^[Cc][Ss]\]?$/, 'CamScanner')
   .replace(/^-$/, '');

const _normDigits = t => t.replace(/\d+/g, '#');

// Some legacy-authored PDFs embed a Cyrillic font with no proper ToUnicode
// CMap; pdf.js then falls back to decoding its glyph bytes via
// WinAnsiEncoding (~CP1252), but the font's bytes were actually authored to
// be read as CP1251 (Windows Cyrillic) — producing accented-Latin garbage,
// e.g. byte 0xDD comes out as 'Ý' where the font intended the Cyrillic
// letter 'Э'. Verified against a real user-reported textbook: every
// affected character reverse-decodes cleanly through CP1251. Table built by
// computing, for every byte 0x80-0xFF, its CP1252 decoding (the garbled
// char pdf.js actually emits) and its CP1251 decoding (the real intended
// Cyrillic letter), keeping only entries where the two differ and CP1251
// gives a genuine Cyrillic letter (U+0400-04FF) — real correctly-encoded
// Cyrillic text is immune to this map by construction, since its codepoints
// live outside this range entirely.
const _CYR_MOJIBAKE_MAP = {
  '¡': 'Ў', '¢': 'ў', '£': 'Ј', '¥': 'Ґ',
  '¨': 'Ё', 'ª': 'Є', '¯': 'Ї', '²': 'І',
  '³': 'і', '´': 'ґ', '¸': 'ё', 'º': 'є',
  '¼': 'ј', '½': 'Ѕ', '¾': 'ѕ', '¿': 'ї',
  'À': 'А', 'Á': 'Б', 'Â': 'В', 'Ã': 'Г',
  'Ä': 'Д', 'Å': 'Е', 'Æ': 'Ж', 'Ç': 'З',
  'È': 'И', 'É': 'Й', 'Ê': 'К', 'Ë': 'Л',
  'Ì': 'М', 'Í': 'Н', 'Î': 'О', 'Ï': 'П',
  'Ð': 'Р', 'Ñ': 'С', 'Ò': 'Т', 'Ó': 'У',
  'Ô': 'Ф', 'Õ': 'Х', 'Ö': 'Ц', '×': 'Ч',
  'Ø': 'Ш', 'Ù': 'Щ', 'Ú': 'Ъ', 'Û': 'Ы',
  'Ü': 'Ь', 'Ý': 'Э', 'Þ': 'Ю', 'ß': 'Я',
  'à': 'а', 'á': 'б', 'â': 'в', 'ã': 'г',
  'ä': 'д', 'å': 'е', 'æ': 'ж', 'ç': 'з',
  'è': 'и', 'é': 'й', 'ê': 'к', 'ë': 'л',
  'ì': 'м', 'í': 'н', 'î': 'о', 'ï': 'п',
  'ð': 'р', 'ñ': 'с', 'ò': 'т', 'ó': 'у',
  'ô': 'ф', 'õ': 'х', 'ö': 'ц', '÷': 'ч',
  'ø': 'ш', 'ù': 'щ', 'ú': 'ъ', 'û': 'ы',
  'ü': 'ь', 'ý': 'э', 'þ': 'ю', 'ÿ': 'я',
  'Œ': 'Њ', 'œ': 'њ', 'Š': 'Љ', 'š': 'љ',
  'Ÿ': 'џ', 'Ž': 'Ћ', 'ž': 'ћ', 'ƒ': 'ѓ',
  '€': 'Ђ',
};

// Applies the reverse-mapping unconditionally to one string — safe to call
// on any text, since it only ever touches the specific Latin-1-supplement
// codepoints above (real ASCII and real Cyrillic pass through untouched).
// Callers are responsible for the document-wide gate that decides WHETHER
// a given document should have this applied at all (see the Post-Pass-1
// block in _p2wBuildPageData below) — this function has no gate of its own
// because a per-call gate would need document-wide context it doesn't have.
export function _fixCyrillicMojibake(str) {
  let out = '', changed = false;
  for (const ch of str) {
    const mapped = _CYR_MOJIBAKE_MAP[ch];
    if (mapped) { out += mapped; changed = true; }
    else out += ch;
  }
  return changed ? out : str;
}

// rIC vs setTimeout(0): rIC yields at idle (better for the quiet case);
// Node/older browsers fall back to setTimeout(0), which always yields.
function _yieldToUI() {
  if (typeof requestIdleCallback === 'function') {
    return new Promise(r => requestIdleCallback(r, { timeout: 50 }));
  }
  return new Promise(r => setTimeout(r, 0));
}
const _FRAME_BUDGET_MS = 16; // ≈ one 60 FPS frame

// Maps a PDF's real embedded font name + pdf.js's generic CSS-fallback
// family to one of a small set of font names virtually every PowerPoint
// installation already has (see the original processor.js comment history
// for the competitor-verified gap this closed). Deliberately narrow
// (serif/mono only) — no attempt to preserve an exact embedded font name.
// Only caller is _p2wBuildPageData below — moved here in full, not copied
// (processor.js has no other use of it).
// Fixed-pitch by the embedded name when there is one: pdf.js reports
// "monospace" for any font flagged fixed-pitch, and presentation fonts often
// are by mistake — AvenirNext came out as Courier New in a deck's bullet lists
// (presentations corpus, 2026-10-16). The CSS family only for a nameless font.
function _pptxSafeFontFace(rawName, cssFamily) {
  const s = `${rawName} ${cssFamily}`.toLowerCase();
  if (/mono|courier|consolas/.test((rawName || cssFamily || '').toLowerCase())) return 'Courier New';
  if (!/sans/.test(s) && /serif|times|georgia|garamond|cambria|minion/.test(s)) return 'Times New Roman';
  return undefined;
}

// GRID_SLACK is intentionally small — see js/processor.js's own comment
// history on this constant for the real regression that shaped its value.
const GRID_SLACK = 2;

export function _assignLineToGridCols(items, colXs) {
  const colCount = colXs.length - 1;
  const cells = Array.from({ length: colCount }, () => []);
  for (const item of items) {
    let col = colCount - 1;
    for (let c = colCount - 1; c >= 0; c--) {
      if (item.x >= colXs[c] - GRID_SLACK) { col = c; break; }
    }
    cells[col].push(item);
  }
  // touching pieces of one word ("A" "c" "t" "i" "v" "i" "da" "d") stay one word
  return cells.map(joinSpacedItems);
}

export function _assignLineToGridColsFonts(items, colXs) {
  const colCount = colXs.length - 1;
  const fonts = Array.from({ length: colCount }, () => undefined);
  for (const item of items) {
    let col = colCount - 1;
    for (let c = colCount - 1; c >= 0; c--) {
      if (item.x >= colXs[c] - GRID_SLACK) { col = c; break; }
    }
    if (fonts[col] === undefined && item.fontFamily) fonts[col] = item.fontFamily;
  }
  return fonts;
}

export function _activeDividersForY(grid, y) {
  const { rowYs, colDividers } = grid;
  let top = rowYs[0], bottom = rowYs[rowYs.length - 1];
  for (let r = 0; r < rowYs.length - 1; r++) {
    if (y <= rowYs[r] + GRID_SLACK && y >= rowYs[r + 1] - GRID_SLACK) {
      top = rowYs[r]; bottom = rowYs[r + 1];
      break;
    }
  }
  const bandHeight = Math.max(1, top - bottom);
  return colDividers.map(d => {
    const covered = d.spans.reduce((sum, [a, b]) =>
      sum + Math.max(0, Math.min(b, top) - Math.max(a, bottom)), 0);
    return covered >= bandHeight * 0.5;
  });
}

export function _groupGridCellsWithSpans(rawCells, activeDividers, mergeFn, emptyValue) {
  const join  = mergeFn ?? ((a, b) => [a, b].filter(Boolean).join(' '));
  const empty = arguments.length >= 4 ? emptyValue : '';
  const out = [];
  let buf = rawCells[0] ?? empty;
  let span = 1;
  for (let i = 0; i < activeDividers.length; i++) {
    if (activeDividers[i]) {
      out.push({ text: buf, span });
      buf = rawCells[i + 1] ?? empty;
      span = 1;
    } else {
      buf = join(buf, rawCells[i + 1] ?? empty);
      span++;
    }
  }
  out.push({ text: buf, span });
  return out;
}

// A line whose non-space characters are mostly Unicode Private-Use-Area
// glyphs (the range LaTeX/PDF math fonts inject for symbols that never
// round-trip to real Unicode text) can't be rendered as text at all — it
// would show up as garbled tofu. Routed to an image block instead of real
// equation OCR (out of scope for v1); cheap insurance, not full math support.
const _PUA_RE = /[-\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]/gu;
function _isMostlyPUA(str) {
  const nonSpace = str.replace(/\s/g, '');
  if (!nonSpace) return false;
  return (nonSpace.match(_PUA_RE) || []).length / nonSpace.length > 0.4;
}

// Read-mode's per-region block builder — the table/list/heading/footer-
// suppression heuristics of PDF→Word's own body builder, reusing the same
// detectors, emitting a flat, ordered array of plain reading blocks.
// (Shaped after pdf2ppt's former slide-shape builder, since replaced by
// js/pdf2pptLayered.js.)
// Paragraph text is joined across all of a buffered block's ORIGINAL lines
// into one continuous string (not one block per original line) — a PDF's own
// line breaks are just where the fixed-width source column happened to wrap,
// not real paragraph breaks, and preserving them would defeat the point of a
// reflowing view.
function _rpBuildRegionBlocks(lines, borderGrids, xBounds, median, repeatTextSet, repeatPatternSet) {
  const tables = detectTables(lines)
    .filter(t => !looksLikeProseNotData(t.rows) && !looksLikeEnumeratedList(t.rows))
    .filter(t => {
      const tMinY = Math.min(lines[t.startIdx].y, lines[t.endIdx].y);
      const tMaxY = Math.max(lines[t.startIdx].y, lines[t.endIdx].y);
      return !borderGrids.some(g => tMinY <= g.y + g.h && g.y <= tMaxY);
    });
  const lineToTable = new Map();
  for (const t of tables) {
    for (let li = t.startIdx; li <= t.endIdx; li++) lineToTable.set(li, t);
  }

  const blocks = [];
  const gridConsumedLines = new Set();

  for (const grid of borderGrids) {
    const gridLines = [];
    for (let li = 0; li < lines.length; li++) {
      if (lineToTable.has(li)) continue;
      const ln = lines[li];
      if (lineInGrid(ln, grid)) gridLines.push({ li, ln });
    }
    if (!gridHoldsTable(grid, gridLines.map(g => g.ln))) continue;
    gridLines.sort((a, b) => b.ln.y - a.ln.y);

    // one row per ruled row, not per text line — gridRowsOfLines (PDF→Word's own fix)
    const rows = gridRowsOfLines(gridLines.map(g => g.ln), grid).map((band, idx) => {
      const perLine  = band.map(ln => _assignLineToGridCols(ln.items, grid.colXs));
      const rawCells = perLine[0].map((_, c) => perLine.map(cells => cells[c]).filter(t => t && t.trim()).join(' '));
      const rawFonts = band.map(ln => _assignLineToGridColsFonts(ln.items, grid.colXs))
        .reduce((acc, f) => acc.map((v, c) => v ?? f[c]));
      const activeDivider = _activeDividersForY(grid, band[0].y);
      const cellGroups    = _groupGridCellsWithSpans(rawCells, activeDivider);
      const fontGroups    = _groupGridCellsWithSpans(rawFonts, activeDivider, (a, b) => a ?? b, undefined);
      return cellGroups.map(({ text, span }, ci) => ({ text, span, bold: idx === 0, fontFace: fontGroups[ci]?.text }));
    });
    for (const { li } of gridLines) gridConsumedLines.add(li);
    blocks.push({ type: 'table', rows, y: grid.y });
  }

  let pageBaselineX = 0;
  {
    const xFreq = new Map();
    for (const ln of lines) {
      const x = ln.items[0]?.x;
      if (x === undefined) continue;
      const rounded = Math.round(x);
      xFreq.set(rounded, (xFreq.get(rounded) || 0) + 1);
    }
    let bestCount = 0;
    for (const [x, count] of xFreq) if (count > bestCount) { bestCount = count; pageBaselineX = x; }
  }

  const _isBoldHeadingLine = (items) => {
    if (!items.every(i => i.bold)) return false;
    const text = items.map(i => i.str).join('');
    if (MONEY_TOKEN_RE.test(text)) return false;
    const len = text.replace(/\s+/g, '').length;
    return len > 3 && len <= 100;
  };

  // Deliberately NOT porting a slide builder's gap-based visual-region
  // detection here. That heuristic fits an absolute-positioned slide/page —
  // an image crop and any nearby caption text can coexist as two separate
  // overlaid shapes without looking wrong. In a flowing reading view the
  // same gap would produce an image block AND the caption text rendering
  // again as its own paragraph right next to it — confirmed via a real
  // Playwright screenshot during this feature's own build: a small,
  // low-value image crop sat directly above the identical caption text,
  // and an ordinary bold-but-same-size sub-heading with generous spacing
  // (common in real documents, not just this test fixture) produced a
  // false-positive near-blank image block, since the heading-sized guard
  // only protects LARGER-font headings, not bold same-size ones. A real
  // diagram/photo simply has no picture in this v1 — its caption/surrounding
  // text still reads fine, which is an honest, disclosed limitation rather
  // than a broken-looking duplicate. The PUA-character guard above (for
  // formula-heavy lines specifically) stays — narrower, precise, and
  // verified not to have this failure mode.

  // A watermark/stamp line that happens to sit close enough to real body
  // text (small Y-gap, same font size) merges into the SAME buffer as that
  // real content per the paragraph-grouping loop below — so checking
  // repeatTextSet only when the WHOLE buffer is a single isolated line
  // (as this used to) misses it: the stamp leaks through joined onto real
  // text as one paragraph. Filtering matching lines out of the buffer
  // individually, regardless of how many other lines share it, catches
  // both shapes with one check. Real report: a pirated textbook's per-page
  // "downloaded from <site>" stamp.
  const _isRepeatLine = (ln) => {
    const raw = ln.items.map(i => i.str).join('').trim();
    const t   = _normWatermark(raw);
    return t === '' || repeatTextSet.has(t) || repeatPatternSet.has(_normDigits(t));
  };

  let buffer = [];
  const flush = () => {
    if (!buffer.length) return;
    buffer = buffer.filter(ln => !_isRepeatLine(ln));
    if (!buffer.length) return;
    const allItems = buffer.flatMap(ln => ln.items);
    const allText  = allItems.map(i => i.str).join(' ').replace(/\s+/g, ' ').trim();
    if (!allText) { buffer = []; return; }
    const maxSize = Math.max(...allItems.map(i => i.fontSize));

    let heading = false;
    if (allText.length > 3) {
      if (maxSize >= median * 1.3) heading = true;
      else if (allText.length <= 100 && buffer.every(ln => _isBoldHeadingLine(ln.items))) heading = true;
    }

    blocks.push({
      type: heading ? 'heading' : 'paragraph',
      text: allText,
      bold: allItems.every(i => i.bold),
      italic: allItems.every(i => i.italic),
      fontFace: allItems.find(i => i.fontFamily)?.fontFamily,
      y: Math.max(...buffer.map(ln => ln.y)),
    });
    buffer = [];
  };

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const ln = lines[lineIdx];
    if (gridConsumedLines.has(lineIdx)) continue;
    const tbl = lineToTable.get(lineIdx);
    if (tbl) {
      flush();
      if (lineIdx === tbl.startIdx) {
        blocks.push({
          type: 'table',
          rows: tbl.rows.map((row, ri) => row.map((text, ci) => ({
            text: text || '', span: 1, bold: false, fontFace: tbl.cellFonts?.[ri]?.[ci],
          }))),
          y: Math.max(...lines.slice(tbl.startIdx, tbl.endIdx + 1).map(l => l.y)),
        });
      }
      continue;
    }

    const nearEdge = lineIdx < 3 || lineIdx >= lines.length - 3;
    if (nearEdge) {
      const raw = ln.items.map(i => i.str).join('').trim();
      if (/^\d+$/.test(raw) || repeatPatternSet.has(_normDigits(_normWatermark(raw)))) continue;
    }

    const lnRawText = ln.items.map(i => i.str).join('').trim();

    // PUA guard — a formula-heavy line can't be rendered as text at all.
    // Flush whatever body text was buffered first, emit this line as its
    // own image block (bbox = the line's own extent), then move on.
    if (_isMostlyPUA(lnRawText)) {
      flush();
      const xs = ln.items.map(i => i.x);
      const maxFont = Math.max(...ln.items.map(i => i.fontSize));
      blocks.push({
        type: 'image',
        region: { x0: Math.min(...xs), x1: Math.max(...xs) + maxFont * 4, y0: ln.y + maxFont, y1: ln.y - maxFont * 0.3 },
        y: ln.y,
      });
      continue;
    }

    const bulletMatch   = BULLET_RE.test(lnRawText);
    const numberedMatch = !bulletMatch && NUMBERED_RE.test(lnRawText);
    const letteredMatch = !bulletMatch && !numberedMatch && LETTERED_RE.test(lnRawText) &&
      (ln.items[0]?.x ?? 0) > pageBaselineX + 10;

    if (bulletMatch || letteredMatch || numberedMatch) {
      flush();
      // Numbered items keep their own marker text ("1.", "2.5.1.") — real
      // sequence information a reading view shouldn't discard (unlike PPTX,
      // there's no per-block auto-numbering container here to rebuild it
      // from). Bullet/lettered markers carry no sequence meaning, so they're
      // stripped and rendered via the list-item's own CSS bullet instead —
      // same "lettered sub-items render as bullet-style" convention pdf2ppt
      // already established.
      const text = numberedMatch ? lnRawText.trim() : lnRawText.replace(bulletMatch ? BULLET_RE : LETTERED_RE, '').trim();
      if (text) {
        blocks.push({
          type: 'list-item',
          ordinal: numberedMatch ? 'number' : 'bullet',
          text,
          bold: ln.items.every(i => i.bold),
          italic: ln.items.every(i => i.italic),
          fontFace: ln.items.find(i => i.fontFamily)?.fontFamily,
          y: ln.y,
        });
      }
      continue;
    }

    if (buffer.length > 0) {
      const lastLn      = buffer[buffer.length - 1];
      const lastMaxFont = Math.max(...lastLn.items.map(i => i.fontSize));
      const curMaxFont  = Math.max(...ln.items.map(i => i.fontSize));
      const gap         = lastLn.y - ln.y;
      const lastIsHead  = lastMaxFont >= median * 1.3 || _isBoldHeadingLine(lastLn.items);
      const isHead      = curMaxFont  >= median * 1.3 || _isBoldHeadingLine(ln.items);
      if (isHead || lastIsHead || gap > lastMaxFont * 2.0) flush();
    }
    buffer.push(ln);
  }
  flush();

  // Reading order within a region is top-to-bottom by each block's own Y
  // (grid-tables and the main line walk build blocks in different, already
  // top-first passes — sorting once here by descending Y, PDF's own
  // bottom-to-top axis, gives one final consistent order regardless of
  // which pass produced each block).
  blocks.sort((a, b) => b.y - a.y);
  return blocks;
}

// Read-mode's outer dispatcher — column regions with a guard for grids that
// straddle them; concatenates each region's blocks in region
// order (not absolute-position shapes) since a reading view has no
// "canvas" to place shapes on, only a reading sequence.
export function _rpBuildPageBlocks(page, median, repeatTextSet, repeatPatternSet) {
  const { lines, pageW, pageH, borderGrids = [], columnRegions: regions } = page;
  if (!lines.length) return { blocks: [], scanned: true };

  const splittable = regions && !borderGrids.some(g =>
    regions.filter(r => g.x < r.right && (g.x + g.w) > r.left).length > 1
  );

  if (!splittable) {
    if (regions) {
      // A grid/table straddles a column boundary — can't split cleanly.
      // Whole page becomes one image block rather than mangling it.
      return { blocks: [{ type: 'image', region: { x0: 0, x1: pageW, y0: pageH, y1: 0 }, y: pageH }], scanned: false };
    }
    return { blocks: _rpBuildRegionBlocks(lines, borderGrids, { x0: 0, x1: pageW }, median, repeatTextSet, repeatPatternSet), scanned: false };
  }

  const ordered = pageIsRtl(lines) ? [...regions].reverse() : regions;
  const blocks = [];
  for (const region of ordered) {
    const regionLines = linesInRegion(lines, regions, regions.indexOf(region)); // full-width lines whole
    const regionGrids = borderGrids.filter(g => g.x >= region.left && (g.x + g.w) <= region.right);
    blocks.push(..._rpBuildRegionBlocks(regionLines, regionGrids, { x0: region.left, x1: region.right }, median, repeatTextSet, repeatPatternSet));
  }
  return { blocks, scanned: false };
}

// ── Page-data extraction (pdf.js → lines/items) ─────────────────────────
// `ocrPage(page, pageNum)` (optional): called for a page with no text layer,
// or with a broken one (textLayerLooksBroken: glyph codes instead of text);
// resolves to text items read from the page image ({ str, x, y, width,
// fontSize } in PDF user space, in reading order, each word carrying its
// trailing space) or to null to leave the page as it is. The caller brings the
// OCR engine — this core stays environment-agnostic.
// Text items for a page's filled-in text / choice fields (see the call in
// _p2wBuildPageData). A value is drawn from the top of its box down, one item
// per line at a line pitch of 1.2 × its font size; the font size is the
// field's own (its /DA), else what fits the box.
const _ANNOT_HIDDEN = 2, _ANNOT_NOVIEW = 32;
// Typewriter text too: a FreeText annotation (the text box a reader types onto
// the page) shows on the page but is no part of its text layer — a Japanese
// slide's "オレンジ色の3か所に止めて頂くようになります" was in no output.
async function _annotationTextItems(page) {
  const out = [];
  for (const a of await page.getAnnotations({ intent: 'display' })) {
    if (!a.rect || (a.annotationFlags & (_ANNOT_HIDDEN | _ANNOT_NOVIEW))) continue;
    const field = a.subtype === 'Widget' && (a.fieldType === 'Tx' || a.fieldType === 'Ch');
    if (!field && a.subtype !== 'FreeText') continue;
    const raw = !field ? a.contentsObj?.str
      : Array.isArray(a.fieldValue) ? a.fieldValue.join(', ') : a.fieldValue;
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const [x0, y0, x1, y1] = [Math.min(a.rect[0], a.rect[2]), Math.min(a.rect[1], a.rect[3]), Math.max(a.rect[0], a.rect[2]), Math.max(a.rect[1], a.rect[3])];
    const lines = raw.replace(_XML_ILLEGAL_CONTROL_RE, '').split(/\r\n|\r|\n/).filter(l => l.trim());
    const da = a.defaultAppearanceData?.fontSize;
    const fontSize = da > 0 ? da : Math.max(6, Math.min(12, ((y1 - y0) / Math.max(1, lines.length)) * 0.7));
    lines.forEach((line, i) => out.push({
      str: toUnifiedIdeographs(line), x: x0 + 2, y: y1 - fontSize * (1 + 1.2 * i),
      width: Math.min(x1 - x0 - 4, line.length * fontSize * 0.5), fontSize,
      rotated: false, bold: false, italic: false, fontFamily: undefined,
    }));
  }
  return out;
}

// A right-to-left item that is mostly presentation forms yet holds a run of
// two or three plain letters — what pdf.js leaves where it split a ligature.
const _PRESENTATION_RE = /[\uFB50-\uFDFF\uFE70-\uFEFC]/g;
function _hasSplitLigature(item) {
  if (item.dir !== 'rtl' || !item.str) return false;
  const forms = item.str.match(_PRESENTATION_RE)?.length ?? 0;
  return forms >= 2 && /[\u0621-\u063F\u0641-\u064A]{2,3}/.test(item.str);
}

// Whether a page's text layer is to be read again by OCR: broken
// (textLayerLooksBroken: glyph codes instead of text), or a scan with a few
// words over it. A site's watermark ("موقع الاوائل", 10 letters on each of 11
// pages), a page number, or a strip of glyph codes kept the page from OCR,
// and PDF→Word gave pictures with no text at all (11 of 34 short Arabic
// documents, cloud corpus 2026-10-17). Half the page or more under raster
// images, and at most 20 letters of text, or glyph codes. Not more: a
// magazine page's photo with its 38–111 letters of headline and caption was
// OCRed in their place, and its exact text came out with dots wrong. Also
// asked by pdf2wordOcr.js, which reads such pages ahead.
export function _layerWantsOcr(layerText, opList, view) {
  if (textLayerLooksBroken(layerText)) return true;
  const letters = (layerText.match(/\p{L}/gu) ?? []).length;
  const codes = (layerText.match(_XML_ILLEGAL_CONTROL_RE) ?? []).length;
  return (letters <= 20 || codes >= letters) && _rasterCover(opList, view) >= 0.5;
}

export async function _p2wBuildPageData(pdfDoc, { onProgress = () => {}, isCancelled = () => false, ocrPage = null, actualText = null, digitFix = null, useTaggedHeadings = false } = {}) {
  const YTOL = 6;   // px — items within 6px on Y → same line (was 4; increased to group
                   //  characters with slight baseline variation, e.g. Cyrillic in some PDFs)

  // ── Pass 1: collect all items + compute global median font size ────────────
  const pageData = [];
  const allSizes = [];

  // Confidence stats — accumulated across both passes
  const _cs = {
    totalPages:         pdfDoc.numPages,
    fullPageFallbacks:  0,   // pages with no text layer (scanned)
    ocrPages:           0,   // pages read with the caller's OCR (no or broken text layer)
    brokenLayerPages:   0,   // of those, pages whose text layer was garbage
    totalLines:         0,
    rtlLines:           0,
    mathChars:          0,
    totalChars:         0,
    totalTables:        0,   // filled in Pass 2
    totalGapVisuals:    0,   // filled in Pass 2
    totalInlineVisuals: 0,   // filled in Pass 2
  };

  let frameStart = performance.now();   // tracks time since last yield — same idiom as _runPdf2Jpg
  for (let p = 1; p <= pdfDoc.numPages; p++) {
    if (isCancelled()) break;
    onProgress(10 + Math.round((p / pdfDoc.numPages) * 40),
               `Reading page ${p}/${pdfDoc.numPages}…`);

    const page    = await pdfDoc.getPage(p);
    const vp1     = page.getViewport({ scale: 1 });
    const pageH   = vp1.height;
    const pageW   = vp1.width;
    // getOperatorList() runs alongside the other two purely to force pdf.js to
    // resolve font objects into page.commonObjs — getTextContent() alone never
    // does, and without it every font's style below reports a generic CSS
    // fallback family ("sans-serif") instead of the real embedded name, so
    // bold detection silently fails on any PDF whose fonts pdf.js can't map
    // to a known family (confirmed on a real contract where headings were
    // same-size-but-bold: content.styles[...].fontFamily was "sans-serif" for
    // BOTH the bold title and regular body text — indistinguishable — while
    // page.commonObjs.get(fontName).name correctly gave
    // "CAAAAA+NotoSans-Bold" vs "DAAAAA+NotoSans-Regular").
    const upright = uprightMatrix(page);
    const includeMarkedContent = !!actualText || useTaggedHeadings;
    const [content, borderGrids, opList] = await Promise.all([
      page.getTextContent({ normalizeWhitespace: false, includeMarkedContent }),
      detectTableGrids(page, { paintedOnly: true, matrix: upright }).catch(() => []),
      page.getOperatorList().catch(() => {}),
    ]);
    if (upright) for (const it of content.items) if (it.transform) it.transform = mulMatrix(upright, it.transform);
    // Arabic ligature glyphs as the font names them. In a line drawn in visual
    // order pdf.js expands a ligature ("ﳎ", meem with jeem) into its two
    // letters and then reverses the item, so the pair comes out backwards:
    // "مجلس" read "جملس", "المتحدة" "املتحدة" (class C10: 8,057 words in 53
    // corpus documents, 2026-10-21).
    // Read the page again without that normalization, on pages showing it —
    // a run of plain Arabic letters among presentation forms — and keep the
    // ligatures whole for toArabicBaseLetters, which decomposes them in order.
    if (content.items.some(_hasSplitLigature)) {
      const raw = await page.getTextContent({ normalizeWhitespace: false, includeMarkedContent, disableNormalization: true }).catch(() => null);
      if (raw && raw.items.length === content.items.length) {
        content.items.forEach((it, k) => { if (it.dir === 'rtl' && typeof raw.items[k].str === 'string') it.str = raw.items[k].str; });
      }
    }
    // A glyph naming several letters, in a line pdf.js read backwards: its
    // letters put back in order (class C11). Pages read backwards whole are
    // turned back below, their glyphs with them.
    const glyphRuns = _glyphRuns(opList);
    const itemsAsRead = content.items;
    if (!rtlItemsAreVisual(content.items)) content.items = restoreGlyphOrder(content.items, glyphRuns?.words);
    // a page so mended was judged in reading order before it: its letters put
    // right ("لا" back to "ال") must not turn that verdict
    const glyphsMended = content.items !== itemsAsRead && content.items.some((it, k) => it !== itemsAsRead[k]);
    // Digits a font's ToUnicode names wrongly ("3122" for a drawn "2011"),
    // before ActualText, which still has the last word where a PDF gives it.
    let digits = null;
    const baseFontOf = name => { try { return page.commonObjs.get(name)?.name; } catch { return null; } };
    if (digitFix) {
      digits = await digitFix(p).catch(() => null);
      content.items = applyDigitFix(content.items, baseFontOf, digits?.fixes ?? null);
    }
    // The Word converter uses explicit heading roles for pages containing
    // Han text. Resolve IDs before ActualText processing removes the markers.
    if (useTaggedHeadings && content.items.some(i => /\p{Script=Han}/u.test(i.str ?? ''))) {
      markTaggedHeadings(content.items, await page.getStructTree().catch(() => null));
    }
    // Right-to-left scripts, presentation forms, unmapped glyphs (\0) and
    // vowel marks: where Chrome and LibreOffice put the real letters in
    // /ActualText, which pdf.js drops (see js/pdfActualText.js). Other pages
    // don't pay for reading it.
    if (actualText) {
      const needs = content.items.some(i => /[\0\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/.test(i.str ?? ''));
      content.items = applyActualText(content.items, needs ? await actualText(p).catch(() => null) : null);
    }
    // Digits as their fonts draw them ("۱۳۹۸", not "1398"), marked after
    // ActualText: it gives the digits as typed, the page shows them Persian
    content.items = markDrawnDigits(content.items, baseFontOf, digits?.drawn ?? null);
    content.items = restoreDroppedSpaces(content.items, glyphRuns);
    // fake bold drawn as copies of its text: read once (after the steps that
    // match items to the page's glyphs, which draw every copy)
    content.items = dropOverprintedText(content.items);
    const _boldFontCache = new Map(); // fontName -> boolean, one commonObjs lookup per unique font per page
    const _isFontBold = fontName => {
      if (_boldFontCache.has(fontName)) return _boldFontCache.get(fontName);
      let bold = false;
      try {
        bold = BOLD_FONT_NAME_RE.test(page.commonObjs.get(fontName)?.name || '');
      } catch { /* font object failed to resolve — fall through to false */ }
      _boldFontCache.set(fontName, bold);
      return bold;
    };
    // Real embedded font name (e.g. "Times-Roman", "CAAAAA+NotoSans-Bold") —
    // a much stronger signal than pdf.js's own style.fontFamily, which is
    // usually just a generic CSS fallback ("serif"/"sans-serif"/"monospace"),
    // not the actual typeface. Cached per unique font per page, same idiom
    // as _isFontBold above (one commonObjs lookup, not one per item).
    const _rawNameCache = new Map();
    const _rawFontName = fontName => {
      if (_rawNameCache.has(fontName)) return _rawNameCache.get(fontName);
      let name = '';
      try { name = page.commonObjs.get(fontName)?.name || ''; } catch { /* unresolved font object */ }
      _rawNameCache.set(fontName, name);
      return name;
    };
    // Real bug found via document-skeleton stress testing (list items in a
    // pdfmake-generated PDF, e.g. Quick Edit PDF's own round-trip output):
    // this used to require item.str.trim() to be truthy, dropping any
    // standalone whitespace-only text item outright. Most real-world PDF
    // generators embed inter-word spacing WITHIN a word/line's own text
    // item, so this rarely mattered — but pdfmake's renderer can emit each
    // word as its own positioned text-show op with a literal lone " " item
    // between them. Every text-reconstruction join site downstream
    // (`.join('')`, not `.join(' ')`) relies on items already carrying
    // their own necessary spacing — dropping the space items here silently
    // glues adjacent words together with zero space in the final output
    // (confirmed: "list level0 second item" -> "listlevel0seconditem").
    // Only drop items that are genuinely EMPTY after control-char-stripping;
    // a non-empty whitespace-only item is real inter-word spacing, not noise.
    const rtlVisual = !glyphsMended && rtlItemsAreVisual(content.items);
    const sizeScale = _fontSizeScale(content.items);
    const allMapped = content.items
      .filter(item => 'str' in item && item.str.replace(_XML_ILLEGAL_CONTROL_RE, '') !== '')
      .map((item, seq) => {
        const fontSize  = ((item.height > 0 ? item.height : Math.abs(item.transform[3])) || 10) * (sizeScale.get(item.fontName) ?? 1);
        const style     = content.styles[item.fontName] || {};
        const fam       = (style.fontFamily || '').toLowerCase();
        // Rotation detected when b-component dominates a-component in the transform matrix.
        // Normal text: [a≈size, b≈0, …]. Rotated 90°: [a≈0, b≈size, …].
        const isRotated = Math.abs(item.transform[1]) > Math.abs(item.transform[0]) * 0.5;
        // pdf.js normally returns dir:'rtl' items already in logical order; only when
        // rtlItemsAreVisual() finds the page in visual order does _visualRTLToLogical
        // restore it (keeping embedded LTR words intact).
        // Strip XML-illegal control characters (NUL and the rest of the C0
        // range except tab/LF/CR) produced by fonts with ToUnicode CMap
        // gaps — a real, non-synthetic case found on some Arabic/ligature-
        // heavy fonts, not just a hypothetical. Passing these straight
        // through into docx.js's TextRun produces a literally invalid
        // Office file (confirmed: a fresh DOMParser re-parse of the
        // produced document.xml throws "PCDATA invalid Char value N" at
        // the exact byte) — in Quick Edit specifically, docx-preview's own
        // re-parse of that invalid XML throws, surfacing as a raw,
        // untranslated 'DOCX_PARSE_FAILED' with the editor never opening.
        const str = dropCjkGapSpaces(toUnifiedIdeographs((item.dir === 'rtl' && rtlVisual) ? _visualRTLToLogical(item.str) : item.str))
          .replace(_XML_ILLEGAL_CONTROL_RE, '');
        return {
          seq,      // content-stream order — see reorderVisualRtlLine
          str,
          x:        item.transform[4],
          y:        item.transform[5],
          width:    item.width || 0,
          fontSize,
          rtl:      item.dir === 'rtl',   // which end its first and last characters sit at (joinSplitNumbers)
          // a vertical font's column, drawn top to bottom, as one item (pdf2wordVertical.js)
          ...(item.dir === 'ttb' ? { ttb: item.height || 0 } : {}),
          rotated:  isRotated,
          bold:     _isFontBold(item.fontName) || BOLD_FONT_NAME_RE.test(fam),
          italic:   /italic|oblique/.test(fam),
          fontFamily: _pptxSafeFontFace(_rawFontName(item.fontName), fam),
          ...(item.drawnDigits ? { drawnDigits: item.drawnDigits } : {}),
          ...(item.taggedHeading ? { taggedHeading: item.taggedHeading } : {}),
        };
      });

    // Filled-in form fields. Their values live in widget annotations, which
    // getTextContent() never returns — a filled form came out with every
    // answer missing (a Dutch application form: 3.7k of its 6.4k characters,
    // found by the nightly corpus detectors, 2026-10-15). Text and choice
    // fields' values join the page's text at their own place, one item per
    // line of a multi-line value; hidden or empty fields add nothing. So does
    // a FreeText annotation's text (see _annotationTextItems).
    allMapped.push(...(await _annotationTextItems(page).catch(() => [])).map((it, i) => ({ seq: allMapped.length + i, ...it })));

    // A page with no text layer (a scan), or a broken one: its words from the
    // caller's OCR, if any. A broken layer whose page OCR can't read (language
    // not detected) is kept as it is.
    const hasText = allMapped.some(i => i.str.trim());
    const layerText = content.items.map(i => i.str ?? '').join(' ');
    const broken  = hasText && _layerWantsOcr(layerText, opList, page.view);
    const ocrItems = (!hasText || broken) && ocrPage ? await ocrPage(page, p) : null;
    if (ocrItems?.length) {
      if (broken) { allMapped.length = 0; _cs.brokenLayerPages++; }
      ocrItems.forEach((item, seq) => allMapped.push({
        seq, str: item.str, x: item.x, y: item.y, width: item.width, fontSize: item.fontSize,
        rotated: false, bold: !!item.bold, italic: false, fontFamily: undefined, ocr: true,
        ...(item.partial ? { partial: true } : {}),
        ...(item.conf !== undefined ? { conf: item.conf } : {}),
      }));
      _cs.ocrPages++;
    }

    // Rotated items (vertical column headers in tables) are processed separately
    // so they don't pollute normal line-grouping.
    const items        = allMapped.filter(i => !i.rotated);
    const rotatedItems = allMapped.filter(i =>  i.rotated);
    // vertical Japanese / Chinese: its columns turned into lines (pdf2wordVertical.js)
    uprightVerticalText(items, pageW);

    // Group normal items into lines
    const lines = [];
    for (const item of [...items].sort((a, b) => b.y - a.y)) {
      let merged = false;
      for (const ln of lines) {
        if (Math.abs(ln.y - item.y) <= YTOL) { ln.items.push(item); merged = true; break; }
      }
      if (!merged) lines.push({ y: item.y, items: [item] });
    }
    lines.forEach(ln => {
      const txt    = ln.items.map(i => i.str).join('');
      const rtlCnt = (txt.match(/[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\uFB1D-\uFB4F\uFB50-\uFDFF\uFE70-\uFEFF]/g) || []).length;
      ln.rtl = rtlCnt > 0;  // any RTL chars -> paragraph gets <w:bidi/>
      // RTL lines: keep pdf.js content-stream order (logical Unicode order for well-formed PDFs).
      // Sorting by X would reverse word order on pure-Arabic lines and break mixed
      // lines like "Arabic (العربية)" where LTR words have lower X than RTL words.
      // Word's built-in BiDi algorithm handles display when bidirectional:true is set.
      // Exception: a stream drawn left-to-right (visual) — see reorderVisualRtlLine.
      if (rtlCnt === 0) {
        ln.items.sort((a, b) => a.x - b.x);
        markLetterSpacing(ln.items);
      }
      else {
        reorderVisualRtlLine(ln.items);
        joinSplitNumbers(ln.items);
        for (const item of ln.items) item.str = toArabicBaseLetters(item.str);
      }
    });

    // Column-aware line re-splitting — see _splitCrossColumnLines() below
    // for why this has to happen here, before anything else touches `lines`.
    const columnRegions = pageW ? _splitCrossColumnLines(lines, pageW) : null;

    allSizes.push(...items.map(i => i.fontSize).filter(s => s > 0));
    // cover: how much of the page pictures and coloured shapes cover, ocr: its words read by
    // OCR — what PDF→Word's designed-page check reads (_p2wDesignedPage)
    pageData.push({ lines, rotatedItems, borderGrids, pageH, pageW, items, columnRegions,
      cover: _paintCover(opList, page.view), ocr: !!ocrItems?.length });

    // Accumulate confidence stats from this page
    _cs.totalLines += lines.length;
    _cs.rtlLines   += lines.filter(ln => ln.rtl).length;
    if (!lines.length) _cs.fullPageFallbacks++;
    for (const item of items) {
      const s = item.str;
      _cs.totalChars += s.length;
      // Math Unicode blocks: operators (2200-22FF), arrows (2190-21FF),
      // letterlike (2100-214F), Greek (0370-03FF as formula proxy)
      for (const ch of s) {
        const cp = ch.codePointAt(0);
        if ((cp >= 0x2190 && cp <= 0x22FF) || (cp >= 0x2100 && cp <= 0x214F) ||
            (cp >= 0x0370 && cp <= 0x03FF)) _cs.mathChars++;
      }
    }

    page.cleanup?.();

    // No yield point existed anywhere in this loop before — a real user
    // report (413.5ms max single-frame gap on a 25-page table-heavy PDF,
    // measured with 4x CPU throttle) traced back to this being the one
    // remaining unchunked per-page loop in the whole pdf2word/pdf2excel
    // family. Same budget-checked yield idiom _runPdf2Jpg already uses —
    // caps the worst single frame gap at roughly "one page's cost" instead
    // of "the whole document's cost", without moving any code off-thread.
    const now = performance.now();
    if (now - frameStart >= _FRAME_BUDGET_MS) {
      await _yieldToUI();
      frameStart = performance.now();
    }
  }

  const sorted = [...allSizes].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] || 10;

  // ── Post-Pass-1: Uzbek CamScanner OCR normalization ───────────────────────
  // CamScanner's OCR maps the Uzbek modifier letters oʻ (U+02BB) and gʻ to
  // the byte sequence that pdf.js decodes as "oâ" / "gâ".
  // We fix this ONLY when the document is detected as Uzbek OCR:
  //   ratio = count(oâ | gâ | Oâ | Gâ) / count(all â) > 0.75
  // This keeps French/Portuguese/Romanian/Vietnamese â intact — in those
  // languages â appears after many letters (b, c, ch, t, m, p…), so the
  // oâ+gâ ratio stays well below 0.75.
  {
    let totalAcirc = 0, uzbekAcirc = 0;
    for (const { lines } of pageData) {
      for (const ln of lines) {
        for (const item of ln.items) {
          const all  = (item.str.match(/â/g)       || []).length;
          const uz   = (item.str.match(/[oOgG]â/g) || []).length;
          totalAcirc += all;
          uzbekAcirc += uz;
        }
      }
    }
    if (totalAcirc >= 3 && uzbekAcirc / totalAcirc > 0.75) {
      for (const { lines } of pageData) {
        for (const ln of lines) {
          for (const item of ln.items) {
            item.str = item.str
              .replace(/oâ/g, 'oʻ').replace(/Oâ/g, 'Oʻ')
              .replace(/gâ/g, 'gʻ').replace(/Gâ/g, 'Gʻ');
          }
        }
      }
    }
  }

  // ── Post-Pass-1: CP1251-as-CP1252 Cyrillic mojibake correction ────────────
  // Gated document-wide (same shape as the Uzbek pass above), not per-item:
  // the correction itself (_fixCyrillicMojibake) is already safe to call on
  // any string since it only touches a specific Latin-1-supplement codepoint
  // range, so the only real risk is misfiring on genuine French/German/
  // Spanish/Portuguese text that legitimately uses those same accented
  // letters. Those languages mix accented letters into otherwise mostly-
  // plain-ASCII running text (ratio well under half); a document where this
  // bug is real instead has entire Cyrillic words rendered as a wall of
  // accented-Latin substitutes, so the ratio sits far higher. Counting only
  // ASCII-or-mapped letters (ignoring already-correct Cyrillic elsewhere in
  // the same document, e.g. a differently-encoded heading) keeps the ratio
  // from being diluted by text this pass has no opinion about either way.
  {
    let relevantLetters = 0, garbledLetters = 0;
    for (const { lines } of pageData) {
      for (const ln of lines) {
        for (const item of ln.items) {
          for (const ch of item.str) {
            if (_CYR_MOJIBAKE_MAP[ch]) { garbledLetters++; relevantLetters++; }
            else if (/[A-Za-z]/.test(ch)) relevantLetters++;
          }
        }
      }
    }
    if (relevantLetters >= 20 && garbledLetters / relevantLetters > 0.5) {
      for (const { lines } of pageData) {
        for (const ln of lines) {
          for (const item of ln.items) item.str = _fixCyrillicMojibake(item.str);
        }
      }
    }
  }

  // ── Post-Pass-1: build watermark filter ───────────────────────────────────
  // Short text appearing on ≥ ⅔ of pages (min 3) is treated as a repeated
  // watermark / header / footer and suppressed in output.
  const _repeatTextSet = new Set();
  {
    // lineText → the height (share of the page, from the bottom) it sits at on
    // each page it appears on
    const where = new Map();
    for (const { lines, pageH } of pageData) {
      const seenOnPage = new Set();
      for (const ln of lines) {
        const raw = ln.items.map(i => i.str).join('').trim();
        const t   = _normWatermark(raw);
        if (t.length > 0 && t.length <= 60 && !seenOnPage.has(t)) {
          seenOnPage.add(t);
          if (!where.has(t)) where.set(t, []);
          where.get(t).push(pageH ? ln.y / pageH : 0);
        }
      }
    }
    // Text must appear on ≥ ⅔ of pages (min 3) to be treated as a watermark.
    // Using ⅓ was too aggressive: on a 9-page doc a heading on 3 pages (33%)
    // would be suppressed. ⅔ preserves legitimate section titles that happen to
    // repeat while still catching CamScanner stamps (100% frequency).
    // And at the same height on those pages (±3 % of the page): a stamp, header
    // or footer sits where it sat on the page before; a name a list repeats on
    // every page doesn't. A UN document listing committee chairs lost
    // "彼得·维蒂希(德国)" once its line stood as a paragraph of its own
    // (2026-10-27) — any repeated line set apart was deleted wherever it was.
    const minPages = Math.max(3, Math.ceil(pageData.length * 2 / 3));
    for (const [t, ys] of where) {
      // Never suppress pure integers — those are handled separately as page numbers
      if (ys.length < minPages || /^\d+$/.test(t)) continue;
      const mid = [...ys].sort((a, b) => a - b)[Math.floor(ys.length / 2)];
      if (ys.filter(y => Math.abs(y - mid) <= 0.03).length >= minPages) _repeatTextSet.add(t);
    }
  }

  // ── Post-Pass-1: build page-number PATTERN filter ─────────────────────────
  // A variable page-number footer/header ("Page 1 of 4", "Page 2 of 4", ...,
  // "1/4", "- 4 -") differs per page by design, so it never matches the
  // exact-string _repeatTextSet above and used to leak into the body as its
  // own paragraph on every page (real, competitor-verified gap — competitors
  // A and B both strip this). Digit-normalizing ("Page # of #") lets
  // the same cross-page-repetition idea catch it, restricted to lines near
  // the top or bottom of the page (first/last 3 lines by index — same
  // position proxy the bare-integer page-number skip below already uses)
  // so a real recurring heading with a changing number ("Q1 Results" / "Q2
  // Results" as a body section title) is never at risk: it would digit-
  // normalize to the same pattern too, but sits in the body, not the edge.
  const _repeatPatternSet = new Set();
  {
    const freq = new Map(); // digit-normalized pattern -> number of pages it appeared on (edge lines only)
    for (const { lines } of pageData) {
      const seenOnPage = new Set();
      const edgeIdxs = new Set([
        ...lines.slice(0, 3).map((_, i) => i),
        ...lines.slice(-3).map((_, i) => lines.length - 3 + i),
      ]);
      for (const idx of edgeIdxs) {
        const ln  = lines[idx];
        if (!ln) continue;
        const raw = ln.items.map(i => i.str).join('').trim();
        const t   = _normWatermark(raw);
        if (!t || t.length > 60) continue;
        const pattern = _normDigits(t);
        if (pattern === t) continue; // no digits at all — _repeatTextSet above already covers this
        if (!seenOnPage.has(pattern)) {
          seenOnPage.add(pattern);
          freq.set(pattern, (freq.get(pattern) || 0) + 1);
        }
      }
    }
    const minPages = Math.max(3, Math.ceil(pageData.length * 2 / 3));
    for (const [pattern, cnt] of freq) {
      if (cnt >= minPages) _repeatPatternSet.add(pattern);
    }
  }

  return { pageData, median, repeatTextSet: _repeatTextSet, repeatPatternSet: _repeatPatternSet, cs: _cs };
}
