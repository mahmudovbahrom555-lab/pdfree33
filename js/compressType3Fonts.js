// SPDX-License-Identifier: AGPL-3.0-only
// Compact plain Skia Type 3 outlines in a shared CFF1 font program.
const text = new TextEncoder();
const decode = new TextDecoder('ascii');
const fontName = 'PDFreeOutlines';
const fontMatrix = [0.001, 0, 0, -0.001, 0, 0];

function join(parts) {
  const output = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let offset = 0;
  for (const p of parts) { output.set(p, offset); offset += p.length; }
  return output;
}

function pushInt(out, n, width) {
  for (let i = width - 1; i >= 0; i--) out.push((n >>> (i * 8)) & 255);
}

function index(values) {
  if (!values.length) return Uint8Array.of(0, 0);
  if (values.length > 65535) throw Error('too many CFF entries');
  const length = 1 + values.reduce((n, v) => n + v.length, 0);
  const width = length > 0xffffff ? 4 : length > 0xffff ? 3 : length > 255 ? 2 : 1;
  const head = [];
  pushInt(head, values.length, 2);
  head.push(width);
  let offset = 1;
  for (const bytes of values) { pushInt(head, offset, width); offset += bytes.length; }
  pushInt(head, offset, width);
  return join([head, ...values]);
}

function number(out, n) {
  if (!Number.isInteger(n) || n < -32768 || n > 32767) throw Error('unsupported CFF operand');
  if (n >= -107 && n <= 107) out.push(n + 139);
  else if (n >= 108 && n <= 1131) out.push(247 + ((n - 108) >> 8), (n - 108) & 255);
  else if (n <= -108 && n >= -1131) out.push(251 + ((-n - 108) >> 8), (-n - 108) & 255);
  else { out.push(28); pushInt(out, n, 2); }
}

function cffGlyph(raw) {
  if (!raw.length || raw.length > 32_768 || raw.some(byte => byte > 127)) return null;
  const tokens = decode.decode(raw).trim().split(/\s+/);
  if (tokens[6] !== 'd1') return null;
  const metrics = tokens.slice(0, 6).map(Number);
  if (metrics[1] !== 0 || !metrics.every(value => Number.isInteger(value) && Math.abs(value) <= 4096)) return null;
  const encoded = [];
  number(encoded, metrics[0]);
  let x = 0, y = 0, open = false, hasPath = false;
  let operands = [];
  const move = (px, py) => { const delta = [px - x, -py - y]; x = px; y = -py; return delta; };
  const op = (args, command) => { for (const a of args) number(encoded, a); encoded.push(command); };
  for (let i = 7; i < tokens.length; i++) {
    const token = tokens[i];
    if (/^-?\d+$/.test(token)) {
      const point = Number(token);
      if (Math.abs(point) > 4096 || operands.length === 6) return null;
      operands.push(point);
      continue;
    }
    const values = operands;
    operands = [];
    if (token === 'm' && values.length === 2 && !open) {
      const [dx, dy] = move(...values);
      if (dx === 0) op([dy], 4);
      else if (dy === 0) op([dx], 22);
      else op([dx, dy], 21);
      open = true; hasPath = true;
    } else if (token === 'l' && values.length === 2 && open) {
      const [dx, dy] = move(...values);
      if (dx === 0) op([dy], 7);
      else if (dy === 0) op([dx], 6);
      else op([dx, dy], 5);
    } else if (open && ((token === 'c' && values.length === 6) || (token === 'y' && values.length === 4))) {
      const a = move(values[0], values[1]);
      const b = move(values[2], values[3]);
      const c = token === 'c' ? move(values[4], values[5]) : [0, 0];
      op([...a, ...b, ...c], 8);
    } else if (token === 'h' && values.length === 0 && open) open = false;
    else if (token !== 'f' || values.length || open || i !== tokens.length - 1) return null;
  }
  if (operands.length || open || (hasPath && tokens.at(-1) !== 'f')) return null;
  encoded.push(14);
  return Uint8Array.from(encoded);
}

function makeCff(glyphs) {
  const names = index([text.encode(fontName)]);
  const strings = index(glyphs.map(g => text.encode(g.name)));
  const subroutines = [0, 0];
  // The custom glyph names have consecutive SIDs beginning at 391.
  const charset = [2];
  pushInt(charset, 391, 2);
  pushInt(charset, glyphs.length - 1, 2);
  const charstrings = index([Uint8Array.of(14), ...glyphs.map(g => g.code)]);
  const top = (charsetOffset, charsOffset) => {
    const out = [];
    for (const n of [-1000, -1000, 2000, 2000]) number(out, n);
    out.push(5, 29); pushInt(out, charsetOffset, 4);
    out.push(15, 29); pushInt(out, charsOffset, 4);
    out.push(17);
    return index([Uint8Array.from(out)]);
  };
  const firstOffset = 4 + names.length + top(0, 0).length + strings.length + subroutines.length;
  const dict = top(firstOffset, firstOffset + charset.length);
  return join([[1, 0, 4, 4], names, dict, strings, subroutines, charset, charstrings]);
}

export async function compactType3Fonts(bytes, lib, mupdf) {
  const { PDFDocument, PDFDict, PDFName, PDFArray, PDFNumber, PDFRawStream, PDFRef, decodePDFRawStream } = lib;
  const name = PDFName.of;
  const pdf = await PDFDocument.load(bytes, {updateMetadata:false,parseSpeed:Infinity});
  if (pdf.isEncrypted || ['AcroForm','Perms','OutputIntents','OCProperties'].some(key => pdf.catalog.has(name(key)))) return null;
  const pageCount = pdf.getPageCount();
  if (!pageCount || pageCount > 36) return null;
  const use = new Map();
  for (const p of pdf.getPages()) {
    const fs = p.node.Resources()?.lookupMaybe(name('Font'), PDFDict);
    for (const [, ref] of fs?.entries() || []) if (ref?.tag) use.set(ref.tag, (use.get(ref.tag) || 0)+1);
  }
  const fonts = [];
  const glyphs = new Map();
  for (const [ref, font] of pdf.context.enumerateIndirectObjects()) {
    // Keep the most widely used fonts in their original representation.
    const pageUses = use.get(ref.tag);
    if (!pageUses || pageUses >= Math.ceil(0.65 * pageCount)) continue;
    if (!(font instanceof PDFDict) || font.get(name('Type')) !== name('Font') || font.get(name('Subtype')) !== name('Type3')) continue;
    const matrix = font.lookupMaybe(name('FontMatrix'), PDFArray);
    const encoding = font.lookupMaybe(name('Encoding'), PDFDict);
    const chars = font.lookupMaybe(name('CharProcs'), PDFDict);
    const differences = encoding?.lookupMaybe(name('Differences'), PDFArray);
    const first = font.get(name('FirstChar'))?.asNumber?.();
    const last = font.get(name('LastChar'))?.asNumber?.();
    const widths = font.lookupMaybe(name('Widths'), PDFArray);
    const map = font.lookupMaybe(name('ToUnicode'), PDFRawStream);
    if (!matrix || matrix.size() !== 6 || !matrix.asArray().every((d,i)=>d instanceof PDFNumber && Math.abs(d.asNumber()-fontMatrix[i]) < 1e-9)
        || !differences || !chars || !map || encoding.has(name('BaseEncoding'))
        || !Number.isInteger(first) || !Number.isInteger(last) || first < 0 || last > 255 || first > last
        || differences.size() !== last - first + 2 || widths?.size() !== last - first + 1
        || differences.get(0)?.asNumber?.() !== first) continue;
    const entries = [differences.get(0)];
    const pending = new Map();
    let valid = true;
    for (const item of differences.asArray().slice(1)) {
      if (!(item instanceof PDFName)) { valid = false; break; }
      const ref = chars.get(item);
      const stream = pdf.context.lookup(ref);
      if (!(stream instanceof PDFRawStream) || !(ref instanceof PDFRef) || stream.getContentsSize() > 12_000) { valid = false; break; }
      let glyph = glyphs.get(ref.tag) || pending.get(ref.tag);
      if (!glyph) {
        const code = cffGlyph(decodePDFRawStream(stream).decode());
        if (!code) { valid = false; break; }
        glyph = { name: `g${glyphs.size + pending.size}`, code };
        pending.set(ref.tag, glyph);
      }
      entries.push(name(glyph.name));
    }
    if (!valid || !entries.length) continue;
    for (const [key,glyph] of pending) glyphs.set(key,glyph);
    fonts.push({font,entries});
  }
  if (!fonts.length || !glyphs.size || glyphs.size > 8192) return null;
  const binary = pdf.context.register(pdf.context.flateStream(makeCff([...glyphs.values()]), {Subtype:'Type1C'}));
  const descriptor = pdf.context.register(pdf.context.obj({Type:'FontDescriptor',FontName:fontName,Flags:4,
    FontBBox:[-1000,-1000,2000,2000],ItalicAngle:0,Ascent:1000,Descent:-200,CapHeight:800,StemV:80,FontFile3:binary}));
  for (const {font,entries} of fonts) {
    font.set(name('Subtype'),name('Type1'));
    font.set(name('BaseFont'),name(fontName));
    font.set(name('FontDescriptor'),descriptor);
    font.set(name('Encoding'),pdf.context.obj({Type:'Encoding',Differences:entries}));
    for (const key of ['CharProcs','Resources','FontBBox','FontMatrix','Name','PaintType','CIDToGIDMap']) font.delete(name(key));
  }
  const saved = await pdf.save({updateFieldAppearances:false,useObjectStreams:true,objectsPerTick:Infinity});
  const cleaned = mupdf.Document.openDocument(saved,'application/pdf');
  try {
    const result = cleaned.saveToBuffer('garbage=compact,compress,objstms');
    try { return result.asUint8Array().slice(); }
    finally { result.destroy(); }
  } finally { cleaned.destroy(); }
}
