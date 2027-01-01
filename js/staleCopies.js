// ════════════════════════════════════════════════════════════════════
//  staleCopies.js — objects whose newest copy in the file is not the one
//  the cross-reference table names.
//
//  A file saved with changes appended (an incremental update: every digital
//  signature, many editors) holds an object more than once. Viewers and
//  pdf.js take the copy the xref names; pdf-lib reads the file front to back
//  and keeps the LAST copy it meets. When the xref names an earlier copy, the
//  two disagree: our preview shows the page, and a tool built on pdf-lib
//  writes what the stale copy holds — an empty page in a file made so
//  (reproduced 2027-01-01 after a user's Split report on a signed Chinese
//  PDF, "pages 1 and 2 have no content"; 0 of 952 public corpus files). A
//  file found so is rewritten by qpdf, which follows the xref (files.js).
//
//  Only files with an update (/Prev in the last trailer) are scanned: one
//  look at the end of the file for every other one.
// ════════════════════════════════════════════════════════════════════

const NL = c => c === 0x0a || c === 0x0d;
const WS = c => c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09 || c === 0x0c || c === 0x00;
const DIGIT = c => c >= 0x30 && c <= 0x39;
const latin1 = new TextDecoder('latin1');

// where the last startxref points, from the file's last 2 KB
function _lastStartxref(tail) {
  const m = /startxref\s+(\d+)\s*%%EOF\s*$/.exec(tail) || [...tail.matchAll(/startxref\s+(\d+)/g)].pop();
  return m ? Number(m[1]) : -1;
}

/**
 * Whether the file was saved with an update (its last trailer or xref stream
 * names a /Prev) — from two small reads, not the whole file.
 *
 * @param {Blob} file
 * @returns {Promise<boolean>}
 */
export async function hasUpdate(file) {
  const tail = latin1.decode(await file.slice(Math.max(0, file.size - 2048)).arrayBuffer());
  const trailer = tail.lastIndexOf('trailer');
  if (trailer >= 0 && /\/Prev\s+\d+/.test(tail.slice(trailer))) return true;
  const at = _lastStartxref(tail);
  if (at < 0 || at >= file.size) return false;
  const head = latin1.decode(await file.slice(at, at + 8192).arrayBuffer());
  const dict = head.slice(0, head.indexOf('stream') >>> 0);
  return /\/Type\s*\/XRef/.test(dict) && /\/Prev\s+\d+/.test(dict);
}

// The xref section at `offset`: a classic table (with its trailer) or an xref
// stream. Returns { entries: Map<num, {type, off, gen}>, prev, xrefStm } or null.
async function _section(bytes, offset) {
  if (offset < 0 || offset >= bytes.length) return null;
  const head = latin1.decode(bytes.subarray(offset, Math.min(bytes.length, offset + 64)));
  const entries = new Map();
  if (/^\s*xref/.test(head)) {
    const end = _indexOf(bytes, 'trailer', offset);
    if (end < 0) return null;
    const table = latin1.decode(bytes.subarray(offset, end));
    const lines = table.split(/\r\n|\r|\n/).map(l => l.trim()).filter(Boolean).slice(1);
    let num = 0;
    for (const line of lines) {
      const sub = /^(\d+)\s+(\d+)$/.exec(line);
      if (sub) { num = Number(sub[1]); continue; }
      const e = /^(\d{1,10})\s+(\d{1,5})\s+([nf])/.exec(line);
      if (!e) continue;
      if (!entries.has(num)) entries.set(num, { type: e[3] === 'n' ? 1 : 0, off: Number(e[1]), gen: Number(e[2]) });
      num++;
    }
    const trailer = latin1.decode(bytes.subarray(end, Math.min(bytes.length, end + 4096)));
    return { entries, prev: _num(trailer, 'Prev'), xrefStm: _num(trailer, 'XRefStm') };
  }
  // an xref stream: "N G obj << … /Type /XRef … >> stream"
  const streamAt = _indexOf(bytes, 'stream', offset);
  if (streamAt < 0 || streamAt - offset > 8192) return null;
  const dict = latin1.decode(bytes.subarray(offset, streamAt));
  if (!/\/Type\s*\/XRef/.test(dict)) return null;
  let start = streamAt + 6;
  if (bytes[start] === 0x0d) start++;
  if (bytes[start] === 0x0a) start++;
  const length = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict);
  const stop = length ? start + Number(length[1]) : _indexOf(bytes, 'endstream', start);
  if (stop < start || stop > bytes.length) return null;
  let data = bytes.subarray(start, stop);
  if (/\/Filter\s*\/FlateDecode/.test(dict) || /\/Filter\s*\[\s*\/FlateDecode\s*\]/.test(dict)) data = await _inflate(data);
  else if (/\/Filter/.test(dict)) return null;
  const w = /\/W\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s*\]/.exec(dict);
  if (!w) return null;
  const widths = [Number(w[1]), Number(w[2]), Number(w[3])];
  const row = widths[0] + widths[1] + widths[2];
  const predictor = _num(dict, 'Predictor');
  if (predictor >= 10) data = _unpredict(data, _num(dict, 'Columns') || row);
  const size = _num(dict, 'Size');
  const index = /\/Index\s*\[([\d\s]+)\]/.exec(dict);
  const ranges = index ? index[1].trim().split(/\s+/).map(Number) : [0, size];
  let pos = 0;
  for (let r = 0; r + 1 < ranges.length; r += 2) {
    for (let k = 0; k < ranges[r + 1] && pos + row <= data.length; k++, pos += row) {
      const field = (at, n, dflt) => { if (!n) return dflt; let v = 0; for (let i = 0; i < n; i++) v = v * 256 + data[pos + at + i]; return v; };
      const type = field(0, widths[0], 1);
      const num = ranges[r] + k;
      if (!entries.has(num)) entries.set(num, { type, off: field(widths[0], widths[1], 0), gen: field(widths[0] + widths[1], widths[2], 0) });
    }
  }
  return { entries, prev: _num(dict, 'Prev'), xrefStm: -1 };
}

function _num(text, key) {
  const m = new RegExp(`/${key}\\s+(\\d+)`).exec(text);
  return m ? Number(m[1]) : -1;
}

function _indexOf(bytes, word, from) {
  const first = word.charCodeAt(0);
  for (let i = bytes.indexOf(first, from); i !== -1; i = bytes.indexOf(first, i + 1)) {
    let k = 1;
    while (k < word.length && bytes[i + k] === word.charCodeAt(k)) k++;
    if (k === word.length) return i;
  }
  return -1;
}

async function _inflate(data) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// PNG predictors (PDF 32000-1 §7.4.4.4), one filter byte per row
function _unpredict(data, columns) {
  const out = new Uint8Array(Math.floor(data.length / (columns + 1)) * columns);
  let prev = new Uint8Array(columns);
  for (let r = 0, i = 0; i + columns < data.length + 1 && r * columns < out.length; r++, i += columns + 1) {
    const f = data[i], cur = out.subarray(r * columns, (r + 1) * columns);
    for (let c = 0; c < columns; c++) {
      const x = data[i + 1 + c], a = c ? cur[c - 1] : 0, b = prev[c], d = c ? prev[c - 1] : 0;
      let v = x;
      if (f === 1) v = x + a;
      else if (f === 2) v = x + b;
      else if (f === 3) v = x + ((a + b) >> 1);
      else if (f === 4) { const p = a + b - d, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - d); v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : d); }
      cur[c] = v & 0xff;
    }
    prev = cur;
  }
  return out;
}

// every "N G obj" header that starts a line: Map<"N G", offsets[]>
function _objectHeaders(bytes) {
  const copies = new Map();
  for (let i = _indexOf(bytes, 'obj', 0); i !== -1; i = _indexOf(bytes, 'obj', i + 3)) {
    const after = bytes[i + 3];   // "obj" ends the word: not "objects", not "obj_1"
    if (!WS(bytes[i - 1]) || (after !== undefined && (DIGIT(after) || (after | 0x20) >= 0x61 && (after | 0x20) <= 0x7a || after === 0x5f))) continue;
    let j = i - 1; while (WS(bytes[j])) j--;
    const genEnd = j + 1; while (DIGIT(bytes[j])) j--;
    if (j + 1 === genEnd || !WS(bytes[j])) continue;
    const genStart = j + 1; while (WS(bytes[j]) && !NL(bytes[j])) j--;
    const numEnd = j + 1; while (DIGIT(bytes[j])) j--;
    if (j + 1 === numEnd || (j >= 0 && !NL(bytes[j]) && !WS(bytes[j]))) continue;
    const key = `${latin1.decode(bytes.subarray(j + 1, numEnd))} ${latin1.decode(bytes.subarray(genStart, genEnd))}`;
    const list = copies.get(key);
    if (list) list.push(j + 1); else copies.set(key, [j + 1]);
  }
  return copies;
}

/**
 * How many objects pdf-lib would read from a stale copy: the xref names an
 * earlier copy than the last one in the file. 0 for a file without updates
 * (no /Prev), without xref or one that can't be read.
 *
 * @param {Uint8Array} bytes - the whole file
 * @returns {Promise<number>}
 */
export async function staleObjectCopies(bytes) {
  const first = await _section(bytes, _lastStartxref(latin1.decode(bytes.subarray(Math.max(0, bytes.length - 2048))))).catch(() => null);
  if (!first || first.prev < 0) return 0;
  const xref = new Map();
  const seen = new Set();
  for (let s = first, guard = 0; s && guard < 64; guard++) {
    for (const [n, e] of s.entries) if (!xref.has(n)) xref.set(n, e);
    if (s.xrefStm >= 0 && !seen.has(s.xrefStm)) {
      seen.add(s.xrefStm);
      const hybrid = await _section(bytes, s.xrefStm).catch(() => null);
      if (hybrid) for (const [n, e] of hybrid.entries) if (!xref.has(n) || xref.get(n).type === 0) xref.set(n, e);
    }
    if (s.prev < 0 || seen.has(s.prev)) break;
    seen.add(s.prev);
    s = await _section(bytes, s.prev).catch(() => null);
  }
  let stale = 0;
  for (const [key, offsets] of _objectHeaders(bytes)) {
    if (offsets.length < 2) continue;
    const [num, gen] = key.split(' ').map(Number);
    const e = xref.get(num);
    if (!e || e.type !== 1 || e.gen !== gen) continue;
    // the copy nearest the xref's offset is the one viewers read (a few
    // writers' offsets are off by some bytes: a Chinese corpus file, 9)
    const named = offsets.reduce((best, o) => Math.abs(o - e.off) < Math.abs(best - e.off) ? o : best);
    if (named !== offsets[offsets.length - 1]) stale++;
  }
  return stale;
}
