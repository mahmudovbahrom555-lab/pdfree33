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

const MAX_REFINEMENT_GAP = 50;
const MIN_TEXT_SIMILARITY = 0.5;

// Keep exact matches as anchors. A gap with edits and extra pages can have
// several equally cheap alignments; use text to choose which pages to pair.
export async function refinePageAlignment(pairs, left, right, readLeftText, readRightText) {
  if (!left.length || !right.length) return;
  let start = 0;
  for (let end = 0; end <= pairs.length; end++) {
    const pair = pairs[end];
    if (pair) {
      const [l, r] = pair;
      if (l === null || r === null || left[l - 1] == null || left[l - 1] !== right[r - 1]) continue;
    }

    const length = end - start;
    if (length > 1 && length <= MAX_REFINEMENT_GAP) {
      const gap = pairs.slice(start, end);
      const leftPages = gap.map(([page]) => page).filter(page => page !== null);
      const rightPages = gap.map(([, page]) => page).filter(page => page !== null);
      if (leftPages.length && rightPages.length && leftPages.length !== rightPages.length) {
        const [leftProfiles, rightProfiles] = await Promise.all([
          _readProfiles(leftPages, readLeftText),
          _readProfiles(rightPages, readRightText),
        ]);
        const refined = _pairEditedPages(leftProfiles, rightProfiles);
        pairs.splice(start, length, ...refined);
      }
    }
    start = end + 1;
  }
}

async function _readProfiles(pages, readText) {
  const profiles = [];
  for (const page of pages) {
    const text = (await readText(page)).toLowerCase();
    const grams = new Map();
    for (let i = 0; i + 3 <= text.length; i++) {
      const gram = text.slice(i, i + 3);
      grams.set(gram, (grams.get(gram) || 0) + 1);
    }
    profiles.push({ page, grams, size: Math.max(0, text.length - 2) });
  }
  return profiles;
}

function _textSimilarity(a, b) {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const [gram, count] of a.grams) {
    shared += Math.min(count, b.grams.get(gram) || 0);
  }
  const similarity = (2 * shared) / (a.size + b.size);
  return similarity >= MIN_TEXT_SIMILARITY ? similarity : 0;
}

function _pairEditedPages(left, right) {
  const shorterIsLeft = left.length < right.length;
  const shorter = shorterIsLeft ? left : right;
  const longer = shorterIsLeft ? right : left;
  const scores = Array.from({ length: shorter.length + 1 }, () => new Float64Array(longer.length + 1));
  const takePair = Array.from({ length: shorter.length }, () => new Uint8Array(longer.length));

  // Pair every page on the shorter side in order. On a tie, keep the
  // earliest pair so a gap without reliable text stays in page order.
  for (let i = shorter.length - 1; i >= 0; i--) {
    const last = longer.length - (shorter.length - i);
    // A reachable pair has consumed at least i pages on the longer side.
    for (let j = last; j >= i; j--) {
      const pair = _textSimilarity(shorter[i], longer[j]) + scores[i + 1][j + 1];
      const skip = j === last ? -Infinity : scores[i][j + 1];
      if (pair >= skip) {
        scores[i][j] = pair;
        takePair[i][j] = 1;
      } else {
        scores[i][j] = skip;
      }
    }
  }

  let i = 0;
  return longer.map(({ page }, j) => {
    const pairedPage = takePair[i]?.[j] ? shorter[i++].page : null;
    return shorterIsLeft ? [pairedPage, page] : [page, pairedPage];
  });
}
