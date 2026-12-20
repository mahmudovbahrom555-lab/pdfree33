// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// ============================================================
//  heicDecode.js — client-side HEIC/HEIF → JPEG conversion
//
//  iPhone's default photo format (HEIC, standard since iOS 11) isn't
//  something createImageBitmap()/<img> can decode in any browser except
//  Safari — jpg2pdfUI.js's previews and js/worker.js's handleJpg2Pdf()
//  both silently fail on it otherwise. This module decodes HEIC/HEIF to
//  a JPEG Blob entirely in the browser via a vendored libheif WASM build
//  (js/vendor/libheif-bundle.mjs, LGPL-3.0 — see js/vendor/SOURCE.txt),
//  loaded lazily so the ~1.46MB WASM payload never touches users who
//  don't select a HEIC file.
//
//  Images → PDF converts HEIC before handing data to the shared PDF
//  worker. The Image Converter's worker uses the decoded pixels directly
//  so a PNG or WebP export avoids an intermediate lossy encode.
//
//  libheif's image.display() bakes in any irot/imir orientation
//  transform stored in the HEIC container during decode, so the output
//  JPEG is already correctly oriented — unlike JPEG, HEIC inputs need
//  no separate EXIF-angle handling (jpg2pdfUI.js's _readExifAngle()
//  already returns 0 for non-JPEG files, so this falls out for free).
// ============================================================

let _libheifPromise = null;

function _loadLibheif() {
  if (!_libheifPromise) {
    _libheifPromise = import('./vendor/libheif-bundle.mjs').then(m => (m.default ? m.default() : m));
  }
  return _libheifPromise;
}

/**
 * Проверяет, является ли файл HEIC/HEIF.
 * MIME-тип часто пустой на не-Apple платформах — расширение обязательно
 * проверяем отдельно, как и в isFileAccepted() (js/utils.js).
 * @param {File} file
 * @returns {boolean}
 */
export function isHeicFile(file) {
  const type = (file.type || '').toLowerCase();
  const name = (file.name || '').toLowerCase();
  return type === 'image/heic' || type === 'image/heif' ||
         name.endsWith('.heic') || name.endsWith('.heif');
}

// File → Promise<Blob|null>. Cached so a HEIC file decoded once for the
// thumbnail preview (jpg2pdfUI.js) isn't decoded a second time for the
// actual PDF conversion (processor.js) — same WASM cost paid only once.
const _decodeCache = new WeakMap();

/**
 * Декодирует HEIC/HEIF файл в JPEG Blob. Возвращает null при ошибке
 * (повреждённый файл, неподдерживаемый вариант кодека и т.д.) —
 * вызывающий код должен обработать null как "пропустить это изображение",
 * не бросая исключение на весь батч.
 * @param {File} file
 * @param {number} quality  JPEG quality 0–1
 * @returns {Promise<Blob|null>}
 */
export function decodeHeicToJpegBlob(file, quality = 0.92) {
  if (_decodeCache.has(file)) return _decodeCache.get(file);
  const p = _decode(file, quality);
  _decodeCache.set(file, p);
  return p;
}

// Decode once into oriented pixels so callers choosing PNG or WebP do not
// have to put the source through a lossy intermediate JPEG.
export async function decodeHeicPixels(file, maxPixels = Infinity, readExif = false) {
  const libheif = await _loadLibheif();
  const decoder = new libheif.HeifDecoder();
  let images = [];
  try {
    images = decoder.decode(await file.arrayBuffer()) || [];
    const [image] = images;
    if (!image) throw new Error('HEIC decode failed');
    const width = image.get_width(), height = image.get_height();
    if (!width || !height) throw new Error('HEIC dimensions missing');
    if (width * height > maxPixels) throw new RangeError('image_dimensions_limit');
    const pixels = { data: new Uint8ClampedArray(width * height * 4), width, height };
    await new Promise((resolve, reject) => {
      image.display(pixels, result => result ? resolve() : reject(new Error('HEIC decode failed')));
    });
    if (readExif) pixels.exif = _readHeicExif(libheif, image.handle);
    return pixels;
  } finally {
    for (const image of images) image.free();
    // The bundled binding exposes the context handle but no decoder destructor.
    if (decoder.decoder) libheif.heif_context_free(decoder.decoder);
  }
}

// The bundled WASM exposes libheif's C metadata accessors. Its wasm32 ABI
// writes the returned heif_error struct into the caller's 12-byte buffer.
function _readHeicExif(lib, handle) {
  // The high-level decoder hands back an Embind object. The raw C accessor
  // needs its address. If the binding changes, density is optional.
  const address = typeof handle === 'number' ? handle : handle?.$$?.ptr;
  if (!address) return null;
  const scratch = lib._malloc(24);
  if (!scratch) return null;
  const idPointer = scratch + 8, errorPointer = scratch + 12;
  let payload = 0;
  try {
    lib.HEAPU8.set([69, 120, 105, 102, 0], scratch); // "Exif"
    const count = lib.heif_image_handle_get_list_of_metadata_block_IDs(address, scratch, idPointer, 1);
    if (!count) return null;
    const id = new DataView(lib.HEAPU8.buffer).getUint32(idPointer, true);
    const size = lib.heif_image_handle_get_metadata_size(address, id);
    if (size < 12 || size > 1024 * 1024) return null;
    payload = lib._malloc(size);
    if (!payload) return null;
    lib.heif_image_handle_get_metadata(errorPointer, address, id, payload);
    const heap = new DataView(lib.HEAPU8.buffer);
    if (heap.getInt32(errorPointer, true) !== 0) return null;
    const start = 4 + heap.getUint32(payload);
    if (start + 8 > size) return null;
    return new DataView(lib.HEAPU8.slice(payload + start, payload + size).buffer);
  } catch { return null; }
  finally {
    if (payload) lib._free(payload);
    lib._free(scratch);
  }
}

async function _decode(file, quality) {
  try {
    const { data, width, height } = await decodeHeicPixels(file);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d').putImageData(new ImageData(data, width, height), 0, 0);
    return await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
  } catch {
    return null;
  }
}
