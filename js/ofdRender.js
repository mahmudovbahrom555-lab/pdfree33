// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// ============================================================
//  ofdRender.js — an OFD document (GB/T 33190, China's fixed-layout format,
//  in which e-invoices — 发票 — also come) drawn in the browser and made a
//  PDF of one picture per page, for Pages per Sheet (owner, 2026-12-05:
//  every Chinese invoice tool takes OFD).
//
//  An OFD is a ZIP of XML pages: text objects placed glyph by glyph (X, Y,
//  DeltaX/DeltaY, sizes in mm), paths, images, a background template, and
//  the invoice seal (发票专用章) inside the digital signature. Invoice OFDs
//  name their fonts — 楷体, 宋体, Courier New — and don't embed them: they are
//  drawn here with the reader's own system fonts (every Chinese Windows and
//  Mac has them), each glyph where the file puts it, so a substitute font
//  changes the letters' shapes, never where they stand. The page becomes a
//  300 dpi picture: printed, it is the invoice; its text can't be selected.
//
//  What real invoice OFDs need, as found by the open-source readers before
//  us (fapiao-print, MIT; ofdrw-viewer, MIT — their changelogs and design
//  notes): several TextCode in one TextObject, each its own X/Y; "g N v"
//  in DeltaX; a TextCode without X; an annotation's objects placed relative
//  to its Appearance; a seal that is a whole OFD inside SignedValue.dat
//  (SES_ESPictrueInfo); a QR code in JBIG2 (read here by pdf.js's decoder);
//  fill without FillColor never borrowing the stroke colour.
//
//  The XML parsing, path and DeltaX reading and the SES picture search are
//  pure functions (exported for tests/ofdRender.test.js); drawing needs a
//  browser (DOMParser, canvas).
// ============================================================

import { loadJSZip, loadPdfLib } from './lazyLibs.js';
import { t } from './i18n.js';

const DPI = 300;

// ── pure helpers ─────────────────────────────────────────────

// "g 10 6.5297 3.175 g 4 1.5875" → [6.5297 ×10, 3.175, 1.5875 ×4]
export function expandDeltas(text) {
  const out = [];
  const t = String(text || '').trim().split(/\s+/).filter(Boolean);
  for (let i = 0; i < t.length; i++) {
    if (t[i] === 'g') {
      const n = parseInt(t[i + 1], 10), v = parseFloat(t[i + 2]);
      if (Number.isFinite(n) && Number.isFinite(v)) for (let k = 0; k < n; k++) out.push(v);
      i += 2;
    } else {
      const v = parseFloat(t[i]);
      if (Number.isFinite(v)) out.push(v);
    }
  }
  return out;
}

// "x y w h" → { x, y, w, h }
export function parseBox(s) {
  const [x = 0, y = 0, w = 0, h = 0] = String(s || '').trim().split(/\s+/).map(Number);
  return { x, y, w, h };
}

// AbbreviatedData → [[op, ...numbers]]: S/M move, L line, Q quadratic,
// B cubic, A arc (rx ry rotation large sweep x y), C close
export function parsePath(data) {
  const out = [];
  const t = String(data || '').trim().split(/[\s,]+/).filter(Boolean);
  const arity = { S: 2, M: 2, L: 2, Q: 4, B: 6, A: 7, C: 0 };
  let i = 0;
  while (i < t.length) {
    const op = t[i];
    if (!(op in arity)) { i++; continue; }
    const n = arity[op];
    const nums = t.slice(i + 1, i + 1 + n).map(Number);
    if (nums.length === n && nums.every(Number.isFinite)) out.push([op === 'S' ? 'M' : op, ...nums]);
    i += 1 + n;
  }
  return out;
}

// A path in a file: BaseLoc is relative to the file that names it, or
// absolute ("/Doc_0/…"); some files mix separators or case (不规范资源路径)
export function resolvePath(base, ref) {
  const r = String(ref || '').replace(/\\/g, '/');
  const parts = (r.startsWith('/') ? [] : String(base || '').replace(/\\/g, '/').split('/').slice(0, -1)).concat(r.split('/'));
  const out = [];
  for (const p of parts) {
    if (!p || p === '.') continue;
    if (p === '..') out.pop(); else out.push(p);
  }
  return out.join('/');
}

// The seal's picture in an SES signature value (GM/T 0031, v1 and v4):
// SES_ESPictrueInfo { type IA5String, data OCTET STRING, … } — the largest
// OCTET STRING whose bytes are a picture or an OFD (a ZIP). DER is walked
// tag by tag; nothing is verified (showing the seal doesn't need it).
export function sesPicture(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let best = null;
  const kindOf = d =>
    d[0] === 0x89 && d[1] === 0x50 && d[2] === 0x4E && d[3] === 0x47 ? 'png'
      : d[0] === 0xFF && d[1] === 0xD8 ? 'jpg'
        : d[0] === 0x47 && d[1] === 0x49 && d[2] === 0x46 ? 'gif'
          : d[0] === 0x50 && d[1] === 0x4B && d[2] === 0x03 && d[3] === 0x04 ? 'ofd'
            : d[0] === 0x42 && d[1] === 0x4D ? 'bmp' : null;
  const walk = (start, end, depth) => {
    let i = start;
    while (i < end && depth < 24) {
      const tag = b[i++];
      if (i >= end) return;
      let len = b[i++];
      if (len & 0x80) {
        const n = len & 0x7F;
        if (n === 0 || n > 4) return;   // indefinite or absurd: not DER we read
        len = 0;
        for (let k = 0; k < n; k++) len = len * 256 + b[i++];
      }
      if (i + len > end) return;
      if (tag & 0x20) walk(i, i + len, depth + 1);              // constructed
      else if (tag === 0x04 && len > 16) {                       // OCTET STRING
        const d = b.subarray(i, i + len);
        const kind = kindOf(d);
        if (kind && (!best || len > best.data.length)) best = { kind, data: d };
      }
      i += len;
    }
  };
  walk(0, b.length, 0);
  return best;
}

// A JBIG2 file ("\x97JB2\r\n\x1a\n" header) as PDF's embedded stream: the
// header gone, the page's width and height from its page information
// segment (type 48). null when it isn't one we read.
export function jbig2ForPdf(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const magic = [0x97, 0x4A, 0x42, 0x32, 0x0D, 0x0A, 0x1A, 0x0A];
  let i = 0;
  if (magic.every((v, k) => b[k] === v)) {
    const flags = b[8];
    i = 9 + (flags & 0x02 ? 0 : 4);                // number of pages unless unknown
    if (!(flags & 0x01)) return null;              // random-access organisation: not read here
  }
  const data = b.subarray(i);
  // walk segment headers to the page information segment
  let p = 0;
  const u32 = k => ((data[k] << 24) | (data[k + 1] << 16) | (data[k + 2] << 8) | data[k + 3]) >>> 0;
  while (p + 11 <= data.length) {
    const number = u32(p);
    const flags = data[p + 4], type = flags & 0x3F;
    let q = p + 5;
    let refs = data[q] >> 5;
    if (refs === 7) { refs = u32(q) & 0x1FFFFFFF; q += 4 + Math.ceil((refs + 1) / 8); } else q += 1;
    q += refs * (number <= 256 ? 1 : number <= 65536 ? 2 : 4);
    q += flags & 0x40 ? 4 : 1;                     // page association
    const length = u32(q); q += 4;
    if (type === 48) return { data, width: u32(q), height: u32(q + 4) };
    if (length === 0xFFFFFFFF) return null;
    p = q + length;
  }
  return null;
}

// a font name → a CSS family list of what the reader's system has
const FONT_FAMILIES = [
  [/楷|kai/i, '"KaiTi", "楷体", "STKaiti", "Kaiti SC", "BiauKai", serif'],
  [/仿宋|fang ?song/i, '"FangSong", "仿宋", "STFangsong", "FangSong SC", serif'],
  [/黑体|hei|yahei|雅黑/i, '"SimHei", "黑体", "Microsoft YaHei", "Heiti SC", "PingFang SC", sans-serif'],
  [/宋|song|sun|标宋/i, '"SimSun", "宋体", "Songti SC", "STSong", serif'],
  [/courier/i, '"Courier New", Courier, monospace'],
  [/times/i, '"Times New Roman", Times, serif'],
  [/arial|helvetica/i, 'Arial, Helvetica, sans-serif'],
];
export function cssFamily(fontName, familyName) {
  const name = `${fontName || ''} ${familyName || ''}`;
  for (const [re, list] of FONT_FAMILIES) if (re.test(name)) return list;
  return `"${(familyName || fontName || 'serif').replace(/"/g, '')}", "SimSun", "Songti SC", serif`;
}

// ── document ─────────────────────────────────────────────────

const local = el => el.localName || el.nodeName.replace(/^.*:/, '');
const kids = (el, name) => (el ? [...el.children].filter(c => local(c) === name) : []);
const kid = (el, name) => kids(el, name)[0] || null;
const num = (v, d) => (v == null || v === '' ? d : Number(v));
const colour = el => {
  if (!el) return null;
  const v = (el.getAttribute('Value') || '').trim().split(/\s+/).map(Number);
  if (v.length < 3 || v.some(x => !Number.isFinite(x))) return el.getAttribute('Value') ? null : 'rgb(0,0,0)';
  const a = el.getAttribute('Alpha');
  return a != null ? `rgba(${v[0]},${v[1]},${v[2]},${Number(a) / 255})` : `rgb(${v[0]},${v[1]},${v[2]})`;
};

class Ofd {
  constructor(zip) {
    this.zip = zip;
    this.names = new Map(Object.keys(zip.files).map(n => [n.toLowerCase(), n]));
    this.media = new Map();      // resource ID → Promise<ImageBitmap|null>
    this.warnings = [];
  }
  file(path) {
    const p = path.replace(/^\//, '');
    return this.zip.files[p] || this.zip.files[this.names.get(p.toLowerCase())] || null;
  }
  async xml(path) {
    const f = this.file(path);
    if (!f) return null;
    const doc = new DOMParser().parseFromString(await f.async('string'), 'application/xml');
    return doc.getElementsByTagName('parsererror').length ? null : doc.documentElement;
  }
  async bytes(path) {
    const f = this.file(path);
    return f ? f.async('uint8array') : null;
  }

  async load() {
    const root = await this.xml('OFD.xml');
    if (!root) throw new Error('OFD_NO_ROOT');
    const body = kid(root, 'DocBody');
    this.docPath = resolvePath('', kid(body, 'DocRoot')?.textContent.trim());
    const doc = await this.xml(this.docPath);
    if (!doc) throw new Error('OFD_NO_DOCUMENT');
    const common = kid(doc, 'CommonData');
    this.pageBox = parseBox(kid(kid(common, 'PageArea'), 'PhysicalBox')?.textContent);
    this.fonts = new Map(); this.drawParams = new Map(); this.multimedia = new Map(); this.units = new Map();
    for (const name of ['PublicRes', 'DocumentRes']) {
      for (const r of kids(common, name)) await this.readRes(resolvePath(this.docPath, r.textContent.trim()));
    }
    this.templates = new Map(kids(common, 'TemplatePage').map(t => [t.getAttribute('ID'), resolvePath(this.docPath, t.getAttribute('BaseLoc'))]));
    this.pages = kids(kid(doc, 'Pages'), 'Page').map(p => ({ id: p.getAttribute('ID'), path: resolvePath(this.docPath, p.getAttribute('BaseLoc')) }));
    // annotations: page ID → their file
    this.annots = new Map();
    const annotsLoc = kid(doc, 'Annotations')?.textContent.trim();
    if (annotsLoc) {
      const annotsPath = resolvePath(this.docPath, annotsLoc);
      const annots = await this.xml(annotsPath);
      if (!annots) this.warnings.push('seal');
      for (const p of kids(annots, 'Page')) {
        const loc = kid(p, 'FileLoc')?.textContent.trim();
        if (loc) this.annots.set(p.getAttribute('PageID'), resolvePath(annotsPath, loc));
      }
    }
    // seals: page ID → [{ boundary, picture }]
    this.stamps = new Map();
    const signsLoc = kid(body, 'Signatures')?.textContent.trim();
    if (signsLoc) await this.readSignatures(resolvePath('', signsLoc));
  }

  async readRes(path) {
    const res = await this.xml(path);
    // A resource file named but not in the package is no loss until a page
    // uses what it held — a missing image or composite says so where it's
    // drawn. 3 of 44 public samples (ofdrw tests) named an absent
    // PublicRes.xml and drew whole, yet were refused (2026-12-26).
    if (!res) return;
    const base = res.getAttribute('BaseLoc');
    const dir = base ? resolvePath(path, base) + '/' : path;
    for (const f of kids(kid(res, 'Fonts'), 'Font')) {
      this.fonts.set(f.getAttribute('ID'), {
        family: cssFamily(f.getAttribute('FontName'), f.getAttribute('FamilyName')),
        bold: f.getAttribute('Bold') === 'true', italic: f.getAttribute('Italic') === 'true',
      });
    }
    for (const d of kids(kid(res, 'DrawParams'), 'DrawParam')) {
      this.drawParams.set(d.getAttribute('ID'), {
        relative: d.getAttribute('Relative'), lineWidth: num(d.getAttribute('LineWidth'), null),
        fill: colour(kid(d, 'FillColor')), stroke: colour(kid(d, 'StrokeColor')),
      });
    }
    for (const m of kids(kid(res, 'MultiMedias'), 'MultiMedia')) {
      const file = kid(m, 'MediaFile')?.textContent.trim();
      if (file) this.multimedia.set(m.getAttribute('ID'), { format: (m.getAttribute('Format') || file.split('.').pop()).toLowerCase(), path: resolvePath(dir, file) });
    }
    for (const u of kids(kid(res, 'CompositeGraphicUnits'), 'CompositeGraphicUnit')) this.units.set(u.getAttribute('ID'), u);
  }

  async readSignatures(path) {
    const signs = await this.xml(path);
    if (!signs) this.warnings.push('seal');
    for (const s of kids(signs, 'Signature')) {
      try {
        const sigPath = resolvePath(path, s.getAttribute('BaseLoc'));
        const sig = await this.xml(sigPath);
        if (!sig) { this.warnings.push('seal'); continue; }
        const info = kid(sig, 'SignedInfo');
        const stamps = kids(info, 'StampAnnot');
        if (!stamps.length) continue;
        const valuePath = resolvePath(sigPath, kid(sig, 'SignedValue')?.textContent.trim());
        const value = await this.bytes(valuePath);
        const picture = value ? sesPicture(value) : null;
        if (!picture) { this.warnings.push('seal'); continue; }
        for (const st of stamps) {
          const page = st.getAttribute('PageRef');
          if (!this.stamps.has(page)) this.stamps.set(page, []);
          this.stamps.get(page).push({ boundary: parseBox(st.getAttribute('Boundary')), picture });
        }
      } catch { this.warnings.push('seal'); }
    }
  }

  drawParam(id) {
    let d = this.drawParams.get(id), out = { lineWidth: null, fill: null, stroke: null }, guard = 0;
    while (d && guard++ < 8) {
      out = { lineWidth: out.lineWidth ?? d.lineWidth, fill: out.fill ?? d.fill, stroke: out.stroke ?? d.stroke };
      d = d.relative ? this.drawParams.get(d.relative) : null;
    }
    return out;
  }

  // an image resource as a bitmap (PNG/JPEG/GIF/BMP by the browser, JBIG2 by pdf.js)
  image(id) {
    if (!this.media.has(id)) {
      this.media.set(id, (async () => {
        const m = this.multimedia.get(id);
        const bytes = m && await this.bytes(m.path);
        if (!bytes) { this.warnings.push('image_missing'); return null; }
        try {
          const jbig = /jb2|jbig/.test(m.format) || (bytes[0] === 0x97 && bytes[1] === 0x4A);
          const bitmap = jbig ? await jbig2Bitmap(bytes) : await createImageBitmap(new Blob([bytes]));
          if (bitmap) return bitmap;
        } catch { /* recorded below */ }
        this.warnings.push('image');
        return null;
      })());
    }
    return this.media.get(id);
  }
}

// a JBIG2 image decoded by pdf.js: a one-image PDF, drawn
async function jbig2Bitmap(bytes) {
  const j = jbig2ForPdf(bytes);
  if (!j || !j.width || !j.height) return null;
  await loadPdfLib();
  const { PDFDocument, PDFName } = window.PDFLib;
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([j.width, j.height]);
  const image = pdf.context.register(pdf.context.stream(j.data, {
    Type: 'XObject', Subtype: 'Image', Width: j.width, Height: j.height,
    ColorSpace: 'DeviceGray', BitsPerComponent: 1, Filter: 'JBIG2Decode',
  }));
  page.node.setXObject(PDFName.of('Im0'), image);
  page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.stream(`q ${j.width} 0 0 ${j.height} 0 0 cm /Im0 Do Q`)));
  const { loadPdfJs } = await import('./pdfjsLoader.js');
  await loadPdfJs();
  const doc = await window.pdfjsLib.getDocument({ data: await pdf.save(), isEvalSupported: false, verbosity: 0 }).promise;
  const p = await doc.getPage(1);
  const vp = p.getViewport({ scale: 1 });
  const canvas = document.createElement('canvas');
  canvas.width = j.width; canvas.height = j.height;
  await p.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
  const bitmap = await createImageBitmap(canvas);
  canvas.width = 0;
  doc.destroy();
  return bitmap;
}

// ── drawing ──────────────────────────────────────────────────

function ctmOf(el) {
  const m = (el.getAttribute('CTM') || '').trim().split(/\s+/).map(Number);
  return m.length === 6 && m.every(Number.isFinite) ? m : null;
}

function tracePath(ctx, ops) {
  ctx.beginPath();
  let cx = 0, cy = 0;
  for (const [op, ...a] of ops) {
    if (op === 'M') { ctx.moveTo(a[0], a[1]); [cx, cy] = a; }
    else if (op === 'L') { ctx.lineTo(a[0], a[1]); [cx, cy] = a; }
    else if (op === 'Q') { ctx.quadraticCurveTo(a[0], a[1], a[2], a[3]); [cx, cy] = [a[2], a[3]]; }
    else if (op === 'B') { ctx.bezierCurveTo(a[0], a[1], a[2], a[3], a[4], a[5]); [cx, cy] = [a[4], a[5]]; }
    else if (op === 'A') { arcTo(ctx, cx, cy, ...a); [cx, cy] = [a[5], a[6]]; }
    else if (op === 'C') ctx.closePath();
  }
}

// SVG-style elliptical arc → canvas ellipse (endpoint to centre parametrisation)
function arcTo(ctx, x1, y1, rx, ry, rotDeg, large, sweep, x2, y2) {
  rx = Math.abs(rx); ry = Math.abs(ry);
  if (!rx || !ry) { ctx.lineTo(x2, y2); return; }
  const phi = rotDeg * Math.PI / 180, cos = Math.cos(phi), sin = Math.sin(phi);
  const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2;
  const xp = cos * dx + sin * dy, yp = -sin * dx + cos * dy;
  const lam = (xp * xp) / (rx * rx) + (yp * yp) / (ry * ry);
  if (lam > 1) { rx *= Math.sqrt(lam); ry *= Math.sqrt(lam); }
  const sign = Number(large) === Number(sweep) ? -1 : 1;
  const num = rx * rx * ry * ry - rx * rx * yp * yp - ry * ry * xp * xp;
  const coef = sign * Math.sqrt(Math.max(0, num / (rx * rx * yp * yp + ry * ry * xp * xp)));
  const cxp = coef * (rx * yp / ry), cyp = coef * (-ry * xp / rx);
  const cx = cos * cxp - sin * cyp + (x1 + x2) / 2, cy = sin * cxp + cos * cyp + (y1 + y2) / 2;
  const ang = (ux, uy, vx, vy) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const t1 = ang(1, 0, (xp - cxp) / rx, (yp - cyp) / ry);
  let dt = ang((xp - cxp) / rx, (yp - cyp) / ry, (-xp - cxp) / rx, (-yp - cyp) / ry);
  if (!Number(sweep) && dt > 0) dt -= 2 * Math.PI;
  if (Number(sweep) && dt < 0) dt += 2 * Math.PI;
  ctx.ellipse(cx, cy, rx, ry, phi, t1, t1 + dt, !Number(sweep));
}

class Painter {
  constructor(ofd, ctx) { this.ofd = ofd; this.ctx = ctx; }

  async objects(parent, inherited = {}) {
    for (const el of [...parent.children]) {
      const name = local(el);
      try {
        if (name === 'TextObject') this.text(el, inherited);
        else if (name === 'PathObject') this.path(el, inherited);
        else if (name === 'ImageObject') await this.image(el);
        else if (name === 'PageBlock') await this.objects(el, inherited);
        else if (name === 'CompositeObject') await this.composite(el);
        else if (name !== 'Clips' && name !== 'Actions') this.ofd.warnings.push('element');
      } catch { this.ofd.warnings.push(name === 'ImageObject' ? 'image' : 'element'); }
    }
  }

  // the object's space: its Boundary's origin, then its CTM; its Clips
  enter(el) {
    const { ctx } = this;
    const box = parseBox(el.getAttribute('Boundary'));
    ctx.save();
    ctx.translate(box.x, box.y);
    const alpha = el.getAttribute('Alpha');
    if (alpha != null) ctx.globalAlpha *= Number(alpha) / 255;
    // Clips: in the object's space before its CTM, unless TransFlag says the
    // CTM applies to them too; each clip path with its own Boundary and CTM
    // (without them a template's frame was clipped away whole)
    const clips = kid(el, 'Clips');
    const clipNow = () => {
      for (const clip of kids(clips, 'Clip')) {
        for (const area of kids(clip, 'Area')) {
          const p = kid(area, 'Path');
          if (!p) continue;
          ctx.save();
          const am = ctmOf(area);
          if (am) ctx.transform(...am);
          const pb = parseBox(p.getAttribute('Boundary'));
          ctx.translate(pb.x, pb.y);
          const pm = ctmOf(p);
          if (pm) ctx.transform(...pm);
          tracePath(ctx, parsePath(kid(p, 'AbbreviatedData')?.textContent));
          ctx.restore();
          ctx.clip(p.getAttribute('Rule') === 'Even-Odd' ? 'evenodd' : 'nonzero');
        }
      }
    };
    const transFlag = clips?.getAttribute('TransFlag') === 'true';
    if (clips && !transFlag) clipNow();
    const m = ctmOf(el);
    if (m) ctx.transform(...m);
    if (clips && transFlag) clipNow();
    return box;
  }

  text(el, inherited) {
    const { ctx, ofd } = this;
    const font = ofd.fonts.get(el.getAttribute('Font')) || { family: cssFamily('宋体') };
    const size = num(el.getAttribute('Size'), 3.5);
    const dp = ofd.drawParam(el.getAttribute('DrawParam') || inherited.drawParam);
    const fillOn = el.getAttribute('Fill') !== 'false';
    const strokeOn = el.getAttribute('Stroke') === 'true';
    const fill = colour(kid(el, 'FillColor')) || dp.fill || 'rgb(0,0,0)';
    const stroke = colour(kid(el, 'StrokeColor')) || dp.stroke || 'rgb(0,0,0)';
    const weight = num(el.getAttribute('Weight'), font.bold ? 700 : 400);
    const italic = el.getAttribute('Italic') === 'true' || font.italic;
    const hScale = num(el.getAttribute('HScale'), 1);
    const charDir = num(el.getAttribute('CharDirection'), 0);
    this.enter(el);
    ctx.font = `${italic ? 'italic ' : ''}${weight >= 600 ? 'bold ' : ''}${size}px ${font.family}`;
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = fill; ctx.strokeStyle = stroke;
    if (strokeOn) ctx.lineWidth = num(el.getAttribute('LineWidth'), dp.lineWidth ?? 0.353);
    // TextCodes: each its own X/Y; one without X/Y goes on where the last ended
    let x = 0, y = 0;
    for (const tc of kids(el, 'TextCode')) {
      if (tc.getAttribute('X') != null) x = Number(tc.getAttribute('X'));
      if (tc.getAttribute('Y') != null) y = Number(tc.getAttribute('Y'));
      const dxs = expandDeltas(tc.getAttribute('DeltaX')), dys = expandDeltas(tc.getAttribute('DeltaY'));
      const chars = [...(tc.textContent || '')];
      chars.forEach((ch, i) => {
        // fewer DeltaX than glyphs: the rest go on by their own width (piled
        // up on one spot before)
        if (i > 0) { x += dxs[i - 1] ?? ctx.measureText(chars[i - 1]).width * hScale; y += dys[i - 1] ?? 0; }
        if (ch === ' ' && !strokeOn) return;
        ctx.save();
        ctx.translate(x, y);
        if (charDir) ctx.rotate(charDir * Math.PI / 180);
        if (hScale !== 1) ctx.scale(hScale, 1);
        if (fillOn) ctx.fillText(ch, 0, 0);
        if (strokeOn) ctx.strokeText(ch, 0, 0);
        ctx.restore();
      });
      // a following TextCode without X starts after this one's last glyph
      if (chars.length) x += dxs[chars.length - 1] ?? ctx.measureText(chars[chars.length - 1]).width * hScale;
    }
    ctx.restore();
  }

  path(el, inherited) {
    const { ctx, ofd } = this;
    const dp = ofd.drawParam(el.getAttribute('DrawParam') || inherited.drawParam);
    const strokeOn = el.getAttribute('Stroke') !== 'false';
    const fillOn = el.getAttribute('Fill') === 'true';
    this.enter(el);
    tracePath(ctx, parsePath(kid(el, 'AbbreviatedData')?.textContent));
    if (fillOn) {
      // a fill without FillColor is black, never the stroke colour (it hid "¥")
      ctx.fillStyle = colour(kid(el, 'FillColor')) || dp.fill || 'rgb(0,0,0)';
      ctx.fill(el.getAttribute('Rule') === 'Even-Odd' ? 'evenodd' : 'nonzero');
    }
    if (strokeOn) {
      ctx.strokeStyle = colour(kid(el, 'StrokeColor')) || dp.stroke || 'rgb(0,0,0)';
      ctx.lineWidth = num(el.getAttribute('LineWidth'), dp.lineWidth ?? 0.353);
      const cap = el.getAttribute('Cap'), join = el.getAttribute('Join');
      if (cap) ctx.lineCap = { Butt: 'butt', Round: 'round', Square: 'square' }[cap] || 'butt';
      if (join) ctx.lineJoin = { Miter: 'miter', Round: 'round', Bevel: 'bevel' }[join] || 'miter';
      const dash = el.getAttribute('DashPattern');
      if (dash) ctx.setLineDash(dash.trim().split(/\s+/).map(Number).filter(Number.isFinite));
      ctx.stroke();
    }
    ctx.restore();
  }

  async image(el) {
    const bitmap = await this.ofd.image(el.getAttribute('ResourceID'));
    if (!bitmap) return;
    const { ctx } = this;
    const box = parseBox(el.getAttribute('Boundary'));
    const hasCtm = !!ctmOf(el);
    this.enter(el);
    // the image fills the unit square its CTM maps onto the page; with no
    // CTM, its Boundary
    if (hasCtm) ctx.drawImage(bitmap, 0, 0, 1, 1);
    else ctx.drawImage(bitmap, 0, 0, box.w, box.h);
    ctx.restore();
  }

  async composite(el) {
    const unit = this.ofd.units.get(el.getAttribute('ResourceID'));
    if (!unit) { this.ofd.warnings.push('element'); return; }
    this.enter(el);
    await this.objects(kid(unit, 'Content') || unit);
    this.ctx.restore();
  }

  // a page's layers: Background, Body, Foreground
  async layers(content) {
    const layers = kids(content, 'Layer');
    const rank = l => ({ Background: 0, Body: 1, Foreground: 2 }[l.getAttribute('Type')] ?? 1);
    for (const layer of layers.sort((a, b) => rank(a) - rank(b))) {
      await this.objects(layer, { drawParam: layer.getAttribute('DrawParam') });
    }
  }
}

// One page drawn on a canvas at DPI. → { canvas, box (mm) }
async function renderPage(ofd, index) {
  const pageRef = ofd.pages[index];
  const page = await ofd.xml(pageRef.path);
  if (!page) ofd.warnings.push('page');
  const box = page && kid(kid(page, 'Area'), 'PhysicalBox') ? parseBox(kid(kid(page, 'Area'), 'PhysicalBox').textContent) : ofd.pageBox;
  const k = DPI / 25.4;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(box.w * k));
  canvas.height = Math.max(1, Math.round(box.h * k));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(k, k);
  ctx.translate(-box.x, -box.y);
  const painter = new Painter(ofd, ctx);
  await drawPageContent(ofd, painter, page);
  // annotations: their objects relative to their Appearance (else the seal
  // drew at the page's corner)
  const annotPath = ofd.annots.get(pageRef.id);
  const annots = annotPath ? await ofd.xml(annotPath) : null;
  if (annotPath && !annots) ofd.warnings.push('seal');
  for (const a of kids(annots, 'Annot')) {
    if (a.getAttribute('Visible') === 'false') continue;
    for (const ap of kids(a, 'Appearance')) {
      const b = parseBox(ap.getAttribute('Boundary'));
      ctx.save(); ctx.translate(b.x, b.y);
      await painter.objects(ap);
      ctx.restore();
    }
  }
  // the seal (发票专用章), from the signature, on top
  for (const stamp of ofd.stamps.get(pageRef.id) || []) await drawStamp(ofd, ctx, stamp);
  return { canvas, box };
}

async function drawPageContent(ofd, painter, page) {
  if (!page) return;
  const tpls = kids(page, 'Template');
  const tplAt = async z => {
    for (const t of tpls) {
      if ((t.getAttribute('ZOrder') || 'Background') !== z) continue;
      const tpl = await ofd.xml(ofd.templates.get(t.getAttribute('TemplateID')) || '');
      if (tpl) await painter.layers(kid(tpl, 'Content'));
      else ofd.warnings.push('element');
    }
  };
  await tplAt('Background');
  await painter.layers(kid(page, 'Content'));
  await tplAt('Foreground');
}

async function drawStamp(ofd, ctx, { boundary: b, picture }) {
  try {
    if (picture.kind === 'ofd') {
      // the seal is an OFD of its own: its first page, fitted to the stamp's box
      const seal = new Ofd(await (window.JSZip).loadAsync(picture.data));
      await seal.load();
      const page = seal.pages.length && await seal.xml(seal.pages[0].path);
      if (!page) throw new Error('OFD_SEAL_PAGE');
      const box = page && kid(kid(page, 'Area'), 'PhysicalBox') ? parseBox(kid(kid(page, 'Area'), 'PhysicalBox').textContent) : seal.pageBox;
      ctx.save();
      try {
        ctx.translate(b.x, b.y);
        ctx.scale(b.w / (box.w || b.w), b.h / (box.h || b.h));
        ctx.translate(-box.x, -box.y);
        await drawPageContent(seal, new Painter(seal, ctx), page);
        if (seal.warnings.length) ofd.warnings.push('seal');
      } finally { ctx.restore(); }
    } else {
      const bitmap = await createImageBitmap(new Blob([picture.data]));
      ctx.drawImage(bitmap, b.x, b.y, b.w, b.h);
      bitmap.close?.();
    }
  } catch { ofd.warnings.push('seal'); }
}

// ── public ───────────────────────────────────────────────────

/**
 * An OFD's pages as a PDF, one 300 dpi picture per page at the page's own
 * size. → { pdf: ArrayBuffer, pageCount, warnings }
 */
export async function ofdToPdf(bytes) {
  await loadJSZip();
  const ofd = new Ofd(await window.JSZip.loadAsync(bytes));
  await ofd.load();
  if (!ofd.pages.length) throw new Error('OFD_NO_PAGES');
  await loadPdfLib();
  const { PDFDocument } = window.PDFLib;
  const pdf = await PDFDocument.create();
  for (let i = 0; i < ofd.pages.length; i++) {
    const { canvas, box } = await renderPage(ofd, i);
    const png = await new Promise(r => canvas.toBlob(r, 'image/png'));
    canvas.width = 0; canvas.height = 0;
    const image = await pdf.embedPng(await png.arrayBuffer());
    const pt = 72 / 25.4;
    const page = pdf.addPage([box.w * pt, box.h * pt]);
    page.drawImage(image, { x: 0, y: 0, width: box.w * pt, height: box.h * pt });
  }
  const out = await pdf.save();
  return { pdf: out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength), pageCount: ofd.pages.length, warnings: ofd.warnings };
}

export const isOfdFile = f => /\.ofd$/i.test(f?.name || '');

// Preview and export share the conversion and its diagnostics.
const conversions = new WeakMap();
export function ofdResultOf(file) {
  if (!conversions.has(file)) {
    conversions.set(file, file.arrayBuffer().then(ofdToPdf).catch(() => null));
  }
  return conversions.get(file);
}

export async function ofdPdfOf(file) {
  return (await ofdResultOf(file))?.pdf ?? null;
}

export function ofdIssueMessage(file, result) {
  if (!result) return t('nup_ofd_unreadable', { name: file.name });
  if (!result.warnings.length) return '';
  const reasons = [...new Set(result.warnings)].map(code => t(`nup_ofd_issue_${code}`));
  return t('nup_ofd_incomplete', { name: file.name, reasons: reasons.join(' / ') });
}
