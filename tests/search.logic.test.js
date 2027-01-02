// ============================================================
//  tests/search.logic.test.js — Unit tests for js/search.js
//  Запуск: node tests/search.logic.test.js
//
//  Тестирует реальный модуль (не реимплементацию):
//  buildIndex, search — including typo-tolerant fuzzy matching.
// ============================================================

let passed = 0, failed = 0;

function test(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); failed++; }
}

function expect(actual) {
  return {
    toBe:       (e) => { if (actual !== e) throw new Error(`Expected ${JSON.stringify(e)}, got ${JSON.stringify(actual)}`); },
    toBeTruthy: ()  => { if (!actual) throw new Error(`Expected truthy, got ${actual}`); },
    toBeFalsy:  ()  => { if (actual)  throw new Error(`Expected falsy, got ${actual}`); },
  };
}

import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';
import vm from 'vm';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT      = path.join(__dirname, '..');

const { buildIndex, search, missText } = await import('../js/search.js');
const { TOOLS } = await import('../js/config.js');

const index = buildIndex(TOOLS, 'en');

test('fillable form queries rank Fill above drawing and field creation', () => {
  for (const lang of ['en', 'zh-CN']) {
    const tools = buildIndex(TOOLS, lang);
    for (const query of ['Fill PDF Form', 'Fill  PDF Form', 'Fill out a PDF form', 'Fill PDF Forms']) {
      const [first] = search(query, tools);
      expect(first.key).toBe('fill');
      expect(first.score >= 90).toBeTruthy();
    }
  }
});


function topKey(query, idx = index) {
  const results = search(query, idx);
  return results.length ? results[0].key : null;
}

// Loads a js/locales/<lc>.js file (a plain script that assigns to
// window.PDFREE_LOCALE as a side effect) in an isolated sandbox and
// returns its search_tags object, without polluting the real `window`
// or clobbering other locale files loaded the same way in this process.
function loadLocaleSearchTags(lc) {
  const source  = readFileSync(path.join(ROOT, `js/locales/${lc}.js`), 'utf8');
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return sandbox.window.PDFREE_LOCALE?.search_tags || {};
}

// ── Exact / substring matching (pre-existing behavior) ──────
console.log('\nExact and substring matching:');

test('exact tag match wins', () => {
  expect(topKey('excel')).toBe('pdf2excel');
});

test('name-prefix match', () => {
  expect(topKey('compress')).toBe('compress');
});

test('query under 3 chars returns no results', () => {
  expect(search('pd', index).length).toBe(0);
});

// ── Fuzzy typo tolerance (regression: "exel" found nothing) ─
console.log('\nFuzzy typo tolerance:');

test('"exel" (missing letter) still finds PDF to Excel', () => {
  expect(topKey('exel')).toBe('pdf2excel');
});

test('"excell" (extra letter) still finds PDF to Excel', () => {
  expect(topKey('excell')).toBe('pdf2excel');
});

test('"unlok" still finds Unlock PDF', () => {
  expect(topKey('unlok')).toBe('unlock');
});

test('"roate" still finds Rotate PDF', () => {
  expect(topKey('roate')).toBe('rotate');
});

test('"flaten" still finds Flatten PDF', () => {
  expect(topKey('flaten')).toBe('flatten');
});

test('a precise tag typo outranks a loose coincidental name typo', () => {
  // "redct" is 1 edit from the redact tool's own name/tag "redact",
  // but was previously also drifting toward unrelated tools whose
  // name merely happened to contain a short word within edit distance.
  expect(topKey('redct')).toBe('redact');
});

test('exact match still beats a fuzzy match (no regression in ranking)', () => {
  expect(topKey('watermark')).toBe('watermark');
});

test('nonsense query beyond typo tolerance returns nothing', () => {
  expect(topKey('xyzxyzxyz')).toBeFalsy();
});

// ── Tool-key indexing (typing the tool's own internal identifier) ──
console.log('\nTool-key indexing:');

test("'pdf2word' (exact key) finds pdf2word", () => {
  expect(topKey('pdf2word')).toBe('pdf2word');
});

test("'draw-pdf' (exact key, with hyphen) finds draw-pdf", () => {
  expect(topKey('draw-pdf')).toBe('draw-pdf');
});

test("'drawpdf' (key with hyphen dropped) also finds draw-pdf", () => {
  expect(topKey('drawpdf')).toBe('draw-pdf');
});

test("'pdf2w' (key prefix) narrows to pdf2word alone", () => {
  const results = search('pdf2w', index);
  expect(results.length).toBe(1);
  expect(results[0].key).toBe('pdf2word');
});

// ── Digit-triggered fuzzy suppression (regression: "pdf2" fuzzy-matched
//    merge/split/compress via 1-edit distance to the unrelated word "pdfs"
//    in their tags — a coincidental digit/letter collision, not a typo) ──
console.log('\nDigit-triggered fuzzy suppression:');

test("'pdf2' does not fuzzy-match merge/split/compress (old bug)", () => {
  const keys = search('pdf2', index).map(r => r.key);
  expect(keys.includes('merge')).toBeFalsy();
  expect(keys.includes('split')).toBeFalsy();
  expect(keys.includes('compress')).toBeFalsy();
});

test("'pdf2' instead correctly surfaces the whole pdf2* family via key-prefix", () => {
  const keys = search('pdf2', index).map(r => r.key).sort();
  expect(JSON.stringify(keys)).toBe(JSON.stringify(['pdf2excel', 'pdf2jpg', 'pdf2md', 'pdf2pdfa', 'pdf2ppt', 'pdf2word'].sort()));
});

// ── search() no longer truncates internally — caller decides how many
//    to render (this is what makes the multi-candidate narrowing UI and
//    the pdf2*-family result above possible in the first place) ──
console.log('\nNo internal result cap:');

test("a broad query ('pdf2') can return more than 3 results", () => {
  expect(search('pdf2', index).length > 3).toBeTruthy();
});

// ── Connector-phrase family narrowing across languages (e.g. "pdf to" /
//    "pdf в" / "pdf'den" plausibly means any pdf2* tool; narrows as the
//    user keeps typing) — every locale's pdf2* titles already follow a
//    "PDF <connector> <Format>" pattern, so this exercises the interaction
//    between that data and the uncapped multi-result search above ──
console.log('\nConnector-phrase family narrowing (real per-locale titles):');

test('EN "pdf to" surfaces multiple pdf2* tools', () => {
  const enIndex = buildIndex(TOOLS, 'en');
  const keys = search('pdf to', enIndex).map(r => r.key);
  expect(keys.length > 1).toBeTruthy();
  expect(keys.includes('pdf2word')).toBeTruthy();
});

test('EN "pdf to w" narrows to just pdf2word', () => {
  const enIndex = buildIndex(TOOLS, 'en');
  expect(topKey('pdf to w', enIndex)).toBe('pdf2word');
});

test('RU "pdf в" surfaces multiple pdf2* tools', () => {
  const ruIdx = buildIndex(TOOLS, 'ru', loadLocaleSearchTags('ru'));
  const keys = search('pdf в', ruIdx).map(r => r.key);
  expect(keys.length > 1).toBeTruthy();
  expect(keys.includes('pdf2word')).toBeTruthy();
});

test("TR \"pdf'den\" surfaces multiple pdf2* tools", () => {
  const trIdx = buildIndex(TOOLS, 'tr', loadLocaleSearchTags('tr'));
  const keys = search("pdf'den", trIdx).map(r => r.key);
  expect(keys.length > 1).toBeTruthy();
  expect(keys.includes('pdf2word')).toBeTruthy();
});

// ── Diacritic folding (regression: a real user testing every locale in a
//    browser found that Turkish "sikistir" — the ASCII spelling of
//    "sıkıştır", compress, typed without dotless-ı/ş because those aren't
//    on every keyboard — returned nothing at all. The word needs 4 letter
//    substitutions to become "sıkıştır", well past the fuzzy-typo edit
//    budget, so it silently fell through everything) ──
console.log('\nDiacritic folding (ASCII-typed accented words):');

test('TR "sikistir" (no dotless-ı/ş) finds compress', () => {
  const trIdx = buildIndex(TOOLS, 'tr', loadLocaleSearchTags('tr'));
  expect(topKey('sikistir', trIdx)).toBe('compress');
});

test('TR accented "sıkıştır" still finds the same tool as the ASCII form', () => {
  const trIdx = buildIndex(TOOLS, 'tr', loadLocaleSearchTags('tr'));
  expect(topKey('sıkıştır', trIdx)).toBe('compress');
});

test('ES "titulo" (no accent, real tag is "título") finds metadata', () => {
  const esIdx = buildIndex(TOOLS, 'es', loadLocaleSearchTags('es'));
  expect(topKey('titulo', esIdx)).toBe('meta');
});

test("CJK matching is unaffected by diacritic folding (結合 still finds merge)", () => {
  const jaIdx = buildIndex(TOOLS, 'ja', loadLocaleSearchTags('ja'));
  expect(topKey('結合', jaIdx)).toBe('merge');
});

test('VI "dat mat khau" (đặt mật khẩu with no diacritics at all) finds protect', () => {
  const viIdx = buildIndex(TOOLS, 'vi', loadLocaleSearchTags('vi'));
  expect(topKey('dat mat khau', viIdx)).toBe('protect');
});

// ── Multi-word phrase typo tolerance (regression: found via manual browser
//    QA across ko/ja/id/vi — a typo in just one word of a multi-word tag
//    ("tanda air" -> "tada air", Indonesian for watermark) matched nothing.
//    bestWordDistance alone compares the *entire* query as one unit against
//    individual words of the target text, which can never work once the
//    query itself has more than one word — bestPhraseDistance matches each
//    query word to its own best word in the target independently) ──
console.log('\nMulti-word phrase typo tolerance:');

test('KO multi-word query with a typo in the second word finds ocr', () => {
  // 스캔한 문서 (scanned document) typo'd to 문사 in the second word only
  const koIdx = buildIndex(TOOLS, 'ko', loadLocaleSearchTags('ko'));
  expect(topKey('스캔한 문사', koIdx)).toBe('ocr');
});

test('ID multi-word query with a dropped letter in the first word finds watermark', () => {
  // "tanda air" (watermark) typo'd to "tada air" (dropped the 'n')
  const idIdx = buildIndex(TOOLS, 'id', loadLocaleSearchTags('id'));
  expect(topKey('tada air', idIdx)).toBe('watermark');
});

test('VI multi-word query combining a typo AND dropped diacritics finds pdf2word', () => {
  // "chuyển sang word" typo'd to "chuen sang word" (dropped diacritics too)
  const viIdx = buildIndex(TOOLS, 'vi', loadLocaleSearchTags('vi'));
  expect(topKey('chuen sang word', viIdx)).toBe('pdf2word');
});

test('an unrelated 2-word query still returns nothing (no new false positives)', () => {
  expect(topKey('purple elephant')).toBeFalsy();
  expect(topKey('happy birthday')).toBeFalsy();
});

// ── More non-decomposing base letters (found by scanning every character
//    actually used across all 13 locales' search_tags, not by guessing
//    language-by-language — same bug class as ı/đ above) ──
console.log('\nMore non-decomposing base letters (Polish ł, German ß):');

test('PL "polacz" (no ł) exact-matches merge, not just a weak fuzzy guess', () => {
  const plIdx = buildIndex(TOOLS, 'pl', loadLocaleSearchTags('pl'));
  const results = search('polacz', plIdx);
  expect(results[0]?.key).toBe('merge');
  expect(results[0]?.score).toBe(90);
});

test('PL "splaszcz" (no ł, real tag is "spłaszcz") finds flatten', () => {
  const plIdx = buildIndex(TOOLS, 'pl', loadLocaleSearchTags('pl'));
  expect(topKey('splaszcz', plIdx)).toBe('flatten');
});

test('DE "fusszeile" (ß folded to ss, real tag is "fußzeile") finds pagenum', () => {
  const deIdx = buildIndex(TOOLS, 'de', loadLocaleSearchTags('de'));
  const results = search('fusszeile', deIdx);
  expect(results[0]?.key).toBe('pagenum');
  expect(results[0]?.score).toBe(90);
});

// ── Localized search (regression: non-English queries found nothing —
//    buildIndex only ever scanned English tags/names, see js/i18n.js's
//    EN.search_tags contract and js/locales/<lc>.js's search_tags) ──
console.log('\nLocalized search (RU, via real js/locales/ru.js data):');

const ruTags  = loadLocaleSearchTags('ru');
const ruIndex = buildIndex(TOOLS, 'ru', ruTags);

test('ru.js actually defines search_tags for draw-pdf (not just the {} scaffold)', () => {
  expect(Array.isArray(ruTags['draw-pdf']) && ruTags['draw-pdf'].length > 0).toBeTruthy();
});

test('exact Russian tag match finds draw-pdf', () => {
  expect(topKey('рисовать', ruIndex)).toBe('draw-pdf');
});

test('a typo of a Russian tag still finds draw-pdf (the reported bug)', () => {
  expect(topKey('рисовт', ruIndex)).toBe('draw-pdf');
});

test('Russian query for merge finds merge, not an unrelated tool', () => {
  expect(topKey('объединить', ruIndex)).toBe('merge');
});

test('English tags still work on a Russian-language index (bilingual fallback)', () => {
  expect(topKey('compress', ruIndex)).toBe('compress');
});

console.log('\nLocalized search (DE, via real js/locales/de.js data):');

const deTags  = loadLocaleSearchTags('de');
const deIndex = buildIndex(TOOLS, 'de', deTags);

test('de.js actually defines search_tags for draw-pdf (not just the {} scaffold)', () => {
  expect(Array.isArray(deTags['draw-pdf']) && deTags['draw-pdf'].length > 0).toBeTruthy();
});

test('exact German tag match finds draw-pdf', () => {
  expect(topKey('zeichnen', deIndex)).toBe('draw-pdf');
});

test('a typo of a German tag still finds draw-pdf (the reported bug)', () => {
  expect(topKey('zeichnnen', deIndex)).toBe('draw-pdf');
});

test('German query for merge finds merge, not an unrelated tool', () => {
  expect(topKey('zusammenführen', deIndex)).toBe('merge');
});

console.log('\nLocalized search (ES, via real js/locales/es.js data):');

const esTags  = loadLocaleSearchTags('es');
const esIndex = buildIndex(TOOLS, 'es', esTags);

test('es.js actually defines search_tags for draw-pdf (not just the {} scaffold)', () => {
  expect(Array.isArray(esTags['draw-pdf']) && esTags['draw-pdf'].length > 0).toBeTruthy();
});

test('exact Spanish tag match finds draw-pdf', () => {
  expect(topKey('dibujar', esIndex)).toBe('draw-pdf');
});

test('a typo of a Spanish tag still finds draw-pdf (the reported bug)', () => {
  expect(topKey('dibuar', esIndex)).toBe('draw-pdf');
});

test('Spanish query for merge finds merge, not an unrelated tool', () => {
  expect(topKey('combinar', esIndex)).toBe('merge');
});

console.log('\nLocalized search (FR, via real js/locales/fr.js data):');

const frTags  = loadLocaleSearchTags('fr');
const frIndex = buildIndex(TOOLS, 'fr', frTags);

test('fr.js actually defines search_tags for draw-pdf (not just the {} scaffold)', () => {
  expect(Array.isArray(frTags['draw-pdf']) && frTags['draw-pdf'].length > 0).toBeTruthy();
});

test('exact French tag match finds draw-pdf', () => {
  expect(topKey('dessiner', frIndex)).toBe('draw-pdf');
});

test('a typo of a French tag still finds draw-pdf (the reported bug)', () => {
  expect(topKey('dessinner', frIndex)).toBe('draw-pdf');
});

test('French query for merge finds merge, not an unrelated tool', () => {
  expect(topKey('fusionner', frIndex)).toBe('merge');
});

console.log('\nLocalized search (PT, via real js/locales/pt.js data):');

const ptTags  = loadLocaleSearchTags('pt');
const ptIndex = buildIndex(TOOLS, 'pt', ptTags);

test('pt.js actually defines search_tags for draw-pdf (not just the {} scaffold)', () => {
  expect(Array.isArray(ptTags['draw-pdf']) && ptTags['draw-pdf'].length > 0).toBeTruthy();
});

test('exact Portuguese tag match finds draw-pdf', () => {
  expect(topKey('desenhar', ptIndex)).toBe('draw-pdf');
});

test('a typo of a Portuguese tag still finds draw-pdf (the reported bug)', () => {
  expect(topKey('desenhr', ptIndex)).toBe('draw-pdf');
});

test('Portuguese query for merge finds merge, not an unrelated tool', () => {
  expect(topKey('mesclar', ptIndex)).toBe('merge');
});

console.log('\nLocalized search (IT, via real js/locales/it.js data):');

const itTags  = loadLocaleSearchTags('it');
const itIndex = buildIndex(TOOLS, 'it', itTags);

test('it.js actually defines search_tags for draw-pdf (not just the {} scaffold)', () => {
  expect(Array.isArray(itTags['draw-pdf']) && itTags['draw-pdf'].length > 0).toBeTruthy();
});

test('exact Italian tag match finds draw-pdf', () => {
  expect(topKey('disegnare', itIndex)).toBe('draw-pdf');
});

test('a typo of an Italian tag still finds draw-pdf (the reported bug)', () => {
  expect(topKey('disegnre', itIndex)).toBe('draw-pdf');
});

test('Italian query for merge finds merge, not an unrelated tool', () => {
  expect(topKey('unire', itIndex)).toBe('merge');
});

console.log('\nLocalized search (KO, via real js/locales/ko.js data):');

const koTags  = loadLocaleSearchTags('ko');
const koIndex = buildIndex(TOOLS, 'ko', koTags);

test('ko.js actually defines search_tags for draw-pdf (not just the {} scaffold)', () => {
  expect(Array.isArray(koTags['draw-pdf']) && koTags['draw-pdf'].length > 0).toBeTruthy();
});

test('exact Korean tag match finds draw-pdf', () => {
  expect(topKey('드로잉', koIndex)).toBe('draw-pdf');
});

test('a typo of a Korean tag still finds draw-pdf (the reported bug)', () => {
  expect(topKey('드러잉', koIndex)).toBe('draw-pdf');
});

test('Korean query for merge finds merge, not an unrelated tool', () => {
  expect(topKey('합치기', koIndex)).toBe('merge');
});

console.log('\nLocalized search (NL, via real js/locales/nl.js data):');

const nlTags  = loadLocaleSearchTags('nl');
const nlIndex = buildIndex(TOOLS, 'nl', nlTags);

test('nl.js actually defines search_tags for draw-pdf (not just the {} scaffold)', () => {
  expect(Array.isArray(nlTags['draw-pdf']) && nlTags['draw-pdf'].length > 0).toBeTruthy();
});

test('exact Dutch tag match finds draw-pdf', () => {
  expect(topKey('tekenen', nlIndex)).toBe('draw-pdf');
});

test('a typo of a Dutch tag still finds draw-pdf (the reported bug)', () => {
  expect(topKey('teknen', nlIndex)).toBe('draw-pdf');
});

test('Dutch query for merge finds merge, not an unrelated tool', () => {
  expect(topKey('samenvoegen', nlIndex)).toBe('merge');
});

console.log('\nLocalized search (PL, via real js/locales/pl.js data):');

const plTags  = loadLocaleSearchTags('pl');
const plIndex = buildIndex(TOOLS, 'pl', plTags);

test('pl.js actually defines search_tags for draw-pdf (not just the {} scaffold)', () => {
  expect(Array.isArray(plTags['draw-pdf']) && plTags['draw-pdf'].length > 0).toBeTruthy();
});

test('exact Polish tag match finds draw-pdf', () => {
  expect(topKey('rysowanie', plIndex)).toBe('draw-pdf');
});

test('a typo of a Polish tag still finds draw-pdf (the reported bug)', () => {
  expect(topKey('rysowani', plIndex)).toBe('draw-pdf');
});

test('Polish query for merge finds merge, not an unrelated tool', () => {
  expect(topKey('scal', plIndex)).toBe('merge');
});

console.log('\nLocalized search (ID, via real js/locales/id.js data):');

const idTags  = loadLocaleSearchTags('id');
const idIndex = buildIndex(TOOLS, 'id', idTags);

test('id.js actually defines search_tags for draw-pdf (not just the {} scaffold)', () => {
  expect(Array.isArray(idTags['draw-pdf']) && idTags['draw-pdf'].length > 0).toBeTruthy();
});

test('exact Indonesian tag match finds draw-pdf', () => {
  expect(topKey('anotasi', idIndex)).toBe('draw-pdf');
});

test('a typo of an Indonesian tag still finds draw-pdf (the reported bug)', () => {
  expect(topKey('anotsi', idIndex)).toBe('draw-pdf');
});

test('Indonesian query for merge finds merge, not an unrelated tool', () => {
  expect(topKey('gabungkan', idIndex)).toBe('merge');
});

test('English tags still work on an Indonesian-language index (bilingual fallback)', () => {
  expect(topKey('compress', idIndex)).toBe('compress');
});

console.log('\nLocalized search (VI, via real js/locales/vi.js data):');

const viTags  = loadLocaleSearchTags('vi');
const viIndex = buildIndex(TOOLS, 'vi', viTags);

test('vi.js actually defines search_tags for draw-pdf (not just the {} scaffold)', () => {
  expect(Array.isArray(viTags['draw-pdf']) && viTags['draw-pdf'].length > 0).toBeTruthy();
});

test('exact Vietnamese tag match finds compress', () => {
  expect(topKey('nén', viIndex)).toBe('compress');
});

test('a typo of a Vietnamese tag (dropped diacritic) still finds compress (the reported bug)', () => {
  expect(topKey('nen', viIndex)).toBe('compress');
});

test('Vietnamese query for merge finds merge, not an unrelated tool', () => {
  expect(topKey('ghép', viIndex)).toBe('merge');
});

test('English tags still work on a Vietnamese-language index (bilingual fallback)', () => {
  expect(topKey('compress', viIndex)).toBe('compress');
});

console.log('\nLocalized search (TR, via real js/locales/tr.js data):');

const trTags  = loadLocaleSearchTags('tr');
const trIndex = buildIndex(TOOLS, 'tr', trTags);

test('tr.js actually defines search_tags for draw-pdf (not just the {} scaffold)', () => {
  expect(Array.isArray(trTags['draw-pdf']) && trTags['draw-pdf'].length > 0).toBeTruthy();
});

test('exact Turkish tag match finds draw-pdf', () => {
  expect(topKey('vurgula', trIndex)).toBe('draw-pdf');
});

test('a typo of a Turkish tag still finds draw-pdf (the reported bug)', () => {
  expect(topKey('vurgla', trIndex)).toBe('draw-pdf');
});

test('Turkish query for merge finds merge, not an unrelated tool', () => {
  expect(topKey('birleştir', trIndex)).toBe('merge');
});

test('English tags still work on a Turkish-language index (bilingual fallback)', () => {
  expect(topKey('compress', trIndex)).toBe('compress');
});

console.log('\nLocalized search (JA, via real js/locales/ja.js data):');

const jaTags  = loadLocaleSearchTags('ja');
const jaIndex = buildIndex(TOOLS, 'ja', jaTags);

test('ja.js actually defines search_tags for draw-pdf (not just the {} scaffold)', () => {
  expect(Array.isArray(jaTags['draw-pdf']) && jaTags['draw-pdf'].length > 0).toBeTruthy();
});

test('exact Japanese tag match finds draw-pdf (katakana loanword form)', () => {
  expect(topKey('アノテーション', jaIndex)).toBe('draw-pdf');
});

test('a dropped-kana typo of a Japanese tag still finds draw-pdf (the reported bug)', () => {
  expect(topKey('アテーション', jaIndex)).toBe('draw-pdf');
});

test('Japanese query for merge (kanji) finds merge, not an unrelated tool', () => {
  expect(topKey('結合する', jaIndex)).toBe('merge');
});

test('English tags still work on a Japanese-language index (bilingual fallback)', () => {
  expect(topKey('compress', jaIndex)).toBe('compress');
});

// ── Chinese: pinyin, Traditional characters, whole-sentence requests ──
// Real Search Miss / Search Query rows from Analytics Engine (2026-10-13).
const zhIndex = buildIndex(TOOLS, 'zh-CN', loadLocaleSearchTags('zh-CN'));
test('pinyin finds the tool (bianji → Quick Edit, xuanzhuan → Rotate, hebing → Merge)', () => {
  expect(topKey('bianji', zhIndex)).toBe('quickEdit');
  expect(topKey('xuanzhuan', zhIndex)).toBe('rotate');
  expect(topKey('hebing', zhIndex)).toBe('merge');
});
test('编辑 (edit) finds Quick Edit, not Redact', () => {
  expect(topKey('编辑pdf', zhIndex)).toBe('quickEdit');
});
// Real Search Miss rows (Analytics Engine, 30 days to 2026-11-14), each a tool we have.
test('shanchu, duibi, 替换, 单页截两页 find Organize, Compare, Quick Edit, Manga Split', () => {
  expect(topKey('shanchu', zhIndex)).toBe('organize');
  expect(topKey('duibi', zhIndex)).toBe('compare');
  expect(topKey('替换', zhIndex)).toBe('quickEdit');
  expect(topKey('单页截两页', zhIndex)).toBe('mangaSplit');
});
test('a half-typed "add fie" finds Add Form Fields', () => {
  expect(topKey('add fie', index)).toBe('formFields');
});
test('Traditional characters are read as Simplified (PDF轉成EXCEL, 壓縮, 浮水印)', () => {
  expect(topKey('PDF轉成EXCEL', zhIndex)).toBe('pdf2excel');
  expect(topKey('壓縮', zhIndex)).toBe('compress');
  expect(topKey('浮水印', zhIndex)).toBe('watermark');
});
test('a whole Chinese request holding a synonym finds it (PDF全部图片左旋转 → Rotate)', () => {
  expect(topKey('PDF全部图片左旋转', zhIndex)).toBe('rotate');
});

// ── Real misses: what people searched and didn't find (Analytics Engine,
//    Search Miss, 2026-10-14..29), each for a tool we have ────────────────
console.log('\nReal misses, 2026-10-14..29:');
const L = lc => buildIndex(TOOLS, lc, loadLocaleSearchTags(lc));
const idx = { zh: L('zh-CN'), fr: L('fr'), es: L('es'), ru: L('ru'), ja: L('ja'), de: L('de') };
test('"unprotect" / "remove protection" find Unlock, not Protect (the opposite)', () => {
  expect(topKey('unprotect')).toBe('unlock');
  expect(topKey('remove protection')).toBe('unlock');
});
test('"edit" finds Quick Edit (text), not Edit Metadata', () => {
  expect(topKey('edit')).toBe('quickEdit');
});
test('a scan whitened or cleaned finds Clean Scan, in every language people used', () => {
  for (const q of ['remove grey color', 'whiten scan', 'enhance scanned pdf', 'darken lines', 'remove stains']) expect(topKey(q)).toBe('cleanScan');
  for (const q of ['漂白', '净化', '高清，底色为白色']) expect(topKey(q, idx.zh)).toBe('cleanScan');
  expect(topKey("améliorer l'impression", idx.fr)).toBe('cleanScan');
  expect(topKey('mejorar escaneo', idx.es)).toBe('cleanScan');
  expect(topKey('убрать коричневые пятна', idx.ru)).toBe('cleanScan');
  expect(topKey('背景の黒い部分を白くしたい', idx.ja)).toBe('cleanScan');
  expect(topKey('grauen hintergrund entfernen', idx.de)).toBe('cleanScan');
});
test('"去水印" (remove watermark) finds Redact like "remove watermark", not Add Watermark', () => {
  expect(topKey('去水印', idx.zh)).toBe('redact');
  expect(topKey('去除水印', idx.zh)).toBe('redact');
  expect(topKey('水印', idx.zh)).toBe('watermark');
});
test('two-letter "md" finds PDF to Markdown (exact match only for short queries)', () => {
  expect(topKey('md')).toBe('pdf2md');
  expect(topKey('md', idx.zh)).toBe('pdf2md');
  expect(topKey('pd')).toBe(null);   // still too short to guess from
});
test('Chinese requests: insert blank page, combine, reorder, add shapes', () => {
  expect(topKey('插入空白', idx.zh)).toBe('merge');
  expect(topKey('拼合', idx.zh)).toBe('merge');
  expect(topKey('调整顺序', idx.zh)).toBe('organize');
  expect(topKey('添加形状', idx.zh)).toBe('draw-pdf');
});

// ── Real Search Misses, 30 days to 2026-11-28 ───────────────
// Requests for tools we have that found nothing: page numbers in the request,
// a sentence, a missing synonym. Each now finds the tool asked for.
console.log('\nReal misses (2026-11-28):');
{
  const byLang = {};
  const idx = lang => (byLang[lang] ??= lang === 'en' ? index : buildIndex(TOOLS, lang, loadLocaleSearchTags(lang)));
  for (const [lang, q, want] of [
    ['zh-CN', '拆分52到110', 'split'], ['zh-CN', '提取第3页第5页第7页', 'extract'], ['zh-CN', '分隔', 'split'],
    ['zh-CN', '切割', 'split'], ['zh-CN', '截页', 'extract'], ['fr', 'fractionner pdf', 'split'],
    ['en', 'make words clear and background white', 'cleanScan'], ['en', 'repair and brighten', 'cleanScan'],
    ['en', 'contrast low', 'cleanScan'], ['en', 'background shadow kam karna', 'cleanScan'], ['zh-CN', '清除背景', 'cleanScan'],
    ['zh-CN', '去除黑底', 'cleanScan'], ['zh-CN', '加深', 'cleanScan'], ['pt', 'Limpar imagem', 'cleanScan'],
    ['en', 'edit the file', 'quickEdit'], ['es', 'editar pdf y descargar', 'quickEdit'], ['en', 'modifier', 'quickEdit'],
    ['en', 'merge them all together', 'merge'], ['en', 'date and signature', 'fill'], ['en', 'add fillable forms', 'formFields'],
    ['en', 'add editable box', 'formFields'], ['en', '4up', 'nup'], ['zh-CN', '电纸书', 'ereader'], ['zh-CN', '文字选择', 'ocr'],
    ['zh-CN', '分辨率改成300dpi', 'imageConvert'], ['en', 'high resolution', 'pdf2jpg'], ['zh-CN', '仅办理健康证使用', 'watermark'],
    ['zh-CN', 'qushuiyin', 'redact'],
    // 90 days to 2026-11-28
    ['en', 'pdf to power point', 'pdf2ppt'], ['ja', 'PDFをｐｐｔｘに変換', 'pdf2ppt'], ['en', 'put multiple pages on one page', 'nup'],
    ['en', 'combine every two pages in one page', 'nup'], ['fr', 'modifier les champs remplissables', 'formFields'],
    ['ru', 'Убрать серый цвет', 'cleanScan'], ['en', 'Reduce the MB', 'compress'], ['en', '300kb', 'compress'],
    ['en', 'duplicate page', 'organize'], ['en', 'whiteout', 'redact'], ['en', 'editing text', 'quickEdit'],
    ['en', 'make the form editable', 'formFields'], ['zh-CN', '删除1-9页', 'organize'], ['fr', "ameliorer l'impression", 'cleanScan'],
  ]) {
    test(`[${lang}] "${q}" → ${want}`, () => expect(topKey(q, idx(lang))).toBe(want));
  }
  test('a request found directly still ranks above one found word by word', () => {
    const results = search('merge them all together', index);
    expect(results[0].score < 50).toBe(true);
    expect(search('merge', index)[0].score).toBe(100);
  });
  test('a word still being typed is not searched word by word', () => {
    expect(search('zzqx', index).length).toBe(0);
  });
}

console.log('\nWhat a Search Miss may carry:');
test('an ordinary request is sent as typed', () => expect(missText(' pdf to epub ')).toBe('pdf to epub'));
test('a file name is not', () => expect(missText('教育部学籍在线验证报告_周莹.pdf')).toBe(null));
test('text over 30 characters is not', () => expect(missText('МІНІСТЕРСТВО ОСВІТИ І НАУКИ УКРАЇНИ  ВІДОКРЕМЛЕНИЙ')).toBe(null));
test('a number of 6+ digits (an ID) is not', () => expect(missText('passport 4512887')).toBe(null));
test('an e-mail address is not', () => expect(missText('ivan@mail.ru')).toBe(null));
test('page numbers are kept', () => expect(missText('拆分52到110')).toBe('拆分52到110'));
// a Chinese address and a building's unit came in as Search Miss (2026-12-09, 12-15)
test('an address is not', () => {
  for (const q of ['金丰蓝庭三期8号202', '3单元', '5栋202室', '中山路12']) expect(missText(q)).toBe(null);
  expect(missText('只要前31页')).toBe('只要前31页');
});

// Search Miss since 2026-11-29, each now finding its tool
test('requests that found nothing find their tool (Search Miss 2026-11-30 … 12-15)', () => {
  const zh = buildIndex(TOOLS, 'zh-CN', loadLocaleSearchTags('zh-CN'));
  const ru = buildIndex(TOOLS, 'ru', loadLocaleSearchTags('ru'));
  for (const [q, key, idx] of [['1-31', 'extract', zh], ['只要前31页', 'extract', zh], ['插入页面', 'merge', zh], ['修改文字', 'quickEdit', zh],
    ['scanclean', 'cleanScan', zh], ['把PDF处理成【纸张纯白、字迹纯黑、去掉黑影灰底】操作', 'cleanScan', zh], ['организовать pdf', 'organize', ru]]) {
    const got = topKey(q, idx);
    if (got !== key) throw new Error(`"${q}" → ${got}, expected ${key}`);
  }
});

// Search Miss 2026-12-15 … 12-18, and the words behind them checked in every language
test('signing and changing a PDF find Fill & Sign and Quick Edit in every language (Search Miss 2026-12-16, 12-18)', () => {
  const cases = {
    en: [['sign', 'fill'], ['signature', 'fill'], ['modification', 'quickEdit'], ['modify', 'quickEdit']],
    es: [['firmar', 'fill'], ['firmar . introducir texto', 'fill'], ['modificar', 'quickEdit']],
    fr: [['signer', 'fill'], ['signature', 'fill'], ['modification', 'quickEdit']],
    de: [['unterschreiben', 'fill'], ['ändern', 'quickEdit']], pt: [['assinar', 'fill']], it: [['firmare', 'fill']],
    ru: [['подписать', 'fill'], ['изменить', 'quickEdit']], ja: [['署名', 'fill']], ko: [['서명', 'fill']],
    'zh-CN': [['签名', 'fill'], ['签字', 'fill']], id: [['tanda tangan', 'fill']],
    vi: [['chữ ký', 'fill'], ['ký pdf', 'fill']], tr: [['imzala', 'fill']], nl: [['ondertekenen', 'fill']], pl: [['podpisz', 'fill']], ar: [['توقيع', 'fill']],
  };
  for (const [lang, list] of Object.entries(cases)) {
    const idx = buildIndex(TOOLS, lang, lang === 'en' ? {} : loadLocaleSearchTags(lang));
    for (const [q, key] of list) {
      const got = topKey(q, idx);
      if (got !== key) throw new Error(`${lang} "${q}" → ${got}, expected ${key}`);
    }
  }
});

// "power point to pdf" found PDF to PowerPoint, "da word a pdf" PDF to Word (Search Miss 2026-12)
test('a converter is found only the way the request goes', () => {
  const cases = {
    en: [['word to pdf', 'docx2pdf'], ['pdf to word', 'pdf2word'], ['pdf to png', 'pdf2jpg'], ['png to pdf', 'jpg2pdf'],
      ['power point to pdf', null], ['excel to pdf', 'excel2pdf'], ['csv to pdf', 'excel2pdf'], ['pdf to excel', 'pdf2excel'], ['jpg to png', 'imageConvert'], ['jpg tp png', 'imageConvert'], ['heic to jpg', 'imageConvert']],
    it: [['da word a pdf', 'docx2pdf'], ['pdf a word', 'pdf2word']], es: [['word a pdf', 'docx2pdf']],
    'zh-CN': [['PPT转PDF', null], ['excel转pdf', 'excel2pdf'], ['pdf转excel', 'pdf2excel'], ['word转pdf', 'docx2pdf'], ['pdf转图片', 'pdf2jpg'], ['图片格式转换', 'imageConvert'], ['png转化为', 'imageConvert'], ['格式', 'imageConvert'], ['heic转jpg', 'imageConvert']], ru: [['ворд в пдф', 'docx2pdf']],
  };
  for (const [lang, list] of Object.entries(cases)) {
    const idx = buildIndex(TOOLS, lang, lang === 'en' ? {} : loadLocaleSearchTags(lang));
    for (const [q, key] of list) {
      const got = topKey(q, idx);
      if (got !== key) throw new Error(`${lang} "${q}" → ${got}, expected ${key}`);
    }
  }
});

test('image compression searches find Image Converter', () => {
  for (const lang of ['en', 'zh-CN']) {
    const idx = buildIndex(TOOLS, lang, lang === 'en' ? {} : loadLocaleSearchTags(lang));
    const queries = lang === 'en' ? ['compress image', 'image to 100kb'] : ['图片压缩', '压缩到100k'];
    for (const query of queries) expect(topKey(query, idx)).toBe('imageConvert');
    for (const query of ['300KB', '300kb', '300 KB']) {
      expect(search(query, idx).slice(0, 2).map(hit => hit.key).join(',')).toBe('compress,imageConvert');
    }
  }
});

test('two neighbouring letters swapped are one typo: "jgp to pdf" (five tries, 2027-01-01) finds JPG to PDF first', () => {
  expect(topKey('Jgp to pdf')).toBe('jpg2pdf');
  expect(topKey('jgp')).toBe('jpg2pdf');
  expect(topKey('wrod to pdf')).toBe('docx2pdf');
});

test('"转换图片" (convert a picture, verb first — Search Miss 2027-01-01) finds Image Converter', () => {
  const zh = buildIndex(TOOLS, 'zh-CN', loadLocaleSearchTags('zh-CN'));
  for (const query of ['转换图片', '图片转换', '轉換圖片']) expect(topKey(query, zh)).toBe('imageConvert');
});

test('image resolution queries find Image Converter or both relevant tools', () => {
  const en = buildIndex(TOOLS, 'en');
  const zh = buildIndex(TOOLS, 'zh-CN', loadLocaleSearchTags('zh-CN'));
  for (const query of ['change dpi', 'resize image']) expect(topKey(query, en)).toBe('imageConvert');
  for (const query of ['分辨率改成300dpi', '把分辨率改成300']) expect(topKey(query, zh)).toBe('imageConvert');
  for (const query of ['300 dpi', '300dpi', 'high resolution']) {
    expect(search(query, en).map(hit => hit.key).join(',')).toBe('pdf2jpg,imageConvert');
  }
});

test('a web address is not sent', () => {
  for (const q of ['www.nezakr.net', 'https://x.cn', 'example.com']) expect(missText(q)).toBe(null);
  expect(missText('Altyazı silme')).toBe('Altyazı silme');
});

// ── Summary ───────────────────────────────────────────────────
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
