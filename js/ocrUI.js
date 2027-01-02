// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors

import { loadPdfJs } from './pdf2jpgUI.js';
import { getDocumentFromFile } from './pdfRange.js';
import { maxFileMb } from './fileLimits.js';
import { wireShareButton } from './shareButton.js';
import { loadPdfLib, loadFontkit } from './lazyLibs.js';
import { t } from './i18n.js';
import { saveHandoff } from './handoff.js';
import { truncateMiddle, esc, throwIfAborted, abortReason } from './utils.js';
import { showCancelBtn, hideCancelBtn, setProgress, hideProgress, setButtonProcessing, setButtonReady } from './ui.js';
import { CJK_LANGS, COMPLEX_LANGS, primaryScript, loadTesseract, createOcrWorker, ocrLanes,
         detectOcrLanguage, recognizePage, ocrLangForLocale, ocrProbesForBrowser } from './ocrEngine.js';
import { paddleWarm } from './ppocrEngine.js';
import { getLang } from './config.js';
import { trackToolStart, trackToolSuccess, trackToolError, trackToolCancel } from './analytics.js';

// ── Constants ─────────────────────────────────────────────────────────────────
const TEXT_CHAR_THRESHOLD = 100; // min chars across sampled pages → classified as text PDF (items-count was 5 — too low)

// Locale-correct slugs for the "What to do next" handoff links below. The OCR
// tool page is served at a translated pathname in every non-English locale
// (e.g. /ru/raspoznat-tekst-pdf/), and so are its target pages — a bare
// English relative href (../pdf-to-word/) resolves to a URL that doesn't
// exist in that locale (e.g. /ru/pdf-to-word/ instead of /ru/pdf-v-word/),
// landing on an unstyled fallback instead of the real page. Mirrors the
// per-locale slugs in data/tools-config.json.
const NEXT_STEP_SLUGS = {
  pdf2word: { en: 'pdf-to-word', de: 'pdf-zu-word', es: 'pdf-a-word', fr: 'pdf-en-word', pt: 'pdf-para-word', id: 'pdf-ke-word', vi: 'pdf-sang-word', ru: 'pdf-v-word', ja: 'pdf-word-henkan', tr: 'pdf-word-donustur', it: 'pdf-in-word', ko: 'pdf-word-byeonhwan', nl: 'pdf-naar-word', pl: 'pdf-do-word' },
  split:    { en: 'split-pdf', de: 'pdf-aufteilen', es: 'dividir-pdf', fr: 'diviser-pdf', pt: 'dividir-pdf', id: 'pisah-pdf', vi: 'tach-pdf', ru: 'razdelit-pdf', ja: 'pdf-bunkatsu', tr: 'pdf-bol', it: 'dividi-pdf', ko: 'pdf-bunhal', nl: 'pdf-splitsen', pl: 'podziel-pdf' },
  compress: { en: 'compress-pdf', de: 'pdf-komprimieren', es: 'comprimir-pdf', fr: 'compresser-pdf', pt: 'comprimir-pdf', id: 'kompres-pdf', vi: 'nen-pdf', ru: 'szhat-pdf', ja: 'pdf-atsuryoku', tr: 'pdf-sikistir', it: 'comprimi-pdf', ko: 'pdf-apchuk', nl: 'pdf-comprimeren', pl: 'kompresuj-pdf' },
};
const NEXT_STEP_LOCALES = new Set(['de', 'es', 'fr', 'pt', 'id', 'vi', 'ru', 'ja', 'it', 'ko', 'nl', 'pl', 'tr']);

function _currentLocale() {
  const seg = location.pathname.split('/')[1];
  return NEXT_STEP_LOCALES.has(seg) ? seg : 'en';
}

function _nextStepHref(toolKey) {
  const lc   = _currentLocale();
  const slug = NEXT_STEP_SLUGS[toolKey][lc] || NEXT_STEP_SLUGS[toolKey].en;
  return lc === 'en' ? `/${slug}/` : `/${lc}/${slug}/`;
}

// ── State ────────────────────────────────────────────────────────────────────
let _file            = null;
let _isTextPdf       = false;
let _ocrReady        = false;
let _loading         = false;
let _generation      = 0;        // incremented on each new file; stale _analyse calls bail early
let _selectedLang      = 'auto';  // 'auto' or specific lang code
let _detectedLang      = null;    // set after auto-detection; null when user chose manually
let _altLangs          = [];      // other languages the document may be in — offered after the result
let _downloadAsTxt      = false;
let _includeTxtHeader   = false;
const _langCache       = new Map(); // "filename:size" → detected lang — avoids re-detection

// ── Last result — stored so the download button in success card can re-trigger
let _lastResultBlob  = null;   // Blob for re-download from success card
let _lastResultName  = null;   // Download filename

// ── Language definitions ─────────────────────────────────────────────────────
export const OCR_LANGUAGES = {
  european: [
    { code: 'eng', name: 'English',    size: '4 MB',  isDefault: true },
    { code: 'fra', name: 'French',     size: '5 MB'  },
    { code: 'deu', name: 'German',     size: '6 MB'  },
    { code: 'spa', name: 'Spanish',    size: '5 MB'  },
    { code: 'ita', name: 'Italian',    size: '5 MB'  },
    { code: 'por', name: 'Portuguese', size: '5 MB'  },
    { code: 'rus', name: 'Russian',    size: '5 MB'  },
    { code: 'rus+eng', name: 'Russian + English (bilingual)', size: '6 MB' },
    { code: 'uzb', name: 'Uzbek',      size: '3 MB'  },
    { code: 'nld', name: 'Dutch',      size: '5 MB'  },
    { code: 'pol', name: 'Polish',     size: '5 MB'  },
    { code: 'tur', name: 'Turkish',    size: '4 MB'  },
    { code: 'vie', name: 'Vietnamese', size: '1.5 MB' },
    { code: 'ind', name: 'Indonesian', size: '1.2 MB' },
  ],
  complex: [
    { code: 'ara',         name: 'Arabic',                        size: '1.5 MB', rtl: true },
    { code: 'fas',         name: 'Persian',                       size: '0.4 MB', rtl: true },
    { code: 'ara+eng',     name: 'Arabic + English (bilingual)',   size: '5.5 MB', rtl: true },
    { code: 'fas+eng',     name: 'Persian + English (bilingual)',  size: '4.4 MB', rtl: true },
    { code: 'heb',         name: 'Hebrew',                        size: '0.6 MB', rtl: true },
    { code: 'heb+eng',     name: 'Hebrew + English (bilingual)',   size: '3.6 MB', rtl: true },
    { code: 'jpn',         name: 'Japanese',                      size: '10 MB'  },
    { code: 'jpn+eng',     name: 'Japanese + English (bilingual)', size: '14 MB'  },
    { code: 'chi_sim',     name: 'Chinese (Simplified)',           size: '15 MB'  },
    { code: 'chi_sim+eng', name: 'Chinese + English (bilingual)',  size: '19 MB'  },
    { code: 'chi_tra',     name: 'Chinese (Traditional)',          size: '15 MB'  },
    { code: 'kor',         name: 'Korean',                        size: '5 MB'   },
    { code: 'kor+eng',     name: 'Korean + English (bilingual)',   size: '8 MB'   },
    { code: 'hin',         name: 'Hindi',                         size: '5 MB'   },
    { code: 'tha',         name: 'Thai',                          size: '4 MB'   },
  ],
};


// ── Public API ───────────────────────────────────────────────────────────────
export function initOcrOptions(file) {
  const el = document.getElementById('ocrOptions');
  if (!el) return;
  el.style.display = '';
  _file              = file;
  _loading           = true;
  _selectedLang      = 'auto';
  _detectedLang      = null;
  _altLangs          = [];
  el.innerHTML = _spinnerHTML(t('val_analysing_pdf'));
  _bindMergeBtn();   // register listener immediately so loading-state clicks are handled
  _analyse(file, el);
}

// Wired as this tool's `cancel` registry hook (see toolRegistry.js) — app.js's
// shared #cancelBtn click handler calls this instead of cancelProcess() while
// OCR is active, since cancelProcess() only knows how to stop the shared
// js/worker.js pipeline, which OCR never uses. Bumping _generation is what
// actually stops the in-flight per-page Tesseract loop in _runOcr() — it
// already checks `gen !== _generation` at the end of every page (added for
// the stale-file-swap case), so this reuses that same, already-tested guard.
export function cancelOcr() {
  _generation++;
  hideCancelBtn();
  const bar = document.getElementById('progressBar');
  if (bar) bar.hidden = true;
  const btn = document.getElementById('mergeBtn');
  if (btn) btn.classList.remove('ocr-btn--busy');
  _showToast(t('cancelled'));
  _syncBtnLabel();
}

export function hideOcrOptions() {
  _generation++; // invalidate any in-flight analysis or OCR run
  hideCancelBtn();
  const el = document.getElementById('ocrOptions');
  if (el) { el.style.display = 'none'; el.innerHTML = ''; }
  _file = null; _isTextPdf = false; _loading = false;
  _lastResultBlob = null; _lastResultName = null;
  _includeTxtHeader = false; _detectedLang = null; _altLangs = [];
  _selectedLang = 'auto';
}

export function getOcrParams() {
  return {
    loading:    _loading,
  };
}

// ── Auto-load Tesseract for returning users ───────────────────────────────────
async function _autoLoadIfInstalled() {
  let flag;
  try { flag = localStorage.getItem('pdfree_ocr_installed'); } catch { return; }
  if (flag !== '1') return;
  if (window.Tesseract) { _ocrReady = true; return; }
  try {
    await loadTesseract();
    _ocrReady = true;
  } catch {
    // CDN unreachable — clear flag so install button shows normally
    try { localStorage.removeItem('pdfree_ocr_installed'); } catch { /* private browsing */ }
  }
}

// ── Analysis ─────────────────────────────────────────────────────────────────
async function _analyse(file, container) {
  const myGen = ++_generation;
  try {
    // Yield a microtask so files.js _updateMeta() can enable the button first,
    // then we re-disable it while analysis runs. Without this yield, the disable
    // would fire before _updateMeta() and be immediately overridden.
    await Promise.resolve();
    if (myGen !== _generation) return;
    const btn = document.getElementById('mergeBtn');
    if (btn && btn._ocrBound) { btn.disabled = true; btn.textContent = t('ocr_analysing_short'); }

    await loadPdfJs();
    if (myGen !== _generation) return;

    let pdfDoc;
    try {
      // up to 3 pages are looked at: the file read in pieces (pdfRange.js),
      // not a copy of it all
      pdfDoc = await getDocumentFromFile(file, { isEvalSupported: false, verbosity: 0, disableJavaScript: true, ignoreEncryption: true }).promise;

      // Sample up to 3 pages per-page to detect hybrid PDFs.
      // A document-level total was wrong: a hybrid with a text page 1 (200 chars)
      // and a scanned page 2 (0 chars) would sum ≥ 100 → wrongly classified as
      // text PDF → page 2 scanned content silently lost.
      // Now: _isTextPdf = true only when ALL sampled pages clear the threshold.
      // Hybrid PDFs (mixed) → _isTextPdf = false → OCR path with per-page logic.
      const samplePages = Math.min(3, pdfDoc.numPages);
      let allPagesHaveText = true;
      for (let p = 1; p <= samplePages; p++) {
        const pg = await pdfDoc.getPage(p);
        const tc = await pg.getTextContent();
        const chars = tc.items.reduce((s, i) => s + i.str.trim().length, 0);
        if (chars < TEXT_CHAR_THRESHOLD) { allPagesHaveText = false; break; }
      }
      _isTextPdf = allPagesHaveText;
    } finally {
      pdfDoc?.destroy();
    }

    if (myGen !== _generation) return;

    // Auto-load Tesseract only for scanned PDFs — text PDFs never need it
    if (!_isTextPdf) await _autoLoadIfInstalled();

    if (myGen !== _generation) return;

    _loading = false;
    _renderUI(container);
    _syncBtnLabel();
  } catch (err) {
    if (myGen !== _generation) return;
    _loading = false;
    if (_isPasswordError(err)) {
      container.innerHTML = _errorHTML(
        t('ocr_password_protected_msg'),
        t('ocr_password_protected_title')
      );
    } else {
      container.innerHTML = _errorHTML(err.message);
    }
    const btn = document.getElementById('mergeBtn');
    if (btn && btn._ocrBound) {
      btn.disabled = false;
      _syncBtnLabel();
    }
  }
}

// ── UI rendering ─────────────────────────────────────────────────────────────
function _langSelectHTML() {
  const autoLabel = _detectedLang
    ? t('ocr_auto_detected', { lang: _getLangName(_detectedLang) })
    : t('ocr_auto_recommended');
  const euOptions = OCR_LANGUAGES.european
    .map(l => `<option value="${l.code}"${_selectedLang === l.code ? ' selected' : ''}>${l.name} &middot; ${l.size}</option>`)
    .join('\n        ');
  const cxOptions = OCR_LANGUAGES.complex
    .map(l => `<option value="${l.code}"${_selectedLang === l.code ? ' selected' : ''}>${l.name} &middot; ${l.size}</option>`)
    .join('\n        ');

  return `
  <div id="ocrLangBlock" style="margin-top:12px;padding:14px;border:1px solid var(--border);border-radius:10px;background:var(--surface);">
    <label for="ocrLangSelect" style="display:block;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:.4px;color:var(--text3);margin-bottom:8px;">
      ${t('ocr_lang_doc')}
    </label>
    <select id="ocrLangSelect" style="width:100%;padding:10px 12px;border:1.5px solid var(--border);border-radius:8px;background:var(--surface);color:var(--text);font-size:15px;font-family:inherit;margin-bottom:0;cursor:pointer;">
      <option value="auto"${_selectedLang === 'auto' ? ' selected' : ''}>${autoLabel}</option>
      <optgroup label="${t('ocr_lang_group_eu')}">
        ${euOptions}
      </optgroup>
      <optgroup label="${t('ocr_lang_group_complex')}">
        ${cxOptions}
      </optgroup>
    </select>
    <div id="langInfoBlock" style="display:none;margin-top:10px;"></div>
  </div>`;
}

function _txtCheckboxHTML() {
  // Each row is a single <label> (not a <div> + separate <input>/<label for>) so
  // the WHOLE row is the tap target, not just the 14-16px checkbox glyph itself —
  // that raw-checkbox-only version measured 144x20px, below WCAG 2.5.8's 24px
  // minimum (confirmed live via a real accessibility audit).
  return `
  <div style="margin-top:10px;display:flex;flex-direction:column;gap:4px;">
    <label style="display:flex;align-items:center;gap:8px;min-height:24px;cursor:pointer;">
      <input type="checkbox" id="ocrTxtCheck" style="width:18px;height:18px;flex-shrink:0;cursor:pointer;accent-color:var(--green);">
      <span style="font-size:13px;color:var(--text2);">${t('ocr_txt_checkbox')}</span>
    </label>
    <label style="display:flex;align-items:center;gap:8px;min-height:24px;margin-left:24px;cursor:pointer;">
      <input type="checkbox" id="ocrHeaderCheck" style="width:16px;height:16px;flex-shrink:0;cursor:pointer;accent-color:var(--green);">
      <span style="font-size:12px;color:var(--text3);">${t('ocr_txt_header_checkbox')}</span>
    </label>
  </div>`;
}

function _renderUI(container) {
  if (_isTextPdf) {
    container.innerHTML = `
      <div style="padding:16px;border:1px solid var(--green);border-radius:10px;background:var(--surface);">
        <p style="margin:0 0 12px;font-size:14px;color:var(--text);">
          &#x2713; ${t('ocr_has_text_layer')}
        </p>
        ${_txtCheckboxHTML()}
      </div>`;
    _bindCheckbox();
    return;
  }


  // No separate install step: the main button downloads the engine itself
  // (it used to stop at "Install OCR engine first" — a second button for a
  // 0.6 s script load; the model download happens in the run either way).
  // A returning user's cached engine says so; a first run says what comes.
  container.innerHTML = `
    <div id="ocrInstallBlock" style="padding:16px;border:1px solid var(--border);border-radius:10px;background:var(--surface);">
      <p style="margin:0 0 12px;font-size:14px;color:var(--text);">${t('ocr_scanned_needs_ocr')}</p>
      <div id="ocrReadyMsg" style="padding:10px 14px;border:1px solid var(--green);border-radius:8px;font-size:13px;color:var(--text);background:var(--surface);">
        ${_ocrReady ? `&#x2713; ${t('ocr_ready_msg')}` : t('ocr_first_run_note')}
      </div>
      ${_langSelectHTML()}
      ${_txtCheckboxHTML()}
    </div>`;
  _bindLangSelect();
  _bindCheckbox();
}

function _bindCheckbox() {
  const cb = document.getElementById('ocrTxtCheck');
  if (cb) {
    cb.checked = _downloadAsTxt;
    cb.addEventListener('change', () => { _downloadAsTxt = cb.checked; });
  }
  const cbH = document.getElementById('ocrHeaderCheck');
  if (cbH) {
    cbH.checked = _includeTxtHeader;
    cbH.addEventListener('change', () => { _includeTxtHeader = cbH.checked; });
  }
}

function _bindLangSelect() {
  const sel = document.getElementById('ocrLangSelect');
  if (!sel) return;
  sel.value = _selectedLang;
  // Show info immediately if a complex lang is already the active selection on this render
  // (e.g. set by auto-detection or the "continue anyway" escape hatch before this binds)
  const initComplex = _selectedLang !== 'auto' && OCR_LANGUAGES.complex.find(l => l.code === _selectedLang);
  if (initComplex) _showLangInfo(initComplex);
  sel.addEventListener('change', e => {
    const val = e.target.value;
    _selectedLang = val;
    if (val !== 'auto') {
      try { localStorage.setItem('pdfree_ocr_lang', val); } catch { /* private browsing */ }
    }
    const complexLang = val !== 'auto' && OCR_LANGUAGES.complex.find(l => l.code === val);
    if (complexLang) {
      _showLangInfo(complexLang);
    } else {
      _hideLangInfo();
    }
  });
}

// Returns true if a successful OCR run with this language was previously completed.
// Approximates Tesseract's browser cache state — if cache is cleared, model re-downloads.
function _isLangInstalled(code) {
  try { return localStorage.getItem(`pdfree_ocr_lang_${code}`) === '1'; } catch { return false; }
}

// Returns the last language the user confirmed/used, or null.
// Used as a weak heuristic when auto-detection falls back to 'eng' (inconclusive).
function _readLastLang() {
  try { return localStorage.getItem('pdfree_ocr_last_lang'); } catch { return null; }
}

function _showLangInfo(lang) {
  const block = document.getElementById('langInfoBlock');
  if (!block) return;
  const installed = _isLangInstalled(lang.code);
  const lines = [];
  if (installed) {
    lines.push(`<p style="margin:0;font-size:12px;color:var(--green-text);">✓ ${t('ocr_lang_installed', { lang: lang.name })}</p>`);
  } else {
    lines.push(`<p style="margin:0;font-size:12px;color:var(--text3);">ⓘ ${t('ocr_lang_download_note', { size: lang.size })}</p>`);
  }
  if (CJK_LANGS.has(primaryScript(lang.code))) {
    lines.push(`<p style="margin:6px 0 0;font-size:12px;color:var(--text3);">${t('ocr_cjk_note')}</p>`);
  }
  block.innerHTML = lines.join('');
  block.style.display = '';
}

function _hideLangInfo() {
  const block = document.getElementById('langInfoBlock');
  if (block) { block.style.display = 'none'; block.innerHTML = ''; }
}

// ── Main button binding ──────────────────────────────────────────────────────
function _syncBtnLabel() {
  const btn = document.getElementById('mergeBtn');
  if (!btn || !btn._ocrBound) return;
  btn.disabled = false;
  btn.textContent = _isTextPdf ? '✓ Download PDF' : '🔍 Make PDF Searchable';
}

function _bindMergeBtn() {
  const btn = document.getElementById('mergeBtn');
  if (!btn || btn._ocrBound) return;
  btn._ocrBound = true;

  // Capture phase so this fires before app.js bubble-phase listener,
  // allowing stopImmediatePropagation to prevent doProcess (stub runner).
  btn.addEventListener('click', async e => {
    if (btn.disabled) return; // guard: absorb queued duplicate tap events
    if (!_file) return;
    const mode = btn.dataset.mode || 'process';
    if (mode === 'reset') return;

    // Analysis still running — user clicked too early.
    if (_loading) {
      _showToast(t('val_analysing_pdf'));
      e.stopImmediatePropagation();
      return;
    }

    e.stopImmediatePropagation();

    // the button of every other tool: filled as the work goes, the time it
    // has taken and about how long is left (ui.js) — OCR's said only its step
    setButtonProcessing();
    btn.classList.add('ocr-btn--busy');
    // Self-managed: app.js's tool funnel (Tool Start/Success/Error) never saw
    // OCR — 54 opens from China in a month and no outcome either way.
    trackToolStart('ocr');
    const bar = document.getElementById('progressBar');
    if (bar) bar.hidden = false;
    showCancelBtn();
    _updateProgress(3, t('ocr_starting'));

    try {
      if (_isTextPdf) {
        _updateProgress(10, t('ocr_preparing'));
        // Already has a text layer on every page — no OCR needed. The PDF
        // itself is already searchable, so it's the primary output (matches
        // what every other OCR tool returns); .txt stays an optional extra
        // via the same checkbox used in the OCR branch below.
        const originalBytes = await _file.arrayBuffer();
        _lastResultBlob = new Blob([originalBytes], { type: 'application/pdf' });
        _lastResultName = _file.name.replace(/\.pdf$/i, '_searchable.pdf');
        if (_downloadAsTxt) {
          const rawText = await _extractTextDirect(_file);
          const pageCount = rawText.split('--- Page ').length - 1;
          const text = _applyHeader(rawText, _file, pageCount);
          _downloadText(text, _file.name);
        }
        // _showSuccess handles the main PDF auto-download via _lastResultBlob
        trackToolSuccess('ocr', { outputSize: _lastResultBlob.size });
        _showSuccess(t('ocr_already_had_text'));
      } else {
        const myGen = ++_generation;
        // On the SPA home page pdf-lib is already preloaded (no-op below); on
        // standalone tool pages (e.g. /ocr-pdf/) it isn't, so fetch it from CDN
        // now, in parallel with the OCR pass, so it's ready by the time we
        // need it to build the output PDF a few seconds from now.
        const pdfLibPromise = loadPdfLib();
        const { ocrPages, fullText, avgConfidence } = await _runOcr(_file, myGen);
        if (myGen !== _generation) return;
        _updateProgress(95, t('ocr_building_searchable'));
        _setBtnProgress(t('ocr_building_pdf_short'));
        const usedLang = _detectedLang ?? _selectedLang;
        // Mark language model as installed — next visit shows "✓ installed" instead of download notice
        if (usedLang && usedLang !== 'auto') {
          try { localStorage.setItem(`pdfree_ocr_lang_${usedLang}`, '1'); } catch { /* private browsing */ }
          try { localStorage.setItem('pdfree_ocr_last_lang', usedLang); } catch { /* private browsing */ }
        }
        await pdfLibPromise;
        const pdfBytes = await _buildSearchablePdf(_file, ocrPages, usedLang);
        _lastResultBlob = new Blob([pdfBytes], { type: 'application/pdf' });
        _lastResultName = _file.name.replace(/\.pdf$/i, '_searchable.pdf');
        // Secondary .txt alongside the searchable PDF — separate optional file
        if (_downloadAsTxt && fullText) {
          const txtWithHeader = _applyHeader(fullText, _file, ocrPages.length);
          _downloadText(txtWithHeader, _file.name);
        }
        // _showSuccess handles the main PDF auto-download via _lastResultBlob
        const qualityLabel = _ocrQualityLabel(avgConfidence, usedLang);
        trackToolSuccess('ocr', { outputSize: _lastResultBlob.size });
        _showSuccess(t('ocr_searchable_saved', { quality: qualityLabel }));
        if (_selectedLang === 'auto') _showLangRetry(usedLang);
      }
    } catch (err) {
      // the person said no to the long-document question: a cancel, not an
      // error ("unknown: Cancelled by user." in the error log, 2026-10)
      if (err.code === 'cancelled') { trackToolCancel('ocr'); return; }
      _showToast(t('ocr_error_prefix', { msg: err.message }));
      // the size limit is a refusal of its own, not an unknown error in each
      // locale's words (4 people in 6 days, 4 languages, 2026-10-21..27)
      trackToolError('ocr', err.code ?? `unknown: ${String(err.message).slice(0, 60)}`);
    } finally {
      btn.classList.remove('ocr-btn--busy');
      hideProgress();
      if (bar) bar.hidden = true;
      hideCancelBtn();
      setButtonReady(t('ocr_processing'));
      _syncBtnLabel();
    }
  }, true);
}

function _showSuccess(desc) {
  const sc = document.getElementById('successCard');
  if (!sc) return;

  sc.style.display = 'block';
  const title = document.getElementById('successTitle');
  if (title) title.textContent = t('prog_done');
  const descEl = document.getElementById('successDesc');
  if (descEl) descEl.textContent = desc;

  if (!_lastResultBlob || !_lastResultName) {
    sc.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    return;
  }

  // Auto-download — consistent with all other tools.
  // Blob URL is created fresh each time so re-downloads always work.
  const autoUrl = URL.createObjectURL(_lastResultBlob);
  const autoA   = document.createElement('a');
  autoA.href     = autoUrl;
  autoA.download = _lastResultName;
  document.body.appendChild(autoA);
  autoA.click();
  document.body.removeChild(autoA);
  setTimeout(() => URL.revokeObjectURL(autoUrl), 10000);

  // Show auto-download hint. Truncated for DISPLAY only — see app.js's
  // _handleSuccess() for why (matches it so this independent path doesn't diverge).
  const _displayName = truncateMiddle(_lastResultName);
  const hint = document.getElementById('successAutoHint');
  if (hint) { hint.textContent = t('auto_download_hint', { filename: _displayName }); hint.style.display = ''; }

  // Second, more transient confirmation channel — matches app.js's shared
  // _handleSuccess() so OCR's independent success path doesn't diverge.
  setTimeout(() => _showToast(t('download_toast', { filename: _displayName })), 400);

  // Self-managed tool — never fires pdfree:success, so app.js's own
  // _handleSuccess() never wires #shareBtn for OCR. Wire it directly here.
  wireShareButton(_lastResultBlob, _lastResultName);

  // Wire "Download again" fallback button
  const dlBtn = document.getElementById('downloadBtn');
  if (dlBtn) {
    dlBtn.disabled      = false;
    dlBtn.style.opacity = '';
    dlBtn.textContent   = t('download_again');
    dlBtn.onclick = () => {
      if (!_lastResultBlob) return;
      const url = URL.createObjectURL(_lastResultBlob);
      const a   = document.createElement('a');
      a.href     = url;
      a.download = _lastResultName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      // 1.5s grace period matches app.js — gives OS time to initiate the download
      // before disabling the button and showing the privacy-cleared banner.
      setTimeout(() => {
        const banner = document.getElementById('privacyCleared');
        if (banner) banner.classList.add('visible');
        dlBtn.textContent   = t('saved_device');
        dlBtn.disabled      = true;
        dlBtn.style.opacity = '0.5';
      }, 1500);
    };
  }

  // Next steps block — shown after every successful OCR
  let nextSteps = sc.querySelector('.ocr-next-steps');
  if (!nextSteps) {
    nextSteps = document.createElement('div');
    nextSteps.className = 'ocr-next-steps';
    nextSteps.style.cssText = 'margin-top:16px;padding-top:14px;border-top:1px solid var(--border);font-size:13px;';
    nextSteps.innerHTML = `
      <div style="font-weight:600;color:var(--text2);margin-bottom:10px;">${t('ocr_next_steps_title')}</div>
      <div style="display:flex;flex-direction:column;gap:8px;">
        <a href="${_nextStepHref('pdf2word')}" data-handoff style="display:flex;align-items:center;gap:8px;color:var(--green-text);text-decoration:none;font-weight:500;">
          <span style="font-size:16px">📝</span> ${t('ocr_next_word')}
        </a>
        <a href="${_nextStepHref('split')}" data-handoff style="display:flex;align-items:center;gap:8px;color:var(--green-text);text-decoration:none;font-weight:500;">
          <span style="font-size:16px">✂️</span> ${t('ocr_next_split')}
        </a>
        <a href="${_nextStepHref('compress')}" data-handoff style="display:flex;align-items:center;gap:8px;color:var(--green-text);text-decoration:none;font-weight:500;">
          <span style="font-size:16px">🗜️</span> ${t('ocr_next_compress')}
        </a>
      </div>`;
    // OCR is self-managed and never fires pdfree:success, so the global
    // handoff click interceptor in app.js has no blob to save. We wire it
    // here directly against _lastResultBlob (the searchable PDF only).
    nextSteps.addEventListener('click', e => {
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
      const link = e.target.closest('a[data-handoff]');
      if (!link || !_lastResultBlob) return;
      e.preventDefault();
      saveHandoff(_lastResultBlob, _lastResultName, 'ocr', link.href)
        .catch(() => {})
        .then(() => { location.href = link.href; });
    });

    sc.appendChild(nextSteps);
  }

  sc.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// After an auto-detected run: the language it was read in, and one-click
// re-runs in the other languages the document may be in — detection's runners-up,
// the site's language, English.
function _showLangRetry(usedLang) {
  const sc = document.getElementById('successCard');
  if (!sc) return;
  sc.querySelector('.ocr-lang-retry')?.remove();
  const known = new Set([...OCR_LANGUAGES.european, ...OCR_LANGUAGES.complex].map(l => l.code));
  const alts = [...new Set([..._altLangs, ocrLangForLocale(getLang()), 'eng'])]
    .filter(code => code && code !== usedLang && known.has(code)).slice(0, 3);
  if (!alts.length) return;
  const box = document.createElement('div');
  box.className = 'ocr-lang-retry';
  box.style.cssText = 'padding:12px 28px;border-top:1px solid var(--border);background:var(--surface);font-size:13px;color:var(--text2);';
  box.textContent = t('ocr_wrong_lang', { lang: _getLangName(usedLang) });
  const row = document.createElement('div');
  row.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;';
  for (const code of alts) {
    const b = document.createElement('button');
    b.type = 'button';
    b.style.cssText = 'min-height:44px;padding:8px 14px;border:1.5px solid var(--border);border-radius:8px;background:var(--surface);color:var(--text);font:inherit;font-size:14px;cursor:pointer;';
    b.textContent = _getLangName(code);
    b.addEventListener('click', () => {
      _selectedLang = code;
      const sel = document.getElementById('ocrLangSelect');
      if (sel) sel.value = code;
      sc.style.display = 'none';
      box.remove();
      document.getElementById('mergeBtn')?.click();
    });
    row.appendChild(b);
  }
  box.appendChild(row);
  sc.querySelector('.success-top')?.after(box);
}

// ── TXT header ───────────────────────────────────────────────────────────────
function _buildTxtHeader(file, pageCount) {
  const date = new Date().toISOString().slice(0, 10);
  return t('ocr_txt_header', { name: file.name, pages: pageCount, date });
}

function _applyHeader(text, file, pageCount) {
  if (!_includeTxtHeader) return text;
  return _buildTxtHeader(file, pageCount) + text;
}

// ── OCR pipeline ─────────────────────────────────────────────────────────────
// Resolution, preprocessing, language detection and recognition live in
// js/ocrEngine.js (shared with PDF→Word); this file drives them for the tool.
const MAX_FILE_MB  = maxFileMb('ocr');
// Mobile Safari aggressively kills tabs under memory pressure.
// Limit page count on iOS/iPadOS to prevent mid-job tab termination.
// Users can still OCR longer documents by splitting the PDF first.
const MAX_PAGES_IOS = 30;

// OCR pipeline:
//   open PDF → text-layer check (skip OCR if found) → resolve language
//   (manual pick, or 'auto': detectOcrLanguage — if inconclusive, abort and ask
//   the user) → createOcrWorker (a new one for a detected language) → per page: recognizePage
//   (render, counter-rotate, Enhance, recognize, confidence
//   gate) → build searchable PDF (+ optional .txt export).
async function _runOcr(file, gen) {
  if (file.size > MAX_FILE_MB * 1024 * 1024) {
    throw Object.assign(new Error(
      t('ocr_too_large_for_ocr', { mb: Math.round(file.size / 1024 / 1024), max: MAX_FILE_MB })
    ), { code: 'file_too_large' });
  }

  _updateProgress(5, t('p2j_loading_engine'));
  _setBtnProgress(t('ocr_loading_short'));
  await loadPdfJs();

  _updateProgress(8, t('ocr_reading_pdf'));
  const buf    = await file.arrayBuffer();
  let pdfDoc;
  try {
    pdfDoc = await window.pdfjsLib.getDocument({ isEvalSupported: false,
      data: new Uint8Array(buf), verbosity: 0, disableJavaScript: true, ignoreEncryption: true,
    }).promise;
  } catch (err) {
    if (_isPasswordError(err)) {
      throw Object.assign(new Error(t('ocr_password_protected_inline'), { cause: err }), { code: 'password_protected' });
    }
    throw new Error(t('ocr_could_not_open', { msg: err.message }), { cause: err });
  }
  _updateProgress(11, t('ocr_pdf_opened', { n: pdfDoc.numPages }));

  // Guard: warn and cap on Mobile Safari to avoid tab kill under memory pressure
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
  if (isIos && pdfDoc.numPages > MAX_PAGES_IOS) {
    const proceed = window.confirm(
      t('ocr_ios_confirm', { n: pdfDoc.numPages, max: MAX_PAGES_IOS })
    );
    if (!proceed) {
      pdfDoc.destroy();
      throw Object.assign(new Error(t('ocr_cancelled_by_user')), { code: 'cancelled' });
    }
  }

  // Resolve language: auto-detection or user-chosen
  let resolvedLang = _selectedLang === 'auto' ? 'eng' : _selectedLang;

  // Stage 1 — the engine, downloaded on the first run only (~4 MB with the
  // English model; another language's model 0.4–2.6 MB more).
  if (!window.Tesseract) {
    _updateProgress(12, t('ocr_loading_engine_first'));
    _setBtnProgress(t('ocr_initializing_short'));
    await loadTesseract();
    _ocrReady = true;
    try { localStorage.setItem('pdfree_ocr_installed', '1'); } catch { /* private browsing */ }
  }

  let worker;
  const workers = [];   // the extra lanes' workers (see ocrLanes below)
  try {
  _updateProgress(13, t('ocr_initializing_engine'));
  _setBtnProgress(t('ocr_initializing_short'));
  // Always start with resolved lang (eng for auto); switch after detection if needed
  // Model download progress moves the bar forward through 13–15 % with the
  // percentage in the label (it used to jump back to 0–15 % of the bar).
  let pagePhase = null;   // { done, total } while the pages are read
  // A page's own progress moves the bar within that page's share of the
  // document, forward only, and leaves the label ("page 5 of 20 · 2 min
  // left") as it is. It set the whole bar to the page's 0–100 % and the label
  // to "Recognizing text": the bar ran to 100 % on every page and fell back,
  // the time left went away — 10 of 24 people who left OCR in 30 days left at
  // 100 %, none with a result (2027-01-03). Before the pages (the language
  // being found) it stays where it is.
  const logger = m => {
    if (m.status === 'recognizing text') {
      if (pagePhase) _updateProgress(Math.min(90, 15 + Math.round((pagePhase.done + m.progress) / pagePhase.total * 75)));
    } else if (m.status && m.progress != null) {
      _updateProgress(13 + Math.round(m.progress * 2), t('ocr_loading_lang_pct', { lang: _getLangName(resolvedLang), pct: Math.round(m.progress * 100) }));
    }
  };
  worker = await createOcrWorker(resolvedLang, logger);

  // Auto-detection: sample document, detect dominant script, switch if needed
  if (_selectedLang === 'auto') {
    const cacheKey = _file ? `${_file.name}:${_file.size}` : null;
    let cached = cacheKey ? _langCache.get(cacheKey) : null;
    let detection;
    if (cached) {
      detection = cached;
    } else {
      _updateProgress(14, t('ocr_detecting_lang'));
      const t0 = Date.now();
      detection = await detectOcrLanguage(pdfDoc, worker, { hint: ocrLangForLocale(getLang()), prefer: ocrProbesForBrowser() });
      const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
      const switchedNote = detection.metrics.switched
        ? t('ocr_switched_from', { lang: _getLangName(detection.metrics.initial) })
        : '';
      _updateProgress(15, t('ocr_detected_in', { lang: _getLangName(detection.lang), elapsed, switched: switchedNote }));
      if (cacheKey) _langCache.set(cacheKey, detection);
    }
    _detectedLang = detection.lang;
    resolvedLang  = detection.lang;
    // Update dropdown label to show detection result
    const sel = document.getElementById('ocrLangSelect');
    if (sel && sel.options[0]) {
      const uncertain = !detection.confident ? t('ocr_uncertain_suffix') : '';
      sel.options[0].textContent = t('ocr_auto_detected', { lang: _getLangName(detection.lang) }) + uncertain;
    }
    // Unsure or not, OCR runs in the best guess: stopping to ask lost a third
    // of the people asked (Analytics, 2026-10-16), and the guess was right on
    // most of them. The result offers the other likely languages for one-click
    // re-runs (_showLangRetry).
    _altLangs = detection.alternatives ?? [];
    // A new worker for a detected non-English model (see detectOcrLanguage)
    if (detection.lang !== 'eng') {
      _updateProgress(15, t('ocr_loading_lang_model', { lang: _getLangName(detection.lang) }));
      await worker.terminate();
      worker = null;
      worker = await createOcrWorker(detection.lang, logger);
    }
  }

  paddleWarm(resolvedLang);
  const langLabel = _getLangName(resolvedLang);

  const total      = isIos ? Math.min(pdfDoc.numPages, MAX_PAGES_IOS) : pdfDoc.numPages;
  const ocrPages      = [];
  const txtPages      = [];
  const pageErrors    = [];
  let   confSum       = 0;
  let   confCount     = 0;
  const pageDurationsMs = [];

  // Pages are read `lanes` at a time, each lane on its own Tesseract worker
  // (ocrLanes: 1 on phones, 2–3 on a desktop). OCR took up to 2.8 h for one
  // file and people cancelled after 6 min … 2.7 h (Analytics, 2026-11-17).
  // Lane 0 starts at once on the worker made above; the others join as their
  // workers load. Results are kept by page number and joined in page order.
  const lanes      = ocrLanes(resolvedLang);
  workers.push(worker);
  const byPage     = new Array(total + 1);
  const retryPages = [];
  let nextPage = 1, donePages = 0;
  pagePhase = { done: 0, total };

  const readPage = async (w, p) => {
    const page = await pdfDoc.getPage(p);
    // Per-page hybrid detection: if this page already has a text layer,
    // extract it directly instead of running Tesseract. This handles hybrid
    // PDFs (e.g. text cover page + scanned appendix) without losing content.
    const tc = await page.getTextContent();
    const pageChars = tc.items.reduce((sum, i) => sum + i.str.trim().length, 0);
    if (pageChars >= TEXT_CHAR_THRESHOLD) {
      const lines = [];
      for (const item of tc.items) {
        if (!item.str.trim()) continue;
        const iy = Math.round(item.transform[5]);
        const last = lines[lines.length - 1];
        if (last && Math.abs(last.y - iy) <= 4) { last.words.push(item.str); }
        else { lines.push({ y: iy, words: [item.str] }); }
      }
      lines.sort((x, y) => y.y - x.y);
      // Not an OCR page — the page already has a text layer, left unchanged
      byPage[p] = { txt: `--- Page ${p} ---\n${lines.map(l => l.words.join(' ')).join('\n').trim()}` };
      return;
    }
    const rec = await recognizePage(w, page, resolvedLang);
    for (const word of rec.words) { confSum += word.confidence; confCount++; }
    // Store viewport transform — used in _buildSearchablePdf to map canvas→PDF coords
    // correctly for any page rotation (0, 90, 180, 270°)
    byPage[p] = {
      txt: `--- Page ${p} ---\n${rec.text}`,
      ocr: { pageNum: p, lines: rec.lines, canvasW: rec.canvasW, canvasH: rec.canvasH,
             vpTransform: rec.vpTransform, rotation: rec.rotation },
    };
  };

  const showProgress = () => {
    const p = Math.min(total, donePages + 1);
    let etaSuffix = '';
    if (pageDurationsMs.length > 0) {
      const avgMs = pageDurationsMs.reduce((sum, ms) => sum + ms, 0) / pageDurationsMs.length;
      const remainMs = avgMs * (total - donePages) / workers.length;
      etaSuffix = remainMs >= 60000
        ? t('ocr_eta_min', { n: Math.ceil(remainMs / 60000) })
        : t('ocr_eta_sec', { n: Math.round(remainMs / 1000) });
    }
    _updateProgress(15 + Math.round(donePages / total * 75), t('ocr_page_progress', { p, total, lang: langLabel, eta: etaSuffix }));
  };

  const runLane = async w => {
    // Bail early if user started a new OCR (new file selected or button re-clicked)
    while (nextPage <= total && gen === _generation) {
      const p = nextPage++;
      showProgress();
      const t0 = Date.now();
      try {
        await readPage(w, p);
      } catch (pageErr) {
        // One bad page must not kill the whole job. Out of memory with
        // pages read at once: read it again alone after the others.
        if (workers.length > 1 && /memory|allocat|RangeError/i.test(String(pageErr?.message ?? pageErr))) retryPages.push(p);
        else pageErrors.push({ page: p, error: pageErr.message });
      } finally {
        pageDurationsMs.push(Date.now() - t0);
        donePages++;
        pagePhase.done = donePages;
      }
    }
  };

  const laneRuns = [runLane(worker)];
  for (let i = 1; i < lanes; i++) {
    laneRuns.push(createOcrWorker(resolvedLang)
      .then(w => { workers.push(w); return runLane(w); })
      .catch(() => { /* fewer lanes: the others carry on */ }));
  }
  await Promise.all(laneRuns);
  for (const p of retryPages) {
    if (gen !== _generation) break;
    try { await readPage(worker, p); } catch (pageErr) { pageErrors.push({ page: p, error: pageErr.message }); }
  }
  pageErrors.sort((x, y) => x.page - y.page);
  for (let p = 1; p <= total; p++) {
    if (!byPage[p]) continue;
    txtPages.push(byPage[p].txt);
    if (byPage[p].ocr) ocrPages.push(byPage[p].ocr);
  }

  if (gen === _generation) _updateProgress(92, t('ocr_complete'));

  // Surface per-page failures as a non-fatal warning toast
  if (pageErrors.length > 0) {
    const nums = pageErrors.map(e => e.page).join(', ');
    _showToast(t('warn_page_fail', { page: nums, msg: pageErrors[0].error }));
  }

  const avgConfidence = confCount > 0 ? Math.round(confSum / confCount) : null;
  return { ocrPages, fullText: txtPages.join('\n\n'), avgConfidence };
  } finally {
    // Always terminate — prevents thread leak if recognize() or render() throws
    await Promise.all([...new Set([worker, ...workers])].map(w => w?.terminate()));
    pdfDoc.destroy();
  }
}

function _getLangName(code) {
  const all = [...OCR_LANGUAGES.european, ...OCR_LANGUAGES.complex];
  const found = all.find(l => l.code === code);
  return found ? found.name : code;
}

function _ocrQualityLabel(avgConf, lang) {
  if (avgConf === null) return '';
  if (COMPLEX_LANGS.has(primaryScript(lang))) {
    // Complex-script confidence is structurally lower even for correct text.
    // Show the raw number with an honest note so users aren't misled.
    return t('ocr_quality_complex', { pct: avgConf, lang: _getLangName(lang) });
  }
  let tier;
  if (avgConf >= 90)      tier = t('ocr_quality_excellent', { pct: avgConf });
  else if (avgConf >= 80) tier = t('ocr_quality_good', { pct: avgConf });
  else if (avgConf >= 60) tier = t('ocr_quality_fair', { pct: avgConf });
  else                    tier = t('ocr_quality_poor', { pct: avgConf });
  return t('ocr_quality_prefix', { tier });
}

// ── Direct text extraction (text-layer PDFs) ─────────────────────────────────
async function _extractTextDirect(file) {
  if (file.size > MAX_FILE_MB * 1024 * 1024) {
    throw Object.assign(new Error(
      t('ocr_file_too_large_extract', { mb: Math.round(file.size / 1024 / 1024), max: MAX_FILE_MB })
    ), { code: 'file_too_large' });
  }
  await loadPdfJs();
  const buf    = await file.arrayBuffer();
  const pdfDoc = await window.pdfjsLib.getDocument({ isEvalSupported: false,
    data: new Uint8Array(buf), verbosity: 0, disableJavaScript: true, ignoreEncryption: true,
  }).promise;

  const texts = [];
  const total = pdfDoc.numPages;
  for (let p = 1; p <= total; p++) {
    _updateProgress(Math.round(p / total * 90), t('ocr_extracting_page', { p, total }));
    const page = await pdfDoc.getPage(p);
    const tc   = await page.getTextContent();
    // Group items into lines by Y position (items within 4pt of same baseline → same line).
    // 4pt tolerance handles baseline variation in real PDFs without merging adjacent lines.
    const lines = [];
    for (const item of tc.items) {
      if (!item.str.trim()) continue;
      const iy = Math.round(item.transform[5]);
      const last = lines[lines.length - 1];
      if (last && Math.abs(last.y - iy) <= 4) {
        last.words.push(item.str);
      } else {
        lines.push({ y: iy, words: [item.str] });
      }
    }
    // Sort lines top-to-bottom (higher Y = higher on page in PDF coords)
    lines.sort((a, b) => b.y - a.y);
    const text = lines.map(l => l.words.join(' ')).join('\n');
    texts.push(`--- Page ${p} ---\n${text.trim()}`);
  }
  pdfDoc.destroy();
  _updateProgress(100, t('ocr_done'));
  return texts.join('\n\n');
}

// ── Canvas preprocessing ──────────────────────────────────────────────────────

// ── Searchable PDF builder ────────────────────────────────────────────────────

// Languages with letters outside Windows-1252, which Helvetica can't write:
// other scripts, and Latin ones with their own letters (Polish ł, Turkish ş,
// Vietnamese ơ, Uzbek ʻ).
const NON_LATIN_LANGS = new Set(['ara', 'fas', 'heb', 'jpn', 'chi_sim', 'chi_tra', 'kor', 'hin', 'tha', 'rus', 'pol', 'tur', 'vie', 'uzb']);

// Noto Sans TTFs, served from pdfree.io: the Google Fonts files (variable fonts)
// copied as is — provenance and sha256 in js/vendor/SOURCE.txt. IndexedDB keys
// them by language, so a font a browser already has from Google is kept.
// pdf-lib requires TTF or OTF — WOFF/WOFF2 cannot be embedded.
const _noto = name => new URL(`./vendor/noto/${name}.ttf`, import.meta.url).href;
const NOTO_FONT_URLS = {
  ara:     _noto('notosansarabic-v33'),
  fas:     _noto('notosansarabic-v33'),
  jpn:     _noto('notosansjp-v56'),
  chi_sim: _noto('notosanssc-v40'),
  chi_tra: _noto('notosanstc-v39'),
  kor:     _noto('notosanskr-v39'),
  hin:     _noto('notosansdevanagari-v30'),
  tha:     _noto('notosansthai-v29'),
  heb:     _noto('notosanshebrew-v50'),
  // Cyrillic and extended Latin — Noto Sans covers both
  rus:     _noto('notosans-v42'),
  pol:     _noto('notosans-v42'),
  tur:     _noto('notosans-v42'),
  vie:     _noto('notosans-v42'),
  uzb:     _noto('notosans-v42'),
};

// In-memory cache of fetched Noto TTF bytes — avoids re-downloading on
// repeated exports within the same session (CJK fonts can be 10–17 MB).
const _notoFontCache = new Map();

// IndexedDB persistence for Noto fonts — survives page reloads.
// CJK users currently re-download 17 MB every session; IDB makes it one-time.
let _idbConn = null;
function _openFontIdb() {
  if (_idbConn) return _idbConn;
  _idbConn = new Promise((resolve, reject) => {
    const req = indexedDB.open('pdfree-ocr-fonts', 1);
    req.onupgradeneeded = e => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('fonts')) db.createObjectStore('fonts');
    };
    req.onsuccess    = e => resolve(e.target.result);
    req.onerror      = () => { _idbConn = null; reject(req.error); };
  });
  return _idbConn;
}
async function _idbGetFont(lang) {
  try {
    const db = await _openFontIdb();
    return new Promise(resolve => {
      const req = db.transaction('fonts', 'readonly').objectStore('fonts').get(lang);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror   = () => resolve(null);
    });
  } catch { return null; }
}
async function _idbSetFont(lang, bytes) {
  try {
    const db = await _openFontIdb();
    return new Promise(resolve => {
      const tx = db.transaction('fonts', 'readwrite');
      tx.objectStore('fonts').put(bytes, lang);
      tx.oncomplete = () => resolve();
      tx.onerror    = () => resolve();
    });
  } catch { /* ignore — IDB write failure is non-fatal */ }
}

// Register fontkit with pdf-lib so that custom TTF fonts can be embedded
// and subset (only used glyphs included — keeps file size small for CJK fonts).
// fontkit.umd.js exposes window.fontkit; must be loaded before this runs.
function _ensureFontkitRegistered(pdfDoc) {
  if (window.fontkit && !pdfDoc._fontkitRegistered) {
    pdfDoc.registerFontkit(window.fontkit);
    pdfDoc._fontkitRegistered = true;
  }
}

const _NO_SHAPING = Object.fromEntries(['ccmp', 'locl', 'isol', 'init', 'medi', 'med2', 'fina', 'fin2', 'fin3',
  'rlig', 'rclt', 'calt', 'liga', 'clig', 'dlig', 'mark', 'mkmk', 'kern', 'curs', 'ljmo', 'vjmo', 'tjmo']
  .map(tag => [tag, false]));

// Returns an embedded font for a NON_LATIN_LANGS language, null if it can't
// be had: the Noto Sans TTF from pdfree.io (js/vendor/noto/), fontkit registered, and
// embedded with subset:true so only the glyphs that actually appear in the
// document are included — prevents CJK fonts from inflating the output PDF by
// 10–18 MB.
async function _getFontForLang(pdfDoc, lang) {
  const url = NOTO_FONT_URLS[lang];
  try {
    let bytes = _notoFontCache.get(lang);
    if (!bytes) {
      // Try IndexedDB before hitting the network — one-time download per browser profile
      bytes = await _idbGetFont(lang);
      if (bytes) {
        _notoFontCache.set(lang, bytes);
      }
    }
    if (!bytes) {
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      bytes = await resp.arrayBuffer();
      _notoFontCache.set(lang, bytes);
      _idbSetFont(lang, bytes); // fire-and-forget — failure is non-fatal
    }
    // fontkit must be registered before embedFont can accept raw TTF bytes.
    // subset:true keeps only the glyphs that appear in the document — critical
    // for CJK fonts (Noto Sans SC is 17 MB full; a typical page uses <100 KB).
    await loadFontkit();
    _ensureFontkitRegistered(pdfDoc);
    // No shaping: the layer is invisible, only its text matters. Shaped,
    // Noto Sans Arabic draws a letter as a dotless base plus separate dots, so
    // the glyph → character map back is ambiguous — ت, ي and ن share one base
    // and "التنظيف" was extracted as "الينظيف" (2026-10-08). Each character
    // as its own nominal glyph maps back one to one.
    return await pdfDoc.embedFont(bytes, { subset: true, features: _NO_SHAPING });
  } catch {
    // CDN unreachable or embed failed: Helvetica writes the words it can.
    // The invisible text layer will not contain non-Latin glyphs, but the
    // PDF itself will not be corrupted.
    return null;
  }
}

// Invert a 6-element affine transform [a,b,c,d,e,f].
// Used to map canvas pixel coords back to PDF user-space coords — handles
// any page rotation (0/90/180/270°) without special-casing each angle.
function _invertTransform([a, b, c, d, e, f]) {
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-10) return null;
  return [d/det, -b/det, -c/det, a/det, (c*f - d*e)/det, (b*e - a*f)/det];
}

function _applyTransform([a, b, c, d, e, f], x, y) {
  return { x: a*x + c*y + e, y: b*x + d*y + f };
}

async function _buildSearchablePdf(file, ocrPages, lang, progress = _updateProgress) {
  if (!window.PDFLib) {
    throw new Error('pdf-lib not loaded — cannot build searchable PDF');
  }
  const {
    PDFDocument,
    pushGraphicsState, popGraphicsState, setTextRenderingMode, setCharacterSqueeze,
    TextRenderingMode, degrees,
  } = window.PDFLib;

  // Tr=3 (ISO 32000-1 §9.3.6): "neither fill nor stroke" — text goes into content
  // stream for search/copy but is never painted. We write it via pushOperators()
  // because the bundled pdf-lib.min.js ignores the renderingMode option in drawText.
  const TR_INVISIBLE = TextRenderingMode?.Invisible ?? 3;

  const buf    = await file.arrayBuffer();
  const pdfDoc = await PDFDocument.load(new Uint8Array(buf), { ignoreEncryption: true });
  // A two-language model ('ara+eng'): its script's font, and Helvetica for
  // the words it can write — by the whole code no font was found, and every
  // Arabic or Chinese word of the bilingual models was left out of the layer.
  const script     = primaryScript(lang ?? 'eng');
  const scriptFont = NON_LATIN_LANGS.has(script) ? await _getFontForLang(pdfDoc, script) : null;
  const helvetica  = await pdfDoc.embedFont(window.PDFLib.StandardFonts.Helvetica);
  const fontFor = text => {
    if (!scriptFont) return helvetica;
    try { helvetica.encodeText(text); return helvetica; } catch { return scriptFont; }
  };
  const pages  = pdfDoc.getPages();

  for (const { pageNum, lines, vpTransform, canvasH, rotation = 0 } of ocrPages) {
    const page = pages[pageNum - 1];
    if (!page) continue;

    const inv = vpTransform ? _invertTransform(vpTransform) : null;
    if (!inv) continue;

    // Open one graphics state scope per page: save current state, set Tr=3.
    // Every page.drawText() call below inherits Tr=3 through its own inner q/Q.
    page.pushOperators(
      pushGraphicsState(),
      setTextRenderingMode(TR_INVISIBLE),
    );

    // One baseline and one size per Tesseract line: the median of its words'
    // bottoms and heights. Placed each at its own box bottom, an Arabic line's
    // words sat up to 8pt apart (descenders), and readers split the line into
    // fragments — PDF→Word read 16% of a searchable Arabic scan (2026-10-08).
    // A space is drawn in the gap between two words, its own text show, so
    // copied and extracted text keeps word breaks: appended to a right-to-left
    // word, pdf.js dropped it and read "ماالفرقبين". Each word and each space
    // is squeezed or stretched (Tz) to its exact width on the scan — at the
    // font's own width, words overlapped their neighbours and readers saw no
    // gap, hence no space (the same fit Tesseract's own PDF output uses).
    // On a tilted page (a phone photo, 2.5°) the baseline slopes: level at the
    // median, a line's far end stood half a line off its text. The slope is the
    // page's: the median slope between two words of one line, 50pt or more
    // apart (word bottoms jump with descenders; a median doesn't).
    const squeezeTo = (font, text, size, width) => {
      const natural = font.widthOfTextAtSize(text, size);
      return natural > 0 ? Math.max(10, Math.min(1000, (width / natural) * 100)) : 100;
    };
    const median = vals => [...vals].sort((a, b) => a - b)[Math.floor(vals.length / 2)];
    // A page with /Rotate: lines laid out in the page as shown (y up, in pt)
    // and drawn turned with the page — laid out in its own space, each word
    // of a turned scan became a line of its own, sideways to the picture
    // (corpus class C1, 2026-10-18).
    const turned = rotation % 360 !== 0;
    const scale  = Math.hypot(vpTransform[0], vpTransform[1]);
    const toPage = (x, y) => (turned ? _applyTransform(inv, x * scale, canvasH - y * scale) : { x, y });
    const lineBoxes = lines.map(line => line.words.filter(w => w.kept && w.confidence >= 20).map(w => {
        const { x0, y0, x1, y1 } = w.bbox;
        if (turned) return { text: w.text, x0: x0 / scale, x1: x1 / scale, y0: (canvasH - y1) / scale, y1: (canvasH - y0) / scale };
        // Transform all four bbox corners to PDF user-space, then derive the
        // axis-aligned bounding box. This is rotation-agnostic: for 0°/180°
        // pages the canvas x-axis is the PDF x-axis; for 90°/270° they are
        // swapped.
        const corners = [
          _applyTransform(inv, x0, y0),
          _applyTransform(inv, x0, y1),
          _applyTransform(inv, x1, y0),
          _applyTransform(inv, x1, y1),
        ];
        const xs = corners.map(c => c.x), ys = corners.map(c => c.y);
        return { text: w.text, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
    }));
    const slopes = [];
    for (const boxes of lineBoxes) {
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const dx = (boxes[j].x0 + boxes[j].x1 - boxes[i].x0 - boxes[i].x1) / 2;
          if (Math.abs(dx) >= 50) slopes.push((boxes[j].y0 - boxes[i].y0) / dx);
        }
      }
    }
    const slope = slopes.length ? median(slopes) : 0;
    for (const boxes of lineBoxes) {
      if (!boxes.length) continue;
      const base     = median(boxes.map(b => b.y0 - slope * (b.x0 + b.x1) / 2));
      const yAt      = x => base + slope * x;
      const fontSize = Math.max(4, Math.min(median(boxes.map(b => b.y1 - b.y0)) * 0.85, 72));
      boxes.forEach((b, i) => {
        try {
          const font = fontFor(b.text);
          page.pushOperators(setCharacterSqueeze(squeezeTo(font, b.text, fontSize, b.x1 - b.x0)));
          const at = toPage(b.x0, yAt((b.x0 + b.x1) / 2));
          page.drawText(b.text, { x: at.x, y: at.y, size: fontSize, font, ...(turned ? { rotate: degrees(rotation) } : {}) });
          const next = boxes[i + 1];
          if (next) {
            // The gap between this word and the next, whichever side it is on.
            const [gapX, gapEnd] = next.x0 >= b.x1 ? [b.x1, next.x0] : [next.x1, b.x0];
            if (gapEnd > gapX) {
              page.pushOperators(setCharacterSqueeze(squeezeTo(font, ' ', fontSize, gapEnd - gapX)));
              const gap = toPage(gapX, yAt((gapX + gapEnd) / 2));
              page.drawText(' ', { x: gap.x, y: gap.y, size: fontSize, font, ...(turned ? { rotate: degrees(rotation) } : {}) });
            }
          }
        } catch {
          // Skip words with unsupported glyphs or out-of-bounds coords
        }
      });
    }

    // Restore graphics state — Tr resets to what it was before our q.
    page.pushOperators(popGraphicsState());
  }

  progress(98, t('ocr_saving_pdf'));
  const bytes = await pdfDoc.save({ useObjectStreams: true });
  progress(100, t('ocr_done'));
  return bytes;
}

// OCR the assembled scan so the text follows the final page order and layout.
export async function recognizeScanPdf(file, lang, { signal, progress }) {
  if (file.size > MAX_FILE_MB * 1024 * 1024) return null;
  progress(65, t('ocr_initializing_engine'));
  await Promise.all([loadPdfJs(), loadPdfLib(), loadTesseract()]);
  throwIfAborted(signal);
  const bytes = await file.arrayBuffer();
  throwIfAborted(signal);
  const task = window.pdfjsLib.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, disableJavaScript: true, verbosity: 0 });
  let worker;
  const stop = () => {
    if (!worker) return;
    const active = worker;
    worker = null;
    void active.terminate().catch(() => {});
  };
  signal.addEventListener('abort', stop, { once: true });
  try {
    const doc = await task.promise;
    throwIfAborted(signal);
    if (/iphone|ipad|ipod/i.test(navigator.userAgent) && doc.numPages > MAX_PAGES_IOS) return null;
    worker = await createOcrWorker(lang);
    throwIfAborted(signal);
    const pages = [];
    for (let p = 1; p <= doc.numPages; p++) {
      throwIfAborted(signal);
      progress(70 + Math.round(24 * (p - 1) / doc.numPages), t('ocr_page_progress', {
        p, total: doc.numPages, lang: _getLangName(lang), eta: '',
      }));
      const page = await doc.getPage(p);
      try {
        const recognized = await _recognizeScanPage(worker, page, lang, signal);
        pages.push({ pageNum: p, ...recognized });
      } finally {
        page.cleanup();
      }
    }
    if (!pages.some(page => page.lines.some(line => line.words.some(word => word.kept && word.confidence >= 20)))) return null;
    throwIfAborted(signal);
    return await _buildSearchablePdf(file, pages, lang, progress);
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
    await task.destroy().catch(() => {});
  }
}

// Terminating Tesseract can leave recognize() pending.
async function _recognizeScanPage(worker, page, lang, signal) {
  throwIfAborted(signal);
  let abort;
  const cancelled = new Promise((_, reject) => {
    abort = () => reject(abortReason(signal));
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([recognizePage(worker, page, lang), cancelled]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

// ── Download helpers ──────────────────────────────────────────────────────────
function _downloadPdf(bytes, filename) {
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href     = url;
  a.download = filename.replace(/\.pdf$/i, '_searchable.pdf');
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function _downloadText(text, filename) {
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href     = url;
  a.download = filename.replace(/\.pdf$/i, '.txt');
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// ── UI helpers ────────────────────────────────────────────────────────────────
function _setBtnProgress(label) {
  const btn = document.getElementById('mergeBtn');
  if (btn && btn._ocrBound && btn.classList.contains('ocr-btn--busy')) {
    (btn.querySelector('.merge-btn__main') ?? btn).textContent = label;
  }
}

// the bar never goes back (a page's progress and the page count both move it)
let _shownPct = 0;
function _updateProgress(pct, label = '') {
  const bar = document.getElementById('progressBar');
  if (bar) bar.hidden = false;
  if (pct <= 3) _shownPct = 0;
  _shownPct = Math.max(_shownPct, pct);
  setProgress(_shownPct, label);
}

function _showToast(msg) {
  const toast = document.getElementById('toast');
  if (!toast) return;
  toast.textContent = msg;
  toast.classList.add('show');
  setTimeout(() => toast.classList.remove('show'), 4000);
}

function _spinnerHTML(msg) {
  return `<div style="padding:24px 16px;text-align:center;color:var(--text3);font-size:14px;">
    <div style="font-size:24px;margin-bottom:8px;">&#x23F3;</div>${msg}</div>`;
}

function _isPasswordError(err) {
  return err?.name === 'PasswordException' || /password/i.test(err?.message ?? '');
}

function _errorHTML(msg, title = t('ocr_error_title')) {
  return `<div style="padding:16px;border:1px solid var(--red);border-radius:10px;background:var(--red-light);color:var(--red);font-size:13px;">
    <strong>${esc(title)}</strong><br>${esc(msg)}
  </div>`;
}

