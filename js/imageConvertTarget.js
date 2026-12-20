// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

const MAX_QUALITY = 0.9;
const MIN_QUALITY = 0.4;
const MIN_LONG_SIDE = 320;
const MAX_RESIZES = 7;

// encode returns the finished file, with any requested metadata already written.
export async function fitImageTarget({ width, height, format, targetBytes, canResize = true, encode }) {
  let smallest;
  const longSide = Math.max(width, height);
  const floor = canResize ? Math.min(longSide, MIN_LONG_SIDE) : longSide;
  const lossy = format !== 'png';
  let side = longSide;
  for (let step = 0; ; step++) {
    const w = Math.max(1, Math.round(width * side / longSide));
    const h = Math.max(1, Math.round(height * side / longSide));
    const attempt = async quality => {
      const blob = await encode(w, h, quality);
      if (!smallest || blob.size < smallest.size) smallest = { size: blob.size, width: w, height: h };
      return blob;
    };

    const highest = await attempt(MAX_QUALITY);
    if (!targetBytes || highest.size <= targetBytes) return { blob: highest };

    const lowest = lossy ? await attempt(MIN_QUALITY) : highest;
    if (lowest.size <= targetBytes) {
      let low = MIN_QUALITY, high = MAX_QUALITY, best = lowest;
      for (let n = 0; n < 6; n++) {
        const quality = (low + high) / 2;
        const blob = await attempt(quality);
        if (blob.size <= targetBytes) { low = quality; best = blob; }
        else high = quality;
      }
      return { blob: best };
    }

    if (side <= floor) return { code: 'target', ...smallest };
    // Guess the next dimensions from the byte ratio. Always evaluate the
    // floor before reporting an unreachable limit.
    const ratio = Math.max(0.5, Math.min(0.9, Math.sqrt(targetBytes / lowest.size) * 0.98));
    side = step + 1 >= MAX_RESIZES ? floor : Math.max(floor, Math.floor(side * ratio));
  }
}
