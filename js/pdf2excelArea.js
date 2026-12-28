// SPDX-License-Identifier: AGPL-3.0-only

// The rectangle on screen is stored as fractions of the displayed page.
// Convert its opposite corners back to PDF user space, including /Rotate
// and the CropBox origin, before passing it to the table parser.
export function excelAreaBounds(viewport, [left, top, right, bottom]) {
  const [x0, y0] = viewport.convertToPdfPoint(left * viewport.width, top * viewport.height);
  const [x1, y1] = viewport.convertToPdfPoint(right * viewport.width, bottom * viewport.height);
  return [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
}

// Keep complete text runs. A selection through a run must not export its
// unselected text. TextItem.width is an advance along the text's baseline.
export function excelAreaContainsText(bounds, item, style) {
  const [a, b, c, d, x, y] = item.transform;
  const advance = Math.hypot(a, b);
  const [dx, dy] = advance ? [a / advance * item.width, b / advance * item.width] : [0, 0];
  const ascent = style?.ascent ?? 0.8;
  const descent = style?.descent ?? -0.2;
  const [left, bottom, right, top] = bounds;
  const slack = 0.2; // PDF units, for rounding at a drawn edge
  return [ascent, descent].every(v =>
    [0, 1].every(u => {
      const px = x + u * dx + v * c, py = y + u * dy + v * d;
      return px >= left - slack && px <= right + slack && py >= bottom - slack && py <= top + slack;
    })
  );
}
