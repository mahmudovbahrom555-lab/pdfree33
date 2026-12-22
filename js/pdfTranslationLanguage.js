// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 PDFree Contributors

const MAX_SAMPLE_LENGTH = 900;
const MAX_SAMPLES = 5;
const MIN_CONFIDENCE = .8;
const MIN_SCORE_GAP = .2;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
const LETTER = /\p{L}/gu;

function samplePage(blocks) {
  let sample = '';
  for (const block of blocks) {
    const text = block.type === 'table'
      ? block.rows.map(row => row.map(cell => cell.text).join(' ')).join(' ')
      : block.text;
    sample = (sample + ' ' + text).slice(0, MAX_SAMPLE_LENGTH);
    if (sample.length >= MAX_SAMPLE_LENGTH) break;
  }
  // CJK text carries more information per character than space-delimited text.
  const enoughText = (sample.match(CJK)?.length ?? 0) >= 12
    || (sample.match(LETTER)?.length ?? 0) >= 30;
  return enoughText ? sample.trim() : '';
}

function translationLanguage(tag) {
  const lower = tag.toLowerCase();
  if (/^zh(?:-hant|-tw|-hk|-mo)(?:-|$)/.test(lower)) return 'zh-Hant';
  return lower.split('-')[0];
}

function confidentLanguage(results) {
  const scores = new Map();
  for (const { detectedLanguage, confidence } of results) {
    const language = translationLanguage(detectedLanguage);
    scores.set(language, Math.max(scores.get(language) ?? 0, confidence));
  }
  const [first, second] = [...scores.entries()].sort((a, b) => b[1] - a[1]);
  if (!first || first[0] === 'und' || first[1] < MIN_CONFIDENCE
      || first[1] - (second?.[1] ?? 0) < MIN_SCORE_GAP) return '';
  return first[0];
}

export async function detectDocumentLanguage(pages, getDetector) {
  const candidates = pages.map(samplePage).filter(Boolean);
  if (!candidates.length) return '';
  const detector = await getDetector();
  if (!detector) return '';

  const count = Math.min(candidates.length, MAX_SAMPLES);
  let detected = '';
  for (let i = 0; i < count; i++) {
    const index = count > 1 ? Math.round(i * (candidates.length - 1) / (count - 1)) : 0;
    const language = confidentLanguage(await detector.detect(candidates[index]));
    if (!language || (detected && language !== detected)) return '';
    detected = language;
  }
  return detected;
}
