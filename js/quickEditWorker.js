// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// ============================================================
//  quickEditWorker.js — the heavy half of Quick Edit's in-place save, off
//  the page's main thread (driven by js/quickEditOriginal.js).
//
//  Why (2026-11-12, a 300-page Chinese book on a phone, CPU 4×): the save
//  took 15 s and the tab was frozen for 12.6 s of it, the longest single
//  freeze 4.7 s — MuPDF opening, redacting and saving every page (3.6 s),
//  pdf-lib saving the file with the whole Noto SC font (5.8 s), MuPDF
//  subsetting that font and saving again (4.2 s). Here none of it blocks a
//  tap; pdf.js (already in its own worker) still reads the result back on
//  the page.
//
//  Two requests:
//   prepare — checks (signed, layout), then removes exactly the edited
//             lines' glyphs (MuPDF redaction) → { bytes, plans }
//   write   — draws the new text (pdf-lib + fontkit), subsets Noto SC with
//             MuPDF when it was used → { bytes }
//  A refusal comes back as { code, page } — the page turns it into a message
//  in its own language.
// ============================================================

// Loaded inside the handler, not as static imports: MuPDF finishes loading
// with a top-level await, and a request posted before a module worker has
// finished evaluating never reached a handler set after it (2026-11-12).
let PDFLib, fontkit, mupdf;
const ready = Promise.all([
  import('./vendor/pdf-lib.min.js'), import('./vendor/fontkit.umd.js'), import('./vendor/mupdf-1.28.1/mupdf.js'),
]).then(([, , engine]) => { ({ PDFLib, fontkit } = self); mupdf = engine.default; });
const CHINESE_FONT = './vendor/noto/notosanssc-v40.ttf';
// Remove unreferenced objects and compact the xref table after redaction.
// Pairwise deduplication can stall the save on PDFs with many objects.
const SAVE_OPTIONS = 'garbage=compact,compress';

// line: the refused line's place in the request, when one line is the cause
class Refusal extends Error {
  constructor(code, page, line) { super(code); this.code = code; this.page = page; this.line = line; }
}

const fontBytes = new Map();
function loadFont(path) {
  if (!fontBytes.has(path)) {
    fontBytes.set(path, fetch(new URL(path, import.meta.url)).then(response => {
      if (!response.ok) throw new Refusal('font');
      return response.arrayBuffer();
    }).catch(error => { fontBytes.delete(path); throw error; }));
  }
  return fontBytes.get(path);
}

function pageGlyphs(sheet) {
  const text = sheet.toStructuredText('preserve-whitespace');
  const glyphs = [];
  try {
    text.walk({
      onChar(character, origin, font, size, quad, color) {
        try {
          if (!character.trim()) return;
          const xs = [quad[0], quad[2], quad[4], quad[6]];
          const ys = [quad[1], quad[3], quad[5], quad[7]];
          const family = font.isMono() ? 'Mono' : font.isSerif() ? 'Serif' : 'Sans';
          const style = (font.isBold() ? 'Bold' : '') + (font.isItalic() ? 'Italic' : '');
          glyphs.push({
            character, origin, color, font: `Liberation${family}-${style || 'Regular'}.ttf`, fontName: font.getName(),
            bounds: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
          });
        } finally {
          font.destroy();
        }
      },
    });
  } finally {
    text.destroy();
  }
  return glyphs;
}

function redactRect(glyphs, line, pageHeight, allowMixed = false) {
  const baseline = pageHeight - line.y;
  // In MuPDF's reading order, not sorted by x: a ligature's parts share one
  // origin ("ff" + "e" in "difference" all at one x) and a sort mixed them up —
  // "difefrence" no longer matched the line (2026-11-12).
  // The line's last glyph starts at least ~2 pt before its right edge; a glyph
  // of the next piece set tight against it (a Latin "A" after Chinese text)
  // starts a hair before it in MuPDF's numbers (2026-11-13)
  const end = line.right - Math.max(0.1, Math.min(1, line.size * 0.08));
  const selected = glyphs.filter(({ origin }) =>
    Math.abs(origin[1] - baseline) <= 0.5 && origin[0] >= line.x - 0.3 && origin[0] < end
  );
  // pdf.js and MuPDF can name one glyph differently: a radical (⻚, ⽂) for an
  // ideograph (页, 文), one dash for another (— U+2014 / ― U+2015) — the same
  // glyph either way (Chinese and Japanese pages, 2026-11-13)
  const normalized = value => Array.from(value.normalize('NFKC').replace(/\s+/g, ''));
  const dash = /[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D-]/;
  const radical = /[\u2E80-\u2FDF]/;
  const ideograph = /\p{Ideographic}/u;
  const same = (a, b) => a === b || (dash.test(a) && dash.test(b)) ||
    (radical.test(a) && ideograph.test(b)) || (radical.test(b) && ideograph.test(a));
  const found = normalized(selected.map(glyph => glyph.character).join(''));
  const wanted = normalized(line.text);
  if (!selected.length || found.length !== wanted.length || found.some((c, i) => !same(c, wanted[i]))) {
    throw new Refusal('no_match', line.page + 1);
  }
  const selectedSet = new Set(selected);
  const rect = [
    Math.min(...selected.map(glyph => glyph.bounds[0])) + 0.05,
    Math.min(...selected.map(glyph => glyph.bounds[1])) + 0.05,
    Math.max(...selected.map(glyph => glyph.bounds[2])) - 0.05,
    Math.max(...selected.map(glyph => glyph.bounds[3])) - 0.05,
  ];
  const safeRect = candidate => candidate[0] < candidate[2] && candidate[1] < candidate[3] &&
    !glyphs.some(glyph => !selectedSet.has(glyph) &&
      glyph.bounds[0] < candidate[2] && candidate[0] < glyph.bounds[2] &&
      glyph.bounds[1] < candidate[3] && candidate[1] < glyph.bounds[3]);
  // Italic overhang can make the union touch an adjacent upright glyph.
  // Try a small rectangle inside each selected glyph instead. Verification
  // still rejects the export if any unselected glyph was actually removed.
  const rectangles = safeRect(rect) ? [rect] : selected.map(({ bounds }) => {
    const x = (bounds[0] + bounds[2]) / 2;
    const y = (bounds[1] + bounds[3]) / 2;
    return [x - 0.1, y - 0.1, x + 0.1, y + 0.1];
  });
  if (!rectangles.every(safeRect)) throw new Refusal('nearby', line.page + 1);
  if (allowMixed) {
    // Translation (allowMixed): the line is rewritten whole, in the font and
    // colour most of its glyphs have — "1." apart from its sentence, a bold
    // word, no longer refuse the page (2026-12-22). Quick Edit keeps refusing.
    const most = key => {
      const counts = new Map();
      for (const glyph of selected) counts.set(key(glyph), (counts.get(key(glyph)) || 0) + 1);
      return [...counts].sort((a, b) => b[1] - a[1])[0][0];
    };
    const font = most(glyph => glyph.font);
    const colour = most(glyph => glyph.color.join(','));
    return { rectangles, font, fontName: most(glyph => glyph.fontName), color: selected.find(glyph => glyph.color.join(',') === colour).color };
  }
  const { font, color, fontName } = selected[0];
  if (selected.some(glyph => glyph.font !== font || glyph.color.some((value, index) => value !== color[index]))) {
    throw new Refusal('mixed_style', line.page + 1);
  }
  return { rectangles, font, fontName, color };
}

// ── The PDF's own font (a zh user, 2026-12-23: «字体最好不要修改，还是原来的字体»).
// An edit is written in the font its line was set in when that font can draw
// every character of it: the font's ToUnicode read backwards gives the code
// for each character, its widths the advance. Embedded fonts are usually
// subsets — only the characters the document uses — so a new character
// falls back to the substitute (Liberation, Noto SC), as before.
const name = key => PDFLib.PDFName.of(key);
const baseName = value => String(value || '').replace(/^\/?([A-Z]{6}\+)?/, '');
function pageFonts(page) {
  for (let node = page.node; node; node = node.lookupMaybe(name('Parent'), PDFLib.PDFDict)) {
    const fonts = node.lookupMaybe(name('Resources'), PDFLib.PDFDict)?.lookupMaybe(name('Font'), PDFLib.PDFDict);
    if (fonts) return fonts;
  }
  return null;
}
function utf16(hex) {
  let text = '';
  for (let i = 0; i + 4 <= hex.length; i += 4) text += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
  return text;
}
// code (hex, its own width) → text, from a ToUnicode CMap's bfchar and bfrange
function toUnicode(cmap) {
  const map = new Map();
  for (const [, block] of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const [, code, text] of block.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]*)>/g)) map.set(code.toUpperCase(), utf16(text));
  }
  for (const [, block] of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const [, low, high, target] of block.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(<[0-9A-Fa-f]*>|\[[^\]]*\])/g)) {
      const from = parseInt(low, 16), to = parseInt(high, 16);
      if (to - from > 0xFFFF) continue;
      const list = target.startsWith('[') ? [...target.matchAll(/<([0-9A-Fa-f]*)>/g)].map(match => match[1]) : null;
      for (let code = from; code <= to; code++) {
        const key = code.toString(16).toUpperCase().padStart(low.length, '0');
        if (list) { if (list[code - from] !== undefined) map.set(key, utf16(list[code - from])); continue; }
        const units = target.slice(1, -1);
        const last = parseInt(units.slice(-4), 16) + code - from;
        map.set(key, utf16(units.slice(0, -4) + last.toString(16).padStart(4, '0')));
      }
    }
  }
  return map;
}
// The font a line was set in, as { base, codes: { char: hex }, widths: { char: em } } —
// null when it can't be reused: no ToUnicode, a Type 3 font, a CID font not
// in Identity-H, or one not on the page itself (in a form XObject).
function ownFont(page, fontName) {
  const fonts = pageFonts(page);
  if (!fonts || !fontName) return null;
  for (const [, value] of fonts.entries()) {
    const font = value instanceof PDFLib.PDFRef ? page.doc.context.lookup(value) : value;
    if (!(font instanceof PDFLib.PDFDict) || baseName(font.get(name('BaseFont'))) !== baseName(fontName)) continue;
    const subtype = String(font.get(name('Subtype')));
    const cmap = font.lookupMaybe(name('ToUnicode'), PDFLib.PDFStream);
    if (!cmap || subtype === '/Type3') return null;
    const decoded = new TextDecoder('latin1').decode(cmap instanceof PDFLib.PDFRawStream ? PDFLib.decodePDFRawStream(cmap).decode() : cmap.getContents());
    const width = new Map();
    if (subtype === '/Type0') {
      if (String(font.get(name('Encoding'))) !== '/Identity-H') return null;
      const cid = font.lookup(name('DescendantFonts'), PDFLib.PDFArray).lookup(0, PDFLib.PDFDict);
      const fallback = cid.lookupMaybe(name('DW'), PDFLib.PDFNumber)?.asNumber() ?? 1000;
      const list = cid.lookupMaybe(name('W'), PDFLib.PDFArray)?.asArray().map(item => page.doc.context.lookup(item)) ?? [];
      for (let i = 0; i < list.length;) {
        const first = list[i].asNumber();
        if (list[i + 1] instanceof PDFLib.PDFArray) {
          list[i + 1].asArray().forEach((item, k) => width.set(first + k, page.doc.context.lookup(item).asNumber()));
          i += 2;
        } else {
          for (let code = first; code <= list[i + 1].asNumber(); code++) width.set(code, list[i + 2].asNumber());
          i += 3;
        }
      }
      width.fallback = fallback;
    } else {
      const first = font.lookupMaybe(name('FirstChar'), PDFLib.PDFNumber)?.asNumber();
      const widths = font.lookupMaybe(name('Widths'), PDFLib.PDFArray);
      if (first === undefined || !widths) return null;
      widths.asArray().forEach((item, k) => width.set(first + k, page.doc.context.lookup(item).asNumber()));
    }
    const codes = {}, widths = {};
    for (const [code, text] of toUnicode(decoded)) {
      if (Array.from(text).length !== 1 || codes[text]) continue;
      const advance = width.get(parseInt(code, 16)) ?? width.fallback;
      if (advance === undefined) continue;
      codes[text] = code;
      widths[text] = advance / 1000;
    }
    return Object.keys(codes).length ? { base: baseName(font.get(name('BaseFont'))), codes, widths } : null;
  }
  return null;
}

// lines: [{ page, x, y, right, size, text, mixed, placed }], heights: { [page]: height }
async function prepare({ bytes, lines, heights, allowMixed = false }) {
  const input = await PDFLib.PDFDocument.load(bytes, { updateMetadata: false });
  if (input.getForm().getFields().some(field => field instanceof PDFLib.PDFSignature)) throw new Refusal('signed');
  for (const line of lines) {
    const page = input.getPage(line.page);
    const crop = page.getCropBox();
    const media = page.getMediaBox();
    // WPS/OFD exports can write CropBox endpoints in reverse order.
    const sameBox = Math.min(crop.x, crop.x + crop.width) === media.x &&
      Math.min(crop.y, crop.y + crop.height) === media.y &&
      Math.abs(crop.width) === media.width && Math.abs(crop.height) === media.height;
    if ((line.mixed && !allowMixed) || !sameBox) throw new Refusal('layout', line.page + 1, lines.indexOf(line));
  }
  const replaced = lines.filter(line => !line.placed);
  if (!replaced.length) return { bytes, plans: [] };
  const plans = [];
  const source = mupdf.Document.openDocument(new Uint8Array(bytes), 'application/pdf');
  try {
    for (const index of new Set(replaced.map(line => line.page))) {
      const sheet = source.loadPage(index);
      try {
        const glyphs = pageGlyphs(sheet);
        for (const line of replaced.filter(line => line.page === index)) {
          let plan;
          try {
            plan = redactRect(glyphs, line, heights[index], allowMixed);
          } catch (error) {
            if (error instanceof Refusal) error.line = lines.indexOf(line);
            throw error;
          }
          plan.own = ownFont(input.getPage(index), plan.fontName);
          delete plan.fontName;
          plans[replaced.indexOf(line)] = plan;
          for (const rect of plan.rectangles) {
            const mark = sheet.createAnnotation('Redact');
            try {
              mark.setRect(rect);
              mark.update();
            } finally {
              mark.destroy();
            }
          }
        }
        sheet.applyRedactions(false, mupdf.PDFPage.REDACT_IMAGE_NONE,
          mupdf.PDFPage.REDACT_LINE_ART_NONE, mupdf.PDFPage.REDACT_TEXT_REMOVE);
      } finally {
        sheet.destroy();
      }
    }
    const output = source.saveToBuffer(SAVE_OPTIONS);
    try {
      return { bytes: output.asUint8Array().slice().buffer, plans };
    } finally {
      output.destroy();
    }
  } finally {
    source.destroy();
  }
}

// changes: [{ page, x, y, skew, runs: [{ text, path, color, size, width, own }] }] — own: the
// line's own font (ownFont), drawn by its codes instead of an embedded substitute
async function write({ bytes, changes }) {
  const doc = await PDFLib.PDFDocument.load(bytes, { updateMetadata: false });
  doc.registerFontkit(fontkit);
  const fonts = new Map();
  for (const { page, x: start, y, skew, runs } of changes) {
    let x = start;
    for (const { text, path, color, size, width, cjkStroke, own } of runs) {
      const [r, g, b] = color;
      const sheet = doc.getPage(page);
      if (own) {
        // in the font the line was set in, by its own codes (ownFont)
        const key = [...(pageFonts(sheet)?.entries() ?? [])].find(([, value]) => {
          const font = value instanceof PDFLib.PDFRef ? doc.context.lookup(value) : value;
          return font instanceof PDFLib.PDFDict && baseName(font.get(name('BaseFont'))) === own.base;
        })?.[0];
        if (!key) throw new Refusal('font', page + 1);
        sheet.pushOperators(PDFLib.pushGraphicsState(), PDFLib.beginText(), PDFLib.setFillingRgbColor(r, g, b),
          PDFLib.setFontAndSize(key, size),
          PDFLib.rotateAndSkewTextRadiansAndTranslate(0, 0, Math.atan(skew), x, y),
          PDFLib.showText(PDFLib.PDFHexString.of(Array.from(text, char => own.codes[char]).join(''))),
          PDFLib.endText(), PDFLib.popGraphicsState());
        x += width;
        continue;
      }
      if (!fonts.has(path)) fonts.set(path, await doc.embedFont(await loadFont(path), { subset: path !== CHINESE_FONT }));
      const paint = PDFLib.rgb(r, g, b);
      if (cjkStroke) sheet.pushOperators(PDFLib.pushGraphicsState(), PDFLib.setStrokingColor(paint),
        PDFLib.setLineWidth(size * cjkStroke), PDFLib.setTextRenderingMode(PDFLib.TextRenderingMode.FillAndOutline));
      sheet.drawText(text, { x, y, size, font: fonts.get(path),
        ySkew: PDFLib.radians(Math.atan(skew)), color: paint });
      if (cjkStroke) sheet.pushOperators(PDFLib.popGraphicsState());
      x += width;
    }
  }
  let out = await doc.save();
  if (fonts.has(CHINESE_FONT)) {
    // fontkit's direct Noto SC subset can contain invisible glyphs even when
    // ToUnicode is correct. Subset the valid, fully embedded PDF with MuPDF.
    const output = mupdf.Document.openDocument(out, 'application/pdf');
    try {
      output.subsetFonts();
      const buffer = output.saveToBuffer(SAVE_OPTIONS);
      try {
        out = buffer.asUint8Array().slice();
      } finally {
        buffer.destroy();
      }
    } finally {
      output.destroy();
    }
  }
  return { bytes: out.byteOffset || out.byteLength !== out.buffer.byteLength ? out.slice().buffer : out.buffer };
}

self.onmessage = async ({ data: { id, type, payload } }) => {
  try {
    await ready;
    const result = await (type === 'prepare' ? prepare(payload) : write(payload));
    self.postMessage({ id, result }, [result.bytes]);
  } catch (error) {
    self.postMessage({ id, refusal: error instanceof Refusal ? { code: error.code, page: error.page, line: error.line } : null,
      message: String(error?.message || error) });
  }
};
