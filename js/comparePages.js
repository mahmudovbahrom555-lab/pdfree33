// SPDX-License-Identifier: AGPL-3.0-only

// Align ordered page signatures. A replacement costs one step, as does an
// insertion or deletion. Prefer a match on a tie and keep unmatched pages
// paired where there is no evidence of a shift.
export function alignPages(left, right) {
  const rows = left.length;
  const cols = right.length;
  // Bound workspace for very large PDFs.
  if ((rows + 1) * (cols + 1) > 4_000_000) {
    return Array.from({ length: Math.max(rows, cols) }, (_, i) =>
      [i < rows ? i + 1 : null, i < cols ? i + 1 : null]);
  }
  // Exact matches break edit-cost ties across the entire remaining sequence.
  const editCost = Math.min(rows, cols) + 1;
  const scores = Array.from({ length: rows + 1 }, () => new Int32Array(cols + 1));
  const matches = (i, j) => left[i] != null && left[i] === right[j];
  const pairCost = (i, j) => matches(i, j) ? -1 : editCost;
  for (let i = rows; i >= 0; i--) scores[i][cols] = (rows - i) * editCost;
  for (let j = cols; j >= 0; j--) scores[rows][j] = (cols - j) * editCost;
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = cols - 1; j >= 0; j--) {
      scores[i][j] = Math.min(
        scores[i + 1][j + 1] + pairCost(i, j),
        scores[i + 1][j] + editCost,
        scores[i][j + 1] + editCost,
      );
    }
  }
  const pairs = [];
  let i = 0;
  let j = 0;
  while (i < rows || j < cols) {
    const score = scores[i][j];
    if (i < rows && j < cols && score === scores[i + 1][j + 1] + pairCost(i, j)) {
      pairs.push([++i, ++j]);
    } else if (i < rows && score === scores[i + 1][j] + editCost) {
      pairs.push([++i, null]);
    } else {
      pairs.push([null, ++j]);
    }
  }
  return pairs;
}
