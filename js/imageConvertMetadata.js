// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

import { exifIfdEntries } from './exifAngle.js';

const INCH_IN_METRES = 0.0254;
const DPI_MAX = 65535; // JPEG stores integer densities in two bytes.
const PNG_MAGIC = [137, 80, 78, 71, 13, 10, 26, 10];
const JFIF_ID = [74, 70, 73, 70, 0];
const EXIF_ID = [69, 120, 105, 102, 0, 0];

function matches(bytes, offset, signature) {
  return signature.every((byte, i) => bytes[offset + i] === byte);
}

function readFourCC(view, offset) {
  return String.fromCharCode(...new Uint8Array(view.buffer, view.byteOffset + offset, 4));
}

async function read(file, start, length) {
  return new DataView(await file.slice(start, start + length).arrayBuffer());
}

function density(x, y, factor, transpose = false) {
  if (!(x > 0) || !(y > 0) || !Number.isFinite(x + y)) return null;
  return transpose ? [y * factor, x * factor] : [x * factor, y * factor];
}

export function tiffDensity(x, y, unit, orientation) {
  if (unit !== 2 && unit !== 3) return null;
  return density(x, y, unit === 2 ? 1 : 2.54, orientation >= 5 && orientation <= 8);
}

export function readExifDensity(view, start = 0) {
  let x, y, unit = 2, orientation;
  try {
    const order = view.getUint16(start);
    if (order !== 0x4949 && order !== 0x4d4d) return {};
    if (view.getUint16(start + 2, order === 0x4949) !== 42) return {};
    for (const { tag, offset, little } of exifIfdEntries(view, start)) {
      const type = view.getUint16(offset + 2, little);
      const count = view.getUint32(offset + 4, little);
      const value = offset + 8;
      if (count !== 1) continue;
      if (tag === 0x0112 && type === 3) orientation = view.getUint16(value, little);
      if (tag === 0x0128 && type === 3) unit = view.getUint16(value, little);
      if ((tag === 0x011a || tag === 0x011b) && type === 5) {
        const n = start + view.getUint32(value, little);
        const v = view.getUint32(n, little) / view.getUint32(n + 4, little);
        if (tag === 0x011a) x = v;
        else y = v;
      }
    }
  } catch { return {}; }
  return { x, y, unit, orientation };
}

// Only segment headers are inspected. The actual JPEG pixels start after SOS.
async function* jpegSegments(file) {
  if (file.size < 2 || (await read(file, 0, 2)).getUint16(0) !== 0xffd8) return;
  for (let offset = 2; offset + 4 <= file.size;) {
    const header = await read(file, offset, 4);
    if (header.getUint8(0) !== 0xff) return;
    const marker = header.getUint8(1);
    if (marker === 0xda || marker === 0xd9) return;
    if (marker === 0xff) { offset++; continue; }
    const length = header.getUint16(2);
    const end = offset + 2 + length;
    if (length < 2 || end > file.size) return;
    yield { marker, offset, end, payload: offset + 4 };
    offset = end;
  }
}

async function jpegDimensions(file) {
  for await (const { marker, payload, end } of jpegSegments(file)) {
    // Start Of Frame carries sample precision, height and width. The DHT,
    // JPG and DAC markers in the same range are not frame headers.
    if (marker < 0xc0 || marker > 0xcf || [0xc4, 0xc8, 0xcc].includes(marker)) continue;
    if (end - payload < 5) return null;
    const frame = await read(file, payload, 5);
    return [frame.getUint16(3), frame.getUint16(1)];
  }
  return null;
}

export async function readRasterDimensions(file) {
  const header = await read(file, 0, 30);
  const bytes = new Uint8Array(header.buffer);
  if (matches(bytes, 0, [0xff, 0xd8])) return jpegDimensions(file);
  if (bytes.length >= 24 && matches(bytes, 0, PNG_MAGIC) && readFourCC(header, 12) === 'IHDR') {
    return [header.getUint32(16), header.getUint32(20)];
  }
  if (bytes.length < 30 || readFourCC(header, 0) !== 'RIFF' || readFourCC(header, 8) !== 'WEBP') return null;
  const chunk = readFourCC(header, 12);
  if (chunk === 'VP8X') {
    const uint24 = offset => bytes[offset] + (bytes[offset + 1] << 8) + (bytes[offset + 2] << 16);
    return [1 + uint24(24), 1 + uint24(27)];
  }
  if (chunk === 'VP8L' && bytes[20] === 0x2f) {
    const fields = header.getUint32(21, true);
    return [1 + (fields & 0x3fff), 1 + ((fields >>> 14) & 0x3fff)];
  }
  if (chunk === 'VP8 ' && matches(bytes, 23, [0x9d, 0x01, 0x2a])) {
    return [header.getUint16(26, true) & 0x3fff, header.getUint16(28, true) & 0x3fff];
  }
  return null;
}

async function jpegDpi(file) {
  let jfif = null, exif = {};
  for await (const { marker, payload, end } of jpegSegments(file)) {
    if (marker === 0xe0 && end - payload >= 14) {
      const info = await read(file, payload, 12);
      if (!matches(new Uint8Array(info.buffer), 0, JFIF_ID)) continue;
      const unit = info.getUint8(7);
      if (unit === 1 || unit === 2) jfif = density(info.getUint16(8), info.getUint16(10), unit === 1 ? 1 : 2.54);
    }
    if (marker === 0xe1 && end - payload >= 14) {
      const info = await read(file, payload, end - payload);
      if (matches(new Uint8Array(info.buffer), 0, EXIF_ID)) exif = readExifDensity(info, 6);
    }
  }
  const { x, y, unit, orientation } = exif;
  return tiffDensity(x, y, unit, orientation) ??
    (orientation >= 5 && orientation <= 8 && jfif ? [jfif[1], jfif[0]] : jfif);
}

async function* pngChunks(file) {
  for (let offset = 8; offset + 12 <= file.size;) {
    const header = await read(file, offset, 8);
    const length = header.getUint32(0);
    const type = readFourCC(header, 4);
    const end = offset + length + 12;
    if (end > file.size || type === 'IEND') return;
    yield { offset, end, length, type };
    offset = end;
  }
}

async function pngDpi(file) {
  let ppm, exif = {};
  for await (const { offset, length, type } of pngChunks(file)) {
    if (type === 'pHYs' && length === 9) {
      const info = await read(file, offset + 8, 9);
      if (info.getUint8(8) === 1) ppm = [info.getUint32(0), info.getUint32(4)];
    }
    if (type === 'eXIf' && length >= 8 && length <= 1024 * 1024) {
      exif = readExifDensity(await read(file, offset + 8, length));
    }
  }
  const { x, y, unit, orientation } = exif;
  if (ppm) return density(...ppm, INCH_IN_METRES, orientation >= 5 && orientation <= 8);
  return tiffDensity(x, y, unit, orientation);
}

async function webpDpi(file) {
  for (let offset = 12; offset + 8 <= file.size;) {
    const header = await read(file, offset, 8);
    const length = header.getUint32(4, true);
    const end = offset + 8 + length;
    if (end > file.size) return null;
    if (readFourCC(header, 0) === 'EXIF' && length >= 8 && length <= 1024 * 1024) {
      const info = await read(file, offset + 8, length);
      const exif = readExifDensity(info, matches(new Uint8Array(info.buffer), 0, EXIF_ID) ? 6 : 0);
      return tiffDensity(exif.x, exif.y, exif.unit, exif.orientation);
    }
    offset = end + (length & 1);
  }
  return null;
}

export async function readImageDpi(file) {
  const header = await read(file, 0, 12);
  const bytes = new Uint8Array(header.buffer);
  if (matches(bytes, 0, [0xff, 0xd8])) return jpegDpi(file);
  if (matches(bytes, 0, PNG_MAGIC)) return pngDpi(file);
  if (bytes.length >= 12 && readFourCC(header, 0) === 'RIFF' && readFourCC(header, 8) === 'WEBP') return webpDpi(file);
  return null;
}

async function writeJfif(file, dpi) {
  const newSegment = new Uint8Array([0xff, 0xe0, 0, 16, ...JFIF_ID, 1, 1, 1, 0, 0, 0, 0, 0, 0]);
  const info = new DataView(newSegment.buffer);
  info.setUint16(12, Math.max(1, Math.min(DPI_MAX, Math.round(dpi[0]))));
  info.setUint16(14, Math.max(1, Math.min(DPI_MAX, Math.round(dpi[1]))));
  for await (const { marker, offset, end, payload } of jpegSegments(file)) {
    if (marker !== 0xe0 || end - payload < 14) continue;
    const id = new Uint8Array((await read(file, payload, 5)).buffer);
    if (!matches(id, 0, JFIF_ID)) continue;
    // Retain the existing JFIF version and any JFIF thumbnail.
    return new Blob([file.slice(0, offset + 11), newSegment.subarray(11, 16), file.slice(offset + 16)], { type: file.type });
  }
  return new Blob([file.slice(0, 2), newSegment, file.slice(2)], { type: file.type });
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function writePngDensity(file, dpi) {
  const chunk = new Uint8Array(21);
  const info = new DataView(chunk.buffer);
  info.setUint32(0, 9);
  chunk.set([112, 72, 89, 115], 4); // pHYs
  const pixelsPerMetre = value => Math.max(1, Math.min(0xffffffff, Math.round(value / INCH_IN_METRES)));
  info.setUint32(8, pixelsPerMetre(dpi[0]));
  info.setUint32(12, pixelsPerMetre(dpi[1]));
  info.setUint8(16, 1); // metre
  info.setUint32(17, crc32(chunk.subarray(4, 17)));
  let afterHeader = 8;
  for await (const { offset, end, type } of pngChunks(file)) {
    if (type === 'IHDR') afterHeader = end;
    if (type === 'IDAT') break;
    if (type === 'pHYs') return new Blob([file.slice(0, offset), chunk, file.slice(end)], { type: file.type });
  }
  return new Blob([file.slice(0, afterHeader), chunk, file.slice(afterHeader)], { type: file.type });
}

export async function writeImageDpi(file, dpi) {
  if (!dpi) return file;
  if (file.type === 'image/jpeg') return writeJfif(file, dpi);
  if (file.type === 'image/png') return writePngDensity(file, dpi);
  return file;
}
