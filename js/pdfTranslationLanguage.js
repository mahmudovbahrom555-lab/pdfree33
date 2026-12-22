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

// When the browser's detector can't run — its model needs a download, and Chrome
// allows that only right after a tap, so a dragged-in file or one handed over
// from the homepage never got it (owner, ru → en, 2026-12-22) — the alphabet
// alone names the language where it is nearly certain; Latin text (en, es,
// fr, de…) stays a manual choice. The result is shown and can be changed.
const SCRIPTS = [
  ['ja', /[\p{Script=Hiragana}\p{Script=Katakana}]/gu], ['ko', /\p{Script=Hangul}/gu], ['zh', /\p{Script=Han}/gu],
  ['he', /\p{Script=Hebrew}/gu], ['th', /\p{Script=Thai}/gu], ['el', /\p{Script=Greek}/gu],
  ['arabic', /\p{Script=Arabic}/gu], ['cyrillic', /\p{Script=Cyrillic}/gu],
];
export function scriptLanguage(pages) {
  const text = pages.flat().map(block => block.type === 'table'
    ? block.rows.map(row => row.map(cell => cell.text).join(' ')).join(' ') : block.text).join(' ').slice(0, 20000);
  const letters = text.match(LETTER)?.length ?? 0;
  if (letters < 30) return '';
  for (const [name, re] of SCRIPTS) {
    const count = text.match(re)?.length ?? 0;
    // Japanese mixes kana with Han: a little kana is enough to say Japanese
    if (name === 'ja' ? count < letters * 0.1 : count < letters * 0.9) continue;
    if (name === 'arabic') return /[پچژگ]/u.test(text) ? (/[ٹڈڑںے]/u.test(text) ? 'ur' : 'fa') : /[ٹڈڑں]/u.test(text) ? 'ur' : 'ar';
    if (name === 'cyrillic') {
      if (/[іїєґІЇЄҐ]/u.test(text)) return 'uk';
      if (/[әғқңөұүһӘҒҚҢӨҰҮҺ]/u.test(text)) return 'kk';
      if (/[ђјљњћџЂЈЉЊЋЏ]/u.test(text)) return 'sr';
      return 'ru';
    }
    return name;
  }
  return '';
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
