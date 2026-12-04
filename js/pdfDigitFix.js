// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// ============================================================
//  pdfDigitFix.js — digits whose ToUnicode names them wrongly (class C4,
//  tests/corpus/ERROR_CLASSES.md), for the text readers.
//
//  A PDF can draw "2011" and name its glyphs "3122" in ToUnicode: pdf.js —
//  every text reader — then gives the wrong number, and it looks right in
//  Word (26 of 269 Arabic-script corpus documents with digits, 2026-10-21).
//  The embedded font's own Unicode cmap usually knows the right digit; where
//  it disagrees with ToUnicode, the glyph's outline decides between the two
//  (js/digitGlyphs.js) — on 20 of the 46 corpus documents where they
//  disagreed it was the font's cmap that was wrong.
//
//  For each font (a Type0 font over an embedded TrueType program, the case
//  all the measured documents had) this finds the digit glyphs to correct;
//  for each page, the digits every font draws, in drawing order — the digit
//  ToUnicode names and the right one when it differs. applyDigitFix pairs
//  them with pdf.js's text items font by font; where the counts or the
//  digits themselves don't line up it changes nothing.
// ============================================================

import { contentOps, pdfLibDocOf } from './pdfActualText.js';
import { parseFont, unicodeCmap, codeCmap, digitGlyphs, glyphPolygons, rasterize, bbox, digitScore } from './digitGlyphs.js';

const DIGIT_BASES = [0x30, 0x660, 0x6F0];
const digitOf = ch => {
  const c = ch.codePointAt(0);
  for (const b of DIGIT_BASES) if (c >= b && c <= b + 9) return [c - b, b];
  return null;
};

// A ToUnicode CMap: code (number) → string, from bfchar and bfrange.
export function parseToUnicode(text) {
  const map = new Map();
  const hex = h => parseInt(h, 16);
  const str = h => {
    let s = '';
    for (let i = 0; i + 4 <= h.length; i += 4) s += String.fromCharCode(parseInt(h.slice(i, i + 4), 16));
    return s;
  };
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const m of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) map.set(hex(m[1]), str(m[2]));
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<[0-9a-fA-F]*>|\[[^\]]*\])/g)) {
      const lo = hex(m[1]), hi = hex(m[2]);
      if (hi - lo > 0xFFFF) continue;
      if (m[3][0] === '[') {
        const list = [...m[3].matchAll(/<([0-9a-fA-F]*)>/g)].map(x => str(x[1]));
        for (let c = lo; c <= hi && c - lo < list.length; c++) map.set(c, list[c - lo]);
      } else {
        const first = m[3].slice(1, -1);
        const last = parseInt(first.slice(-4), 16);
        for (let c = lo; c <= hi; c++) map.set(c, str(first.slice(0, -4)) + String.fromCharCode(last + c - lo));
      }
    }
  }
  return map;
}

// The digit glyphs of one font whose ToUnicode digit is wrong, as
// code → the right digit in ToUnicode's own script; null when the font is
// not one this reads, or has nothing to correct, or the shapes don't agree.
export function fontDigitFixes(PDFLib, ctx, fontDict, templates) {
  const { PDFName, PDFArray, PDFDict, PDFRawStream, decodePDFRawStream } = PDFLib;
  const name = k => fontDict.get(PDFName.of(k));
  if (name('Subtype') !== PDFName.of('Type0') || name('Encoding') !== PDFName.of('Identity-H')) return null;
  const desc = ctx.lookup(fontDict.lookup(PDFName.of('DescendantFonts'), PDFArray)?.get(0), PDFDict);
  if (!desc || desc.get(PDFName.of('Subtype')) !== PDFName.of('CIDFontType2')) return null;
  const file = desc.lookup(PDFName.of('FontDescriptor'), PDFDict)?.lookup(PDFName.of('FontFile2'));
  const tu = fontDict.lookup(PDFName.of('ToUnicode'));
  if (!(file instanceof PDFRawStream) || !(tu instanceof PDFRawStream)) return null;
  const c2g = desc.lookup(PDFName.of('CIDToGIDMap'));
  let gidOf = cid => cid;                                   // Identity, the default
  if (c2g instanceof PDFRawStream) {
    const m = decodePDFRawStream(c2g).decode();
    gidOf = cid => (2 * cid + 1 < m.length ? (m[2 * cid] << 8) | m[2 * cid + 1] : 0);
  }
  const font = parseFont(decodePDFRawStream(file).decode());
  if (!font) return null;
  const digits = digitGlyphs(unicodeCmap(font));
  if (!digits.size) return null;
  const names = parseToUnicode(new TextDecoder('latin1').decode(decodePDFRawStream(tu).decode()));

  // every code whose ToUnicode is one digit and whose glyph the font calls another
  const candidates = [];
  for (const [code, s] of names) {
    const said = s.length === 1 ? digitOf(s) : null;
    const g = said && gidOf(code);
    const own = said && digits.get(g);
    if (own && own[0] !== said[0]) candidates.push({ code, g, said, own });
  }
  if (!candidates.length) return null;

  // the shape decides, glyph by glyph; the font is corrected only where it
  // agrees with the font's cmap on most of them
  const height = new Map();
  for (const [g, [, base]] of digits) {
    const p = glyphPolygons(font, g);
    if (p) { const b = bbox(p); height.set(g, [b.y1 - b.y0, base, p]); }
  }
  const tallest = base => Math.max(0, ...[...height.values()].filter(([, b]) => b === base).map(([h]) => h));
  let agree = 0, judged = 0;
  for (const c of candidates) {
    const h = height.get(c.g);
    if (!h) continue;
    const img = rasterize(h[2]), relH = h[0] / (tallest(h[1]) || 1);
    judged++;
    if (digitScore(img, relH, c.own[0], templates) > digitScore(img, relH, c.said[0], templates)) agree++;
  }
  if (!judged || agree * 3 < judged * 2) return null;
  const fixes = new Map();
  for (const c of candidates) fixes.set(c.code, String.fromCharCode(c.said[1] + c.own[0]));
  return fixes;
}

// Digits drawn in another script than the one ToUnicode names (2026-12-04).
// Iranian fonts — B Nazanin, B Mitra, W Nazanin… — name their digits 0–9 and
// draw them Persian: the page shows "۱۳۹۸", the text says "1398". Set in
// any other font, as PDF to PowerPoint sets Persian text, the digits came out
// Latin — on 9 of 10 corpus documents in these fonts, and a Persian user's
// "not working - text was in persian" (pdf2ppt, 2026-12-04). Each digit
// glyph's outline is judged against Latin and Arabic-script reference digits
// (js/digitTemplates.js); a font whose digits are, two in three or more,
// drawn in Arabic script → that script's first code point (0x6F0 or
// 0x660, or UNSURE between the two); 0x30 for Latin ones; null when it has
// no digit glyph to judge.
// Persian or Arabic-Indic: their 4, 5 and 6 differ and decide; a font that
// draws none of those is UNSURE (−1), and its page's text decides
// (applyDrawnDigits).
const PERSIAN_ONLY = /[\u067E\u0686\u0698\u06A9\u06AF\u06CC]/;
const UNSURE = -1;
export function fontDrawnDigits(PDFLib, ctx, fontDict, templates) {
  const glyphs = fontGlyphs(PDFLib, ctx, fontDict);
  if (!glyphs) return null;
  const { font, names, gidOf } = glyphs;
  const judged = [];
  for (const [code, str] of names) {
    if (str.length !== 1 || str < '0' || str > '9' || str === '1') continue;   // a Latin 1 and a Persian ۱ look alike
    const p = glyphPolygons(font, gidOf(code));
    if (p) judged.push({ code, value: +str, polys: p, b: bbox(p) });
  }
  if (!judged.length) return null;
  const tallest = Math.max(...judged.map(j => j.b.y1 - j.b.y0)) || 1;
  const by = script => templates.filter(t => t.script === script);
  const latin = by(0x30), persian = by(0x6F0), arabic = by(0x660);
  let drawnArabic = 0, says = 0, saysPersian = 0;
  for (const j of judged) {
    const img = rasterize(j.polys), relH = (j.b.y1 - j.b.y0) / tallest;
    const p = digitScore(img, relH, j.value, persian), a = digitScore(img, relH, j.value, arabic);
    if (Math.max(p, a) <= digitScore(img, relH, j.value, latin)) continue;
    drawnArabic++;
    if (j.value >= 4 && j.value <= 6) { says++; if (p > a) saysPersian++; }
  }
  if (drawnArabic * 3 < judged.length * 2) return 0x30;
  return says ? (saysPersian * 2 >= says ? 0x6F0 : 0x660) : UNSURE;
}

// A font's program and how its codes reach its glyphs: a Type0 font on
// Identity-H with a TrueType CIDFont (CIDToGIDMap), or a simple TrueType
// font (its own symbol or Mac cmap). names: code → text, from ToUnicode, or
// the code itself for a simple font that has none. null for anything else.
function fontGlyphs(PDFLib, ctx, fontDict) {
  const { PDFName, PDFArray, PDFDict, PDFRawStream, decodePDFRawStream } = PDFLib;
  const name = k => fontDict.get(PDFName.of(k));
  const tu = fontDict.lookup(PDFName.of('ToUnicode'));
  const names = tu instanceof PDFRawStream ? parseToUnicode(new TextDecoder('latin1').decode(decodePDFRawStream(tu).decode())) : null;
  if (name('Subtype') === PDFName.of('Type0')) {
    if (name('Encoding') !== PDFName.of('Identity-H') || !names) return null;
    const first = fontDict.lookupMaybe(PDFName.of('DescendantFonts'), PDFArray)?.get(0);
    const desc = first && ctx.lookupMaybe(first, PDFDict);
    if (!desc || desc.get(PDFName.of('Subtype')) !== PDFName.of('CIDFontType2')) return null;
    const file = desc.lookupMaybe(PDFName.of('FontDescriptor'), PDFDict)?.lookup(PDFName.of('FontFile2'));
    if (!(file instanceof PDFRawStream)) return null;
    const font = parseFont(decodePDFRawStream(file).decode());
    if (!font) return null;
    const c2g = desc.lookup(PDFName.of('CIDToGIDMap'));
    let gidOf = cid => cid;                                   // Identity, the default
    if (c2g instanceof PDFRawStream) {
      const m = decodePDFRawStream(c2g).decode();
      gidOf = cid => (2 * cid + 1 < m.length ? (m[2 * cid] << 8) | m[2 * cid + 1] : 0);
    }
    return { font, names, gidOf };
  }
  if (name('Subtype') !== PDFName.of('TrueType')) return null;
  const file = fontDict.lookupMaybe(PDFName.of('FontDescriptor'), PDFDict)?.lookup(PDFName.of('FontFile2'));
  if (!(file instanceof PDFRawStream)) return null;
  const font = parseFont(decodePDFRawStream(file).decode());
  if (!font) return null;
  const own = codeCmap(font);
  const uni = own.size ? null : unicodeCmap(font);
  const all = names ?? new Map(Array.from({ length: 10 }, (_, d) => [0x30 + d, String(d)]));
  return { font, names: all, gidOf: code => (own.size ? own.get(code) : uni.get(all.get(code)?.codePointAt(0))) ?? 0 };
}

// A reader for one pdf.js document: pageNum → Promise<Map<baseFont, {said,
// right}[]> | null> — per font, its digits in drawing order. null when no
// font of the page has anything to correct (the common case: one pass over
// the fonts, no content stream read).
// The reference digits, fetched only when a font needs judging.
export const loadDigitTemplates = async () => (await import('./digitTemplates.js')).digitTemplates();

// → { fixes: pageDigits' map | null, drawn: pageDrawnDigits' map | null }.
// drawnDigits (PDF to PowerPoint): also the digits as their fonts draw them
// (fontDrawnDigits) — "۱۳۹۸" where the text says "1398".
export function createDigitFixReader(pdfDoc, loadTemplates, { drawnDigits = false } = {}) {
  const fixesByFont = new Map();                            // font dict ref tag → fixes | null
  const drawnByFont = new Map();                            // font dict ref tag → drawn script | null
  let templates = null;
  const getTemplates = async () => (templates ??= await loadTemplates());
  return async pageNum => {
    const doc = await pdfLibDocOf(pdfDoc);
    if (!doc) return null;
    const fixes = await pageDigits(window.PDFLib, doc, pageNum - 1, fixesByFont, getTemplates).catch(() => null);
    const drawn = drawnDigits ? await pageDrawnDigits(window.PDFLib, doc, pageNum - 1, drawnByFont, getTemplates).catch(() => null) : null;
    return fixes || drawn ? { fixes, drawn } : null;
  };
}

export async function pageDigits(PDFLib, doc, pageIndex, cache, getTemplates) {
  const { PDFName, PDFDict, PDFArray, PDFRawStream, PDFStream, PDFRef, decodePDFRawStream } = PDFLib;
  const ctx = doc.context;
  const node = doc.getPage(pageIndex).node;
  const fontsOf = res => res?.lookupMaybe(PDFName.of('Font'), PDFDict);

  // the page's fonts and its forms', and whether any needs correcting
  const seen = new Set();
  // each resource dictionary once: LibreOffice gives a page's transparency
  // groups the page's own resources, which list every group — each form opened
  // every form again, eight levels deep (234 forms on a page of 423708: k^8
  // visits, the tab froze for good)
  const visited = new Set();
  let any = false;
  const visit = async (res, depth) => {
    if (!res || visited.has(res)) return;
    visited.add(res);
    const fonts = fontsOf(res);
    if (fonts) {
      for (const [, ref] of fonts.entries()) {
        const key = ref instanceof PDFRef ? ref.tag : null;
        if (!key || seen.has(key)) continue;
        seen.add(key);
        if (!cache.has(key)) {
          const dict = ctx.lookup(ref, PDFDict);
          // only a font that could need it pays for the templates
          const quick = dict && dict.get(PDFName.of('Subtype')) === PDFName.of('Type0');
          cache.set(key, quick ? fontDigitFixes(PDFLib, ctx, dict, await getTemplates()) : null);
        }
        if (cache.get(key)) any = true;
      }
    }
    const xo = res?.lookupMaybe(PDFName.of('XObject'), PDFDict);
    if (xo && depth < 8) {
      for (const [, ref] of xo.entries()) {
        const form = ctx.lookup(ref);
        if (form instanceof PDFStream && form.dict.get(PDFName.of('Subtype')) === PDFName.of('Form')) {
          await visit(form.dict.lookupMaybe(PDFName.of('Resources'), PDFDict), depth + 1);
        }
      }
    }
  };
  await visit(node.Resources(), 0);
  if (!any) return null;

  // the digits each font draws, in order (all fonts: pdf.js pairs by base
  // font name, and two fonts can share one)
  const streamBytes = s => (s instanceof PDFRawStream ? decodePDFRawStream(s).decode() : s.getContents());
  const out = new Map();
  const toUni = new Map();
  const walk = (bytes, res, depth) => {
    let font = null;
    const show = strs => {
      if (!font) return;
      const { base, twoByte, names, fixes } = font;
      let list = out.get(base);
      if (!list) out.set(base, (list = []));
      for (const s of strs) {
        for (let k = 0; k + (twoByte ? 1 : 0) < s.length; k += twoByte ? 2 : 1) {
          const code = twoByte ? (s[k] << 8) | s[k + 1] : s[k];
          const said = names ? names.get(code) ?? '' : String.fromCharCode(code);
          for (const ch of said) if (digitOf(ch)) list.push({ said: ch, right: (said.length === 1 && fixes?.get(code)) || ch });
        }
      }
    };
    for (const { op, args } of contentOps(bytes)) {
      if (op === 'Tf' && args[0]?.name) {
        const ref = fontsOf(res)?.get(PDFName.of(args[0].name));
        const dict = ref && ctx.lookup(ref, PDFDict);
        if (!dict) { font = null; continue; }
        const key = ref instanceof PDFRef ? ref.tag : null;
        if (!toUni.has(dict)) {
          const tu = dict.lookup(PDFName.of('ToUnicode'));
          toUni.set(dict, tu instanceof PDFRawStream ? parseToUnicode(new TextDecoder('latin1').decode(decodePDFRawStream(tu).decode())) : null);
        }
        const baseName = dict.get(PDFName.of('BaseFont'))?.decodeText?.() ?? String(dict.get(PDFName.of('BaseFont')) ?? '').replace(/^\//, '');
        font = { base: baseName, twoByte: dict.get(PDFName.of('Subtype')) === PDFName.of('Type0'), names: toUni.get(dict), fixes: key ? cache.get(key) : null };
      } else if (op === 'Tj' || op === "'") show([args[0]?.str].filter(Boolean));
      else if (op === '"') show([args[2]?.str].filter(Boolean));
      else if (op === 'TJ') show((args[0]?.arr ?? []).map(a => a.str).filter(Boolean));
      else if (op === 'Do' && args[0]?.name && depth < 8) {
        const ref = res?.lookupMaybe(PDFName.of('XObject'), PDFDict)?.get(PDFName.of(args[0].name));
        const form = ref && ctx.lookup(ref);
        if (form instanceof PDFStream && form.dict.get(PDFName.of('Subtype')) === PDFName.of('Form')) {
          walk(streamBytes(form), form.dict.lookupMaybe(PDFName.of('Resources'), PDFDict) ?? res, depth + 1);
        }
      }
    }
  };
  const contents = node.Contents();
  const parts = contents instanceof PDFArray ? contents.asArray().map(r => ctx.lookup(r)) : contents ? [contents] : [];
  const all = parts.map(streamBytes);
  const joined = new Uint8Array(all.reduce((n, b) => n + b.length + 1, 0));
  let at = 0;
  for (const b of all) { joined.set(b, at); at += b.length; joined[at++] = 0x0A; }
  walk(joined, node.Resources(), 0);
  // only fonts with something to correct are worth pairing
  for (const [base, list] of out) if (!list.some(d => d.right !== d.said)) out.delete(base);
  return out.size ? out : null;
}

// pdf.js text items with their digits corrected: per base font, the items'
// digits are walked in item order against the font's digits in drawing
// order, and an item is corrected only where every one of its digits is the
// one ToUnicode names, in that order. Not backwards: pdf.js doesn't always
// take a digit from ToUnicode — on a corpus document it gave the right
// "2018" where ToUnicode, read in drawing order, says "8102" — and a
// reversed match there would have turned the right number into the wrong
// one. A font whose digit count differs keeps its text.
export function applyDigitFix(items, baseFontOf, fixes) {
  if (!fixes) return items;
  const byFont = new Map();
  for (const it of items) {
    if (typeof it.str !== 'string' || !it.fontName) continue;
    const base = baseFontOf(it.fontName);
    if (!base || !fixes.has(base)) continue;
    if (!byFont.has(base)) byFont.set(base, []);
    byFont.get(base).push(it);
  }
  for (const [base, its] of byFont) {
    const list = fixes.get(base);
    const counts = its.map(it => [...it.str].filter(digitOf).length);
    if (counts.reduce((a, b) => a + b, 0) !== list.length) continue;
    let at = 0;
    for (let i = 0; i < its.length; i++) {
      const it = its[i], n = counts[i];
      if (!n) continue;
      const slice = list.slice(at, at + n);
      at += n;
      const mine = [...it.str].filter(digitOf);
      if (!slice.every((d, k) => d.said === mine[k])) continue;
      let k = 0;
      it.str = [...it.str].map(ch => (digitOf(ch) ? slice[k++].right : ch)).join('');
    }
  }
  return items;
}

const familyOf = base => (base ?? '').replace(/^[A-Z]{6}\+/, '');

// The fonts of one page that draw their digits in Arabic script, as font
// family (the base font without its subset tag: pdf.js may give a page's text
// a copy of the font loaded for another page, tagged "CEAADT+" where this
// page's says "EXVHFP+") → the script's first code point (0x6F0 Persian,
// 0x660 Arabic-Indic, or UNSURE);
// null when none does. Fonts sharing a base name must not disagree (one
// without digits has no say). Every font of the page and of its forms, each
// judged once (cache: font ref tag → script | null); a font this can't read
// is left as it is, not the page.
export async function pageDrawnDigits(PDFLib, doc, pageIndex, cache, getTemplates) {
  const { PDFName, PDFDict, PDFStream, PDFRef } = PDFLib;
  const ctx = doc.context;
  const out = new Map();
  const visited = new Set();
  const visit = async (res, depth) => {
    if (!res || visited.has(res)) return;
    visited.add(res);
    for (const [, ref] of res.lookupMaybe(PDFName.of('Font'), PDFDict)?.entries() ?? []) {
      if (!(ref instanceof PDFRef)) continue;
      const dict = ctx.lookupMaybe(ref, PDFDict);
      if (!dict) continue;
      if (!cache.has(ref.tag)) {
        const kind = dict.get(PDFName.of('Subtype'));
        let script = null;
        if (kind === PDFName.of('Type0') || kind === PDFName.of('TrueType')) {
          try { script = fontDrawnDigits(PDFLib, ctx, dict, await getTemplates()); } catch { /* left as it is */ }
        }
        cache.set(ref.tag, script);
      }
      const base = familyOf(dict.get(PDFName.of('BaseFont'))?.decodeText?.() ?? String(dict.get(PDFName.of('BaseFont')) ?? '').replace(/^\//, ''));
      const script = cache.get(ref.tag);
      if (script === null) continue;
      out.set(base, out.has(base) && out.get(base) !== script ? 0 : script);   // 0: they disagree
    }
    const xo = res.lookupMaybe(PDFName.of('XObject'), PDFDict);
    if (xo && depth < 8) {
      for (const [, ref] of xo.entries()) {
        const form = ctx.lookup(ref);
        if (form instanceof PDFStream && form.dict.get(PDFName.of('Subtype')) === PDFName.of('Form')) {
          await visit(form.dict.lookupMaybe(PDFName.of('Resources'), PDFDict), depth + 1);
        }
      }
    }
  };
  await visit(doc.getPage(pageIndex).node.Resources(), 0);
  for (const [base, script] of out) if (script !== 0x6F0 && script !== 0x660 && script !== UNSURE) out.delete(base);
  return out.size ? out : null;
}

// pdf.js text items marked with the script their font draws Latin-named
// digits in (pageDrawnDigits): item.drawnDigits = 0x6F0 or 0x660. Marked,
// not rewritten: Persian digits sit in the Arabic block, and the reading
// order work after this — right-to-left lines, runs, numbers split across
// items — took them for letters (a table's numbers came out reordered,
// 2026-12-04); the writer of the output rewrites them (writeDrawnDigits).
// UNSURE between Persian and Arabic-Indic: Persian when the page has a
// letter only Persian has (پ چ ژ گ ک ی).
export function markDrawnDigits(items, baseFontOf, drawn) {
  if (!drawn) return items;
  const persian = items.some(it => PERSIAN_ONLY.test(it.str ?? '')) ? 0x6F0 : 0x660;
  for (const it of items) {
    if (typeof it.str !== 'string' || !it.fontName || !/[0-9]/.test(it.str)) continue;
    const script = drawn.get(familyOf(baseFontOf(it.fontName)));
    if (script) it.drawnDigits = script === UNSURE ? persian : script;
  }
  return items;
}

// text with its Latin digits in the script (0x6F0, 0x660) its font draws them
export const writeDrawnDigits = (text, script) => (script ? text.replace(/[0-9]/g, d => String.fromCharCode(script + +d)) : text);
