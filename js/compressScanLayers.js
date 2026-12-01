// SPDX-License-Identifier: AGPL-3.0-only
// Two image layers and an existing OCR layer. Keep the one-bit ink at 200 dpi
// while reducing the resolution of the JPEG 2000 colour behind and under it.
const BACKGROUND_DPI = 80;
const INK_DPI = 200;
const INK_COLOR_DPI = 48;
const ILLUSTRATION_DPI = 70;
const CAPTION_DPI = 135;
const CAPTION_BAND_FRACTION = 0.105;
const JPEG_QUALITY = 36;
const MAX_IMAGE_PIXELS = 12_000_000;
const jpegKeys = new Set([
  '/Type', '/Subtype', '/Filter', '/ColorSpace', '/BitsPerComponent',
  '/Width', '/Height', '/Length', '/Interpolate', '/SMask',
]);
const maskKeys = new Set([...jpegKeys].filter(key => key !== '/SMask').concat('/Decode', '/DecodeParms'));

function getLayer(pdf, ref, counts, lib) {
  const { PDFRef, PDFRawStream, PDFName } = lib;
  const name = PDFName.of;
  if (!(ref instanceof PDFRef) || ref.generationNumber !== 0 || counts.get(ref.tag) !== 1) return null;
  const stream = pdf.context.lookup(ref);
  if (!(stream instanceof PDFRawStream) || stream.dict.get(name('Subtype')) !== name('Image')) return null;
  const width = stream.dict.get(name('Width'))?.asNumber?.();
  const height = stream.dict.get(name('Height'))?.asNumber?.();
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || width * height > MAX_IMAGE_PIXELS) return null;
  return { ref, stream, width, height };
}

function pageLayers(pdf, page, counts, lib, checkJpxHeader) {
  const { PDFArray, PDFDict, PDFName, PDFRawStream, decodePDFRawStream } = lib;
  const name = PDFName.of;
  const { x, y, width, height } = page.getCropBox();
  if (x !== 0 || y !== 0 || width <= 0 || height <= 0 || page.getRotation().angle !== 0
      || page.node.has(name('UserUnit')) || page.node.Annots()?.size()) return null;
  const resources = page.node.Resources();
  const xobjects = resources?.lookupMaybe(name('XObject'), PDFDict);
  const fonts = resources?.lookupMaybe(name('Font'), PDFDict);
  if (xobjects?.entries().length !== 2
      || resources.keys().some(key => !['/XObject', '/Font', '/ProcSet'].includes(key.toString()))) return null;
  const contents = page.node.Contents();
  const stream = contents instanceof PDFArray && contents.size() === 1 ? contents.lookup(0) : contents;
  if (!(stream instanceof PDFRawStream) || stream.getContentsSize() > 32_000) return null;
  const content = new TextDecoder('ascii').decode(decodePDFRawStream(stream).decode());
  // Each image is painted once in the same, unrotated page-sized rectangle.
  const paint = /(?:^|\s)q\s+([\d.]+)\s+0\s+0\s+([\d.]+)\s+0\s+0\s+cm\s+(\/\w+)\s+Do\s+(\/\w+)\s+Do\s+Q\s*$/.exec(content);
  if (!paint || Number(paint[1]) !== width || Number(paint[2]) !== height || paint[3] === paint[4]
      || /(?:^|\s)(?:Do|BI)(?:\s|$)/.test(content.slice(0, paint.index))) return null;
  const layers = paint.slice(3).map(key => getLayer(pdf, xobjects.get(name(key.slice(1))), counts, lib));
  if (layers.some(layer => !layer)) return null;
  const [background, ink] = layers;
  if (background.stream.dict.has(name('SMask'))) return null;
  for (const layer of layers) {
    const { dict } = layer.stream;
    const color = dict.get(name('ColorSpace'));
    const colors = color === name('DeviceGray') ? 1 : color === name('DeviceRGB') ? 3 : 0;
    if (!colors || dict.get(name('Filter')) !== name('JPXDecode') || dict.get(name('BitsPerComponent'))?.asNumber?.() !== 8
        || dict.keys().some(key => !jpegKeys.has(key.toString()))
        || !checkJpxHeader(layer.stream.getContents(), layer.width, layer.height, colors)) return null;
    layer.colors = colors;
  }
  const mask = getLayer(pdf, ink.stream.dict.get(name('SMask')), counts, lib);
  if (!mask || mask.width !== ink.width || mask.height !== ink.height) return null;
  const { dict } = mask.stream;
  const decode = dict.lookupMaybe(name('Decode'), PDFArray);
  if (dict.get(name('ColorSpace')) !== name('DeviceGray') || dict.get(name('Filter')) !== name('JBIG2Decode')
      || dict.get(name('BitsPerComponent'))?.asNumber?.() !== 1 || dict.keys().some(key => !maskKeys.has(key.toString()))
      || decode?.size() !== 2 || decode.get(0)?.asNumber?.() !== 1 || decode.get(1)?.asNumber?.() !== 0) return null;
  mask.colors = 1;
  const hasText = !!fonts?.entries().length;
  const prefix = content.slice(0, paint.index).trim();
  const imageOnly = !hasText && (!prefix || /^q\s+BT\s+0\s+[\d.]+\s+Td\s+ET\s+Q\s+q\s+3\s+Tr\s+[\d.]+\s+0\s+0\s+[\d.]+\s+0\s+0\s+cm\s+Q$/.test(prefix));
  return { layers, mask, width, height, hasText, imageOnly };
}

function averagePixels(source, width, height) {
  const oldW = source.getWidth();
  const oldH = source.getHeight();
  const stride = source.getStride();
  const channels = source.getNumberOfComponents();
  const pixels = source.getPixels();
  const output = new Uint8ClampedArray(width * height * channels);
  const boundaries = Array.from({ length: width + 1 }, (_, x) => Math.round(x * oldW / width));
  for (let y = 0; y < height; y++) {
    const top = Math.round(y * oldH / height);
    const bottom = Math.round((y + 1) * oldH / height);
    for (let x = 0; x < width; x++) {
      const left = boundaries[x];
      const right = boundaries[x + 1];
      const area = (right - left) * (bottom - top);
      for (let channel = 0; channel < channels; channel++) {
        let sum = 0;
        for (let row = top; row < bottom; row++) {
          const start = row * stride + channel;
          for (let col = left; col < right; col++) sum += pixels[start + col * channels];
        }
        output[(y * width + x) * channels + channel] = sum / area;
      }
    }
  }
  return output;
}

function encodeMask(pixels, width, height, deflate) {
  const stride = Math.ceil(width / 8);
  const packed = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (pixels[y * width + x] >= 128) packed[y * stride + (x >> 3)] |= 128 >> (x & 7);
  }
  return deflate(packed);
}

function encodeLayer(doc, mupdf, layer, width, height, isMask, deflate) {
  const object = doc.newIndirect(layer.ref.objectNumber);
  const image = doc.loadImage(object);
  let source, resized;
  try {
    source = image.toPixmap();
    if (source.getAlpha() || source.getNumberOfComponents() !== layer.colors
        || source.getWidth() !== layer.width || source.getHeight() !== layer.height) return null;
    const pixels = averagePixels(source, width, height);
    if (isMask) return encodeMask(pixels, width, height, deflate);
    const colorspace = layer.colors === 1 ? mupdf.ColorSpace.DeviceGray : mupdf.ColorSpace.DeviceRGB;
    resized = new mupdf.Pixmap(colorspace, [0, 0, width, height], false);
    resized.getPixels().set(pixels);
    return resized.asJPEG(JPEG_QUALITY).slice();
  } finally { resized?.destroy(); source?.destroy(); image.destroy(); object.destroy(); }
}

function encodeIllustration(page, mupdf, color, width, height) {
  const space = color === 1 ? mupdf.ColorSpace.DeviceGray : mupdf.ColorSpace.DeviceRGB;
  const scale = CAPTION_DPI / 72;
  const original = page.toPixmap(mupdf.Matrix.scale(scale, scale), space, false, false);
  try {
    const w = original.getWidth(), h = original.getHeight();
    const edge = Math.max(1, Math.round(h * CAPTION_BAND_FRACTION));
    if (2 * edge >= h) return null;
    const low = page.toPixmap(mupdf.Matrix.scale(ILLUSTRATION_DPI / 72, ILLUSTRATION_DPI / 72), space, false, false);
    let base;
    try { base = { jpeg: low.asJPEG(34).slice(), w: low.getWidth(), h: low.getHeight(), height, y: 0 }; }
    finally { low.destroy(); }
    const edges = [[0, edge], [h - edge, h]].map(([start, end]) => {
      const rows = end - start;
      const clip = new mupdf.Pixmap(space, [0, 0, w, rows], false);
      try {
        const stride = original.getStride();
        // Wasm memory can grow while allocating the low resolution render.
        clip.getPixels().set(original.getPixels().subarray(start * stride, end * stride));
        return { jpeg: clip.asJPEG(47).slice(), w, h: rows,
          height: rows / h * height, y: (h - end) / h * height };
      } finally { clip.destroy(); }
    });
    const parts = [base, ...edges];
    return { parts, total: parts.reduce((sum, part) => sum + part.jpeg.length, 0), width };
  } finally { original.destroy(); }
}

function replaceIllustration(doc, page, { parts, width }, color) {
  const xobjects = doc.newDictionary();
  const commands = parts.map(({ jpeg, w, h, height, y }, i) => {
    const key = `ScanBand${i}`;
    const ref = doc.addRawStream(jpeg, {
      Type: doc.newName('XObject'), Subtype: doc.newName('Image'), Filter: doc.newName('DCTDecode'),
      Width: w, Height: h, BitsPerComponent: 8, ColorSpace: doc.newName(color === 1 ? 'DeviceGray' : 'DeviceRGB'),
    });
    xobjects.put(key, ref);
    return `q ${width} 0 0 ${height.toFixed(6)} 0 ${y.toFixed(6)} cm /${key} Do Q`;
  });
  page.put('Resources', { XObject: xobjects });
  page.put('Contents', doc.addStream(new TextEncoder().encode(commands.join('\n')), {}));
}

export function sameRasterTiles(a, b) {
  if (a.getWidth() !== b.getWidth() || a.getHeight() !== b.getHeight()) return false;
  const width = a.getWidth(), height = a.getHeight(), stride = a.getStride();
  const before = a.getPixels(), after = b.getPixels();
  for (let row = 0; row < 8; row++) for (let col = 0; col < 8; col++) {
    const x0 = Math.floor(col * width / 8) * 3, x1 = Math.floor((col + 1) * width / 8) * 3;
    const y0 = Math.floor(row * height / 8), y1 = Math.floor((row + 1) * height / 8);
    let delta = 0, count = 0;
    for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) {
      const offset = y * stride + x;
      delta += Math.abs(before[offset] - after[offset]);
      count++;
    }
    if (count && delta / count >= 20) return false;
  }
  return true;
}

function sameScanPages(original, result, mupdf) {
  const source = mupdf.Document.openDocument(original, 'application/pdf');
  const candidate = mupdf.Document.openDocument(result, 'application/pdf');
  try {
    const pages = source.countPages();
    if (candidate.countPages() !== pages) return false;
    const matrix = mupdf.Matrix.scale(60 / 72, 60 / 72);
    for (let i = 0; i < pages; i++) {
      const a = source.loadPage(i), b = candidate.loadPage(i);
      let textA, textB, rasterA, rasterB;
      try {
        const bounds = a.getBounds(), other = b.getBounds();
        if (bounds.some((point, j) => point !== other[j])
            || (bounds[2] - bounds[0]) * (bounds[3] - bounds[1]) > 1_500_000) return false;
        textA = a.toStructuredText('preserve-whitespace');
        textB = b.toStructuredText('preserve-whitespace');
        if (textA.asText() !== textB.asText()) return false;
        rasterA = a.toPixmap(matrix, mupdf.ColorSpace.DeviceRGB, false, true);
        rasterB = b.toPixmap(matrix, mupdf.ColorSpace.DeviceRGB, false, true);
        if (!sameRasterTiles(rasterA, rasterB)) return false;
      } finally { textA?.destroy(); textB?.destroy(); rasterA?.destroy(); rasterB?.destroy(); a.destroy(); b.destroy(); }
    }
    return true;
  } finally { source.destroy(); candidate.destroy(); }
}

export async function compressScanLayers(buffer, targetBytes, lib, countReferences, checkJpxHeader, loadMuPdf) {
  const { PDFDocument, PDFName } = lib;
  const pdf = await PDFDocument.load(buffer, { updateMetadata: false, parseSpeed: Infinity });
  if (pdf.isEncrypted || pdf.getPageCount() > 32 || pdf.getPageCount() === 0
      || ['AcroForm', 'Perms', 'OutputIntents', 'OCProperties'].some(key => pdf.catalog.has(PDFName.of(key)))) return null;
  const counts = countReferences(pdf);
  const pages = pdf.getPages().map(page => pageLayers(pdf, page, counts, lib, checkJpxHeader));
  if (pages.some(page => !page) || pages.filter(page => page.hasText).length * 2 < pages.length) return null;
  const seen = new Set(pages.flatMap(({ layers, mask }) => [...layers, mask].map(layer => layer.ref.tag)));
  if (seen.size !== pages.length * 3) return null;
  const tight = buffer.byteLength > targetBytes * 2;
  if (tight && !pages.some(page => page.imageOnly)) return null;
  const mupdf = await loadMuPdf();
  const doc = mupdf.Document.openDocument(buffer, 'application/pdf');
  let output, replaced = 0, savedBytes = 0;
  try {
    for (const [index, { layers, mask, width, height, imageOnly }] of pages.entries()) {
      if (tight && imageOnly) {
        const page = doc.loadPage(index);
        try {
          const color = layers[0].colors;
          const illustration = encodeIllustration(page, mupdf, color, width, height);
          const oldSize = [...layers, mask].reduce((sum, layer) => sum + layer.stream.getContentsSize(), 0);
          if (illustration && illustration.total < oldSize) {
            replaceIllustration(doc, doc.findPage(index), illustration, color);
            savedBytes += oldSize - illustration.total;
            replaced += layers.length;
            continue;
          }
        } finally { page.destroy(); }
      }
      for (const layer of [...layers, mask]) {
        const isMask = layer === mask;
        const dpi = isMask ? INK_DPI : tight && layer === layers[1] ? INK_COLOR_DPI : BACKGROUND_DPI;
        const scale = dpi / Math.min(layer.width * 72 / width, layer.height * 72 / height);
        if (scale >= 0.95) continue;
        const w = Math.max(1, Math.round(layer.width * scale)), h = Math.max(1, Math.round(layer.height * scale));
        if (w >= layer.width || h >= layer.height) continue;
        const bytes = encodeLayer(doc, mupdf, layer, w, h, isMask, pixels => pdf.context.flateStream(pixels).getContents());
        const originalSize = layer.stream.getContentsSize();
        if (!bytes || bytes.length >= originalSize) continue;
        const object = doc.newIndirect(layer.ref.objectNumber);
        try {
          object.writeRawStream(bytes);
          object.put('Width', w);
          object.put('Height', h);
          object.put('Filter', doc.newName(isMask ? 'FlateDecode' : 'DCTDecode'));
          object.delete('Decode');
          object.delete('DecodeParms');
        } finally { object.destroy(); }
        replaced++;
        savedBytes += originalSize - bytes.length;
      }
    }
    if (!replaced) return null;
    output = doc.saveToBuffer('garbage=compact,compress,objstms');
    if (output.asUint8Array().length > targetBytes) return null;
    const bytes = output.asUint8Array().slice();
    if (!sameScanPages(buffer, bytes, mupdf)) return null;
    return { buffer: bytes.buffer, replaced, savedBytes };
  } finally { output?.destroy(); doc.destroy(); }
}
