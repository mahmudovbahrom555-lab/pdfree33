// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// Lazy script loader — loads CDN libraries on demand (not on page load).
// Handles both SPA (home page preloads them) and direct landing (no preload).

// Subresource Integrity, sitewide: every loader below pins `integrity` (sha384)
// alongside its URL. CSP's script-src allowlists these CDN domains, but that
// only restricts WHERE a script may load from — it does nothing to stop a
// compromised CDN from serving different bytes at an already-allowlisted URL,
// which would then run with full access to whatever file the user is
// currently processing (this app's core "never uploads" privacy promise
// protects the network path, not a compromised script's DOM access). SRI
// closes that gap: the browser refuses to execute anything that doesn't hash
// to the exact bytes pinned here. Every hash below was computed by curling
// the real, exact pinned-version URL and hashing the response — not copied
// from an unverified source.

import { t } from './i18n.js';

const _promises = {};

function _load(key, url, integrity) {
  if (_promises[key]) return _promises[key];
  // Real bug found during the 2026-08-20/21 Lazy-Load audit: a rejected
  // promise used to stay cached in _promises[key] FOREVER — one transient
  // CDN hiccup (network blip, momentary CDN outage) permanently broke this
  // loader for the rest of the page session, since every later call just
  // returned the same already-rejected promise instead of trying again.
  // loadDocx/loadExcelJs/loadPptxGenJs below already clear their cache on
  // failure; this shared helper (used by loadPdfLib/loadJSZip) didn't.
  _promises[key] = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = url;
    if (integrity) { s.integrity = integrity; s.crossOrigin = 'anonymous'; }
    s.onload  = resolve;
    s.onerror = () => reject(new Error(`Failed to load ${key}`));
    document.head.appendChild(s);
  }).catch(err => {
    delete _promises[key]; // allow a later call to actually retry, not replay this same failure
    throw err;
  });
  return _promises[key];
}

// pdf-lib, JSZip and docx come from pdfree.io itself, not a CDN: from
// 2026-10-01 to 10-24, 16 people got "library unavailable" / "Failed to load
// … from CDN" on a page pdfree.io had just served — 8 of them in mainland
// China or Hong Kong (jsdelivr unreliable there, cdnjs too), docx failing on
// both jsdelivr and its unpkg fallback for 9. The files are the official
// builds of the pinned versions, byte-identical to the CDN copies (same
// sha384, kept below); scripts/check_vendor_sync.py keeps them equal to
// node_modules. One source, no retries: a page that loaded from pdfree.io
// can load these from it too.
export function loadPdfLib() {
  if (window.PDFLib) return Promise.resolve();
  return _load(
    'pdfLib',
    new URL('./vendor/pdf-lib.min.js', import.meta.url).href,
    'sha384-weMABwrltA6jWR8DDe9Jp5blk+tZQh7ugpCsF3JwSA53WZM9/14PjS5LAJNHNjAI',
  );
}

// fontkit — pdf-lib needs it to embed a TrueType font (registerFontkit). Vendored
// locally (js/vendor/fontkit.umd.js, the same file the PDF/A, form-field and
// watermark workers importScripts), so no CDN and no SRI question. The OCR
// tool's searchable PDF embeds a Noto font for every non-Latin language and
// never loaded this on the main thread: the embed silently fell back to
// Helvetica, which can't encode Arabic, Cyrillic or CJK, so every such word
// was dropped from the invisible text layer (2026-10-08).
export function loadFontkit() {
  if (window.fontkit) return Promise.resolve();
  return _load('fontkit', new URL('./vendor/fontkit.umd.js', import.meta.url).href);
}

export function loadJSZip() {
  if (window.JSZip) return Promise.resolve();
  return _load(
    'jsZip',
    new URL('./vendor/jszip.min.js', import.meta.url).href,
    'sha384-DdGlNq+wVXAn83gXqwyeFHB7iyXy6L0rLrNzgDmhKWPjiJLg9vj6qosYmZmkMfQ+',
  );
}

// docx is served from pdfree.io (js/vendor/docx.umd.js, see loadPdfLib).
// On failure the cached promise is cleared so the NEXT user action
// retries from scratch rather than hitting a dead cached promise.
//
// NAMESPACE COLLISION, found while building Quick Edit PDF (the first
// feature to ever need BOTH this "docx" builder library AND docx-preview
// in the same page session): both docx@8.5.0's UMD build and
// docx-preview@0.4.0's UMD build export themselves under the exact same
// `window.docx` global name — an unrelated coincidence between two
// separate npm packages, invisible until something actually loads both.
// Whichever loads SECOND overwrites `window.docx`, and the other
// library's own `if (window.docx) return` guard then wrongly believes
// ITSELF is already loaded (since the slot is truthy) and skips loading
// its real script entirely. Fixed by capturing each library's own export
// into a DEDICATED global the instant its own <script> finishes
// executing (synchronous — nothing else can run in between one script's
// completion and the next line), and gating/reading through that
// dedicated global everywhere instead of the shared, ambiguous
// `window.docx`. See window.__pdfreeDocxPreview below for the other half.
export function loadDocx() {
  if (window.__pdfreeDocxBuilder) return Promise.resolve();
  if (_promises['docx']) return _promises['docx'];

  _promises['docx'] = _loadDocxWithFallback().catch(err => {
    delete _promises['docx'];  // allow retry on next call
    throw err;
  });
  return _promises['docx'];
}

async function _loadDocxWithFallback() {
  const ok = await _loadScriptWithFallback(
    [new URL('./vendor/docx.umd.js', import.meta.url).href],
    'sha384-4xaIisuLEy2lo2HkB2C4rEf7v8jbTb2kuogX6TkuEt9feTWKBSFSOzsqNNbV+sKh',
    () => !!window.__pdfreeDocxBuilder,
    () => { window.__pdfreeDocxBuilder = window.docx; },
  );
  if (!ok) throw new Error(t('err_cdn_lib_unavailable', { lib: 'Word' }));
}

// A two-URL fallback chain (jsdelivr → unpkg): if the first CDN is down or
// slow, the second is tried; on total failure the cached promise is cleared.
export function loadExcelReader() {
  if (window.readXlsxFile) return Promise.resolve();
  return _load('Excel reader', new URL('./vendor/read-excel-file-9.3.14/read-excel-file.min.js', import.meta.url).href);
}

export function loadExcelJs() {
  if (window.ExcelJS) return Promise.resolve();
  if (_promises['excelJs']) return _promises['excelJs'];

  _promises['excelJs'] = _loadExcelJsWithFallback().catch(err => {
    delete _promises['excelJs'];
    throw err;
  });
  return _promises['excelJs'];
}

async function _loadExcelJsWithFallback() {
  const ok = await _loadScriptWithFallback(
    ['https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js', 'https://unpkg.com/exceljs@4.4.0/dist/exceljs.min.js'],
    'sha384-Pqp51FUN2/qzfxZxBCtF0stpc9ONI6MYZpVqmo8m20SoaQCzf+arZvACkLkirlPz',
    () => !!window.ExcelJS,
  );
  if (!ok) throw new Error(t('err_cdn_lib_unavailable', { lib: 'Excel' }));
}

// SheetJS's number-format engine (SSF, Apache-2.0): a cell's text as Excel
// shows it — "1,234.50", "25%", "2024年3月1日" (Excel → PDF). Same two-URL
// fallback as loadExcelJs(); tests/excel2pdf.test.js runs the same file.
export function loadSsf() {
  if (window.SSF) return Promise.resolve();
  if (_promises['ssf']) return _promises['ssf'];
  _promises['ssf'] = _loadScriptWithFallback(
    ['https://cdn.jsdelivr.net/npm/ssf@0.11.2/ssf.js', 'https://unpkg.com/ssf@0.11.2/ssf.js'],
    'sha384-DZW5XjxYscUY8wmZ+FkNSPvFmmSOJ07T1DeLGpSZy2fpINvrITb4tDIc9yLlbrw0',
    () => !!window.SSF,
  ).then(ok => { if (!ok) throw new Error(t('err_cdn_lib_unavailable', { lib: 'Excel' })); })
    .catch(err => { delete _promises['ssf']; throw err; });
  return _promises['ssf'];
}

// Same two-URL fallback pattern as loadExcelJs() — see the comment above it.
// Unlike docx and ExcelJS, pptxgenjs's browser build does NOT bundle its own
// JSZip — it expects window.JSZip to already exist, so loadJSZip() (already
// used elsewhere for merge/split zip output) runs first as a prerequisite.
export function loadPptxGenJs() {
  if (window.PptxGenJS) return Promise.resolve();
  if (_promises['pptxGenJs']) return _promises['pptxGenJs'];

  _promises['pptxGenJs'] = _loadPptxGenJsWithFallback().catch(err => {
    delete _promises['pptxGenJs'];
    throw err;
  });
  return _promises['pptxGenJs'];
}

async function _loadPptxGenJsWithFallback() {
  await loadJSZip();
  const ok = await _loadScriptWithFallback(
    ['https://cdn.jsdelivr.net/npm/pptxgenjs@3.12.0/dist/pptxgen.min.js', 'https://unpkg.com/pptxgenjs@3.12.0/dist/pptxgen.min.js'],
    'sha384-MKtHyQQnXtUFOKSavqQmtt5Qvk6cGeMJekOw28rk1RHMaEeFU5t0sG2KxvlG4Zue',
    () => !!window.PptxGenJS,
  );
  if (!ok) throw new Error(t('err_cdn_lib_unavailable', { lib: 'PowerPoint' }));
}

// OpenCV.js — used by js/scanGeometry.js for the jpg2pdf live-camera
// scan flow (document-quad detection + perspective warp). Only ever
// loaded when that flow actually opens — costs nothing for every
// other page/tool.
//
// Vendored locally (js/vendor/opencv.js, v4.9.0 — same version + exact
// bytes previously loaded from https://docs.opencv.org/4.9.0/opencv.js,
// hash-verified against that CDN copy's own SRI before switching) rather
// than fetched from Google's CDN at runtime. This was a real, previously-
// flagged-but-unresolved gap: on a weak/no mobile connection, a failed
// fetch here silently degraded Document Scanner to a cruder guessed crop
// (the `.catch(() => {})` at every call site) with no visible error, and
// broke true offline use for this one tool despite the site's own PWA
// "works offline" claim. Vendoring also closes an SRI gap that had no
// fix otherwise: js/scanDetectWorker.js and js/scanWarpWorker.js load
// this same file via `importScripts()`, which has no browser-native
// integrity-checking mechanism at all — a same-origin local file sidesteps
// the question entirely (no cross-origin trust boundary to verify).
//
// Different from every other loader here: OpenCV's Emscripten runtime
// checks for a PRE-EXISTING global `Module` object with an
// onRuntimeInitialized callback — the <script> tag's own `onload`
// firing only means the JS downloaded, not that the WASM runtime has
// actually finished initializing (cv.Mat/cv.Canny/etc. would still be
// unavailable). `Module` must be set up BEFORE the script is created.
const OPENCV_URL = new URL('./vendor/opencv.js', import.meta.url).href;

export function loadOpenCv() {
  if (window.cv?.Mat) return Promise.resolve();
  if (_promises['openCv']) return _promises['openCv'];

  _promises['openCv'] = new Promise((resolve, reject) => {
    window.Module = {
      onRuntimeInitialized: resolve,
    };
    const s = document.createElement('script');
    s.src = OPENCV_URL;
    s.onerror = () => reject(new Error('Failed to load vendored OpenCV.js'));
    document.head.appendChild(s);
  }).catch(err => {
    delete _promises['openCv']; // allow a later call to actually retry
    delete window.Module;
    throw err;
  });
  return _promises['openCv'];
}

// docx-preview — parses/renders .docx into real DOM+CSS in-browser, the
// first stage of the Word→PDF tool's pipeline (js/docxToPdfCore.js walks
// this rendered DOM to build a pdfmake document definition). Needs
// window.JSZip already present (its own UMD factory takes JSZip as a
// constructor arg, confirmed by inspecting the bundle directly — it
// doesn't bundle its own copy the way docx@8.5.0 above does), so this
// reuses the SAME loadJSZip() already used elsewhere on this site rather
// than adding a second jszip source. Same jsdelivr/unpkg byte-identical
// verification as docx/exceljs/pptxgenjs above.
// See loadDocx() above for the full window.docx namespace-collision
// story — this is the other half of that same fix. window.__pdfreeDocxPreview
// is docx-preview's own export, captured the instant ITS <script> finishes.
export function loadDocxPreview() {
  if (window.__pdfreeDocxPreview) return Promise.resolve();
  if (_promises['docxPreview']) return _promises['docxPreview'];

  _promises['docxPreview'] = _loadDocxPreviewWithFallback().catch(err => {
    delete _promises['docxPreview'];
    throw err;
  });
  return _promises['docxPreview'];
}

async function _loadDocxPreviewWithFallback() {
  await loadJSZip();
  const ok = await _loadScriptWithFallback(
    ['https://cdn.jsdelivr.net/npm/docx-preview@0.4.0/dist/docx-preview.min.js', 'https://unpkg.com/docx-preview@0.4.0/dist/docx-preview.min.js'],
    'sha384-UkwbeBm1NknJfLd5UU4RI1j7PidBeZE3tIiKY1k+n7RQ+kEJ0dkTC0u53xTtRC9r',
    () => !!window.__pdfreeDocxPreview,
    () => { window.__pdfreeDocxPreview = window.docx; },
  );
  if (!ok) throw new Error(t('err_cdn_lib_unavailable', { lib: 'Word' }));
}

// pdfmake — the Word→PDF tool's PDF-generation stage (real vector text,
// not a rasterized image — see js/docxToPdfCore.js). Two real files, in
// a REQUIRED order: pdfmake.min.js itself, then vfs_fonts.js (embedded
// base64 Roboto — self-contained, no extra font CDN/CSP entry needed).
// Confirmed directly by reading vfs_fonts.js's own tail: it guards on
// `typeof pdfMake !== 'undefined'` and calls
// `pdfMake.addVirtualFileSystem(vfs)` — loading it before pdfmake.min.js
// would silently no-op, not error, so the ordering here matters even
// though nothing would throw if it were wrong.
export function loadPdfMake() {
  if (Object.keys(window.pdfMake?.virtualfs || {}).length > 0) return Promise.resolve();
  if (_promises['pdfMake']) return _promises['pdfMake'];

  _promises['pdfMake'] = _loadPdfMakeWithFallback().catch(err => {
    delete _promises['pdfMake'];
    throw err;
  });
  return _promises['pdfMake'];
}

// A CDN that never answers (seen 2026-10-01: cdn.jsdelivr.net hanging, no
// error, while unpkg answered in ~1s) fires neither onload nor onerror, so the
// fallback below never ran and Word/Excel/PowerPoint/Quick Edit sat on "Loading
// libraries…" for good. Each attempt that still has a fallback now gives up after
// CDN_TIMEOUT_MS; the last one waits as long as the browser does — a big library
// on a slow connection is never cut short when there is nothing left to try.
const CDN_TIMEOUT_MS = 15000;
async function _loadScriptWithFallback(urls, integrity, checkGlobal, onLoad) {
  for (const [i, url] of urls.entries()) {
    try {
      await new Promise((resolve, reject) => {
        if (document.querySelector(`script[src="${url}"]`)) { resolve(); return; }
        const s = document.createElement('script');
        const timer = i < urls.length - 1 ? setTimeout(() => {
          s.remove();
          reject(new Error(`CDN timed out: ${url}`));
        }, CDN_TIMEOUT_MS) : null;
        s.src         = url;
        s.integrity   = integrity;
        s.crossOrigin = 'anonymous';
        s.onload  = () => { clearTimeout(timer); onLoad?.(); resolve(); };
        s.onerror = () => { clearTimeout(timer); reject(new Error(`CDN unavailable: ${url}`)); };
        document.head.appendChild(s);
      });
      if (checkGlobal()) return true;
    } catch (_) { /* try next */ }
  }
  return false;
}

async function _loadPdfMakeWithFallback() {
  const PDFMAKE_SRI = 'sha384-vsaIaEjAOZA6uoCQ2pryCKIc8YGpQ/0HK5krdezL4PYvnmLzrizBMDJCZulvIomS';
  const ok1 = await _loadScriptWithFallback(
    ['https://cdn.jsdelivr.net/npm/pdfmake@0.3.11/build/pdfmake.min.js',
     'https://unpkg.com/pdfmake@0.3.11/build/pdfmake.min.js'],
    PDFMAKE_SRI,
    () => !!window.pdfMake,
  );
  if (!ok1) throw new Error(t('err_cdn_lib_unavailable', { lib: 'PDF' }));

  const VFS_SRI = 'sha384-pkBUW1wxcm6m7ZjKDxADnNHqnz+Sx9sAL1ndsLNv/GZnWZgodPYsju1yxeyQnn0c';
  const ok2 = await _loadScriptWithFallback(
    ['https://cdn.jsdelivr.net/npm/pdfmake@0.3.11/build/vfs_fonts.js',
     'https://unpkg.com/pdfmake@0.3.11/build/vfs_fonts.js'],
    VFS_SRI,
    // Real bug found via a live E2E test: vfs_fonts.js's own tail-end
    // guard calls `pdfMake.addVirtualFileSystem(vfs)`, which stores the
    // fonts under `pdfMake.virtualfs` (confirmed by inspecting the real
    // object directly) — NOT `pdfMake.vfs`, despite that being the
    // property name shown in older tutorials/docs. The original
    // `() => !!window.pdfMake?.vfs` check here was always false, so this
    // loader always reported failure even when the script genuinely
    // loaded and fonts genuinely worked (createPdf().getBlob() succeeded
    // in the same test) — a real false-negative that broke every actual
    // conversion in production, not just a cosmetic wrong-name issue.
    () => Object.keys(window.pdfMake?.virtualfs || {}).length > 0,
  );
  if (!ok2) throw new Error(t('err_cdn_lib_unavailable', { lib: 'PDF' }));
}

// @huggingface/transformers — generic loader for this project's two
// opt-in, client-side ML features: js/formulaOcr.js (pdf2md's Formula
// OCR, Texo/FormulaNet) and js/redactNer.js (Redact's AI Name
// Detection, bert-base-NER), both ONNX Runtime Web/WASM via the same
// library, just different models loaded by their own callers. Neither
// is ever loaded until its own opt-in toggle/button fires. Different
// from every other loader here: this CDN build ships real ESM named
// exports (verified directly via a live Playwright test — models
// loaded and ran correctly through this exact import), so a plain
// dynamic import() is used instead of the <script> tag + window-global
// pattern the other (UMD-style) libraries above need.
//
// Pinned to an exact version (was a floating `@3` major-version tag until
// this security pass — resolved to 3.8.1 at the time, verified via
// jsdelivr's own resolve API) for the same "never a moving latest alias"
// reason as every other loader here, and because a floating tag can't be
// integrity-checked at all (the bytes it serves are expected to change).
// KNOWN LIMITATION, not fixed here: native `<script integrity>` doesn't
// apply to dynamic import() — there's no standard SRI mechanism for ESM
// imports in browsers today, so this one URL is pinned-by-version but not
// hash-verified like the others. Lower baseline exposure than the others
// since both features gating this are opt-in, not loaded by default.
const TRANSFORMERS_URL = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/dist/transformers.min.js';

export function loadTransformersJs() {
  if (_promises['transformersJs']) return _promises['transformersJs'];
  _promises['transformersJs'] = import(/* webpackIgnore: true */ TRANSFORMERS_URL).catch(err => {
    delete _promises['transformersJs']; // allow a later call to actually retry
    throw new Error(`Failed to load ML engine: ${err.message}`);
  });
  return _promises['transformersJs'];
}
