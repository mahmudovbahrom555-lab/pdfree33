// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// Shared by the canvas preview and classic export workers. Layout coordinates
// are in the visible page's PDF space (origin at bottom left, y up).
(() => {
  const EDGE = 4;
  const MEASURE_SIZE = 100;
  const TEXT_FONT = `bold ${MEASURE_SIZE}px Arial, sans-serif`;

  function canvasTextMeasure(ctx) {
    ctx.font = TEXT_FONT;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.direction = 'ltr';
    return text => {
      const metrics = ctx.measureText(text);
      // Round outward to include antialiasing in the raster export.
      const {
        actualBoundingBoxLeft = metrics.width / 2, actualBoundingBoxRight = metrics.width / 2,
        actualBoundingBoxAscent = MEASURE_SIZE, actualBoundingBoxDescent = MEASURE_SIZE / 3,
      } = metrics;
      return {
        left: Math.floor(-actualBoundingBoxLeft - 2) / MEASURE_SIZE,
        right: Math.ceil(actualBoundingBoxRight + 2) / MEASURE_SIZE,
        bottom: Math.floor(-actualBoundingBoxDescent - 2) / MEASURE_SIZE,
        top: Math.ceil(actualBoundingBoxAscent + 2) / MEASURE_SIZE,
        width: metrics.width / MEASURE_SIZE,
      };
    };
  }

  function readBox(read) {
    try {
      const { x, y, width, height } = read();
      const right = x + width, top = y + height;
      if ([x, y, right, top].every(Number.isFinite) && width && height) {
        return [Math.min(x, right), Math.min(y, top), Math.max(x, right), Math.max(y, top)];
      }
    } catch { /* malformed box */ }
    return null;
  }

  function visiblePage(page) {
    const media = readBox(() => page.getMediaBox()) || [0, 0, 612, 792];
    const crop = readBox(() => page.getCropBox()) || media;
    // This matches PDF.js's page.view for valid and disjoint boxes.
    const intersection = [
      Math.max(media[0], crop[0]), Math.max(media[1], crop[1]),
      Math.min(media[2], crop[2]), Math.min(media[3], crop[3]),
    ];
    const [left, bottom, right, top] = intersection[2] > intersection[0] && intersection[3] > intersection[1]
      ? intersection : media;
    let turn = 0;
    try { turn = ((page.getRotation().angle % 360) + 360) % 360; } catch { /* no usable /Rotate */ }
    if (turn % 90) turn = 0;
    const side = turn === 90 || turn === 270;
    const at = turn === 90  ? (x, y) => [right - y, bottom + x]
             : turn === 180 ? (x, y) => [right - x, top - y]
             : turn === 270 ? (x, y) => [left + y, top - x]
             : (x, y) => [left + x, bottom + y];
    return { width: side ? top - bottom : right - left, height: side ? right - left : top - bottom, turn, at };
  }

  // The bounds are relative to the desired anchor and already rotated into
  // page axes. Scale to fit, then clamp a single anchor or place whole tiles.
  function place(width, height, position, bounds, top, bottom, tileSpacing) {
    const margin = Math.min(EDGE, width / 4, height / 4);
    const w = bounds.right - bounds.left, h = bounds.top - bounds.bottom;
    const scale = Math.min(1, (width - 2 * margin) / w, (height - 2 * margin) / h);
    const loX = margin - bounds.left * scale, hiX = width - margin - bounds.right * scale;
    const loY = margin - bounds.bottom * scale, hiY = height - margin - bounds.top * scale;
    const clamp = (n, lo, hi) => Math.max(lo, Math.min(n, hi));
    const midX = (loX + hiX) / 2, midY = (loY + hiY) / 2;

    if (position !== 'tile') {
      const y = position === 'top' ? top : position === 'bottom' ? bottom : height / 2;
      return { scale, anchors: [{ x: clamp(width / 2, loX, hiX), y: clamp(y, loY, hiY) }] };
    }

    const [tileGapX, tileGapY] = tileSpacing(w * scale, h * scale);
    const gapX = Math.max(tileGapX, width / 32);
    const gapY = Math.max(tileGapY, height / 32);
    const rows = 1 + Math.floor(Math.max(0, hiY - loY) / gapY);
    const cols = 1 + Math.floor(Math.max(0, hiX - loX) / gapX);
    const anchors = [];
    for (let row = 0; row < rows; row++) {
      const count = Math.max(1, cols - row % 2);
      const y = midY + (row - (rows - 1) / 2) * gapY;
      for (let col = 0; col < count; col++) {
        anchors.push({ x: midX + (col - (count - 1) / 2) * gapX, y });
      }
    }
    return { scale, anchors };
  }

  function textLayout({ width, height, text, fontSize, position, rotation, measure }) {
    const isTile = position === 'tile';
    const auto = isTile || position === 'center' ? -25 : 0;
    const deg = rotation == null || rotation === 'auto' ? auto : Number(rotation);
    const angle = deg * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle);
    const offset = (x, y) => [x * cos - y * sin, x * sin + y * cos];
    const { maxLineWidth, wrapWatermark, lineBaselines } = globalThis.pdfreeWatermarkWrap;
    const widths = str => measure(str).width;
    const { lines, size } = isTile
      ? { lines: [text], size: fontSize * 0.7 }
      : wrapWatermark(text, widths, fontSize, maxLineWidth(width, height, deg));
    const baselines = lineBaselines(lines.length, size, position);

    const bounds = { left: Infinity, right: -Infinity, bottom: Infinity, top: -Infinity };
    const layoutLines = lines.map((text, i) => {
      const ink = measure(text);
      const baseline = baselines[i];
      for (const x of [ink.left, ink.right]) {
        for (const y of [ink.bottom, ink.top]) {
          const [rx, ry] = offset(x * size, baseline + y * size);
          bounds.left = Math.min(bounds.left, rx);
          bounds.right = Math.max(bounds.right, rx);
          bounds.bottom = Math.min(bounds.bottom, ry);
          bounds.top = Math.max(bounds.top, ry);
        }
      }
      return { text, ink, baseline };
    });

    const { scale, anchors } = place(width, height, position, bounds, height - 50, 30,
      (w, h) => [Math.max(width / 2.5, w + 12), Math.max(120, h + 12)]);
    return { anchors, angle, deg, offset, size: size * scale,
      lines: layoutLines.map(line => ({ ...line, baseline: line.baseline * scale })) };
  }

  function imageLayout({ width, height, size, aspect, position }) {
    const w = width * size, h = w * aspect;
    const { scale, anchors } = place(width, height, position,
      { left: -w / 2, right: w / 2, bottom: -h / 2, top: h / 2 },
      height - h / 2 - 40, h / 2 + 40, (w, h) => [w * 1.6, h * 1.6]);
    return anchors.map(({ x, y }) => ({
      x: x - w * scale / 2, y: y - h * scale / 2, width: w * scale, height: h * scale,
    }));
  }

  globalThis.pdfreeWatermarkGeometry = { canvasTextMeasure, visiblePage, textLayout, imageLayout, MEASURE_SIZE };
})();
