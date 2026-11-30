// SPDX-License-Identifier: AGPL-3.0-only
// Keep TrueType outlines and mappings while removing instructions for grid fitting.
const hintTables = new Set(['cvt ', 'fpgm', 'prep', 'hdmx', 'LTSH', 'VDMX', 'DSIG']);
const incompatible = new Set(['fvar', 'gvar', 'avar', 'sbix', 'COLR', 'CBDT', 'CBLC']);
const align = (n, boundary) => Math.ceil(n / boundary) * boundary;
function data(bytes) { return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); }
const get = (bytes, offset) => data(bytes).getUint16(offset);
function sum32(bytes) {
  let acc = 0;
  const view = data(bytes);
  let i = 0;
  for (; i + 3 < bytes.length; i += 4) acc = (acc + view.getUint32(i)) >>> 0;
  for (let shift = 24; i < bytes.length; shift -= 8, i++) acc = (acc + (bytes[i] << shift)) >>> 0;
  return acc;
}

function dropGlyphHints(glyph) {
  if (!glyph.length) return glyph;
  if (glyph.length < 10) throw Error('short glyph');
  const view = data(glyph);
  const contours = view.getInt16(0);
  if (contours >= 0) {
    const start = 10 + contours * 2;
    const size = view.getUint16(start);
    if (!size) return glyph;
    if (start + 2 + size > glyph.length) throw Error('short instructions');
    const result = new Uint8Array(glyph.length - size);
    result.set(glyph.subarray(0, start));
    result.set(glyph.subarray(start + 2 + size), start + 2);
    return result;
  }
  if (contours !== -1) throw Error('unsupported composite');
  let offset = 10, flags;
  const instructions = [];
  do {
    flags = view.getUint16(offset);
    if (flags & 0x100) instructions.push(offset);
    offset += 4 + (flags & 1 ? 4 : 2);
    if (flags & 8) offset += 2;
    if (flags & 0x40) offset += 4;
    if (flags & 0x80) offset += 8;
  } while (flags & 0x20);
  if (offset > glyph.length) throw Error('short component');
  if (!instructions.length) return glyph;
  if (offset + 2 + view.getUint16(offset) > glyph.length) throw Error('short composite instructions');
  const result = glyph.slice(0, offset);
  const target = data(result);
  for (const pos of instructions) target.setUint16(pos, view.getUint16(pos) & ~0x100);
  return result;
}

function glyphTables(tables) {
  const original = tables.get('glyf'), head = tables.get('head'), loca = tables.get('loca'), maxp = tables.get('maxp');
  if (!original || !head || head.length < 54 || !loca || !maxp || maxp.length < 6) return null;
  const glyphCount = get(maxp, 4);
  const format = get(head, 50);
  if (!glyphCount || glyphCount > 20_000 || format > 1 || loca.length < (glyphCount + 1) * (format ? 4 : 2)) return null;
  const readLoca = data(loca);
  if ((format ? readLoca.getUint32(0) : readLoca.getUint16(0)) !== 0) return null;
  const glyphs = [];
  let start = 0, size = 0;
  for (let i = 1; i <= glyphCount; i++) {
    const end = format ? readLoca.getUint32(i * 4) : readLoca.getUint16(i * 2) * 2;
    if (end < start || end > original.length) return null;
    const glyph = dropGlyphHints(original.subarray(start, end));
    glyphs.push(glyph);
    start = end;
    size += align(glyph.length, 2);
  }
  const result = new Uint8Array(size);
  const short = size <= 2 * 65535;
  const newLoca = new Uint8Array((glyphCount + 1) * (short ? 2 : 4));
  const writeLoca = data(newLoca);
  let offset = 0;
  for (const [i, glyph] of glyphs.entries()) {
    result.set(glyph, offset);
    offset += align(glyph.length, 2);
    if (short) writeLoca.setUint16((i + 1) * 2, offset / 2);
    else writeLoca.setUint32((i + 1) * 4, offset);
  }
  data(head).setUint16(50, short ? 0 : 1);
  data(head).setUint32(8, 0);
  tables.set('glyf', result);
  tables.set('loca', newLoca);
  return tables;
}

function stripHinting(sfnt) {
  if (sfnt.length < 12 || sfnt.length > 2_000_000) return null;
  const view = data(sfnt);
  if (view.getUint32(0) !== 0x10000) return null;
  const count = view.getUint16(4);
  if (!count || count > 64 || 12 + count * 16 > sfnt.length) return null;
  const tables = new Map();
  for (let i = 0; i < count; i++) {
    const record = 12 + i * 16;
    const name = String.fromCharCode(...sfnt.subarray(record, record + 4));
    const offset = view.getUint32(record + 8);
    const size = view.getUint32(record + 12);
    if (offset < count * 16 + 12 || offset + size > sfnt.length || tables.has(name) || incompatible.has(name)) return null;
    if (hintTables.has(name)) continue;
    tables.set(name, name === 'head' ? sfnt.slice(offset, offset + size) : sfnt.subarray(offset, offset + size));
  }
  if (!glyphTables(tables)) return null;
  const header = 12 + 16 * tables.size;
  const result = new Uint8Array([...tables.values()].reduce((size, bytes) => size + align(bytes.length, 4), header));
  if (result.length >= sfnt.length) return null;
  const out = data(result);
  out.setUint32(0, 0x10000);
  out.setUint16(4, tables.size);
  const power = Math.floor(Math.log2(tables.size));
  const range = 16 * 2 ** power;
  out.setUint16(6, range);
  out.setUint16(8, power);
  out.setUint16(10, 16 * tables.size - range);
  let record = 12, offset = header, headOffset;
  for (const tag of [...tables.keys()].sort()) {
    const bytes = tables.get(tag);
    for (let i = 0; i < 4; i++) result[record + i] = tag.charCodeAt(i);
    out.setUint32(record + 4, sum32(bytes));
    out.setUint32(record + 8, offset);
    out.setUint32(record + 12, bytes.length);
    result.set(bytes, offset);
    if (tag === 'head') headOffset = offset;
    offset += align(bytes.length, 4);
    record += 16;
  }
  out.setUint32(headOffset + 8, (0xb1b0afba - sum32(result)) >>> 0);
  return result;
}

export function trimTrueTypeHints(pdf, deflate, minimumSavings) {
  const fonts = new Set();
  let available = 0;
  for (let i = 1; i < pdf.countObjects(); i++) {
    const object = pdf.newIndirect(i);
    let type, font, size;
    try {
      if (!object.isDictionary()) continue;
      type = object.get('Type');
      if (type.asName() !== 'FontDescriptor') continue;
      font = object.get('FontFile2');
      if (!font.isIndirect() || !font.isStream()) continue;
      const id = font.asIndirect();
      if (fonts.has(id)) continue;
      fonts.add(id);
      size = font.get('Length');
      available += size.asNumber();
    } finally { size?.destroy(); font?.destroy(); type?.destroy(); object.destroy(); }
  }
  // Other compressed streams can help with the last few percent.
  if (!fonts.size || available < minimumSavings * 0.65) return 0;
  let replaced = 0;
  for (const id of fonts) {
    const font = pdf.newIndirect(id);
    let stream, size;
    try {
      size = font.get('Length');
      if (size.asNumber() > 300_000) continue;
      stream = font.readStream();
      const bytes = stripHinting(stream.asUint8Array());
      if (!bytes) continue;
      const packed = deflate(bytes);
      if (packed.length >= size.asNumber()) continue;
      font.writeRawStream(packed);
      font.put('Filter', pdf.newName('FlateDecode'));
      font.put('Length1', bytes.length);
      font.delete('DecodeParms');
      replaced++;
    } catch {
      // Unsupported font programs stay embedded in their original form.
    } finally { size?.destroy(); stream?.destroy(); font.destroy(); }
  }
  return replaced;
}
