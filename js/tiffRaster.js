// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// Shared raster decoding for the TIFF and image-converter workers.
(() => {
  const tag = (ifd, t) => (ifd['t' + t] ? ifd['t' + t][0] : undefined);

  // The document's pages: the main IFD chain, without thumbnails or
  // reduced-resolution copies (NewSubfileType bit 0).
  function pagesOf(buffer) {
    const ifds = UTIF.decode(buffer);
    return { ifds, pages: ifds.filter(ifd => !((tag(ifd, 254) || 0) & 1) && tag(ifd, 256) && tag(ifd, 257)) };
  }

  // SOI + the TIFF's shared JPEGTables (DQT/DHT…, without their own SOI/EOI) + the rest
  function withTables(bytes, ifd) {
    const tables = ifd.t347;
    if (!tables || tables.length <= 4) return bytes;
    const t = Uint8Array.from(tables), end = t[t.length - 2] === 0xFF && t[t.length - 1] === 0xD9 ? t.length - 2 : t.length;
    const inner = t.subarray(2, end), out = new Uint8Array(bytes.length + inner.length);
    out.set(bytes.subarray(0, 2)); out.set(inner, 2); out.set(bytes.subarray(2), 2 + inner.length);
    return out;
  }

  // PlanarConfiguration 2 (each colour in its own strips): UTIF.js places the
  // strips as if interleaved and runs its Predictor over 3 channels, so a
  // planar page came out red-only. Each strip is unpacked here as a 1-channel
  // image (same decompressor, Predictor per plane) into its own plane.
  function planarRGBA(buffer, ifd, ifds, preserveAlpha) {
    const w = tag(ifd, 256), h = tag(ifd, 257), spp = tag(ifd, 277) ?? 1, photo = tag(ifd, 262);
    const bps = tag(ifd, 258) ?? 8;
    if ((bps !== 8 && bps !== 16) || ifd.t322 || spp > 4 || photo === 5 || (tag(ifd, 339) ?? 1) !== 1) throw new Error('planar layout not supported');
    const rps = Math.min(tag(ifd, 278) ?? h, h), per = Math.ceil(h / rps), n = w * h;
    const B = bps / 8, raw = new Uint8Array(n * spp * B), one = { ...ifd, width: w, height: h, t277: [1], t258: [bps] }, data = new Uint8Array(buffer);
    ifd.t273.forEach((off, i) => {
      UTIF.decode._decompress(one, ifds, data, off, ifd.t279[i], tag(ifd, 259) ?? 1, raw,
        (Math.floor(i / per) * n + (i % per) * rps * w) * B, tag(ifd, 266) ?? 1);
    });
    const planes = B === 1 ? raw : raw.filter((_, i) => i % 2 === 1);   // 16-bit: the high byte (little-endian)
    const rgba = new Uint8Array(n * 4), color = spp >= 3, alpha = spp === 2 || spp === 4;
    for (let i = 0; i < n; i++) {
      const v = planes[i], o = i * 4;
      rgba[o] = v;
      rgba[o + 1] = color ? planes[n + i] : v;
      rgba[o + 2] = color ? planes[2 * n + i] : v;
      rgba[o + 3] = alpha ? planes[(spp - 1) * n + i] : 255;
      if (!color && photo === 0) rgba[o] = rgba[o + 1] = rgba[o + 2] = 255 - v;
      if (preserveAlpha && alpha && tag(ifd, 338) === 1) unpremultiply(rgba, o);
    }
    return rgba;
  }

  // A JPEG TIFF in several strips or tiles (can't go in as one DCT stream):
  // each piece decoded by the browser's own JPEG decoder — UTIF.js's turned an
  // RGB-coded one (Photometric 2) into wrong colours, mean error 79/255. JPEG
  // readers take three components for YCbCr unless an Adobe marker says
  // otherwise, so an RGB-coded piece gets one (APP14, transform 0).
  const ADOBE_RGB = Uint8Array.of(0xFF, 0xEE, 0, 14, 0x41, 0x64, 0x6F, 0x62, 0x65, 0, 100, 0, 0, 0, 0, 0);
  async function jpegPiecesRGBA(buffer, ifd) {
    const w = tag(ifd, 256), h = tag(ifd, 257), photo = tag(ifd, 262);
    const tiled = !!ifd.t322, pw = tiled ? tag(ifd, 322) : w, ph = tiled ? tag(ifd, 323) : Math.min(tag(ifd, 278) ?? h, h);
    const across = Math.ceil(w / pw), offs = tiled ? ifd.t324 : ifd.t273, cnts = tiled ? ifd.t325 : ifd.t279;
    const c = new OffscreenCanvas(w, h), g = c.getContext('2d');
    for (let i = 0; i < offs.length; i++) {
      let bytes = withTables(new Uint8Array(buffer, offs[i], cnts[i]), ifd);
      if (photo === 2) {
        const b = new Uint8Array(bytes.length + ADOBE_RGB.length);
        b.set(bytes.subarray(0, 2)); b.set(ADOBE_RGB, 2); b.set(bytes.subarray(2), 2 + ADOBE_RGB.length);
        bytes = b;
      }
      const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
      g.drawImage(bmp, (i % across) * pw, Math.floor(i / across) * ph);
      bmp.close();
    }
    return new Uint8Array(g.getImageData(0, 0, w, h).data.buffer);
  }

  // Decoded samples → RGBA, for exactly the layouts checked against libtiff
  // (tests/fixtures/tiff + libtiff's own test images). UTIF.js's toRGBA8
  // returned a black or wrong picture, silently, for the rest — 4-bit grey,
  // 2/4-bit palettes, 16-bit CMYK, YCbCr without JPEG — so anything not
  // listed here is refused: the file is reported, never a wrong page.
  function toRGBA(ifd, data, preserveAlpha) {
    const w = tag(ifd, 256), h = tag(ifd, 257), n = w * h;
    const photo = tag(ifd, 262), bps = tag(ifd, 258) ?? 1, spp = tag(ifd, 277) ?? 1;
    if ((tag(ifd, 339) ?? 1) !== 1) throw new Error('unsupported sample format');
    const gray = photo === 0 || photo === 1, rgb = photo === 2, pal = photo === 3, cmyk = photo === 5;
    const colours = gray || pal ? 1 : rgb ? 3 : cmyk ? 4 : 0;
    const ok = colours && spp >= colours && spp <= colours + 1 &&
      (gray ? [1, 2, 4, 8, 16].includes(bps) : pal ? [1, 2, 4, 8].includes(bps) : [8, 16].includes(bps));
    if (!ok) throw new Error(`unsupported layout: photometric ${photo}, ${spp} × ${bps} bit`);
    const bpl = Math.ceil(w * spp * bps / 8), max = (1 << Math.min(bps, 8)) - 1;
    // sample k of pixel x on row y, scaled to 0–255 (16-bit: its high byte, little-endian after UTIF.js)
    const at = (y, x, k) => {
      const i = x * spp + k;
      if (bps === 16) return data[y * bpl + 2 * i + 1];
      if (bps === 8) return data[y * bpl + i];
      const bit = i * bps;
      return (data[y * bpl + (bit >> 3)] >> (8 - bps - (bit & 7))) & max;
    };
    const map = ifd.t320, assoc = (tag(ifd, 338) ?? 0) === 1, rgba = new Uint8Array(n * 4);
    for (let y = 0, o = 0; y < h; y++) for (let x = 0; x < w; x++, o += 4) {
      let r, g, b, a = spp > colours ? at(y, x, colours) : 255;
      if (gray) { const v = at(y, x, 0) * 255 / max; r = g = b = photo === 0 ? 255 - v : v; }
      else if (pal) { const k = at(y, x, 0), m = 1 << bps; r = map[k] >> 8; g = map[m + k] >> 8; b = map[2 * m + k] >> 8; }
      else if (rgb) { r = at(y, x, 0); g = at(y, x, 1); b = at(y, x, 2); }
      else { const k = 255 - at(y, x, 3); r = (255 - at(y, x, 0)) * k / 255; g = (255 - at(y, x, 1)) * k / 255; b = (255 - at(y, x, 2)) * k / 255; }
      if (!preserveAlpha && a < 255) {                                   // onto white paper; associated alpha is premultiplied already
        const f = assoc ? 1 : a / 255;
        r = r * f + 255 - a; g = g * f + 255 - a; b = b * f + 255 - a;
      }
      rgba[o] = Math.round(r); rgba[o + 1] = Math.round(g); rgba[o + 2] = Math.round(b); rgba[o + 3] = preserveAlpha ? a : 255;
      if (preserveAlpha && assoc) unpremultiply(rgba, o);
    }
    return rgba;
  }

  function unpremultiply(rgba, offset) {
    const alpha = rgba[offset + 3];
    if (!alpha || alpha === 255) return;
    for (let channel = offset; channel < offset + 3; channel++) {
      rgba[channel] = Math.min(255, Math.round(rgba[channel] * 255 / alpha));
    }
  }

  async function rgbaOf(buffer, ifd, ifds, preserveAlpha = false) {
    const cmpr = tag(ifd, 259) ?? 1;
    if (cmpr === 7 && [1, 2, 6].includes(tag(ifd, 262)) && tag(ifd, 284) !== 2) return jpegPiecesRGBA(buffer, ifd);
    if (tag(ifd, 262) === 6) throw new Error('YCbCr without JPEG');
    if (![1, 2, 3, 4, 5, 8, 32773, 32946].includes(cmpr)) throw new Error(`compression ${cmpr}`);
    // Old-style LZW (libtiff before 5.0, other bit order) sent UTIF.js's LZW
    // decoder into an endless loop — libtiff's own test: 0x00 then an odd byte.
    const s0 = (ifd.t273 || ifd.t324 || [])[0];
    if (cmpr === 5 && s0 != null && new Uint8Array(buffer, s0, 2).every((v, i) => (i ? v & 1 : v === 0))) throw new Error('old-style LZW');
    if (tag(ifd, 284) === 2) return planarRGBA(buffer, ifd, ifds, preserveAlpha);
    UTIF.decodeImage(buffer, ifd, ifds);
    const rgba = toRGBA(ifd, ifd.data, preserveAlpha);
    ifd.data = null;
    return rgba;
  }

  // Orientation 1–8 as a placement matrix for the unit image square
  // (u → right, v → up, the image's first row at v = 1) inside w × h.
  function orientMatrix(o, w, h) {
    switch (o) {
      case 2: return [-w, 0, 0, h, w, 0];
      case 3: return [-w, 0, 0, -h, w, h];
      case 4: return [w, 0, 0, -h, 0, h];
      case 5: return [0, -h, -w, 0, w, h];
      case 6: return [0, -h, w, 0, 0, h];
      case 7: return [0, h, w, 0, 0, 0];
      case 8: return [0, h, -w, 0, w, 0];
      default: return [w, 0, 0, h, 0, 0];
    }
  }

  self.pdfreeTiffRaster = { tag, pagesOf, withTables, rgbaOf, orientMatrix };
})();
