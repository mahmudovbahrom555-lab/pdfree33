// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// How tall a page's text lines are, in pixels of the render (2027-01-01). At
// Clean Scan's Standard 144 dpi a Chinese line under ~20 px loses its thin
// strokes in the 3×3 cleaning filters — a 1-px stroke is erased or two merge:
// Song 9 pt went from 1 to 62 OCR errors, Song 7 pt from 3 to 145, faint Hei
// 8 pt from 3 to 167; at 216 dpi 12, 47, 44. A scan with normal-size text
// (26 px lines) was fine at 144 (0 errors). So a page with small text is
// cleaned at 216 dpi, the rest as before.
//
// Rows holding dark, uncoloured ink (a red seal across the lines would join
// them into one) are counted; each run of such rows is a line; the median run
// is the line height. null when fewer than 5 lines are found (a photo, a
// tilted page) — nothing is decided from it.
export const CS_SMALL_LINE_PX = 20;

export function lineHeightPx(rgba, width, height) {
  const runs = [];
  let run = 0;
  for (let y = 0; y < height; y++) {
    let ink = 0, seen = 0;
    for (let x = 0; x < width; x += 2) {
      const i = (y * width + x) * 4;
      const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
      seen++;
      if (0.299 * r + 0.587 * g + 0.114 * b < 128 && Math.max(r, g, b) - Math.min(r, g, b) < 60) ink++;
    }
    if (ink > seen * 0.005) run++;
    else if (run) { if (run >= 4 && run <= 80) runs.push(run); run = 0; }
  }
  if (run >= 4 && run <= 80) runs.push(run);
  if (runs.length < 5) return null;
  runs.sort((a, b) => a - b);
  return runs[runs.length >> 1];
}
