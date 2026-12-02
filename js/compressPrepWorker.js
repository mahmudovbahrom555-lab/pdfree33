// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// ============================================================
//  compressPrepWorker.js — lossless pre-pass for Compress PDF.
//
//  Deliberately NOT part of worker.js (off-limits per CLAUDE.md). Same
//  pattern as js/splitWorker.js / js/resizeWorker.js: a standalone
//  classic worker driven by js/processor.js, run BEFORE the shared
//  worker's handleCompress.
//
//  Why: worker.js's _recompressImages only handles images that are
//  already JPEG- or Flate-encoded; an image stored with NO /Filter (raw
//  pixels) is skipped as "unsupported", and _repackFlateStreams only
//  touches streams that are already Flate. So an uncompressed image —
//  the easiest possible win — left the file untouched on every preset:
//  a real 6.3 MB scan (1275×1650 RGB, no filter) compressed 6.31 → 6.31
//  MB even on Maximum. Here such an image is Flate-encoded losslessly
//  (identical pixels once decoded).
//
//  Also: an image whose /Width, /Height or /BitsPerComponent is given by
//  reference ("/Width 10 0 R" — legal, written by some scanners) made
//  handleCompress fail outright on dict.get(…)?.asNumber() (worker.js,
//  off-limits). Those values are resolved to plain numbers here first —
//  the same values, so the PDF means exactly the same. Found by the
//  nightly robustness run (a real scanned PDF, 2026-10-14).
//
//  Only raw images handleCompress will then skip untouched qualify — those
//  whose resolved /ColorSpace is an array (ICC, Indexed…); see the guard in
//  _encodeRawImages for why plain DeviceRGB/DeviceGray ones must stay raw.
//  Encoding happens only when Flate saves at least 10%. If nothing
//  qualifies, the ORIGINAL buffer is returned as-is — no re-save.
//
//  And (Standard/Maximum — `stripXmp`): XMP metadata on objects other than
//  the catalog. handleCompress removes only the catalog's /Metadata;
//  InDesign and Photoshop put XMP on each placed image too — editing history,
//  often unfiltered: 12.2 of 29.5 MB left in a Maximum output, 826 streams in
//  another (large real PDFs, 2026-11-04). The keys AND the streams go —
//  pdf-lib writes unreferenced objects, so dropping the key alone saves
//  nothing. Nothing on the page depends on XMP. Then every object no longer
//  reachable from the trailer goes too: the two 5.5 MB XMP streams of that
//  first file were referenced by nothing at all (left by earlier edits),
//  invisible to any reader, but pdf-lib writes every object it parsed.
//
//  And (Standard/Maximum, not a signed file — `cmykFlate`): every CMYK Flate
//  image deflated again — the same decoded samples, fewer bytes ("L",
//  criteria v0.2, owner 2026-11-05). handleCompress skips CMYK images
//  entirely, so these bytes are what ships. Some writers store CMYK at a
//  low zlib level: re-deflating saved 8.7 % of such streams on the files it
//  was developed on, 5.1 % on 14 held-out files (pdf-lib's deflate, level
//  6) — a share of one stream class, not of every CMYK file. Kept only when
//  smaller, and only after the new stream inflates back to exactly the old
//  bytes; a stream whose inflated length isn't what /Width /Height (and its
//  predictor) say — cut short, damaged — is left as it is. The dictionary
//  is untouched (/DecodeParms too: the predicted rows are re-deflated as
//  they are). Gate: scripts/cmyk-gate/l1_gate.py.
//
//  And (Standard/Maximum, not a signed file — `cmykD`): mode D300, print
//  images re-encoded as CMYK JPEG at no more than 300 dpi — js/cmykD.js, see
//  its header. It runs before the CMYK re-deflate above, which then sees only
//  the CMYK images D300 left as they were. A failure of D300 leaves the
//  document as the other steps made it. The same pass re-encodes JPEG 2000
//  (JPX) RGB/grey images at the mode's own dpi and quality (`cmykD.rgb`) —
//  nothing else in Compress reads JPX — and downsamples RGB/grey figures drawn
//  smaller than the page above that dpi (C35: handleCompress judges dpi by
//  the page size, so it left them). And 1-bit scans come down to 300 dpi, or
//  to the resolution asked for but never below 200, still 1 bit
//  (`cmykD.bitonal`, C36) — handleCompress skips every 1-bit image.
//
//  Message contract:
//   in  → { file: ArrayBuffer, stripXmp: boolean, cmykFlate: boolean,
//           cmykD: { target, quality, maxMegapixels, rgb: { target, quality, maxMegapixels } | null,
//                    bitonal: { target, maxMegapixels } | null } | null } [transferred]
//   out → { type: 'progress', done, total } while D300 works (keeps the caller's watchdog awake)
//         { type: 'done', result: ArrayBuffer, encoded: number, resolved: number, xmp: number, cmyk: number,
//           d: { replaced, jpx, placed, bitonal, deferred, before, after, skipped } | null } [transferred]
//         result is the original buffer when nothing was changed.
//         Any failure also answers 'done' with the original buffer and
//         encoded: 0 — this pass must never block a compression.
// ============================================================

importScripts('./vendor/pdf-lib.min.js', './cmykD.js');   // cmykD.js sets self.cmykD

self.onmessage = async (e) => {
  if (e.data.orphans) {   // after the worker (C38)
    const input = e.data.file;
    const out = await _afterWorker(input, e.data.screen || null);
    self.postMessage({ type: 'done', ...out }, [out.result]);
    return;
  }
  const buffer = e.data.file;
  let out = { result: buffer, encoded: 0, resolved: 0, xmp: 0, cmyk: 0, d: null };
  try {
    out = await _encodeRawImages(buffer, !!e.data.stripXmp, !!e.data.cmykFlate, e.data.cmykD || null);
  } catch { /* fall through with the original buffer */ }
  self.postMessage({ type: 'done', ...out }, [out.result]);
};

// Cheap byte scan run before the full parse: does any image XObject dict lack
// a /Filter? Parsing costs scale with object count, not bytes — a 1500-page
// text PDF (67k objects, no images) cost ~4 s here for nothing. Stream dicts
// can't live inside compressed object streams, so every image dict is plain
// text in the file. Wrong in either direction is safe: a false "yes" just
// costs the parse (the old behaviour), a false "no" only forgoes savings.
const _IMAGE = [0x2f, 0x49, 0x6d, 0x61, 0x67, 0x65]; // "/Image"
const _DELIM = new Set([0x20, 0x0a, 0x0d, 0x09, 0x0c, 0x00, 0x2f, 0x3e, 0x3c, 0x5b, 0x5d, 0x28, 0x29, 0x25]);
const _WINDOW = 2048;

function _mayHaveRawImage(bytes) {
  const n = bytes.length;
  for (let i = bytes.indexOf(0x2f); i !== -1 && i <= n - 7; i = bytes.indexOf(0x2f, i + 1)) {
    let hit = true;
    for (let k = 1; k < 6; k++) if (bytes[i + k] !== _IMAGE[k]) { hit = false; break; }
    if (!hit || !_DELIM.has(bytes[i + 6])) continue; // skip /ImageB /ImageC /ImageI (ProcSet)
    // The dict around the hit: back to its "<<", forward to "stream"
    const from = Math.max(0, i - _WINDOW), to = Math.min(n, i + _WINDOW);
    const text  = String.fromCharCode.apply(null, bytes.subarray(from, to));
    const start = text.lastIndexOf('<<', i - from);
    const end   = text.indexOf('stream', i - from);
    if (start === -1 || end === -1) return true; // can't tell — let the parse decide
    if (!text.slice(start, end).includes('/Filter')) return true;
  }
  return false;
}

// Same cheap scan for "/Width 10 0 R" (or /Height, /BitsPerComponent): a
// size given by reference. Text-level, so a false "yes" only costs a parse.
const _DIM_REF = /\/(?:Width|Height|BitsPerComponent)\s+\d+\s+\d+\s+R\b/;
function _mayHaveIndirectDims(bytes) {
  // decoded piecewise (no 100 MB string for a big file), overlapping so a
  // match across a chunk edge isn't lost; TextDecoder, not
  // String.fromCharCode.apply — a 1 MB argument list overflows the stack
  const CHUNK = 1 << 20, latin1 = new TextDecoder('latin1');
  for (let i = 0; i < bytes.length; i += CHUNK - 64) {
    if (_DIM_REF.test(latin1.decode(bytes.subarray(i, Math.min(bytes.length, i + CHUNK))))) return true;
  }
  return false;
}

// Plain numbers for an image's /Width, /Height, /BitsPerComponent given by
// reference. Returns how many dicts changed.
function _resolveImageDims(pdf) {
  const { PDFName, PDFRawStream, PDFRef, PDFNumber } = PDFLib;
  let changed = 0;
  for (const [, obj] of pdf.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const dict = obj.dict;
    if (dict.get(PDFName.of('Subtype'))?.toString() !== '/Image') continue;
    let touched = false;
    for (const key of ['Width', 'Height', 'BitsPerComponent']) {
      const v = dict.get(PDFName.of(key));
      if (!(v instanceof PDFRef)) continue;
      const num = pdf.context.lookup(v);
      if (num instanceof PDFNumber) { dict.set(PDFName.of(key), num); touched = true; }
    }
    if (touched) changed++;
  }
  return changed;
}

// Cheap scan: two or more XMP streams ("/Type /Metadata") in the file's plain
// text — then at least one isn't the catalog's. A stream's dictionary is
// never inside an object stream, so every XMP stream is seen; the keys that
// point at them may not be: InDesign's marked-content properties
// (/Properties /MC0 << /Metadata … >>) sit in compressed object streams, and
// a scan for "/Metadata n 0 R" missed them — 1.28 MB of XMP left in an
// 8.4 MB Maximum output (C24, found 2026-11-11). Or one XMP stream of 64 KB
// or more: the catalog's, which handleCompress unhooks on Standard/Maximum
// but pdf-lib still writes — 0.24–0.34 MB left in three USGS outputs. Below
// that, a full parse for a few KB isn't worth it. A false "yes" only costs
// the parse.
const _METADATA = /\/Type\s*\/Metadata\b/g;
const _BIG_XMP = 64 * 1024;
function _mayHaveObjectXmp(bytes) {
  const CHUNK = 1 << 20, latin1 = new TextDecoder('latin1');
  let seen = 0;
  for (let i = 0; i < bytes.length; i += CHUNK - 64) {
    const part = latin1.decode(bytes.subarray(i, Math.min(bytes.length, i + CHUNK)));
    // a match in the 64-byte overlap is seen twice — counted only in the chunk it starts in
    for (const m of part.matchAll(_METADATA)) {
      if (i !== 0 && m.index < 64) continue;
      if (++seen >= 2) return true;
      // its own dictionary, around the match: a direct /Length that is big
      const dict = part.slice(Math.max(0, part.lastIndexOf('<<', m.index)), part.indexOf('>>', m.index) + 1 || m.index + 512);
      const len = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict);
      if (len && Number(len[1]) >= _BIG_XMP) return true;
    }
  }
  return false;
}

// Removes /Metadata from every object, the catalog's too, then every object
// the trailer no longer reaches. Returns how many XMP keys were removed.
// Only on Standard/Maximum (stripXmp), where handleCompress removes the
// catalog's key anyway — done here, its stream goes as well.
function _stripObjectXmp(pdf) {
  const { PDFName, PDFDict, PDFArray, PDFRawStream, PDFRef } = PDFLib;
  const key = PDFName.of('Metadata');
  const gone = new Set();
  // at any depth: InDesign hangs a placed image's XMP on the marked-content
  // properties inside a page's /Resources (/Properties /MC0 << /Metadata … >>)
  const strip = (v) => {
    const dict = v instanceof PDFRawStream ? v.dict : v;
    if (dict instanceof PDFDict) {
      if (dict.has(key)) {
        const ref = dict.get(key);
        dict.delete(key);
        if (ref instanceof PDFRef) gone.add(ref);
      }
      for (const [, x] of dict.entries()) if (!(x instanceof PDFRef)) strip(x);
    } else if (v instanceof PDFArray) {
      for (const x of v.asArray()) if (!(x instanceof PDFRef)) strip(x);
    }
  };
  for (const [, obj] of pdf.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFRawStream && obj.dict.get(PDFName.of('Type'))?.toString() === '/Metadata') continue;
    strip(obj);
  }
  for (const ref of gone) pdf.context.delete(ref);
  _dropUnreachable(pdf);
  return gone.size;
}

// Deletes every indirect object the trailer (Root, Info, Encrypt) doesn't
// reach — nothing a reader can show depends on one.
function _dropUnreachable(pdf) {
  const { PDFRef, PDFDict, PDFArray, PDFRawStream } = PDFLib;
  const ctx = pdf.context, seen = new Set(), todo = [];
  const visit = v => {
    if (v instanceof PDFRef) { if (!seen.has(v)) { seen.add(v); todo.push(ctx.lookup(v)); } }
    else if (v instanceof PDFDict) for (const [, x] of v.entries()) visit(x);
    else if (v instanceof PDFArray) for (const x of v.asArray()) visit(x);
    else if (v instanceof PDFRawStream) visit(v.dict);
  };
  const { Root, Info, Encrypt } = ctx.trailerInfo;
  [Root, Info, Encrypt].forEach(visit);
  while (todo.length) visit(todo.pop());
  let dropped = 0;
  for (const [ref] of ctx.enumerateIndirectObjects()) if (!seen.has(ref)) { ctx.delete(ref); dropped++; }
  return dropped;
}

// C38 (2026-11-25): the worker's output, again. handleCompress removes
// /PieceInfo, thumbnails and the like, and pdf-lib writes every object it
// still holds — so what those pointed to stayed in the file: 31 of 32 MB of
// one Maximum output (Illustrator private data), 13–34 % of Wikipedia ones,
// 1–3 % of most (28 outputs, 2026-11-25). Nothing references them, so no
// reader shows them. Saved the way the worker saves; used only when smaller.
// Encrypted files, and any failure, give the worker's bytes back unchanged.
//
// screen (Screen & email, 2026-11-25): CMYK images → RGB through the ICC table
// at screen.target dpi, on this, the Maximum output — the chain the holdout of
// 15 print PDFs passed (wip-bench SCREEN-PREREG.md).
async function _afterWorker(buffer, screen = null) {
  const same = { result: buffer, dropped: 0, screen: 0 };
  try {
    const pdf = await PDFLib.PDFDocument.load(buffer, { ignoreEncryption: true, updateMetadata: false });
    if (pdf.context.trailerInfo.Encrypt) return same;
    let converted = 0;
    if (screen && (_mayHaveCmyk(new Uint8Array(buffer)) || _mayHaveName(new Uint8Array(buffer), '/ICCBased'))) {
      if (!self.cmykRgbLut) importScripts('./cmykRgbLut.js');   // Screen & email only: 263 KB
      const d = await self.cmykD(pdf, {
        screen: { ...screen, lut: self.cmykRgbLut }, target: screen.target, quality: screen.quality,
        maxMegapixels: screen.maxMegapixels, urls: _cmykdUrls(),
        onProgress: (done, total) => self.postMessage({ type: 'progress', done, total }),
      });
      converted = d.replaced;
    }
    const dropped = _dropUnreachable(pdf);
    if (!dropped && !converted) return same;
    const bytes = await pdf.save({ useObjectStreams: true, addDefaultPage: false, updateFieldAppearances: false });
    return bytes.byteLength < buffer.byteLength ? { result: bytes.buffer, dropped, screen: converted } : same;
  } catch {
    return same;
  }
}

function _cmykdUrls() {
  return {
    decoders: new URL('./vendor/pdfjs-4.10.38/pdf.image_decoders.min.mjs', self.location.href).href,
    qpdfJs:   new URL('./vendor/qpdf/lib/qpdf.js', self.location.href).href,
    qpdfWasm: new URL('./vendor/qpdf/lib/qpdf.wasm', self.location.href).href,
    utif:     new URL('./vendor/UTIF.js', self.location.href).href,
  };
}

// Cheap scans: "/DeviceCMYK" or "/JPXDecode" anywhere in the plain text. An
// image's stream dict is never in an object stream; a colour space given by
// reference to a compressed object is missed — that only forgoes savings.
function _mayHaveCmyk(bytes) { return _mayHaveName(bytes, '/DeviceCMYK'); }

// Cheap scan for C35 (figures drawn smaller than the page): an image of
// 250,000 pixels or more — below that, the bytes a downsample could save
// don't pay for parsing the document. Same text-level window as
// _mayHaveRawImage; a size given by reference counts as big (let the parse decide).
const _BIG_IMAGE_PX = 250000;
function _mayHaveBigImage(bytes) {
  const n = bytes.length;
  for (let i = bytes.indexOf(0x2f); i !== -1 && i <= n - 7; i = bytes.indexOf(0x2f, i + 1)) {
    let hit = true;
    for (let k = 1; k < 6; k++) if (bytes[i + k] !== _IMAGE[k]) { hit = false; break; }
    if (!hit || !_DELIM.has(bytes[i + 6])) continue;
    const from = Math.max(0, i - _WINDOW), to = Math.min(n, i + _WINDOW);
    const text  = String.fromCharCode.apply(null, bytes.subarray(from, to));
    const start = text.lastIndexOf('<<', i - from), end = text.indexOf('stream', i - from);
    if (start === -1 || end === -1) return true;
    const dict = text.slice(start, end);
    const w = /\/Width\s+(\d+)(\s+\d+\s+R)?/.exec(dict), h = /\/Height\s+(\d+)(\s+\d+\s+R)?/.exec(dict);
    if (!w || !h || w[2] || h[2]) return true;
    if (Number(w[1]) * Number(h[1]) >= _BIG_IMAGE_PX) return true;
  }
  return false;
}
function _mayHaveJpx(bytes) { return _mayHaveName(bytes, '/JPXDecode'); }
// a 1-bit image (C36): a false "yes" only costs the parse
function _mayHaveBitonal(bytes) { return _mayHaveName(bytes, /\/BitsPerComponent\s*1(?!\d)|\/ImageMask\s*true/); }
function _mayHaveName(bytes, name) {
  const CHUNK = 1 << 20, latin1 = new TextDecoder('latin1');
  const found = typeof name === 'string' ? t => t.includes(name) : t => name.test(t);
  for (let i = 0; i < bytes.length; i += CHUNK - 64) {
    if (found(latin1.decode(bytes.subarray(i, Math.min(bytes.length, i + CHUNK))))) return true;
  }
  return false;
}

// The inflated length a CMYK image's Flate data must have, or 0 when it
// can't be told (then the stream is left alone): /Width × /Height × 4
// bytes, or with a PNG predictor (≥ 10) one tag byte more per row.
function _cmykFlateLength(pdf, dict) {
  const { PDFName, PDFNumber, PDFDict } = PDFLib;
  const num = (d, k, dflt) => {
    const v = d.get(PDFName.of(k));
    if (v === undefined) return dflt;
    const n = pdf.context.lookup(v);
    return n instanceof PDFNumber ? n.asNumber() : NaN;
  };
  const w = num(dict, 'Width'), h = num(dict, 'Height');
  if (!(w > 0 && h > 0)) return 0;
  const parms = pdf.context.lookup(dict.get(PDFName.of('DecodeParms')));
  if (parms === undefined) return w * h * 4;
  if (!(parms instanceof PDFDict)) return 0;
  const predictor = num(parms, 'Predictor', 1);
  if (predictor === 1 || predictor === 2) return w * h * 4;
  if (!(predictor >= 10)) return 0;
  const colors = num(parms, 'Colors', 1), bpc = num(parms, 'BitsPerComponent', 8), columns = num(parms, 'Columns', 1);
  if (!(colors > 0 && bpc > 0 && columns > 0)) return 0;
  return h * (1 + Math.ceil(colors * bpc * columns / 8));
}

// Every 8-bit DeviceCMYK image with one FlateDecode filter and no mask,
// deflated again (see the header). Returns how many were replaced.
//
// Never leaves two images with identical stream bytes that weren't before:
// handleCompress merges images by their bytes alone (worker.js
// _deduplicateImages ignores the dictionary), so two copies of one picture
// stored at different zlib levels, with different /Decode or size, would
// become one object after re-deflating — one of them drawn wrong. Such a
// repack is skipped. (The merge itself also joins images whose masks
// differ — a separate, older fault: ledger candidate C29.)
function _repackCmykFlate(pdf) {
  const { PDFName, PDFRawStream, PDFArray, decodePDFRawStream } = PDFLib;
  const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
  const fp = c => { let h = 0x811c9dc5; for (let i = 0; i < c.length; i += 7) h = Math.imul(h ^ c[i], 16777619); return `${c.length}:${h >>> 0}`; };
  const images = new Map();   // fingerprint → the stream bytes of every image with it
  const remember = c => { const k = fp(c); images.set(k, [...(images.get(k) || []), c]); };
  const taken = c => (images.get(fp(c)) || []).some(x => same(x, c));
  for (const [, obj] of pdf.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFRawStream && obj.dict.get(PDFName.of('Subtype'))?.toString() === '/Image') remember(obj.contents);
  }
  let repacked = 0;
  for (const [ref, obj] of pdf.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const dict = obj.dict;
    if (dict.get(PDFName.of('Subtype'))?.toString() !== '/Image') continue;
    if (pdf.context.lookup(dict.get(PDFName.of('ColorSpace')))?.toString() !== '/DeviceCMYK') continue;
    if (pdf.context.lookup(dict.get(PDFName.of('BitsPerComponent')))?.toString() !== '8') continue;
    if (dict.has(PDFName.of('SMask')) || dict.has(PDFName.of('Mask'))) continue;
    let filter = pdf.context.lookup(dict.get(PDFName.of('Filter')));
    if (filter instanceof PDFArray && filter.size() === 1) filter = pdf.context.lookup(filter.get(0));
    if (filter?.toString() !== '/FlateDecode') continue;
    if (obj.contents.length < 2048) continue;   // too small to be worth the work
    try {
      const expected = _cmykFlateLength(pdf, dict);
      const data = decodePDFRawStream(obj).decode();
      if (!expected || data.length !== expected) continue;
      const deflated = pdf.context.flateStream(data).contents;
      if (deflated.length >= obj.contents.length || taken(deflated)) continue;
      const fresh = PDFRawStream.of(dict, deflated);
      if (!same(decodePDFRawStream(fresh).decode(), data)) continue;
      pdf.context.assign(ref, fresh);   // same object: every use of a shared image follows
      remember(deflated);
      repacked++;
    } catch { /* undecodable: left as it is */ }
  }
  return repacked;
}

async function _encodeRawImages(buffer, stripXmp = false, cmykFlate = false, dOpts = null) {
  const { PDFDocument, PDFName, PDFRawStream, PDFArray, PDFRef, ParseSpeeds } = PDFLib;
  const bytesIn = new Uint8Array(buffer);
  const rawImages = _mayHaveRawImage(bytesIn), dimRefs = _mayHaveIndirectDims(bytesIn);
  const objectXmp = stripXmp && _mayHaveObjectXmp(bytesIn);
  const anyCmyk = (cmykFlate || dOpts) && _mayHaveCmyk(bytesIn);
  const cmyk = cmykFlate && anyCmyk, wantD = !!dOpts && (anyCmyk || (!!dOpts.rgb && (_mayHaveJpx(bytesIn) || (!!dOpts.rgb.target && _mayHaveBigImage(bytesIn)))) || (!!dOpts.bitonal && _mayHaveBitonal(bytesIn)));
  const none = { result: buffer, encoded: 0, resolved: 0, xmp: 0, cmyk: 0, d: null };
  if (!rawImages && !dimRefs && !objectXmp && !cmyk && !wantD) return none;
  // No yielding while parsing or writing: pdf-lib pauses every 100 objects
  // (load) and 50 (save) to keep a page responsive, but this is a worker and
  // each pause is a timer — on ~14,000 objects that alone cost seconds. The
  // bytes written are identical; only the pauses go.
  const pdf = await PDFDocument.load(buffer, { ignoreEncryption: true, updateMetadata: false, parseSpeed: ParseSpeeds.Fastest });
  // Still-encrypted stream bytes are ciphertext: Flate-encoding them would
  // make a reader decrypt compressed bytes. Ciphertext happens not to
  // compress (so the 10% rule below already rejects it), but don't deflate
  // megabytes of it just to find that out.
  if (pdf.isEncrypted) return none;

  const resolved = dimRefs ? _resolveImageDims(pdf) : 0;
  const xmp = objectXmp ? _stripObjectXmp(pdf) : 0;
  let d = null;
  if (wantD) {
    try {
      d = await self.cmykD(pdf, {
        ...dOpts,
        rgb: dOpts.rgb && {
          ...dOpts.rgb,
          preferNativeScans: dOpts.rgb.preferNativeScans &&
            typeof OffscreenCanvas !== 'undefined' && typeof createImageBitmap === 'function',
        },
        urls: _cmykdUrls(),
        onProgress: (done, total) => self.postMessage({ type: 'progress', done, total }),
        onPage: (done, total) => self.postMessage({ type: 'progress', phase: 'pages', done, total }),
      });
    } catch { d = null; }   // D300 failed as a whole: the document as the steps above left it
  }
  const repacked = cmyk ? _repackCmykFlate(pdf) : 0;
  let encoded = 0;
  for (const [ref, obj] of rawImages ? pdf.context.enumerateIndirectObjects() : []) {
    if (!(obj instanceof PDFRawStream)) continue;
    const dict = obj.dict;
    if (dict.get(PDFName.of('Subtype'))?.toString() !== '/Image') continue;
    if (dict.has(PDFName.of('Filter'))) continue;

    // Only images handleCompress will then LEAVE ALONE: its first guard skips
    // any Flate image whose resolved /ColorSpace is a PDFArray (ICC, Indexed,
    // Separation…), so this lossless encoding is exactly what ships. Plain
    // DeviceRGB/DeviceGray raw images stay raw, as before this pass existed.
    // History: the first version also encoded those, and handleCompress
    // (before its own 2026-09-29 revert/colour-space fix) turned them into
    // striped garbage in production. That fix makes them safe to hand over
    // now, but widening this pass is a separate, deliberately untaken step.
    let cs = dict.get(PDFName.of('ColorSpace'));
    if (cs instanceof PDFRef) cs = pdf.context.lookup(cs);
    if (!(cs instanceof PDFArray)) continue;

    const raw = obj.contents;
    const deflated = pdf.context.flateStream(raw).contents;
    if (deflated.length >= raw.length * 0.9) continue;

    dict.set(PDFName.of('ColorSpace'), cs); // resolved, so handleCompress's array guard sees it
    dict.set(PDFName.of('Filter'), PDFName.of('FlateDecode'));
    dict.delete(PDFName.of('DecodeParms')); // only meaningful alongside a filter
    pdf.context.assign(ref, PDFRawStream.of(dict, deflated));
    encoded++;
  }

  if (!encoded && !resolved && !xmp && !repacked && !d?.replaced) return { ...none, d };
  const bytes = await pdf.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false, objectsPerTick: Infinity });
  return { result: bytes.buffer, encoded, resolved, xmp, cmyk: repacked, d };
}
