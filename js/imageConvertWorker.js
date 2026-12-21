// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

const FORMATS = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

function fromPixels({ data, width, height }) {
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext('2d').putImageData(new ImageData(data, width, height), 0, 0);
  return canvas;
}

function assertDimensions(width, height, maxPixels) {
  if (!width || !height || width * height > maxPixels) throw new RangeError('image_dimensions_limit');
}

// The converter and Images → PDF share TIFF decoding and orientation. The
// canvas uses y-down pixel coordinates while the shared matrix works in
// the PDF's unit square with y pointing up.
function orientTiff(source, orientation, orientMatrix) {
  if (orientation < 2 || orientation > 8) return source;
  const { width, height } = source;
  const turned = orientation >= 5;
  const canvas = new OffscreenCanvas(turned ? height : width, turned ? width : height);
  const [a, b, c, d, e, f] = orientMatrix(orientation, canvas.width, canvas.height);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(a / width, -b / width, -c / height, d / height, c + e, canvas.height - d - f);
  ctx.drawImage(source, 0, 0);
  source.width = source.height = 1;
  return canvas;
}

async function* frames(file, maxPixels, progress) {
  if (file.type === 'image/tiff' || /\.tiff?$/i.test(file.name)) {
    if (!self.pdfreeTiffRaster) {
      importScripts('./vendor/pako_inflate.min.js', './vendor/UTIF.js', './tiffRaster.js');
    }
    const { pagesOf, tag, rgbaOf, orientMatrix } = self.pdfreeTiffRaster;
    const buffer = await file.arrayBuffer();
    const { pages, ifds } = pagesOf(buffer);
    if (!pages.length) throw new Error('Empty TIFF');
    for (const [index, page] of pages.entries()) {
      progress(index, pages.length);
      const width = tag(page, 256), height = tag(page, 257);
      assertDimensions(width, height, maxPixels);
      const rgba = await rgbaOf(buffer, page, ifds, true);
      const source = fromPixels({
        width, height, data: new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength),
      });
      yield orientTiff(source, tag(page, 274) ?? 1, orientMatrix);
    }
    return;
  }

  if (/^image\/hei[cf]$/i.test(file.type) || /\.hei[cf]$/i.test(file.name)) {
    const { decodeHeicPixels } = await import('./heicDecode.js');
    yield fromPixels(await decodeHeicPixels(file, maxPixels));
    return;
  }

  // The browser applies the source orientation once, including mirror
  // orientations. The new canvas encodes those pixels without source EXIF.
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  let canvas;
  try {
    assertDimensions(bitmap.width, bitmap.height, maxPixels);
    canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
  } finally { bitmap.close(); }
  yield canvas;
}

function fillWhite(canvas) {
  const ctx = canvas.getContext('2d');
  ctx.globalCompositeOperation = 'destination-over';
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
}

async function convertFrame(source, format, targetBytes, fitImageTarget, heartbeat) {
  const type = FORMATS[format];
  if (format === 'jpg') fillWhite(source);
  let raster = source;
  try {
    return await fitImageTarget({
      width: source.width, height: source.height, format, targetBytes,
      encode: async (width, height, quality) => {
        if (width !== raster.width || height !== raster.height) {
          if (raster !== source) raster.width = raster.height = 1;
          raster = new OffscreenCanvas(width, height);
          const ctx = raster.getContext('2d');
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(source, 0, 0, width, height);
        }
        const blob = await raster.convertToBlob({ type, quality });
        // Unsupported encoders can return PNG for a different requested MIME.
        if (blob.type !== type) throw new Error('image_encoder_unavailable');
        heartbeat();
        return blob;
      },
    });
  } finally {
    if (raster !== source) raster.width = raster.height = 1;
  }
}

self.onmessage = async ({ data: { files, format, maxPixels, targetBytes } }) => {
  if (typeof OffscreenCanvas !== 'function' || typeof OffscreenCanvas.prototype.convertToBlob !== 'function') {
    self.postMessage({ type: 'error', code: 'browser' });
    return;
  }
  const { fitImageTarget } = await import('./imageConvertTarget.js');
  const results = [];
  for (const [fileIndex, file] of files.entries()) {
    let index = 0, count = 1;
    const heartbeat = () => self.postMessage({ type: 'progress', fileIndex, index, count });
    const progress = (page, pageCount) => { index = page; count = pageCount; heartbeat(); };
    const images = [];
    progress(0, 1);
    try {
      for await (const canvas of frames(file, maxPixels, progress)) {
        try {
          images.push(await convertFrame(canvas, format, targetBytes, fitImageTarget, heartbeat));
        } finally {
          canvas.width = canvas.height = 1;
        }
      }
      results.push({ images });
    } catch (error) {
      if (error.message === 'image_encoder_unavailable') {
        self.postMessage({ type: 'error', code: 'encoder' });
        return;
      }
      results.push({ code: error?.message === 'image_dimensions_limit' ? 'pixels' : 'decode' });
    }
  }
  self.postMessage({ type: 'done', results });
};
