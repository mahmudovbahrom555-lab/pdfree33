// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// ============================================================
//  processor.js — PDF processing via Web Worker
// ============================================================

import { lineHeightPx, CS_SMALL_LINE_PX } from './cleanScanTextSize.js';
import { readExcelPaint, styleExcelTable, applyExcelStyles } from './pdf2excelStyles.js';
import { excelAreaContainsText } from './pdf2excelArea.js';
import { arabicWordSpacing } from './pdf2excelArabic.js';
import { fmtSize, formatTargetBytes, throwIfAborted, isMergeImage, startWatchdog, deviceSlowness } from './utils.js';
import { t, tp } from './i18n.js';
import { setProgress, hideProgress, setButtonProcessing, setButtonReady,
         showCancelBtn, hideCancelBtn, showToast, startLongOpHint, clearLongOpHint } from './ui.js';
import { selectedFiles, setFilesLocked, renderList, markUnreadable, removeFile, tooLargeMessage } from './files.js';
import { trackToolError, trackBatchStart, trackBatchSuccess, trackRepair, trackFileUnreadable, trackToolNotice, trackTooLarge } from './analytics.js';
import { TOOLS } from './config.js';
import { maxFileMb, isLargeDevice, imageLanes, MAX_IMAGE_CONVERT_PIXELS } from './fileLimits.js';
import { getRunner, getWorkerTool } from './toolRegistry.js';
import { copyText } from './quickEditCopyText.js';
import { watermarkTextRequest } from './watermarkTextRequest.js';
import { loadJSZip, loadDocx, loadExcelJs, loadPptxGenJs, loadSsf } from './lazyLibs.js';
import { parseCsv, csvModel, sheetModels, workbookPrintAreas } from './excel2pdfCore.js';
import { repairSplitSurrogates } from './ooxmlRepair.js';
import { loadPdfJs } from './pdf2jpgUI.js';
import { preprocessPdfBuffer, decryptWithPassword } from './decryptPdf.js';
import { detectTables, groupItemsIntoLines, looksLikeProseNotData, looksLikeEnumeratedList } from './pdf2wordTables.js';
import { pageIsRtl, linesInRegion } from './pdf2wordColumns.js';
import { captureText, lineRunsForSlide, cutsForLine, groupRuns, fittedFontSize, eraseUnpaintedRuns, styledParts } from './pdf2pptLayered.js';
import { openFeedback } from './feedback.js';
import { confirmDialog } from './confirmDialog.js';
import { isHeicFile, decodeHeicToJpegBlob } from './heicDecode.js';
import { isTiffFile } from './tiffDecode.js';
import { readExifAngle } from './exifAngle.js';
import { evaluateStructural } from './eriScore.js';
import { evaluateXlsxStructural } from './eriScoreXlsx.js';
import { evaluateMarkdownStructural } from './eriScoreMd.js';
import { contentBBox, reconcileGlobalCrop, padBBox, composeWithAspect, DEVICE_PRESETS,
         detectColumnGutter, reconcileColumnSplit, ereaderSampleIndices } from './ereaderCrop.js';
import { BULLET_RE, NUMBERED_RE, LETTERED_RE, BOLD_FONT_NAME_RE, MONEY_TOKEN_RE,
         _visualRTLToLogical, rtlItemsAreVisual, toArabicBaseLetters, toUnifiedIdeographs, joinTouchingItems, _splitCrossColumnLines, _isCjk,
         lineRuns, joinSpacedItems, spacedText,
         lineStartMargins, startsIndentedParagraph, linePitch, ocrLinePitch, startsSpacedParagraph, startsAfterHardBreak, localLineEdges, numberedSectionHeads,
         lineEndsParagraph, lineRunsToEdge, wrapsBeforeNextWord, endsSentence, continuesWrappedHeading, isContentsEntry } from './textLayoutUtils.js';
import { _p2mdExtractText, _p2mdRender, _detectPageImages, browserCanvasFactory } from './pdf2mdCore.js';
import { _p2wBuildPageData, uprightMatrix, uprightBox } from './pdf2readCore.js';
import { taggedHeadingLevel } from './pdf2wordHeadings.js';
import { createOcrLayer } from './pdf2wordOcr.js';
import { createActualTextReader, hanActualTextReplacements } from './pdfActualText.js';
import { createDigitFixReader, loadDigitTemplates } from './pdfDigitFix.js';
import { tableGridsFromOperators, lineInGrid, gridRowsOfLines, gridHoldsTable } from './pdf2wordBorders.js';
import { cjkJoin } from './cjkText.js';
import { recognizeFormula } from './formulaOcr.js';
import { docxToPdf, walkDomToPdfContent, pdfContentToBlob } from './docxToPdfCore.js';
export { BULLET_RE, NUMBERED_RE, LETTERED_RE, BOLD_FONT_NAME_RE, MONEY_TOKEN_RE, _splitCrossColumnLines };

// Below this ERI "tables" score, the text-detected/border-grid tables in the
// first-pass docx are more likely mis-detected layout (garbled/ghost tables)
// than real ones — see checkTablesStruct() in eriChecks.js. _runPdf2Word()
// rebuilds paragraphs-only (no tables) in that case and keeps whichever
// variant scores higher overall, rather than shipping a probably-broken table.
const _ERI_TABLE_RETRY_THRESHOLD = 0.75;

// pdf2excel's two independent quality gates, applied in sequence:
//  1. detectTables()'s OWN confidence (pdf2wordTables.js) already floors at
//     0.72 before a table is returned at all — _P2E_CONF_THRESHOLD raises
//     that bar specifically for "does this deserve its own worksheet", vs.
//     being flattened into the Text sheet as plain rows.
//  2. _P2E_ERI_THRESHOLD is a second, independent opinion computed from the
//     ACTUAL produced .xlsx bytes (eriScoreXlsx.js) — a table can pass gate 1
//     (detector was confident) and still be structurally wrong (e.g. a
//     confidently-aligned two-column resume layout that isn't tabular data).
const _P2E_CONF_THRESHOLD = 0.85;
const _P2E_ERI_THRESHOLD  = 70;

// CamScanner adds a stamp at the bottom of every scanned page. pdf.js
// sometimes extracts it as two separate items on the same line, so joining
// produces "CamScannerCamScanner" instead of "CamScanner". Normalise to
// a single canonical form so the frequency counter sees one string, not two.
// Also collapse the "cs]" logo abbreviation and bare "-" separator line.
// Shared by _p2wBuildPageData() (builds the repeat-text set) and
// _p2wBuildParagraphs() (checks a paragraph against that set).
const _normWatermark = t =>
  t.replace(/^(CamScanner)+$/i, 'CamScanner')
   .replace(/^[Cc][Ss]\]?$/, 'CamScanner')
   .replace(/^-$/, '');

// Digit-normalized form of an already-_normWatermark'd string, e.g.
// "Page 1 of 4" -> "Page # of #" — lets the page-number footer/header
// detector below (js/processor.js's _repeatPatternSet) catch VARIABLE
// page-number text that differs per page by design and so never matches
// _repeatTextSet's exact-string check.
const _normDigits = t => t.replace(/\d+/g, '#');

// Text a PDF repeats at the top or the bottom of its pages — a document
// symbol, a running title, a footer line — is kept out of the body as page
// furniture; it goes into the Word file's header and footer instead of being
// lost (2563334: the UN symbol "NPT/CONF.2020/PC.I/WP.19", which other
// converters kept, was nowhere in ours). Lines among a page's top or bottom
// three that _repeatTextSet holds, as first drawn, in that order; a page
// number that changes per page is left out, and so are a scanner's stamp and
// a lone mark or letter (a vowel mark, "|", "ي" — seen on 6 corpus files).
function _p2wRunningLines(pageData, repeatTextSet) {
  const header = new Map(), footer = new Map();
  for (const { lines, pageH } of pageData) {
    const edge = _p2wEdgeLines(lines, pageH);
    for (const [ln, into] of [...edge.top.map(l => [l, header]), ...edge.bottom.map(l => [l, footer])]) {
      const raw = ln.items.map(it => it.str).join('').trim();
      const t = _normWatermark(raw);
      if (!t || t === 'CamScanner' || !repeatTextSet.has(t) || header.has(t) || footer.has(t)) continue;
      // a mark or a single letter repeated at a page's edge is no header
      if ((raw.match(/\p{L}/gu) || []).length < 2) continue;
      into.set(t, raw);
    }
  }
  return { header: [...header.values()], footer: [...footer.values()] };
}

// Where page furniture can sit: a page's three topmost lines in its upper
// half, its three lowest in its lower half — by position, not order: on a
// page holding only a picture and its three bottom lines, those were also its
// "first three", and the bottom lines went into the Word header (4736268, a
// DOMPDF catalogue, 2026-10-24). Shared by _p2wRunningLines (what goes into
// the Word header and footer) and _p2wBuildParagraphs (what leaves the body):
// a repeated line leaves the body only for the header or footer. It used to
// leave it wherever it stood — a results table's heading rows, repeated on
// each of its 10 pages, were in neither (4223578, 2026-10-29).
function _p2wEdgeLines(lines, pageH) {
  const sorted = [...lines].sort((a, b) => b.y - a.y);
  const top = [], bottom = [];
  sorted.forEach((ln, i) => {
    const upper = !pageH || ln.y > pageH / 2;
    if (i < 3 && upper) top.push(ln);
    else if (i >= sorted.length - 3 && !upper) bottom.push(ln);
  });
  return { top, bottom };
}

// _pptxSafeFontFace moved to js/pdf2readCore.js (imported above) — its only
// caller, _p2wBuildPageData, moved there too.

// Hard cap for image mode — defined here to avoid coupling with pdf2wordUI.js.
// Must match MAX_IMAGE_PAGES in pdf2wordUI.js.
const _P2W_IMAGE_CAP = 500;

// BULLET_RE/NUMBERED_RE/BOLD_FONT_NAME_RE/MONEY_TOKEN_RE moved to
// textLayoutUtils.js (shared with pdf2md's core) — imported below,
// re-exported here for backward compatibility with existing test imports.

// docx.js reference id linking a numbered-list Paragraph (in
// _p2wBuildParagraphs) to the Document-level numbering definition that
// actually supplies the "1. 2. 3." auto-numbering (built in _runPdf2Word's
// _buildDoc). Bullets don't need this — docx.js's `bullet: { level: 0 }`
// shorthand needs no matching Document-level config.
const _P2W_NUMBERED_LIST_REF = 'p2w-numbered-list';

// The shared worker (js/worker.js) is made when a tool first needs it, not
// when the page loads: made on every page, it loaded pdf-lib, pdfEncrypt.js and
// watermarkImage.js for tools that never use it (Merge's own work runs in
// mergeWorker.js), and a connection lost meanwhile logged "importScripts
// failed: /js/pdfEncrypt.js" as a Merge error — 8 of 17 such sessions went on
// to merge their files (2026-10-22).
let _worker = null;
const _shared = () => (_worker ??= _createWorker());
export let isProcessing = false;
// _p2wBuildPageData/_p2wBuildParagraphs check isProcessing per-page to
// support mid-run cancellation. It's normally only ever set true inside
// doProcess()'s real orchestration — anything calling these functions
// directly and bypassing doProcess() (tests, and self-managed tools like
// Read that never go through the worker/registry runner pipeline at all)
// needs a way to flip it without invoking the full side-effecting pipeline
// (DOM events, worker messaging, etc.).
export function _setProcessingFlag(v) { isProcessing = v; }
let _currentTool = '';
let _processStartMs = null;
export function getProcessStartMs() { return _processStartMs; }

function _createWorker() {
  // ?v= query forces cache bypass when worker.js changes — prevents stale SW cache
  // Use new URL(..., import.meta.url) so the path resolves relative to THIS module
  // (js/processor.js), not relative to the HTML page that loaded it.
  // CRITICAL for localized subfolders (/de/, /es/, /fr/, /pt/) where a plain
  // './js/worker.js' would resolve to /de/js/worker.js → 404 → silent hang.
  return new Worker(new URL('./worker.js?v=__WORKER_HASH__', import.meta.url));
}

// The scripts a tool's worker loads, by runner (toolRegistry getRunner): its
// own worker, pdf-lib, worker.js's own imports. The service worker keeps a
// site file once it has been fetched, but a worker is only made when the
// button is pressed — a connection lost meanwhile left Merge, Compress,
// Organize … unable to start ("NetworkError: Failed to execute
// 'importScripts'", 10 people in 3 days, 2026-10-16). Fetched in the
// background when the tool opens, they're in the cache by then.
const _SHARED_WORKER = ['worker.js?v=__WORKER_HASH__', 'pdfEncrypt.js', 'watermarkImage.js'];
const _RUNNER_SCRIPTS = {
  // Merge: adding files starts its page-count scan in the shared worker
  // ("importScripts failed: /js/watermarkImage.js", 3 people, 2026-11-11)
  merge: ['mergeWorker.js', ..._SHARED_WORKER], split: ['splitWorker.js', 'pageTreeCounts.js'], organize: ['organizeWorker.js'],
  compress: [..._SHARED_WORKER, 'compressPrepWorker.js', 'cmykD.js', 'vendor/UTIF.js'], worker: _SHARED_WORKER,
  jpg2pdf: [..._SHARED_WORKER, 'tiffWorker.js', 'tiffRaster.js', 'vendor/UTIF.js', 'vendor/pako_inflate.min.js'],
  imageConvert: ['imageConvertWorker.js', 'tiffRaster.js', 'vendor/UTIF.js', 'vendor/pako_inflate.min.js'],
  excel2pdf: ['excel2pdfWorker.js', 'excel2pdfCore.js', 'vendor/pdf-lib.min.js', 'vendor/fontkit.umd.js'],
  resize: ['resizeWorker.js'], nup: ['nupWorker.js', 'nupLayout.js'], mangaSplit: ['mangaSplitWorker.js'],
  fillOrder: ['fillOrderWorker.js'], cleanScan: ['cleanScanWorker.js'], ereader: ['ereaderWorker.js'],
  glossary: ['glossaryWorker.js'],
};
// For every tool: pdf.js, its worker and their shims — almost every tool reads
// the file with it as soon as one is added (pages, previews); not cached yet and
// the connection gone, the tool said the PDF was damaged (Split, 2026-11-11).
// Not JSZip or docx: they load only when a tool needs them, and a failed load
// is retried on the next press (tests/e2e/cdn-fallback.e2e.mjs).
const _ALWAYS = ['pdfjsLoader.js', 'atPolyfill.js', 'vendor/pdfjs-4.10.38/pdf.min.js', 'pdfWorkerModule.js',
  'vendor/pdfjs-4.10.38/pdf.worker.min.js'];
const _warmed = new Set();
export function warmToolScripts(tool) {
  const own = _RUNNER_SCRIPTS[getRunner(tool)];
  // a tool that reads no PDF needs only its own scripts
  const paths = tool === 'imageConvert' || tool === 'excel2pdf' ? own : [..._ALWAYS, ...(own ? ['vendor/pdf-lib.min.js', ...own] : [])];
  for (const path of paths) {
    const url = new URL('./' + path, import.meta.url).href;
    if (_warmed.has(url)) continue;
    _warmed.add(url);
    fetch(url).catch(() => _warmed.delete(url));
  }
}

// ── Background compress pre-scan ─────────────────────────────
// Runs when the user drops a file — scans PDF structure in the worker
// before they click Compress, so recommendations appear immediately.
// Returns the scan report, or null if scan was cancelled/skipped.

let _scanResolve = null; // pending promise resolver

export function startCompressScan(file) {
  if (isProcessing) return Promise.resolve(null); // compression running — skip
  cancelCompressScan(); // abort any previous in-flight scan

  return new Promise(resolve => {
    _scanResolve = resolve;
    // pdf-lib in the HTTP cache first, as doProcess does: this scan starts the
    // shared worker when a file is added, and its importScripts doesn't retry
    _warmPdfLib().then(() => {
      if (_scanResolve !== resolve) return;   // cancelled meanwhile
      _shared().onmessage = (e) => {
        if (e.data.type === 'scan-done') {
          _scanResolve = null;
          _shared().onmessage = null;
          resolve(e.data.report);
        }
      };
      // File is sent by structured clone (not Transferable) — stays accessible in main thread.
      // Its private copy when there is one (files.js _keepCopy): a clone drops the
      // File's redirected reads, and the worker would read the file on disk again.
      _shared().postMessage({ tool: 'compress-scan', file: file._copy ?? file });
    });
  });
}

export function cancelCompressScan() {
  if (!_scanResolve) return;
  _scanResolve(null);
  _scanResolve      = null;
  // The scan's postMessage is still executing inside the worker — a single
  // in-flight message can't be aborted, only ignored client-side. Left alone,
  // it keeps parsing the PDF in the background, competing for CPU/RAM with
  // whatever runs next (e.g. the real compress/merge job the user just
  // triggered). On memory-constrained mobile devices that contention can
  // silently crash or stall the worker mid-job. Recreating it guarantees
  // a clean slate for the job about to start.
  _worker?.terminate();
  _worker = null;
}

// ── Background merge page-count scan ─────────────────────────
// Runs when the user adds files to the merge list — counts pages
// in each file so the file list shows "contract.pdf · 2.4 MB · 12 pages".

let _mergeScanResolve = null;

export function startMergeBatchScan(files) {
  if (isProcessing) return Promise.resolve([]);
  cancelCompressScan();
  cancelMergeScan();

  return new Promise(resolve => {
    _mergeScanResolve = resolve;
    // pdf-lib first, as the compress scan above: on a flaky connection this
    // scan's worker logged "importScripts failed: /js/vendor/pdf-lib.min.js"
    // (Merge 5 people, Compress 1, 2026-10-24..27; 5 of 6 still got a result,
    // without page counts)
    _warmPdfLib().then(() => {
      if (_mergeScanResolve !== resolve) return;   // cancelled meanwhile
      _shared().onmessage = (e) => {
        if (e.data.type === 'merge-scan-done') {
          _mergeScanResolve = null;
          _shared().onmessage  = null;
          resolve(e.data.results);
        }
      };
      // Files are sent as structured clone (not Transferable) — originals stay accessible;
      // each one's private copy when there is one (see the compress scan above)
      _shared().postMessage({
        tool:  'merge-scan-batch',
        items: files.map((f, i) => ({ file: f._copy ?? f, index: i })),
      });
    });
  });
}

export function cancelMergeScan() {
  if (!_mergeScanResolve) return;
  _mergeScanResolve([]);
  _mergeScanResolve  = null;
  // Same reasoning as cancelCompressScan(): the in-flight 'merge-scan-batch'
  // message can't be aborted, only ignored — without recreating the worker it
  // keeps reading/parsing every queued file in the background right as the
  // real 'merge' job is about to be posted to the SAME worker, doubling
  // memory/CPU load at the worst possible moment. This is the likely cause
  // of "sometimes it just doesn't merge" reports on lower-memory phones —
  // clicking Merge before the background page-count scan has finished.
  _worker?.terminate();
  _worker = null;
}

// ── Cancel ────────────────────────────────────────────────────

// Set only while a batch job (see "Batch processing" section below) is
// awaiting a postMessage round-trip. Lets cancelProcess() unstick the
// sequential await loop instead of leaving it hung on a terminated worker.
let _batchCancelReject = null;
let _scanOcrAbort = null;
let _compressAbort = null;
let _pdf2excelAbort = null;
let _imageConvertAbort = null;

export function cancelProcess(currentTool) {
  if (!isProcessing) return;
  _scanOcrAbort?.abort();
  _compressAbort?.abort();
  _pdf2excelAbort?.abort();
  _pdf2excelAbort = null;
  _imageConvertAbort?.abort();
  _imageConvertAbort = null;
  if (_batchCancelReject) {
    const reject = _batchCancelReject;
    reject(new _BatchCancelled());
  }
  if (_compressPrepSettle) {
    _compressPrepWorker?.terminate();
    _compressPrepWorker = null;
    _compressPrepSettle(null);
  }
  _tiffSettle?.({ type: 'cancelled' });
  _worker?.terminate();
  _worker = null;
  isProcessing = false;
  setFilesLocked(false);
  hideProgress();
  hideCancelBtn();
  setButtonReady(TOOLS[currentTool].btn);
  showToast(t('cancelled'));

  // A batch queue (see "Batch processing" section) may have left per-row
  // pending/processing/done/error badges on selectedFiles — clear them so a
  // cancelled run doesn't look like a stale partial result on next render.
  if (selectedFiles.some(f => f._batchStatus)) {
    selectedFiles.forEach(f => { delete f._batchStatus; });
    renderList();
  }
}

// Sentinel error — signals _runBatch's loop to unwind quietly because
// cancelProcess() already performed all UI cleanup (button, progress,
// toast). Distinguished from a real per-file failure, which should mark
// that row as errored and continue with the rest of the queue.
class _BatchCancelled extends Error {}

// ── Main entry point ──────────────────────────────────────────

// The tools' workers load vendor/pdf-lib.min.js (513 KB) with importScripts,
// which doesn't retry: from China, where pdfree.io takes 0.7–3.6 s and
// sometimes doesn't answer, Merge, Split, Resize and others failed with
// "NetworkError: Failed to execute 'importScripts'" — 11 of the 12 such
// errors since 2026-10-10 (Analytics Engine, 2026-10-13). Fetched here first,
// three tries, so the worker's importScripts finds it in the HTTP cache. If
// every try fails, the run goes on as before.
let _pdfLibWarm = null;
function _warmPdfLib() {
  _pdfLibWarm ??= (async () => {
    const url = new URL('./vendor/pdf-lib.min.js', import.meta.url);
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const res = await fetch(url);
        if (res.ok) { await res.arrayBuffer(); return true; }
      } catch { /* network — try again */ }
      if (attempt < 3) await new Promise(r => setTimeout(r, 1000 * attempt));
    }
    _pdfLibWarm = null;   // the next run tries again
    return false;
  })();
  return _pdfLibWarm;
}

function _abortUI() {
  isProcessing = false;
  setFilesLocked(false);
  hideCancelBtn();
  hideProgress();
  setButtonReady(TOOLS[_currentTool]?.btn || 'Try again');
}

export async function doProcess(currentTool, extraParams = {}) {
  if (isProcessing) return;
  // The button's click waits a frame and the password check before getting
  // here, and the file list isn't locked yet: a file removed in between left
  // nothing to process — PDF→JPG failed on "Cannot read properties of
  // undefined (reading 'size')" (PDF2JPG-2431, 2026-10-13). The list is
  // empty and the button already disabled; nothing to do.
  if (!selectedFiles.length) return;
  cancelCompressScan(); // abort any in-flight background scan before starting compression
  cancelMergeScan();    // abort any in-flight merge page-count scan
  isProcessing = true;
  _currentTool = currentTool;
  _processStartMs = Date.now();

  const filesSnapshot = [...selectedFiles];
  const compressAbort = getRunner(currentTool) === 'compress' ? new AbortController() : null;
  if (compressAbort) _compressAbort = compressAbort;
  const signal = compressAbort?.signal;
  const excelRun = currentTool === 'pdf2excel' ? new AbortController() : null;
  if (excelRun) _pdf2excelAbort = excelRun;
  const imageRun = currentTool === 'imageConvert' ? new AbortController() : null;
  if (imageRun) _imageConvertAbort = imageRun;

  setFilesLocked(true);
  setButtonProcessing();
  setProgress(5, t('prog_reading'));
  if (compressAbort || excelRun) showCancelBtn();
  if (!imageRun) await _warmPdfLib();
  if (signal?.aborted || excelRun?.signal.aborted || imageRun?.signal.aborted) return;
  // A file over 50 MB to compress: what the wait is, from the first second —
  // most who left did it in 5–12 s, before the 12-second hint, at 0–10 %
  // (53 of 85 first-minute leaves, 30 days to 2026-12-26). Durations measured:
  // median 50 s, a quarter over 2¼ min (824 successes).
  const bigCompress = !!compressAbort && selectedFiles.reduce((sum, f) => sum + (f.size || 0), 0) > 50 * 1024 * 1024;
  startLongOpHint(bigCompress ? 0 : 12000, bigCompress ? 'big_compress_wait' : 'still_working');
  showCancelBtn();

  // ── Batch dispatch ──────────────────────────────────────────────
  // 2+ files for any tool in BATCH_TOOLS (compress/watermark/protect/
  // pagenum/flatten) route into the sequential queue + ZIP flow
  // (see "Batch processing" section below) instead of the single-file
  // runnerMap. Exactly one file for ANY tool always falls through to the
  // unchanged code below — single-file behavior is byte-for-byte
  // identical to before batch processing existed.
  if (BATCH_TOOLS.has(currentTool) && filesSnapshot.length > 1) {
    const batchSignal = signal ?? excelRun?.signal;   // compress's or Excel's own cancel
    try {
      await _runBatch(currentTool, filesSnapshot, extraParams, batchSignal);
    } catch (err) {
      if (batchSignal?.aborted) return;
      isProcessing = false;
      setFilesLocked(false);
      hideCancelBtn();
      _handleError(currentTool, err.message);
    }
    return;
  }

  // ── Runner dispatch ────────────────────────────────────────────
  // Registry maps each tool to a runner key (e.g. 'merge', 'worker').
  // This map resolves runner key → _run* function — O(1), no if-else.
  // Adding a new runner type: add one entry here + one _run* function.
  // Adding a new tool that uses an existing runner: only toolRegistrations.js.
  const runnerMap = {
    merge:    () => _runMerge(filesSnapshot, extraParams),
    split:    () => _runSplit(filesSnapshot, extraParams, currentTool),
    compress: () => _runCompress(filesSnapshot, extraParams, currentTool, signal),
    jpg2pdf:  () => _runJpg2Pdf(filesSnapshot, extraParams, currentTool),
    imageConvert: () => _runImageConvert(filesSnapshot, extraParams, imageRun.signal),
    excel2pdf: () => _runExcel2Pdf(filesSnapshot, extraParams, signal),
    pdf2jpg:  () => _runPdf2Jpg(filesSnapshot, extraParams),
    pdf2word: () => _runPdf2Word(filesSnapshot, extraParams),
    pdf2excel: () => _runPdf2Excel(filesSnapshot, excelRun.signal, extraParams),
    pdf2ppt:  () => _runPdf2Ppt(filesSnapshot, extraParams),
    pdf2md:   () => _runPdf2Md(filesSnapshot, extraParams),
    docx2pdf: () => _runDocx2Pdf(filesSnapshot, extraParams),
    unlock:       () => _runUnlock(filesSnapshot, extraParams),
    worker:       () => _runWorkerTool(getWorkerTool(currentTool) ?? currentTool, filesSnapshot, extraParams),
    organize:     () => _runOrganize(filesSnapshot, extraParams),
    resize:       () => _runResize(filesSnapshot, extraParams),
    nup:          () => _runNup(filesSnapshot, extraParams),
    mangaSplit:   () => _runMangaSplit(filesSnapshot, extraParams),
    fillOrder:    () => _runFillOrder(filesSnapshot, extraParams),
    cleanScan:    () => _runCleanScan(filesSnapshot, extraParams),
    ereader:      () => _runEreader(filesSnapshot, extraParams),
    glossary:     () => _runGlossary(filesSnapshot, extraParams),
    'redact-true': () => _runRedactTrue(filesSnapshot, extraParams),
    // Explicit entry for a tool mid-registration (see js/quickEditUI.js's
    // Stage 2/3 scaffolding) — this is exactly what the generic `??`
    // fallback below already does for any unrecognized runner name; naming
    // it here makes that intentional for a tool that's deliberately not
    // wired to a real runner yet, instead of relying on the same behavior
    // arriving via an unnamed catch-all.
    stub: () => _runStub(currentTool),
    quickEdit: () => _runQuickEdit(filesSnapshot, extraParams),
  };

  try {
    const runner = getRunner(currentTool);
    const run    = runnerMap[runner] ?? (() => _runStub(currentTool));
    await run();
  } catch (err) {
    if (signal?.aborted || excelRun?.signal.aborted || imageRun?.signal.aborted) return;
    isProcessing = false;
    setFilesLocked(false);
    hideCancelBtn();
    _handleError(currentTool, err.message);
  } finally {
    if (_pdf2excelAbort === excelRun) _pdf2excelAbort = null;
    if (_imageConvertAbort === imageRun) _imageConvertAbort = null;
  }
}

// ── Image Converter ────────────────────────────────────────────

async function _runImageConvert(files, { format, target, targetBytes, dpi, dpiChoice, exact }, signal) {
  const tool = 'imageConvert';
  if (files.some(file => !_checkSize(file, maxFileMb(tool)))) { _abortUI(); return; }
  const formatLabel = format === 'webp' ? 'WebP' : format.toUpperCase();
  const worker = new Worker(new URL('./imageConvertWorker.js', import.meta.url));
  const data = await new Promise(resolve => {
    const watchdog = startWatchdog(() => finish({ code: 'timeout' }), 45000);
    const cancel = () => finish(null);
    const finish = result => {
      signal.removeEventListener('abort', cancel);
      watchdog.stop();
      worker.terminate();
      resolve(result);
    };
    signal.addEventListener('abort', cancel, { once: true });
    worker.onerror = () => finish({ code: 'worker' });
    worker.onmessage = ({ data }) => {
      if (data.type !== 'progress') { finish(data); return; }
      watchdog.reset();
      setProgress(5 + 85 * (data.fileIndex + data.index / data.count) / files.length,
        t('imagec_progress', { current: data.fileIndex + 1, total: files.length }));
    };
    // Sequential decoding bounds memory even when a TIFF contains many pages.
    worker.postMessage({ files, format, maxPixels: MAX_IMAGE_CONVERT_PIXELS, targetBytes, dpi, exact });
  });
  if (!data || signal.aborted) return;

  const issue = {
    browser: 'imagec_browser', encoder: 'imagec_encoder', worker: 'err_worker_load', timeout: 'imagec_timeout',
    pixels: 'imagec_pixels', decode: 'imagec_decode',
  };
  if (!data.results) {
    _abortUI();
    _handleError(tool, t(issue[data.code], { format: formatLabel }), `image_${data.code}`);
    return;
  }

  const outputs = [], failed = [], used = new Set();
  let targetWarning, targetMisses = 0;
  data.results.forEach((result, index) => {
    const { name } = files[index];
    if (!result.images?.length) {
      failed.push(t(issue[result.code] || 'imagec_decode', { name }));
      return;
    }
    const stem = name.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]/g, '_').replace(/^[. ]+|[. ]+$/g, '') || 'image';
    result.images.forEach(({ blob, code, size, width, height }, page) => {
      const base = result.images.length > 1 ? `${stem}-p${page + 1}` : stem;
      if (code === 'target') {
        const message = t(exact ? 'imagec_target_exact_miss' : 'imagec_target_miss', {
          name: base, target: formatTargetBytes(targetBytes), size: _approxKb(size), width, height,
        });
        targetWarning ??= message;
        targetMisses++;
        failed.push(message);
        return;
      }
      let filename = `${base}.${format}`, suffix = 2;
      while (used.has(filename.toLowerCase())) filename = `${base}-${suffix++}.${format}`;
      used.add(filename.toLowerCase());
      outputs.push({ filename, blob });
    });
  });
  if (!outputs.length) {
    _abortUI();
    // No image fitted under the limit: an answer about the setting, not a fault —
    // shown as an error ("tap to report", an error ID) and counted as one, it
    // read as a bug and filled the error list (2026-12-22)
    if (targetMisses && targetMisses === failed.length) {
      trackToolNotice(tool, 'target_missed');
      showToast(failed.join(' · '), 12000);
      return;
    }
    _handleError(tool, failed.join(' · '), targetWarning ? 'image_target_miss' : 'image_decode');
    return;
  }

  let { filename, blob } = outputs[0];
  if (outputs.length > 1) {
    setProgress(91, t('prog_zip'));
    await loadJSZip();
    if (signal.aborted) return;
    const zip = new window.JSZip();
    for (const item of outputs) zip.file(item.filename, item.blob);
    blob = await zip.generateAsync({ type: 'blob', streamFiles: true }, ({ percent }) => {
      if (!signal.aborted) setProgress(91 + percent * .08, t('prog_zip'));
    });
    filename = 'converted-images.zip';
  }
  if (signal.aborted) return;

  isProcessing = false;
  setFilesLocked(false);
  hideCancelBtn();
  setProgress(100, t('prog_done'));
  let desc = t('imagec_result', { count: outputs.length, format: formatLabel, size: fmtSize(blob.size) });
  if (failed.length) desc += ` · ${failed.join(' · ')}`;
  const targetMode = target ? `;target=${target}${target === 'custom' ? '' : 'kb'};fit=${targetWarning ? 'partial' : 'met'}` : '';
  const dpiMode = dpiChoice ? `;dpi=${dpiChoice}` : '';
  const mode = format + targetMode + dpiMode;
  document.dispatchEvent(new CustomEvent('pdfree:success', {
    detail: { tool, blob, desc, filename, mode, downloadWarning: targetWarning },
  }));
}

// ── Excel → PDF ────────────────────────────────────────────────
// The workbook is read here (ExcelJS, SSF for the shown text — window
// globals), each sheet handed to js/excel2pdfWorker.js as plain data to lay
// out and draw. One PDF per file; several files → a ZIP. Whatever a file
// leaves out (pictures, formulas with no saved result) is said with the result.
const MAX_SHEET_CELLS = 200000;
async function _runExcel2Pdf(files, { paper, orientation, fit }, signal) {
  const tool = 'excel2pdf';
  if (files.some(file => !_checkSize(file, maxFileMb(tool)))) { _abortUI(); return; }
  const fail = (message, code) => { _abortUI(); _handleError(tool, message, code); };
  const outputs = [], notes = new Set();
  let pagesTotal = 0;
  for (const [index, file] of files.entries()) {
    const stem = file.name.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]/g, '_').replace(/^[. ]+|[. ]+$/g, '') || 'sheet';
    setProgress(5 + 80 * index / files.length, t('p2j_reading_file'));
    const left = new Set();
    let sheets;
    try {
      if (/\.(csv|tsv)$/i.test(file.name) || /^text\//.test(file.type)) {
        sheets = [csvModel(parseCsv(await file.text()), stem)];
      } else {
        await Promise.all([loadExcelJs(), loadSsf(), loadJSZip()]);
        const bytes = await file.arrayBuffer();
        // charts are no part of what ExcelJS reads: found in the workbook's
        // parts, and said with the result like pictures
        const zip = await window.JSZip.loadAsync(bytes);
        if (Object.keys(zip.files).some(name => /^xl\/charts\/chart\d*\.xml$/.test(name))) left.add('pictures_skipped');
        const workbookXml = await zip.file('xl/workbook.xml')?.async('string');
        const printAreas = workbookXml
          ? workbookPrintAreas(new DOMParser().parseFromString(workbookXml, 'application/xml')) : new Map();
        const book = new window.ExcelJS.Workbook();
        await book.xlsx.load(bytes);
        const date1904 = !!book.properties?.date1904;
        sheets = book.worksheets.filter(ws => !ws.state || ws.state === 'visible')
          .flatMap(ws => sheetModels(ws, window.SSF, { date1904, printAreas: printAreas.get(ws.name) }, left));
      }
    } catch (err) {
      if (signal?.aborted) return;
      fail(t('x2p_unreadable', { name: file.name }), `excel_unreadable: ${String(err?.message || err).slice(0, 40)}`);
      return;
    }
    if (signal?.aborted) return;
    sheets = sheets.filter(sheet => sheet.rows.length && sheet.cols.length);
    if (!sheets.length) { fail(t('x2p_empty', { name: file.name }), 'excel_empty'); return; }
    if (sheets.reduce((n, sheet) => n + sheet.grid.flat().filter(Boolean).length, 0) > MAX_SHEET_CELLS) {
      fail(t('x2p_too_many', { name: file.name, max: MAX_SHEET_CELLS.toLocaleString() }), 'excel_too_many_cells');
      return;
    }
    if (left.has('rtl_unsupported')) {
      trackToolNotice(tool, 'rtl_unsupported');
      fail(t('x2p_rtl', { name: file.name }), 'excel_rtl');
      return;
    }
    const worker = new Worker(new URL('./excel2pdfWorker.js', import.meta.url), { type: 'module' });
    const data = await new Promise(resolve => {
      const watchdog = startWatchdog(() => finish({ type: 'error', message: 'timeout' }), 60000);
      const cancel = () => finish(null);
      const finish = result => {
        signal?.removeEventListener('abort', cancel);
        watchdog.stop();
        worker.terminate();
        resolve(result);
      };
      signal?.addEventListener('abort', cancel, { once: true });
      worker.onerror = () => finish({ type: 'error', message: 'worker' });
      worker.onmessage = ({ data }) => {
        if (data.type !== 'progress') { finish(data); return; }
        watchdog.reset();
        setProgress(5 + 80 * (index + data.page / data.count) / files.length, t('x2p_progress', { page: data.page, count: data.count }));
      };
      worker.postMessage({ sheets, options: { paper, orientation, fit } });
    });
    if (!data || signal?.aborted) return;
    if (data.type !== 'done') { fail(t('err_worker_load'), `excel_draw: ${String(data.message).slice(0, 40)}`); return; }
    for (const code of [...left, ...data.left]) notes.add(code);
    pagesTotal += data.pages;
    outputs.push({ filename: `${stem}.pdf`, blob: new Blob([data.bytes], { type: 'application/pdf' }) });
  }

  let { filename, blob } = outputs[0];
  if (outputs.length > 1) {
    setProgress(91, t('prog_zip'));
    await loadJSZip();
    if (signal?.aborted) return;
    const zip = new window.JSZip();
    const used = new Set();
    for (const item of outputs) {
      let name = item.filename, n = 2;
      while (used.has(name.toLowerCase())) name = item.filename.replace(/\.pdf$/, `-${n++}.pdf`);
      used.add(name.toLowerCase());
      zip.file(name, item.blob);
    }
    blob = await zip.generateAsync({ type: 'blob', streamFiles: true });
    filename = 'excel-to-pdf.zip';
  }
  if (signal?.aborted) return;
  for (const code of notes) trackToolNotice(tool, code);
  isProcessing = false;
  setFilesLocked(false);
  hideCancelBtn();
  setProgress(100, t('prog_done'));
  const said = { pictures_skipped: 'x2p_left_pictures', formula_no_result: 'x2p_left_formula', chars_missing: 'x2p_left_chars', text_clipped: 'x2p_left_clipped' };
  const desc = [fmtSize(blob.size), ...[...notes].filter(code => said[code]).map(code => t(said[code]))].join(' · ');
  document.dispatchEvent(new CustomEvent('pdfree:success', {
    detail: { tool, blob, desc, filename, mode: `${paper};${orientation};${fit}`, pages: pagesTotal },
  }));
}

// A result's size for people, not to the byte: "136.4 KB", never "136.343 KB"
// (read as 136 thousand in English). Rounded up — it did not fit, so never shown smaller.
function _approxKb(bytes) {
  const kb = Math.ceil(bytes / 100) / 10;
  return `${new Intl.NumberFormat(document.documentElement.lang || undefined, { maximumFractionDigits: 1 }).format(kb)} KB`;
}

// ── Size guards ────────────────────────────────────────────────

const MB = 1024 * 1024;

function _checkSize(file, maxMb) {
  if (file.size > maxMb * MB) {
    trackTooLarge(_currentTool, file.size, maxMb);
    showToast(tooLargeMessage(_currentTool, file.size, maxMb), 12000);
    return false;
  }
  return true;
}

function _checkTotalSize(files, maxMb) {
  const total = files.reduce((s, f) => s + f.size, 0);
  if (total > maxMb * MB) {
    trackTooLarge(_currentTool, total, maxMb);
    showToast(tooLargeMessage(_currentTool, total, maxMb, { total: true }), 12000);
    return false;
  }
  return true;
}

// ── Merge ──────────────────────────────────────────────────────

// Deliberately its own Worker instance, NOT the shared `_worker` above —
// js/worker.js is off-limits per CLAUDE.md. js/mergeWorker.js is a
// standalone classic worker, same pattern as js/organizeWorker.js/
// js/resizeWorker.js. Created once and kept alive for the session, same
// rationale as `_organizeWorker` below.
let _mergeWorker = null;
function _ensureMergeWorker() {
  if (!_mergeWorker) {
    _mergeWorker = new Worker(new URL('./mergeWorker.js', import.meta.url));
  }
  return _mergeWorker;
}

async function _runMerge(filesSnapshot, { removeWatermarks = false, outputFilename = '', createBookmarks = false, insertBlankPages = 'none', order = 'append', reverseOthers = false } = {}) {
  if (!_checkTotalSize(filesSnapshot, maxFileMb('merge'))) { _abortUI(); return; }
  // Use pre-decrypted buffer when files.js already ran QPDF at file-add time.
  // .slice(0) copies so the cached buffer survives the postMessage transfer.
  // A picture becomes one PDF page first, by Images → PDF's own conversion
  // (its page size and orientation, the photo's EXIF turn): one at a time on
  // the shared worker. One it can't read is an empty buffer, which the merge
  // worker skips and reports with the other unreadable files.
  const buffers = [];
  for (const f of filesSnapshot) {
    if (!isMergeImage(f)) {
      buffers.push(f._decryptedBuffer ? f._decryptedBuffer.slice(0) : await preprocessPdfBuffer(await _readSelected(f)));
      continue;
    }
    buffers.push(await photoToPdf(f, { pageSize: 'a4' }) ?? new ArrayBuffer(0));
  }
  setProgress(10, t('prog_merging'));

  // Watchdog: mirrors _runCompress's — browsers don't reliably fire onerror
  // when a worker is OOM-killed, which is exactly the failure mode
  // cancelMergeScan() above guards against (a stale background page-count
  // scan competing for memory with this job on a low-RAM phone). Without
  // this, a silently-dead worker leaves the UI stuck in "processing"
  // forever with no error and no merged file — indistinguishable from
  // "nothing happened" from the user's side.
  // Time in a background tab doesn't count (startWatchdog).
  const WATCHDOG_MS = 45_000;
  const watchdog = startWatchdog(() => {
    if (!isProcessing) return;   // already cancelled — don't fire phantom error
    isProcessing = false;
    setFilesLocked(false);
    hideCancelBtn();
    _handleError('merge', t('err_merge_timeout'), 'timeout');
  }, WATCHDOG_MS);

  // ⚠️  TRANSFERABLE: all buffers in `buffers` are transferred to the worker.
  //     They are DETACHED here immediately after postMessage — do not read them.
  //     Filenames are passed separately (plain strings, not Transferable) so the
  //     worker can include them in error reports for the "skipped files" toast.
  const names  = filesSnapshot.map(f => f.name);
  const rotations = filesSnapshot.map(f => f._rotate || 0);   // files.js's ↻ per file
  const pageTurns = filesSnapshot.map(f => f._pageTurns?.some(Boolean) ? [...f._pageTurns] : null);   // mergePagesUI.js, per page
  const worker = _ensureMergeWorker();
  worker.postMessage({ files: buffers, names, removeWatermarks, createBookmarks, insertBlankPages, order, reverseOthers, rotations, pageTurns }, buffers);

  worker.onmessage = (e) => {
    const data = e.data;
    if (data.type === 'progress') {
      watchdog.reset();
      setProgress(data.value, data.label);
    } else if (data.type === 'done') {
      watchdog.stop();
      if (!(data.result instanceof ArrayBuffer)) {
        _handleError('merge', 'Unexpected result type from worker'); return;
      }
      isProcessing = false;
      setFilesLocked(false);
      hideCancelBtn();
      setProgress(100, t('prog_done'));
      const blob = new Blob([data.result], { type: 'application/pdf' });

      // Reflect partial success in the description when some files were skipped
      const mergedCount  = data.mergedCount ?? filesSnapshot.length;
      const skippedCount = filesSnapshot.length - mergedCount;
      const desc = skippedCount > 0
        ? t('desc_merged_partial', { n: mergedCount, total: filesSnapshot.length, pages: data.totalPages, size: fmtSize(blob.size) })
        : t('desc_merged', { total: filesSnapshot.length, pages: data.totalPages, size: fmtSize(blob.size) });

      const filename = outputFilename ||
        `${filesSnapshot[0]?.name.replace(/\.pdf$/i, '') ?? 'merged_document'}_merged.pdf`;
      document.dispatchEvent(new CustomEvent('pdfree:success', {
        detail: { tool: 'merge', blob, desc, filename, pageCounts: data.pageCounts ?? null }
      }));

      // Consolidated toast for skipped files — one message beats five individual ones.
      // Cap at 5 entries: 90 error labels in one toast is unreadable.
      if (data.fileErrors?.length > 0) {
        const MAX_SHOWN  = 5;
        const shown      = data.fileErrors.slice(0, MAX_SHOWN);
        const overflow   = data.fileErrors.length - shown.length;
        const labels     = shown.map(e => {
          const hint = e.code === 'ENCRYPTED' ? t('hint_protected')
                     : e.code === 'CORRUPT'   ? t('hint_corrupted')
                     :                          '';
          // Use filename when available (added in v14+), fall back to position
          return (e.name ?? `#${e.index}`) + hint;
        });
        if (overflow > 0) labels.push(t('more_files', { n: overflow }));
        showToast(
          tp(data.fileErrors.length, 'skipped_files_one', 'skipped_files_many', { labels: labels.join(', ') }),
          7000
        );
      }
    } else if (data.type === 'error') {
      watchdog.stop();
      isProcessing = false;
      setFilesLocked(false);
      hideCancelBtn();
      _handleError('merge', data.message);
    }
  };
  worker.onerror = (e) => {
    watchdog.stop();
    isProcessing = false;
    setFilesLocked(false);
    hideCancelBtn();
    _handleError('merge', e.message || 'Worker error');
  };
}

// ── Split ──────────────────────────────────────────────────────

// toolKey defaults to 'split' but is the ACTUAL registered tool that invoked
// this shared runner ('split' or 'extract' — both map to runner:'split' in
// toolRegistrations.js) — same real bug class already fixed once for
// _runCompress's own 'compress'/'compress-email' split (see its own toolKey
// param): every dispatched event below used to hardcode the literal string
// 'split' regardless of which tool actually ran, silently misattributing
// every Extract success/error into Split's own analytics numbers instead of
// Extract's. Found via a real Analytics Engine query showing Extract's
// 'Tool Success' count at exactly zero despite real File Added/Retry
// Conversion activity — the completions were happening, just counted as
// 'split' the entire time.
// Own dedicated Worker instance, NOT the shared `_worker` — js/worker.js is
// off-limits per CLAUDE.md, and 'separate' mode needed a streaming message
// protocol the shared handleSplit()'s one-final-batched-postMessage shape
// can't provide without editing that file. See js/splitWorker.js's own
// header for the full memory-fix rationale: a real user hit an out-of-
// memory crash (SPLIT-7058) because the old shared-worker path built every
// per-page PDF into one array — holding N pages in RAM at once — before
// sending them all back in a single message. This worker instead streams
// each page back the instant it's ready.
const _partsBucket = n => n <= 2 ? '2' : n <= 5 ? '3-5' : n <= 10 ? '6-10' : '11+';

let _splitWorker = null;
function _ensureSplitWorker() {
  if (!_splitWorker) {
    _splitWorker = new Worker(new URL('./splitWorker.js', import.meta.url));
  }
  return _splitWorker;
}

async function _runSplit(filesSnapshot, { pages, mode, groups, partTool, removeWatermarks = false } = {}, toolKey = 'split') {
  if (!_checkSize(filesSnapshot[0], maxFileMb(toolKey))) { _abortUI(); return; }
  const _sf = filesSnapshot[0];
  const buffer = _sf._decryptedBuffer ? _sf._decryptedBuffer.slice(0) : await preprocessPdfBuffer(await _readSelected(_sf));
  setProgress(5, t('prog_loading_pdf'));

  const worker = _ensureSplitWorker();

  // 'separate' mode's incoming 'page' messages are fed into this incrementally
  // as each page arrives, and discarded — same "don't accumulate, stream+
  // discard" idiom as _runPdf2Jpg's own "Memory-efficient streaming pipeline"
  // (see that function's comment for the original, measured version of this
  // fix). Deliberately scoped LOCAL to this call, not module-level: _splitWorker
  // is a persistent singleton reused across runs, so module-level state here
  // could leak between a cancelled run and a retry.
  //
  // Loaded and created EAGERLY, before postMessage, not lazily on the first
  // 'page' message — a real bug found in manual testing: worker.onmessage is
  // async, and the worker can post 'page' messages back-to-back fast enough
  // that a lazy `await loadJSZip()` inside the 'page' handler hadn't resolved
  // yet by the time 'done' arrived and ran its synchronous `if (!streamZip)`
  // check, so the run failed with "Unexpected result type from worker" every
  // time despite every page having actually streamed correctly. Loading here
  // removes the async gap entirely — streamZip is guaranteed ready before the
  // worker even starts producing pages.
  let streamZip = null;
  if (mode === 'separate' || mode === 'groups') {
    await loadJSZip();
    streamZip = new window.JSZip();
  }

  // ⚠️  TRANSFERABLE CONTRACT: `buffer` was passed to worker as a Transferable.
  //     It is now DETACHED here in the main thread — do not read it after this line.
  //     The worker owns it until it sends `done` (single mode, data.result) or
  //     each 'page' message (separate mode, data.buffer) — each transferred
  //     buffer must be consumed exactly once (Blob constructor, JSZip.file())
  //     and never stored for later reuse.
  worker.postMessage({ file: buffer, options: { pages, mode, groups, removeWatermarks } }, [buffer]);

  worker.onmessage = async (e) => {
    const data = e.data;
    if (data.type === 'progress') {
      setProgress(data.value, data.label);

    } else if (data.type === 'page') {
      // Streaming path (separate mode only) — feed this one page into JSZip
      // immediately and drop the reference, instead of waiting for every
      // page to arrive first. This is the actual memory fix: peak RAM here
      // stays at ~1 page + JSZip's own growing (compressed) structure,
      // never N raw page buffers at once.
      try {
        streamZip.file(data.name, data.buffer);
      } catch (err) {
        isProcessing = false;
        setFilesLocked(false);
        hideCancelBtn();
        _handleError(toolKey, err.message);
      }

    } else if (data.type === 'done') {
      setProgress(95, t('prog_packaging'));
      try {
        let blob, desc, filename;

        if (data.mode === 'single') {
          if (!(data.result instanceof ArrayBuffer)) {
            _handleError(toolKey, 'Unexpected result type from worker'); return;
          }
          // Один PDF
          blob     = new Blob([data.result], { type: 'application/pdf' });
          desc     = tp(data.totalPages, 'desc_split_single', 'desc_split_single_many', { n: data.totalPages, size: fmtSize(blob.size) });
          filename = 'extracted.pdf';
        } else {
          // Несколько PDF → ZIP через JSZip — already built incrementally by
          // the 'page' handler above as each page arrived; just finalize it.
          if (!streamZip) {
            _handleError(toolKey, 'Unexpected result type from worker'); return;
          }
          setProgress(97, t('prog_compressing'));
          blob     = await streamZip.generateAsync(
            { type: 'blob', compression: 'DEFLATE' },
            meta  => setProgress(97 + Math.round(meta.percent / 100 * 2), t('prog_compressing'))
          );
          desc     = tp(data.totalPages, 'desc_split_separate', 'desc_split_separate_many', { n: data.totalPages, size: fmtSize(blob.size) });
          filename = data.mode === 'groups' ? 'split_parts.zip' : 'split_pages.zip';
          streamZip = null;
        }
        // What the person got: one PDF, or a ZIP of how many files — on a phone
        // a ZIP is harder to find and open (zh report, 2026-11-21); before
        // changing the ZIP, see how often and on which devices it is given.
        // parts by scissors or by the brush — which one people reach for (2026-12-25)
        const mode = data.mode === 'single' ? 'pdf' : `${data.mode === 'groups' ? `parts-${partTool === 'paint' ? 'paint' : 'cut'}` : 'zip'}_${_partsBucket(data.totalPages)}`;

        isProcessing = false;
        setFilesLocked(false);
        hideCancelBtn();
        setProgress(100, t('prog_done'));
        document.dispatchEvent(new CustomEvent('pdfree:success', {
          detail: { tool: toolKey, blob, desc, filename, mode }
        }));
      } catch (err) {
        isProcessing = false;
        setFilesLocked(false);
        hideCancelBtn();
        _handleError(toolKey, err.message);
      }
    } else if (data.type === 'error') {
      streamZip = null;
      isProcessing = false;
      setFilesLocked(false);
      hideCancelBtn();
      _handleError(toolKey, data.message);
    }
  };
  worker.onerror = (e) => {
    streamZip = null;
    isProcessing = false;
    setFilesLocked(false);
    hideCancelBtn();
    _handleError(toolKey, e.message || 'Worker error');
  };
}

// Wired as split/extract's `cancel` registry hook (js/toolRegistrations.js) —
// Split moved to its own dedicated splitWorker.js (see that file's header for
// why), which is never the shared js/worker.js instance the default
// cancelProcess() terminates. Without this hook, clicking Cancel mid-run
// would reset the UI but leave splitWorker.js running unterminated in the
// background — same class of gap cancelEreader()'s own comment documents was
// fixed for ereader. toolRegistry.js's `cancel` contract is `() => void` (no
// args — called directly on #cancelBtn click), so this reads the module-level
// _currentTool (set by doProcess(), already used the same way just above in
// this file) rather than receiving it as a parameter — split and extract are
// two different tool keys sharing this one hook, with genuinely different
// button labels, so a hardcoded key would show the wrong one after cancelling
// whichever tool wasn't hardcoded.
export function cancelSplit() {
  if (_splitWorker) { _splitWorker.terminate(); _splitWorker = null; }
  isProcessing = false;
  setFilesLocked(false);
  hideProgress();
  hideCancelBtn();
  setButtonReady(TOOLS[_currentTool]?.btn || 'Try again');
  showToast(t('cancelled'));
}

// ── Organize (reorder / delete / rotate pages) ──────────────────
//
// Deliberately its own Worker instance, NOT the shared `_worker` above —
// js/worker.js is off-limits per CLAUDE.md and has no primitive for
// rebuilding a document in caller-chosen page order anyway (its rotate
// handler only mutates pages in place). js/organizeWorker.js is a
// standalone classic worker, same pattern as js/pdfaAnalyze.js's
// dedicated js/pdfaWorker.js. Created once and kept alive for the
// session (not re-created/terminated per call) — mirrors `_worker`
// itself, and avoids re-running importScripts('pdf-lib.min.js') on
// every single Organize submission.
let _organizeWorker = null;
function _ensureOrganizeWorker() {
  if (!_organizeWorker) {
    _organizeWorker = new Worker(new URL('./organizeWorker.js', import.meta.url));
  }
  return _organizeWorker;
}

async function _runOrganize(filesSnapshot, { pageOrder = [] } = {}) {
  if (!_checkSize(filesSnapshot[0], maxFileMb('organize'))) { _abortUI(); return; }
  const file   = filesSnapshot[0];
  const buffer = file._decryptedBuffer ? file._decryptedBuffer.slice(0) : await preprocessPdfBuffer(await _readSelected(file));
  setProgress(5, t('prog_organize'));

  const worker = _ensureOrganizeWorker();
  // ⚠️  TRANSFERABLE CONTRACT — same as every other worker call in this file:
  //     `buffer` is detached here; the worker owns it until `done` transfers
  //     data.result back.
  worker.postMessage({ file: buffer, options: { pageOrder } }, [buffer]);

  worker.onmessage = (e) => {
    const data = e.data;
    if (data.type === 'progress') {
      setProgress(data.value, data.label);
    } else if (data.type === 'done') {
      if (!(data.result instanceof ArrayBuffer)) {
        _handleError('organize', 'Unexpected result from worker'); return;
      }
      isProcessing = false;
      setFilesLocked(false);
      hideCancelBtn();
      setProgress(100, t('prog_done'));

      const blob     = new Blob([data.result], { type: 'application/pdf' });
      const base     = file.name.replace(/\.pdf$/i, '');
      const filename = `${base}-organized.pdf`;
      const desc     = t('desc_organize', { pages: data.pageCount, size: fmtSize(blob.size) });

      document.dispatchEvent(new CustomEvent('pdfree:success', {
        detail: { tool: 'organize', blob, desc, filename }
      }));
    } else if (data.type === 'error') {
      isProcessing = false;
      setFilesLocked(false);
      hideCancelBtn();
      _handleError('organize', data.message);
    }
  };
  worker.onerror = (e) => {
    isProcessing = false;
    setFilesLocked(false);
    hideCancelBtn();
    _handleError('organize', e.message || 'Worker error');
  };
}

// ── Glossary (find dictionary terms, attach Highlight+Popup annotations) ─
//
// Own persistent Worker instance, same rationale as _organizeWorker above.
// pdf.js text EXTRACTION (getPage/getTextContent) deliberately still
// happens HERE, on the main thread, not inside glossaryWorker.js —
// confirmed empirically that pdf.js can't run inside an already-running
// Worker with this project's pdf.js build (see glossaryWorker.js's own
// header comment for the exact error). Same shape _runCleanScan uses
// (pdf.js/rendering on the main thread, only the pdf-lib write happens in
// the dedicated worker).
//
// The actual term-MATCHING (regex scan over every line × every dictionary
// term) is a different story: it has zero pdf.js dependency — it only
// touches the plain {str, transform, width} objects pdf.js already handed
// back — so there's no reason it needs the main thread at all. It used to
// run here too (moved into glossaryWorker.js instead, see that file's
// `_findGlossaryMatches`) after a real Playwright measurement (4x CPU
// throttle, 200 pages / worst-case repeated-vocabulary text, "Use this
// crop"-style rAF heartbeat) found a 211ms single-frame main-thread gap —
// smaller than the scan-document warpToRect case (368ms) but the same
// class of bug, found in the same audit pass. pageItemsByPage is now
// handed to the worker instead of the already-computed matches array.
let _glossaryWorker = null;
function _ensureGlossaryWorker() {
  if (!_glossaryWorker) {
    _glossaryWorker = new Worker(new URL('./glossaryWorker.js', import.meta.url));
  }
  return _glossaryWorker;
}

async function _runGlossary(filesSnapshot, { dictionary = [] } = {}) {
  if (!_checkSize(filesSnapshot[0], maxFileMb('glossary'))) { _abortUI(); return; }
  const file = filesSnapshot[0];

  if (dictionary.length === 0) {
    _handleError('glossary', t('val_glossary_no_dictionary'));
    return;
  }

  try {
    setProgress(5, t('prog_glossary_load'));
    await loadPdfJs();
    const buffer = file._decryptedBuffer ? file._decryptedBuffer.slice(0) : await preprocessPdfBuffer(await _readSelected(file));
    // pdf.js's getDocument() spawns its own internal worker and transfers
    // the underlying ArrayBuffer to it — detaching `buffer` in the
    // process (confirmed empirically: without this .slice(0) copy, the
    // later worker.postMessage({file: buffer}, [buffer]) throws
    // "ArrayBuffer at index 0 is already detached"). Give pdf.js its own
    // independent copy so `buffer` itself stays valid for the transfer
    // to glossaryWorker.js afterwards.
    const pdfJsDoc = await window.pdfjsLib.getDocument({ isEvalSupported: false, data: new Uint8Array(buffer.slice(0)) }).promise;
    const pageCount = pdfJsDoc.numPages;
    if (pageCount === 0) throw new Error('PDF has no pages');

    setProgress(15, t('prog_glossary_search'));
    const pageItemsByPage = [];
    for (let i = 1; i <= pageCount; i++) {
      const page    = await pdfJsDoc.getPage(i);
      const content = await page.getTextContent();
      pageItemsByPage.push(content.items);
      setProgress(15 + Math.round((i / pageCount) * 25), t('prog_glossary_search'));
    }

    const hasAnyText = pageItemsByPage.some(items => items.some(it => it.str && it.str.trim()));
    if (!hasAnyText) {
      _handleError('glossary', t('val_glossary_no_text_layer'));
      return;
    }

    // Matching (regex scan over every line × every dictionary term) and
    // annotation-writing both happen inside glossaryWorker.js now — see
    // the comment above _ensureGlossaryWorker for why matching moved off
    // the main thread. pageItemsByPage (plain, structured-cloneable
    // {str, transform, width} objects — no pdf.js dependency) is handed
    // over instead of an already-computed matches array.
    setProgress(45, t('prog_glossary_write'));
    const worker = _ensureGlossaryWorker();
    worker.postMessage({ file: buffer, options: { pageItemsByPage, dictionary } }, [buffer]);

    worker.onmessage = (e) => {
      const data = e.data;
      if (data.type === 'progress') {
        setProgress(Math.max(15, data.value), data.label);
      } else if (data.type === 'done') {
        if (!(data.result instanceof ArrayBuffer)) {
          _handleError('glossary', 'Unexpected result from worker'); return;
        }
        isProcessing = false;
        setFilesLocked(false);
        hideCancelBtn();
        setProgress(100, t('prog_done'));

        const blob     = new Blob([data.result], { type: 'application/pdf' });
        const base     = file.name.replace(/\.pdf$/i, '');
        const filename = `${base}-glossary.pdf`;
        const desc     = t('desc_glossary', { count: data.annotationCount });

        document.dispatchEvent(new CustomEvent('pdfree:success', {
          detail: { tool: 'glossary', blob, desc, filename }
        }));
        // Same defensive cap the worker enforces (see glossaryWorker.js's
        // _GLOSSARY_MAX_MATCHES) — only fires on genuinely pathological
        // input, not realistic large documents.
        if (data.truncated) {
          showToast(t('warn_glossary_truncated', { n: data.matchCount }), 6000);
        }
      } else if (data.type === 'error') {
        isProcessing = false;
        setFilesLocked(false);
        hideCancelBtn();
        _handleError('glossary', data.code === 'no_matches' ? t('val_glossary_no_matches') : data.message);
      }
    };
    worker.onerror = (e) => {
      isProcessing = false;
      setFilesLocked(false);
      hideCancelBtn();
      _handleError('glossary', e.message || 'Worker error');
    };
  } catch (err) {
    isProcessing = false;
    setFilesLocked(false);
    hideCancelBtn();
    _handleError('glossary', err.message || 'Processing error');
  }
}

// ── Resize (fit/fill/actual-size onto a target paper size) ──────
//
// Own persistent Worker instance, same rationale as _organizeWorker above:
// js/worker.js is off-limits and importScripts('pdf-lib.min.js') is worth
// paying once per session, not once per submission.
let _resizeWorker = null;
function _ensureResizeWorker() {
  if (!_resizeWorker) {
    _resizeWorker = new Worker(new URL('./resizeWorker.js', import.meta.url));
  }
  return _resizeWorker;
}

async function _runResize(filesSnapshot, { targetSize = 'a4', mode = 'fit', marginPt = 28, orientation = 'auto', customSizePt } = {}) {
  if (!_checkSize(filesSnapshot[0], maxFileMb('resize'))) { _abortUI(); return; }
  const file   = filesSnapshot[0];
  const buffer = file._decryptedBuffer ? file._decryptedBuffer.slice(0) : await preprocessPdfBuffer(await _readSelected(file));
  setProgress(5, t('prog_resize'));

  const worker = _ensureResizeWorker();
  worker.postMessage({ file: buffer, options: { targetSize, mode, marginPt, orientation, customSizePt } }, [buffer]);

  worker.onmessage = (e) => {
    const data = e.data;
    if (data.type === 'progress') {
      setProgress(data.value, data.label);
    } else if (data.type === 'done') {
      if (!(data.result instanceof ArrayBuffer)) {
        _handleError('resize', 'Unexpected result from worker'); return;
      }
      isProcessing = false;
      setFilesLocked(false);
      hideCancelBtn();
      setProgress(100, t('prog_done'));

      const blob     = new Blob([data.result], { type: 'application/pdf' });
      const base     = file.name.replace(/\.pdf$/i, '');
      const filename = `${base}-resized.pdf`;
      const desc     = t('desc_resize', { pages: data.pageCount, size: fmtSize(blob.size) });

      document.dispatchEvent(new CustomEvent('pdfree:success', {
        detail: { tool: 'resize', blob, desc, filename }
      }));
    } else if (data.type === 'error') {
      isProcessing = false;
      setFilesLocked(false);
      hideCancelBtn();
      _handleError('resize', data.message);
    }
  };
  worker.onerror = (e) => {
    isProcessing = false;
    setFilesLocked(false);
    hideCancelBtn();
    _handleError('resize', e.message || 'Worker error');
  };
}

// ── Pages per Sheet (N-up) ─────────────────────────────────────
//
// Own persistent Worker, same rationale as _resizeWorker above. Several
// PDFs make one stack (invoices come one per file); the geometry is
// js/nupLayout.js's, shared with nupUI.js's preview.
let _nupWorker = null;
function _ensureNupWorker() {
  if (!_nupWorker) {
    _nupWorker = new Worker(new URL('./nupWorker.js', import.meta.url));
  }
  return _nupWorker;
}

async function _runNup(filesSnapshot, options = {}) {
  if (!_checkTotalSize(filesSnapshot, maxFileMb('nup'))) { _abortUI(); return; }
  // A photo becomes one PDF page first, by the same conversion as Merge's
  // (Images → PDF's, the photo's EXIF turn); "fit as many" sizes it (nupUI)
  const buffers = [];
  for (const f of filesSnapshot) {
    if (/\.ofd$/i.test(f.name)) {
      // an OFD e-invoice, as the preview drew it (ofdRender.js, loaded only for one)
      const { ofdResultOf, ofdIssueMessage } = await import('./ofdRender.js');
      const result = await ofdResultOf(f);
      const issue = ofdIssueMessage(f, result);
      if (issue) {
        _abortUI();
        _handleError('nup', issue, result ? 'ofd_incomplete' : 'ofd_unreadable');
        return;
      }
      buffers.push(result.pdf.slice(0));
      continue;
    }
    if (!isMergeImage(f)) {
      buffers.push(f._decryptedBuffer ? f._decryptedBuffer.slice(0) : await preprocessPdfBuffer(await _readSelected(f)));
      continue;
    }
    const page = await photoToPdf(f);
    if (!page) {
      _handleError('nup', t('nup_photo_unreadable', { name: f.name }), 'image_unreadable');
      return;
    }
    buffers.push(page);
  }
  setProgress(5, t('prog_nup'));

  const worker = _ensureNupWorker();
  worker.postMessage({ files: buffers, options }, buffers);
  const done = () => { isProcessing = false; setFilesLocked(false); hideCancelBtn(); };

  worker.onmessage = (e) => {
    const data = e.data;
    if (data.type === 'progress') {
      setProgress(data.value, data.label);
    } else if (data.type === 'done') {
      if (!(data.result instanceof ArrayBuffer)) { done(); _handleError('nup', 'Unexpected result from worker'); return; }
      done();
      setProgress(100, t('prog_done'));
      const blob = new Blob([data.result], { type: 'application/pdf' });
      const base = filesSnapshot[0].name.replace(/\.pdf$/i, '');
      const filename = `${base}-${{ invoices: 'invoices', booklet: 'booklet' }[options.mode] || 'n-up'}.pdf`;
      // a booklet's PDF pages are the two sides of each sheet of paper
      const sheets = options.booklet ? data.sheetCount / 2 : data.sheetCount;
      const desc = t('desc_nup', { pages: data.pageCount, sheets, size: fmtSize(blob.size) });
      // what was used, for the analytics (privacy page): the layout, never the files —
      // "invoices-2-cut", "pages-4", "pack-cut", "booklet"; the page count as a range
      // "fit as many" has no per-sheet count: "pack", "pack-cut", "pack-order-cut"
      const mode = options.booklet ? 'booklet'
        : options.pack ? `pack${options.keepOrder ? '-order' : ''}${options.cutLines ? '-cut' : ''}`
        : `${options.mode}-${options.perSheet}${options.cutLines ? '-cut' : ''}${options.numbers ? '-num' : ''}`;
      document.dispatchEvent(new CustomEvent('pdfree:success', { detail: { tool: 'nup', blob, desc, filename, mode, pages: data.pageCount } }));
    } else if (data.type === 'error') {
      done();
      _handleError('nup', data.message);
    }
  };
  worker.onerror = (e) => { done(); _handleError('nup', e.message || 'Worker error'); };
}

// ── Split Manga Pages ──────────────────────────────────────────
//
// Own persistent Worker instance, same rationale as _organizeWorker/
// _resizeWorker above: js/worker.js is off-limits and importScripts
// ('pdf-lib.min.js') is worth paying once per session, not once per
// submission.
let _mangaSplitWorker = null;
function _ensureMangaSplitWorker() {
  if (!_mangaSplitWorker) {
    _mangaSplitWorker = new Worker(new URL('./mangaSplitWorker.js', import.meta.url));
  }
  return _mangaSplitWorker;
}

async function _runMangaSplit(filesSnapshot, { rtl = true, skipPages = [] } = {}) {
  if (!_checkSize(filesSnapshot[0], maxFileMb('mangaSplit'))) { _abortUI(); return; }
  const file   = filesSnapshot[0];
  const buffer = file._decryptedBuffer ? file._decryptedBuffer.slice(0) : await preprocessPdfBuffer(await _readSelected(file));
  setProgress(5, t('prog_manga_split'));

  const worker = _ensureMangaSplitWorker();
  worker.postMessage({ file: buffer, options: { rtl, skipPages } }, [buffer]);

  worker.onmessage = (e) => {
    const data = e.data;
    if (data.type === 'progress') {
      setProgress(data.value, data.label);
    } else if (data.type === 'done') {
      if (!(data.result instanceof ArrayBuffer)) {
        _handleError('mangaSplit', 'Unexpected result from worker'); return;
      }
      isProcessing = false;
      setFilesLocked(false);
      hideCancelBtn();
      setProgress(100, t('prog_done'));

      const blob     = new Blob([data.result], { type: 'application/pdf' });
      const base     = file.name.replace(/\.pdf$/i, '');
      const filename = `${base}-split.pdf`;
      const desc     = t('desc_manga_split', { pages: data.pageCount, size: fmtSize(blob.size) });

      document.dispatchEvent(new CustomEvent('pdfree:success', {
        detail: { tool: 'mangaSplit', blob, desc, filename }
      }));
    } else if (data.type === 'error') {
      isProcessing = false;
      setFilesLocked(false);
      hideCancelBtn();
      _handleError('mangaSplit', data.message);
    }
  };
  worker.onerror = (e) => {
    isProcessing = false;
    setFilesLocked(false);
    hideCancelBtn();
    _handleError('mangaSplit', e.message || 'Worker error');
  };
}

// ── Fill: custom tab order ────────────────────────────────────
//
// Own persistent Worker instance, same rationale as _organizeWorker/
// _resizeWorker above. Must run BEFORE the shared-worker fill pipeline,
// on the original unfilled bytes — js/worker.js's handleFill() defaults
// to flatten()ing the form, which deletes the AcroForm/widget dicts
// entirely, leaving nothing left to reorder afterward. This worker only
// mutates structural field order (/Annots + /Tabs); values, fonts,
// flatten and signatures all still go through the existing, unmodified
// _runWorkerTool('fill', ...) pipeline exactly as before.
let _fillOrderWorker = null;
function _ensureFillOrderWorker() {
  if (!_fillOrderWorker) {
    _fillOrderWorker = new Worker(new URL('./fillOrderWorker.js', import.meta.url));
  }
  return _fillOrderWorker;
}

async function _runFillOrder(filesSnapshot, params) {
  const { tabOrderMode, tabOrder, ...fillParams } = params;
  if (!tabOrderMode) {
    await _runWorkerTool('fill', filesSnapshot, fillParams);
    return;
  }

  if (!_checkSize(filesSnapshot[0], maxFileMb('fill'))) { _abortUI(); return; }
  const file     = filesSnapshot[0];
  const original = file._decryptedBuffer ? file._decryptedBuffer.slice(0) : await preprocessPdfBuffer(await _readSelected(file));
  setProgress(3, t('prog_fill_order'));

  const worker = _ensureFillOrderWorker();
  worker.postMessage({ file: original, options: { mode: tabOrderMode, fieldOrder: tabOrder } }, [original]);

  // Intermediate progress from fillOrderWorker is intentionally not
  // forwarded — reordering is near-instant and _runWorkerTool's own
  // setProgress(5, ...) takes over right after, so relaying fine-grained
  // percentages here would just make the bar jump backward at the handoff.
  worker.onmessage = (e) => {
    const data = e.data;
    if (data.type === 'done') {
      if (!(data.result instanceof ArrayBuffer)) {
        _handleError('fill', 'Unexpected result from worker'); return;
      }
      _runWorkerTool('fill', filesSnapshot, fillParams, data.result);
    } else if (data.type === 'error') {
      isProcessing = false;
      setFilesLocked(false);
      hideCancelBtn();
      _handleError('fill', data.message);
    }
  };
  worker.onerror = (e) => {
    isProcessing = false;
    setFilesLocked(false);
    hideCancelBtn();
    _handleError('fill', e.message || 'Worker error');
  };
}

// ── Clean Scan (whiten scanned-document backgrounds) ────────────
//
// Own persistent Worker instance, same rationale as the other dedicated
// workers above. Different shape from those, though: pdf.js has no
// working precedent in this codebase for running inside a Worker (every
// existing worker only ever does pdf-lib/pixel work — pdf.js rendering
// always stays main-thread, see ocrUI.js/pdf2jpgUI.js), so THIS function
// drives the render loop itself — one page at a time, sequential, never
// parallel (matches pdf2jpgUI.js's own bounded-concurrency discipline;
// full-DPI raster pages are far heavier than that file's 160px thumbs) —
// and cleanScanWorker.js only ever receives already-rendered bitmaps.
// Personalized copies (the users' "watermark-batch" request): one PDF per name,
// {name} in the text replaced by it, through the same watermarkTextWorker as a
// single run — so every option (position, tile, rotation, pages, layer) and
// the raster fallback for scripts the font lacks (CJK) apply to each copy.
// All-or-nothing: a failing copy stops the run and names it. ZIP up to 100 MiB.
const _WM_COPIES_ZIP_CAP = 100 * 1024 * 1024;
function _wmCopyFileName(base, name, used) {
  // characters a file name can't hold, and control characters (char codes below 32)
  const clean = [...name].map(c => (c.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(c) ? '_' : c)).join('').replace(/\s+/g, ' ').trim().slice(0, 80) || 'copy';
  const stem = `${base}-${clean}`;
  const n = (used.get(stem) || 0) + 1;
  used.set(stem, n);
  return n === 1 ? `${stem}.pdf` : `${stem} (${n}).pdf`;
}

async function _runWatermarkCopies(filesSnapshot, params) {
  const file = filesSnapshot[0];
  if (!_checkSize(file, maxFileMb('watermark'))) { _abortUI(); return; }
  const source = file._decryptedBuffer ? file._decryptedBuffer.slice(0) : await preprocessPdfBuffer(await _readSelected(file));
  const names = params.copies;
  const base = file.name.replace(/\.pdf$/i, '');
  await loadJSZip();
  const zip = new window.JSZip();
  const used = new Map();
  let total = 0, pages = 0;
  for (let i = 0; i < names.length; i++) {
    if (!isProcessing) return;   // cancelled between copies
    setProgress(Math.round(5 + 88 * i / names.length), copyText(`Copy ${i + 1} of ${names.length}…`, `正在生成第 ${i + 1}/${names.length} 份…`));
    let data;
    try {
      data = await watermarkTextRequest(source.slice(0), { ...params, copies: null, text: params.text.replaceAll('{name}', names[i]) });
    } catch (err) {
      isProcessing = false; setFilesLocked(false); hideCancelBtn();
      const why = err.code === 'unsupported-characters' ? t('err_watermark_unsupported_chars') : err.message;
      _handleError('watermark', copyText(`Copy ${i + 1} (${names[i]}): ${why}`, `第 ${i + 1} 份（${names[i]}）：${why}`), 'watermark_copies_failed');
      return;
    }
    total += data.result.byteLength;
    if (total > _WM_COPIES_ZIP_CAP) {
      isProcessing = false; setFilesLocked(false); hideCancelBtn();
      _handleError('watermark', copyText(`The copies would exceed 100 MB after ${i + 1} names. Use fewer names per run.`, `生成到第 ${i + 1} 份时将超过 100 MB，请减少每次的姓名数量。`), 'watermark_copies_too_large');
      return;
    }
    pages = data.pageCount;
    zip.file(_wmCopyFileName(base, names[i], used), data.result);
  }
  if (!isProcessing) return;
  setProgress(95, t('prog_zip'));
  const blob = await zip.generateAsync({ type: 'blob', mimeType: 'application/zip' });
  isProcessing = false; setFilesLocked(false); hideCancelBtn();
  setProgress(100, t('prog_done'));
  document.dispatchEvent(new CustomEvent('pdfree:success', {
    detail: { tool: 'watermark', blob, filename: `${base}-personalized.zip`,
              desc: copyText(`${names.length} personalized PDFs · ${pages} pages each · ${fmtSize(blob.size)}`, `${names.length} 份个性化 PDF · 每份 ${pages} 页 · ${fmtSize(blob.size)}`) },
  }));
}

async function _runWatermarkText(filesSnapshot, params) {
  const file = filesSnapshot[0];
  if (!_checkSize(file, maxFileMb('watermark'))) { _abortUI(); return; }
  const buffer = file._decryptedBuffer ? file._decryptedBuffer.slice(0) : await preprocessPdfBuffer(await _readSelected(file));

  setProgress(5, t('prog_watermark'));

  let data;
  try {
    data = await watermarkTextRequest(buffer, params, (value, label) => setProgress(value, label));
  } catch (err) {
    isProcessing = false; setFilesLocked(false); hideCancelBtn();
    if (err.code === 'unsupported-characters') {
      _handleError('watermark', t('err_watermark_unsupported_chars'), 'watermark_unsupported_chars');
    } else {
      _handleError('watermark', err.message);
    }
    return;
  }
  if (!isProcessing) return;

  isProcessing = false;
  setFilesLocked(false);
  hideCancelBtn();
  setProgress(100, t('prog_done'));

  const blob = new Blob([data.result], { type: 'application/pdf' });
  const base = file.name.replace(/\.pdf$/i, '');
  const filename = `${base}-watermarked.pdf`;
  const desc = t('desc_watermark', { pages: data.pageCount, size: fmtSize(blob.size) });

  document.dispatchEvent(new CustomEvent('pdfree:success', {
    detail: { tool: 'watermark', blob, desc, filename }
  }));
}

// ── Page numbers: own worker ──
// See pageNumWorker.js's header. Every page-number job goes there since
// 2026-12-15: worker.js's handlePageNum() (off-limits, no longer called) put
// a number on the unturned page, so on a page with /Rotate it came out on its
// side or upside down; pageNumWorker draws the plain numbers the same way
// (Helvetica, the same grey, size and place) and turns them with the page.
let _pageNumWorker = null;
function _pageNumRequest(fileBuffer, options, onProgress) {
  return new Promise((resolve, reject) => {
    if (!_pageNumWorker) _pageNumWorker = new Worker(new URL('./pageNumWorker.js', import.meta.url));
    const worker = _pageNumWorker;
    worker.onmessage = (e) => {
      const data = e.data;
      if (data.type === 'progress') { onProgress?.(data.value, data.label); return; }
      if (data.type === 'done')     { resolve(data); return; }
      if (data.type === 'error')    { const err = new Error(data.message); err.code = data.code; err.chars = data.chars; reject(err); }
    };
    worker.onerror = (e) => reject(new Error(e.message || 'Worker error'));
    worker.postMessage({ fileBuffer, options }, [fileBuffer]);
  });
}

async function _runPageNumText(filesSnapshot, params) {
  const file = filesSnapshot[0];
  if (!_checkSize(file, maxFileMb('pagenum'))) { _abortUI(); return; }
  const buffer = file._decryptedBuffer ? file._decryptedBuffer.slice(0) : await preprocessPdfBuffer(await _readSelected(file));

  setProgress(5, t('prog_pagenum'));

  let data;
  try {
    data = await _pageNumRequest(buffer, params, (value, label) => setProgress(value, label));
  } catch (err) {
    isProcessing = false; setFilesLocked(false); hideCancelBtn();
    if (err.code === 'rtl') _handleError('pagenum', t('err_pagenum_rtl'), 'pagenum_rtl');
    else if (err.code === 'unsupported-characters') _handleError('pagenum', t('err_pagenum_unsupported_chars', { chars: (err.chars || []).join(' ') }), 'pagenum_unsupported_chars');
    else if (err.code === 'font-load') _handleError('pagenum', t('err_cdn_lib_unavailable', { lib: 'Noto Sans' }), 'pagenum_font_load');
    else _handleError('pagenum', err.message);
    return;
  }
  if (!isProcessing) return;

  isProcessing = false;
  setFilesLocked(false);
  hideCancelBtn();
  setProgress(100, t('prog_done'));

  const blob = new Blob([data.result], { type: 'application/pdf' });
  const base = file.name.replace(/\.pdf$/i, '');
  const desc = t('desc_pagenum', { pages: data.pageCount, size: fmtSize(blob.size) });
  document.dispatchEvent(new CustomEvent('pdfree:success', {
    detail: { tool: 'pagenum', blob, desc, filename: `${base}-numbered.pdf` }
  }));
}

// ── Add Form Fields: dedicated Unicode-capable worker ──────────────────
// See js/formFieldsWorker.js's own header for the full rationale — same
// "own dedicated worker, own embedded font" pattern as the text-watermark
// route just above, applied to a different tool.
let _formFieldsWorker = null;
function _ensureFormFieldsWorker() {
  if (!_formFieldsWorker) {
    _formFieldsWorker = new Worker(new URL('./formFieldsWorker.js', import.meta.url));
  }
  return _formFieldsWorker;
}

// Regular (not Bold) weight — form-field text is body copy, not a stamp.
let _liberationSansRegularPromise = null;
function _loadLiberationSansRegular() {
  if (!_liberationSansRegularPromise) {
    const url = new URL('./vendor/liberation-fonts/LiberationSans-Regular.ttf', import.meta.url).href;
    _liberationSansRegularPromise = fetch(url).then(r => {
      if (!r.ok) throw new Error(`Failed to load LiberationSans-Regular.ttf (${r.status})`);
      return r.arrayBuffer();
    });
  }
  return _liberationSansRegularPromise;
}

async function _formFieldsRequest(fileBuffer, fields, onProgress) {
  const fontBytes = await _loadLiberationSansRegular();
  return new Promise((resolve, reject) => {
    const worker = _ensureFormFieldsWorker();
    worker.onmessage = (e) => {
      const data = e.data;
      if (data.type === 'progress') { onProgress?.(data.value, data.label); return; }
      if (data.type === 'done')     { resolve(data); return; }
      if (data.type === 'error')    { reject(new Error(data.message)); return; }
    };
    worker.onerror = (e) => reject(new Error(e.message || 'Worker error'));
    worker.postMessage({ fileBuffer, fields, fontBytes }, [fileBuffer]);
  });
}

async function _runFormFields(filesSnapshot, params) {
  const file = filesSnapshot[0];
  if (!_checkSize(file, maxFileMb('formFields'))) { _abortUI(); return; }
  const buffer = file._decryptedBuffer ? file._decryptedBuffer.slice(0) : await preprocessPdfBuffer(await _readSelected(file));

  setProgress(5, t('prog_formfields'));

  let data;
  try {
    data = await _formFieldsRequest(buffer, params.fields, (value, label) => setProgress(value, label));
  } catch (err) {
    isProcessing = false; setFilesLocked(false); hideCancelBtn();
    _handleError('formFields', err.message);
    return;
  }
  if (!isProcessing) return;

  isProcessing = false;
  setFilesLocked(false);
  hideCancelBtn();
  setProgress(100, t('prog_done'));

  const blob = new Blob([data.result], { type: 'application/pdf' });
  const base = file.name.replace(/\.pdf$/i, '');
  const filename = `${base}-fillable.pdf`;
  const desc = t('desc_formfields', { pages: data.pageCount, size: fmtSize(blob.size) });

  document.dispatchEvent(new CustomEvent('pdfree:success', {
    detail: { tool: 'formFields', blob, desc, filename }
  }));
}

let _cleanScanWorker = null;
function _ensureCleanScanWorker() {
  if (!_cleanScanWorker) {
    _cleanScanWorker = new Worker(new URL('./cleanScanWorker.js', import.meta.url));
  }
  return _cleanScanWorker;
}

// cleanScanWorker.js emits 'progress' zero or more times before its real
// response (only the 'assemble' message type does) — resolve on the
// first non-progress message, relay progress via callback in the meantime.
function _cleanScanWorkerRequest(worker, message, transfer, onProgress) {
  return new Promise((resolve, reject) => {
    worker.onmessage = (e) => {
      const d = e.data;
      if (d.type === 'progress') { onProgress?.(d.value, d.label); return; }
      if (d.type === 'error') { reject(new Error(d.message)); return; }
      resolve(d);
    };
    worker.onerror = (e) => reject(new Error(e.message || 'Worker error'));
    worker.postMessage(message, transfer);
  });
}

const _CS_MAX_PIXELS = 12_000_000;
async function _runCleanScan(filesSnapshot, { mode = 'clean', strength = 0.5, scale = 2, straighten = false, keepColor = true, lightOnDark = false, surround = true } = {}) {
  if (!_checkSize(filesSnapshot[0], maxFileMb('cleanScan'))) { _abortUI(); return; }
  const file = filesSnapshot[0];
  let pdfDoc;

  try {
    setProgress(2, t('prog_clean_scan_load'));
    await loadPdfJs();
    // a photo of a page is cleaned as a one-page PDF (2026-12-04: ~30 people
    // in 90 days dropped a photo here and were turned away)
    const photo  = isMergeImage(file) ? await cleanScanPhotoPdf(file) : null;
    if (isMergeImage(file) && !photo) throw new Error(t('nup_photo_unreadable', { name: file.name }));
    const buffer = photo ? photo.slice(0) : file._decryptedBuffer ? file._decryptedBuffer.slice(0) : await preprocessPdfBuffer(await _readSelected(file));
    pdfDoc = await window.pdfjsLib.getDocument({ isEvalSupported: false, data: new Uint8Array(buffer) }).promise;
    const pageCount = pdfDoc.numPages;
    if (pageCount === 0) throw new Error('PDF has no pages');

    const worker     = _ensureCleanScanWorker();
    const pages      = [];
    const pageSizes  = [];
    let minDpi = Infinity;
    let maxDpi = 0;

    // One page cleaned at a time (see comment above); the next page is drawn
    // on this thread while the worker cleans the current one — they took
    // turns: on a phone 194 s of drawing waited on 555 s of cleaning for an
    // 81 MB scan (2026-12-30). The same bitmaps either way.
    // Standard quality looks at the first pages' text: lines under
    // CS_SMALL_LINE_PX at 144 dpi lose thin strokes in cleaning, so such a
    // document is cleaned at 216 dpi (js/cleanScanTextSize.js). Decided once,
    // on the first of up to 3 pages where lines can be measured.
    let runScale   = scale;
    let sizeChecks = scale === 2 ? 3 : 0;
    const smallText = (canvas, s) => {
      sizeChecks--;
      const x0 = Math.floor(canvas.width / 4), w = Math.max(1, Math.floor(canvas.width / 2));
      const px = lineHeightPx(canvas.getContext('2d').getImageData(x0, 0, w, canvas.height).data, w, canvas.height);
      if (px == null) return false;
      sizeChecks = 0;
      if (px * 2 / s >= CS_SMALL_LINE_PX) return false;
      runScale = 3;
      return true;
    };
    const drawPage = async i => {
      const page = await pdfDoc.getPage(i);
      const vp1  = page.getViewport({ scale: 1 }); // unscaled viewport = page size in points

      // "The ImageBitmap could not be allocated" (a real report, CLEANSCAN-
      // B536): a large page at scale 2–3 is a canvas of tens of megapixels,
      // and each page's canvas stayed allocated until garbage collection. The
      // render is capped at _CS_MAX_PIXELS (a scanned A4 at 300 dpi is 8.7 MP —
      // nothing a scan holds is lost below that), the canvas is released as
      // soon as its bitmap exists, and a failed allocation is retried once at
      // half the size instead of failing the whole document.
      const renderPage = async (s, measure = false) => {
        const vp     = page.getViewport({ scale: s });
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(vp.width));
        canvas.height = Math.max(1, Math.round(vp.height));
        if (canvas.width * canvas.height > _CS_MAX_PIXELS) {
          canvas.width = Math.max(1, Math.floor(vp.width));
          canvas.height = Math.max(1, Math.floor(vp.height));
        }
        try {
          await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
          if (measure && smallText(canvas, s)) return null;   // drawn again at 216 dpi
          return await createImageBitmap(canvas);
        } finally {
          canvas.width = 0; canvas.height = 0;
        }
      };
      const fitFor = s => Math.min(s, Math.sqrt(_CS_MAX_PIXELS / (vp1.width * vp1.height)));
      let bitmap;
      try { bitmap = (await renderPage(fitFor(runScale), sizeChecks > 0)) ?? await renderPage(fitFor(runScale)); }
      catch { bitmap = await renderPage(fitFor(runScale) / 2); }
      page.cleanup?.();
      return { bitmap, vp1 };
    };
    let next = drawPage(1);
    for (let i = 1; i <= pageCount; i++) {
      const { bitmap, vp1 } = await next;
      pageSizes.push({ width: vp1.width, height: vp1.height });
      next = i < pageCount ? drawPage(i + 1) : null;
      next?.catch(() => {});   // a failed draw is thrown where it is awaited, next turn

      const result = await _cleanScanWorkerRequest(
        worker,
        { type: 'processPage', index: i - 1, bitmap, mode, strength, straighten, keepColor, lightOnDark, surround },
        [bitmap]
      );
      pages.push(result);
      const dpi = Math.round(72 * Math.min(result.width / vp1.width, result.height / vp1.height));
      minDpi = Math.min(minDpi, dpi);
      maxDpi = Math.max(maxDpi, dpi);

      setProgress(5 + Math.round((i / pageCount) * 80), t('prog_clean_scan_page', { n: i, total: pageCount }));
    }

    const done = await _cleanScanWorkerRequest(
      worker,
      { type: 'assemble', pages, pageSizes },
      pages.map(p => p.bytes),
      (value, label) => setProgress(Math.max(85, value), label)
    );

    if (!(done.result instanceof ArrayBuffer)) {
      _handleError('cleanScan', 'Unexpected result from worker'); return;
    }

    isProcessing = false;
    setFilesLocked(false);
    hideCancelBtn();
    setProgress(100, t('prog_done'));

    const blob     = new Blob([done.result], { type: 'application/pdf' });
    const base     = file.name.replace(/\.pdf$/i, '');
    const filename = `${base}-cleaned.pdf`;
    const dpi      = minDpi === maxDpi ? String(minDpi) : `${minDpi}–${maxDpi}`;
    const desc     = `${t('desc_clean_scan', { pages: done.pageCount, size: fmtSize(blob.size) })} · ${dpi} DPI`;

    document.dispatchEvent(new CustomEvent('pdfree:success', {
      detail: { tool: 'cleanScan', blob, desc, filename }
    }));
  } catch (err) {
    isProcessing = false;
    setFilesLocked(false);
    hideCancelBtn();
    _handleError('cleanScan', err.message || 'Processing error');
  } finally {
    if (pdfDoc) void pdfDoc.destroy().catch(() => {});
  }
}

// ── E-Reader Optimizer ────────────────────────────────────────
// Dedicated js/ereaderWorker.js, not the shared js/worker.js — same
// reasoning as Clean Scan above (pdf.js rendering stays main-thread here).

// A fresh pool, sized to the device, is created per run (not a persistent
// singleton like most other worker helpers in this file) and terminated at
// the end of every run — successful, errored, or cancelled. See _runEreader
// below for why a pool instead of one worker: large books were genuinely
// slow with only one page in flight at a time.
let _ereaderPool = null; // Worker[] | null

function _createEreaderPool(size) {
  return Array.from({ length: size }, () => new Worker(new URL('./ereaderWorker.js', import.meta.url)));
}

function _terminateEreaderPool() {
  if (_ereaderPool) { _ereaderPool.forEach(w => w.terminate()); _ereaderPool = null; }
}

// Every in-flight request's reject is tracked here (not just the latest
// one, unlike _batchCancelReject above) — with a pool, several requests are
// genuinely in flight at once, and cancelEreader() below must unstick ALL
// of them, not just whichever one happened to be assigned last.
const _ereaderPendingRejects = new Set();

function _ereaderWorkerRequest(worker, message, transfer, onProgress) {
  return new Promise((resolve, reject) => {
    const settle = (fn, val) => { _ereaderPendingRejects.delete(reject); fn(val); };
    _ereaderPendingRejects.add(reject);
    worker.onmessage = (e) => {
      const d = e.data;
      if (d.type === 'progress') { onProgress?.(d.value, d.label); return; }
      if (d.type === 'error') { settle(reject, new Error(d.message)); return; }
      settle(resolve, d);
    };
    worker.onerror = (e) => settle(reject, new Error(e.message || 'Worker error'));
    worker.postMessage(message, transfer);
  });
}

// Wired as this tool's `cancel` registry hook (see toolRegistry.js) — ereader
// uses its own dedicated worker pool, never the shared js/worker.js instance
// the default cancelProcess() terminates, so without this hook clicking
// Cancel mid-run silently did nothing to the actual in-flight crop/encode
// work (found while rewriting this function for pool-based parallelism,
// unrelated to that change but the same rewrite touched every code path
// that needed to know about it). Rejects every in-flight worker request
// (there can be several at once with a pool) so _runEreader's Promise.all
// unwinds instead of hanging, then terminates every pool worker outright —
// discarding whatever page(s) were mid-flight is fine, the whole point is
// stopping immediately.
export function cancelEreader() {
  const err = new _BatchCancelled();
  for (const reject of _ereaderPendingRejects) reject(err);
  _ereaderPendingRejects.clear();
  _terminateEreaderPool();
  isProcessing = false;
  setFilesLocked(false);
  hideProgress();
  hideCancelBtn();
  setButtonReady(TOOLS.ereader.btn);
  showToast(t('cancelled'));
}

const _EREADER_SAMPLE_MAX     = 12;   // pages sampled to compute the one global crop rect
const _EREADER_BBOX_EDGE      = 560;  // downsample long edge for bbox detection — cheap, doesn't need full DPI
const _EREADER_RENDER_SCALE   = 2.5;  // main-thread render scale for the real per-page pass
const _EREADER_OUTPUT_HEIGHT  = 1800; // fixed output pixel height, every page — sharp enough for e-ink
const _EREADER_PAGE_HEIGHT_PT = 792;  // fixed output PDF page height (points), every page

async function _runEreader(filesSnapshot, { device = 'kindle', grayscale = true, contrast = 0.5, quality = 0.85, columnMode = 'auto' } = {}) {
  if (!_checkSize(filesSnapshot[0], maxFileMb('ereader'))) { _abortUI(); return; }
  const file = filesSnapshot[0];

  try {
    setProgress(2, t('prog_ereader_load'));
    await loadPdfJs();
    const buffer = file._decryptedBuffer ? file._decryptedBuffer.slice(0) : await preprocessPdfBuffer(await _readSelected(file));
    const pdfDoc = await window.pdfjsLib.getDocument({ isEvalSupported: false, data: new Uint8Array(buffer) }).promise;
    const pageCount = pdfDoc.numPages;
    if (pageCount === 0) throw new Error('PDF has no pages');

    const targetAspect = (DEVICE_PRESETS[device] || DEVICE_PRESETS.kindle).aspect;

    // ── Sample pages, detect per-page content bbox + 2-column gutter,
    // reconcile to one global crop + one global column-split decision ──
    // (main thread only — pdf.js never runs inside a Worker in this codebase,
    // see ereaderWorker.js's header comment)
    setProgress(4, t('prog_ereader_analyze'));
    const sampleIndices = ereaderSampleIndices(pageCount, _EREADER_SAMPLE_MAX);
    const bboxes  = [];
    const gutters = [];
    let firstPageVp1 = null;

    for (const i of sampleIndices) {
      const page = await pdfDoc.getPage(i);
      const vp1  = page.getViewport({ scale: 1 });
      if (!firstPageVp1) firstPageVp1 = vp1;
      const scale  = _EREADER_BBOX_EDGE / Math.max(vp1.width, vp1.height);
      const vp     = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width  = Math.max(1, Math.round(vp.width));
      canvas.height = Math.max(1, Math.round(vp.height));
      const ctx = canvas.getContext('2d');
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      page.cleanup?.();
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const bbox = contentBBox(data, canvas.width, canvas.height);
      bboxes.push(bbox);
      gutters.push(detectColumnGutter(data, canvas.width, canvas.height, bbox));
    }

    const reconciled  = padBBox(reconcileGlobalCrop(bboxes));
    const columnSplit = columnMode === 'off' ? { enabled: false, centerFrac: null } : reconcileColumnSplit(gutters);
    // When splitting, skip the whole-page aspect composition below — expanding
    // the FULL width toward a single-page device ratio before the cut would
    // waste padding on content about to be split in half anyway. Each half
    // gets its own device-aspect fit for free via the worker's existing
    // "contain" letterbox step (see ereaderWorker.js), no separate
    // composeWithAspect call needed per half.
    const cropRect = columnSplit.enabled
      ? reconciled
      : composeWithAspect(reconciled, firstPageVp1.width, firstPageVp1.height, targetAspect);

    const outputHeight = _EREADER_OUTPUT_HEIGHT;
    const outputWidth  = Math.round(outputHeight * targetAspect);
    const pageSize = {
      width:  Math.round(_EREADER_PAGE_HEIGHT_PT * targetAspect),
      height: _EREADER_PAGE_HEIGHT_PT,
    };

    // ── Parallel page processing across a worker pool ──────────────
    // Large books (500+ pages) were genuinely slow here: the old code fully
    // round-tripped one page (render → worker → response) before even
    // starting the next page's render, so total time was ~pageCount ×
    // (render + crop/grayscale/contrast/encode) with zero overlap. The
    // render step still has to stay on the main thread (pdf.js never runs
    // inside a Worker in this codebase — see ereaderWorker.js's header
    // comment), but the actual CPU cost — crop/grayscale/contrast/JPEG-
    // encode — now runs on up to hardwareConcurrency workers concurrently.
    //
    // A composite index (sourcePage×10 + subPage) is used instead of a
    // simple incrementing counter, because pages can now complete in ANY
    // order (inherent with a worker pool) — the old outIdx++ scheme relied
    // on strictly sequential completion. Each source page can independently
    // produce 1-3 output pages (single / left+right column split / header+
    // left+right), a decision the worker only makes mid-processing, so this
    // is the simplest scheme that sorts correctly at assembly time
    // regardless of arrival order, without needing to know other pages'
    // sub-page counts in advance. handleAssemble() already sorts by .index
    // before building the PDF, so no change needed on that side.
    const POOL_SIZE = Math.max(1, Math.min(navigator.hardwareConcurrency || 4, 6));
    _ereaderPool = _createEreaderPool(POOL_SIZE);

    const pages = [];
    let nextPageNum = 1;
    let completedSourcePages = 0;

    async function workerLane(worker) {
      for (;;) {
        const pageNum = nextPageNum++;
        if (pageNum > pageCount) return;

        const page = await pdfDoc.getPage(pageNum);
        const vp     = page.getViewport({ scale: _EREADER_RENDER_SCALE });
        const canvas = document.createElement('canvas');
        canvas.width  = Math.round(vp.width);
        canvas.height = Math.round(vp.height);
        await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
        page.cleanup?.();

        const bitmap = await createImageBitmap(canvas);
        const result = await _ereaderWorkerRequest(
          worker,
          {
            type: 'processPage', index: pageNum - 1, cropRect, bitmap,
            columnSplit: columnSplit.enabled ? { centerFrac: columnSplit.centerFrac } : null,
            grayscale, contrast, quality, outputWidth, outputHeight,
          },
          [bitmap]
        );
        result.pages.forEach((p, sub) => {
          pages.push({ index: (pageNum - 1) * 10 + sub, bytes: p.bytes, format: p.format, width: p.width, height: p.height });
        });

        completedSourcePages++;
        setProgress(8 + Math.round((completedSourcePages / pageCount) * 77), t('prog_ereader_page', { n: completedSourcePages, total: pageCount }));
      }
    }

    await Promise.all(_ereaderPool.map(workerLane));

    const done = await _ereaderWorkerRequest(
      _ereaderPool[0],
      { type: 'assemble', pages, pageSize },
      pages.map(p => p.bytes),
      (value, label) => setProgress(Math.max(85, value), label)
    );

    _terminateEreaderPool();

    if (!(done.result instanceof ArrayBuffer)) {
      _handleError('ereader', 'Unexpected result from worker'); return;
    }

    isProcessing = false;
    setFilesLocked(false);
    hideCancelBtn();
    setProgress(100, t('prog_done'));

    const blob     = new Blob([done.result], { type: 'application/pdf' });
    const base     = file.name.replace(/\.pdf$/i, '');
    const filename = `${base}-ereader.pdf`;
    const desc     = t('desc_ereader', { pages: done.pageCount, size: fmtSize(blob.size) });

    document.dispatchEvent(new CustomEvent('pdfree:success', {
      detail: { tool: 'ereader', blob, desc, filename }
    }));
  } catch (err) {
    _terminateEreaderPool();
    if (err instanceof _BatchCancelled) return; // cancelEreader() already did all cleanup + toast
    isProcessing = false;
    setFilesLocked(false);
    hideCancelBtn();
    _handleError('ereader', err.message || 'Processing error');
  }
}

// ── Compress ───────────────────────────────────────────────────

// The file's bytes as compress sees them (decrypted when an owner password
// was removed on add) — shared by the single-file and batch paths.
async function _readCompressBuffer(file) {
  return file._decryptedBuffer ? file._decryptedBuffer.slice(0) : preprocessPdfBuffer(await _readSelected(file));
}

// Never a bigger file: when compress's result isn't smaller than what it was
// given, that file's own bytes go back instead. Light re-saves without
// touching images and grew 21 of 32 large real PDFs (up to +12 %, 2026-11-04).
async function _notLarger(data, originalSize, file) {
  if (data.compressedSize < originalSize) return { result: data.result, compressedSize: data.compressedSize };
  try {
    const own = await _readCompressBuffer(file);
    return { result: own, compressedSize: own.byteLength };
  } catch {
    return { result: data.result, compressedSize: data.compressedSize };   // the file can't be read again: the result as it is
  }
}

// Lossless pre-pass (js/compressPrepWorker.js — see its header): images
// stored with no /Filter are Flate-encoded before handleCompress, which
// otherwise skips them entirely. Own dedicated worker, NOT the shared
// `_worker` — js/worker.js is off-limits. Resolves with the buffer to
// compress, or null if cancelled. A crash or hang falls back to re-reading
// the original. If that read fails, propagate the error to the caller.
let _compressPrepWorker = null;
let _compressPrepSettle = null;
const _COMPRESS_PREP_TIMEOUT_MS = 60_000;

let _compressPrepXmp = 0;   // XMP streams the last pre-pass removed (0 on fallback)
let _compressPrepScans = 0; // scanned pages the last pre-pass made black and white (C37)
// Images the last pre-pass made smaller — worker.js then skips them (CMYK, 1-bit, ICC), so its
// report never counted them and said "images were kept" under a −71 % result (2026-12-19).
// D300's placed RGB/JPX images are left out of the count: worker.js may count them again.
let _compressPrepImages = { n: 0, saved: 0 };

// Mode D300 for print (CMYK) images (js/cmykD.js), owner-approved 2026-11-06:
// Standard 300 dpi q82, Maximum 300 dpi q75, Light never, a signed file
// never. A manual setting never takes it below 300 dpi; a manual quality is
// used only from 75 up. maxMegapixels: images larger than this are left as
// they are — a first, unmeasured guard for small devices (BASE tier); to be
// set from measurements on real phones.
//
// rgb: JPEG 2000 images (C34), which nothing else in Compress reads, and
// RGB/grey figures drawn smaller than the page (C35), whose dpi worker.js
// misjudges from the page size — the dpi and quality worker.js uses for every
// other RGB/grey image: the chosen resolution (null = keep), else the mode's
// 150/96; the chosen quality, else 82/72.
//
// bitonal: 1-bit scans, still 1 bit (C36): 300 dpi, or the chosen resolution
// (a size target's step too) but never below 200 — dense small print broke
// apart at 150; "Original" (null) keeps them. One byte a pixel while worked
// on, so 4× D300's pixels for the same memory.
//
// scan: only on a size target's strongest steps (scanDpi) — text scans to
// black and white (C37); up to ~5 bytes a pixel while worked on.
//
// cacheKey: one per size-target run — its passes reuse the pre-pass's
// black-and-white pages (js/cmykD.js _cmykdRunCache).
function _cmykDOptions(preset, file, manual = {}) {
  if (preset === 'low' || file?._signed) return null;
  const base = preset === 'high' ? 75 : 82;
  const q = manual.quality ? Math.round(manual.quality * 100) : null;
  return {
    target: Math.max(300, manual.targetDpi || 0),
    quality: q && q >= 75 ? q : base,
    maxMegapixels: isLargeDevice() ? 64 : 16,
    lanes: imageLanes(),
    // JPX decoding (pdf.js's OpenJPEG) peaks at ~20 bytes per pixel (measured:
    // 15.8 MP → ~310 MB, the same on every following image) against ~4 for a
    // CMYK JPEG — so its own cap, from that measurement, not from real phones yet
    rgb: {
      target: 'targetDpi' in manual ? manual.targetDpi : (preset === 'high' ? 96 : 150),
      quality: q || (preset === 'high' ? 72 : 82),
      maxMegapixels: isLargeDevice() ? 24 : 4,
      ...(manual.preferNativeScans ? { preferNativeScans: true } : {}),
    },
    bitonal: { target: 'targetDpi' in manual ? manual.targetDpi && Math.max(200, manual.targetDpi) : 300, maxMegapixels: isLargeDevice() ? 256 : 64 },
    ...(manual.scanDpi ? { scan: { dpi: manual.scanDpi, maxMegapixels: isLargeDevice() ? 64 : 16 } } : {}),
    ...(manual.cacheKey ? { cacheKey: manual.cacheKey } : {}),
  };
}

function _compressPrep(buffer, file, preset, manual, onProgress = null) {
  _compressPrepXmp = 0;
  _compressPrepScans = 0;
  _compressPrepImages = { n: 0, saved: 0 };
  return new Promise((resolve, reject) => {
    let watchdog;
    let settled = false;
    function finish(callback, value) {
      if (settled) return;
      settled = true;
      watchdog?.stop();
      _compressPrepSettle = null;
      callback(value);
    }
    const settle = value => finish(resolve, value);
    const fallback = () => {
      watchdog?.stop();
      _compressPrepWorker?.terminate();
      _compressPrepWorker = null;
      _readCompressBuffer(file).then(settle, error => finish(reject, error));
    };
    if (!_compressPrepWorker) {
      _compressPrepWorker = new Worker(new URL('./compressPrepWorker.js', import.meta.url));
    }
    // the bytes, and how many objects' XMP the pass removed — for the result card;
    // 'progress' while D300 works: each one restarts the watchdog (a big print
    // file can take longer than one watchdog period as a whole)
    _compressPrepWorker.onmessage = (e) => {
      if (e.data.type === 'progress') {
        watchdog.reset();
        // the bar moves through the pre-pass, 5 → 18 % (the main step starts at 18): it sat at
        // "Loading PDF..." 100 s on a 34 MB report, and people left there (2026-11-26)
        // before the images, where each is drawn: page by page (37 s silent on a 288 MB textbook, 2026-12-01)
        if (onProgress && e.data.total > 0 && e.data.phase === 'pages') onProgress(5, t('prog_reading_page', { n: e.data.done, total: e.data.total }));
        else if (onProgress && e.data.total > 0) onProgress(5 + Math.round(13 * e.data.done / e.data.total), t('prog_compress_image', { n: e.data.done, total: e.data.total }));
        return;
      }
      const d = e.data.d;
      _compressPrepImages = {
        n: (d ? d.replaced - d.placed - d.jpx : 0) + (e.data.cmyk || 0) + (e.data.encoded || 0),
        saved: d ? Math.max(0, d.before - d.after) : 0,
      };
      _compressPrepXmp = e.data.xmp || 0; _compressPrepScans = e.data.d?.scans || 0; settle(e.data.result);
    };
    _compressPrepWorker.onerror   = fallback;
    watchdog = startWatchdog(fallback, _COMPRESS_PREP_TIMEOUT_MS);
    _compressPrepSettle = settle;
    // Light keeps every XMP, as handleCompress keeps the catalog's on Light.
    // CMYK Flate images re-deflated (lossless) on Standard/Maximum — never on a
    // signed file: its original images stay byte for byte (criteria v0.2, T12)
    try {
      _compressPrepWorker.postMessage({ file: buffer, stripXmp: preset !== 'low', cmykFlate: preset !== 'low' && !file?._signed, cmykD: _cmykDOptions(preset, file, manual) }, [buffer]);
    } catch {
      fallback();
    }
  });
}

// The result card for a compressed file whose bytes are final
function _compressSucceeded(file, originalSize, final, data, prepXmp, toolKey, extra, mode) {
  isProcessing = false;
  setFilesLocked(false);
  hideCancelBtn();
  setProgress(100, t('prog_done'));
  const blob = new Blob([final.result], { type: 'application/pdf' });

  // Build filename: "report.pdf" → "report-compressed.pdf"
  const baseName = file.name.replace(/\.pdf$/i, '');
  const filename  = `${baseName}-compressed.pdf`;

  const savedBytes = originalSize - final.compressedSize;
  const savedPct  = originalSize > 0
    ? Math.round((savedBytes / originalSize) * 100)
    : 0;
  const desc = savedPct > 0
    ? t('desc_compress_saved', { pct: savedPct })
    : t('desc_compress_optimized');

  document.dispatchEvent(new CustomEvent('pdfree:success', {
    detail: {
      tool: toolKey,  // actual tool key (compress or compress-email) for registry dispatch
      mode,           // 'screen' only; other presets send none, as before
      blob,
      desc,
      filename,
      // Extra data for compression report UI (beyond standard ТЗ)
      compressionReport: {
        originalSize,
        compressedSize: final.compressedSize,
        savedBytes,
        // XMP removed from images/pages by the pre-pass is listed like the catalog's
        report:         prepXmp && data.report ? { ...data.report, hasXMP: true } : data.report,
        ...extra,
      },
    }
  }));

  if (data.report?.wasEncrypted) {
    showToast(t('warn_encrypted_pdf'), 5000);
  }
}

// ── Compress to a size ──────────────────────────────────────────────
// Check the ladder in quality order. Re-encoding and the per-image size
// guard can make a stronger setting produce a larger PDF.
const _TARGET_LADDER = [
  { preset: 'low' },                                   // lossless: structure only
  { preset: 'medium', targetDpi: 300, quality: 0.85 },
  { preset: 'medium', targetDpi: 200, quality: 0.80 },
  { preset: 'medium', targetDpi: 200, quality: 0.75 },
  // Keep small print at 200 dpi if stronger JPEG compression is enough.
  { preset: 'medium', targetDpi: 200, quality: 0.70 },
  { preset: 'medium', targetDpi: 150, quality: 0.75 },
  { preset: 'medium', targetDpi: 150, quality: 0.65 },
  // Below 150 dpi a JPEG text page stops reading; a text scan with no picture
  // goes black and white instead, at 300 then 200 dpi — smaller, and it reads
  // (scanDpi, js/cmykD.js C37). Pictures and photos keep these JPEG steps.
  { preset: 'medium', targetDpi: 120, quality: 0.60, scanDpi: 300 },
  { preset: 'medium', targetDpi: 96,  quality: 0.55, scanDpi: 300 },
  { preset: 'medium', targetDpi: 96,  quality: 0.45, scanDpi: 200 },
  { preset: 'medium', targetDpi: 72,  quality: 0.40, scanDpi: 200 },
  { preset: 'medium', targetDpi: 72,  quality: 0.30, scanDpi: 200 },
];

async function _compressAttempt(original, file, step, options, signal, onProgress, onScan) {
  throwIfAborted(signal);
  const { preset, targetDpi, quality } = step;
  const manual = preset === 'low' ? {} : { targetDpi, quality, preferNativeScans: step.preferNativeScans, scanDpi: step.scanDpi, cacheKey: step.cacheKey };
  const buffer = await _compressPrep(original, file, preset, manual, onProgress);
  throwIfAborted(signal);
  const prepXmp = _compressPrepXmp, prepScans = _compressPrepScans, prepImages = _compressPrepImages;
  const data = await _postToWorkerForBatch({
    tool: 'compress', file: buffer,
    options: { ...options, preset, targetDpi: targetDpi ?? null, quality: quality ?? null },
  }, [buffer], onProgress, { signal, onScan, timeoutKey: 'err_compress_timeout' });
  throwIfAborted(signal);
  if (!(data.result instanceof ArrayBuffer)) throw new Error('Unexpected result type from worker');
  if (preset !== 'low') data.result = await _compressAfterWorker(data.result, step.screen, signal, onProgress);
  throwIfAborted(signal);
  const report = data.report && prepImages.n ? { ...data.report, prepImages: prepImages.n, prepImagesSaved: prepImages.saved } : data.report;
  return { data: { ...data, report, compressedSize: data.result.byteLength }, prepXmp, prepScans };
}

// After the worker (compressPrepWorker _afterWorker): C38, objects the worker's
// own clean-up left unreferenced; and for Screen & email (screen = its dpi),
// CMYK images → RGB on the Maximum output — the very chain the 15 held-out
// print PDFs passed (before the worker, its RGB pass would take them to 96 dpi).
// A copy goes over, so a failure or a time-out keeps the worker's bytes;
// never larger (the pass only answers smaller bytes).
function _compressAfterWorker(buffer, screen, signal, onProgress) {
  return new Promise(resolve => {
    let worker;
    let done = false;
    const finish = result => {
      if (done) return;
      done = true;
      watchdog.stop();
      signal.removeEventListener('abort', cancel);
      worker?.terminate();
      resolve(result);
    };
    const cancel = () => finish(buffer);
    const watchdog = startWatchdog(() => finish(buffer), _COMPRESS_PREP_TIMEOUT_MS);
    signal.addEventListener('abort', cancel, { once: true });
    try {
      worker = new Worker(new URL('./compressPrepWorker.js', import.meta.url));
      worker.onmessage = e => {
        if (e.data.type === 'progress') {
          watchdog.reset();
          const { done: processed, total } = e.data;
          if (total > 0) onProgress?.(96 + Math.round(3 * processed / total), t('prog_compress_image', { n: processed, total }));
          return;
        }
        finish(e.data.result instanceof ArrayBuffer && e.data.result.byteLength < buffer.byteLength ? e.data.result : buffer);
      };
      worker.onerror = () => finish(buffer);
      const copy = buffer.slice(0);
      worker.postMessage({ orphans: true, file: copy,
        ...(screen ? { screen: { target: screen, quality: 72, maxMegapixels: isLargeDevice() ? 64 : 16, lanes: imageLanes() } } : {}) }, [copy]);
    } catch {
      finish(buffer);
    }
  });
}

const _PAGE_REFINE_BUDGET_MS = 750;
// Font candidates compare text, links and raster output on every page.
// Leave room for those checks on a busy device before using the fallback.
const _FONT_SUBSET_BUDGET_MS = 2000;
const _FONT_REPACK_BUDGET_MS = 5000;
const _STREAM_REPACK_BUDGET_MS = 1000;
const _STREAM_REPACK_MAX_OVER = 1.05;
const _OUTLINE_BUDGET_MS = 4300;
const _FONT_HINT_BUDGET_MS = 5000;
const _VECTOR_BUDGET_MS = 4800;

function _isSkiaPdf(buffer) {
  return new TextDecoder('ascii').decode(buffer.slice(0, 8192)).includes('Skia/PDF');
}

function _addFlateSavings(report, repacked) {
  if (!repacked?.streams) return report;
  return { ...report, flateStreamsRepacked: (report.flateStreamsRepacked || 0) + repacked.streams,
    flateSavedBytes: (report.flateSavedBytes || 0) + repacked.savedBytes };
}
const _SCAN_LAYER_BUDGET_MS = 14000;
const _SCAN_ILLUSTRATION_BUDGET_MS = 16500;

function _mayCompressScanLayers(original, targetBytes) {
  // This optional pass preserves high-resolution ink and targets layered scans.
  if (original.byteLength > targetBytes * 4 || original.byteLength > 8 * MB) return false;
  const header = new TextDecoder('ascii').decode(original);
  return header.includes('/JPXDecode') && header.includes('/JBIG2Decode') && header.includes('/SMask');
}

function _runOptionalCompressWorker(url, signal, budget, post) {
  if (signal.aborted) return Promise.resolve(null);
  return new Promise(resolve => {
    let worker;
    let timeout;
    const finish = result => {
      clearTimeout(timeout);
      signal.removeEventListener('abort', cancel);
      worker?.terminate();
      resolve(result);
    };
    const cancel = () => finish(null);
    try {
      worker = new Worker(url);
      worker.onmessage = ({ data }) => finish(data);
      worker.onerror = cancel;
      signal.addEventListener('abort', cancel, { once: true });
      timeout = setTimeout(cancel, budget * deviceSlowness());   // a slower device gets the time the step needs there
      post(worker);
    } catch {
      cancel();
    }
  });
}

function _runOptionalCompressCheck(buffers, targetBytes, signal, budget) {
  return _runOptionalCompressWorker(new URL('./compressPageRefineWorker.js', import.meta.url), signal, budget, worker => {
    const copies = Object.fromEntries(Object.entries(buffers).filter(([, bytes]) => bytes)
      .map(([key, bytes]) => [key, bytes.slice(0)]));
    worker.postMessage({ ...copies, targetBytes }, Object.values(copies));
  });
}

async function _repackCompressStreams(buffer, targetBytes, signal) {
  const response = await _runOptionalCompressWorker(
    new URL('./qpdfWorker.js', import.meta.url), signal, _STREAM_REPACK_BUDGET_MS, worker => {
      const input = buffer.slice(0);
      worker.postMessage({
        type: 'run',
        qpdfJsUrl: new URL('./vendor/qpdf/lib/qpdf.js', import.meta.url).href,
        wasmUrl: new URL('./vendor/qpdf/lib/qpdf.wasm', import.meta.url).href,
        inputs: { 'in.pdf': input },
        args: ['--object-streams=preserve', '--recompress-flate', '--compression-level=9', 'in.pdf', 'out.pdf'],
        outputs: ['out.pdf'],
      }, [input]);
    });
  throwIfAborted(signal);

  // Warnings can indicate a repair or a stream that could not be decoded.
  const output = response?.ok && response.exitCode === 0 && response.outputs?.['out.pdf'];
  if (!(output instanceof Uint8Array) || !output.byteLength || output.byteLength > targetBytes) return null;
  return { result: output.buffer, compressedSize: output.byteLength };
}

const _TARGET_CLEAR_MISS = 1.1;   // the strongest step over the target by more than this: out of reach
const _TARGET_ONE_BY_ONE = 3;     // gentle steps tried in order before halving the rest
const _TARGET_LAST_200 = _TARGET_LADDER.findLastIndex(s => s.targetDpi === 200);

// From this step on, pictures and colour pages are JPEG under 150 dpi, where
// text stops reading (OCR recall held at 150, fell at 120/96/72 — 72 dpi: 2 of
// 36 pages; scripts/bench/scan_floor.py, 2026-11-20). A document office may
// refuse such a file; the user decides (owner, 2026-11-20). Text scans made
// black and white on these steps (C37) still read, so they don't ask.
const _TARGET_READABLE_FLOOR = _TARGET_LADDER.findIndex(s => s.targetDpi != null && s.targetDpi < 150);
const _belowReadable = r => r.index >= _TARGET_READABLE_FLOOR && r.data.report?.imagesRecompressed > 0;

let _compressRunSeq = 0;   // a new cacheKey for each size-target run

// ask({ targetBytes, size, readableSize }) → Promise<boolean>: go below the
// readable floor to meet the size? Without it (null), the old behaviour.
async function _compressToTarget(file, original, originalSize, targetBytes, options, signal, onProgress, ask = null) {
  const steps = _TARGET_LADDER.length;
  const cacheKey = `run${++_compressRunSeq}`;
  const tried = [];
  let smallest = null;
  let chosen = null;
  let qrFallback = null;
  const mayCheckQr = !file._signed && !file._decryptedBuffer && originalSize <= 16 * MB;
  const canRepack = mayCheckQr && originalSize <= 8 * MB && options.preserveText && !options.removeWatermarks;
  let triedStreamRepack = false;
  const tryStreamRepack = (buffer) => {
    const size = buffer.byteLength;
    if (!canRepack || triedStreamRepack || size <= targetBytes || size > targetBytes * _STREAM_REPACK_MAX_OVER) return null;
    triedStreamRepack = true;
    return _repackCompressStreams(buffer, targetBytes, signal);
  };
  const attempt = async (index, step = _TARGET_LADDER[index]) => {
    const start = 5 + tried.length * 90 / (steps + 1);
    const label = t('prog_target_try', { n: tried.length + 1 });
    onProgress(Math.round(start), label);
    const result = await _compressAttempt(original.slice(0), file, {
      ...step, preferNativeScans: step.targetDpi >= 200 && !options.removeWatermarks && !file._decryptedBuffer, cacheKey,
    }, options, signal,
      value => onProgress(Math.round(start + value * 0.9 / (steps + 1)), label));
    tried.push([index, result.data.compressedSize]);
    return { ...result, index, step };
  };

  // The strongest step first: a target out of reach was learned only after
  // all 12 full passes — minutes on a big scan, and "over" at the end (43 %
  // of the people who set a size in 14 days missed it, 3 in 4 of them by more
  // than 2×; 512 KB from a 74 MB scan: 11 passes, 144 s). A stronger step can
  // come out larger than a gentler one (re-encoding, the per-image guard), so
  // only a clear miss (over 10 %) ends the search here; a near one goes down
  // the ladder as before, the strongest pass kept for its last rung; a fit is
  // searched below.
  let triedVector = false;
  const tryVector = async (size, report, scans) => {
    // Near misses can still benefit from the normal ladder and font packing.
    if (triedVector || size <= targetBytes * 1.2 || size > targetBytes * 2.25 || originalSize > 2.2 * MB
        || !options.preserveText || options.removeWatermarks || file._signed || file._decryptedBuffer
        || scans || !report?.pages || _isSkiaPdf(original)) return null;
    triedVector = true;
    onProgress(90, t('prog_target_try', { n: tried.length + 1 }));
    const vector = await _runOptionalCompressCheck({ vectorSource: original }, targetBytes, signal, _VECTOR_BUDGET_MS);
    throwIfAborted(signal);
    if (!(vector?.buffer instanceof ArrayBuffer) || vector.buffer.byteLength > targetBytes) return null;
    const compressedSize = vector.buffer.byteLength;
    const step = _TARGET_READABLE_FLOOR - 1;
    tried.push([step, compressedSize]);
    return { final: { result: vector.buffer, compressedSize },
      data: { report: { pages: report.pages, useObjectStreams: true } }, prepXmp: 0, targetBytes,
      target: { met: true, lossless: false, dpi: 150, quality: 0.60, heavy: false, step, tried } };
  };
  let strongest = null;
  if (originalSize > targetBytes && options.preserveText && !options.removeWatermarks && mayCheckQr
      && _mayCompressScanLayers(original, targetBytes)) {
    const label = t('prog_target_try', { n: 1 });
    onProgress(5, label);
    const budget = originalSize > targetBytes * 2 ? _SCAN_ILLUSTRATION_BUDGET_MS : _SCAN_LAYER_BUDGET_MS;
    const layers = await _runOptionalCompressCheck({ scanLayers: original }, targetBytes, signal, budget);
    throwIfAborted(signal);
    if (layers?.buffer instanceof ArrayBuffer && layers.buffer.byteLength <= targetBytes) {
      const compressedSize = layers.buffer.byteLength;
      const data = { report: { useObjectStreams: true, imagesRecompressed: layers.replaced, imagesSavedBytes: layers.savedBytes } };
      return { final: { result: layers.buffer, compressedSize }, data, prepXmp: 0, targetBytes,
        target: { met: true, lossless: false, layeredScan: true, step: 0, tried: [[0, compressedSize]] } };
    }
  }
  if (originalSize > targetBytes) {
    strongest = await attempt(steps - 1);
    smallest = strongest;
    const size = strongest.data.compressedSize;
    if (size > targetBytes * _TARGET_CLEAR_MISS) chosen = strongest;
    else if (size > targetBytes && originalSize <= 8 * MB && options.preserveText && !options.removeWatermarks
        && !file._signed && !file._decryptedBuffer && !strongest.prepScans
        && strongest.data.report?.imagesRecompressed === 0) {
      // This pass changed no images. Try lossless stream packing before
      // re-running the image ladder on the same near miss.
      const packed = await tryStreamRepack(strongest.data.result);
      if (packed) {
        tried.push([0, packed.compressedSize]);
        return { final: packed, data: { report: strongest.data.report }, prepXmp: strongest.prepXmp,
          targetBytes, target: { met: true, lossless: true, step: 0, tried } };
      }
      const repacked = await _runOptionalCompressCheck({
        fontRepackSource: strongest.data.result, fontRepackOriginal: original,
      }, targetBytes, signal, _FONT_REPACK_BUDGET_MS);
      throwIfAborted(signal);
      if (repacked?.buffer instanceof ArrayBuffer && repacked.buffer.byteLength <= targetBytes) {
        const compressedSize = repacked.buffer.byteLength;
        const report = _addFlateSavings(strongest.data.report, repacked.repacked);
        tried.push([0, compressedSize]);
        return { final: { result: repacked.buffer, compressedSize }, data: { report }, prepXmp: strongest.prepXmp,
          targetBytes, target: { met: true, lossless: true, step: 0, tried } };
      }
    }
    if (size > targetBytes * _TARGET_CLEAR_MISS && size <= targetBytes * 2
        && targetBytes >= 500_000 && originalSize <= 8 * MB && options.preserveText && !options.removeWatermarks
        && !file._signed && !file._decryptedBuffer && !strongest.prepScans
        && strongest.data.report?.imagesRecompressed === 0) {
      const outlines = _isSkiaPdf(original);
      const request = outlines && size <= targetBytes * 1.5 ? { outlineSource: strongest.data.result }
        : outlines ? null : { hintSource: strongest.data.result, hintOriginal: original };
      if (request) {
        const label = t('prog_target_try', { n: tried.length + 1 });
        onProgress(90, label);
        const compact = await _runOptionalCompressCheck(request, targetBytes, signal, outlines ? _OUTLINE_BUDGET_MS : _FONT_HINT_BUDGET_MS);
        throwIfAborted(signal);
        if (compact?.buffer instanceof ArrayBuffer && compact.buffer.byteLength <= targetBytes) {
          const compressedSize = compact.buffer.byteLength;
          const report = _addFlateSavings(strongest.data.report, compact.repacked);
          tried.push([0, compressedSize]);
          return { final: { result: compact.buffer, compressedSize }, data: { report }, prepXmp: strongest.prepXmp,
            targetBytes, target: { met: true, lossless: false, fontOutlines: true, step: 0, tried } };
        }
      }
    }
    const vector = await tryVector(size, strongest.data.report, strongest.prepScans);
    if (vector) return vector;
  }

  const missed = result => {   // a step that didn't fit, kept for the fallbacks below
    const size = result.data.compressedSize;
    if (!smallest || size < smallest.data.compressedSize) smallest = result;
    // the QR fallback: the strongest step at 150 dpi or more that ran and didn't fit
    if (mayCheckQr && result.step.targetDpi >= 150 && size <= 8 * MB && (!qrFallback || result.index > qrFallback.index)) qrFallback = result;
  };
  // The strongest step fits: the gentle steps go one by one, as before (half
  // the targets fit there, in 3.2 passes either way); past them the rest is
  // halved, which runs the answer's gentler neighbour. Halving assumes a
  // stronger step is smaller; at the same dpi it is, but dropping from 200 to
  // 150 dpi can come out larger (150 dpi at q 0.75 against 200 dpi at q 0.70),
  // so an answer under 200 dpi also tries the last 200 dpi step. On the step
  // sizes of 60 documents (1500 targets) this picks the step the one-by-one
  // search picks every time, in 5.7 passes on average, not 6.5 — strong fits
  // 8.0 instead of 10.3 (2026-11-21).
  if (!chosen && strongest && strongest.data.compressedSize <= targetBytes) {
    for (let index = 0; index < _TARGET_ONE_BY_ONE && !chosen; index++) {
      const result = await attempt(index);
      if (result.data.compressedSize <= targetBytes) chosen = result; else missed(result);
    }
    let lo = _TARGET_ONE_BY_ONE, hi = steps - 1, fit = strongest;
    while (!chosen && lo < hi) {
      const mid = (lo + hi) >> 1;
      const result = await attempt(mid);
      if (result.data.compressedSize <= targetBytes) { hi = mid; fit = result; } else { lo = mid + 1; missed(result); }
    }
    if (!chosen && fit.step.targetDpi < 200 && !tried.some(([i]) => i === _TARGET_LAST_200)) {
      const result = await attempt(_TARGET_LAST_200);
      if (result.data.compressedSize <= targetBytes) fit = result; else missed(result);
    }
    chosen ??= fit;
  }
  for (let index = 0; index < steps && !chosen; index++) {
    const result = index === steps - 1 && strongest ? strongest : await attempt(index);
    // _notLarger can return the source as-is when it already fits.
    if (result.data.compressedSize <= targetBytes || originalSize <= targetBytes) {
      chosen = result;
      break;
    }
    missed(result);
  }

  // Refine the tested 80% → 75% interval at 200 dpi. Other intervals can
  // change recognition of fine print, even when the JPEG quality increases.
  if (chosen?.step.targetDpi === 200 && chosen.step.quality === 0.75
      && chosen.data.compressedSize < targetBytes * 0.95) {
    try {
      const refined = await attempt(chosen.index, { ...chosen.step, quality: 0.77 });
      if (refined.data.compressedSize <= targetBytes) chosen = refined;
    } catch {
      // Keep the already fitting result if the optional pass fails.
      throwIfAborted(signal);
    }
  }

  if (!chosen) {
    // If the gentler fallback is no longer in memory, reproduce it once to
    // preserve the 3% quality tradeoff.
    const limit = smallest.data.compressedSize * 1.03;
    const [index] = tried.find(([, size]) => size <= limit);
    chosen = smallest;
    if (index !== smallest.index && smallest.data.compressedSize < originalSize) {
      const cached = [strongest, qrFallback].find(result => result?.index === index);
      const gentler = cached ?? await attempt(index);
      if (gentler.data.compressedSize <= limit) chosen = gentler;
    }
  }

  // Under the readable floor: a size out of reach gets the smallest readable
  // file; a size reachable only there is the user's call.
  let floorStop = false;
  if (ask && _belowReadable(chosen)) {
    const readableIndex = _TARGET_READABLE_FLOOR - 1;
    const cached = [qrFallback, smallest].find(result => result?.index === readableIndex);
    const readable = cached ?? await attempt(readableIndex);
    const fits = chosen.data.compressedSize <= targetBytes;
    if (readable.data.compressedSize <= targetBytes) chosen = readable;
    else if (!fits || !await ask({ targetBytes, size: chosen.data.compressedSize, readableSize: readable.data.compressedSize })) {
      throwIfAborted(signal);
      chosen = readable;
      floorStop = true;
    }
    throwIfAborted(signal);
  }

  const { index, step } = chosen;
  let { data, prepXmp, prepScans } = chosen;
  let final = await _notLarger(data, originalSize, file);
  let keptOriginal = final.result !== data.result;
  let pageRefined = null;
  if (smallest?.step.targetDpi > step.targetDpi && !file._signed && !file._decryptedBuffer
      && originalSize >= 2 * MB && originalSize <= 20 * MB
      && smallest.data.compressedSize <= 10 * MB
      && targetBytes - final.compressedSize >= 128 * 1024 && !keptOriginal) {
    throwIfAborted(signal);
    const refined = await _runOptionalCompressCheck({
      base: final.result, larger: smallest.data.result,
    }, targetBytes, signal, _PAGE_REFINE_BUDGET_MS);
    if (refined?.buffer instanceof ArrayBuffer && refined.buffer.byteLength <= targetBytes) {
      final = { result: refined.buffer, compressedSize: refined.buffer.byteLength };
      pageRefined = refined.pages;
    }
  }
  throwIfAborted(signal);
  let qrProtected = false;
  let finalStep = step;
  let finalIndex = index;
  if (mayCheckQr && !keptOriginal && step.targetDpi != null && step.targetDpi <= 150) {
    const check = await _runOptionalCompressCheck({
      original, base: final.result, larger: qrFallback?.data.result,
    }, targetBytes, signal, 1800);
    throwIfAborted(signal);
    if (check?.qrProtected && check.buffer instanceof ArrayBuffer) {
      final = { result: check.buffer, compressedSize: check.buffer.byteLength };
      qrProtected = true;
      pageRefined = null;
      keptOriginal = !check.keptCandidate;
      finalStep = check.keptCandidate ? qrFallback.step : _TARGET_LADDER[0];
      finalIndex = check.keptCandidate ? qrFallback.index : 0;
      data = check.keptCandidate ? qrFallback.data : { report: {} };
      prepXmp = check.keptCandidate ? qrFallback.prepXmp : 0;
      prepScans = check.keptCandidate ? qrFallback.prepScans : 0;
    }
  }
  // Use the selected result after the readability and QR checks so a lossless
  // retry cannot bypass either quality decision.
  if (!qrProtected) {
    const packed = await tryStreamRepack(final.result);
    if (packed) {
      final = packed;
      floorStop = false;
      tried.push([finalIndex, final.compressedSize]);
    }
  }

  // Near misses can reach a strict cap by trimming unused glyphs in the
  // already chosen result. Try it once, within a fixed time budget.
  if (!qrProtected && !file._signed && !file._decryptedBuffer
      && final.compressedSize > targetBytes && final.compressedSize <= targetBytes * 1.1
      && final.compressedSize <= 8 * MB) {
    const subset = await _runOptionalCompressCheck({ fontSource: final.result }, targetBytes, signal, _FONT_SUBSET_BUDGET_MS);
    throwIfAborted(signal);
    if (subset?.buffer instanceof ArrayBuffer && subset.buffer.byteLength <= targetBytes) {
      final = { result: subset.buffer, compressedSize: subset.buffer.byteLength };
    }
  }
  if (!qrProtected && !file._signed && !file._decryptedBuffer && options.preserveText && !options.removeWatermarks
      && targetBytes >= 500_000 && final.compressedSize > targetBytes && final.compressedSize <= targetBytes * 1.28
      && data.report?.imagesRecompressed > 0) {
    const compact = await _runOptionalCompressCheck({ hintSource: final.result }, targetBytes, signal, _FONT_HINT_BUDGET_MS);
    throwIfAborted(signal);
    if (compact?.buffer instanceof ArrayBuffer && compact.buffer.byteLength <= targetBytes) {
      final = { result: compact.buffer, compressedSize: compact.buffer.byteLength };
      data = { ...data, report: _addFlateSavings(data.report, compact.repacked) };
      floorStop = false;
    }
  }
  if (!qrProtected) {
    const vector = await tryVector(final.compressedSize, data.report, prepScans);
    if (vector) return vector;
  }
  const { targetDpi = null, quality = null } = finalStep;
  return { final, data, prepXmp, targetBytes, target: {
    met: final.result.byteLength <= targetBytes, lossless: finalIndex === 0 || keptOriginal,
    dpi: targetDpi, quality, heavy: targetDpi !== null && targetDpi <= 96 && quality <= 0.45 && !keptOriginal,
    step: finalIndex, tried, pageRefined, qrProtected, floorStop, blackAndWhite: prepScans > 0 && !keptOriginal,
  } };
}

async function _compressFile(file, params, signal, onProgress, onScan, askBelowReadable = null) {
  const { preset = 'medium', preserveText = true, removeWatermarks = false,
    targetDpi = null, quality = null, targetBytes = null } = params;
  const original = await _readCompressBuffer(file);
  throwIfAborted(signal);
  const originalSize = original.byteLength;
  const options = { preserveText, removeWatermarks };
  if (targetBytes) {
    return { originalSize, ...await _compressToTarget(file, original, originalSize, targetBytes, options, signal, onProgress, askBelowReadable) };
  }
  // Screen & email (2026-11-25): Maximum as it is, and CMYK images → RGB at 150 dpi —
  // the chain the holdout of 15 print PDFs passed (wip-bench SCREEN-PREREG.md)
  const step = preset === 'screen' ? { preset: 'high', targetDpi, quality, screen: 150 } : { preset, targetDpi, quality };
  const { data, prepXmp } = await _compressAttempt(original, file, step, options, signal, onProgress, onScan);
  const final = await _notLarger(data, originalSize, file);
  throwIfAborted(signal);
  return { originalSize, final, data, prepXmp };
}

async function _runCompress(filesSnapshot, params, toolKey, signal) {
  const file = filesSnapshot[0];
  if (!_checkSize(file, maxFileMb('compress'))) { _abortUI(); return; }
  setProgress(5, t('prog_loading_pdf'));
  const { originalSize, final, data, prepXmp, targetBytes, target } = await _compressFile(
    file, params, signal, setProgress,
    report => document.dispatchEvent(new CustomEvent('pdfree:scan-report', { detail: { toolKey, report } })),
    _askBelowReadable,
  );
  _compressSucceeded(file, originalSize, final, data, prepXmp, toolKey, target ? { targetBytes, target } : {},
    params.preset === 'screen' ? 'screen' : undefined);   // Screen & email demand (Tool Success mode)
}

// ── JPG → PDF ──────────────────────────────────────────────────

// toolKey defaults to 'jpg2pdf' but is the ACTUAL registered tool that
// invoked this shared runner ('jpg2pdf' or 'scanDocument' — both map to
// runner:'jpg2pdf' in toolRegistrations.js). Same misattribution bug class
// found+fixed for _runSplit ('split'/'extract') — every dispatched event
// below hardcoded the literal string 'jpg2pdf', silently counting every
// real Clean Scan completion/error as jpg2pdf's instead.
async function _runJpg2Pdf(filesSnapshot, params, toolKey = 'jpg2pdf') {
  const maxMb = maxFileMb('jpg2pdf');
  const oversized = filesSnapshot.find(f => f.size > maxMb * MB);
  if (oversized) {
    showToast(t('warn_file_too_large', { size: fmtSize(oversized.size), max: maxMb }), 8000);
    isProcessing = false; setFilesLocked(false); hideCancelBtn(); return;
  }
  // Read all images as ArrayBuffers and transfer to worker. HEIC/HEIF files
  // are decoded to JPEG first (js/heicDecode.js, cached — shares the decode
  // already done for the thumbnail preview in jpg2pdfUI.js): worker.js is
  // off-limits and its createImageBitmap()-based decode can't read HEIC in
  // any browser except Safari. A failed decode becomes a zero-length
  // buffer, which worker.js's own existing empty-buffer guard already
  // skips and reports — no worker.js changes needed either way.
  if (filesSnapshot.some(isTiffFile)) return _runJpg2PdfTiff(filesSnapshot, params, toolKey);
  const buffers = await Promise.all(filesSnapshot.map(_imageBuffer));
  setProgress(5, t('prog_loading_imgs'));

  if (params.separate && filesSnapshot.length > 1) {
    return _runJpg2PdfSeparate(filesSnapshot, buffers, params, toolKey);
  }

  _shared().postMessage(
    { tool: 'jpg2pdf', files: buffers, options: params },
    buffers   // All buffers as Transferables (zero-copy)
  );

  _shared().onmessage = (e) => {
    const data = e.data;
    if (data.type === 'progress') {
      setProgress(data.value, data.label);
    } else if (data.type === 'warn') {
      // Diagnostic: Windows createImageBitmap fallback chain messages
      console.warn('[jpg2pdf worker]', data.message);
    } else if (data.type === 'done') {
      if (!(data.result instanceof ArrayBuffer)) {
        _handleError(toolKey, 'Unexpected result from worker'); return;
      }
      void _finishJpg2Pdf(filesSnapshot, data.result, data.pageCount, data.skipped, toolKey, params.ocrLanguage);
    } else if (data.type === 'error') {
      isProcessing = false; setFilesLocked(false); hideCancelBtn();
      _handleError(toolKey, data.message);
    }
  };
  _shared().onerror = (e) => {
    isProcessing = false; setFilesLocked(false); hideCancelBtn();
    _handleError(toolKey, e.message || 'Worker error');
  };
}

// An image as worker.js's jpg2pdf reads it: HEIC/HEIF decoded to JPEG first
// (js/heicDecode.js, cached — shares the decode already done for the
// thumbnail preview in jpg2pdfUI.js): worker.js is off-limits and its
// createImageBitmap()-based decode can't read HEIC in any browser except
// Safari. A failed decode becomes a zero-length buffer, which worker.js's
// own existing empty-buffer guard already skips and reports.
async function _imageBuffer(f) {
  if (isHeicFile(f)) {
    const jpegBlob = await decodeHeicToJpegBlob(f);
    return jpegBlob ? jpegBlob.arrayBuffer() : new ArrayBuffer(0);
  }
  const buf = await _readSelected(f);
  if (!_imageHasAlpha(new Uint8Array(buf, 0, Math.min(buf.byteLength, 1 << 16)))) return buf;
  try { return await _imageOnWhite(buf); } catch { return buf; }
}

// A picture with see-through parts is laid on white first: Images to PDF and
// Merge re-encode pictures as JPEG (worker.js, with compression on — Merge
// always), which has no transparency, so the clear parts came out black (a
// logo or a signature on a transparent background, 2026-11-21). Told from the
// file's header — a picture without alpha costs nothing.
function _imageHasAlpha(b) {
  const at = (i, s) => [...s].every((c, k) => b[i + k] === c.charCodeAt(0));
  if (b[0] === 0x89 && at(1, 'PNG')) {
    if (b[25] === 4 || b[25] === 6) return true;               // grey + alpha, RGBA
    for (let i = 8; i + 8 <= b.length;) {                       // a tRNS chunk before the pixels
      const len = ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
      if (at(i + 4, 'tRNS')) return true;
      if (at(i + 4, 'IDAT')) return false;
      i += 12 + len;
    }
    return false;
  }
  if (at(0, 'RIFF') && at(8, 'WEBP')) {
    if (at(12, 'VP8X')) return (b[20] & 0x10) !== 0;            // the alpha flag
    if (at(12, 'VP8L')) return (b[24] & 0x10) !== 0;            // alpha_is_used, after 14 + 14 bits of size
  }
  return false;
}

async function _imageOnWhite(buf) {
  const bitmap = await createImageBitmap(new Blob([buf]), { imageOrientation: 'from-image' });
  try {
    const canvas = typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(bitmap.width, bitmap.height)
      : Object.assign(document.createElement('canvas'), { width: bitmap.width, height: bitmap.height });
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, bitmap.width, bitmap.height);
    ctx.drawImage(bitmap, 0, 0);
    const blob = canvas.convertToBlob ? await canvas.convertToBlob({ type: 'image/png' })
      : await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    return blob.arrayBuffer();
  } finally {
    bitmap.close();
  }
}

// A photo as a one-page PDF, by Images → PDF's own conversion (the photo's
// EXIF turn), on the shared worker; null when it can't be read. Merge and
// Pages per Sheet take photos this way; Clean Scan keeps the photo's full
// quality ({ compress: false }). pageSize 'auto' makes the page the photo's
// pixels at 72 dpi: a 200-dpi scan of an A4 page came out 2.8 times as wide
// as the A4 contract merged with it (a user's report, 2026-12-04). Merge and
// Clean Scan put the photo on A4 instead ('a4': whole, centred, turned to
// landscape for a landscape photo); Pages per Sheet sizes photos itself.
export async function photoToPdf(f, { compress = true, pageSize = 'auto' } = {}) {
  const page = await _jpg2pdfShared([await _imageBuffer(f)], { pageSize, orientation: 'auto', compress, quality: 0.82, exifAngles: [await readExifAngle(f)] });
  return page.type === 'done' && page.result instanceof ArrayBuffer && page.pageCount ? page.result : null;
}

// Clean Scan's photo as a PDF, made once: its preview and its run share it.
export function cleanScanPhotoPdf(f) {
  f._photoPdf ??= photoToPdf(f, { compress: false, pageSize: 'a4' });
  return f._photoPdf;
}

// One jpg2pdf job on the shared worker, awaited.
function _jpg2pdfShared(buffers, options) {
  return new Promise((resolve) => {
    _shared().onmessage = (e) => {
      const data = e.data;
      if (data.type === 'done' || data.type === 'error') resolve(data);
      // 'progress'/'warn' from a sub-job aren't worth surfacing on their
      // own — the caller's own per-file progress covers it.
    };
    _shared().onerror = (e) => resolve({ type: 'error', message: e.message || 'Worker error' });
    _shared().postMessage({ tool: 'jpg2pdf', files: buffers, options }, buffers);
  });
}

async function _finishJpg2Pdf(filesSnapshot, result, pageCount, skipped, toolKey, ocrLanguage) {
  let blob = new Blob([result], { type: 'application/pdf' });
  let searchable = false;
  if (toolKey === 'scanDocument' && ocrLanguage) {
    const controller = new AbortController();
    _scanOcrAbort = controller;
    const { signal } = controller;
    try {
      const { recognizeScanPdf } = await import('./ocrUI.js');
      throwIfAborted(signal);
      const bytes = await recognizeScanPdf(blob, ocrLanguage, {
        signal,
        progress: (pct, label) => { if (!signal.aborted) setProgress(pct, label); },
      });
      if (signal.aborted) return;
      if (bytes) {
        blob = new Blob([bytes], { type: 'application/pdf' });
        searchable = true;
      }
    } catch {
      if (signal.aborted) return;
    } finally {
      if (_scanOcrAbort === controller) _scanOcrAbort = null;
    }
  }
  isProcessing = false;
  setFilesLocked(false);
  hideCancelBtn();
  setProgress(100, t('prog_done'));

  const baseName = filesSnapshot.length === 1
    ? filesSnapshot[0].name.replace(/\.[^.]+$/, '')
    : 'converted';
  const filename = `${baseName}${searchable ? '-searchable' : ''}.pdf`;
  const pagesWord  = tp(pageCount, 'word_page', 'word_pages');
  const imagesWord = tp(filesSnapshot.length, 'word_image', 'word_images');
  const desc       = `${pageCount} ${pagesWord} · ${filesSnapshot.length} ${imagesWord} · ${fmtSize(blob.size)}${ocrLanguage && !searchable ? ` · ${t('sd_ocr_fallback')}` : ''}`;

  // Warn user about any images that couldn't be processed
  if (skipped?.length > 0) {
    const nums = skipped.join(', ');
    showToast(tp(skipped.length, 'skipped_imgs_one', 'skipped_imgs_many', { nums }), 6000);
  }

  document.dispatchEvent(new CustomEvent('pdfree:success', {
    detail: { tool: toolKey, blob, desc, filename }
  }));
}

// ── TIFF in Images → PDF ─────────────────────────────────────────
// js/tiffWorker.js builds the TIFF pages' PDF itself — a fax page's G4
// bytes go in as they are instead of a JPEG 13× its size (see its header).
// Other images keep worker.js's own path: the files are cut into runs
// of consecutive TIFFs / other images, each run becomes a PDF, and the
// parts are joined in the person's order (pdf-lib copyPages keeps the
// image streams as they are).
let _tiffWorker = null;
let _tiffSettle = null;
const _TIFF_STALL_MS = 60000;
function _tiffJob(msg, transfer, onProgress) {
  return new Promise((resolve) => {
    const worker = _tiffWorker = new Worker(new URL('./tiffWorker.js', import.meta.url));
    const settle = (res) => {
      if (_tiffSettle !== settle) return;
      _tiffSettle = null;
      worker.terminate();
      if (_tiffWorker === worker) _tiffWorker = null;
      resolve(res);
    };
    _tiffSettle = settle;
    // A damaged page can send a decoder into an endless loop (an old-style
    // LZW file did): 60 s with no word from the worker ends the job.
    let watchdog;
    const wait = () => { clearTimeout(watchdog); watchdog = setTimeout(() => settle({ type: 'error', error: 'TIFF page stalled' }), _TIFF_STALL_MS); };
    const done = (res) => { clearTimeout(watchdog); settle(res); };
    worker.onmessage = (e) => (e.data.type === 'progress' ? (wait(), onProgress?.(e.data)) : done(e.data));
    worker.onerror   = (e) => done({ type: 'error', error: e.message || 'TIFF worker failed' });
    wait();
    worker.postMessage(msg, transfer);
  });
}

async function _runJpg2PdfTiff(filesSnapshot, params, toolKey) {
  const separate = params.separate && filesSnapshot.length > 1;
  const runs = [];
  filesSnapshot.forEach((f, i) => {
    const tiff = isTiffFile(f), last = runs[runs.length - 1];
    if (separate || !last || last.tiff !== tiff) runs.push({ tiff, idx: [i] });
    else last.idx.push(i);
  });

  const parts = [], skipped = [];
  let pageCount = 0;
  for (let r = 0; r < runs.length; r++) {
    const { tiff, idx } = runs[r];
    const from = 5 + 85 * r / runs.length, span = 85 / runs.length;
    setProgress(Math.round(from), t('prog_loading_imgs'));
    let res;
    if (tiff) {
      const files = await Promise.all(idx.map(i => _readSelected(filesSnapshot[i])));
      if (!isProcessing) return;
      res = await _tiffJob({ type: 'pdf', files, options: params }, files,
        p => setProgress(Math.round(from + span * p.done / p.total), t('prog_loading_imgs')));
      if (res.type === 'done') res.result = res.pdfs[0];
    } else {
      const buffers = await Promise.all(idx.map(i => _imageBuffer(filesSnapshot[i])));
      if (!isProcessing) return;
      res = await _jpg2pdfShared(buffers, { ...params, exifAngles: idx.map(i => params.exifAngles?.[i] ?? 0) });
    }
    if (!isProcessing) return; // cancelled meanwhile
    // worker skip lists number files within the run; the person sees their own list
    skipped.push(...(res.skipped || []).map(k => idx[k - 1] + 1));
    if (res.type !== 'done' || !(res.result instanceof ArrayBuffer)) {
      if (!res.skipped) skipped.push(...idx.map(i => i + 1));
      continue;
    }
    pageCount += res.pageCount;
    parts.push({ name: `${filesSnapshot[idx[0]].name.replace(/\.[^.]+$/, '')}.pdf`, buffer: res.result });
  }

  if (separate) return _finishJpg2PdfZip(parts, skipped, toolKey);
  if (!parts.length) {
    isProcessing = false; setFilesLocked(false); hideCancelBtn();
    _handleError(toolKey, 'All images failed to convert');
    return;
  }
  let result = parts[0].buffer;
  if (parts.length > 1) {
    setProgress(92, t('prog_merging'));
    const pdfs = parts.map(p => p.buffer);
    const merged = await _tiffJob({ type: 'merge', pdfs }, pdfs);
    if (!isProcessing) return;
    if (merged.type !== 'done') {
      isProcessing = false; setFilesLocked(false); hideCancelBtn();
      _handleError(toolKey, merged.error || 'Merge failed');
      return;
    }
    result = merged.pdfs[0];
  }
  await _finishJpg2Pdf(filesSnapshot, result, pageCount, skipped, toolKey, params.ocrLanguage);
}

// "Separate PDFs" mode (one PDF per image instead of one merged PDF) —
// worker.js's handleJpg2Pdf (off-limits, never edited) only ever produces a
// single combined PDF from N images, so this calls that SAME unmodified
// contract once per image (a 1-element files array — exactly the code path
// already exercised whenever someone converts a single image today) and
// zips the N individual results together client-side. Same "several
// outputs -> ZIP via JSZip" idiom _runSplit already uses for its own
// separate mode (see the comment there re: transferred-buffer lifetime).
// Sequential, not parallel: _worker is one shared instance with a single
// reassignable onmessage handler, not per-call message IDs.
async function _runJpg2PdfSeparate(filesSnapshot, buffers, params, toolKey = 'jpg2pdf') {
  const zipEntries = [];
  const skipped    = [];

  for (let i = 0; i < filesSnapshot.length; i++) {
    if (!isProcessing) return; // cancelled between images
    setProgress(5 + Math.round((i / filesSnapshot.length) * 85), t('prog_loading_imgs'));

    const singleOptions = { ...params, exifAngles: [params.exifAngles?.[i] ?? 0] };
    const result = await _jpg2pdfShared([buffers[i]], singleOptions);

    if (result.type !== 'done' || !(result.result instanceof ArrayBuffer)) {
      skipped.push(i + 1);
      continue;
    }
    const baseName = filesSnapshot[i].name.replace(/\.[^.]+$/, '');
    zipEntries.push({ name: `${baseName}.pdf`, buffer: result.result });
  }

  if (!isProcessing) return;
  await _finishJpg2PdfZip(zipEntries, skipped, toolKey);
}

async function _finishJpg2PdfZip(zipEntries, skipped, toolKey) {
  if (zipEntries.length === 0) {
    isProcessing = false; setFilesLocked(false); hideCancelBtn();
    _handleError(toolKey, 'All images failed to convert');
    return;
  }

  setProgress(92, t('prog_zip'));
  await loadJSZip();
  const JSZip = window.JSZip;
  const zip = new JSZip();
  // De-dupe identical base names (e.g. two "photo.jpg" from different
  // source folders) — JSZip silently overwrites a same-name entry
  // otherwise, silently dropping a successfully-converted file.
  const usedNames = new Set();
  for (const entry of zipEntries) {
    let name = entry.name, n = 2;
    while (usedNames.has(name)) { name = entry.name.replace(/\.pdf$/, ` (${n}).pdf`); n++; }
    usedNames.add(name);
    zip.file(name, entry.buffer);
  }

  const blob = await zip.generateAsync(
    { type: 'blob', compression: 'DEFLATE' },
    meta => setProgress(92 + Math.round(meta.percent / 100 * 6), t('prog_compressing'))
  );

  isProcessing = false;
  setFilesLocked(false);
  hideCancelBtn();
  setProgress(100, t('prog_done'));

  if (skipped.length > 0) {
    const nums = skipped.join(', ');
    showToast(tp(skipped.length, 'skipped_imgs_one', 'skipped_imgs_many', { nums }), 6000);
  }

  const imagesWord = tp(zipEntries.length, 'word_image', 'word_images');
  const desc = `${zipEntries.length} ${imagesWord} · ${fmtSize(blob.size)}`;
  document.dispatchEvent(new CustomEvent('pdfree:success', {
    detail: { tool: toolKey, blob, desc, filename: 'converted_images.zip' }
  }));
}

// ── PDF → JPG ──────────────────────────────────────────────────
// Рендеринг требует DOM (canvas), поэтому работаем в главном потоке.

// Time-budget yield helper.
// Why time-based instead of page-count threshold:
//   A threshold like "yield every 10 pages" assumes pages take equal time.
//   A 300-DPI A0 poster takes 40× longer than a 72-DPI thumbnail.
//   Time-based control answers the actual question: "have I blocked the
//   UI thread for too long?" regardless of what caused the delay.
//
// Why 16ms budget (≈ one 60 FPS frame):
//   If we've been running for >16ms, the browser has already missed a
//   frame. Yielding now lets it paint, handle input, and schedule the
//   next frame before we continue. Yielding more often is wasteful;
//   less often causes visible jank on slow pages.
//
// rIC vs setTimeout(0):
//   setTimeout(0) always yields — correct for the busy case.
//   rIC with { timeout: 50 } yields at idle — better for the quiet case
//   (tab in background, no user interaction), prevents unnecessary 50ms
//   stalls on fast single-page exports.
//   We use rIC when available; Safari/Firefox fallback to setTimeout(0).
function _yieldToUI() {
  if (typeof requestIdleCallback === 'function') {
    return new Promise(r => requestIdleCallback(r, { timeout: 50 }));
  }
  return new Promise(r => setTimeout(r, 0));
}

const _FRAME_BUDGET_MS = 16;   // ≈ one 60 FPS frame

async function _runPdf2Jpg(filesSnapshot, { pages, format, dpi }) {
  const file   = filesSnapshot[0];
  if (!_checkSize(file, maxFileMb('pdf2jpg'))) { _abortUI(); return; }
  const scale  = dpi / 72;
  // CBZ — a comic-book archive (CDisplay, YACReader, Calibre, KOReader):
  // the pages as JPGs in a ZIP, always a ZIP (even one page), named so a
  // plain name sort is the page order (page10 would sort before page2).
  const cbz    = format === 'cbz';
  const mime   = format === 'png' ? 'image/png' : 'image/jpeg';
  const ext    = format === 'png' ? 'png' : 'jpg';
  const quality = format === 'png' ? undefined : 0.92;

  // pdf.js должен быть загружен к этому моменту через pdf2jpgUI.initPdf2JpgOptions
  if (!window.pdfjsLib) {
    isProcessing = false; setFilesLocked(false); hideCancelBtn();
    _handleError('pdf2jpg', t('err_no_renderer'), 'renderer_not_loaded');
    return;
  }

  setProgress(5, t('prog_loading_pdf'));

  // Pass raw bytes via data: — not a blob URL (avoids cross-origin Worker fetch issues).
  // pdf.worker.min.js is now bundled locally (js/vendor/) so Worker mode is safe
  // on all origins including localhost. No disableWorker needed.
  let pdfDoc;
  try {
    const rawBuf = file._decryptedBuffer ? file._decryptedBuffer.slice(0) : await preprocessPdfBuffer(await _readSelected(file));
    pdfDoc = await window.pdfjsLib.getDocument({ isEvalSupported: false,
      data:              new Uint8Array(rawBuf),
      useSystemFonts:    false,
      verbosity:         0,
      disableJavaScript: true,  // prevent PDF JS execution during rendering
    }).promise;
  } catch (err) {
    isProcessing = false; setFilesLocked(false); hideCancelBtn();
    _handleError('pdf2jpg', err.message); return;
  }

  const validPages = pages.filter(p => p >= 1 && p <= pdfDoc.numPages);
  if (validPages.length === 0) {
    isProcessing = false; setFilesLocked(false); hideCancelBtn();
    _handleError('pdf2jpg', t('no_pages_selected'), 'no_pages'); return;
  }

  // Diagnostic log — after validPages is declared (avoids TDZ ReferenceError)
  console.info('[pdf2jpg] pages=%d dpi=%d file=%dKB offline=%s',
    validPages.length, dpi, Math.round(file.size / 1024), !navigator.onLine);

  // UX warning for heavy exports: large page count + high DPI = long render.
  // disableWorker:true means rendering blocks the main thread — honest heads-up matters.
  if (validPages.length > 30 || (validPages.length > 10 && dpi >= 200)) {
    showToast(t('warn_large_export', { n: validPages.length, dpi }), 6000);
  }

  // ── Memory-efficient streaming pipeline ─────────────────────────
  // Problem: accumulating all page ArrayBuffers before zipping them
  // costs O(pages × pageSize) RAM. At 300 DPI a 200-page PDF = ~1 GB.
  // Solution: feed pages into JSZip immediately after render, then
  // drop the reference. Peak RAM stays at ~2 pages at a time.
  //
  // Two modes:
  //   >1 page  → streaming into JSZip as pages render (regardless of the
  //              `zip` checkbox — see the page-loop comment below for why
  //              packaging can't be skipped just because zip=false)
  //   1 page   → buffer only that page (already bounded), no ZIP needed
  if (validPages.length > 1 || cbz) await loadJSZip();
  let streamZip   = null;
  let streamCount = 0;
  let singleResult = null;
  const failures = []; // { page, msg } — collected, not shown per-page (see below)
  let canvas = document.createElement('canvas');
  const ctx  = canvas.getContext('2d');

  try {
    let frameStart = performance.now();   // tracks time since last yield

    for (let i = 0; i < validPages.length; i++) {
      if (!isProcessing) return;

      const pageNum  = validPages[i];
      setProgress(10 + Math.round((i / validPages.length) * 80),
                  t('prog_rendering', { i: i + 1, n: validPages.length }));

      try {
        const page     = await pdfDoc.getPage(pageNum);
        const viewport = page.getViewport({ scale });
        canvas.width   = Math.round(viewport.width);
        canvas.height  = Math.round(viewport.height);
        await page.render({ canvasContext: ctx, viewport }).promise;

        const blob = await new Promise(res => {
          // Pass quality only for jpg — avoids undefined/NaN for png
          if (quality !== undefined) {
            canvas.toBlob(res, mime, quality);
          } else {
            canvas.toBlob(res, mime);
          }
        });
        if (!blob) throw new Error('Image export failed (canvas too large for device)');
        if (typeof page.cleanup === 'function') page.cleanup();
        const buf  = await blob.arrayBuffer();
        const baseName = file.name.replace(/\.pdf$/i, '');
        const name     = cbz
          ? `${String(i + 1).padStart(Math.max(3, String(validPages.length).length), '0')}.${ext}`
          : `${baseName}-page${pageNum}.${ext}`;

        // Real bug fixed here: this used to key off `!zip` alone, so
        // unchecking "pack into ZIP" (js/pdf2jpgUI.js's p2jZipCheck — its
        // own label promises "pack all images", implying OFF means
        // "give them to me separately") on a multi-page selection silently
        // kept only the FIRST rendered page and discarded the rest with no
        // warning. There's no reliable individual-file-download path in
        // this codebase yet (looped programmatic <a download> clicks are
        // known-unreliable on iOS Safari — only the first tends to fire),
        // so for >1 page the only currently-safe delivery mechanism is a
        // ZIP regardless of the checkbox; `zip` alone (without the page-
        // count check) must never gate which pages get kept.
        if (validPages.length === 1 && !cbz) {
          if (!singleResult) singleResult = { name, buffer: buf };
        } else {
          if (!streamZip) streamZip = new (window.JSZip)();
          streamZip.file(name, buf);
          streamCount++;
        }

        // Time-budget yield: only pause the UI thread when we've consumed
        // a full frame's worth of time. For fast pages (small/low-DPI) we
        // may render several pages per frame with no unnecessary pauses.
        // For slow pages (large/high-DPI) we yield after every single page.
        const now = performance.now();
        if (now - frameStart >= _FRAME_BUDGET_MS) {
          await _yieldToUI();
          frameStart = performance.now();   // reset budget after yield
        }
      } catch (err) {
        // Collected instead of shown immediately — showToast()'s #toast is a
        // single DOM node (js/ui.js), not a queue, so a second failure in the
        // same loop used to silently overwrite the first one's message before
        // a user could ever read it. Shown as one aggregated toast after the
        // loop instead (see below the successCount check).
        console.warn(`[pdf2jpg] page ${pageNum} failed:`, err.message);
        failures.push({ page: pageNum, msg: err.message });
      }
    }
  } finally {
    // Zero canvas dimensions → releases GPU texture memory immediately.
    // canvas = null signals to GC and future readers: intentionally released.
    canvas.width  = 0;
    canvas.height = 0;
    canvas.remove();
    canvas = null;
  }

  const successCount = streamZip ? streamCount : (singleResult ? 1 : 0);
  if (successCount === 0) {
    isProcessing = false; setFilesLocked(false); hideCancelBtn();
    // with the first page's reason: "render_all_failed" alone, three times in a
    // row for one person, said nothing about why (analytics 2026-11-11)
    _handleError('pdf2jpg', t('err_no_render'), `render_all_failed: ${String(failures[0]?.msg || '').slice(0, 60)}`); return;
  }

  // Real bug fixed here: a partial failure (some pages rendered, some
  // didn't — e.g. "canvas too large for device" on an oversized page) used
  // to still fire a plain, undifferentiated success with a count that only
  // ever reflected the SURVIVORS (desc_pdf2jpg_many's {n} was streamCount,
  // never validPages.length) — a user who selected 4 pages and got 2 saw
  // "2 JPG images" with no indication 2 were ever requested. Verified this
  // silently reproduces via a real oversized-page PDF through the actual
  // tool before fixing. One aggregated toast (not one per page, see above)
  // plus the real "{n} of {total}" wording below now both surface it.
  if (failures.length === 1) {
    showToast(t('warn_page_fail', { page: failures[0].page, msg: failures[0].msg }), 5000);
  } else if (failures.length > 1) {
    showToast(t('warn_pages_failed_many', {
      n: failures.length, pages: failures.map(f => f.page).join(', '),
    }), 6000);
  }

  setProgress(93, t('prog_packaging'));

  let blob, filename, desc;
  if (validPages.length === 1 && !cbz) {
    blob     = new Blob([singleResult.buffer], { type: mime });
    filename = singleResult.name;
    desc     = t('desc_pdf2jpg_one', { ext: ext.toUpperCase(), size: fmtSize(blob.size) });
  } else {
    blob = await streamZip.generateAsync(
      { type: 'blob', compression: 'STORE' },   // images already compressed — no re-deflate
      meta => setProgress(93 + Math.round(meta.percent / 100 * 5), t('prog_packaging'))
    );
    const baseName = file.name.replace(/\.pdf$/i, '');
    if (cbz) blob = new Blob([blob], { type: 'application/vnd.comicbook+zip' });
    filename = cbz ? `${baseName}.cbz` : `${baseName}-images.zip`;
    desc     = cbz
      ? t('desc_pdf2jpg_cbz', { n: streamCount, size: fmtSize(blob.size) })
      : t('desc_pdf2jpg_many', { n: streamCount, total: validPages.length, ext: ext.toUpperCase(), size: fmtSize(blob.size) });
  }

  isProcessing = false;
  setFilesLocked(false);
  hideCancelBtn();
  setProgress(100, t('prog_done'));

  document.dispatchEvent(new CustomEvent('pdfree:success', {
    detail: {
      tool: 'pdf2jpg', blob, desc, filename,
      // Optional, additive fields — only pdf2jpg's own render loop can
      // partially fail per-page like this; other tools' dispatches simply
      // omit them and _handleSuccess/trackToolSuccess treat them as
      // undefined, same convention as pageCounts/confidence/atlasEri below.
      requestedCount: validPages.length,
      successCount,
    }
  }));
}

// ── Generic single-file worker tool ───────────────────────────
// Используется для watermark, pagenum, meta — все следуют одному
// паттерну: один файл → worker → ArrayBuffer → Blob → success.

// bufferOverride: used by _runFillOrder to hand off already-reordered
// bytes instead of re-reading/preprocessing the original file — every
// other caller omits it and behaves exactly as before.
async function _runWorkerTool(tool, filesSnapshot, params, bufferOverride) {
  // Text watermarks need a Unicode-capable font — see watermarkTextWorker.js.
  // Image watermarks (options.kind === 'image') don't and stay below unchanged.
  if (tool === 'watermark' && params.kind !== 'image') {
    return params.copies?.length ? _runWatermarkCopies(filesSnapshot, params) : _runWatermarkText(filesSnapshot, params);
  }
  // Page numbers — pageNumWorker.js.
  if (tool === 'pagenum') {
    return _runPageNumText(filesSnapshot, params);
  }
  // Add Form Fields — always routes to its own dedicated worker (needs a
  // Unicode-capable embedded font for the fields it creates). See
  // js/formFieldsWorker.js's own header for why.
  if (tool === 'formFields') {
    return _runFormFields(filesSnapshot, params);
  }

  const file   = filesSnapshot[0];
  if (!_checkSize(file, maxFileMb(tool))) { _abortUI(); return; }
  const buffer = bufferOverride ?? (file._decryptedBuffer ? file._decryptedBuffer.slice(0) : await preprocessPdfBuffer(await _readSelected(file)));

  const labelMap = {
    watermark: t('prog_watermark'),
    pagenum:   t('prog_pagenum'),
    meta:      t('prog_meta'),
    protect:   t('prog_protect'),
    rotate:    t('prog_rotate'),
    redact:    t('prog_redact'),
    fill:      'Filling PDF…',
    flatten:   t('prog_flatten'),
  };
  setProgress(5, labelMap[tool] || t('prog_processing'));

  // fill/flatten/redact all write PDF-lib text using an embedded font —
  // filled-in values — and a WinAnsi-only StandardFont there throws the
  // moment that text is non-Latin (Cyrillic, Greek, Vietnamese beyond
  // WinAnsi, etc.), which previously aborted appearance regeneration for
  // the WHOLE form, not just the offending field (see worker.js's own
  // comment on _embedUnicodeFont for the full story). Reuse the same
  // cached LiberationSans-Regular already fetched for formFieldsWorker.js
  // — other tools don't need it, so leave fontBytes undefined for them
  // rather than fetching unconditionally. ('redact' dropped from this
  // condition 2026-09-23 dead-code audit: redact always routes through
  // the dedicated redact-worker.js via the 'redact-true' runner now, so
  // _runWorkerTool('redact', ...) is never actually called — see
  // toolRegistrations.js's own comment on that transition.)
  const fontBytes = (tool === 'fill' || tool === 'flatten')
    ? await _loadLiberationSansRegular()
    : undefined;

  // ⚠️  TRANSFERABLE: buffer detached after this call — worker owns it until done.
  // fontBytes is NOT in the transfer list (same reasoning as
  // _watermarkTextRequest's own cached-buffer comment) — it's a shared
  // cached buffer reused across calls; transferring it would detach and
  // corrupt it for every call after the first.
  _shared().postMessage(
    { tool, file: buffer, options: params, fontBytes },
    [buffer]
  );

  _shared().onmessage = (e) => {
    const data = e.data;
    if (data.type === 'progress') {
      setProgress(data.value, data.label);
    } else if (data.type === 'done') {
      if (!(data.result instanceof ArrayBuffer)) {
        _handleError(tool, 'Unexpected result from worker'); return;
      }
      isProcessing = false;
      setFilesLocked(false);
      hideCancelBtn();
      setProgress(100, t('prog_done'));

      const blob = new Blob([data.result], { type: 'application/pdf' });
      const base = file.name.replace(/\.pdf$/i, '');
      const suffixes = { watermark: '-watermarked', pagenum: '-numbered', meta: '-edited', protect: '-protected', rotate: '-rotated', redact: '-redacted', fill: '-filled', flatten: '-locked' };
      const filename = `${base}${suffixes[tool] || '-processed'}.pdf`;

      const pages = data.pageCount;
      const size  = fmtSize(blob.size);
      const extra = data.wasAlreadyProtected ? ' · re-encrypted' : '';
      const descMap = {
        watermark: t('desc_watermark', { pages, size }),
        pagenum:   t('desc_pagenum',   { pages, size }),
        meta:      t('desc_meta',      { pages, size }),
        protect:   t('desc_protect',   { pages, size, extra }),
        rotate:    t('desc_rotate',    { pages, size }),
        redact:    t('desc_redact',    { pages, size }),
        fill:      t('desc_fill',      { pages, size }),
        flatten:   t('desc_flatten',   { pages, size }),
      };

      document.dispatchEvent(new CustomEvent('pdfree:success', {
        detail: { tool, blob, desc: descMap[tool] || fmtSize(blob.size), filename }
      }));

      if (tool === 'protect' && data.wasAlreadyProtected) {
        showToast(t('already_protected'), 4000);
      }
      if (tool === 'flatten' && data.info === 'no_fields') {
        showToast(t('warn_xfa_form'), 6000);
      }
      if (tool === 'fill' && data.skippedFields > 0) {
        showToast(tp(data.skippedFields, 'warn_fill_skip_one', 'warn_fill_skip_many'), 6000);
      }
    } else if (data.type === 'error') {
      isProcessing = false; setFilesLocked(false); hideCancelBtn();
      _handleError(tool, data.message);
    }
  };

  _shared().onerror = (e) => {
    isProcessing = false; setFilesLocked(false); hideCancelBtn();
    _handleError(tool, e.message || 'Worker error');
  };
}

// ── Batch processing (compress / watermark / protect / pagenum /
//    flatten, 2+ files) ──────────────────────────────────────────
//
// Scope is intentionally narrow, not "everything with runner:'worker'".
// merge/jpg2pdf are already N-inputs→1-output; split already has its own
// separate-files zip flow — those stay outside _runBatch entirely.
// fill is deliberately excluded even though it's runner:'worker': its
// options panel is built from file[0]'s AcroForm field *schema*, and
// applying file[0]'s filled-in values to other files is only correct when
// every file is the same template — silently "batching" it would produce
// wrong output on the common case (different files, different forms).
// meta is excluded for now too — technically as safe as pagenum (no
// per-file dependency), just not asked for yet; add it the same one-line
// way as the rest below if it ever is.
//
// Design: reuse the SAME shared `_worker` instance, one postMessage per
// file, awaited sequentially — never concurrent (the shared worker's
// onmessage/onerror are reassigned per call, so parallel calls would
// clobber each other's callbacks; see processor.js module docs). Each
// file's ArrayBuffer result is collected, then all successful outputs
// are bundled into one ZIP via the exact loadJSZip()/JSZip() pattern
// already used by _runSplit's separate-files mode and _runPdf2Jpg.
// Derived from config.js's `batch: true` flag, not hardcoded here — single
// source of truth, so adding/removing a batch-eligible tool only ever means
// touching one file (config.js), never risks the two lists drifting apart.
const BATCH_TOOLS = new Set(Object.keys(TOOLS).filter(k => TOOLS[k].batch));

// The options panel is inherently single-file (built from files[0]), so
// batch mode applies whatever the panel currently holds to every file.
// protect is the clearest case where this is exactly the point, not a
// caveat: one password entered once, applied to every file in the batch.
// pagenum's options (position/format/start number) and flatten (no options
// at all — it just locks whatever fields exist) have no per-file dependency
// either. rotate was tried here too but reverted (see config.js's rotate
// entry) — per-page rotation genuinely can't generalize across files with
// different page counts, unlike the tools that remain.
// per file in a batch — flatten's batch path holds less per file than its single run
const _BATCH_SIZE_LIMITS = { flatten: 150 };
const _BATCH_SUFFIX = {
  watermark: '-watermarked',
  protect: '-protected', pagenum: '-numbered', flatten: '-flattened',
};
// on a slower device the same quiet step lasts longer: × deviceSlowness() (1–6).
// A 140–155 MB text PDF on a Redmi 8 (2.9 GB, slowness 6) was quiet 64 s while
// its pages were read, and Compress said "timed out" at 109 s — with the
// watchdog lifted it finished in 141 s (2026-12-29)
const _BATCH_WATCHDOG_MS = 45_000;

/**
 * postMessage → onmessage/onerror, wrapped as a promise for the batch
 * loop's sequential await. Mirrors the exact worker contract every other
 * runner in this file uses (progress/done/error message types, Transferable
 * buffer handoff) — just resolves/rejects instead of driving UI directly.
 */
function _postToWorkerForBatch(msg, transfer, onProgress, { signal, onScan, timeoutKey = 'err_batch_timeout' } = {}) {
  return new Promise((resolve, reject) => {
    const worker = _shared();
    let watchdog = null;
    function settle(error, data) {
      watchdog?.stop();
      signal?.removeEventListener('abort', cancel);
      _batchCancelReject = null;
      worker.onmessage = null;
      worker.onerror = null;
      if (error) {
        worker.terminate();
        if (_worker === worker) _worker = null;
        reject(error);
      } else {
        resolve(data);
      }
    }
    const cancel = () => settle(new _BatchCancelled());
    // Time in a background tab doesn't count (startWatchdog).
    function arm() {
      if (watchdog) watchdog.reset();
      else watchdog = startWatchdog(() => settle(new Error(t(timeoutKey))), _BATCH_WATCHDOG_MS * deviceSlowness());
    }

    worker.onmessage = ({ data }) => {
      if (data.type === 'progress') { arm(); onProgress?.(data.value, data.label); }
      else if (data.type === 'scan-report' && signal) { arm(); onScan?.(data.report); }
      else if (data.type === 'done') settle(null, data);
      else if (data.type === 'error') settle(new Error(data.message));
    };
    worker.onerror = event => settle(new Error(event.message || 'Worker error'));
    if (signal) signal.addEventListener('abort', cancel, { once: true });
    else _batchCancelReject = settle;
    arm();
    try {
      worker.postMessage(msg, transfer);
    } catch (error) {
      settle(error);
    }
  });
}

// "Make the text hard to read to reach the size?" — Cancel keeps it readable
function _askBelowReadable({ targetBytes, readableSize }) {
  // whole KB (0.01 MB), up: "76.668 KB" reads as 76,668 in half the locales
  const readable = formatTargetBytes(readableSize >= 1e6 ? Math.ceil(readableSize / 1e4) * 1e4 : Math.ceil(readableSize / 1e3) * 1e3);
  return confirmDialog({
    id: 'floorConfirm', icon: '🔍', title: t('cmp_floor_title'),
    paragraphs: [t('cmp_floor_body', { target: formatTargetBytes(targetBytes), readable })],
    cancel: t('cmp_floor_stop', { readable }),
    go: t('cmp_floor_go', { target: formatTargetBytes(targetBytes) }),
    safeIsPrimary: true,
  });
}

// Asked once for a whole batch: the answer holds for every file after it
function _askBelowReadableOnce() {
  let answer = null;
  return info => (answer ??= _askBelowReadable(info));
}

async function _batchCompressOne(file, params, onProgress, signal, askBelowReadable) {
  const { final, originalSize, targetBytes, target } = await _compressFile(file, params, signal, onProgress, undefined, askBelowReadable);
  const baseName = file.name.replace(/\.pdf$/i, '');
  return {
    name: `${baseName}-compressed.pdf`, buffer: final.result, originalSize,
    compressedSize: final.compressedSize, targetBytes, target,
  };
}

/** One file through a generic worker tool (watermark/protect/pagenum/flatten) — returns { name, buffer }. */
async function _batchWorkerToolOne(tool, file, params, onProgress) {
  const buffer = file._decryptedBuffer ? file._decryptedBuffer.slice(0) : await preprocessPdfBuffer(await _readSelected(file));
  // Same Unicode-font routing as the single-file path in _runWorkerTool —
  // see watermarkTextWorker.js for why. _watermarkTextRequest throwing
  // (e.g. code:'unsupported-characters') is caught by _runBatch's own
  // per-file try/catch, same as any other batch-item failure.
  const data = (tool === 'watermark' && params.kind !== 'image')
    ? await watermarkTextRequest(buffer, params, onProgress)
    : tool === 'pagenum'
    ? await _pageNumRequest(buffer, params, onProgress)
    : await _postToWorkerForBatch({ tool, file: buffer, options: params }, [buffer], onProgress);
  if (!(data.result instanceof ArrayBuffer)) throw new Error('Unexpected result from worker');
  const base = file.name.replace(/\.pdf$/i, '');
  return { name: `${base}${_BATCH_SUFFIX[tool] || '-processed'}.pdf`, buffer: data.result };
}

/** One PDF → .xlsx in a batch (people convert 65–188 files a session one by one, 2026-11-18) — returns { name, buffer }. */
async function _batchPdf2ExcelOne(file, params, onProgress, signal) {
  try {
    await loadExcelJs();
  } catch {
    throw new Error('Excel library unavailable — check your internet connection.');
  }
  if (!window.pdfjsLib) throw new Error('PDF engine not ready — reopen the tool.');
  const { buffer } = await _pdf2ExcelFile(file, signal, params.decimalSeparator, pct => onProgress(pct));
  return { name: `${file.name.replace(/\.pdf$/i, '')}.xlsx`, buffer };
}

async function _runBatch(tool, filesSnapshot, extraParams, signal) {
  const total = filesSnapshot.length;
  trackBatchStart(tool, total);

  // Fresh queue — reset any stale status left over from a previous failed
  // "process again" attempt on the same file objects.
  filesSnapshot.forEach(f => { f._batchStatus = 'pending'; });
  renderList(true);

  const zipEntries   = [];
  const failedNames  = [];
  let succeeded = 0;
  // compress-only aggregate for the "before → after" summary — see the
  // desc-building block below. Meaningless for the other 4 batch tools
  // (they don't shrink files on purpose), so left at 0 and unused there.
  let totalOriginalSize   = 0;
  let totalCompressedSize = 0;
  const askBelowReadable = tool === 'compress' ? _askBelowReadableOnce() : null;

  for (let i = 0; i < total; i++) {
    // cancelProcess() rejects the CURRENT file's in-flight worker promise via
    // _BatchCancelled (caught below), but a cancel click landing in the gap
    // between two files — after file i's promise settles and clears
    // _batchCancelReject, before file i+1 re-arms it — would otherwise go
    // undetected and let the loop run to completion. This check closes that gap.
    if (!isProcessing || signal?.aborted) return;

    const file = filesSnapshot[i];
    file._batchStatus = 'processing';
    renderList(true);

    const fileLabel = t('prog_batch_file', { i: i + 1, n: total });
    const base  = Math.round((i / total) * 100);
    const band  = 100 / total;
    setProgress(base, fileLabel);

    try {
      // locked: skipped and named like a failed file (app.js, before the run)
      if (file._batchSkip) throw new Error(file._batchSkip === 'password' ? 'needs its password' : 'restrictions unremovable');
      if (!_checkSize(file, _BATCH_SIZE_LIMITS[tool] ?? maxFileMb(tool))) {
        throw new Error('File too large'); // _checkSize already toasted specifics
      }

      const onProgress = (value) => {
        setProgress(Math.min(99, Math.round(base + (value / 100) * band)), fileLabel);
      };

      const result = tool === 'compress'
        ? await _batchCompressOne(file, extraParams, onProgress, signal, askBelowReadable)
        : tool === 'pdf2excel'
        ? await _batchPdf2ExcelOne(file, extraParams, onProgress, signal)
        : await _batchWorkerToolOne(getWorkerTool(tool) ?? tool, file, extraParams, onProgress);

      if (!isProcessing || signal?.aborted) return;
      zipEntries.push(result);
      file._batchStatus = 'done';
      succeeded++;
      if (tool === 'compress') {
        totalOriginalSize   += result.originalSize;
        totalCompressedSize += result.compressedSize;
      }
    } catch (err) {
      if (signal?.aborted || err instanceof _BatchCancelled) return; // cancelProcess() already cleaned up the UI
      file._batchStatus = 'error';
      failedNames.push(file.name);
      // with why: a bare 'batch_item_failed' (13 people a month) said nothing
      // to fix; never the file's name (the unreadable-file message holds it)
      const why = String(err?.message ?? err ?? '');
      trackToolError(tool, `batch_item_failed: ${why.startsWith(_UNREADABLE) ? 'file_unreadable' : why.slice(0, 60)}`);
      if (why.startsWith(_UNREADABLE)) _reportUnreadable(tool, why.slice(_UNREADABLE.length));
    }
    renderList(true);
  }

  // Cancel has no in-flight worker promise to reject once the loop above has
  // finished (every file already got its 'done'/'error' response) — check the
  // flag directly so a cancel landing in the zip-building tail doesn't let a
  // "cancelled" run finish anyway and hand the user an unexpected download.
  if (!isProcessing || signal?.aborted) return;

  if (zipEntries.length === 0) {
    isProcessing = false;
    setFilesLocked(false);
    hideCancelBtn();
    trackToolError(tool, 'batch_all_failed');
    _handleError(tool, t('err_batch_all_failed'));
    return;
  }

  setProgress(96, t('prog_zip'));
  await loadJSZip();
  const JSZip = window.JSZip;
  const zip = new JSZip();
  const used = new Set();
  for (const entry of zipEntries) {
    const original = entry.name;
    const dot = original.lastIndexOf('.');
    const [stem, ext] = dot > 0 ? [original.slice(0, dot), original.slice(dot)] : [original, ''];
    let name = original;
    let suffix = 2;
    while (used.has(name.normalize('NFC').toLowerCase())) {
      name = `${stem} (${suffix++})${ext}`;
    }
    used.add(name.normalize('NFC').toLowerCase());
    entry.name = name;
    zip.file(name, entry.buffer);
  }
  const blob = await zip.generateAsync(
    { type: 'blob', compression: 'DEFLATE' },
    meta => { if (!signal?.aborted) setProgress(96 + Math.round(meta.percent / 100 * 4), t('prog_compressing')); }
  );

  if (!isProcessing || signal?.aborted) return; // cancelled while zipping — don't finish/download a cancelled run

  isProcessing = false;
  setFilesLocked(false);
  hideCancelBtn();
  setProgress(100, t('prog_done'));
  clearLongOpHint(); // batch never called hideProgress() on success — the "Still
                      // working…" hint (armed by startLongOpHint in doProcess) was
                      // never dismissed and could linger past a 12s+ batch finishing.

  const failed = total - succeeded;
  // Exact before/after size + % lives in the prominent hero line rendered by
  // renderBatchCompressionSummary() (see batchCompressSummary below) — the
  // text description here stays generic, mirroring the single-file compress
  // flow's own desc_compress_saved/desc_compress_optimized pattern.
  let desc;
  if (tool === 'compress' && totalOriginalSize > 0) {
    desc = failed > 0
      ? t('desc_batch_compress_partial', { ok: succeeded, total })
      : t('desc_batch_compress_done',    { n: succeeded });
  } else {
    desc = failed > 0
      ? t('desc_batch_partial', { ok: succeeded, total, size: fmtSize(blob.size) })
      : t('desc_batch_done', { n: succeeded, size: fmtSize(blob.size) });
  }
  const filename = `${tool}-batch-${succeeded}-files.zip`;
  // Separate shape from single-file's compressionReport (which carries a
  // per-file breakdown: XMP/thumbnails/image recompression counts, etc.) —
  // none of that sums meaningfully across a batch, so this is just the two
  // totals compressUI.js needs for the prominent "before → after" line.
  const batchCompressSummary = tool === 'compress' && totalOriginalSize > 0
    ? { originalSize: totalOriginalSize, compressedSize: totalCompressedSize,
      targetResults: zipEntries.filter(entry => entry.target).map(({ name, compressedSize, targetBytes, target }) =>
        ({ name, compressedSize, targetBytes, met: target.met, qrProtected: target.qrProtected, floorStop: target.floorStop, blackAndWhite: target.blackAndWhite })),
    }
    : null;

  document.dispatchEvent(new CustomEvent('pdfree:success', {
    detail: { tool, blob, desc, filename, batchCompressSummary }
  }));
  trackBatchSuccess(tool, total, succeeded);

  if (failed > 0) {
    const names = failedNames.slice(0, 5).join(', ');
    showToast(tp(failed, 'warn_batch_failed_one', 'warn_batch_failed_many', { n: failed, names }), 7000);
  }
}

// ── PDF → Word ────────────────────────────────────────────────
// Runs entirely in main thread (like pdf2jpg): docx lib needs DOM
// for Blob creation, and pdf.js rendering needs canvas.

/**
 * Pure PDF -> DOCX-blob builder: pdf.js extraction, docx.js Document/
 * Packer build, Atlas ERI structural scoring + table-retry — everything
 * `_runPdf2Word` needs EXCEPT the isProcessing/setFilesLocked/hideCancelBtn/
 * pdfree:success UI lifecycle. Split out so Quick Edit PDF (js/quickEditUI.js)
 * can build the same DOCX blob + Atlas score at file-select time, before its
 * own edit modal ever opens — zero duplicated conversion logic between the
 * two tools. On any failure, throws (message matches exactly what the
 * original inline code passed to `_handleError`, including the bare
 * 'cancelled' sentinel already used sitewide) — `_runPdf2Word` below is the
 * thin wrapper translating that into the existing UI error handling with
 * ZERO behavior change from before this split.
 * @param {File} file
 * @param {{ mode?: 'text'|'image', dpi?: number, stripMetadata?: boolean,
 *   onProgress?: (pct:number, label:string) => void, isCancelled?: () => boolean }} [opts]
 * @returns {Promise<{ blob: Blob, atlasEri: object|null, confidence: object|null,
 *   effectivePages: number, totalPages: number }>}
 */
export async function _buildPdf2WordDocxBlob(file, { mode = 'text', dpi = 150, stripMetadata = true, preserveNumericFields = false, useTaggedHeadings = false, onProgress, isCancelled } = {}) {
  onProgress?.(5, 'Loading libraries…');

  // JSZip with docx, before the work, not after it: loaded at the end, a
  // connection lost during a 3-minute conversion threw "Failed to load
  // jsZip" at the last step and the whole result was lost (a person in
  // India, 2026-11-18). Now a dead connection is known in a second, and a
  // live one leaves both in memory for the end.
  try {
    await Promise.all([loadDocx(), loadJSZip()]);
  } catch {
    throw new Error('Word library unavailable — check your internet connection.');
  }

  if (!window.pdfjsLib) {
    const err = new Error('PDF engine not ready — reopen the tool.');
    err.errorType = 'renderer_not_loaded';
    throw err;
  }

  onProgress?.(8, 'Loading PDF…');

  const rawBuf = file._decryptedBuffer
    ? file._decryptedBuffer.slice(0)
    : await preprocessPdfBuffer(await _readSelected(file));
  const pdfDoc = await window.pdfjsLib.getDocument({ isEvalSupported: false,
    data:              new Uint8Array(rawBuf),
    useSystemFonts:    false,
    verbosity:         0,
    disableJavaScript: true,
  }).promise;

  // Only read the source PDF's own metadata when the user opted OUT of the
  // default strip behavior (js/pdf2wordUI.js's "Delete original file info"
  // checkbox, unchecked). Best-effort: a read failure just falls back to
  // the generic PDFree values below, same as never having asked at all.
  let srcMeta = null;
  if (!stripMetadata) {
    try {
      const { info } = await pdfDoc.getMetadata();
      srcMeta = info;
    } catch { /* fall back to generic PDFree metadata */ }
  }

  // Hard cap for image mode: rendering 500+ pages accumulates GB of ArrayBuffers
  // in RAM before Packer.toBlob() can flush them into a ZIP stream.
  const effectivePages = mode === 'image'
    ? Math.min(pdfDoc.numPages, _P2W_IMAGE_CAP)
    : pdfDoc.numPages;

  if (mode === 'image' && pdfDoc.numPages > _P2W_IMAGE_CAP) {
    showToast(
      `Image mode is limited to ${_P2W_IMAGE_CAP} pages. Pages 1–${_P2W_IMAGE_CAP} will be exported.`,
      7000
    );
  }

  let paragraphs;
  let confidence = null;
  let pageData, median, repeatTextSet, repeatPatternSet, cs;   // text mode only — kept for the ERI retry below
  if (mode === 'text') {
    onProgress?.(10, 'Extracting text…');
    // Scanned pages: their text read with the shared OCR engine (pdf2wordOcr.js).
    const ocr = createOcrLayer(pdfDoc, {
      onPage: _ocrPageLabel(pdfDoc.numPages, (pct, label) => onProgress?.(10 + Math.round(pct * 40), label)),
      onDetect: mb => onProgress?.(10, mb ? `Finding the text's language… ${mb} MB of the text reader loaded` : 'Finding the text\'s language…'),
    });
    try {
      ({ pageData, median, repeatTextSet, repeatPatternSet, cs } = await _p2wBuildPageData(pdfDoc, {
        onProgress:  (pct, label) => onProgress?.(pct, label),
        isCancelled,
        ocrPage:     ocr.ocrPage,
        actualText:  createActualTextReader(pdfDoc),
        digitFix:    createDigitFixReader(pdfDoc, loadDigitTemplates),
        useTaggedHeadings,
      }));
    } finally {
      await ocr.close();
    }
    ({ paragraphs, cs } = await _p2wBuildParagraphs(pdfDoc, pageData, median, repeatTextSet, cs, { repeatPatternSet, preserveNumericFields, isCancelled, onProgress }));
    confidence = _p2wConfidence(cs, median);
  } else {
    onProgress?.(10, 'Rendering pages…');
    paragraphs = await _p2wRenderImages(pdfDoc, dpi, effectivePages);
  }

  if (isCancelled?.()) throw new Error('cancelled');

  onProgress?.(92, 'Building Word document…');

  // window.__pdfreeDocxBuilder, not window.docx — see lazyLibs.js's
  // loadDocx() header comment for the namespace-collision this avoids
  // (docx@8.5.0 and docx-preview@0.4.0 both export as window.docx).
  const { Document, Packer, AlignmentType, LevelFormat, Header, Footer, Paragraph, TextRun } = window.__pdfreeDocxBuilder;
  const running = mode === 'text' ? _p2wRunningLines(pageData, repeatTextSet) : { header: [], footer: [] };
  const runningPara = t => new Paragraph({ ..._rtlPara(t), children: [new TextRun({ text: t, size: 18, ..._rtlRun(t) })] });
  const furniture = {
    ...(running.header.length ? { headers: { default: new Header({ children: running.header.map(runningPara) }) } } : {}),
    ...(running.footer.length ? { footers: { default: new Footer({ children: running.footer.map(runningPara) }) } } : {}),
  };
  // srcMeta is only ever set when the user unchecked "Delete original file
  // info" above — a source PDF field that's blank/absent still falls back
  // to the generic PDFree value below rather than producing an empty field.
  const _buildDoc = children => new Document({
    creator:     (srcMeta && srcMeta.Author) || 'PDFree',
    title:       (srcMeta && srcMeta.Title) || undefined,
    subject:     (srcMeta && srcMeta.Subject) || undefined,
    description: 'Converted from PDF by PDFree.io',
    // Only referenced by paragraphs _p2wBuildParagraphs tags with
    // numbering:{reference:_P2W_NUMBERED_LIST_REF,level:0} (flat "1./2./3."
    // markers detected in the source) — harmless, unused boilerplate on any
    // document that has none (image mode, or text with no numbered lists).
    numbering: {
      config: [{
        reference: _P2W_NUMBERED_LIST_REF,
        levels: [{
          level:     0,
          format:    LevelFormat.DECIMAL,
          text:      '%1.',
          alignment: AlignmentType.START,
          style: { paragraph: { indent: { left: 720, hanging: 360 } } },
        }],
      }],
    },
    sections: _p2wSections(children, furniture),
  });

  // toBlob() uses JSZip type:"blob" — browser-native, no polyfill needed.
  // toBuffer() uses type:"nodebuffer" which JSZip does not support in browsers.
  // JSZip itself was loaded with docx at the start.
  // characters past U+FFFF split between two JSZip chunks (js/ooxmlRepair.js)
  let blob = await repairSplitSurrogates(await Packer.toBlob(_buildDoc(paragraphs)), window.JSZip);

  // Atlas structural check — scores the ACTUAL shipped DOCX (tables real vs.
  // layout-mis-detected, paragraphs trapped in text boxes, flow chopped by
  // hard breaks) via eriScore.js's evaluateStructural(), the same JS port
  // of Atlas_DR's evaluate_structural() already used below for the
  // table-retry decision — now also surfaced to the user (see
  // renderAtlasCheck in pdf2wordUI.js), not just consumed internally.
  // Computed unconditionally for mode==='text' (image mode has no editable
  // structure to score at all). Best-effort throughout: any scoring failure
  // here never blocks a conversion that already succeeded — `atlasEri`
  // simply stays null and the UI shows nothing for it.
  let atlasEri = null;
  if (mode === 'text' && !isCancelled?.()) {
    try {
      atlasEri = await evaluateStructural(await blob.arrayBuffer());

      // Self-check: if this document has tables and they score badly, verify
      // whether rebuilding paragraphs-only (no PDF re-parse needed —
      // pageData is already extracted) scores higher, and keep whichever
      // variant actually does — same retry this block already ran, now just
      // also keeping the winning variant's OWN atlasEri for display instead
      // of silently keeping the pre-retry score.
      if (cs.totalTables > 0 && atlasEri.components.tables < _ERI_TABLE_RETRY_THRESHOLD) {
        onProgress?.(95, 'Verifying table structure…');
        const retry = await _p2wBuildParagraphs(
          pdfDoc, pageData, median, repeatTextSet, cs, { useTables: false, repeatPatternSet, preserveNumericFields, isCancelled, onProgress }
        );
        const retryBlob = await repairSplitSurrogates(await Packer.toBlob(_buildDoc(retry.paragraphs)), window.JSZip);
        const retryEri = await evaluateStructural(await retryBlob.arrayBuffer());
        if (retryEri.eri > atlasEri.eri) {
          blob       = retryBlob;
          confidence = _p2wConfidence(retry.cs, median);
          atlasEri   = retryEri;
        }
      }
    } catch {
      // ERI check is best-effort — never let a scoring failure block a
      // conversion that already succeeded.
    }
  }

  return { blob, atlasEri, confidence, effectivePages, totalPages: pdfDoc.numPages };
}

async function _runPdf2Word(filesSnapshot, { mode = 'text', dpi = 150, stripMetadata = true } = {}) {
  const file = filesSnapshot[0];
  if (!_checkSize(file, maxFileMb('pdf2word'))) { _abortUI(); return; }

  let result;
  try {
    result = await _buildPdf2WordDocxBlob(file, {
      mode, dpi, stripMetadata, useTaggedHeadings: true,
      onProgress:  (pct, label) => setProgress(pct, label),
      isCancelled: () => !isProcessing,
    });
  } catch (err) {
    // 'cancelled' matches the original code's silent `if (!isProcessing) return;`
    // bail — isProcessing is already false by the time this throws (that's the
    // isCancelled() contract above), and the cancel-button handler already did
    // its own setFilesLocked/hideCancelBtn cleanup, so this path deliberately
    // does NOT repeat those calls — same zero-extra-side-effect shape as before.
    if (err.message === 'cancelled') return;
    isProcessing = false; setFilesLocked(false); hideCancelBtn();
    _handleError('pdf2word', err.message, err.errorType); return;
  }

  if (!isProcessing) return;

  const { blob, atlasEri, confidence, effectivePages, totalPages } = result;

  const baseName = file.name.replace(/\.pdf$/i, '');
  const filename = `${baseName}.docx`;
  const modeTag  = t(mode === 'text' ? 'p2w_result_text' : 'p2w_result_images');
  const pageNote = effectivePages < totalPages
    ? t('p2w_result_partial', { n: effectivePages, total: totalPages })
    : tp(effectivePages, 'page_count_one', 'page_count_many');
  const desc = `${pageNote} · ${modeTag} · ${fmtSize(blob.size)}`;

  isProcessing = false;
  setFilesLocked(false);
  hideCancelBtn();
  setProgress(100, t('prog_done'));

  document.dispatchEvent(new CustomEvent('pdfree:success', {
    detail: { tool: 'pdf2word', blob, desc, filename, confidence, atlasEri, mode,
              pages: effectivePages, ocrPages: confidence?.ocrPages ?? 0 }
  }));
}

// ── PDF → Excel ──────────────────────────────────────────────────
// Ruled tables use their drawn grid (detectTableGrids, js/pdf2wordBorders.js)
// as the cell boundaries; everything else falls back to detectTables()
// (js/pdf2wordTables.js), the X-coordinate column-clustering engine pdf2word
// uses — see _p2eExtractPage. A grid with fewer than 2 text rows (an empty
// template, a lone boxed note) produces no worksheet. A ruled table that
// continues across pages is stitched back into one (_p2eStitchTables);
// every other table becomes its own worksheet. Any line not captured by a
// table is appended to a catch-all "Text" sheet so nothing is silently
// dropped, even on documents that turn out not to be spreadsheet-like.

// One PDF → its .xlsx bytes, and what the success card says of them: the
// single-file run and the batch (many files → a ZIP) both. `progress(pct,
// label)` is setProgress for one file; a batch folds it into its own bar.
async function _pdf2ExcelFile(file, signal, decimalSeparator, progress = setProgress, area = null) {
  progress(8, 'Loading PDF…');
  const rawBuf = file._decryptedBuffer
    ? file._decryptedBuffer.slice(0)
    : await preprocessPdfBuffer(await _readSelected(file));
  throwIfAborted(signal);
  const task = window.pdfjsLib.getDocument({ isEvalSupported: false,
    data:              new Uint8Array(rawBuf),
    useSystemFonts:    false,
    verbosity:         0,
    disableJavaScript: true,
  });

  // Aborting must release the PDF even while a PDF.js promise is pending.
  // Both abort and the normal exit share the same destruction promise.
  let destruction;
  const destroy = () => {
    destruction ??= Promise.resolve().then(() => task.destroy()).catch(() => {});
    return destruction;
  };
  signal.addEventListener('abort', destroy, { once: true });
  let extracted;
  try {
    const doc = await task.promise;
    throwIfAborted(signal);
    if (area && (area.file !== file || area.page > doc.numPages)) {
      throw new Error(t('p2e_area_empty'));
    }
    extracted = await _p2eExtractTables(doc, signal, progress, area);
  } finally {
    signal.removeEventListener('abort', destroy);
    await destroy();
  }
  throwIfAborted(signal);

  progress(90, 'Building spreadsheet…');

  // Gate 1: detector's own confidence (pdf2wordTables.js already floors
  // emission at 0.72 — this raises the bar specifically for "does this
  // deserve its own worksheet" vs. being flattened into the Text sheet).
  // Demoted rows are joined with a double space, same shape as a plain
  // text line — they're no longer claimed to be tabular data.
  const keptTables  = [];
  const textRows    = [...extracted.textRows];
  for (const tbl of extracted.tables) {
    if (tbl.confidence >= _P2E_CONF_THRESHOLD) {
      keptTables.push(tbl);
    } else {
      for (const row of tbl.rows) textRows.push({ page: tbl.page, text: row.join('  ') });
    }
  }
  let tables = keptTables;

  const workbook = _p2eBuildWorkbook(tables, textRows, decimalSeparator);
  let buffer   = await workbook.xlsx.writeBuffer();
  throwIfAborted(signal);

  // Gate 2: independent structural check computed from the ACTUAL produced
  // .xlsx bytes (eriScoreXlsx.js), not the detector's self-reported
  // confidence — a table can pass gate 1 (detector was confident) and still
  // be structurally wrong (e.g. a confidently-aligned two-column layout
  // that isn't tabular data at all). Best-effort: any failure here just
  // ships the gate-1 result, never blocks a successful conversion.
  if (tables.length) {
    try {
      const eri = await evaluateXlsxStructural(buffer);
      throwIfAborted(signal);
      const badSheetNames = new Set(
        eri.sheets.filter(s => s.eri < _P2E_ERI_THRESHOLD).map(s => s.name)
      );
      if (badSheetNames.size) {
        progress(95, 'Verifying table structure…');
        const survivors = [];
        const demotedText = [...textRows];
        tables.forEach((tbl, i) => {
          if (badSheetNames.has(`Table ${i + 1}`)) {
            for (const row of tbl.rows) demotedText.push({ page: tbl.page, text: row.join('  ') });
          } else {
            survivors.push(tbl);
          }
        });
        const verified = _p2eBuildWorkbook(survivors, demotedText, decimalSeparator);
        buffer = await verified.xlsx.writeBuffer();
        tables = survivors;
      }
    } catch {
      // ERI check is best-effort — never let a scoring failure block a
      // conversion that already succeeded.
    }
  }

  return { buffer, tables, extracted };
}

async function _runPdf2Excel(filesSnapshot, signal, { decimalSeparator, area }) {
  const file = filesSnapshot[0];
  if (!_checkSize(file, maxFileMb('pdf2excel'))) { _abortUI(); return; }

  setProgress(5, 'Loading libraries…');
  try {
    await loadExcelJs();
  } catch {
    throw new Error('Excel library unavailable — check your internet connection.');
  }
  throwIfAborted(signal);

  if (!window.pdfjsLib) {
    isProcessing = false; setFilesLocked(false); hideCancelBtn();
    _handleError('pdf2excel', 'PDF engine not ready — reopen the tool.', 'renderer_not_loaded');
    return;
  }

  const { buffer, tables, extracted } = await _pdf2ExcelFile(file, signal, decimalSeparator, setProgress, area);
  throwIfAborted(signal);
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });

  const baseName = file.name.replace(/\.pdf$/i, '');
  const filename = `${baseName}.xlsx`;
  const confidence = {
    tableCount: tables.length,
    skippedPages: extracted.skippedPages,
    imagePages: extracted.imagePages,
    previews: tables.map((table, i) => ({
      name: `Table ${i + 1}`,
      rowCount: table.rows.length,
      pages: table.sourcePages,
      merges: table.merges.filter(merge => merge.row < 5),
      cellStyles: table.previewStyles,
      columnWidths: table.previewColumnWidths,
      rowHeights: table.rowHeights?.slice(0, 5),
      headerRows: table.headerRows,
      rows: table.previewRows,
    })),
  };
  const tableNote = tables.length
    ? `${tables.length} table${tables.length !== 1 ? 's' : ''} found`
    : 'no tables found';
  const desc = `${extracted.totalPages} page${extracted.totalPages !== 1 ? 's' : ''} · ${tableNote} · ${fmtSize(blob.size)}`;

  isProcessing = false;
  setFilesLocked(false);
  hideCancelBtn();
  setProgress(100, t('prog_done'));

  document.dispatchEvent(new CustomEvent('pdfree:success', {
    detail: { tool: 'pdf2excel', blob, desc, filename, confidence }
  }));
}

// Builds the ExcelJS workbook: one worksheet per surviving table, plus a
// single "Text" sheet for everything not confidently tabular. Split out so
// _runPdf2Excel() can rebuild it a second time (cheap — no PDF re-parse,
// no re-detection) after demoting whichever tables fail the post-build ERI
// structural check.
export function _p2eBuildWorkbook(tables, textRows, decimalSeparator) {
  const workbook = new window.ExcelJS.Workbook();
  workbook.creator = 'PDFree';

  tables.forEach((tbl, i) => {
    const sheet = workbook.addWorksheet(`Table ${i + 1}`.slice(0, 31));

    // A table that writes 1.234,56 elsewhere reads its 1,234 the same way.
    const headerRows = tbl.headerRows ?? (_p2eStartsWithData(tbl) ? 0 : 1);
    const decimalMark = _p2eTableMark(tbl.rows, decimalSeparator, headerRows);
    tbl.headerRows = headerRows;
    tbl.rows.forEach((row, ri) => {
      if (ri < headerRows) { sheet.addRow(row); return; } // header stays plain text
      const parsed    = row.map(cell => _p2eCellValue(cell, decimalMark));
      const excelRow  = sheet.addRow(parsed.map(p => p.value));
      parsed.forEach((p, ci) => {
        if (p.numFmt) excelRow.getCell(ci + 1).numFmt = p.numFmt;
      });
      // A subtotal/total row that was bold in the source PDF (e.g. every
      // item on that line resolved to a bold embedded font — see
      // _p2eExtractTables' boldRows) stays bold in the spreadsheet, same as
      // it visually reads in the original document.
      if (tbl.boldRows?.has(ri)) excelRow.font = { bold: true };
    });

    // Only assert "this looks like a header" visually when the detector
    // itself was confident — CONF_THRESHOLD in pdf2wordTables.js already
    // gates emission at 0.72, so 0.8 marks the genuinely high-confidence tier
    // (same cutoff pdf2word's own document-level score uses for "high").
    if (tbl.confidence >= 0.8) {
      for (let r = 1; r <= headerRows; r++) sheet.getRow(r).font = { bold: true };
    }

    const colCount = tbl.rows[0]?.length || 0;
    if (headerRows > 0 && tbl.rows.length > headerRows && colCount > 0) {
      sheet.views = [{ state: 'frozen', ySplit: headerRows }];
      sheet.autoFilter = {
        from: { row: headerRows, column: 1 },
        to:   { row: tbl.rows.length, column: colCount },
      };
    }

    sheet.columns.forEach(col => {
      let maxLen = 10;
      col.eachCell({ includeEmpty: true }, cell => {
        const lines = String(cell.value ?? '').split('\n');
        if (lines.length > 1) cell.alignment = { ...cell.alignment, wrapText: true };
        for (const line of lines) maxLen = Math.max(maxLen, line.length);
      });
      col.width = Math.min(maxLen + 2, 60);
    });
    applyExcelStyles(sheet, tbl);
    for (const { row, from, to, rowSpan = 1 } of tbl.merges ?? []) {
      sheet.mergeCellsWithoutStyle(row + 1, from + 1, row + rowSpan, to + 1);
    }
    tbl.previewColumnWidths = sheet.columns.map(col => col.width);
    const previewCells = tbl.rows.slice(0, 5).map((row, r) => row.map((_, c) => sheet.getCell(r + 1, c + 1)));
    tbl.previewRows = previewCells.map(row => row.map(_p2ePreviewCell));
    tbl.previewStyles = previewCells.map(row => row.map(cell => ({
      font: cell.font, fill: cell.fill, border: cell.border,
      alignment: { horizontal: typeof cell.value === 'number' ? 'right' : 'left', ...cell.alignment },
    })));
  });

  if (textRows.length) {
    const sheet = workbook.addWorksheet('Text');
    textRows.forEach(r => sheet.addRow([r.text]));
    sheet.getColumn(1).width = 100;
  }

  if (!tables.length && !textRows.length) {
    const sheet = workbook.addWorksheet('Sheet1');
    sheet.addRow(['No extractable text or tables were found in this PDF.']);
  }

  return workbook;
}

// Simplified line-grouping (no heading/RTL-paragraph/rotated-header handling —
// none of that matters for cell data) + detectTables() per page. Lines not
// consumed by a detected table are returned separately as fallback rows.
// Conservative warning, not table recognition: a large raster region with
// very little overlapping text may contain information absent from Excel.
export function _p2eHasUnrepresentedImage(images, items, view) {
  const [x0, y0, x1, y1] = view;
  const pageArea = (x1 - x0) * (y1 - y0);
  if (!(pageArea > 0)) return false;
  return images.some(image => {
    const left = Math.max(x0, image.x);
    const right = Math.min(x1, image.x + image.width);
    const bottom = Math.max(y0, image.yTop - image.height);
    const top = Math.min(y1, image.yTop);
    if (right <= left || top <= bottom || (right - left) * (top - bottom) < pageArea * 0.15) return false;
    let characters = 0;
    for (const item of items) {
      const center = item.x + (item.width || 0) / 2;
      if (center >= left && center <= right && item.y >= bottom && item.y <= top) {
        characters += item.str.replace(/\s/g, '').length;
        if (characters >= 20) return false;
      }
    }
    return true;
  });
}

async function _p2eExtractTables(pdfDoc, signal, progress, area) {
  const tables = [];
  const textRows = [];
  const learnedCuts = [];   // columns cut under a heading, for later pages (_p2eSplitGluedColumns)
  let carry = null;         // the table the previous page ended with (_p2eContinueColumns)
  const spares = [];        // pages with no table, kept for _p2eJoinStrips
  const skippedPages = [];
  const imagePages = [];
  const firstPage = area?.page ?? 1;
  const lastPage = area?.page ?? pdfDoc.numPages;
  const totalPages = lastPage - firstPage + 1;
  const readActualText = createActualTextReader(pdfDoc);

  // Checked at the TOP of each iteration (not the bottom, unlike
  // _p2wBuildPageData's identical idiom) because this loop has an early
  // `continue` for no-text pages — a bottom-of-loop check would be skipped
  // on that path. No yield point existed anywhere here before — a real
  // user report (161.0ms max single-frame gap on a 25-page table-heavy
  // PDF, 4x CPU throttle) traced back to this being the one remaining
  // unchunked per-page loop in pdf2excel. Same budget-checked idiom
  // _runPdf2Jpg already uses.
  let frameStart = performance.now();
  for (let p = firstPage; p <= lastPage; p++) {
    throwIfAborted(signal);
    if (performance.now() - frameStart >= _FRAME_BUDGET_MS) {
      await _yieldToUI();
      throwIfAborted(signal);
      frameStart = performance.now();
    }
    progress(10 + Math.round(((p - firstPage + 1) / totalPages) * 75),
             `Reading page ${p}/${pdfDoc.numPages}…`);

    const page    = await pdfDoc.getPage(p);
    throwIfAborted(signal);
    const content = await page.getTextContent({ normalizeWhitespace: false, includeMarkedContent: true });
    throwIfAborted(signal);
    const pageText = content.items.filter(item => 'str' in item && item.str.split('\u0000').join('').trim());
    const textItems = area
      ? pageText.filter(item => excelAreaContainsText(area.bounds, item, content.styles[item.fontName]))
      : pageText;
    if (area && !textItems.length) throw new Error(t('p2e_area_empty'));
    if (!textItems.length) { skippedPages.push(p); page.cleanup?.(); continue; }
    const hanText = content.items.some(item => item.type === 'beginMarkedContentProps') &&
      textItems.some(item => /\p{Script=Han}/u.test(item.str))
      ? hanActualTextReplacements(content.items, await readActualText(p)) : null;
    throwIfAborted(signal);

    // One operator list both resolves the fonts and supplies the table rules.
    const operators = await page.getOperatorList().catch(() => null);
    throwIfAborted(signal);
    const viewport = page.getViewport({ scale: 1 });
    // Small print (2026-11-26): a sheet printed "fit to width" with 13–19
    // columns sets 3.2 pt text 4.3 pt apart. The table detector's distances
    // are in points (rows within 6 pt are one line, columns within 25 pt one
    // column), so rows merged and columns ran together: no table, or columns
    // in pairs. The page is read at the size its text was written: text,
    // rules, fills and images scaled together until the median text is 10 pt.
    const k = _p2eSmallPrintScale(textItems);
    const baseUpright = uprightMatrix(page);
    const upright = k === 1 ? baseUpright : (baseUpright ?? [1, 0, 0, 1, 0, 0]).map(v => v * k);
    let grids = [];
    try {
      grids = tableGridsFromOperators(operators, viewport, { paintedOnly: true, matrix: upright });
    } catch { /* malformed drawing operators: use the text detector */ }
    let areaBox = null;
    if (area) {
      const [left, bottom, right, top] = area.bounds;
      const box = { x: left, yTop: top, width: right - left, height: top - bottom };
      areaBox = upright ? uprightBox(upright, box) : box;
      const { x, yTop, width, height } = areaBox;
      const slack = 2; // table boundaries are snapped to a 4 pt grid
      grids = grids.filter(({ x: gx, y, w, h }) => gx >= x - slack && gx + w <= x + width + slack &&
        y >= yTop - height - slack && y + h <= yTop + slack);
    }
    const _boldFontCache = new Map(); // fontName -> boolean, one commonObjs lookup per unique font per page
    const _isFontBold = fontName => {
      if (_boldFontCache.has(fontName)) return _boldFontCache.get(fontName);
      let bold = false;
      try {
        bold = BOLD_FONT_NAME_RE.test(page.commonObjs.get(fontName)?.name || '');
      } catch { /* font object failed to resolve — fall through to false */ }
      _boldFontCache.set(fontName, bold);
      return bold;
    };
    let paint = { fills: [], colors: [], rules: [] };
    try { paint = readExcelPaint(operators, pageText, upright); }
    catch { /* unsupported graphics must not block extraction of values */ }
    const rtlVisual = rtlItemsAreVisual(content.items);
    const sourceIndex = area ? new Map(pageText.map((item, index) => [item, index])) : null;
    const items = textItems      .map((item, seq) => {
        const fam = (content.styles[item.fontName]?.fontFamily || '').toLowerCase();
        const [,,,, x, y] = item.transform;
        const str = hanText?.get(item) ?? item.str;
        return {
          color: paint.colors[sourceIndex?.get(item) ?? seq],
          fontFace: /mono/i.test(fam) ? 'Courier New' : /serif/i.test(fam) && !/sans/i.test(fam) ? 'Times New Roman' : 'Arial',
          italic: /italic|oblique/i.test((() => { try { return page.commonObjs.get(item.fontName)?.name || fam; } catch { return fam; } })()),
          seq,      // content-stream order — see reorderVisualRtlLine
          str: toUnifiedIdeographs((item.dir === 'rtl' && rtlVisual) ? _visualRTLToLogical(str) : str).split(' ').join(''),
          x: upright ? upright[0] * x + upright[2] * y + upright[4] : x,
          y: upright ? upright[1] * x + upright[3] * y + upright[5] : y,
          width: (item.width || 0) * k,
          fontSize: ((item.height > 0 ? item.height : Math.abs(item.transform[3])) || 10) * k,
          bold: _isFontBold(item.fontName) || BOLD_FONT_NAME_RE.test(fam),
        };
      });

    if (!rtlVisual) {
      const arabicText = arabicWordSpacing(content.items, operators, window.pdfjsLib.OPS);
      if (arabicText.size) {
        for (const item of items) item.str = arabicText.get(textItems[item.seq]) ?? item.str;
      }
    }
    const lines = groupItemsIntoLines(items);

    // An RTL line is read in runs, each in its reading order with harakat on
    // their letters, never across a table rule (lineRuns): cells joined item by
    // item came out reversed and letter-spaced for Chromium-printed Persian
    // ("ل ک ع م ج"; table ground truth 2026-10-02). Presentation forms → letters
    // last: the reorder reads them.
    const cuts = grids.flatMap(g => g.colXs);
    for (const ln of lines) {
      if (ln.items.some(it => _isRtl(it.str))) {
        ln.items = lineRuns(ln.items, cuts).map(run => ({ ...run, str: toArabicBaseLetters(run.str) }));
      } else {
        ln.items = joinTouchingItems(ln.items, cuts);
      }
    }
    const pageView = baseUpright ? [0, 0, viewport.width * k, viewport.height * k] : page.view.map(v => v * k);
    try {
      const placed = _detectPageImages(operators);
      const images = upright ? placed.map(image => uprightBox(upright, image)) : placed;
      const visibleImages = areaBox ? images.filter(({ x, yTop, width, height }) => x < areaBox.x + areaBox.width &&
        x + width > areaBox.x && yTop > areaBox.yTop - areaBox.height && yTop - height < areaBox.yTop) : images;
      if (_p2eHasUnrepresentedImage(visibleImages, items, pageView ?? [0, 0, viewport.width, viewport.height])) {
        imagePages.push(p);
      }
    } catch { /* unreadable image operators: retain the extracted text */ }
    const pageResult = _p2eExtractPage(lines, grids, p, pageView, k, learnedCuts, carry);
    // the table reaching this page's foot, for the next page to go on with
    carry = pageResult.tables.filter(t => (t.atBottom || t.clearBelow) && !t.colXs)
      .sort((a, b) => (a.rowBands?.at(-1)?.[1] ?? Infinity) - (b.rowBands?.at(-1)?.[1] ?? Infinity))[0] ?? null;
    for (const table of pageResult.tables) {
      try { styleExcelTable(table, items, paint); }
      catch { /* keep the extracted table when optional presentation is unreadable */ }
    }
    tables.push(...pageResult.tables);
    textRows.push(...pageResult.textRows);
    if (pageResult.spare) spares.push(pageResult.spare);

    page.cleanup?.();
  }

  const used = new Set();
  // where each row stands on its page — kept through the page joins, so the
  // column bands of a long sheet can be matched row by row afterwards
  for (const t of tables) {
    if (!t.rowPos && t.rowBands?.length === t.rows.length) t.rowPos = t.rowBands.map(([top, bottom]) => ({ page: t.page, top, bottom }));
  }
  const joined = _p2eJoinStrips(_p2eJoinColumnBands(tables), spares, used);
  return { tables: _p2eWithGroupRows(_p2eJoinBandsByKey(_p2eJoinStitchedBands(_p2eStitchTables(joined)))), textRows: textRows.filter(row => !used.has(row.page)),
    totalPages, skippedPages, imagePages };
}

// A whole row is treated as bold only when EVERY item on it is bold —
// matches how real documents author subtotal/total rows (the entire row
// gets the bold weight, e.g. ReportLab's FONTNAME applied across a full
// row), and avoids a false positive from a single stray bold glyph (e.g. a
// bolded currency symbol) inside an otherwise-plain row.
const _p2eAllBold = lns => lns.some(ln => ln.items.length) &&
  lns.every(ln => ln.items.every(it => it.bold));

// A line as the running-line test sees it: its text with digits as '#' (so
// "Page 1 of 7" and "Page 2 of 7" are the same line) and its height.
const _p2eLineKey = line => ({ key: line.items.map(i => i.str).join(' ').replace(/[0-9\u0660-\u0669\u06F0-\u06F9]+/g, '#').trim(), y: line.y });

// Every line in `lines` also stands at the same height on the other page —
// a running header or footer, or a heading reprinted on every page.
function _p2eRunning(lines, other) {
  return !!lines && !!other && lines.every(a => other.some(b => b.key === a.key && Math.abs(b.y - a.y) <= 3));
}

// A narrow column of right-aligned numbers or dates printed right against the
// next column's text, with no heading line above to cut by (2026-12-24, round
// trip: a list of papers, "2018" ending 4 pt before "G. Saini" on every row) —
// the column detector joins the two, and the table, left with no number
// column, is then taken for prose. The data shows the cut by itself: in at
// least 5 rows and half the column's rows a number or date ends at one right
// edge and text starts at one left edge after it (each within 1 pt), and
// nothing else crosses the gap. Marks the table `alignedNumbers`.
function _p2eSplitAlignedNumbers(rest, tbl) {
  if (tbl.rowLines.length < 5) return;
  const end = item => item.x + (item.width || 0);
  const median = xs => [...xs].sort((a, b) => a - b)[xs.length >> 1];
  for (let j = tbl.colCenters.length - 1; j >= 0; j--) {
    const centers = tbl.colCenters;
    // an item belongs to the nearest column whose cell holds its text: a long
    // name's centre can lie nearer the next column than its own
    const nearest = (item, row) => {
      const cx = item.x + (item.width || 0) / 2;
      const fits = centers.map((_, c) => c).filter(c => (row[c] ?? '').includes(item.str.trim()));
      const pool = fits.length ? fits : centers.map((_, c) => c);
      return pool.reduce((best, c) => (Math.abs(centers[c] - cx) < Math.abs(centers[best] - cx) ? c : best));
    };
    const cells = tbl.rowLines.map((lis, r) => lis.flatMap(li => rest[li].items).filter(item => nearest(item, tbl.rows[r]) === j).sort((a, b) => a.x - b.x));
    const pairs = cells.filter(items => items.length >= 2 && _P2E_NUMBER_OR_DATE_RE.test(items[0].str.trim()));
    if (pairs.length < 5 || pairs.length * 2 < cells.filter(items => items.length).length) continue;
    const right = median(pairs.map(items => end(items[0]))), left = median(pairs.map(items => items[1].x));
    if (left - right < 1 || !pairs.every(items => Math.abs(end(items[0]) - right) <= 1 && Math.abs(items[1].x - left) <= 1)) continue;
    const cut = (right + left) / 2;
    // the heading row may hold a label over the numbers ("PER" over the years)
    const all = (_P2E_NUMBER_OR_DATE_RE.test(cells[0][0]?.str.trim() ?? '') ? cells : cells.slice(1)).flat();
    if (!all.every(item => item.x >= cut || (end(item) <= cut && _P2E_NUMBER_OR_DATE_RE.test(item.str.trim())))) continue;
    if (!cells[0].every(item => item.x >= cut || end(item) <= cut)) continue;
    const parts = cells.map(items => [items.filter(item => item.x < cut), items.filter(item => item.x >= cut)]);
    const text = items => items.map(item => item.str).join(' ').trim();
    if (parts.some(([a, b], r) => text([...a, ...b]) !== tbl.rows[r][j])) continue;
    const mid = items => items.reduce((sum, item) => sum + item.x + (item.width || 0) / 2, 0) / items.length;
    tbl.rows.forEach((row, r) => row.splice(j, 1, text(parts[r][0]), text(parts[r][1])));
    tbl.cellFonts?.forEach(row => row.splice(j, 1, row[j], row[j]));
    centers.splice(j, 1, mid(parts.flatMap(([a]) => a)), mid(parts.flatMap(([, b]) => b)));
    tbl.colStarts?.splice(j, 1, Math.min(...parts.flatMap(([a]) => a).map(item => item.x)), Math.min(...parts.flatMap(([, b]) => b).map(item => item.x)));
    tbl.colEnds?.splice(j, 1, Math.max(...parts.flatMap(([a]) => a).map(end)), Math.max(...parts.flatMap(([, b]) => b).map(end)));
    if (tbl.colCount) tbl.colCount = centers.length;
    tbl.alignedNumbers = true;
  }
}
const _P2E_NUMBER_OR_DATE_RE = /^[-+(]?[$€£¥]?\d[\d.,/:%)-]*$/;

// The heading row of a table detected by alignment (2026-11-25). A printed
// spreadsheet sets labels at each cell's left edge and numbers at its right
// edge, so a label starts just after the column before it ends — "Date" 2 pt
// after the ID numbers; by nearest column centre it fell into the ID column,
// so the heading never joined the table (cf. Camelot's network parser: header
// candidates are the text just above the body that fits its columns).
// A label belongs to column j when it starts after column j-1's data ends and
// no later than column j's data end. The line must be right above the table
// (within 2.5 row pitches), cover at least half the columns with one label
// each, and be mostly words, not numbers.
// Two columns read as one (2026-12-02): a narrow column of right-aligned
// numbers or dates sits so close to the next column's text that the column
// detector, which clusters by position, joins them — "24% Office", "979
// 07.10.2025" (a 6-character column printed fit to width). The heading above
// still shows a label for each. The column is cut at the right label's left
// edge when every piece of its data lies wholly on one side, both sides hold
// data in at least half its rows, and each side has a label of its own. A cell
// whose pieces don't join back to its text exactly leaves the column as it is.
// A printed sheet keeps its columns in place from page to page, and pages
// after the first often have no heading: a cut made under a heading is
// remembered in `learned` (page units, before `scale`) and tried on every
// later table, with the same checks on its data.
function _p2eSplitGluedColumns(rest, tbl, isFree, learned = [], scale = 1) {
  if (tbl.rowLines.length < 2) return;
  const h = tbl.startIdx - 1;
  const labels = h >= 0 && isFree(h) ? rest[h].items.map(item => item.x).sort((a, b) => a - b) : [];
  const known = learned.map(x => x * scale);
  if (!labels.length && !known.length) return;
  const end = item => item.x + (item.width || 0);
  for (let j = tbl.colCenters.length - 1; j >= 0; j--) {   // right to left: a cut leaves the columns still to visit in place
    const centers = tbl.colCenters;
    const nearest = item => {
      const cx = item.x + (item.width || 0) / 2;
      let best = 0;
      for (let c = 1; c < centers.length; c++) if (Math.abs(centers[c] - cx) < Math.abs(centers[best] - cx)) best = c;
      return best;
    };
    const cells = tbl.rowLines.map(lis => lis.flatMap(li => rest[li].items).filter(item => nearest(item) === j));
    const all = cells.flat();
    if (!all.length) continue;
    const lo = Math.min(...all.map(item => item.x)), hi = Math.max(...all.map(end));
    const clean = x => x > lo + 0.5 && x < hi - 0.5 && all.every(item => item.x >= x - 0.5 || end(item) <= x + 0.5);
    let cut = known.find(clean);
    if (cut === undefined) {
      const before = tbl.rowLines.flatMap(lis => lis.flatMap(li => rest[li].items)).filter(item => nearest(item) === j - 1);
      const prevEnd = before.length ? Math.max(...before.map(end)) : -Infinity;
      cut = labels.find(x => clean(x) && labels.some(l => l < x && l > prevEnd));
    }
    if (cut === undefined) continue;
    const parts = cells.map(items => [items.filter(item => item.x < cut - 0.5), items.filter(item => item.x >= cut - 0.5)]);
    const rows = parts.filter(([a, b]) => a.length || b.length).length;
    if (parts.filter(([a]) => a.length).length * 2 < rows || parts.filter(([, b]) => b.length).length * 2 < rows) continue;
    const text = items => items.map(item => item.str).join(' ').trim();
      if (parts.some(([a, b], r) => text([...a, ...b]) !== tbl.rows[r][j])) continue;
    const mid = items => items.reduce((sum, item) => sum + item.x + (item.width || 0) / 2, 0) / items.length;
    tbl.rows.forEach((row, r) => row.splice(j, 1, text(parts[r][0]), text(parts[r][1])));
    tbl.cellFonts?.forEach(row => row.splice(j, 1, row[j], row[j]));
    centers.splice(j, 1, mid(parts.flatMap(([a]) => a)), mid(parts.flatMap(([, b]) => b)));
    tbl.colStarts?.splice(j, 1, Math.min(...parts.flatMap(([a]) => a).map(item => item.x)), Math.min(...parts.flatMap(([, b]) => b).map(item => item.x)));
    tbl.colEnds?.splice(j, 1, Math.max(...parts.flatMap(([a]) => a).map(end)), Math.max(...parts.flatMap(([, b]) => b).map(end)));
    if (tbl.colCount) tbl.colCount = centers.length;
    if (!known.includes(cut)) learned.push(cut / scale);
  }
}

function _p2eHeadingAbove(rest, tbl, isFree) {
  const h = tbl.startIdx - 1;
  if (h < 0 || !isFree(h) || tbl.rowLines.length < 2) return null;
  const n = tbl.colCenters.length;
  const rowYs = tbl.rowLines.map(lis => rest[lis[0]].y);
  const pitch = rowYs.slice(1).map((y, i) => rowYs[i] - y).sort((a, b) => a - b)[Math.floor((rowYs.length - 1) / 2)];
  if (!(pitch > 0) || rest[h].y - rowYs[0] > pitch * 2.5) return null;
  const right = Array(n).fill(-Infinity), left = Array(n).fill(Infinity);
  for (const lis of tbl.rowLines) for (const li of lis) for (const item of rest[li].items) {
    const cx = item.x + (item.width || 0) / 2;
    let j = 0;
    for (let c = 1; c < n; c++) if (Math.abs(tbl.colCenters[c] - cx) < Math.abs(tbl.colCenters[j] - cx)) j = c;
    right[j] = Math.max(right[j], item.x + (item.width || 0));
    left[j] = Math.min(left[j], item.x);
  }
  if (right.some(r => r === -Infinity)) return null;
  // A word wider than its cell runs on under the next column's label: the
  // spreadsheet clips it at the cell's edge, the PDF keeps its full width
  // ("Hardware" in a narrow column ran 3 pt past the next column's start, and
  // that column's label joined this one's — "Desk 2 Ink 3", 2026-12-02). A
  // column's data ends before the next column's data begins.
  for (let c = 0; c + 1 < n; c++) right[c] = Math.min(right[c], left[c + 1] - 1);
  const cells = Array(n).fill('');
  let last = -1;
  for (const item of [...rest[h].items].sort((a, b) => a.x - b.x)) {
    // starting past column j's data end, a label belongs to a later column (0.5 pt, not 2: LibreOffice
    // puts the next label 2 pt after the numbers' end)
    const j = right.findIndex((r, c) => item.x <= r + 0.5 && (c === 0 || item.x >= right[c - 1] - 2));
    if (j < 0 || j < last) return null;
    if (j === last) cells[j] = `${cells[j]} ${item.str.trim()}`;   // a label of two words
    else cells[j] = item.str.trim();
    last = j;
  }
  const filled = cells.filter(Boolean);
  if (filled.length < Math.max(2, Math.ceil(n / 2))) return null;
  if (filled.filter(text => typeof _p2eCellValue(text).value !== 'string').length * 2 > filled.length) return null;
  return { index: h, cells };
}

// Two-row heading (2026-11-26): the group row above a heading — "Group A"
// over its columns, a merged cell printed from its first column's left — went
// to the Text sheet; a heading must label half the columns. The line right
// above the heading (within 1.5 row pitches) is its group row when every label
// starts where a heading label starts (1.5 pt: spreadsheets print text from
// the cell's left, the group's and the heading's alike) and all are words. A
// lone label over the first column is a title, not a group.
function _p2eGroupAbove(rest, tbl, isFree) {
  const h = tbl.startIdx, g = h - 1;
  if (g < 0 || !isFree(g) || tbl.rowLines.length < 3) return null;
  const head = tbl.rows[0].map(c => (c ?? '').replace(/\s+/g, ' ').trim());
  if (!head.some(Boolean) || head.some(c => c && typeof _p2eCellValue(c).value !== 'string')) return null;
  const ys = tbl.rowLines.slice(1).map(lis => rest[lis[0]].y);
  const pitch = ys.slice(1).map((y, i) => ys[i] - y).sort((a, b) => a - b)[Math.floor((ys.length - 1) / 2)];
  if (!(pitch > 0) || rest[g].y - rest[h].y > pitch * 1.5) return null;
  const byX = items => [...items].filter(it => it.str.trim()).sort((a, b) => a.x - b.x);
  const starts = [];   // [x, column] of each heading label's first word
  let col = -1, left = '';
  for (const item of byX(tbl.rowLines[0].flatMap(li => rest[li].items))) {
    const s = item.str.trim();
    if (left.startsWith(s)) { left = left.slice(s.length).trim(); continue; }
    col = head.findIndex((text, j) => j > col && text.startsWith(s));
    if (col < 0) return null;
    starts.push([item.x, col]);
    left = head[col].slice(s.length).trim();
  }
  const cells = Array(head.length).fill('');
  let last = -1, end = -Infinity;
  for (const item of byX(rest[g].items)) {
    const start = starts.find(([x, j]) => j > last && Math.abs(item.x - x) <= 1.5);
    if (start) { last = start[1]; cells[last] = item.str.trim(); }
    else if (last >= 0 && item.x - end <= (item.fontSize || 10) * 0.6) cells[last] = `${cells[last]} ${item.str.trim()}`;
    else return null;
    end = item.x + (item.width || 0);
  }
  const filled = cells.filter(Boolean);
  if (!filled.length || (filled.length === 1 && cells[0])) return null;
  if (filled.some(text => typeof _p2eCellValue(text).value !== 'string')) return null;
  return { index: g, cells };
}

// Sparse rows (2026-11-26): detectTables starts and ends a table where two
// neighbouring rows share 80 % of their columns, so a page whose first row is
// missing other cells than the next one (10 of 13 filled, a different 10)
// began one row later — that row and the heading above it went to the Text
// sheet, and the page didn't join the one before. A free line right above or
// below the table, at its row pitch, joins it when each of its values lies
// within the span of a different column (any alignment), it fills at least
// 40 % of the columns, and it holds a number or a date: a data row. Headings
// are left to _p2eHeadingAbove.
function _p2eGrowSparseRows(tbl, rest, isFree) {
  const n = tbl.colCenters.length;
  if (n < 2 || tbl.rowLines.length < 2) return;
  const nearest = cx => tbl.colCenters.reduce((b, c, j) => (Math.abs(c - cx) < Math.abs(tbl.colCenters[b] - cx) ? j : b), 0);
  const span = tbl.colCenters.map(() => [Infinity, -Infinity]);
  for (const lis of tbl.rowLines) for (const li of lis) for (const it of rest[li].items) {
    const j = nearest(it.x + (it.width || 0) / 2);
    span[j][0] = Math.min(span[j][0], it.x); span[j][1] = Math.max(span[j][1], it.x + (it.width || 0));
  }
  const ys = tbl.rowLines.map(lis => rest[lis[0]].y);
  const pitch = ys.slice(1).map((y, i) => ys[i] - y).sort((a, b) => a - b)[Math.floor((ys.length - 1) / 2)];
  if (!(pitch > 0)) return;
  const asRow = line => {
    const cells = Array(n).fill('');
    for (const it of line.items) {
      const a = it.x, b = it.x + (it.width || 0);
      const overlap = span.map(([l, r]) => Math.min(b, r) - Math.max(a, l));
      const j = overlap.indexOf(Math.max(...overlap));
      if (!(overlap[j] > 0) || cells[j]) return null;
      cells[j] = it.str.trim();
    }
    const filled = cells.filter(Boolean);
    if (filled.length < Math.max(2, Math.ceil(n * 0.4))) return null;
    return filled.some(c => typeof _p2eCellValue(c).value !== 'string') ? cells : null;
  };
  for (;;) {   // up
    const i = tbl.startIdx - 1;
    if (i < 0 || !isFree(i) || rest[i].y - rest[tbl.rowLines[0][0]].y > pitch * 1.5) break;
    const cells = asRow(rest[i]);
    if (!cells) break;
    tbl.rows.unshift(cells); tbl.rowLines.unshift([i]); tbl.startIdx = i;
  }
  for (;;) {   // down
    const i = tbl.endIdx + 1;
    const last = tbl.rowLines[tbl.rowLines.length - 1];
    if (i >= rest.length || !isFree(i) || rest[last[last.length - 1]].y - rest[i].y > pitch * 1.5) break;
    const cells = asRow(rest[i]);
    if (!cells) break;
    tbl.rows.push(cells); tbl.rowLines.push([i]); tbl.endIdx = i;
  }
}

// detectTables can take a printed spreadsheet's heading in by left edges:
// "Q1" at its cell's left, its numbers at the right, so each label lands one
// column left of its numbers (2026-11-25, a numbers-only band of a wide
// print). The sign: a column only the heading fills AND a column only numbers
// fill (no label). Then the heading row is taken out, the heading-only columns
// go, and _p2eHeadingAbove places the labels again by cell layout. A column
// merely empty on this page (sparse data) has its label, so it isn't touched.
function _p2eDropMisplacedHeading(tbl) {
  if (tbl.rows.length < 3) return;
  const [first, ...data] = tbl.rows;
  const filled = (row, j) => !!(row[j] ?? '').trim();
  const headOnly = first.map((_, j) => filled(first, j) && !data.some(r => filled(r, j)));
  const dataOnly = first.map((_, j) => !filled(first, j) && data.some(r => filled(r, j)));
  if (!headOnly.some(Boolean) || !dataOnly.some(Boolean)) return;
  if (first.some(c => c.trim() && typeof _p2eCellValue(c).value !== 'string')) return;
  const keep = first.map((_, j) => !headOnly[j]);
  tbl.rows = data.map(r => r.filter((_, j) => keep[j]));
  tbl.colCenters = tbl.colCenters.filter((_, j) => keep[j]);
  for (const key of ['colStarts', 'colEnds']) if (tbl[key]) tbl[key] = tbl[key].filter((_, j) => keep[j]);
  tbl.rowLines = tbl.rowLines.slice(1);
  tbl.startIdx = tbl.rowLines[0][0];
}

// How much to enlarge a page whose text is small: 1, or what brings the median
// text height to 10 pt when it is under 6 pt.
export function _p2eSmallPrintScale(textItems) {
  const sizes = textItems.map(i => (i.height > 0 ? i.height : Math.abs(i.transform?.[3] ?? 0))).filter(v => v > 0).sort((a, b) => a - b);
  if (!sizes.length) return 1;
  const median = sizes[Math.floor(sizes.length / 2)];
  return median < 6 ? 10 / median : 1;
}

// Wrapped cells (2026-11-26): a cell whose text wraps over several lines is
// printed ABOVE the row's other values — cells align to the bottom, the
// LibreOffice and Excel default — so each wrapped line read as a row of its
// own, and one table fell apart into dozens of sheets (71 for 3 columns). Going
// up from a line of ≥ 2 values, a line right above it (within 1.35 × its text
// size of the line below) whose every value starts where one of that line's
// values starts (2 pt), never the first, joins it: its text goes in front of
// that value. The first column is left out: a paragraph above a table starts
// at the table's left edge. Lines inside a ruled grid are left to the grid.
function _p2eMergeWrappedLines(lines, grids) {
  const inGrid = ln => grids.some(g => ln.y >= g.y - 1 && ln.y <= g.y + g.h + 1);
  const out = [];
  let target = null;
  let lastY = null;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    // pdf.js also gives blank items ("" and " " spacers): they take no part
    const words = line.items.filter(it => it.str.trim());
    if (target && words.length && words.length < target.words.length && !inGrid(line)) {
      const em = Math.max(...words.map(it => it.fontSize || 10));
      const at = words.map(a => target.words.findIndex((b, k) => k > 0 && Math.abs(b.x - a.x) <= 2));
      if (line.y - lastY <= 1.35 * em && at.every(k => k > 0) && new Set(at).size === at.length) {
        words.forEach((a, n) => {
          const b = target.words[at[n]];
          b.str = `${a.str.trim()} ${b.str.trim()}`;
          b.width = Math.max(b.width || 0, a.x + (a.width || 0) - b.x);
        });
        target.top = line.y;   // the row starts at its first wrapped line (page-edge test, stitching)
        lastY = line.y;
        continue;
      }
    }
    const copy = words.length >= 2 && !inGrid(line) ? { ...line, items: line.items.map(it => ({ ...it })) } : line;
    if (copy !== line) copy.words = copy.items.filter(it => it.str.trim());
    out.push(copy);
    target = copy === line ? null : copy;
    lastY = line.y;
  }
  return out.reverse();
}

// A table with a long-text column (wrapped notes) reads like prose to
// looksLikeProseNotData (2026-11-26) — but prose has no column of numbers.
// Two columns whose cells are ≥ 80 % numbers or dates keep it a table.
function _p2eHasDataColumns(rows) {
  const data = rows.slice(1);
  if (data.length < 2) return false;
  const typed = (rows[0] ?? []).map((_, c) => {
    const cells = data.map(r => (r[c] ?? '').trim()).filter(Boolean);
    return cells.length >= 2 && cells.filter(v => typeof _p2eCellValue(v).value !== 'string').length >= 0.8 * cells.length;
  });
  return typed.filter(Boolean).length >= 2;
}

// One page → { tables, textRows }. Ruled grids (detectTableGrids) come
// first: their drawn rules ARE the cell boundaries, so every text line is
// placed by its position against them — a cell's wrapped second line lands
// in the same row as its first, and an empty cell stays empty instead of
// shifting its neighbours over. Guessing columns from text alignment alone
// (detectTables) got both wrong on a real 41-page ruled attestation list
// (only 574/842 records exact: a spurious 9th column on ~170 rows, wrapped
// names glued onto the previous record). Lines outside every grid still go
// through detectTables, unchanged — it remains the only option for
// borderless tables. Anything neither claims becomes a Text-sheet row.
export function _p2eExtractPage(lines, grids, page, pageView, scale = 1, learnedCuts = [], carry = null) {
  lines = _p2eMergeWrappedLines(lines, grids);
  const tables = [];
  const contentLines = lines.filter(line => !_p2ePageFurniture(line));
  // 108 pt at print size: a small-print page read enlarged (scale) keeps the same margin
  const edgeMargin = pageView ? Math.min(108 * scale, (pageView[3] - pageView[1]) * 0.18) : 0;
  const position = (top, bottom, left) => ({
    top, left,
    clearAbove: !contentLines.some(line => line.y > top),
    clearBelow: !contentLines.some(line => line.y < bottom),
    // what stands between the table and the page edges, to tell a running
    // header/footer (the same on every page) from real content (_p2eRunning)
    linesAbove: contentLines.filter(line => line.y > top).map(_p2eLineKey),
    linesBelow: contentLines.filter(line => line.y < bottom).map(_p2eLineKey),
    atTop: !!pageView && top >= pageView[3] - edgeMargin,
    atBottom: !!pageView && bottom <= pageView[1] + edgeMargin,
  });
  const consumedItems = new Set();

  for (const grid of grids) {
    const { rowYs, colXs } = grid;
    const left = colXs[0];
    const right = colXs[colXs.length - 1];
    const bands = Array.from({ length: rowYs.length - 1 }, () => []);
    const claimed = [];
    for (const line of lines) {
      const fragments = new Map();
      for (const item of line.items) {
        if (consumedItems.has(item) || item.x < left - GRID_SLACK || item.x >= right) continue;
        const y = item.y ?? line.y;
        const row = rowYs.findIndex((top, i) => i < bands.length && y < top && y >= rowYs[i + 1]);
        if (row < 0) continue;
        if (!fragments.has(row)) fragments.set(row, []);
        fragments.get(row).push(item);
        claimed.push(item);
      }
      for (const [row, items] of fragments) bands[row].push({ items });
    }

    const rows = [];
    const rowBands = [];
    const boldRows = new Set();
    const merges = [];
    for (const [band, bandLines] of bands.entries()) {
      if (!bandLines.length && !grid.rowDividers) continue;
      const boundaries = grid.colDividers?.length
        ? _activeDividersForY(grid, (rowYs[band] + rowYs[band + 1]) / 2)
        : null;
      const anchors = colXs.map((_, c) => c).filter(c =>
        c === 0 || c === colXs.length - 1 || !boundaries || boundaries[c - 1]);
      const activeXs = anchors.map(c => colXs[c]);
      const cols = Array.from({ length: activeXs.length - 1 }, () => []);
      for (const ln of bandLines) {
        _assignLineToGridCols(ln.items, activeXs).forEach((text, c) => { if (text) cols[c].push(text); });
      }
      const row = Array(colXs.length - 1).fill('');
      cols.forEach((parts, c) => { row[anchors[c]] = parts.join('\n'); });
      if (!row.some(Boolean) && !grid.rowDividers) continue;
      if (_p2eAllBold(bandLines)) boldRows.add(rows.length);
      for (let c = 0; c < anchors.length - 1; c++) {
        if (anchors[c + 1] - anchors[c] > 1) merges.push({ row: rows.length, from: anchors[c], to: anchors[c + 1] - 1 });
      }
      rows.push(row);
      rowBands.push([rowYs[band], rowYs[band + 1]]);
    }
    // Join only identically bounded cells with no drawn rule between them.
    // Even a partial separator keeps cells independent.
    if (grid.rowDividers) {
      const cells = rows.map((row, r) => row.map((_, c) => {
        const horizontal = merges.find(m => m.row === r && c >= m.from && c <= m.to);
        return horizontal ?? { row: r, from: c, to: c };
      }).filter((cell, c) => cell.from === c));
      const covered = new Set();
      const vertical = [];
      for (let r = 0; r < rows.length; r++) {
        for (const cell of cells[r]) {
          if (covered.has(cell)) continue;
          let end = r;
          while (end + 1 < rows.length) {
            const next = cells[end + 1].find(c => c.from === cell.from && c.to === cell.to);
            const rule = grid.rowDividers[end];
            if (!next || !rule || rule.spans.some(([a, b]) =>
              Math.min(b, colXs[cell.to + 1]) - Math.max(a, colXs[cell.from]) > GRID_SLACK)) break;
            end++;
            covered.add(next);
            const text = rows[end][cell.from];
            if (text) rows[r][cell.from] = [rows[r][cell.from], text].filter(Boolean).join('\n');
            rows[end][cell.from] = '';
          }
          if (end > r) vertical.push({ ...cell, rowSpan: end - r + 1 });
        }
      }
      const replaced = new Set(vertical.map(m => `${m.row}:${m.from}`));
      const horizontal = merges.filter(m => !covered.has(m) && !replaced.has(`${m.row}:${m.from}`));
      merges.splice(0, merges.length, ...horizontal, ...vertical);
    }
    // A lone ruled box (a signature field, a boxed note) isn't a table.
    if (rows.length < 2) continue;
    claimed.forEach(item => consumedItems.add(item));
    tables.push({
      page, rows, confidence: 1, boldRows, colXs, merges, rowBands,
      ...position(rowYs[0], rowYs[rowYs.length - 1], left),
    });
  }

  const restIdx = [];
  const rest = [];
  lines.forEach((line, i) => {
    const items = line.items.filter(item => !consumedItems.has(item));
    if (!items.length) return;
    restIdx.push(i);
    rest.push({ ...line, items });
  });
  const consumedLines = new Set();
  // A printed page number can line up with the table's columns. Keep an
  // explicit page label in the margin available to the Text sheet, including
  // when the table has a repeated ID column for joining across pages.
  const availableLines = rest.map(line => {
    const text = line.items.map(item => item.str).join(' ').trim();
    const atEdge = pageView && (line.y <= pageView[1] + edgeMargin || line.y >= pageView[3] - edgeMargin);
    return atEdge && /^[-–—\s]*\p{L}/u.test(text) && _P2E_PAGE_NUMBER_RE.test(text) ? { ...line, items: [] } : line;
  });
  // Prose that merely lines up is not a table — the same two guards pdf2word and
  // pdf2md apply to detectTables(). Justified text set word by word (Chromium
  // prints of Wikipedia) aligns into 10+ "columns" of single words: 23 such
  // tables on the Korean article (2026-10-06), until then hidden only because
  // a false page-sized ruled grid (a clipping path, see pdf2wordBorders.js)
  // swallowed the whole page first.
  // A statement's money columns are right-aligned under their headings, so
  // left-edge column detection splits them apart (a bank statement came out
  // as one text column, 2026-11-16); read those first, by right edges.
  // A table that ran into the previous page's foot and goes on here without
  // its heading: a column filled only now and then (income or expense, never
  // both) isn't seen as a column on such a page, and its rows broke into
  // small four-column tables and Text lines (experiment 2, 2027-01-01: 6 of 20
  // rows lost, income and expense in one column). Read by the previous
  // table's columns first.
  let cont = carry && _p2eContinueColumns(availableLines, carry);
  // Only where this page's own reading finds fewer columns there: as many or
  // more means a table of its own layout — the next column band of a wide
  // sheet printed "over, then down" (868 pages of one 26-column sheet fell
  // apart, bench dev zen-f560), a table with a column more (zen-aca66).
  if (cont) {
    const own = detectTables(availableLines.map((line, i) => consumedLines.has(restIdx[i]) ? { ...line, items: [] } : line), { keepRepeatedRows: true })
      .filter(t => t.startIdx <= cont.endIdx && t.endIdx >= cont.startIdx);
    if (own.some(t => t.colCenters.length >= carry.colCenters.length)) cont = null;
  }
  if (cont) {
    for (let i = cont.startIdx; i <= cont.endIdx; i++) consumedLines.add(restIdx[i]);
    tables.push({
      rowBands: _p2eLineBands(rest.slice(cont.startIdx, cont.endIdx + 1).map(line => [line])),
      page, rows: cont.rows, confidence: 0.9, boldRows: new Set(), carried: true,
      colCenters: carry.colCenters, colStarts: carry.colStarts, colEnds: carry.colEnds,
      ...position(rest[cont.startIdx].y, rest[cont.endIdx].y, carry.colCenters[0]),
    });
  }
  for (const ledger of _p2eLedgerTables(availableLines)) {
    for (let i = ledger.startIdx; i <= ledger.endIdx; i++) consumedLines.add(restIdx[i]);
    tables.push({
      // Two amount columns ending at their headings' right edges (3 pt) and
      // three rows placed whole are strong evidence — above the 0.85 gate,
      // which a 0.8 put the statement back into the Text sheet (2026-11-17).
      rowBands: _p2eLineBands(rest.slice(ledger.startIdx, ledger.endIdx + 1).map(line => [line])),
      page, rows: ledger.rows, confidence: 0.9, boldRows: new Set(), colCenters: ledger.colCenters, colStarts: ledger.colStarts, colEnds: ledger.colEnds,
      ...position(rest[ledger.startIdx].y, rest[ledger.endIdx].y, ledger.colCenters[0]),
    });
  }
  // The detector receives one page. A matching row here can be another record;
  // repeated print headings are handled when pages are stitched together.
  const candidates = detectTables(availableLines.map((line, i) => consumedLines.has(restIdx[i]) ? { ...line, items: [] } : line),
    { keepRepeatedRows: true });
  for (const tbl of candidates) _p2eSplitAlignedNumbers(rest, tbl);
  const textTables = candidates
    .filter(t => !(looksLikeProseNotData(t.rows) && !_p2eHasDataColumns(t.rows) && !t.alignedNumbers) && !looksLikeEnumeratedList(t.rows));
  const inOtherTable = (i, self) => textTables.some(t => t !== self && i >= t.startIdx && i <= t.endIdx);
  for (const tbl of textTables) {
    _p2eGrowSparseRows(tbl, rest, i => !consumedLines.has(restIdx[i]) && !_p2ePageFurniture(rest[i]) && !inOtherTable(i, tbl));
    _p2eDropMisplacedHeading(tbl);
    _p2eSplitGluedColumns(rest, tbl, i => !consumedLines.has(restIdx[i]) && !_p2ePageFurniture(rest[i]), learnedCuts, scale);
    const head = _p2eHeadingAbove(rest, tbl, i => !consumedLines.has(restIdx[i]) && !_p2ePageFurniture(rest[i]));
    if (head) {
      tbl.rows.unshift(head.cells);
      tbl.rowLines.unshift([head.index]);
      tbl.startIdx = head.index;
    }
    const group = _p2eGroupAbove(rest, tbl, i => !consumedLines.has(restIdx[i]) && !_p2ePageFurniture(rest[i]));
    if (group) tbl.startIdx = group.index;
    const boldRows = new Set();
    tbl.rowLines.forEach((lis, r) => { if (_p2eAllBold(lis.map(li => rest[li]))) boldRows.add(r); });
    for (let i = tbl.startIdx; i <= tbl.endIdx; i++) consumedLines.add(restIdx[i]);
    const top = rest[tbl.startIdx].top ?? rest[tbl.startIdx].y;   // a wrapped first row starts higher
    const bottom = rest[tbl.endIdx].y;
    tables.push({
      rowBands: _p2eLineBands(tbl.rowLines.map(lis => lis.map(li => rest[li]))),
      page, rows: tbl.rows, confidence: tbl.confidence, boldRows, colCenters: tbl.colCenters,
      colStarts: tbl.colStarts?.length === tbl.colCenters.length ? tbl.colStarts : undefined,
      colEnds: tbl.colEnds?.length === tbl.colCenters.length ? tbl.colEnds : undefined,
      ...(group && { groupRow: group.cells }),
      ...position(top, bottom, tbl.colCenters[0]),
    });
  }

  const textRows = [];
  rest.forEach((ln, li) => {
    if (consumedLines.has(restIdx[li])) return;
    const text = ln.items.map(i => i.str).join(' ').trim();
    if (text) textRows.push({ page, text });
  });
  tables.sort((a, b) => b.top - a.top || a.left - b.left);
  // A page with no table may still be a strip of one: a wide sheet printed
  // "down, then over" puts a text column of its own on later pages (Supplier
  // Name alone, 2026-12-24). Its lines, cut into cells at wide gaps, kept with
  // their heights for _p2eJoinStrips; used only if they line up with a table.
  // Three or more lines that are a number alone are no page number but a
  // column of numbers (a band of IDs, 2026-12-24): they stay.
  let spare = null;
  const numberColumn = rest.filter(_p2ePageFurniture).length >= 3;
  const free = rest.filter((ln, li) => !consumedLines.has(restIdx[li]) && (numberColumn || !_p2ePageFurniture(ln)) && ln.items.length);
  if (!tables.length && free.length >= 3) {
    const cellsOf = ln => {
      const cells = [];
      let last = null;
      for (const item of [...ln.items].sort((a, b) => a.x - b.x)) {
        const gap = last ? item.x - (last.x + (last.width || 0)) : Infinity;
        if (last && gap < Math.max(6, 1.2 * (item.fontSize || 10))) cells[cells.length - 1] += ' ' + item.str;
        else cells.push(item.str);
        last = item;
      }
      return cells.map(text => text.trim());
    };
    spare = {
      page, spare: true, rows: free.map(cellsOf), rowBands: _p2eLineBands(free.map(ln => [ln])), boldRows: new Set(),
      ...position(free[0].top ?? free[0].y, free[free.length - 1].y, Math.min(...free.map(ln => ln.items[0].x))),
    };
  }
  return { tables, textRows, spare };
}

function _p2eLineBands(rows) {
  return rows.map(lines => {
    const items = lines.flatMap(line => line.items);
    return [Math.max(...items.map(item => item.y + (item.fontSize || 10))), Math.min(...items.map(item => item.y)) - 0.1];
  });
}

const _P2E_AMOUNT_RE = /^[-−(]?[$€£¥]?\s?(?:\d[\d,. \u00A0]*|[.,]\d+)\)?$/;
const _P2E_RIGHT_SLACK = 3;
const _p2eRight = item => item.x + (item.width || 0);

// The rows at the top of a page, read by the columns of the table the previous
// page ended with (its colStarts/colEnds): an amount by its right edge (4 pt),
// text by the column whose start it passes, not reaching the next one. From
// the first line, which must hold an amount, to the first line that doesn't
// fit; three rows at least — else null. Tables read by alignment only.
export function _p2eContinueColumns(lines, carry) {
  const lo = carry?.colStarts, hi = carry?.colEnds, slack = _P2E_RIGHT_SLACK + 1;
  if (!lo?.length || lo.length !== hi?.length || lo.length < 3 || carry.colXs) return null;
  const amountCol = item => hi.findIndex(edge => Math.abs(edge - _p2eRight(item)) <= slack);
  const textCol = item => {
    let col = -1;
    for (let c = 0; c < lo.length; c++) if (lo[c] - slack <= item.x) col = c;
    if (col < 0) return -1;
    return lo[col + 1] === undefined || _p2eRight(item) <= lo[col + 1] + slack ? col : -1;
  };
  const rows = [];
  let start = -1, end = -1;
  for (let i = 0; i < lines.length; i++) {
    const items = lines[i].items.filter(item => item.str.trim());
    if (!items.length) { if (start < 0) continue; break; }
    const row = Array(lo.length).fill('');
    const fits = items.every(item => {
      const str = item.str.trim();
      const col = _P2E_AMOUNT_RE.test(str) && amountCol(item) >= 0 ? amountCol(item) : textCol(item);
      if (col < 0) return false;
      row[col] = row[col] ? `${row[col]} ${str}` : str;
      return true;
    });
    if (!fits) break;
    if (start < 0) {
      if (!items.some(item => _P2E_AMOUNT_RE.test(item.str.trim()))) return null;
      start = i;
    }
    rows.push(row);
    end = i;
  }
  return rows.length >= 3 ? { startIdx: start, endIdx: end, rows } : null;
}

// Tables whose amount columns are right-aligned under a heading row: each
// heading that has amounts ending at its right edge becomes an amount column,
// the others (date, description) take text by their left edge. Read until the
// first line that doesn't fit. Needs two amount columns and three rows.
export function _p2eLedgerTables(lines) {
  const out = [];
  for (let h = 0; h < lines.length; h++) {
    const head = [...lines[h].items].sort((a, b) => a.x - b.x);
    if (head.length < 3 || head.some(item => _P2E_AMOUNT_RE.test(item.str.trim()))) continue;
    const amountCols = new Set();
    for (let i = h + 1; i < Math.min(lines.length, h + 6); i++) {
      for (const item of lines[i].items) {
        if (!_P2E_AMOUNT_RE.test(item.str.trim())) continue;
        const col = head.findIndex(cell => Math.abs(_p2eRight(cell) - _p2eRight(item)) <= _P2E_RIGHT_SLACK);
        if (col >= 0) amountCols.add(col);
      }
    }
    if (amountCols.size < 2) continue;
    const textCols = head.map((_, c) => c).filter(c => !amountCols.has(c));
    const rows = [head.map(item => item.str.trim())];
    const lo = head.map(() => Infinity), hi = head.map(() => -Infinity);   // where each column's data starts and ends
    let end = h;
    for (let i = h + 1; i < lines.length; i++) {
      const row = Array(head.length).fill('');
      const fits = lines[i].items.every(item => {
        const str = item.str.trim();
        if (!str) return true;
        let col = -1;
        if (_P2E_AMOUNT_RE.test(str)) {
          col = head.findIndex((cell, c) => amountCols.has(c) && Math.abs(_p2eRight(cell) - _p2eRight(item)) <= _P2E_RIGHT_SLACK);
        }
        if (col < 0) {
          col = textCols.filter(c => head[c].x <= item.x + _P2E_RIGHT_SLACK).pop() ?? -1;
          // text reaching into an amount column isn't this table's
          const nextAmount = [...amountCols].filter(c => c > col).sort((a, b) => a - b)[0];
          if (col >= 0 && nextAmount !== undefined && _p2eRight(item) > head[nextAmount].x + _P2E_RIGHT_SLACK
            && head.findIndex((cell, c) => c > col && !amountCols.has(c) && cell.x <= item.x) < 0) col = -1;
        }
        if (col < 0) return false;
        row[col] = row[col] ? `${row[col]} ${str}` : str;
        lo[col] = Math.min(lo[col], item.x);
        hi[col] = Math.max(hi[col], _p2eRight(item));
        return true;
      });
      if (!fits || !row.some(Boolean)) break;
      rows.push(row);
      end = i;
    }
    if (rows.length < 4) continue;
    out.push({ startIdx: h, endIdx: end, rows, colCenters: head.map(item => item.x + (item.width || 0) / 2),
      colStarts: lo.map((x, c) => (Number.isFinite(x) ? x : head[c].x)), colEnds: hi.map((x, c) => (Number.isFinite(x) ? x : _p2eRight(head[c]))) });
    h = end;
  }
  return out;
}

// A line that is only a page number ("3", "- 3 -", "Page 3 of 12", "صفحة ٣",
// "Страница 3 из 12") — page furniture, which may stand between a table and
// the page edge without ending the table.
const _P2E_PAGE_NUMBER_RE = /^[-–—\s]*(?:(?:page|p\.|seite|página|страница|стр\.|صفحة|صفحه|עמוד)\s*)?[0-9٠-٩۰-۹]+(?:\s*(?:of|von|de|из|من|از|\/)\s*[0-9٠-٩۰-۹]+)?[-–—\s]*$/i;
export function _p2ePageFurniture(ln) {
  return _P2E_PAGE_NUMBER_RE.test(ln.items.map(i => i.str).join(' ').trim());
}

// A repeated first row can itself be data. Treat its nonnumeric cells as
// labels only if styled as a heading or if a label heads typed values below.
function _p2eHasHeader(table) {
  const [first] = table.rows;
  const isTypedValue = text => typeof _p2eCellValue(text).value !== 'string';
  if (!first?.some(text => text.trim()) || first.some(isTypedValue)) return false;
  return table.boldRows.has(0) || table.rows.slice(1, 4).some(row =>
    row.some((text, col) => first[col]?.trim() && isTypedValue(text)));
}

// Some tables start with a record (for example, a selected part of a ledger).
// Require a date or formatted number in a column that continues with that
// type. Plain integers can be labels such as years or numbered periods.
function _p2eStartsWithData({ rows, boldRows, merges }) {
  if (rows.length < 3 || boldRows?.has(0) || merges?.some(merge => merge.row === 0)) return false;
  const following = rows.slice(1, 4);
  const kind = text => {
    const { value, numFmt } = _p2eCellValue(text);
    if (value instanceof Date) return 'date';
    if (typeof value === 'number') return numFmt?.endsWith('%') ? 'percent' : 'number';
    return null;
  };
  return rows[0].some((text, col) => {
    if (!/[.,%$€£¥\u066B\u066C-]/.test(_p2eNormalize(text))) return false;
    const type = kind(text);
    return type && following.filter(row => kind(row[col]) === type).length >= 2;
  });
}

// A wide spreadsheet printed on several pages across (2026-11-25): the columns
// that don't fit print on later pages — "down, then over" (all rows of columns
// A–F, then of G–L) or "over, then down" — with the same rows at the same
// heights. 14 columns came back as 4 sheets of 6, 6 and 2 (LibreOffice prints).
// A run of consecutive pages, one table each, whose tables fall into B ≥ 2
// column layouts ("bands") of K pages each, the k-th page of every band
// matching the k-th of the first row for row (count, and each row's top
// within 1.5 pt), is one table: its rows are put side by side, band after
// band, a first column that repeats the first band's (print titles) kept
// once. Anything that doesn't line up like that is left as it was.
export function _p2eJoinColumnBands(tables) {
  const sameCols = _p2eSameColumns;
  const tops = t => (t.rowBands ?? []).map(b => b[0]);
  const sameRows = (a, b) => a.rows.length === b.rows.length && tops(a).length === a.rows.length &&
    tops(a).every((y, i) => Math.abs(y - tops(b)[i]) <= 1.5);
  const out = [];
  let i = 0;
  while (i < tables.length) {
    // the run: one table per page, pages consecutive
    let j = i;
    while (j + 1 < tables.length && tables[j + 1].page === tables[j].page + 1) j++;
    const run = tables.slice(i, j + 1);
    const pages = new Set(run.map(t => t.page));
    const joined = pages.size === run.length && run.length >= 2 ? _p2eJoinRun(run, sameCols, sameRows) : null;
    if (joined) out.push(joined); else out.push(...run);
    i = j + 1;
  }
  return out;
}

function _p2eJoinRun(run, sameCols, sameRows) {
  // Bands by their heading: every band's first page starts with its own
  // heading row; a page that continues a band has none, or repeats its band's
  // (print titles). Equal column widths can't tell bands apart (6 + 6 columns).
  const heading = t => (_p2eHasHeader(t) ? t.rows[0].map(c => c.replace(/\s+/g, ' ').trim()).join('\u0001') : null);
  const heads = run.map(heading);
  const byHeading = () => {
    const distinct = [...new Set(heads.filter(Boolean))];
    if (distinct.length < 2 || !heads[0]) return null;
    const B = distinct.length;
    const overFirst = heads.slice(0, B).every((h, b) => h === distinct[b]);   // over, then down
    const bands = distinct.map(() => []);
    let current = 0;
    run.forEach((t, n) => {
      if (overFirst) bands[n % B].push(t);
      else { if (heads[n]) current = distinct.indexOf(heads[n]); bands[current].push(t); }
    });
    // a repeated heading must be its band's own
    return run.some((t, n) => heads[n] && bands[distinct.indexOf(heads[n])].indexOf(t) < 0) ? null : bands;
  };
  const byLayout = () => {   // no headings to go by — or a band of text whose every page reads as headed
    const bands = [];        // (OWNER | LOCATION: "PRIV | CITY", 2026-12-25): column layout
    for (const t of run) {
      const band = bands.find(b => sameCols(b[0], t));
      if (band) band.push(t); else bands.push([t]);
    }
    return bands;
  };
  const fits = b => b && b.length >= 2 && b.every(x => x.length === b[0].length)
    && b[0].every((_, k) => b.every(x => sameRows(b[0][k], x[k])));
  // down, then over, in equal runs of pages: as many bands as layouts, each
  // band's pages (bar its heading page) one layout, the next band another — a
  // heading page can look like the band before it (2026-12-25: 868 pages, 4
  // bands of 217, one heading page grouped with the wrong band by layout)
  const byOrder = () => {
    const B = byLayout().length, K = run.length / B;
    if (B < 2 || !Number.isInteger(K) || K < 2) return null;
    const bands = Array.from({ length: B }, (_, b) => run.slice(b * K, (b + 1) * K));
    const own = b => b.filter(t => sameCols(b[1], t)).length >= 0.9 * b.length;
    return bands.every(own) && bands.every((b, n) => n === 0 || !sameCols(bands[n - 1][1], b[1])) ? bands : null;
  };
  let bands = byHeading();
  if (!fits(bands)) bands = byLayout();
  if (!fits(bands)) bands = byOrder();
  if (!fits(bands)) return null;
  const K = bands[0].length;
  // a band's first column repeating the first band's, row for row (print titles)
  const repeats = bands.map((b, n) => n > 0 && b.every((t, k) =>
    t.rows.every((row, r) => (row[0] ?? '').trim() === (bands[0][k].rows[r][0] ?? '').trim())));
  const first = bands[0][0];
  const table = { ...first, rows: [], boldRows: new Set(), cellStyles: [], rowHeights: [], merges: [], sourcePages: run.map(t => t.page) };
  // the group row of a two-row heading, band after band
  table.groupRow = bands.some(b => b[0].groupRow)
    ? bands.flatMap((b, n) => (b[0].groupRow ?? b[0].rows[0].map(() => '')).slice(repeats[n] ? 1 : 0)) : undefined;
  const widths = [];
  bands.forEach((b, n) => widths.push(...(b[0].columnWidths ?? b[0].rows[0].map(() => null)).slice(repeats[n] ? 1 : 0)));
  if (widths.some(w => w != null)) table.columnWidths = widths;
  for (let k = 0; k < K; k++) {
    // Matched row positions alone cannot tell a repeat from data in another band.
    const repeatsHeading = b => heading(b[0]) != null && heading(b[k]) === heading(b[0]);
    const skip = k > 0 && bands.some(repeatsHeading) ? 1 : 0;
    // A printed group heading may have no label over one of the column bands.
    const emptyGroupRow = b => [b[0], b[k]].every(t => t.rows[0].every(text => !text.trim()));
    if (skip && bands.some(b => (!repeatsHeading(b) && !emptyGroupRow(b)) ||
      b[k].merges?.some(m => m.row === 0 && m.rowSpan > 1))) return null;
    for (let r = skip; r < bands[0][k].rows.length; r++) {
      const row = [], styles = [];
      let offset = 0;
      bands.forEach((b, n) => {
        const t = b[k], cut = repeats[n] ? 1 : 0;
        row.push(...t.rows[r].slice(cut));
        styles.push(...(t.cellStyles?.[r] ?? t.rows[r].map(() => null)).slice(cut));
        for (const m of t.merges ?? []) {
          if (m.row === r && m.from >= cut) table.merges.push({ ...m, row: table.rows.length, from: m.from - cut + offset, to: m.to - cut + offset });
        }
        offset += t.rows[r].length - cut;
      });
      if (bands[0][k].boldRows?.has(r)) table.boldRows.add(table.rows.length);
      table.rows.push(row);
      table.cellStyles.push(styles);
      table.rowHeights.push(bands[0][k].rowHeights?.[r] ?? null);
    }
  }
  // the page edges of the whole printed table, for joining what follows it
  const last = run[run.length - 1];
  return { ...table, page: last.page, clearBelow: last.clearBelow, atBottom: last.atBottom, linesBelow: last.linesBelow,
    colXs: undefined, colCenters: table.rows[0].map((_, c) => c) };
}

// A wide sheet printed "down, then over" whose later bands hold text columns
// on their own (2026-12-24, a council's 633-page payment list: Date | Amount
// on pages 1–211, Supplier Name alone on the next 211, …) — _p2eJoinColumnBands
// sees one table per band page only on the first band: a page with one text
// column is no table, and a tall row (wrapped text in another band) splits a
// page's table in two. Here a run of consecutive pages, each one part — its
// table, its table fragments stacked one above the other, or the lines of a
// page with no table (`spares`, _p2eExtractPage) — is K pages a band, B ≥ 2
// bands, when every page's row tops lie on the rows of the matching page of
// the first band (within 1.5 pt; a sparse column may leave rows empty). The
// first band is a real table, or a text column of its own with a band of
// tables after it (a list of titles or links, 2026-12-24), and no later band may repeat the
// first band's columns (two copies of one form on two pages stay two). Rows
// go side by side; the spares used are named in `used` (their lines leave the
// Text sheet).
export function _p2eJoinStrips(tables, spares = [], used = new Set()) {
  if (!spares.length) return tables;
  const byPage = new Map();
  for (const t of tables) (byPage.get(t.page) ?? byPage.set(t.page, []).get(t.page)).push(t);
  const width = t => Math.max(0, ...t.rows.map(r => r.length));
  // a page's table fragments with the same columns, one above the other, as one part
  const partOf = page => {
    const list = byPage.get(page);
    if (!list) return spares.find(sp => sp.page === page) ?? null;
    if (list.length === 1) return list[0];
    if (list.some(t => width(t) !== width(list[0]) || !t.rowBands)) return null;
    const sorted = [...list].sort((a, b) => b.top - a.top);
    return { ...sorted[0], rows: sorted.flatMap(t => t.rows), rowBands: sorted.flatMap(t => t.rowBands),
      cellStyles: sorted.every(t => t.cellStyles) ? sorted.flatMap(t => t.cellStyles) : undefined,
      rowHeights: sorted.every(t => t.rowHeights) ? sorted.flatMap(t => t.rowHeights) : undefined,
      boldRows: new Set(sorted.flatMap((t, n) => [...(t.boldRows ?? [])].map(r => r + sorted.slice(0, n).reduce((a, x) => a + x.rows.length, 0)))),
      merges: [], fragments: sorted, bottom: sorted[sorted.length - 1].bottom, clearBelow: sorted[sorted.length - 1].clearBelow,
      atBottom: sorted[sorted.length - 1].atBottom, linesBelow: sorted[sorted.length - 1].linesBelow };
  };
  // every row of `part` stands on a row of `base`: the row index in base, or null.
  // A row matches by its top or by its bottom: a spreadsheet sets text at a
  // cell's bottom, so a band in another font has its tops 1.5 pt off (a list of
  // links beside a column of IDs, 2026-12-24) while the bottoms agree.
  const onRows = (part, base) => {
    const bt = base.rowBands ?? [], pt = part.rowBands ?? [];
    if (!pt.length || pt.length > bt.length || pt.length !== part.rows.length) return null;
    const at = pt.map(([top, bottom]) => {
      const byTop = bt.findIndex(([t]) => Math.abs(t - top) <= 1.5);
      return byTop >= 0 ? byTop : bt.findIndex(([, b]) => Math.abs(b - bottom) <= 1.5);
    });
    return at.every((i, n) => i >= 0 && (n === 0 || i > at[n - 1])) ? at : null;
  };
  const pages = [...new Set([...byPage.keys(), ...spares.map(sp => sp.page)])].sort((a, b) => a - b);
  const out = [], consumed = new Set();
  let i = 0;
  while (i < pages.length) {
    let j = i;
    while (j + 1 < pages.length && pages[j + 1] === pages[j] + 1) j++;
    const run = pages.slice(i, j + 1).map(partOf);
    i = j + 1;
    if (run.length < 2 || !run.some(p => p?.spare)) continue;
    const N = run.length;
    let found = null;
    for (let K = 1; K <= N / 2; K++) {
      if (N % K) continue;
      // the first band is tables, and a later band's table has its pair's rows,
      // row for row — only a page of lines (a sparse text column) may miss some.
      // Or the first band is a text column of its own, one line a record (titles,
      // links): its pages hold every row, so each later table stands on them —
      // missing at most a fifth of them (a few rows the detector left as lines)
      // — and at least one later band is tables on four pages in five.
      // A later page that doesn't line up (a stray fragment, two tables of other
      // widths: 11 bands of 7 pages, 2026-12-24) leaves its columns empty on
      // those rows and its lines on the Text sheet — up to a fifth of them.
      if (run.slice(0, K).some(p => !p)) continue;
      const B = N / K, band = b => run.slice(b * K, (b + 1) * K);
      const textFirst = band(0).some(p => p.spare);
      if (textFirst && (band(0).some(p => !p.spare || p.rows.length < 5)
        || !Array.from({ length: B - 1 }, (_, b) => band(b + 1)).some(parts => parts.every(p => !p?.spare) && parts.filter(Boolean).length >= 0.8 * K))) continue;
      const maps = run.map((part, n) => {
        if (n < K) return part.rows.map((_, r) => r);
        const base = run[n % K];
        if (!part || (!part.spare && (textFirst ? part.rows.length < 0.8 * base.rows.length : part.rows.length !== base.rows.length))) return null;
        return onRows(part, base);
      });
      const bad = maps.slice(K).filter(m => !m).length;
      if (bad > 0.2 * (N - K) || (found && found.bad <= bad)) continue;
      const widths = Array.from({ length: B }, (_, b) => Math.max(0, ...band(b).filter((_, k) => maps[b * K + k]).map(width)));
      if (widths.some(w => !w)) continue;
      // later bands are other columns, not the first band again
      const sig = t => `${width(t)}|${t.rows[0]?.join('\u0001')}`;
      if (Array.from({ length: B - 1 }, (_, b) => run[(b + 1) * K]).some(t => t && sig(t) === sig(run[0]))) continue;
      found = { K, maps, widths, bad };   // the band height that leaves the fewest pages out
    }
    if (!found) continue;
    const { K, maps, widths } = found, B = N / K;
    const first = run[0];
    const table = { ...first, rows: [], boldRows: new Set(), cellStyles: [], rowHeights: [], merges: [],
      sourcePages: pages.slice(j - N + 1, j + 1), colXs: undefined, colCenters: undefined, spare: undefined,
      confidence: first.spare ? run.find(p => !p.spare).confidence : first.confidence };
    for (let k = 0; k < K; k++) {
      const base = run[k];
      base.rows.forEach((baseRow, r) => {
        const row = [], styles = [];
        for (let b = 0; b < B; b++) {
          const n = b * K + k, part = run[n], w = widths[b];
          const at = maps[n] ? maps[n].indexOf(r) : -1;
          const cells = at >= 0 ? part.rows[at] : [];
          row.push(...Array.from({ length: w }, (_, c) => cells[c] ?? ''));
          styles.push(...Array.from({ length: w }, (_, c) => (at >= 0 ? part.cellStyles?.[at]?.[c] : null) ?? {}));   // applyExcelStyles reads every cell's
        }
        if (base.boldRows?.has(r)) table.boldRows.add(table.rows.length);
        table.rows.push(row);
        table.cellStyles.push(styles);
        table.rowHeights.push(base.rowHeights?.[r] ?? null);
      });
    }
    const last = run[N - 1];
    Object.assign(table, { page: last.page, clearBelow: last.clearBelow, atBottom: last.atBottom, linesBelow: last.linesBelow,
      colCenters: table.rows[0].map((_, c) => c) });
    for (const [n, part] of run.entries()) {
      if (!maps[n]) continue;
      if (part.spare) used.add(part.page);
      for (const t of part.fragments ?? [part]) consumed.add(t);
    }
    out.push({ at: first.page, table });
  }
  if (!out.length) return tables;
  const result = tables.filter(t => !consumed.has(t));
  for (const { table } of out) result.push(table);
  return result.sort((a, b) => Math.min(...(a.sourcePages ?? [a.page])) - Math.min(...(b.sourcePages ?? [b.page])) || b.top - a.top);
}

// The column bands of a long sheet, each joined down its pages first
// (2026-12-26: 811 × 7 then 811 × 9, 137 × 10 then 137 × 2 — one sheet in
// two tables, every row split). Tables in a row join side by side when they
// have the same rows, each row standing at the same height (top or bottom,
// 1.5 pt) on a page the same number of pages on, and other columns — the same
// columns would be one table going on, not a band.
export function _p2eJoinStitchedBands(tables) {
  const placed = t => t.rows.length >= 3 && t.rowPos?.length === t.rows.length;
  // equal heights prove little on a short table of even rows: any two sheets
  // printed from the top of a page stand alike (11 × 5 and 11 × 6 summaries,
  // 2026-12-26) — 20 rows, more than a page, or rows of uneven height do
  const telling = t => {
    const heights = t.rowPos.map(p => p.top - p.bottom);
    return t.rows.length >= 20 || new Set(t.rowPos.map(p => p.page)).size > 1 || Math.max(...heights) - Math.min(...heights) > 3;
  };
  const fits = (group, next) => {
    const prev = group[group.length - 1];
    if (!placed(prev) || !placed(next) || next.rows.length !== group[0].rows.length || !telling(prev) || _p2eSameColumns(prev, next)) return false;
    // sheets of one template stand the same way, page after page (P, F1, F2 …
    // 28 × 10 each, 2026-12-26 — joined into one 77-column table): the same
    // heading row, or the same first column all down, is another sheet (or a
    // print-titles column, which _p2eJoinBandsByKey joins by its key). Checked
    // against every band already joined: sheet A's left and right bands, then
    // sheet B's left band, stand the same way too.
    const text = c => String(c ?? '').replace(/\s+/g, ' ').trim();
    const heading = t => t.rows[0].map(text).filter(Boolean).join('\u0001');   // an empty cell more or less is the same heading
    if (group.some(t => heading(t) && heading(t) === heading(next))) return false;
    if (group.some(t => t.rows.every((row, r) => text(row[0]) === text(next.rows[r][0])))) return false;
    const shift = next.rowPos[0].page - prev.rowPos[0].page;
    if (shift < 1) return false;
    return next.rowPos.every((q, r) => {
      const p = prev.rowPos[r];
      return q.page - p.page === shift && (Math.abs(q.top - p.top) <= 1.5 || Math.abs(q.bottom - p.bottom) <= 1.5);
    });
  };
  const width = t => Math.max(0, ...t.rows.map(r => r.length));
  const out = [];
  for (let i = 0; i < tables.length;) {
    const group = [tables[i]];
    while (i + group.length < tables.length && fits(group, tables[i + group.length])) group.push(tables[i + group.length]);
    i += group.length;
    if (group.length === 1) { out.push(group[0]); continue; }
    const first = group[0], last = group[group.length - 1];
    const widths = group.map(width);
    const offsets = widths.map((_, g) => widths.slice(0, g).reduce((a, b) => a + b, 0));
    const pad = (cells, w, fill) => Array.from({ length: w }, (_, c) => cells?.[c] ?? fill);
    out.push({
      ...first,
      rows: first.rows.map((_, r) => group.flatMap((t, g) => pad(t.rows[r], widths[g], ''))),
      cellStyles: first.rows.map((_, r) => group.flatMap((t, g) => pad(t.cellStyles?.[r], widths[g], {}))),
      merges: group.flatMap((t, g) => (t.merges ?? []).map(m => ({ ...m, from: m.from + offsets[g], to: m.to + offsets[g] }))),
      columnWidths: group.every(t => t.columnWidths) ? group.flatMap(t => t.columnWidths) : undefined,
      groupRow: group.some(t => t.groupRow) ? group.flatMap((t, g) => pad(t.groupRow, widths[g], '')) : undefined,
      colXs: undefined, colCenters: Array.from({ length: offsets[offsets.length - 1] + widths[widths.length - 1] }, (_, c) => c),
      colStarts: undefined, colEnds: undefined,
      sourcePages: group.flatMap(t => t.sourcePages ?? [t.page]),
      page: last.page, clearBelow: last.clearBelow, atBottom: last.atBottom, linesBelow: last.linesBelow,
    });
  }
  return out;
}

// Bands of a wide sheet whose first column is repeated on every band (print
// titles) — the ID column — are joined by that key when the row-for-row band
// join couldn't (2026-11-26: one band had lost a row, 172 vs 173, and the
// table stayed two sheets, every ID twice). A table joins the one before when
// its pages come later, both start with a heading whose first label is the
// same, their other labels share nothing, both tables' data keys are unique and
// nonempty, and ≥ 95 % of the second's keys are present in the first. Rows are
// matched by key; a key missing on one side leaves that side's cells empty.
export function _p2eJoinBandsByKey(tables) {
  const out = [];
  for (const tbl of tables) {
    const base = out[out.length - 1];
    const joined = base && _p2eKeyJoin(base, tbl);
    if (joined) out[out.length - 1] = joined; else out.push(tbl);
  }
  return out;
}

function _p2eKeyJoin(a, b) {
  // a ruled band can start with an empty row — a two-row heading's group row,
  // empty over that band's columns (2026-11-26): the heading is the first row
  // with text, and the second table's empty rows above it are left out
  const lead = t => Math.max(0, t.rows.findIndex(r => r.some(c => (c ?? '').trim())));
  if (lead(a) > 0) return null;
  const lb = lead(b);
  if (lb > 0) b = { ...b, rows: b.rows.slice(lb), cellStyles: b.cellStyles?.slice(lb) };
  const head = t => t.rows[0]?.map(c => (c ?? '').replace(/\s+/g, ' ').trim());
  const ha = head(a), hb = head(b);
  if (!ha || !hb || !ha[0] || ha[0] !== hb[0] || a.rows.length < 3 || b.rows.length < 3) return null;
  if (Math.min(...(b.sourcePages ?? [b.page])) <= Math.max(...(a.sourcePages ?? [a.page]))) return null;
  const restA = new Set(ha.slice(1).filter(Boolean));
  if (hb.slice(1).some(h => h && restA.has(h))) return null;
  const keyA = a.rows.slice(1).map(r => (r[0] ?? '').trim());
  const setA = new Set(keyA);
  if (setA.has('') || setA.size !== keyA.length) return null;
  const byKey = new Map();
  let inA = 0;
  for (let j = 1; j < b.rows.length; j++) {
    const row = b.rows[j];
    if (!row.some(text => text?.trim())) continue;
    const key = (row[0] ?? '').trim();
    // A blank group row can precede a reprinted column heading. Recognize
    // the complete, bold heading before treating its label as another ID.
    if (key === hb[0] && row.length === hb.length && b.boldRows?.has(j + lb) && !b.rows[j - 1].some(text => text?.trim()) &&
      row.every((text, c) => (text ?? '').replace(/\s+/g, ' ').trim() === hb[c])) continue;
    if (!key || byKey.has(key)) return null;
    byKey.set(key, j);
    if (setA.has(key)) inA++;
  }
  if (inA < 0.95 * byKey.size || inA < 0.9 * setA.size) return null;
  const width = hb.length - 1;
  const rows = [[...a.rows[0], ...b.rows[0].slice(1)]];
  const cellStyles = [[...(a.cellStyles?.[0] ?? []), ...(b.cellStyles?.[0] ?? []).slice(1)]];
  for (let r = 1; r < a.rows.length; r++) {
    const j = byKey.get(keyA[r - 1]);
    rows.push([...a.rows[r], ...(j ? b.rows[j].slice(1) : Array(width).fill(''))]);
    cellStyles.push([...(a.cellStyles?.[r] ?? []), ...(j ? (b.cellStyles?.[j] ?? []).slice(1) : [])]);
    if (j) byKey.delete(keyA[r - 1]);
  }
  for (const [, j] of byKey) {   // keys only on the second side
    rows.push([b.rows[j][0], ...Array(a.rows[0].length - 1).fill(''), ...b.rows[j].slice(1)]);
    cellStyles.push([]);
  }
  const widths = a.columnWidths && b.columnWidths ? [...a.columnWidths, ...b.columnWidths.slice(1)] : a.columnWidths;
  const groupRow = a.groupRow || b.groupRow
    ? [...(a.groupRow ?? a.rows[0].map(() => '')), ...(b.groupRow ?? b.rows[0].map(() => '')).slice(1)] : undefined;
  return { ...a, rows, cellStyles, groupRow, columnWidths: widths, rowHeights: rows.map((_, r) => a.rowHeights?.[r] ?? null),
    sourcePages: [...(a.sourcePages ?? [a.page]), ...(b.sourcePages ?? [b.page])], page: b.page,
    clearBelow: b.clearBelow, atBottom: b.atBottom, linesBelow: b.linesBelow };
}

// A two-row heading's group row (_p2eGroupAbove), kept apart while pages and
// bands are joined, becomes the table's first row: two heading rows.
export function _p2eWithGroupRows(tables) {
  return tables.map(({ groupRow, ...t }) => (!groupRow ? t : {
    ...t, rows: [groupRow, ...t.rows], headerRows: 2,
    boldRows: new Set([...(t.boldRows?.has(0) ? [0] : []), ...[...(t.boldRows ?? [])].map(r => r + 1)]),
    cellStyles: t.cellStyles && [[], ...t.cellStyles],
    rowHeights: t.rowHeights && [null, ...t.rowHeights],
    merges: (t.merges ?? []).map(m => ({ ...m, row: m.row + 1 })),
  }));
}

// Two tables have the same columns: ruled ones by their rules (4 pt), the
// others by each column's centre (8 pt) or where its text starts or ends (2 pt).
// A centre is the mean of every piece's left edge, second words included, so
// it moves with the text (bank names: 148–181 pt from page to page,
// 2026-12-25); a heading over right-aligned numbers moves centre and start.
function _p2eSameColumns(a, b) {
  const x = a.colXs ?? a.colCenters, y = b.colXs ?? b.colCenters;
  if (!x || !y || x.length !== y.length || !!a.colXs !== !!b.colXs) return false;
  const edge = (key, i) => !a.colXs && a[key]?.length === x.length && b[key]?.length === x.length && Math.abs(a[key][i] - b[key][i]) <= 2;
  return x.every((v, i) => Math.abs(v - y[i]) <= (a.colXs ? 4 : 8) || edge('colStarts', i) || edge('colEnds', i));
}

// Where each column of `small` stands among `big`'s columns — by the same
// edges as _p2eSameColumns, in order — or null when one of them stands on none.
// At least three columns.
function _p2eColumnMap(small, big) {
  const a = small.colCenters, b = big.colCenters;
  if (!a || !b || a.length < 3) return null;
  const gap = (key, i, j) => (small[key]?.length === a.length && big[key]?.length === b.length ? Math.abs(small[key][i] - big[key][j]) : Infinity);
  // how far column i is from column j, or Infinity when no edge matches
  const off = (i, j) => {
    const d = [Math.abs(a[i] - b[j]) <= 8 ? Math.abs(a[i] - b[j]) / 4 : Infinity, gap('colStarts', i, j), gap('colEnds', i, j)]
      .filter(x => x <= 2);
    return d.length ? Math.min(...d) : Infinity;
  };
  // the nearest matching column, leaving room for the columns still to place
  // (the first match took a sparse empty column for the one beside it)
  const into = [];
  let j = 0;
  for (let i = 0; i < a.length; i++) {
    let best = -1;
    for (let k = j; k <= b.length - (a.length - i); k++) if (off(i, k) < Infinity && (best < 0 || off(i, k) < off(i, best))) best = k;
    if (best < 0) return null;
    into.push(best);
    j = best + 1;
  }
  return into;
}

export function _p2eStitchTables(tables) {
  const out = [];
  let last = null;
  let previous = null;
  let lastHeader = null;
  for (const tbl of tables) {
    const sourcePages = tbl.sourcePages ?? [tbl.page];
    // Nothing between the tables and the page break but lines that run on
    // every page (a header/footer, a reprinted heading) — 2026-11-25.
    const adjacent = previous && tbl.page === previous.page + 1 &&
      (previous.clearBelow || _p2eRunning(previous.linesBelow, tbl.linesBelow)) &&
      (tbl.clearAbove || _p2eRunning(tbl.linesAbove, previous.linesAbove));
    const oldCols = tbl.colXs ? last?.colXs : last?.colCenters;
    const newCols = tbl.colXs ?? tbl.colCenters;
    const matchesColumns = adjacent && oldCols && newCols && _p2eSameColumns(last, tbl);

    const header = _p2eHasHeader(tbl) ? tbl.rows[0].map(text => text.replace(/\s+/g, ' ').trim()) : null;
    const repeatedHeader = matchesColumns && header && lastHeader &&
      !(tbl.merges ?? []).some(m => m.row === 0 && m.rowSpan > 1) &&
      !(last.merges ?? []).some(m => m.row === 0 && m.rowSpan > 1) &&
      header.length === lastHeader.length && header.every((text, i) => text === lastHeader[i]);

    // A sparse column empty on one page leaves that page a column short (a
    // "mort date" column, mostly blank: 7, 8 or 9 columns on pages of one
    // 12-column sheet, 2026-12-25). When every column of the narrower table
    // stands on one of the other's, in order, the rows go on, the missing
    // columns empty. Tables read by alignment only, without merged cells.
    let spread = null;
    if (adjacent && !matchesColumns && !header && previous.atBottom && tbl.atTop && !tbl.colXs && !last.colXs
      && !tbl.merges?.length && !last.merges?.length && oldCols && newCols && oldCols.length !== newCols.length) {
      const into = newCols.length < oldCols.length ? _p2eColumnMap(tbl, last) : _p2eColumnMap(last, tbl);
      if (into) spread = { into, widen: newCols.length > oldCols.length };
    }
    if (spread?.widen) {   // the earlier pages take the columns this one adds
      const width = newCols.length, place = (cells, fill) => {
        const row = Array(width).fill(fill);
        cells.forEach((cell, c) => { row[spread.into[c]] = cell; });
        return row;
      };
      last.rows = last.rows.map(row => place(row, ''));
      last.cellStyles = last.cellStyles.map(styles => place(Array.from({ length: oldCols.length }, (_, c) => styles?.[c] ?? {}), {}));
      Object.assign(last, { colCenters: tbl.colCenters, colStarts: tbl.colStarts, colEnds: tbl.colEnds });
      lastHeader = lastHeader && place(lastHeader, '');
    }

    // Without a confirmed repeat, the tables must run into the page break
    // and the continuation must begin with data.
    const continues = repeatedHeader || !!spread ||
      (matchesColumns && !header && previous.atBottom && tbl.atTop) ||
      // rows read by the previous table's own columns (_p2eContinueColumns):
      // nothing below that table on its page, nothing above these — its foot
      // needn't reach the page's bottom margin (112 pt from the edge, 2027-01-01)
      (tbl.carried && matchesColumns && !header && previous.clearBelow && tbl.clearAbove);
    if (!continues) {
      last = { ...tbl, rows: [...tbl.rows], boldRows: new Set(tbl.boldRows) };
      last.rowPos = tbl.rowPos?.length === tbl.rows.length ? [...tbl.rowPos] : null;
      last.cellStyles = [...(tbl.cellStyles ?? tbl.rows.map(() => []))];
      last.rowHeights = [...(tbl.rowHeights ?? tbl.rows.map(() => null))];
      last.sourcePages = [...sourcePages];
      last.merges = [...(tbl.merges ?? [])];
      lastHeader = header;
      out.push(last);
    } else {
      last.sourcePages.push(...sourcePages);
      const skip = repeatedHeader ? 1 : 0;
      const offset = last.rows.length - skip;
      for (const merge of tbl.merges ?? []) {
        if (merge.row >= skip) last.merges.push({ ...merge, row: merge.row + offset });
      }
      const narrow = spread && !spread.widen;   // this page's rows into the wider columns
      const width = (last.colCenters ?? oldCols).length;
      const spreadOut = (cells, fill) => {
        if (!narrow) return cells;
        const row = Array(width).fill(fill);
        cells.forEach((cell, c) => { row[spread.into[c]] = cell; });
        return row;
      };
      if (last.rowPos && tbl.rowPos?.length === tbl.rows.length) last.rowPos.push(...tbl.rowPos.slice(skip));
      else last.rowPos = null;
      for (let i = skip; i < tbl.rows.length; i++) {
        if (tbl.boldRows.has(i)) last.boldRows.add(last.rows.length);
        last.rows.push(spreadOut(tbl.rows[i], ''));
        last.cellStyles.push(narrow ? spreadOut(tbl.rows[i].map((_, c) => tbl.cellStyles?.[i]?.[c] ?? {}), {}) : tbl.cellStyles?.[i] ?? []);
        last.rowHeights.push(tbl.rowHeights?.[i] ?? null);
      }
    }
    previous = tbl;
  }
  return out;
}

function _p2ePreviewCell({ value, numFmt }) {
  if (value instanceof Date) {
    const iso = value.toISOString().slice(0, 10);
    return numFmt === 'dd.mm.yyyy' ? iso.split('-').reverse().join('.') : iso;   // as the sheet shows it
  }
  if (numFmt?.endsWith('%')) return `${(value * 100).toFixed(numFmt.length - 3)}%`;
  return String(value ?? '');
}

// Each pattern captures the integer and fractional parts of a supported
// format. Group separators must repeat consistently in groups of three.
// Index 0 reads "." as the decimal mark, index 1 reads ",".
const _P2E_NUMBER_FORMATS = [
  /^(\d+|[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d{0,2}(?: \d{3})+)?(?:\.(\d+))?$/,
  /^(\d+|[1-9]\d{0,2}(?:\.\d{3})+|[1-9]\d{0,2}(?: \d{3})+)?(?:,(\d+))?$/,
  /^(\d+|[1-9]\d{0,2}(?:\u066C\d{3})+)(?:\u066B(\d+))?$/,
];
const _P2E_MARKS = ['.', ',', null];

function _p2eNormalize(str) {
  return (str ?? '').trim()
    .replace(/[\u0660-\u0669\u06F0-\u06F9]/g, digit => String(digit.charCodeAt(0) & 0xF))
    .replace(/[\u00A0\u202F]/g, ' ')
    .replace(/^\u2212/, '-');
}

// Every reading of a number's digits, keyed by the decimal mark that
// reading assumes — "1,234" gives two, "1,234.5" one.
function _p2eReadings(magnitude) {
  const readings = new Map();
  _P2E_NUMBER_FORMATS.forEach((format, i) => {
    const match = format.exec(magnitude);
    // ".15" is 0.15 — statements print small amounts without the leading zero
    if (!match || (!match[1] && !match[2])) return;
    const integer = (match[1] ?? '').replace(/[., \u066C]/g, '') || '0';
    const number = match[2] ? `${integer}.${match[2]}` : integer;
    if (![...readings.values()].includes(number)) readings.set(_P2E_MARKS[i], number);
  });
  return readings;
}

// Accounting negatives (2026-11-25): "(2,945.15)", "($1,200)", "$(1,200.50)"
// are minus amounts — every one stayed text in 60 printed spreadsheets. Only
// an amount counts (decimals, a thousands group or a currency sign inside the
// brackets): "(500)" and "(2021)" stay text, as a note number or a year would.
const _P2E_BRACKET_AMOUNT_RE = /^([$€£¥] ?)?\( *([$€£¥] ?)?([0-9][0-9., \u066B\u066C]*) *\)$/;
function _p2eMagnitude(text) {
  const bracket = _P2E_BRACKET_AMOUNT_RE.exec(text);
  if (bracket && (bracket[1] || bracket[2] || /[.,\u066B\u066C ][0-9]/.test(bracket[3]))) {
    return { percent: false, negative: true, magnitude: bracket[3].trim() };
  }
  const percent = text.endsWith('%');
  const unsigned = percent ? text.slice(0, -1) : text.replace(/^[$€£¥] ?/, '');
  return { percent, negative: unsigned.startsWith('-'), magnitude: unsigned.replace(/^[-+]/, '') };
}

// The decimal mark a table's own unambiguous numbers use: "1,234.56" or
// "0.5" say ".", "12,50" or "1.234,56" say ",". null when nothing says.
export function _p2eDecimalMark(rows, headerRows = 1) {
  const votes = { '.': 0, ',': 0 };
  rows.slice(headerRows).forEach(row => row.forEach(cell => {
    const { magnitude } = _p2eMagnitude(_p2eNormalize(cell));
    if (!/[.,]/.test(magnitude)) return;
    const readings = _p2eReadings(magnitude);
    if (readings.size !== 1) return;
    const [mark] = readings.keys();
    if (mark) votes[mark]++;
  }));
  if (votes['.'] === votes[',']) return null;
  return votes['.'] > votes[','] ? '.' : ',';
}

// The decimal mark one table is read with: the person's choice ('dot' or
// 'comma'), else ('auto') what the table's own numbers say, else ".".
export function _p2eTableMark(rows, decimalSeparator = 'auto', headerRows = 1) {
  if (decimalSeparator === 'dot') return '.';
  if (decimalSeparator === 'comma') return ',';
  return _p2eDecimalMark(rows, headerRows) ?? '.';
}

// decimalMark settles a lone separator such as 1,234: "." reads it as one
// thousand two hundred thirty-four (what this tool always did), "," as 1.234,
// null keeps the cell as text.
export function _p2eCellValue(str, decimalMark = '.') {
  const original = { value: str };
  const text = _p2eNormalize(str);

  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    // Excel's default date system has a fictitious leap day in 1900.
    if (text < '1900-03-01') return original;
    const date = new Date(text);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === text
      ? { value: date, numFmt: 'yyyy-mm-dd' } : original;
  }
  // Day.month.year (2026-11-25): a dotted date is day first wherever it is
  // written (de, ru, pl, tr, …) — 94 % of them stayed text in 60 printed
  // spreadsheets. A slashed date (01/02/2024) is ambiguous and stays text.
  const dotted = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(text);
  if (dotted) {
    const iso = `${dotted[3]}-${dotted[2].padStart(2, '0')}-${dotted[1].padStart(2, '0')}`;
    if (iso < '1900-03-01') return original;
    const date = new Date(iso);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso
      ? { value: date, numFmt: 'dd.mm.yyyy' } : original;
  }

  const { percent, negative, magnitude } = _p2eMagnitude(text);
  const readings = _p2eReadings(magnitude);
  if (!readings.size) return original;
  const number = readings.size === 1 ? [...readings.values()][0] : readings.get(decimalMark);
  if (number === undefined) return original;

  const [integer, fraction = ''] = number.split('.');
  const significant = (integer + fraction).replace(/^0+|0+$/g, '');
  // Excel limits numbers to 15 significant digits. Preserve the spelling of
  // padded and long digit sequences so identifiers survive export intact.
  if (/^0\d/.test(integer) || integer.length > 15 || significant.length > 15) return original;
  const decimalPlaces = fraction.replace(/0+$/, '').length;
  if (percent && decimalPlaces > 30) return original;

  const value = Number(`${negative ? '-' : ''}${number}${percent ? 'e-2' : ''}`);
  if (!Number.isFinite(value) || (significant && Math.abs(value) < 2.2250738585072014e-308)) return original;
  return percent ? { value, numFmt: `0.${'0'.repeat(Math.max(2, decimalPlaces))}%` } : { value };
}

// ── PDF → PowerPoint ─────────────────────────────────────────────
// Simplest of the three PDF→Office tools: no text extraction or table
// detection, since reconstructing arbitrary PDF layouts as *editable*
// PowerPoint text boxes is unreliable — the industry-standard approach
// (Adobe included) is one full-bleed image per slide. Reuses
// _p2wDetectFormat() (the same adaptive PNG/JPEG heuristic PDF to Word's
// image fallback uses) and the same large-deck quality tiering
// _p2wRenderImages() already applies for memory safety.

// Scale-to-fit + center a page's own image within the deck's fixed slide
// box, instead of stretching it to fill x=0,y=0,w=layoutW,h=layoutH
// unconditionally. PPTX only supports one slide size per deck, so a mixed-
// page-size source PDF (e.g. one landscape page in an otherwise-portrait
// document) can't get its own slide dimensions — but the previous version
// force-stretched every page into the layout box regardless, visibly
// distorting anything that didn't match page 1's aspect ratio. This never
// enlarges past 100% and is a no-op (scale=1, x=y=0, same output as
// before) for the common case where a page's aspect ratio already matches
// the deck layout — same 'fit' semantics as resizeWorker.js's _fitRect
// (checked several open-source PDF→PPTX converters, e.g. kevinmcguinness/
// pdf2pptx, while fixing this: deriving layout from page 1 and force-
// stretching everything else turns out to be the common failure mode
// here, not something to imitate).
function _p2pFitRect(srcW, srcH, availW, availH) {
  const scale  = Math.min(1, availW / srcW, availH / srcH);
  const scaledW = srcW * scale;
  const scaledH = srcH * scale;
  return { scale, w: scaledW, h: scaledH, x: (availW - scaledW) / 2, y: (availH - scaledH) / 2 };
}

// ── Invisible text layer: Ctrl+F search + copy-paste over the image ────
//
// The slide image is a flat raster — nothing on it is searchable or
// selectable in PowerPoint. This adds a second, transparent layer of real
// text boxes positioned to match pdf.js's own text coordinates, so Ctrl+F
// and drag-select work even though every slide is still fundamentally an
// image. The text is never visible (color alpha 0, no fill, no border) —
// this is a utility layer, not an attempt at visually-editable slides
// (that remains a deliberately rejected approach, see the block comment
// above _p2pFitRect).
//
// Naively wrapping every pdf.js text *item* in its own PPTX text box was
// considered and rejected: kerning/ligatures/font switches routinely
// split a single word across 3-4 items, so a page can report hundreds of
// them — one shape per item would both tank PowerPoint's render
// performance and make drag-select pick up meaningless fragments instead
// of words. Merged in three passes instead: group items into lines by Y
// (small tolerance for sub/superscript jitter), merge items within a line
// by X-gap (small gap = same word run, large gap = a column break — keep
// those as separate boxes rather than smearing two columns into one
// unreadable line), then merge vertically-adjacent single-column lines
// with matching indent/font-size into one multi-line paragraph box (own
// addition beyond the line-level merge — cuts shape count further for
// ordinary body text, which is most of what real documents are).
const _P2P_MAX_TEXT_BLOCKS = 400; // safety cap — skip the layer entirely past this, not truncate it

export function _p2pMergeLineItems(line) {
  line.sort((a, b) => a.x - b.x);
  const blocks = [];
  let cur = null;
  for (const item of line) {
    if (!cur) { cur = { ...item }; continue; }
    const gap    = item.x - (cur.x + cur.width);
    const maxGap = cur.fontSize * 0.6; // beyond this, treat as a separate column/block, not a word gap
    if (gap < maxGap) {
      const needsSpace = gap > cur.fontSize * 0.1;
      cur.text  += (needsSpace ? ' ' : '') + item.text;
      cur.width  = (item.x + item.width) - cur.x;
      cur.height = Math.max(cur.height, item.height);
    } else {
      blocks.push(cur);
      cur = { ...item };
    }
  }
  if (cur) blocks.push(cur);
  return blocks;
}

// Merge line N+1 into line N's block only when it's unambiguous: exactly
// one block on each line (no column split already detected on either),
// same left edge within 2pt, similar font size (within 15%), and a
// vertical gap consistent with ordinary single-spaced body text (<0.7×
// font size) — anything a real paragraph wouldn't do (a heading followed
// by body text, a table row, two side-by-side columns) fails at least one
// of these and is deliberately left as separate boxes.
export function _p2pMergeParagraphs(lineBlockGroups) {
  const out = [];
  for (const group of lineBlockGroups) {
    if (group.length !== 1) { out.push(...group); continue; }
    const block = group[0];
    const prev  = out[out.length - 1];
    if (prev &&
        prev._singleLine &&
        Math.abs(prev.x - block.x) < 2 &&
        Math.abs(prev.fontSize - block.fontSize) / prev.fontSize < 0.15 &&
        // Baseline-to-baseline gap consistent with ordinary single-line
        // spacing. Typical single-spaced leading runs ~1.15-1.5x font
        // size depending on font/renderer (verified empirically — an
        // initial 0.7x threshold rejected every real paragraph line,
        // since normal line spacing is *always* well above 0.7x); 1.8x
        // stays comfortably above that range while still well under a
        // genuine paragraph-break/heading gap (commonly 2x+).
        (prev._bottomY - block.y) < prev.fontSize * 1.8 &&
        (prev._bottomY - block.y) > 0) {
      prev.text   += '\n' + block.text;
      prev.width   = Math.max(prev.width, block.width);
      // prev._topY is fixed at the paragraph's first line, set once below
      // and never touched again — recomputing height from it directly
      // avoids compounding error on the 3rd+ merged line (an earlier
      // version derived each new height from the previous ALREADY-
      // accumulated height plus prev.y again, double-counting on every
      // merge past the first and producing a shape positioned above the
      // actual top of the text — caught by inspecting the raw generated
      // XML, not visually, since the layer is invisible by design).
      prev.height   = prev._topY - block.y;
      prev._bottomY = block.y;
      continue;
    }
    block._singleLine = true;
    block._topY        = block.y + block.height;
    block._bottomY      = block.y;
    out.push(block);
  }

  // block.y is only ever the FIRST merged line's own baseline — never
  // updated while later lines merge in (only .height and ._bottomY are).
  // The consumer (_runPdf2Ppt) derives each shape's top edge as
  // `y + height`, which is correct for a single untouched line (top =
  // baseline + own height) but wrong for a merged multi-line paragraph:
  // .height has grown to span the WHOLE paragraph while .y is still just
  // the topmost line's baseline, so `y + height` overshoots downward by
  // roughly the paragraph's own height — verified directly on a real
  // title+paragraph fixture where this pushed the paragraph's invisible
  // search/copy box ABOVE the title's, inverted from the source PDF's
  // actual top-to-bottom order (real, functional bug: Ctrl+F highlight and
  // drag-select land on the wrong on-slide position, even though the
  // rendered image itself always looks correct — the box is invisible).
  // Re-deriving y from the already-correct ._topY (fixed once, at the
  // paragraph's first line, and never touched again — see the comment
  // above) keeps the existing `y + height` formula downstream valid for
  // every block, merged or not, without changing that formula at all.
  for (const block of out) {
    if (block._topY !== undefined) block.y = block._topY - block.height;
  }
  return out;
}

async function _p2pExtractTextBlocks(page) {
  let items;
  try {
    items = (await page.getTextContent()).items;
  } catch { return []; }

  const norm = items
    .filter(it => it.str && it.str.trim() !== '')
    .map(it => {
      const tx = it.transform;
      return {
        text: it.str, x: tx[4], y: tx[5],
        width: it.width, height: it.height || Math.abs(tx[3]),
        fontSize: Math.abs(tx[3]) || 10,
      };
    });
  if (!norm.length) return [];

  norm.sort((a, b) => b.y - a.y); // PDF: larger y = higher on the page

  const lines = [];
  let curLine = null, curY = null;
  for (const item of norm) {
    const yTolerance = item.fontSize * 0.3;
    if (curY === null || Math.abs(curY - item.y) > yTolerance) {
      if (curLine) lines.push(curLine);
      curLine = [item];
      curY = item.y;
    } else {
      curLine.push(item);
    }
  }
  if (curLine) lines.push(curLine);

  const lineBlockGroups = lines.map(_p2pMergeLineItems);
  const blocks = _p2pMergeParagraphs(lineBlockGroups);

  return blocks.length > _P2P_MAX_TEXT_BLOCKS ? [] : blocks;
}

// Crops a Y-band (full page width) out of an already-rendered page canvas
// and returns a PNG data URL. PNG (not the JPEG tiering the full-page image
// uses) — these crops are typically small (a table or diagram region, not a
// whole page), so the file-size cost of lossless output stays bounded, and
// it avoids JPEG block artifacts on what's often text-heavy table content.
export function _p2pCropCanvasRegion(sourceCanvas, xPx, yPx, wPx, hPx) {
  if (wPx <= 0 || hPx <= 0) return null;
  const clampedY = Math.max(0, Math.min(yPx, sourceCanvas.height - 1));
  const clampedH = Math.max(1, Math.min(hPx, sourceCanvas.height - clampedY));
  const temp = document.createElement('canvas');
  temp.width  = wPx;
  temp.height = clampedH;
  const tctx = temp.getContext('2d');
  tctx.drawImage(sourceCanvas, xPx, clampedY, wPx, clampedH, 0, 0, wPx, clampedH);
  const url = temp.toDataURL('image/png');
  temp.width = 0; temp.height = 0;
  return url;
}

// _isMostlyPUA/_rpBuildRegionBlocks/_rpBuildPageBlocks moved to
// js/pdf2readCore.js (imported above) — Read PDF's reflow block-builder,
// reused by packages/pdf2read-core/. _p2pCropCanvasRegion above stays here
// (real document.createElement('canvas') use — browser-only).

// Editable-text slides: a text box's top sits _P2P_ASCENT em above its first
// baseline, plus _P2P_LEAD of whatever an exact line pitch adds over the
// _P2P_LINE em one line takes — measured in PowerPoint's own renders of
// converted decks over the original pages (2026-10-15: 0.9 em put text 2–3 pt
// low, a paragraph at a 2 em pitch 6 pt low; LibreOffice differs again).
const _P2P_ASCENT = 1.05;
const _P2P_LINE   = 1.2;
const _P2P_LEAD   = 0.44;

async function _runPdf2Ppt(filesSnapshot, { dpi = 150, mode = 'text' } = {}) {
  const file = filesSnapshot[0];
  if (!_checkSize(file, maxFileMb('pdf2ppt'))) { _abortUI(); return; }

  setProgress(5, 'Loading libraries…');

  try {
    await loadPptxGenJs();
  } catch {
    isProcessing = false; setFilesLocked(false); hideCancelBtn();
    _handleError('pdf2ppt', 'PowerPoint library unavailable — check your internet connection.');
    return;
  }

  if (!window.pdfjsLib) {
    isProcessing = false; setFilesLocked(false); hideCancelBtn();
    _handleError('pdf2ppt', 'PDF engine not ready — reopen the tool.', 'renderer_not_loaded');
    return;
  }

  setProgress(8, 'Loading PDF…');

  let pdfDoc;
  try {
    const rawBuf = file._decryptedBuffer
      ? file._decryptedBuffer.slice(0)
      : await preprocessPdfBuffer(await _readSelected(file));
    pdfDoc = await window.pdfjsLib.getDocument({ isEvalSupported: false,
      data:              new Uint8Array(rawBuf),
      useSystemFonts:    false,
      verbosity:         0,
      disableJavaScript: true,
    }).promise;
  } catch (err) {
    isProcessing = false; setFilesLocked(false); hideCancelBtn();
    _handleError('pdf2ppt', err.message); return;
  }

  const pageCount = pdfDoc.numPages;

  // Slide size is fixed for the whole deck (.pptx format constraint) — derive
  // it from page 1 so the common case (uniform page size) renders at exact
  // source aspect ratio with no letterboxing.
  const firstPage = await pdfDoc.getPage(1);
  const vp1       = firstPage.getViewport({ scale: 1 });
  firstPage.cleanup?.();
  const layoutW = vp1.width  / 72;  // PDF points → inches
  const layoutH = vp1.height / 72;

  const pptx = new window.PptxGenJS();
  pptx.defineLayout({ name: 'PDF_PAGE', width: layoutW, height: layoutH });
  pptx.layout = 'PDF_PAGE';

  // Same quality tiering _p2wRenderImages() uses — lower JPEG quality on
  // large decks keeps peak RAM in check (pptxgenjs holds every slide's
  // image in memory until write()).
  const quality = pageCount > 300 ? 0.60 : pageCount > 150 ? 0.72 : 0.85;
  const scale   = dpi / 72;
  let preservedTextPages = 0;

  // "Editable text": every page's text lines, read once up front by
  // pdf2word's own page-data pass (right-to-left order, CJK fixes, form field
  // values, table grids) — laid back over each slide as text boxes below.
  let textPageData = null;
  if (mode === 'text') {
    setProgress(8, 'Analyzing document structure…');
    // Scanned slides: their text read with the shared OCR engine (pdf2wordOcr.js),
    // as in PDF→Word — 88 of the 97 picture-only slides of the presentations
    // corpus were scans. Where it lands is eraseUnpaintedRuns' call.
    const ocr = createOcrLayer(pdfDoc, {
      onPage: _ocrPageLabel(pdfDoc.numPages, (pct, label) => setProgress(8 + Math.round(pct * 40), label)),
      onDetect: () => setProgress(8, 'Finding the text\'s language…'),
      rotated: false,   // a rotated slide stays a picture (below)
    });
    try {
      ({ pageData: textPageData } = await _p2wBuildPageData(pdfDoc, {
        onProgress:  (pct, label) => setProgress(pct, label),
        isCancelled: () => !isProcessing,
        ocrPage:     ocr.ocrPage,
        // Persian digits as the page draws them, not Latin (fontDrawnDigits)
        digitFix:    createDigitFixReader(pdfDoc, loadDigitTemplates, { drawnDigits: true }),
      }));
    } finally {
      await ocr.close();
    }
  }

  let canvas = document.createElement('canvas');
  const ctx  = canvas.getContext('2d', { willReadFrequently: true });
  // text widths in the font PowerPoint will use, to fit sizes (fittedFontSize)
  const measureCtx = document.createElement('canvas').getContext('2d');

  try {
    let frameStart = performance.now();

    for (let p = 1; p <= pageCount; p++) {
      if (!isProcessing) break;
      setProgress(10 + Math.round((p / pageCount) * 80), `Rendering slide ${p}/${pageCount}…`);

      const page     = await pdfDoc.getPage(p);
      const viewport = page.getViewport({ scale });
      canvas.width   = Math.round(viewport.width);
      canvas.height  = Math.round(viewport.height);
      // "Editable text": the page is drawn without the text that comes back
      // as text boxes (js/pdf2pptLayered.js) — a rotated page stays a picture
      const pd = mode === 'text' && textPageData && viewport.rotation === 0 ? textPageData[p - 1] : null;
      const runs = pd ? pd.lines.flatMap(ln => lineRunsForSlide(ln, cutsForLine(ln, pd.borderGrids || []))) : [];
      if (runs.some(r => r.preserve)) preservedTextPages++;
      const capture = runs.length ? captureText(ctx, (x, y) => viewport.convertToPdfPoint(x, y), runs) : null;
      try {
        await page.render({ canvasContext: ctx, viewport }).promise;
      } finally {
        capture?.restore();
      }
      // text in the picture but not drawn as text (a scan read by OCR, a hidden
      // text layer): out of the picture where the background is flat
      if (runs.some(r => r.color === null)) {
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        if (eraseUnpaintedRuns(img, runs, (x, y) => viewport.convertToViewportPoint(x, y))) ctx.putImageData(img, 0, 0);
      }

      const pageHeightPt = viewport.height / scale; // undo the dpi/72 render scale, points

      // viewport is already this page's own size at scale=dpi/72, so
      // width/dpi and height/dpi recover its size in inches directly —
      // no extra getViewport({scale:1}) call needed.
      const pageW = viewport.width  / dpi;
      const pageH = viewport.height / dpi;
      const fit   = _p2pFitRect(pageW, pageH, layoutW, layoutH);

      const slide = pptx.addSlide();

      if (!capture) {
        // Whole-page raster — Image mode's own path, and Text mode's for a
        // page with no text layer (a scan) or a rotated one.
        // Must run before cleanup() — pulls from the same page object the
        // render just used. Always extracted here regardless of mode: a
        // scanned/multi-column page falling back to a raster slide in Text
        // mode should still get the same invisible search/copy layer Image
        // mode always provides — no reason to omit it just because the
        // OVERALL mode is 'text'.
        const textBlocks = await _p2pExtractTextBlocks(page);
        page.cleanup?.();

        // Tried using slide.background here for the common uniform-page-size
        // case (fit.scale === 1) instead of addImage, since pptxgenjs has no
        // lock/noSelect option for addImage and a real OOXML <p:bg> can't be
        // click-dragged the way a regular picture shape can. Verified against
        // the actual generated XML before keeping it, though — pptxgenjs
        // 3.12.0's slide.background silently emits the exact same <p:pic>
        // shape addImage would, not a <p:bg> element, so there was no locking
        // benefit to have. Reverted to always using the positioned addImage
        // path below (needed unconditionally anyway for the mixed-page-size
        // fit/letterbox fix — it's already correct for both cases).
        const fmt     = _p2wDetectFormat(canvas);
        const dataUrl = canvas.toDataURL(`image/${fmt}`, fmt === 'jpeg' ? quality : undefined);
        slide.addImage({ data: dataUrl, x: fit.x, y: fit.y, w: fit.w, h: fit.h });

        for (const block of textBlocks) {
          // PDF points, origin bottom-left → inches, origin top-left, then
          // through the same scale+offset the image itself was fit with, so
          // the invisible text stays aligned to the (possibly letterboxed)
          // image beneath it.
          const xIn    = block.x / 72;
          const yTopIn = (pageHeightPt - block.y - block.height) / 72;
          const wIn    = block.width  / 72;
          const hIn    = block.height / 72;

          slide.addText(block.text, {
            x: fit.x + xIn * fit.scale,
            y: fit.y + yTopIn * fit.scale,
            w: Math.max(0.05, wIn * fit.scale),
            h: Math.max(0.05, hIn * fit.scale),
            fontSize:    Math.max(1, block.fontSize * fit.scale),
            color:       '000000',
            transparency: 100,
            fill:        { type: 'none' },
            line:        { type: 'none' },
            margin:      0,
            wrap:        false,
          });
        }
      } else {
        page.cleanup?.();
        const fmt = _p2wDetectFormat(canvas);
        slide.addImage({ data: canvas.toDataURL(`image/${fmt}`, fmt === 'jpeg' ? quality : undefined),
          x: fit.x, y: fit.y, w: fit.w, h: fit.h });
        const toIn = pt => pt / 72 * fit.scale;
        for (const b of groupRuns(runs, pd.borderGrids || [])) {
          // pptxgenjs writes one typeface for Latin, East Asian and complex
          // script text alike: "Courier New" (a Chinese fixed-width font's
          // stand-in) turned a Chinese slide into empty boxes — text in another
          // script keeps the theme's own font for its language (b.lang)
          const face = b.lang ? undefined : b.fontFace;
          // a Latin box with no typeface of its own is set in the theme's
          // Calibri, which the browser seldom has: measured in Arial, ~10 %
          // wider, titles came out shrunk for nothing
          const themeFont = !face && !b.lang ? 0.9 : 1;
          const fs = fittedFontSize(b, (text, size) => {
            measureCtx.font = `${b.italic ? 'italic ' : ''}${b.bold ? 'bold ' : ''}${size}px "${face || 'Arial'}", sans-serif`;
            return measureCtx.measureText(text).width * themeFont;
          });
          const lineH = b.pitch ?? fs * _P2P_LINE;
          // a little wider than the text: another font's glyphs may run longer
          const wPt = (b.x1 - b.x0) * 1.06 + fs * 0.3;
          const leftPt = b.align === 'right' ? b.x1 + fs * 0.15 - wPt
            : b.align === 'center' ? (b.x0 + b.x1 - wPt) / 2 : b.x0;
          const above = _P2P_ASCENT * fs + (b.lines.length > 1 ? _P2P_LEAD * (lineH - _P2P_LINE * fs) : 0);
          const [vx, vy] = viewport.convertToViewportPoint(leftPt, b.y + above);
          // one run of text per part of one weight (styledParts), each line
          // its own paragraph; every part carries the box's own settings
          const runOpts = {
            fontSize: Math.max(1, fs * fit.scale), italic: b.italic, ...(face ? { fontFace: face } : {}),
            color: b.color ?? '000000', ...(b.color === null ? { transparency: 100 } : {}),
            align: b.align, rtlMode: b.rtl, ...(b.lang ? { lang: b.lang } : {}),
            ...(b.lines.length > 1 ? { lineSpacing: lineH * fit.scale } : {}),
          };
          const textRuns = b.runs.flatMap((r, li) => styledParts(r).map((part, k, parts) => ({
            text: part.text,
            options: { ...runOpts, bold: part.bold, ...(k === parts.length - 1 && li < b.runs.length - 1 ? { breakLine: true } : {}) },
          })));
          slide.addText(textRuns, {
            x: fit.x + vx / dpi * fit.scale, y: fit.y + vy / dpi * fit.scale,
            w: toIn(wPt), h: toIn((b.lines.length - 1) * lineH + fs * _P2P_LINE),
            ...runOpts, valign: 'top', margin: 0, wrap: false,
          });
        }
      }

      const now = performance.now();
      if (now - frameStart >= _FRAME_BUDGET_MS) {
        await _yieldToUI();
        frameStart = performance.now();
      }
    }
  } finally {
    canvas.width = 0; canvas.height = 0;
    canvas.remove(); canvas = null;
  }

  if (!isProcessing) return;

  setProgress(92, 'Building presentation…');

  await loadJSZip();
  // characters past U+FFFF split between two JSZip chunks (js/ooxmlRepair.js)
  const blob = await repairSplitSurrogates(await pptx.write({ outputType: 'blob' }), window.JSZip);
  const baseName = file.name.replace(/\.pdf$/i, '');
  const filename = `${baseName}.pptx`;
  const desc = `${pageCount} slide${pageCount !== 1 ? 's' : ''} · ${fmtSize(blob.size)}` +
    (preservedTextPages ? ` · ${t('p2p_preserved_text', { n: preservedTextPages })}` : '');

  isProcessing = false;
  setFilesLocked(false);
  hideCancelBtn();
  setProgress(100, t('prog_done'));

  document.dispatchEvent(new CustomEvent('pdfree:success', {
    detail: { tool: 'pdf2ppt', blob, desc, filename, mode }
  }));
}

// ── PDF → Markdown ───────────────────────────────────────────────
// Reuses pdf2word's line-grouping technique, font-size-ratio heading
// classifier (2.2×/1.7×/1.3× of median font size → H1/H2/H3, plus a
// same-size-but-bold fallback), watermark/page-number suppression, and —
// since the priority-2/3 fixes below — its column-split
// (_splitCrossColumnLines/detectColumnRegions) and commonObjs-based bold
// detection too. Simple tables ARE detected (detectTables()/
// looksLikeProseNotData(), shared with pdf2word) and rendered as real GFM
// pipe-table syntax. Images ARE extracted (_detectPageImages/
// _p2mdExtractImageBlob below) and referenced via ![](images/...) — output
// becomes a .zip (document.md + images/) instead of a plain .md the moment
// there's at least one image; see the pdf2md analysis in memory for the
// scope this shipped with (XObject images only, not inline/masked/rotated)
// and why. No longer "the lightest of the four PDF→Office/text tools" now
// that it has its own CDN-library (JSZip, image path only) and canvas-based
// image re-encoding step — that used to be true, isn't anymore.

// Formula-OCR callback handed to _p2mdExtractText's `ocrFormula` option —
// only constructed (and only ever lazy-loads the ~76MB Texo/FormulaNet
// engine) when the user has actually opted in via pdf2md's toggle, per
// _runPdf2Md below. Reuses the same progress bar pdf2md's own extraction
// already drives (getPct() returns the last real percentage that loop
// reported) rather than passing an undefined percent into setProgress,
// which would write an invalid "undefined%" CSS width — the bar's fill
// stays put at that percentage while a real download percentage (from
// transformers.js's own progress_callback: {status, file, progress,
// loaded, total} — confirmed directly from the library's real source,
// not assumed) drives the LABEL text, since a first-time ~76MB download
// is slow enough that "Loading formula recognition model…" alone left
// the user with no sense of whether it was working or stuck.
//
// Real failures (network, CORS/CSP, corrupt cache, inference error) are
// swallowed by pdf2mdCore.js's own try/catch around this callback — that
// is correct for THAT single formula (falls back to the existing image
// crop, unchanged), but the user was previously given no signal that
// anything went wrong at all. ocrFailures is bumped on every failure and
// surfaced once, after the whole document finishes, as a real toast (see
// _runPdf2Md below) rather than per-formula noise.
function _makeOcrFormulaCallback(getPct) {
  let modelReady = false;
  const state = { ocrFailures: 0 };
  state.fn = async (imageBlob) => {
    if (!modelReady) setProgress(getPct(), 'Loading formula recognition model…');
    const onModelProgress = modelReady ? undefined : (info) => {
      if (info?.status === 'progress' && typeof info.progress === 'number') {
        setProgress(getPct(), `Loading formula recognition model… ${Math.round(info.progress)}%`);
      }
    };
    try {
      const result = await recognizeFormula(imageBlob, onModelProgress);
      modelReady = true;
      return result;
    } catch (err) {
      // modelReady deliberately NOT set here — if the model genuinely never
      // finished loading, the NEXT formula candidate should still show real
      // loading progress on its own retry, not silently fail with no
      // feedback because a stale flag claimed it was already ready.
      state.ocrFailures++;
      throw err; // pdf2mdCore.js's own catch turns this into the existing image-crop fallback
    }
  };
  return state;
}

async function _runPdf2Md(filesSnapshot, { enableFormulaOcr = false } = {}) {
  const file = filesSnapshot[0];
  if (!_checkSize(file, maxFileMb('pdf2md'))) { _abortUI(); return; }

  if (!window.pdfjsLib) {
    isProcessing = false; setFilesLocked(false); hideCancelBtn();
    _handleError('pdf2md', 'PDF engine not ready — reopen the tool.', 'renderer_not_loaded');
    return;
  }

  setProgress(8, 'Loading PDF…');

  let pdfDoc;
  try {
    const rawBuf = file._decryptedBuffer
      ? file._decryptedBuffer.slice(0)
      : await preprocessPdfBuffer(await _readSelected(file));
    pdfDoc = await window.pdfjsLib.getDocument({ isEvalSupported: false,
      data:              new Uint8Array(rawBuf),
      useSystemFonts:    false,
      verbosity:         0,
      disableJavaScript: true,
    }).promise;
  } catch (err) {
    isProcessing = false; setFilesLocked(false); hideCancelBtn();
    _handleError('pdf2md', err.message); return;
  }

  let blocks;
  let _ocrState = null;
  try {
    let _lastPct = 8;
    _ocrState = enableFormulaOcr ? _makeOcrFormulaCallback(() => _lastPct) : null;
    blocks = await _p2mdExtractText(pdfDoc, {
      onProgress:    (pct, label) => { _lastPct = pct; setProgress(pct, label); },
      isCancelled:   () => !isProcessing,
      canvasFactory: browserCanvasFactory,
      ocrFormula:    _ocrState?.fn,
      actualText:    createActualTextReader(pdfDoc),
    });
  } catch (err) {
    isProcessing = false; setFilesLocked(false); hideCancelBtn();
    _handleError('pdf2md', err.message); return;
  }

  if (!isProcessing) return;

  // Atlas structural check — same eri_core-derived scoring pdf2word already
  // surfaces (js/eriScoreMd.js, adapted for Markdown output — see its own
  // header for exactly what's reused vs. dropped from the DOCX version).
  // Best-effort, same pattern as pdf2word's own: a scoring failure never
  // blocks a conversion that already succeeded, atlasEri just stays null.
  let atlasEri = null;
  try {
    atlasEri = evaluateMarkdownStructural(blocks);
  } catch { /* ERI check is best-effort — see comment above */ }

  setProgress(92, 'Building Markdown…');

  const md       = _p2mdRender(blocks);
  const images   = blocks.filter(b => b.type === 'image' && b.blob);
  const baseName = file.name.replace(/\.pdf$/i, '');

  // Output contract: plain .md when there are no images (unchanged
  // behavior), .zip (document.md + images/*.png) when there are — same
  // "several files -> ZIP via JSZip" pattern _runSplit already uses, not a
  // new one invented for this tool. Base64-inlining images into the .md
  // directly was deliberately rejected: it would keep the single-file
  // simplicity but directly fights this tool's own AI/RAG-readiness goal —
  // base64 massively inflates token count, exactly the "noise" this tool
  // already goes out of its way to strip elsewhere (watermarks, page
  // numbers, repeated headers).
  let blob, filename;
  if (images.length) {
    setProgress(95, 'Packaging images…');
    await loadJSZip();
    const zip = new window.JSZip();
    zip.file('document.md', md);
    const imgFolder = zip.folder('images');
    for (const img of images) imgFolder.file(img.filename.replace(/^images\//, ''), img.blob);
    blob     = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
    filename = `${baseName}.zip`;
  } else {
    blob     = new Blob([md], { type: 'text/markdown' });
    filename = `${baseName}.md`;
  }
  const desc = `${pdfDoc.numPages} page${pdfDoc.numPages !== 1 ? 's' : ''}` +
    (images.length ? ` · ${images.length} image${images.length !== 1 ? 's' : ''}` : '') +
    ` · ${fmtSize(blob.size)}`;

  isProcessing = false;
  setFilesLocked(false);
  hideCancelBtn();
  setProgress(100, t('prog_done'));

  document.dispatchEvent(new CustomEvent('pdfree:success', {
    detail: { tool: 'pdf2md', blob, desc, filename, atlasEri }
  }));

  // Real OCR failures (network/model/inference) are swallowed per-formula by
  // pdf2mdCore.js's own fallback — correct for that formula (unchanged image
  // crop), but the user previously had no signal anything went wrong at all.
  // Deliberately NOT shown immediately: app.js's own success handler (just
  // triggered above) fires an auto-download confirmation toast at +400ms for
  // ~3000ms (`download_toast`) that reuses the SAME #toast element — showing
  // this one right away would just get silently clobbered a moment later
  // (confirmed for real via Playwright: a forced-failure run correctly fell
  // back to the image crop, but the warning toast never became visible at
  // all before the download toast overwrote it). Anchored to THIS dispatch
  // point specifically, not to extraction finishing earlier in this
  // function — packaging (zip) time between the two would otherwise let the
  // ordering vary run to run.
  if (_ocrState?.ocrFailures > 0) {
    const failCount = _ocrState.ocrFailures;
    setTimeout(() => {
      showToast(tp(failCount, 'p2m_formula_ocr_fail_one', 'p2m_formula_ocr_fail_many', { n: failCount }), 6000);
    }, 4000);
  }
}

// Word (.docx) -> PDF, entirely client-side — see js/docxToPdfCore.js for
// the real conversion (docx-preview renders into DOM, walked into a
// pdfmake document definition -> real vector PDF, not a rasterized
// image). 60MB cap: generous for a real Word document (even one with
// several embedded images) while still guarding against something
// absurd hanging docx-preview's DOM rendering in the browser tab.
// Word→PDF / Quick Edit losses the PDF still ships with — one toast, so the
// second warning can't overwrite the first: text in scripts the bundled font
// lacks, and pictures in a format neither pdfmake nor the browser can embed
// (TIFF in Chrome, WMF/EMF — docxToPdfCore.js _imgToDataUrl).
function _warnDocxToPdfLosses(hasUnsupportedScript, skippedImages) {
  const warnings = [];
  if (hasUnsupportedScript) warnings.push(t('warn_docx2pdf_unsupported_script'));
  if (skippedImages) warnings.push(t('warn_docx2pdf_skipped_images'));
  if (warnings.length) showToast(warnings.join(' '), 8000);
}

async function _runDocx2Pdf(filesSnapshot, _extraParams) {
  const file = filesSnapshot[0];
  if (!_checkSize(file, maxFileMb('docx2pdf'))) { _abortUI(); return; }

  setProgress(5, 'Reading document…');

  let blob, hasUnsupportedScript, skippedImages;
  try {
    ({ blob, hasUnsupportedScript, skippedImages } = await docxToPdf(file, {
      isCancelled: () => !isProcessing,
      onProgress:  (pct) => setProgress(pct, pct < 60 ? 'Reading document…' : 'Building PDF…'),
    }));
  } catch (err) {
    isProcessing = false; setFilesLocked(false); hideCancelBtn();
    if (err.message === 'cancelled') return; // isCancelled() bail — not a real error, no toast
    // docxToPdfCore.js's own two sentinels (see _rejectIfOleCfbf /
    // renderAsync's catch there) — already-classified, friendly-translated
    // messages, same pattern as unlock's 'wrong_password' below.
    // A file this tool can't take at all: off the list too, so a second press
    // can't repeat the same error (13 presses on one file, 2026-11-14).
    const known = { DOCX_ENCRYPTED: ['err_docx_encrypted', 'docx_encrypted'],
      DOCX_LEGACY_DOC: ['err_docx_legacy_doc', 'docx_legacy_doc'],
      DOCX_LEGACY_OR_ENCRYPTED: ['err_docx_legacy_or_encrypted', 'docx_legacy_or_encrypted'] }[err.message];
    if (known) {
      _handleError('docx2pdf', t(known[0]), known[1]);
      const i = selectedFiles.indexOf(file);
      if (i !== -1) removeFile(i);
      return;
    }
    if (err.message === 'DOCX_PARSE_FAILED') {
      _handleError('docx2pdf', t('err_docx_parse_failed'), 'docx_parse_failed'); return;
    }
    _handleError('docx2pdf', err.message); return;
  }

  if (!isProcessing) return;

  const filename = file.name.replace(/\.docx$/i, '.pdf');
  const desc = fmtSize(blob.size);

  isProcessing = false;
  setFilesLocked(false);
  hideCancelBtn();
  setProgress(100, t('prog_done'));

  // Real bug found via document-skeleton/stress testing (2026-09-24):
  // pdfmake's bundled Roboto font has no CJK/Arabic/Hebrew/Thai/emoji
  // glyph coverage — that content silently renders as .notdef (tofu boxes,
  // and NUL bytes on any later text-extraction) while this tool reports
  // success regardless. A real fix needs a bundled fallback font (a
  // deliberate bundle-size decision for daylight review, not this fix) —
  // in the meantime, warn rather than let the user discover a silently
  // corrupted PDF later. Non-blocking: the PDF still downloads (partial
  // content is still better than none for any OTHER script it contains).
  _warnDocxToPdfLosses(hasUnsupportedScript, skippedImages);

  document.dispatchEvent(new CustomEvent('pdfree:success', {
    detail: { tool: 'docx2pdf', blob, desc, filename }
  }));
}

// ── Quick Edit PDF ────────────────────────────────────────────────
// Unlike every other tool, the HEAVY work (pdf2word extraction + render)
// already ran at file-select/Open-Editor time, inside js/quickEditUI.js's
// own modal flow — entirely outside doProcess()'s isProcessing state
// machine (same shape formFields/fill already use: interactive setup
// before #mergeBtn, not triggered by it). #mergeBtn's click only runs this
// cheap tail: walk the (possibly user-edited) DOM into pdfmake content,
// then build the final PDF blob. getQuickEditParams() passes the live
// container element straight through extraParams — safe specifically
// because this tool runs entirely main-thread, no postMessage/structured-
// clone boundary to survive.
async function _runQuickEdit(filesSnapshot, { editedContainer, pageEdit } = {}) {
  const file = filesSnapshot[0];
  if (pageEdit) { await _runQuickEditInPlace(file, pageEdit); return; }
  if (!editedContainer) {
    isProcessing = false; setFilesLocked(false); hideCancelBtn();
    _handleError('quickEdit', 'Open the editor first.');
    return;
  }

  setProgress(70, 'Building PDF…');

  let blob, hasUnsupportedScript, skippedImages;
  try {
    const parsed = await walkDomToPdfContent(editedContainer, { isCancelled: () => !isProcessing });
    if (!isProcessing) return;
    ({ hasUnsupportedScript, skippedImages } = parsed);
    blob = await pdfContentToBlob(parsed, {
      isCancelled: () => !isProcessing,
      onProgress:  pct => setProgress(70 + Math.round(pct * 0.3), 'Building PDF…'),
    });
  } catch (err) {
    isProcessing = false; setFilesLocked(false); hideCancelBtn();
    if (err.message === 'cancelled') return;
    _handleError('quickEdit', err.message);
    return;
  }

  if (!isProcessing) return;

  const filename = file.name.replace(/\.pdf$/i, '-edited.pdf');
  const desc = fmtSize(blob.size);

  isProcessing = false;
  setFilesLocked(false);
  hideCancelBtn();
  setProgress(100, t('prog_done'));

  // Real bug found via overnight round-2 stress testing: this call site
  // re-walks the SAME edited DOM word-to-pdf's own docxToPdf() wrapper
  // walks, and hits the exact same pdfmake font-coverage gap (bug #4,
  // fixed earlier tonight) -- but this call site builds the PDF directly
  // via walkDomToPdfContent()/pdfContentToBlob() rather than through
  // docxToPdf(), so the hasUnsupportedScript flag never reached a toast
  // here. Confirmed empirically: a document with intact RTL/CJK text gets
  // ALL of that text silently wiped to NUL bytes on Save -- even
  // paragraphs the user never clicked -- with zero warning. Same
  // mitigation as word-to-pdf: warn, still ship the PDF (edits + every
  // other run still round-trip correctly).
  _warnDocxToPdfLosses(hasUnsupportedScript, skippedImages);

  document.dispatchEvent(new CustomEvent('pdfree:success', {
    detail: { tool: 'quickEdit', blob, desc, filename }
  }));
}

// In place (quickEditPage.js): the edited lines' glyphs removed by MuPDF, the new
// text drawn where they were, every changed page read back before the file is
// given (quickEditOriginal.js) — the rest of the PDF is the original's.
async function _runQuickEditInPlace(file, { original, edits }) {
  const done = () => { isProcessing = false; setFilesLocked(false); hideCancelBtn(); };
  if (!edits.length) {
    done();
    _handleError('quickEdit', t('quickedit_no_edits'), 'no_edits');
    return;
  }
  let blob;
  // A line the engine refuses (one it can't match, a text too long for it) —
  // or the page, when the check after the save fails there — is left as it
  // was and the rest is saved:
  // one odd line must not undo a Replace all over hundreds of pages. The
  // pages left alone are named; with nothing left to change, the refusal is
  // the error, as before.
  let remaining = edits;
  const skipped = [];
  try {
    const engine = await import('./quickEditOriginal.js');
    for (;;) {
      setProgress(30, t('quickedit_replacing'));
      try {
        const prepared = await engine.prepareOriginalCopy(original, remaining.map(e => e.line));
        if (!isProcessing) return;
        setProgress(60, t('quickedit_checking_pages'));
        const planned = await engine.planOriginalCopies(prepared,
          [{ recipientIndex: null, changes: remaining.map(({ line, text }) => ({ line, text, parts: null, appearance: null })) }],
          true, () => !isProcessing);
        if (!isProcessing || !planned) return;
        blob = await engine.writeOriginalCopy(prepared, planned[0]);
        // the original font kept for every edited line, for some, or for none
        // (a zh user asked for the original font, 2026-12-23): counted, never the text
        const runs = planned[0].flatMap(change => change.runs);
        const kept = runs.filter(run => run.own).length;
        trackToolNotice('quickEdit', kept === runs.length ? 'font_original' : kept ? 'font_partly_original' : 'font_substitute');
        break;
      } catch (err) {
        const rest = err.line ? remaining.filter(e => e.line !== err.line)
          : err.page ? remaining.filter(e => e.line.page + 1 !== err.page) : remaining;
        if (!isProcessing || rest.length === remaining.length || !rest.length) throw err;
        skipped.push(err.page);
        remaining = rest;
      }
    }
  } catch (err) {
    done();
    _handleError('quickEdit', err.message, 'inplace_failed');
    return;
  }
  if (!isProcessing) return;
  done();
  setProgress(100, t('prog_done'));
  document.dispatchEvent(new CustomEvent('pdfree:success', {
    detail: { tool: 'quickEdit', blob, desc: fmtSize(blob.size), filename: file.name.replace(/\.pdf$/i, '-edited.pdf') },
  }));
  if (skipped.length) showToast(t('quickedit_pages_left', { pages: [...new Set(skipped)].sort((x, y) => x - y).join(', ') }), 8000);
}

// pdf2md's extraction/render core (_detectPageImages/_p2mdExtractImageBlob/
// _p2mdExtractText/_p2mdRender) moved to js/pdf2mdCore.js — browser-
// independent, reused by packages/pdf2md-core/ (standalone npm package).
// _runPdf2Md below is the thin browser orchestration wrapper that calls it.

// ── Unlock PDF ───────────────────────────────────────────────────
// Reuses the same QPDF WASM pipeline decryptPdf.js already runs silently
// (empty password) for every uploaded PDF — decryptWithPassword() ends up
// being the identical call with a user-supplied password. No new WASM
// module, no new dependency, no worker.js changes.

async function _runUnlock(filesSnapshot, { password } = {}) {
  const file = filesSnapshot[0];
  if (!_checkSize(file, maxFileMb('unlock'))) { _abortUI(); return; }

  setProgress(20, 'Checking password…');

  let decrypted;
  try {
    if (file._decryptedBuffer) {
      // Already unlocked earlier (silent owner-only preflight in files.js,
      // or a prior Unlock run on this same file) — reuse it instead of a
      // redundant WASM round-trip.
      decrypted = new Uint8Array(file._decryptedBuffer.slice(0));
    } else {
      const bytes = new Uint8Array(await _readSelected(file));
      decrypted = await decryptWithPassword(bytes, password ?? '');
    }
  } catch (err) {
    isProcessing = false; setFilesLocked(false); hideCancelBtn();
    // out of memory (decryptPdf.js) — not a wrong password
    if (err.message === 'QPDF_OUT_OF_MEMORY') { _handleError('unlock', t('err_restrictions_unremovable'), 'qpdf_out_of_memory'); return; }
    // qpdf failed for another reason — not the password's fault (C33)
    if (err.message === 'QPDF_FAILED') { _handleError('unlock', t('err_unlock_failed'), 'qpdf_failed'); return; }
    _handleError('unlock', err.message); return;
  }

  if (!decrypted) {
    isProcessing = false; setFilesLocked(false); hideCancelBtn();
    _handleError('unlock', t('err_unlock_wrong_password'), 'wrong_password');
    return;
  }

  if (!isProcessing) return;

  setProgress(95, 'Finalising…');

  // Cache onto the file object so switching to another tool (Compress,
  // Merge, OCR…) on this same file doesn't prompt for the password again.
  file._decryptedBuffer = decrypted.buffer;
  if (file._pdfMeta) file._pdfMeta.isEncrypted = false;

  const blob     = new Blob([decrypted], { type: 'application/pdf' });
  const baseName = file.name.replace(/\.pdf$/i, '');
  const filename = `${baseName}-unlocked.pdf`;
  const desc     = t('desc_unlock', { size: fmtSize(blob.size) });

  isProcessing = false;
  setFilesLocked(false);
  hideCancelBtn();
  setProgress(100, t('prog_done'));

  document.dispatchEvent(new CustomEvent('pdfree:success', {
    detail: { tool: 'unlock', blob, desc, filename }
  }));
}

// _visualRTLToLogical/_splitCrossColumnLines moved to textLayoutUtils.js
// (shared with pdf2md's core, js/pdf2mdCore.js).

// _p2wBuildPageData moved to js/pdf2readCore.js (imported above) so it can
// be reused outside the browser tool (packages/pdf2read-core/) without
// pulling in this file's own Worker orchestration / DOM progress+cancel UI —
// same reasoning as js/pdf2mdCore.js's own extraction. Text extraction: uses
// PDF.js getTextContent → builds docx paragraphs. Pass 1 (in pdf2readCore.js)
// parses the PDF into per-page line/text data (the expensive part — pdf.js
// getTextContent() + border-grid detection for every page). Returns data
// consumed by _p2wBuildParagraphs() below, which can be re-run cheaply on
// the same pageData without repeating this parse — see _runPdf2Word()'s
// ERI-scored table retry.

// Pass 2: builds Word paragraphs/tables from pageData already extracted by
// _p2wBuildPageData() — no PDF re-parsing, safe to call twice.
// useTables:false skips text-detected AND border-grid tables entirely (all
// their lines flow through the normal paragraph path instead) — used as the
// conservative fallback when the first attempt's tables look mis-detected.
export async function _p2wBuildParagraphs(pdfDoc, pageData, median, repeatTextSet, cs, { useTables = true, repeatPatternSet = new Set(), preserveNumericFields = false, isCancelled = () => !isProcessing, onProgress = setProgress } = {}) {
  // window.__pdfreeDocxBuilder — see the namespace-collision comment on
  // _buildPdf2WordDocxBlob's own window.__pdfreeDocxBuilder read, above.
  const { Paragraph, TextRun, HeadingLevel,
          Table, TableRow, TableCell, WidthType, ImageRun } = window.__pdfreeDocxBuilder;
  const _repeatTextSet    = repeatTextSet;
  let _numberedHeads = new Set();   // this page's numbered section headings (set per page below)
  const headingBase = new WeakMap();
  const h3Threshold = line => Math.min((headingBase.get(line) ?? median) * 1.3, median * 1.7);
  const _repeatPatternSet = repeatPatternSet;
  const _cs = { ...cs, totalTables: 0, totalGapVisuals: 0, totalInlineVisuals: 0 };
  // tables are parts until the end, where a table run over a page joins (_p2wJoinTableParts)
  const _pageBreaks = new Set(), _spacers = new Set();
  const _tablePart = part => ({ __tablePart: true, ...part });
  const _tableSpacer = () => { const p = new Paragraph({ children: [], spacing: { after: 120 } }); _spacers.add(p); return p; };
  // isCancelled defaults to reading the module-level isProcessing flag —
  // zero behavior change for every existing caller (_runPdf2Word's own
  // table-retry call, tests/pdf2wordParagraphs.test.js). Made injectable
  // specifically for _buildPdf2WordDocxBlob's callers that run OUTSIDE the
  // normal doProcess()/isProcessing UI lifecycle (Quick Edit PDF builds its
  // DOCX at file-select time, before #mergeBtn's click ever sets
  // isProcessing=true) — without this, every one of this function's 5
  // isProcessing checks below silently broke on the very first iteration,
  // producing a real, hard-to-diagnose EMPTY document with zero paragraphs
  // and no error at all (found via direct pageData/paragraph-count
  // instrumentation while debugging Quick Edit's Stage 2 preview).
  //
  // onProgress: same story, found one stage later (Stage 5). Defaults to
  // the shared, sitewide setProgress() — zero behavior change for
  // _runPdf2Word. Made injectable because the two setProgress() calls
  // below (page-building, and visual-gap capturing on documents with
  // embedded diagrams) were writing DIRECTLY to the shared #progressBar/
  // #progressLabel DOM elements regardless of caller — Quick Edit's own
  // file-select-time build (which never touches that shared UI, and
  // deliberately shows progress inside its OWN options panel instead) got
  // a stray, unexplained progress bar/label flashing on-screen on any
  // document with visual gaps, confirmed via a real screenshot showing
  // "Capturing visuals on page 1/1…" stuck at the bottom of Quick Edit's
  // page with no processing actually running from the user's perspective.

  // Adaptive gap factor: linearly interpolates from 1.6 (small fonts / dense technical
  // PDFs) to 2.5 (large fonts / presentations) over the 8–14pt range.
  // Smaller factor → more sensitive gap detection for tight-spaced documents;
  // larger factor → avoids false positives on double-spaced or large-font layouts.
  const _GAP_FACTOR = (() => {
    const t = Math.min(1, Math.max(0, (median - 8) / (14 - 8)));
    return 1.6 + t * (2.5 - 1.6);
  })();
  const _MIN_GAP_PT = 20;    // minimum gap in PDF points (~0.28 inch); was 30 but
                              // CamScanner math PDFs have diagrams with tighter gaps

  // Within a line, a gap between two items stands for a space when it is wider
  // than 0.2 em — 0.1 em for Devanagari (Hindi) and the Arabic fonts Word uses
  // (Lotus, Traditional Arabic: a word gap of 0.1–0.2 em was a space at 128
  // seams of 111 real Arabic and Persian documents and inside a word at 1,
  // 2026-10-17 — glued "الطربيبسنده" for "الطربي بسنده"). Not at letter spacing
  // (markLetterSpacing marks the glyph after such a gap). Right-to-left lines
  // too, measured either way (logical order runs right to left, a Latin name
  // inside it left to right): a Persian newsletter's words, one item each and
  // no space items, came out glued (corpus 0828977).
  const _gapIsSpace = (ln, prev, item, text0) => {
    if (!prev || item.joinsPrev || prev.str.endsWith(' ') || text0.startsWith(' ')) return false;
    const prevW = (prev.width > 0) ? prev.width : prev.fontSize * prev.str.length * 0.5;
    const itemW = (item.width > 0) ? item.width : item.fontSize * text0.length * 0.5;
    const gap   = ln.rtl
      ? Math.max(prev.x - (item.x + itemW), item.x - (prev.x + prevW))
      : item.x - (prev.x + prevW);
    const thr   = (_isDevanagari(prev.str) || _isDevanagari(text0) || (_ARABIC_END_RE.test(prev.str) && _ARABIC_START_RE.test(text0)))
      ? item.fontSize * 0.1 : item.fontSize * 0.2;
    return gap > thr;
  };

  // Builds a single-line Paragraph for a detected bullet/numbered list item,
  // marker stripped so Word's own bullet/numbering supplies it instead of
  // duplicating it as literal text. Flattens the line to one TextRun (bold
  // only when every item on the line is bold, matching _isBoldHeadingLine's
  // convention) rather than tracking per-item runs — list items are
  // overwhelmingly plain single-style text, and the string surgery needed to
  // strip a marker that may span or sit inside an item boundary makes
  // per-item run preservation not worth the complexity here.
  const _buildListParagraph = (ln, markerRe, listProps) => {
    // joined as a paragraph's line is (_gapIsSpace): the items alone ran
    // "Distribution CentersLEED-Certified…" where an item met a caption (7759542)
    const rawText = ln.items.map((item, idx) => {
      if (item.lsSkip) return '';
      const t = spacedText(item);
      return _gapIsSpace(ln, ln.items[idx - 1], item, t) ? ' ' + t : t;
    }).join('');
    const text = rawText.replace(markerRe, '').trim();
    if (!text) return null;
    const bold   = ln.items.every(i => i.bold);
    const italic = ln.items.every(i => i.italic);
    const size   = Math.max(16, Math.round(Math.max(...ln.items.map(i => i.fontSize)) * 2));
    return new Paragraph({
      ...listProps,
      ..._rtlPara(text),
      children: [new TextRun({ text, bold, italics: italic, size, ..._rtlRun(text) })],
      spacing: { after: 80 },
    });
  };

  const paragraphs  = [];
  const _paraBuffer = [];   // accumulates lines that should be merged into one Paragraph
  let _edgeItems = new Set();   // the current page's edge lines' items (_p2wEdgeLines)
  // Word numbers a list itself, counting from 1: a numbered line becomes a
  // list item only where Word shows the source's own number — a "1." starts a
  // list of its own (a fresh instance), the next number continues it; any
  // other keeps its number as text. One list for the whole document showed a
  // form's fields "10.", "12.", "16." as "3.", "5.", "7." (1674614).
  let _numInstance = -1, _numNext = 0;

  // Same-size-but-bold section headings are common in formal/legal PDFs —
  // found on a real 19-page contract where every heading (including the
  // document title) used the EXACT same point size as body text, only
  // distinguished by bold. The font-size-ratio check below never fires
  // there, silently merging headings into the preceding paragraph. Checking
  // the WHOLE line (not just some items) matters: inline emphasis like
  // "«Инвестиционный посредник»" is bold only within a longer non-bold
  // sentence, not a heading — a partial-line bold run must not qualify.
  const _isBoldHeadingLine = (items) => {
    if (!items.every(i => i.bold)) return false;
    const text = items.map(i => i.str).join('');
    if (MONEY_TOKEN_RE.test(text)) return false; // tabular/financial data, not a real heading
    const len = text.replace(/\s+/g, '').length;
    return len > 3 && len <= 100;
  };

  // Flushes the buffered lines as a single Paragraph, then clears the buffer.
  // Called before tables, grids, and at end of each page's event loop.
  const _flushPara = (taggedLevel = 0) => {
    if (!_paraBuffer.length) return;

    // Suppress repeated watermark / header / footer lines (e.g. "CamScanner").
    // Normalise with _normWatermark so that "CamScannerCamScanner" and "cs]"
    // variants also match the canonical form stored in _repeatTextSet.
    // A repeated line leaves the body at the page's edge only, for the Word
    // header or footer (_p2wEdgeLines); a scanner's stamp wherever it is.
    if (_paraBuffer.length === 1) {
      const ln = _paraBuffer[0];
      const t = _normWatermark(ln.items.map(i => i.str).join('').trim());
      if (t === '' || (_repeatTextSet.has(t) && (t === 'CamScanner' || ln.items.some(it => _edgeItems.has(it))))) {
        _paraBuffer.length = 0; return;
      }
    }

    const allText = _paraBuffer.flatMap(ln => ln.items).map(i => i.str).join('');
    const maxSize = Math.max(..._paraBuffer.flatMap(ln => ln.items.map(i => i.fontSize)));
    const hasRtl  = _paraBuffer.some(ln => ln.rtl);

    let heading = taggedLevel ? HeadingLevel[`HEADING_${taggedLevel}`] : undefined;
    // Only promote to heading if the total text is long enough to be a real
    // heading. CamScanner OCR noise ("EE", "cs]") sometimes carries a large
    // fontSize on a 1–3 character fragment — that should stay as body text.
    const allTextTrimmed = allText.replace(/\s+/g, '');
    if (!heading && allTextTrimmed.length > 3) {
      if      (maxSize >= median * 2.2) heading = HeadingLevel.HEADING_1;
      else if (maxSize >= median * 1.7) heading = HeadingLevel.HEADING_2;
      else if (maxSize >= h3Threshold(_paraBuffer[0])) heading = HeadingLevel.HEADING_3;
      // a numbered section heading only a little larger (isNumberedSectionLine)
      else if (_paraBuffer.length === 1 && _numberedHeads.has(_paraBuffer[0])) heading = HeadingLevel.HEADING_3;
      else if (allTextTrimmed.length <= 100 && _paraBuffer.every(ln => _isBoldHeadingLine(ln.items))) {
        // No font-size jump, but every line is entirely bold — same-size-bold
        // section titles (see _isBoldHeadingLine above). All-caps gets the
        // higher level, matching how these documents actually distinguish
        // top-level sections ("ФОРС-МАЖОР") from sub-labels ("Клиент не вправе:").
        const letters    = allText.replace(/[^\p{L}]/gu, '');
        const isAllCaps  = letters.length > 0 && letters === letters.toUpperCase() && letters !== letters.toLowerCase();
        heading = isAllCaps ? HeadingLevel.HEADING_1 : HeadingLevel.HEADING_2;
      }
    }

    const runs = [];
    for (let li = 0; li < _paraBuffer.length; li++) {
      const ln = _paraBuffer[li];
      for (let idx = 0; idx < ln.items.length; idx++) {
        const item = ln.items[idx];
        const prev = ln.items[idx - 1];
        if (item.lsSkip) continue;   // a space inside letter spacing (markLetterSpacing)

        const text0 = spacedText(item);
        let text = text0;

        if (idx === 0 && li > 0) {
          // First item of a continuation line: insert space at the boundary if neither
          // side already has one (fixes word merging across RTL and LTR line wraps).
          const prevLn  = _paraBuffer[li - 1];
          const lastStr = prevLn.items[prevLn.items.length - 1]?.str ?? '';
          if (!lastStr.endsWith(' ') && !text0.startsWith(' ') && !cjkJoin(lastStr, text0)) {
            text = ' ' + text;
          }
        } else if (_gapIsSpace(ln, prev, item, text0)) {
          text = ' ' + text;
        }
        runs.push(new TextRun({
          text,
          bold:    item.bold,
          italics: item.italic,
          size:    Math.max(16, Math.round(item.fontSize * 2)),
          ..._rtlRun(text),
        }));
      }
    }

    const hasCjk = _isCjk(allText);
    paragraphs.push(new Paragraph({
      ...(heading !== undefined ? { heading } : {}),
      ...(hasRtl ? { bidirectional: true } : {}),
      children: runs,
      // CJK paragraphs: zero spacing so merged lines don't overflow DOCX pages
      spacing:  { after: hasCjk ? 0 : 80 },
    }));

    _paraBuffer.length = 0;
  };

  // ── Column-aware per-page body ────────────────────────────────────────────
  // Extracted so it can run once per detected column region
  // (js/pdf2wordColumns.js) instead of once per page. Everything below is
  // relative to its own `lines` parameter (lineIdx, consumedLines, etc.),
  // never a page-global index, so calling it multiple times per page — once
  // per column — is safe without any further change to the logic itself.
  // `textItems` intentionally stays the FULL page's items even when
  // processing a single column: _p2wRenderAllVisuals's "subtract known
  // text — what's left is a visual" logic needs to see the WHOLE page's
  // text, or it would misread the OTHER (not-yet-processed-in-this-call)
  // column's text as an inline visual while processing this one.
  // carry: another column follows on this page — a paragraph whose last line
  // doesn't end like one continues at the top of the next column (pdf2md's
  // _emitLines does the same) instead of being cut in two.
  // xRange: the column's horizontal bounds when the page is processed column by
  // column — a gap between this column's lines is cropped only within it.
  async function _processLines(pi, lines, rotatedItems, borderGrids, textItems, pageH, carry = false, xRange = null) {
    onProgress(50 + Math.round((pi / pageData.length) * 40),
               `Building page ${pi + 1}/${pageData.length}…`);

    // Baseline left margin for THIS lines set (whole page, or one column
    // region after a column split) — the most common first-item X. Used
    // below to gate lettered sub-list detection (LETTERED_RE): a line only
    // counts as a lettered list marker when it's indented past this
    // baseline, which is what separates a real sub-item from a false
    // positive like "A. Smith wrote the report." sitting flush with
    // ordinary body text.
    const margins = lineStartMargins(lines); // first-line-indent paragraph breaks
    const lineEdges = localLineEdges(lines, margins); // lines broken by hand (startsAfterHardBreak)
    // Small text in tables can dominate the document median. A region with
    // sustained, plain running text supplies its own baseline for H3.
    const proseSizes = lines.filter(ln => ln.items.map(i => i.str).join('').trim().length >= 60
      && !ln.items.every(i => i.bold) && !ln.items.some(i => i.ocr))
      .map(ln => Math.max(...ln.items.map(i => i.fontSize))).sort((a, b) => a - b);
    const proseSize = proseSizes[Math.floor(proseSizes.length / 2)];
    const bodySize = proseSizes.length >= 6 && proseSize >= median * 1.3 && proseSize < median * 1.7
      && proseSizes.filter(size => Math.abs(size - proseSize) <= 0.5).length >= proseSizes.length * 0.75
      ? proseSize : median;
    if (bodySize !== median) lines.forEach(ln => headingBase.set(ln, bodySize));
    _numberedHeads = numberedSectionHeads(lines, median);
    const pitch = linePitch(lines);          // gap vs this page's/column's own line spacing
    const ocrPitch = ocrLinePitch(lines);
    let pageBaselineX = 0;
    {
      const xFreq = new Map();
      for (const ln of lines) {
        const x = ln.items[0]?.x;
        if (x === undefined) continue;
        const rounded = Math.round(x);
        xFreq.set(rounded, (xFreq.get(rounded) || 0) + 1);
      }
      let bestCount = 0;
      for (const [x, count] of xFreq) {
        if (count > bestCount) { bestCount = count; pageBaselineX = x; }
      }
    }

    // Detect tables on this page (skipped entirely in the conservative retry —
    // useTables:false means every line below falls through to the normal
    // paragraph path instead of becoming a Table).
    // Filtered through looksLikeProseNotData() + looksLikeEnumeratedList()
    // (pdf2wordTables.js): a real 19-page contract had detectTables() emit 3
    // false-positive "tables" that were actually numbered legal clause lists
    // (clause number in column 1, clause prose in column 2 — e.g. "5.11. |
    // а) при биржевых торгах..."), plus one more from two unrelated text
    // blocks (a wrapped address + a label/value signature block) that
    // happened to align by X-coordinate. pdf2md already gates on
    // looksLikeProseNotData for the same reason (no post-build check to
    // catch it downstream there); pdf2word has a post-build ERI retry
    // (_ERI_TABLE_RETRY_THRESHOLD below) but that only rebuilds the WHOLE
    // document tables-free on a bad aggregate score — too blunt to fix
    // individual false positives sitting next to genuinely good tables.
    // Text-detected tables that Y-overlap a border grid are dropped in favor
    // of the grid — border grids carry real merge/span line data
    // (colDividers) that pure X-position clustering can never recover (a
    // merged cell just looks like "an item missing from this column" to
    // detectTables(), indistinguishable from ordinary sparse/optional data).
    // This precedence gap was always latent but only surfaced once
    // detectTables()'s _columnAlignScore stopped over-penalizing legitimately
    // sparse rows (see its own comment) — before that fix, a row genuinely
    // missing a column-grid's merged cell's "item" was ALSO usually rejected
    // outright by the old stricter scoring, so this conflict never fired in
    // practice. Confirmed via tests/pdf2wordParagraphs.test.js's real
    // gridSpan-merge regression test, which failed without this filter.
    // An RTL line's cells as runs, each in its reading order (lineRuns, as in
    // PDF→Excel): item by item, a cell's Latin word ("ورق طباعة A4") was a
    // column of its own and Chromium's glyphs were joined with spaces. Copies:
    // lineRuns rewrites items' text, and a rejected table's lines stay prose.
    const cellRuns = (ln, cuts) => lineRuns(ln.items.map(it => ({ ...it })), cuts);
    const tables = useTables
      ? detectTables(lines.map(ln => (ln.rtl ? { ...ln, items: cellRuns(ln) } : ln)))
          .filter(t => !looksLikeProseNotData(t.rows) && !looksLikeEnumeratedList(t.rows))
          .filter(t => {
            const tMinY = Math.min(lines[t.startIdx].y, lines[t.endIdx].y);
            const tMaxY = Math.max(lines[t.startIdx].y, lines[t.endIdx].y);
            return !borderGrids.some(g => tMinY <= g.y + g.h && g.y <= tMaxY);
          })
      : [];

    // Build set: lineIdx → table object (for O(1) lookup)
    const lineToTable = new Map();
    for (const t of tables) {
      for (let li = t.startIdx; li <= t.endIdx; li++) {
        lineToTable.set(li, t);
      }
    }

    // ── Gap detection: find vertical gaps between text lines that likely contain
    // diagrams, grids, or other vector graphics not captured by text extraction.
    // Sentinel nodes at pageH (top) and 0 (bottom) extend the same gap logic to
    // diagrams at page edges without special-casing — classic sentinel pattern.
    const gapThreshold = Math.max(_MIN_GAP_PT, median * _GAP_FACTOR);
    const visualGaps   = [];
    const gapLines     = [{ y: pageH }, ...lines, { y: 0 }];
    for (let si = 0; si < gapLines.length - 1; si++) {
      const yAbove = gapLines[si].y;
      const yBelow = gapLines[si + 1].y;
      // si maps to original line index as: liA = si-1, liB = si
      // (si=0 is the top sentinel → liA=-1; si=N+1 is bottom → liB=N)
      const liA = si - 1;
      const liB = si;
      if ((liA >= 0 && lineToTable.has(liA)) || (liB < lines.length && lineToTable.has(liB))) continue;
      if (yAbove - yBelow < gapThreshold) continue;
      // Skip if a border grid already covers this gap — it will be rendered as a
      // Word Table by the 'grid' event handler; inserting an ImageRun here too
      // would duplicate the same content in the DOCX output. When useTables is
      // false, grids are never rendered as tables, so this region must be free
      // to become a visual-gap image instead — otherwise it's silently dropped.
      const coveredByGrid = useTables && borderGrids.some(g =>
        (g.y + g.h) <= yAbove + 10 && g.y >= yBelow - 10
      );
      if (!coveredByGrid) visualGaps.push({ yAbove, yBelow, ...(xRange || {}) });
    }
    // Render page once and crop image regions for detected gaps and inline visuals.
    // .catch() degrades gracefully — rest of the document is still produced.
    const gapRunsArr  = [];
    const inlineVisuals = [];
    const placements = await _pagePlacements(pi);
    const imageCrops = _p2wImageCrops(placements, pageData[pi].pageW || 0, pageH, xRange);
    if ((visualGaps.length > 0 || imageCrops.length > 0) && !isCancelled()) {
      onProgress(
        50 + Math.round((pi / pageData.length) * 40),
        `Capturing visuals on page ${pi + 1}/${pageData.length}…`,
      );
      const { gapRuns, inlineRuns } = await _p2wRenderAllVisuals(
        pdfDoc, pi + 1, pageH, visualGaps, textItems,
        borderGrids, median, ImageRun, _pageWideGaps, xRange, placements, imageCrops,
      ).catch(() => ({ gapRuns: [], inlineRuns: [] }));
      gapRunsArr.push(...gapRuns);
      inlineVisuals.push(...inlineRuns);
    }

    // Accumulate confidence stats from Pass 2
    _cs.totalTables        += tables.length;
    _cs.totalGapVisuals    += gapRunsArr.length;
    _cs.totalInlineVisuals += inlineVisuals.length;

    // Match rotated column-header items to tables by Y-range overlap.
    // rotatedHeaders: tableStartIdx → array of column label strings (left-to-right).
    const rotatedHeaders = new Map();
    if (rotatedItems.length > 0) {
      const groups = _p2wGroupRotated(rotatedItems);
      for (const t of tables) {
        const tYBottom = lines[t.endIdx].y;
        const tYTop    = lines[t.startIdx].y;
        const matched  = groups.filter(g => {
          const ys   = g.items.map(i => i.y);
          const gMin = Math.min(...ys);
          const gMax = Math.max(...ys);
          return gMax >= tYBottom - 20 && gMin <= tYTop + 50;
        });
        if (matched.length >= 2) rotatedHeaders.set(t.startIdx, matched.map(g => g.text));
      }
    }

    // ── Build combined event list: text lines + border-detected grids ─────────
    // Text-based detector misses tables whose body rows are completely empty
    // (no text content at all). Border grids fill that gap.

    const events = lines.map((ln, lineIdx) => ({ type: 'line', y: ln.y, lineIdx }));

    // Add border grids that aren't already covered by a text-detected table.
    // Skipped when useTables is false — grid lines instead flow through as
    // ordinary 'line' events (already in `events` above) and become plain
    // paragraphs; the visual-gap logic above picks up their empty regions.
    if (useTables) {
      const textYRanges = tables.map(t => ({
        minY: lines[t.endIdx].y, maxY: lines[t.startIdx].y,
      }));
      // a box around prose, or around one cell's text, stays paragraphs
      for (const grid of borderGrids.filter(g => gridHoldsTable(g, lines.filter(ln => lineInGrid(ln, g))))) {
        const covered = textYRanges.some(r =>
          (grid.y + grid.h) >= r.minY - 20 && grid.y <= r.maxY + 20
        );
        if (!covered) events.push({ type: 'grid', y: grid.y + grid.h, grid });
      }
    }

    // Add visual region events for detected diagram/graphic gaps.
    // Event Y = yAbove - 0.1: fires just after the text line above the gap
    // (or at pageH - 0.1 for top-of-page sentinel gaps).
    for (const { yAbove, imgRun } of gapRunsArr) {
      events.push({ type: 'visual-region', y: yAbove - 0.1, imgRun });
    }
    // Add inline visual events (render-and-subtract regions — catches raster
    // XObjects AND vector charts not separated by large enough gaps)
    for (const { pdfY, imgRun } of inlineVisuals) {
      events.push({ type: 'visual-region', y: pdfY, imgRun });
    }

    // Sort by Y descending (top of page first).
    // At equal Y, grid events come before line events so header lines are
    // consumed before being emitted as standalone paragraphs.
    events.sort((a, b) => {
      if (b.y !== a.y) return b.y - a.y;
      if (a.type === 'grid' && b.type !== 'grid') return -1;
      if (b.type === 'grid' && a.type !== 'grid') return  1;
      return 0;
    });

    const consumedLines = new Set();

    for (const event of events) {
      if (isCancelled()) break;

      if (event.type === 'line') {
        const { lineIdx } = event;
        if (consumedLines.has(lineIdx)) continue;

        const tbl = lineToTable.get(lineIdx);

        if (tbl && lineIdx === tbl.startIdx) {
          _flushPara();   // emit any buffered paragraph before the table
          // ── Emit rotated column headers (if any) above the table ──────────
          const hdrTexts = rotatedHeaders.get(tbl.startIdx);
          if (hdrTexts) {
            paragraphs.push(new Paragraph({
              ..._rtlPara(hdrTexts.join('')),
              children: hdrTexts.flatMap((txt, i) => [
                ...(i > 0 ? [new TextRun({ text: ' │ ', color: 'AAAAAA' })] : []),
                new TextRun({ text: txt, bold: true, ..._rtlRun(txt) }),
              ]),
              spacing: { before: 60, after: 40 },
            }));
          }

          // ── Emit docx Table ───────────────────────────────────────────────
          const rtlTable = _isRtlTable(tbl.rows);
          paragraphs.push(_tablePart({
            kind: 'text', rtl: rtlTable, cols: tbl.colCenters, cells: tbl.rows,
            rows: tbl.rows.map(row =>
              new TableRow({
                children: (rtlTable ? [...row].reverse() : row).map(cellText =>
                  new TableCell({
                    children: [new Paragraph({
                      ..._rtlPara(cellText || ''),
                      children: [new TextRun({ text: cellText || '', ..._rtlRun(cellText || '') })],
                      spacing: { after: 0 },
                    })],
                  })
                ),
              })
            ),
          }));
          paragraphs.push(_tableSpacer());

          // Mark all lines in this table consumed
          for (let li2 = tbl.startIdx; li2 <= tbl.endIdx; li2++) consumedLines.add(li2);

        } else if (tbl) {
          consumedLines.add(lineIdx); // inner table line — already handled

        } else {
          // ── Buffer this line; flush when a paragraph break is detected ─────
          // A paragraph break occurs when:
          //   • the Y gap is larger than 2.0 × the previous line's font size
          //     (handles 1.5× line-spaced PDFs where gap ≈ 1.5×fontSize;
          //      was 1.5× which caused word-wrapped Cyrillic lines to not merge)
          //   • either the buffered or incoming line is a heading (large font)
          //     — headings must never merge with adjacent body lines
          const ln      = lines[lineIdx];

          // Skip embedded page numbers: a line in the bottom region of the page
          // (last 3 lines) that contains only a pure integer. Checking only the
          // very last line missed cases where the CamScanner watermark line is
          // below the page number, making the number the second-to-last line.
          // Quick Edit must keep standalone numeric fields (e.g. contract placeholders).
          if (!preserveNumericFields && lineIdx >= lines.length - 3 && ln.items.length === 1 && !lineToTable.has(lineIdx)) {
            const t = ln.items[0].str.trim();
            if (/^\d+$/.test(t)) continue;
          }

          // Skip variable page-number footers/headers ("Page 1 of 4", "1/4",
          // "- 4 -", ...): near the top or bottom of the page (first/last 3
          // lines, same edge proxy as the bare-integer check above) AND
          // already confirmed to recur across most pages once its own digits
          // are normalized away (_repeatPatternSet, built in
          // _p2wBuildPageData — see that block's own comment for why the
          // recurrence check keeps this safe for a genuinely one-off body
          // line that happens to contain a number).
          if ((lineIdx < 3 || lineIdx >= lines.length - 3) && !lineToTable.has(lineIdx)) {
            const raw = ln.items.map(i => i.str).join('').trim();
            if (_repeatPatternSet.has(_normDigits(_normWatermark(raw)))) continue;
          }

          const taggedLevel = taggedHeadingLevel(ln.items);
          if (taggedLevel) {
            _flushPara();
            _paraBuffer.push(ln);
            _flushPara(taggedLevel);
            continue;
          }

          const maxFont = Math.max(...ln.items.map(i => i.fontSize));
          const isHead  = maxFont >= h3Threshold(ln) || _isBoldHeadingLine(ln.items) || _numberedHeads.has(ln);

          // List items never merge into the surrounding paragraph, and get
          // real Word list formatting (native bullet, or auto-numbering for
          // flat "1./2./3." markers) instead of the marker surviving as
          // literal text — same "never merge" treatment headings already get.
          //
          // Exception: a numbered line that ALSO reads as a heading (bold or
          // a real font-size jump — same isHead signal used just above/below)
          // is kept as a heading instead, "1. " prefix and all, so it falls
          // through to the normal buffering path below. A numbered SECTION
          // TITLE ("1. Scope of Work") should stay a heading; a numbered
          // ITEM in body text ("1. Bring photo ID") should still become a
          // real Word list. Bullets are left alone — a bulleted heading is
          // not a real-world pattern worth the extra branch.
          const lnRawText     = ln.items.map(i => i.str).join('').trim();
          const bulletMatch   = BULLET_RE.test(lnRawText);
          const numberedMatch = !bulletMatch && NUMBERED_RE.test(lnRawText);
          // Lettered sub-item ("a.", "b)") — only when ALSO indented past
          // this region's baseline left margin (pageBaselineX above). See
          // LETTERED_RE's own comment (textLayoutUtils.js) for why the
          // indent requirement is what makes this safe to detect at all.
          const letteredMatch = !bulletMatch && !numberedMatch && LETTERED_RE.test(lnRawText) &&
            (ln.items[0]?.x ?? 0) > pageBaselineX + 10;
          if (bulletMatch || letteredMatch || (numberedMatch && !isHead)) {
            _flushPara();
            if (numberedMatch) {
              const n = parseInt(lnRawText, 10);
              if (n === 1) { _numInstance++; _numNext = 2; }
              else if (_numInstance >= 0 && n === _numNext) _numNext++;
              else { _paraBuffer.push(ln); _flushPara(); continue; }
            }
            const p = bulletMatch
              ? _buildListParagraph(ln, BULLET_RE, { bullet: { level: 0 } })
              : letteredMatch
              ? _buildListParagraph(ln, LETTERED_RE, { bullet: { level: 0 } })
              : _buildListParagraph(ln, NUMBERED_RE, { numbering: { reference: _P2W_NUMBERED_LIST_REF, level: 0, instance: _numInstance } });
            if (p) paragraphs.push(p);
            continue;
          }

          if (_paraBuffer.length > 0) {
            const lastLn      = _paraBuffer[_paraBuffer.length - 1];
            const lastMaxFont = Math.max(...lastLn.items.map(i => i.fontSize));
            const gap         = lastLn.y - ln.y;
            const lastIsHead  = lastMaxFont >= h3Threshold(lastLn) || _isBoldHeadingLine(lastLn.items);

            // CJK PDFs often use 2.0×–2.5× line spacing, so a fixed 2.0× threshold
            // incorrectly splits word-wrapped lines into separate paragraphs.
            // Use a looser threshold when the previous CJK line does NOT end with
            // sentence-ending punctuation (indicating word wrap, not a paragraph break).
            // If it DOES end with 。！？ it's likely the last line of a paragraph → keep 2.0×.
            const lastText       = lastLn.items.map(i => i.str).join('');
            const lastIsCjk      = _isCjk(lastText);
            const lastEndsSent   = /[。！？…]$/.test(lastText.trimEnd());
            // RTL used a tighter 1.3× (assumed 1.0–1.2× line spacing) — real Arabic/
            // Hebrew/Persian sits at ~1.3–1.8×, so every wrapped line became its own
            // Word paragraph: ground truth 2026-10-01, paragraph-break precision
            // 44–47% at 1.3×; same fix as pdf2md (bb600487).
            const mergeThreshold = (lastIsCjk && !lastEndsSent)
              ? lastMaxFont * 3.5   // CJK continuation line — absorb generous leading
              : lastMaxFont * 2.0;  // conservative merge
            // An OCR'd line's font size is a guess from its box height, off by
            // ±30% with the typeface (11pt Amiri boxes 1.6 em, Vazirmatn 1.2 em):
            // against 2 em, every wrapped line broke or no paragraph did. The
            // page's own line pitch decides there (see ocrLinePitch).
            // Text set at double spacing (a manuscript, a thesis: 2.3 em between
            // lines) broke at every line against 2 em — 11 of 100 documents read
            // one line per paragraph (round-trip corpus, 2026-12-03). After a line
            // that runs to the end margin (wrapped, not ended by its author) the
            // gap must also exceed 1.3× the page's own line pitch (its lower
            // quartile, as for OCR: half the gaps of short paragraphs are paragraph
            // gaps). After a short line — a form's "Name: …", a reference's last
            // line — the 2 em rule stands. At single spacing nothing changes.
            // Text aligned left has no end margin to run to: there a line whose
            // next first word would not have fitted counts as wrapped too
            // (wrapsBeforeNextWord — 37 paragraphs for 8 before, 2026-12-22) —
            // against the page's column edge, not a local one (form lines of one
            // length, "Sore throat: presence-1 or absence-0", share an end and ran
            // together), not after a sentence's end (a reference, a quote), and only
            // into a line that goes on in lower case: a block of such lines alone
            // has its own longest line for an edge, and each next "Respiratory
            // distress: …" would not have fitted after the one before.
            const localEdge = lineEdges.get(lastLn);
            // A narrower text block can wrap well before the page's main edge.
            // Use its own edge only when spacing and text both indicate a continuation.
            const followsLocalWrap = localEdge !== undefined && ocrPitch !== undefined
              && gap <= ocrPitch * 1.08 && Math.abs(maxFont - lastMaxFont) <= 0.5
              && /^\p{Ll}/u.test(lnRawText) && !endsSentence(lastText)
              && lineRunsToEdge(lastLn, margins, localEdge);
            const breakGap = ocrPitch !== undefined && lastLn.items.some(i => i.ocr)
              ? ocrPitch * 1.3
              : lineRunsToEdge(lastLn, margins) || followsLocalWrap || (wrapsBeforeNextWord(lastLn, ln, margins) && !endsSentence(lastText) && /^\p{Ll}/u.test(lnRawText))
                ? Math.max(mergeThreshold, (ocrPitch ?? 0) * 1.3) : mergeThreshold;

            // a heading too long for its column wraps: its lines stay one heading
            const wrapsHeading = isHead && lastIsHead && continuesWrappedHeading(lastLn, ln, margins);
            // Keep sentence boundaries in regions where the document-wide
            // font threshold would have split the text (e.g. references).
            const startsNewSentence = lastMaxFont >= median * 1.3 && headingBase.has(lastLn)
              && endsSentence(lastText) && /^\p{Lu}/u.test(lnRawText);
            if (!wrapsHeading && (isHead || lastIsHead || startsNewSentence || gap > breakGap || startsIndentedParagraph(lastLn, ln, margins)
                || startsSpacedParagraph(lastLn, ln, pitch, margins) || startsAfterHardBreak(lastLn, ln, margins, lineEdges.get(lastLn)) || isContentsEntry(lastLn) || isContentsEntry(ln))) _flushPara();
          }
          _paraBuffer.push(ln);
        }

      } else if (event.type === 'visual-region') {
        // ── Visual region: diagram/graphic captured from canvas crop ──────────
        _flushPara();
        paragraphs.push(new Paragraph({
          children: [event.imgRun],
          spacing:  { before: 60, after: 60 },
        }));

      } else {
        // ── 'grid' event: border-detected table ────────────────────────────────
        // Originally only ever fed empty template forms (blank rows, header
        // text only), hence "hdrLines" below. Since detectTableGrids() can now
        // also find merged-cell tables that carry real body text (see
        // pdf2wordBorders.js), this same path may receive dozens of populated
        // lines — only the FIRST is a genuine header, the rest are data rows
        // and must not all render bold.
        _flushPara();   // emit any buffered paragraph before the grid
        const { grid } = event;

        // Consume text lines inside the grid's Y range → become table row(s)
        const hdrLines = [];
        for (let li2 = 0; li2 < lines.length; li2++) {
          const ln = lines[li2];
          if (!consumedLines.has(li2) && !lineToTable.has(li2) && lineInGrid(ln, grid)) {
            hdrLines.push(ln);
            consumedLines.add(li2);
          }
        }
        hdrLines.sort((a, b) => b.y - a.y); // top first

        // Distribute each line's items across columns by X position; only
        // the first line is treated as a header (bold). Cells whose divider
        // is missing for THIS row (grid.colDividers, via
        // _activeDividersForY) are merged into a real docx columnSpan
        // instead of silently becoming an empty neighboring cell.
        const rtlGrid = hdrLines.filter(ln => ln.rtl).length * 2 > hdrLines.length;
        // One table row per ruled row, its text lines stacked inside each
        // cell (gridRowsOfLines) — not one row per text line.
        const bands = gridRowsOfLines(hdrLines, grid);
        const gridCells = [];   // each band's cell texts, for joining a table run over a page
        const gridRows = bands.map((band, idx) => {
          const perLine = band.map(ln =>
            _assignLineToGridCols(ln.rtl ? cellRuns(ln, grid.colXs) : joinTouchingItems(ln.items, grid.colXs), grid.colXs));
          const rawCells = perLine[0].map((_, c) => perLine.map(cells => cells[c]).filter(t => t && t.trim()).join('\n'));
          gridCells.push(rawCells);
          const activeDivider = _activeDividersForY(grid, band[0].y);
          const cellGroups    = _groupGridCellsWithSpans(rawCells, activeDivider);
          return new TableRow({
            children: (rtlGrid ? [...cellGroups].reverse() : cellGroups).map(({ text, span }) =>
              new TableCell({
                ...(span > 1 ? { columnSpan: span } : {}),
                children: text.split('\n').map(part => new Paragraph({
                  ..._rtlPara(part),
                  children: [new TextRun({ text: part, bold: idx === 0, ..._rtlRun(part) })],
                  spacing: { after: 0 },
                })),
              })
            ),
          });
        });

        // Empty body rows
        const emptyCount = Math.max(0, grid.rowCount - bands.length);
        for (let r = 0; r < emptyCount; r++) {
          gridRows.push(new TableRow({
            children: Array.from({ length: grid.colCount }, () =>
              new TableCell({
                children: [new Paragraph({ children: [new TextRun({ text: '' })], spacing: { after: 0 } })],
              })
            ),
          }));
        }

        if (gridRows.length > 0) {
          paragraphs.push(_tablePart({ kind: 'grid', rtl: rtlGrid, cols: grid.colXs, cells: gridCells, rows: gridRows }));
          paragraphs.push(_tableSpacer());
        }
      }
    }
    // flush last paragraph at end of each page's content (or column's, when split)
    if (!(carry && _paraBuffer.length && !lineEndsParagraph(_paraBuffer[_paraBuffer.length - 1], margins))) _flushPara();
  }

  // Full-width visual gaps already cropped on this page (see _processLines)
  const _pageWideGaps = [];
  // The page's raster image placements, once per page for all its column passes.
  const _placementsByPage = new Map();
  const _pagePlacements = async pi => {
    if (!_placementsByPage.has(pi)) {
      _placementsByPage.set(pi, Promise.resolve()
        .then(() => pdfDoc.getPage(pi + 1))
        .then(async page => {
          // in the coordinates the page's text is read in (a page with /Rotate)
          const placed = _detectPageImages(await page.getOperatorList());
          const m = uprightMatrix(page);
          return m ? placed.map(im => uprightBox(m, im)) : placed;
        })
        .catch(() => []));   // no placements → the gap and strip scans alone, as before
    }
    return _placementsByPage.get(pi);
  };

  // ── Outer per-page loop: dispatches to _processLines once (no columns
  // detected — the common case) or once per detected column region ────────
  for (let pi = 0; pi < pageData.length; pi++) {
    if (isCancelled()) break;
    _pageWideGaps.length = 0;

    // A designed page (a certificate, a diploma, a flyer): kept as it looks,
    // in a section of its own (_p2wLayeredPage)
    const layered = _p2wDesignedPage(pageData[pi]) && !isCancelled()
      ? await _p2wLayeredPage(pdfDoc, pi + 1, pageData[pi]).catch(() => null) : null;
    if (layered) {
      _flushPara();
      paragraphs.push(layered);
      continue;
    }
    if (pi > 0 && !paragraphs[paragraphs.length - 1]?.layered) {
      const pageBreak = new Paragraph({ children: [], pageBreakBefore: true });
      _pageBreaks.add(pageBreak);
      paragraphs.push(pageBreak);
    }

    const { lines, rotatedItems, borderGrids, items: textItems, pageH, columnRegions: regions } = pageData[pi];
    const edge = _p2wEdgeLines(lines, pageH);
    _edgeItems = new Set([...edge.top, ...edge.bottom].flatMap(ln => ln.items));

    // Pages with no extractable text (diagram-only pages in scanned PDFs):
    // render the full page as a single ImageRun so content is not lost.
    if (!lines.length) {
      if (!isCancelled()) {
        const imgRun = await _p2wRenderFullPage(pdfDoc, pi + 1, ImageRun).catch(() => null);
        if (imgRun) {
          paragraphs.push(new Paragraph({
            children: [imgRun],
            spacing:  { before: 60, after: 60 },
          }));
        }
      }
      continue;
    }

    // ── Column-aware split ────────────────────────────────────────────────
    // `regions` are the ones _splitCrossColumnLines() detected and split by in
    // _p2wBuildPageData, on the lines as the page drew them — detecting again
    // on the split lines would judge a different page. "Prefer false
    // negatives": detectColumnRegions() already returns null
    // for anything short of confident multi-column evidence. On top of
    // that, a table/grid whose own footprint spans ACROSS a detected column
    // boundary (a wide results table in an otherwise 2-column paper, e.g.)
    // means the page can't be cleanly split at all — fall back to today's
    // single, unsplit pass rather than attempt to split a structure that
    // straddles the boundary. A page that can't be split cleanly should
    // stay exactly as accurate as it already is, not get worse.
    const splittable = regions && !borderGrids.some(g =>
      regions.filter(r => g.x < r.right && (g.x + g.w) > r.left).length > 1
    );

    if (!splittable) {
      await _processLines(pi, lines, rotatedItems, borderGrids, textItems, pageH);
    } else {
      // RTL pages read their rightmost column first — a page-level signal
      // (majority of the page's own lines), entirely separate from the
      // existing per-line BiDi text shaping, which is untouched.
      const ordered = pageIsRtl(lines) ? [...regions].reverse() : regions;
      for (const [ri, region] of ordered.entries()) {
        if (isCancelled()) break;
        const inRegion = (it) => !!it && it.x >= region.left && it.x < region.right;
        // Filter ITEMS WITHIN each line, not whole lines by their first item.
        // _splitCrossColumnLines() (textLayoutUtils.js, called from
        // _p2wBuildPageData before this pass ever runs) has already re-split
        // every Y-merged line into clean single-region lines by these same
        // regions, so ln.items[0] alone is usually enough — but a full-width
        // line it kept whole would route its FULL content into whichever
        // region holds its leftmost item. Filtering items directly costs
        // nothing.
        const colLines = linesInRegion(lines, regions, regions.indexOf(region)); // full-width lines whole
        const colRotatedItems = rotatedItems.filter(inRegion);
        const colBorderGrids  = borderGrids.filter(g => g.x >= region.left && (g.x + g.w) <= region.right);
        // carry a paragraph into the next column only across a real gutter
        await _processLines(pi, colLines, colRotatedItems, colBorderGrids, textItems, pageH,
          region.gutter && ri < ordered.length - 1,
          // column-scoped visual crops only between real gutters — a midpoint
          // boundary on a mixed page says nothing about where a figure ends
          region.gutter ? { x0: region.left, x1: region.right } : null);
      }
      _flushPara(); // nothing carries past the page's last column
    }
  }

  return { paragraphs: _p2wJoinTableParts(paragraphs, _pageBreaks, _spacers, median, { Table, WidthType }), cs: _cs };
}

// A table continued on the next page is one table (round-trip corpus,
// 2026-12-03: 24 of 100 documents had a table running over a page; a 3-page
// table came back as 17 tables, and a reader got a page break and a new
// table at every page). Tables are kept as parts while the pages are read;
// here two parts with only a page break between them (and the spacing after
// a table) join when they are the same kind (text-detected or ruled) and
// their columns are the same, each within 2 em; a heading row repeated on
// the next page is dropped, and a heading of its own (another table, its
// columns the same — tables of one survey on consecutive pages) keeps the
// tables apart. Word breaks the long table over pages itself.
export function _p2wJoinTableParts(paragraphs, pageBreaks, spacers, median, { Table, WidthType }) {
  const em = median || 10;
  const sameCols = (a, b) => a.kind === b.kind && a.cols?.length && a.cols.length === b.cols?.length
    && a.cols.every((x, i) => Math.abs(x - b.cols[i]) <= 2 * em);
  const out = [];
  for (const p of paragraphs) {
    if (p?.__tablePart) {
      // the previous part, if only a page break and table spacing lie between
      let k = out.length - 1, broke = false;
      while (k >= 0 && (spacers.has(out[k]) || pageBreaks.has(out[k]))) { broke ||= pageBreaks.has(out[k]); k--; }
      const prev = out[k];
      if (broke && prev?.__tablePart && sameCols(prev, p)) {
        const repeated = _sameRow(p.cells[0], prev.cells[0]);
        // a heading of its own (labels over columns of numbers) starts another table
        if (repeated || !_headingOver(p.cells[0], prev.cells.slice(1))) {
          out.length = k + 1;
          prev.rows.push(...(repeated ? p.rows.slice(1) : p.rows));
          prev.cells.push(...(repeated ? p.cells.slice(1) : p.cells));
          continue;
        }
      }
      out.push({ ...p, rows: [...p.rows], cells: [...p.cells] });
      continue;
    }
    out.push(p);
  }
  return out.map(p => (p?.__tablePart
    ? new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, visuallyRightToLeft: p.rtl, rows: p.rows })
    : p));
}

const _norm = t => (t || '').replace(/\s+/g, ' ').trim();
const _sameRow = (a, b) => !!a && !!b && a.length === b.length && a.some(Boolean) && a.every((t, i) => _norm(t) === _norm(b[i]));
const _NUMBER_CELL = /^[-+−(]?[$€£¥]?\d[\d\s.,:/%)]*$/;
// A row that heads columns: text where the rows below hold numbers, in at
// least half of those columns ("Manganese (mg)" over "0.9", "1.1"). A table's
// next page starting so is another table, not this one continued.
function _headingOver(row, body) {
  if (!row || !body.length) return false;
  const numeric = row.map((_, c) => {
    const vals = body.map(r => _norm(r[c])).filter(Boolean);
    return vals.length > 0 && vals.filter(v => _NUMBER_CELL.test(v)).length * 2 > vals.length;
  });
  const cols = numeric.filter(Boolean).length;
  if (!cols) return false;
  const labels = row.filter((t, c) => numeric[c] && _norm(t) && !_NUMBER_CELL.test(_norm(t))).length;
  return labels * 2 >= cols;
}

// Computes a confidence score from accumulated conversion stats.
// Returns { score, level, detected, warnings } for UI display.
export function _p2wConfidence(cs, medianFontSize) {
  let score = 100;
  const detected = [];
  const warnings = [];

  // Positive findings (shown regardless of score)
  detected.push(tp(cs.totalPages, 'page_count_one', 'page_count_many'));
  if (cs.totalTables > 0)
    detected.push(tp(cs.totalTables, 'p2e_table_count_one', 'p2e_table_count_many'));
  const totalVisuals = cs.totalGapVisuals + cs.totalInlineVisuals;
  if (totalVisuals > 0)
    detected.push(`${totalVisuals} diagram${totalVisuals !== 1 ? 's' : ''}/image${totalVisuals !== 1 ? 's' : ''}`);

  // Penalty: scanned pages (no text layer)
  if (cs.fullPageFallbacks > 0) {
    score -= Math.round(Math.min(50, (cs.fullPageFallbacks / cs.totalPages) * 60));
    warnings.push('Scanned pages — text layer missing');
  }

  // Penalty: mathematical formulas (Greek + math operator Unicode blocks)
  if (cs.totalChars > 0 && cs.mathChars / cs.totalChars > 0.03) {
    score -= 25;
    warnings.push('Mathematical formulas may not convert accurately');
  }

  // Penalty: very small fonts → unreliable line grouping
  if (medianFontSize < 9) {
    score -= 10;
    warnings.push('Small fonts — text grouping may be imprecise');
  }

  // Penalty: heavy RTL content (BiDi is handled but not perfectly)
  if (cs.totalLines > 0 && cs.rtlLines / cs.totalLines > 0.3) {
    score -= 10;
    warnings.push('Right-to-left text — layout may vary in Word');
  }

  // Penalty: dense inline visuals (strip-scan may produce false positives)
  if (cs.totalInlineVisuals > 5) {
    score -= 5;
    warnings.push('Dense visual content — some elements may shift');
  }

  score = Math.max(0, Math.min(100, score));
  const level = score >= 80 ? 'high' : score >= 55 ? 'medium' : 'low';
  // ocrPages: pages whose text is OCR's, not the text layer's — the corpus
  // runs (scripts/corpus-cloud/robust.mjs) judge those documents apart
  return { score, level, detected, warnings, ocrPages: cs.ocrPages || 0 };
}

// Groups rotated text items (vertical column headers) by X-coordinate proximity.
// Returns clusters sorted left-to-right; each cluster's items are sorted
// top-to-bottom (descending Y) to reconstruct natural reading order.
function _p2wGroupRotated(items, xTol = 20) {
  const groups = [];
  for (const item of items) {
    let best = null, bestDist = Infinity;
    for (const g of groups) {
      const d = Math.abs(g.cx - item.x);
      if (d < bestDist) { bestDist = d; best = g; }
    }
    if (best && bestDist <= xTol) {
      best.items.push(item);
      best.cx = best.items.reduce((s, i) => s + i.x, 0) / best.items.length;
    } else {
      groups.push({ cx: item.x, items: [item] });
    }
  }
  groups.sort((a, b) => a.cx - b.cx);
  for (const g of groups) {
    g.items.sort((a, b) => b.y - a.y);
    g.text = g.items.map(i => i.str).join('');
  }
  return groups;
}

// Distributes text items in a line across grid columns by X position.
// colXs: sorted array of column boundary X values [x0, x1, x2, ...].
// Returns string[] with one entry per column interval.
//
// GRID_SLACK is intentionally small (not the full border-detection SNAP=4
// px from pdf2wordBorders.js): colXs values are snapped to a 4px grid, so
// an item's "true" boundary can be off by up to SNAP/2=2px from rounding —
// that's the only slack genuinely needed here. A ±4px slack (the SNAP
// value itself) was tried first and found to double-count near each
// boundary: real left-aligned cell text often starts only ~5px past its
// OWN column's left edge (completely normal — e.g. a synthetic report
// fixture with "Kategorie" drawn 5px right of a divider at x=164 still
// landed at x=167, just 3px past the boundary), and a ±4px zone on both
// sides of that boundary swallowed it back into the PREVIOUS column
// instead. This barely mattered while grids only ever held near-empty
// template rows (this function's original use case), but now that
// pdf2wordBorders.js can also detect real, densely-populated merged-cell
// tables, a misassigned column silently corrupts real data instead of
// just a decorative header cell.
//
// Shrinking the slack alone didn't close this: each column's range was
// [colXs[c] - SLACK, colXs[c+1] + SLACK), so neighbouring ranges still
// overlapped and the first (LEFT) match won. A divider snapped right of its
// true position (151.x → 152) put text starting 2.7px past it (x=153.84)
// back into the previous column — real case, a wrapped school name on a
// ruled attestation list landing in the district column. Assignment now
// takes the RIGHTMOST column whose left edge (minus SLACK) the item has
// reached: ranges no longer overlap, and cell text — which always starts
// at or after its own left divider — can't fall back into its neighbour.
const GRID_SLACK = 2;

// Raster images placed on a page (pdf2mdCore's _detectPageImages: page-space
// boxes, y up) that become Word pictures by their own box — not by the gaps
// between text lines, which sliced an image beside a column of text into
// strips one line gap tall (Vietnamese Wikipedia: a map as three 80 px
// strips, 2026-10-09). Not a scan (≥ 80% of the page: the scan path's), and on
// a page split into columns, only in the column holding the image's centre.
// Returns [{ x0, x1, yTop, yBottom }] clamped to the page.
export function _p2wImageCrops(placements, pageW, pageH, xRange = null) {
  return placements
    .filter(im => im.width * im.height < 0.8 * pageW * pageH)
    .filter(im => !xRange || (im.x + im.width / 2 >= xRange.x0 && im.x + im.width / 2 < xRange.x1))
    .map(im => ({
      x0: Math.max(0, im.x), x1: Math.min(pageW, im.x + im.width),
      yTop: Math.min(pageH, im.yTop), yBottom: Math.max(0, im.yTop - im.height),
    }))
    .filter(c => c.x1 > c.x0 && c.yTop > c.yBottom);
}

export function _assignLineToGridCols(items, colXs) {
  const colCount = colXs.length - 1;
  const cells = Array.from({ length: colCount }, () => []);
  for (const item of items) {
    let col = colCount - 1;
    for (let c = colCount - 1; c >= 0; c--) {
      if (item.x >= colXs[c] - GRID_SLACK) { col = c; break; }
    }
    cells[col].push(item);
  }
  // A space only where the pieces stand apart — pdf.js gave a Spanish tender's
  // header cell as touching pieces, "A c t i v i da d" in Word (corpus 3147696)
  // — and one space at most, none around them: a space item and an item's own
  // trailing space left "18.50  " in every bordered cell in Word.
  return cells.map(parts => joinSpacedItems(parts).replace(/ {2,}/g, ' ').trim());
}

// Sibling of _assignLineToGridCols() above — identical column-bucketing (same
// GRID_SLACK-based assignment) but collects each column's first resolved
// fontFamily instead of joining text. Kept as a separate function rather than
// changing _assignLineToGridCols()'s own return shape, since that function is
// also called from pdf2word's own grid-table path, which has no use for font
// info — this keeps that call site untouched. Only pdf2ppt calls this one, for
// per-cell font preservation in reconstructed PPTX tables.
export function _assignLineToGridColsFonts(items, colXs) {
  const colCount = colXs.length - 1;
  const fonts = Array.from({ length: colCount }, () => undefined);
  for (const item of items) {
    let col = colCount - 1;
    for (let c = colCount - 1; c >= 0; c--) {
      if (item.x >= colXs[c] - GRID_SLACK) { col = c; break; }
    }
    if (fonts[col] === undefined && item.fontFamily) fonts[col] = item.fontFamily;
  }
  return fonts;
}

// For a text line at Y, finds which of grid.rowYs' row-bands it falls into,
// then reports — per internal column divider — whether that divider's line
// segment(s) cover a majority of that row-band's height. A divider that's
// NOT covered means this row's cell has no real border there: it's a
// genuine colspan (gridSpan), not just an empty neighboring cell.
export function _activeDividersForY(grid, y) {
  const { rowYs, colDividers } = grid;
  let top = rowYs[0], bottom = rowYs[rowYs.length - 1];
  for (let r = 0; r < rowYs.length - 1; r++) {
    if (y <= rowYs[r] + GRID_SLACK && y >= rowYs[r + 1] - GRID_SLACK) {
      top = rowYs[r]; bottom = rowYs[r + 1];
      break;
    }
  }
  const bandHeight = Math.max(1, top - bottom);
  return colDividers.map(d => {
    const covered = d.spans.reduce((sum, [a, b]) =>
      sum + Math.max(0, Math.min(b, top) - Math.max(a, bottom)), 0);
    return covered >= bandHeight * 0.5;
  });
}

// Merges _assignLineToGridCols()'s raw per-column cell text into spanning
// cells wherever activeDividers[i] is false — i.e. wherever this specific
// row has no real divider between raw columns i and i+1. Returns
// {text, span}[]; span > 1 becomes a real docx columnSpan, not an empty
// neighboring cell hiding a merge.
//
// `mergeFn`/`emptyValue` default to the original text-joining behavior
// (unchanged for pdf2word's own call site, which never passes a 3rd/4th
// argument). pdf2ppt reuses this same span-grouping logic for
// _assignLineToGridColsFonts()'s parallel font array too — passing
// `(a, b) => a ?? b` ("first resolved font wins") and an explicit
// `emptyValue: undefined` (an unresolved cell must stay undefined, not
// become the text path's '' placeholder) — rather than duplicating the
// activeDividers walk a second time.
//
// emptyValue is deliberately read via arguments.length, NOT a `= ''` default
// parameter: JS defaults trigger on an explicitly-passed `undefined` too, so
// a default parameter here would silently turn pdf2ppt's real
// `emptyValue: undefined` argument back into '', reintroducing exactly the
// bug this parameter exists to avoid.
export function _groupGridCellsWithSpans(rawCells, activeDividers, mergeFn, emptyValue) {
  const join  = mergeFn ?? ((a, b) => [a, b].filter(Boolean).join(' '));
  const empty = arguments.length >= 4 ? emptyValue : '';
  const out = [];
  let buf = rawCells[0] ?? empty;
  let span = 1;
  for (let i = 0; i < activeDividers.length; i++) {
    if (activeDividers[i]) {
      out.push({ text: buf, span });
      buf = rawCells[i + 1] ?? empty;
      span = 1;
    } else {
      buf = join(buf, rawCells[i + 1] ?? empty);
      span++;
    }
  }
  out.push({ text: buf, span });
  return out;
}

// Classifies a canvas crop as diagram (→ PNG) or photo (→ JPEG) using a fast
// flat-area ratio heuristic.  Diagrams/schematics are 70–90% uniform solid
// areas (white background, thick lines); photos have near-zero flat pairs.
// Downscales to ≤150px before analysis so cost is always ≤22 500 comparisons.
// Returns 'png' or 'jpeg'.
function _p2wDetectFormat(canvas) {
  const _THUMB_MAX   = 150;   // max dimension of analysis thumbnail
  const _FLAT_DIFF   = 15;    // Manhattan RGB diff threshold for "flat" pair
  const _FLAT_THRESH = 0.65;  // flat-pair ratio above which we choose PNG

  const scale = Math.min(1, _THUMB_MAX / canvas.width, _THUMB_MAX / canvas.height);
  const w     = Math.max(1, Math.floor(canvas.width  * scale));
  const h     = Math.max(1, Math.floor(canvas.height * scale));

  const thumb = document.createElement('canvas');
  thumb.width  = w;
  thumb.height = h;
  const tCtx  = thumb.getContext('2d', { willReadFrequently: true });
  tCtx.drawImage(canvas, 0, 0, w, h);
  const px = tCtx.getImageData(0, 0, w, h).data;
  thumb.width = 0; thumb.height = 0;

  // Compare each pixel with its right neighbor, respecting row boundaries.
  let flat = 0, total = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w - 1; x++) {
      const i = (y * w + x) * 4;
      const diff = Math.abs(px[i]   - px[i + 4]) +
                   Math.abs(px[i+1] - px[i + 5]) +
                   Math.abs(px[i+2] - px[i + 6]);
      if (diff < _FLAT_DIFF) flat++;
      total++;
    }
  }

  return total > 0 && flat / total > _FLAT_THRESH ? 'png' : 'jpeg';
}

// Renders a PDF page once at 150 DPI, crops the Y-bands corresponding to
// detected visual gaps (diagrams, grids, graphics absent from text extraction),
// and returns ImageRun objects for non-blank crops.
// gaps: [{gi, yAbove, yBelow}] — yAbove/yBelow in PDF points (bottom-up coords)
// Returns [{gi, imgRun}] — only for gaps that pass the ink-density check.
// Renders one page to canvas (once) and returns:
//   gapRuns    — ImageRuns for inter-line gaps (replaces _p2wRenderRegions)
//   inlineRuns — ImageRuns for inline visual regions detected via render-and-subtract
//                (catches raster XObjects AND vector charts with low text coverage)
// pageWide: full-width gaps already cropped on this page — shared across the
// page's per-column calls (see the gap loop below).
// xRange: the column being processed (page split into columns) — the inline
// scan below then looks only inside it.
async function _p2wRenderAllVisuals(pdfDoc, pageNum, pageH, gaps, textItems, borderGrids, medianFontSize, ImageRun, pageWide = [], xRange = null, placements = [], imageCrops = []) {
  const _RENDER_DPI = 150;
  const _MAX_W_PX   = 594;    // max width in px at 96 DPI (fits A4 and Letter margins)
  const _INK_THRESH = 0.02;   // gap crop: skip if < 2% of the tightened content's own bbox is non-white
  // Inline visual detection
  const _STRIP_H         = 20;    // strip height in canvas px (~10pt at 150 DPI)
  const _TEXT_COV_THRESH = 0.60;  // strip is >60% covered by text bboxes → skip
  const _INK_THRESH_INL  = 0.07;  // strip needs >7% ink to qualify as visual
  const _INK_STEP_INL    = 4;     // sample every 4th pixel in strip scan
  const _MIN_VIS_H_PX    = 60;    // merged region must be at least 60 canvas px tall
  const _BG_AREA_THRESH  = 0.65;  // skip inline regions covering >65% of page height (background/scan)

  const scale  = _RENDER_DPI / 72;
  const page   = await pdfDoc.getPage(pageNum);
  const vp     = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width  = Math.round(vp.width);
  canvas.height = Math.round(vp.height);
  const ctx = canvas.getContext('2d');
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  // A scan: one image covering most of the page, its text an OCR layer.
  const scanned = placements.some(im => im.width * im.height >= 0.8 * (vp.width / scale) * pageH);
  page.cleanup?.();
  // On a scan the paper is rarely white (aged, yellowed, grey): ink is what is
  // clearly darker than the paper — its luminance 50 below the page's 90th
  // percentile — or the whole band of tinted paper counts as ink (blank strips
  // of paper came out as pictures, and recognised lines weren't recognised).
  let scanInkLum = null;
  if (scanned) {
    const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const hist = new Uint32Array(256);
    for (let i = 0; i < px.length; i += 16) hist[Math.round(0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2])]++;
    const total = hist.reduce((a, b) => a + b, 0);
    let acc = 0, p90 = 255;
    for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= 0.9 * total) { p90 = v; break; } }
    scanInkLum = p90 - 50;
  }
  // Is the pixel at byte offset i of RGBA data `d` ink? Near-white is paper
  // everywhere; on a scan, paper is whatever is not clearly darker than it.
  const isNotWhite = (d, i) => d[i] < 240 || d[i + 1] < 240 || d[i + 2] < 240;
  const isInkAt = scanInkLum === null ? isNotWhite
    : (d, i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2] < scanInkLum;

  // Crops `src` to its actual ink bounding box (+ small padding) in BOTH
  // dimensions, instead of leaving it at the full band the caller cropped
  // out of the page. Both crop paths below (gap runs, inline runs) hand
  // this a canvas that's the full canvas width, and — for gap runs — a
  // height padded by the text-line-gap heuristic (medianFontSize-based
  // margins above/below), not the actual content's extent. Left
  // untightened, a small logo/icon in a corner gets stretched to fill the
  // whole content width in Word AND carries a lot of blank vertical margin
  // into its height, badly distorting both its size and aspect ratio
  // relative to how it looked in the source PDF (confirmed on a real 1"×1"
  // square logo: came out as 6.19"×0.96" before this fix, full content
  // width with the wrong aspect ratio). Returns `{ canvas, width, height }`
  // — `canvas` is `src` itself, untouched, when there's no meaningful
  // tightening to do (ink already spans ~the whole band, e.g. a genuine
  // full-width diagram/chart).
  //
  // Scans every pixel (no stride) — this is the edge-finding pass, not a
  // coarse density pre-check. A QR code's modules are only a few px each at
  // render DPI, so a coarse sampling grid can straddle past the last
  // row/column of modules and lock the box in short, visibly clipping the
  // code. The full canvas is already resident in memory either way
  // (getImageData), so scanning every pixel only costs loop iterations,
  // which stay cheap even for a full-page band (a couple million
  // iterations, low tens of ms).
  //
  // Also returns `density`: ink pixels divided by the TIGHT bbox area, not
  // the padded band `src` started as. Callers used to gate on density
  // measured over the full padded band, which dilutes small-but-real
  // content — a 1"×1" QR code sitting in a large layout gap measured ~1.6%
  // ink over the whole band (below the 2% "is this real content" cutoff)
  // and was silently dropped whole, not just cropped loosely. Measuring
  // density over the content's own bounding box is what the threshold was
  // actually meant to test.
  function _tightenToInk(src, inkAt = isNotWhite) {
    const d = src.getContext('2d').getImageData(0, 0, src.width, src.height).data;
    let minX = src.width, maxX = -1, minY = src.height, maxY = -1;
    let inkCount = 0;
    for (let y = 0; y < src.height; y++) {
      for (let x = 0; x < src.width; x++) {
        const idx = (y * src.width + x) * 4;
        if (inkAt(d, idx)) {
          inkCount++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return { canvas: src, width: src.width, height: src.height, density: 0 };
    const PAD = 8; // canvas px — keeps edges of the actual content from being clipped
    const x0 = Math.max(0, minX - PAD);
    const x1 = Math.min(src.width, maxX + PAD);
    const y0 = Math.max(0, minY - PAD);
    const y1 = Math.min(src.height, maxY + PAD);
    const w  = x1 - x0;
    const h  = y1 - y0;
    const density = (w * h) > 0 ? inkCount / (w * h) : 0;
    if (w >= src.width - PAD && h >= src.height - PAD) {
      return { canvas: src, width: src.width, height: src.height, density }; // already ~the full band
    }
    const cropped = document.createElement('canvas');
    cropped.width  = w;
    cropped.height = h;
    cropped.getContext('2d').drawImage(src, x0, y0, w, h, 0, 0, w, h);
    return { canvas: cropped, width: w, height: h, density };
  }

  // Whitens the ink in a gap band (`src`, cut at canvas row `cyTop`, column
  // `cx0`) that the text layer already has: each run of consecutive inked rows
  // with at least half its ink inside text items' boxes — 0.6 em below the
  // baseline to 1.2 above, 0.3 em either side (Amiri's deep descenders and
  // stacked harakat; a scan's OCR layer never sits exactly on its image).
  // Ink the text layer lacks stays: a figure (its own labels are a minority of
  // its ink) or a line a scan's OCR missed. A run taller than 1.5 lines is
  // first split where its ink is thinnest — two lines touching only by a few
  // descender pixels. Returns the runs kept, as [firstRow, lastRow].
  function _wipeTextInk(src, cyTop, cx0) {
    const W = src.width, H = src.height;
    const ctx = src.getContext('2d');
    const d = ctx.getImageData(0, 0, W, H).data;
    const mask = new Uint8Array(W * H);
    for (const it of textItems) {
      if (!it.width || it.width <= 0) continue;
      const fs = it.fontSize || medianFontSize;
      const x0 = Math.max(0, Math.floor((it.x - 0.3 * fs) * scale) - cx0);
      const x1 = Math.min(W, Math.ceil((it.x + it.width + 0.3 * fs) * scale) - cx0);
      const y0 = Math.max(0, Math.floor((pageH - (it.y + 1.2 * fs)) * scale) - cyTop);
      const y1 = Math.min(H, Math.ceil((pageH - (it.y - 0.6 * fs)) * scale) - cyTop);
      for (let y = y0; y < y1; y++) mask.fill(1, y * W + x0, y * W + Math.max(x0, x1));
    }
    const rowInk = new Array(H).fill(0);
    const rowText = new Array(H).fill(0);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (!isInkAt(d, (y * W + x) * 4)) continue;
        rowInk[y]++;
        if (mask[y * W + x]) rowText[y]++;
      }
    }
    const linePx = medianFontSize * scale;
    const runs = [];
    for (let y = 0; y < H;) {
      if (!rowInk[y]) { y++; continue; }
      let end = y;
      while (end + 1 < H && rowInk[end + 1]) end++;
      runs.push([y, end]);
      y = end + 1;
    }
    const split = ([a, b]) => {
      if (b - a + 1 <= 1.5 * linePx) return [[a, b]];
      const margin = Math.round(0.4 * linePx);
      let cut = -1;
      for (let y = a + margin; y <= b - margin; y++) if (cut < 0 || rowInk[y] < rowInk[cut]) cut = y;
      const peak = Math.max(...rowInk.slice(a, b + 1));
      if (cut < 0 || rowInk[cut] > 0.15 * peak) return [[a, b]];
      return [...split([a, cut]), ...split([cut + 1, b])];
    };
    const kept = [];
    ctx.fillStyle = '#fff';
    for (const [a, b] of runs.flatMap(split)) {
      let ink = 0, text = 0;
      for (let y = a; y <= b; y++) { ink += rowInk[y]; text += rowText[y]; }
      if (text >= 0.5 * ink) ctx.fillRect(0, a, W, b + 1 - a); else kept.push([a, b]);
    }
    return kept;
  }

  // The text layer's ink: text items' boxes (0.6 em below the baseline to 1.2
  // above, 0.3 em either side, as in _wipeTextInk). A picture needs ink beyond
  // it — both parts below.
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const px = imageData.data;
  const textMask = new Uint8Array(canvas.width * canvas.height);
  for (const it of textItems) {
    if (!it.width || it.width <= 0 || !String(it.str || '').trim()) continue;
    const fs = it.fontSize || medianFontSize;
    const x0 = Math.max(0, Math.floor((it.x - 0.3 * fs) * scale));
    const x1 = Math.min(canvas.width, Math.ceil((it.x + it.width + 0.3 * fs) * scale));
    const y0 = Math.max(0, Math.floor((pageH - (it.y + 1.2 * fs)) * scale));
    const y1 = Math.min(canvas.height, Math.ceil((pageH - (it.y - 0.6 * fs)) * scale));
    for (let y = y0; y < y1; y++) textMask.fill(1, y * canvas.width + x0, y * canvas.width + Math.max(x0, x1));
  }
  // Where is the graphic in canvas box [x0, x1) × [y0, y1)? Its pixels are
  // ink beyond the text that isn't a thin rule (a run ≥ 3 em long, nothing
  // 3 px either side of it: table borders, underlines, frames — a chart's
  // filled bars are thicker). A graphic needs ≥ 4 px of them on at least
  // _MIN_VIS_H_PX / 2 rows, no more than 16 rows (~8 pt) apart; its box is
  // those rows, across the columns holding ≥ 2 of its pixels there. Returns
  // { x0, y0, x1, y1 } or null. Cropped to the full band, a Wikipedia
  // infobox's icon came with the infobox's text and the next column's, and
  // gaps holding only rules, bullets or the other column's text came out as
  // pictures of text (2026-10-09). Not one unbroken run, nor a density: a
  // logo's wordmark lines are rows apart, and a thin-line chart is ~1% ink
  // over its box once its labels are left out.
  const graphicBox = (x0, y0, x1, y1) => {
    const w = x1 - x0, h = y1 - y0;
    if (w <= 0 || h <= 0) return null;
    const ink = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y0 + y) * canvas.width + x0 + x;
        if (!textMask[i] && isNotWhite(px, i * 4)) ink[y * w + x] = 1;
      }
    }
    const ruleLen = 3 * medianFontSize * scale;
    const rule = new Uint8Array(w * h);
    const at = (x, y) => x >= 0 && y >= 0 && x < w && y < h && ink[y * w + x];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w;) {
        if (!ink[y * w + x]) { x++; continue; }
        let e = x;
        while (e < w && ink[y * w + e]) e++;
        if (e - x >= ruleLen) for (let k = x; k < e; k++) if (!at(k, y - 3) && !at(k, y + 3)) rule[y * w + k] = 1;
        x = e;
      }
    }
    for (let x = 0; x < w; x++) {
      for (let y = 0; y < h;) {
        if (!ink[y * w + x]) { y++; continue; }
        let e = y;
        while (e < h && ink[e * w + x]) e++;
        if (e - y >= ruleLen) for (let k = y; k < e; k++) if (!at(x - 3, k) && !at(x + 3, k)) rule[k * w + x] = 1;
        y = e;
      }
    }
    const graphic = i => ink[i] && !rule[i];
    let rows = 0, blank = 0, first = -1;
    for (let y = 0; y < h; y++) {
      let n = 0;
      for (let x = 0; x < w && n < 4; x++) if (graphic(y * w + x)) n++;
      if (n < 4) { if (rows && ++blank > 16) { rows = 0; blank = 0; } continue; }
      if (!rows) first = y;
      blank = 0;
      if (++rows < _MIN_VIS_H_PX / 2) continue;
      let last = y;   // the run goes on while its rows keep coming
      for (let yy = y + 1, gap = 0; yy < h && gap <= 16; yy++) {
        let m = 0;
        for (let x = 0; x < w && m < 4; x++) if (graphic(yy * w + x)) m++;
        if (m >= 4) { last = yy; gap = 0; } else gap++;
      }
      let gx0 = w, gx1 = -1;
      for (let x = 0; x < w; x++) {
        let c = 0;
        for (let yy = first; yy <= last && c < 2; yy++) if (graphic(yy * w + x)) c++;
        if (c >= 2) { if (x < gx0) gx0 = x; gx1 = x; }
      }
      if (gx1 < 0) return null;
      return { x0: x0 + gx0, y0: y0 + first, x1: x0 + gx1 + 1, y1: y0 + last + 1 };
    }
    return null;
  };
  // A graphic is cropped once per page: column passes of a page split at its
  // midpoint found the same one and put a Wikipedia logo in Word three times.
  // (pageWide is the page's own array, shared by its passes.)
  pageWide.crops ??= new Set();
  const firstCrop = box => {
    const key = `${pageNum}:${box.x0},${box.y0},${box.x1},${box.y1}`;
    if (pageWide.crops.has(key)) return false;
    pageWide.crops.add(key);
    return true;
  };
  // A graphic's crop: its box and 3 em around it (a chart's axis labels and
  // legend are text items, outside its box), within [x0, x1) × [y0, y1).
  const cropAround = (box, x0, y0, x1, y1) => {
    const m = Math.round(3 * medianFontSize * scale);
    const cx = Math.max(x0, box.x0 - m), cy = Math.max(y0, box.y0 - m);
    const c = document.createElement('canvas');
    c.width  = Math.min(x1, box.x1 + m) - cx;
    c.height = Math.min(y1, box.y1 + m) - cy;
    c.getContext('2d').drawImage(canvas, cx, cy, c.width, c.height, 0, 0, c.width, c.height);
    return c;
  };

  // ── Part 0: raster images, by their own box (see _p2wImageCrops) ───────────
  // Their ink then counts as accounted for, like text's: the gap and strip
  // scans below no longer find them, slice by slice.
  const imageRuns = [];
  for (const c of imageCrops) {
    const box = {
      x0: Math.max(0, Math.floor(c.x0 * scale)), x1: Math.min(canvas.width, Math.ceil(c.x1 * scale)),
      y0: Math.max(0, Math.floor((pageH - c.yTop) * scale)), y1: Math.min(canvas.height, Math.ceil((pageH - c.yBottom) * scale)),
    };
    for (let y = box.y0; y < box.y1; y++) textMask.fill(1, y * canvas.width + box.x0, y * canvas.width + box.x1);
    if (!firstCrop(box)) continue;
    const crop = document.createElement('canvas');
    crop.width = box.x1 - box.x0;
    crop.height = box.y1 - box.y0;
    crop.getContext('2d').drawImage(canvas, box.x0, box.y0, crop.width, crop.height, 0, 0, crop.width, crop.height);
    const { canvas: tight, width: tightW, height: tightH, density } = _tightenToInk(crop);
    if (density > 0) {
      const fmt  = _p2wDetectFormat(tight);
      const blob = await new Promise(res => tight.toBlob(res, `image/${fmt}`, fmt === 'jpeg' ? 0.92 : undefined));
      if (blob) {
        let w = Math.round(tightW * 96 / _RENDER_DPI);
        let h = Math.round(tightH * 96 / _RENDER_DPI);
        if (w > _MAX_W_PX) { h = Math.round(h * _MAX_W_PX / w); w = _MAX_W_PX; }
        imageRuns.push({ pdfY: c.yTop, imgRun: new ImageRun({ data: await blob.arrayBuffer(), transformation: { width: w, height: h }, type: fmt === 'png' ? 'png' : 'jpg' }) });
      }
    }
    if (tight !== crop) { tight.width = 0; tight.height = 0; }
    crop.width = 0; crop.height = 0;
  }

  // ── Part 1: gap runs ────────────────────────────────────────────────────────
  const gapRuns = [];
  // Track gap canvas Y ranges so inline scanner skips them (already captured)
  const gapCanvasRanges = [];

  for (const gap of gaps) {
    let { yAbove, yBelow } = gap;
    let { x0, x1 } = gap;
    // Column by column (x0/x1 set), a gap is only known empty in its own
    // column. If no other column has text at that height either (and it is
    // figure-sized, not a margin), the band is empty across the page — a figure
    // spanning both columns: cropped full
    // width, once per page. Otherwise the crop stays inside the column, and a
    // column gap overlapping a full-width band already cropped keeps only the
    // part outside it. (Cropping the full width for every column gap put the
    // other column's text into Word as pictures — 4–6 per two-column ground-
    // truth page — and cropping strictly per column cut a full-width figure in
    // two; ink in the gutter was tried and missed bar charts with white gaps.)
    if (x0 !== undefined) {
      for (const w of pageWide) {
        if (w.yBelow < yAbove && w.yAbove > yBelow) {
          if (yAbove - w.yAbove >= w.yBelow - yBelow) yBelow = Math.max(yBelow, w.yAbove);
          else yAbove = Math.min(yAbove, w.yBelow);
        }
      }
      if (yAbove - yBelow <= 0) continue;
      // a figure, not a page margin or the space between two paragraphs: ≥40 pt
      // tall and between lines (the top/bottom sentinels are pageH and 0)
      const figureSized = yAbove - yBelow >= 40 && gap.yAbove < pageH && gap.yBelow > 0;
      const otherText = textItems.some(it => it.y > yBelow + 2 && it.y < yAbove - 2
        && (it.x + (it.width || 0) <= x0 || it.x >= x1) && String(it.str || '').trim());
      if (figureSized && !otherText) {
        pageWide.push({ yAbove, yBelow });
        x0 = undefined; x1 = undefined;
      }
    }
    const cx0 = x0 === undefined ? 0 : Math.max(0, Math.round(x0 * scale));
    const cx1 = x1 === undefined ? canvas.width : Math.min(canvas.width, Math.round(x1 * scale));
    const cutBand = (pdfTop, pdfBottom) => {
      const top    = Math.max(0,             Math.round((pageH - pdfTop)    * scale));
      const bottom = Math.min(canvas.height, Math.round((pageH - pdfBottom) * scale));
      if (bottom - top <= 4) return null;
      const band = document.createElement('canvas');
      band.width  = cx1 - cx0;
      band.height = bottom - top;
      band.getContext('2d').drawImage(canvas, cx0, top, band.width, band.height, 0, 0, band.width, band.height);
      return { band, top, bottom };
    };
    const release = (...cs) => { for (const c of cs) if (c) { c.width = 0; c.height = 0; } };

    // The band keeps clear of the bounding lines' glyphs.
    const cut = cutBand(yAbove - medianFontSize * 0.5, yBelow + medianFontSize * 1.2);
    if (!cut) continue;
    const { band: tmp, top: cyTop, bottom: cyBottom } = cut;
    gapCanvasRanges.push({ cyTop, cyBottom });

    // Density is checked AFTER tightening, over the content's own bounding
    // box — not over this padded band, which can be much larger than a
    // small graphic sitting inside a wide layout gap and would dilute a
    // real image's ink ratio below threshold (see _tightenToInk).
    let { canvas: tight, width: tightW, height: tightH, density } = _tightenToInk(tmp);
    // Same minimum height inline visuals already need: ink this thin is glyph
    // fragments reaching into the gap — Amiri's dots, harakat and descenders
    // came out as 24×14 / 86×11 px "pictures" in Arabic Word output (2026-10-02).
    if (density < _INK_THRESH || tightH < _MIN_VIS_H_PX) {
      release(tight !== tmp && tight, tmp);
      // On a scan the gap may hold a line the OCR text layer missed — dropped
      // from the Word file altogether by the figure-height rule (user report
      // 2026-10-06, Arabic book scan). Only then, and only adding: the band is
      // re-cut from baseline to baseline so the whole line is inside it, the
      // text layer's own ink is wiped (see _wipeTextInk), and ink the size of
      // a line of text (0.6–2 em tall, ≥ 2.5 em wide, ink ≥ 6 % of its box) is
      // kept. Measured: missed Arabic lines 0.96–1.70 em at 8.6–10.8 % ink;
      // tinted paper, specks and torn page edges on real Internet Archive scans
      // 2.4–4.3 % or 3.8 em tall. Wiping by OCR boxes is never applied to what
      // the rule above keeps: OCR layers put garbage text over handwriting and
      // illustrations.
      if (!scanned) continue;
      const wide = cutBand(yAbove, yBelow);
      if (!wide) continue;
      const kept = _wipeTextInk(wide.band, wide.top, cx0);
      if (!kept.length) { release(wide.band); continue; }
      const tallest = kept.reduce((m, r) => (r[1] - r[0] > m[1] - m[0] ? r : m));
      const c = wide.band.getContext('2d');
      c.fillStyle = '#fff';
      for (const r of kept) if (r !== tallest) c.fillRect(0, r[0], wide.band.width, r[1] + 1 - r[0]);
      ({ canvas: tight, width: tightW, height: tightH, density } = _tightenToInk(wide.band, isInkAt));
      const emPx = medianFontSize * scale;
      const lineH = tallest[1] - tallest[0] + 1;
      if (density < 0.06 || lineH < 0.6 * emPx || lineH > 2 * emPx || tightW < 2.5 * emPx) {
        release(tight !== wide.band && tight, wide.band);
        continue;
      }
      if (tight !== wide.band) release(wide.band);
      gapCanvasRanges.push({ cyTop: wide.top, cyBottom: wide.bottom });
    } else if (!scanned) {
      const box = graphicBox(cx0, cyTop, cx1, cyBottom);
      release(tight !== tmp && tight);
      if (box && !firstCrop(box)) { release(tmp); continue; }
      if (!box) {
        // no picture here, but a figure beside it is still the inline scan's
        gapCanvasRanges.pop();
        release(tmp);
        continue;
      }
      const around = cropAround(box, cx0, cyTop, cx1, cyBottom);
      ({ canvas: tight, width: tightW, height: tightH } = _tightenToInk(around));
      if (tight !== around) release(around);
    }

    const fmt  = _p2wDetectFormat(tight);
    const blob = await new Promise(res =>
      tight.toBlob(res, `image/${fmt}`, fmt === 'jpeg' ? 0.92 : undefined));
    if (tight !== tmp) { tight.width = 0; tight.height = 0; }
    tmp.width = 0; tmp.height = 0;
    if (!blob) continue;
    const buf = await blob.arrayBuffer();

    let w = Math.round(tightW * 96 / _RENDER_DPI);
    let h = Math.round(tightH * 96 / _RENDER_DPI);
    if (w > _MAX_W_PX) { h = Math.round(h * _MAX_W_PX / w); w = _MAX_W_PX; }

    gapRuns.push({ yAbove, imgRun: new ImageRun({ data: buf, transformation: { width: w, height: h }, type: fmt === 'png' ? 'png' : 'jpg' }) });
  }

  // ── Part 2: inline visual runs (render-and-subtract) ───────────────────────
  // Build exclusion zones in canvas Y coords: gap bands + border grid bands.
  // Strips inside these zones are skipped to avoid duplicating already-captured content.
  // Column by column, the inline scan runs once per column: scan only this
  // column (each call scanning the full width found a full-width figure again
  // in every column — a duplicate picture per column), and skip full-width
  // bands already cropped on this page by any column.
  const sx0 = xRange ? Math.max(0, Math.round(xRange.x0 * scale)) : 0;
  const sx1 = xRange ? Math.min(canvas.width, Math.round(xRange.x1 * scale)) : canvas.width;
  const scanW = Math.max(1, sx1 - sx0);
  const exclusions = [...gapCanvasRanges];
  for (const w of pageWide) {
    exclusions.push({
      cyTop:    Math.max(0,             Math.round((pageH - w.yAbove) * scale)),
      cyBottom: Math.min(canvas.height, Math.round((pageH - w.yBelow) * scale)),
    });
  }
  for (const g of borderGrids) {
    exclusions.push({
      cyTop:    Math.max(0,             Math.round((pageH - (g.y + g.h)) * scale)),
      cyBottom: Math.min(canvas.height, Math.round((pageH - g.y)          * scale)),
    });
  }

  const numStrips = Math.ceil(canvas.height / _STRIP_H);

  // Pre-compute text coverage per strip from PDF text item bboxes.
  // Each item occupies [x, x+width] in X and [y, y+fontSize] in Y (PDF coords).
  const stripTextCov = new Float32Array(numStrips).fill(0);
  for (const item of textItems) {
    if (!item.width || item.width <= 0) continue;
    if (xRange && (item.x + item.width <= xRange.x0 || item.x >= xRange.x1)) continue;
    const cyItemTop    = Math.round((pageH - (item.y + item.fontSize)) * scale);
    const cyItemBottom = Math.round((pageH - item.y)                   * scale);
    const itemW        = Math.round(item.width * scale);
    const s0 = Math.max(0,           Math.floor(cyItemTop    / _STRIP_H));
    const s1 = Math.min(numStrips-1, Math.floor(cyItemBottom / _STRIP_H));
    for (let s = s0; s <= s1; s++) stripTextCov[s] += itemW;
  }
  for (let s = 0; s < numStrips; s++) {
    stripTextCov[s] = Math.min(1, stripTextCov[s] / scanW);
  }

  // Compute ink density per strip from the already-rendered canvas, twice:
  // with all ink, and with only the ink beyond the text (textMask). A visual
  // needs a strip of the second kind: counted with the text, a strip of short
  // list lines or a heading over its underline passed the 7% bar and came out
  // as a picture of text — 7–8 per page on Wikipedia prints (2026-10-09; a
  // full-width 1px rule alone is ~5% of a strip). It then takes in its
  // neighbours by all ink: a chart's axis labels are text items, and without
  // them its crop stopped above the axis.

  const isVisual = new Uint8Array(numStrips);   // 2: graphics beyond the text; 1: ink, maybe all text
  for (let s = 0; s < numStrips; s++) {
    // Skip strips in exclusion zones
    const stripTop = s * _STRIP_H;
    const stripBot = Math.min(canvas.height, stripTop + _STRIP_H);
    const excluded = exclusions.some(e => stripTop < e.cyBottom && stripBot > e.cyTop);
    if (excluded) continue;
    if (stripTextCov[s] >= _TEXT_COV_THRESH) continue;

    const yEnd = Math.min(canvas.height, (s + 1) * _STRIP_H);
    let ink = 0, nonText = 0, total = 0;
    for (let y = stripTop; y < yEnd; y++) {
      for (let x = sx0; x < sx1; x += _INK_STEP_INL) {
        const idx = (y * canvas.width + x) * 4;
        if (px[idx] < 240 || px[idx+1] < 240 || px[idx+2] < 240) {
          ink++;
          if (!textMask[y * canvas.width + x]) nonText++;
        }
        total++;
      }
    }
    if (total > 0 && nonText / total >= _INK_THRESH_INL) isVisual[s] = 2;
    else if (total > 0 && ink / total >= _INK_THRESH_INL) isVisual[s] = 1;
  }

  // Merge adjacent visual strips; filter by minimum height; crop and encode.
  const inlineRuns = [];
  let s = 0;
  while (s < numStrips) {
    if (!isVisual[s]) { s++; continue; }
    let sEnd = s;
    while (sEnd + 1 < numStrips && isVisual[sEnd + 1]) sEnd++;
    if (!isVisual.subarray(s, sEnd + 1).includes(2)) { s = sEnd + 1; continue; }

    const cyTop  = s    * _STRIP_H;
    const cyBot  = Math.min(canvas.height, (sEnd + 1) * _STRIP_H);
    const cropH  = cyBot - cyTop;

    // Skip regions covering >65% of page height — background image or full-page scan.
    const box = cropH >= _MIN_VIS_H_PX && cropH / canvas.height < _BG_AREA_THRESH
      ? graphicBox(sx0, cyTop, sx1, cyBot) : null;
    if (box && firstCrop(box)) {
      const tmp = cropAround(box, sx0, cyTop, sx1, cyBot);

      const { canvas: tight, width: tightW, height: tightH } = _tightenToInk(tmp);

      const fmt  = _p2wDetectFormat(tight);
      const blob = await new Promise(res =>
        tight.toBlob(res, `image/${fmt}`, fmt === 'jpeg' ? 0.92 : undefined));
      if (tight !== tmp) { tight.width = 0; tight.height = 0; }
      tmp.width = 0; tmp.height = 0;
      if (blob) {
        const buf = await blob.arrayBuffer();
        let w = Math.round(tightW * 96 / _RENDER_DPI);
        let h = Math.round(tightH * 96 / _RENDER_DPI);
        if (w > _MAX_W_PX) { h = Math.round(h * _MAX_W_PX / w); w = _MAX_W_PX; }
        const pdfY = pageH - cyTop / scale;
        // the page's other column passes skip a full-width crop already made
        if (!xRange) pageWide.push({ yAbove: pdfY, yBelow: pageH - cyBot / scale });
        inlineRuns.push({
          pdfY,
          imgRun: new ImageRun({ data: buf, transformation: { width: w, height: h }, type: fmt === 'png' ? 'png' : 'jpg' }),
        });
      }
    }
    s = sEnd + 1;
  }

  canvas.width = 0; canvas.height = 0;
  canvas.remove();
  return { gapRuns, inlineRuns: [...imageRuns, ...inlineRuns] };
}

// PDF→Word's and PDF→PowerPoint's progress while scanned pages are read:
// "Recognizing text (ara) on page 5/40 — about 3 min left". The time left from
// the last few pages' pace (up to 6), once 3 are measured, shown when it is
// half a minute or more: a 40-page scan took up to 51 min with only
// "page 5/40" to go by, and people left before the end (Analytics,
// 2026-11-17). The first page is left out — it waits for the other readers
// to load, and with it a 24-page scan said 70 s where 35 s were left. Pages
// with a text layer are not read and go faster: it can only come out sooner.
const _ETA_PACE = 6;
function _ocrPageLabel(total, show) {
  const times = [];
  return (p, lang) => {
    times.push(performance.now());
    const recent = times.slice(1).slice(-_ETA_PACE - 1);
    const done = recent.length - 1;
    const left = done >= 3 ? (recent[done] - recent[0]) / done * (total - p) / 1000 : 0;
    const eta = left >= 30 ? ` — about ${left >= 90 ? `${Math.round(left / 60)} min` : `${Math.round(left / 10) * 10} s`} left` : '';
    show(p / total, `Recognizing text (${lang}) on page ${p}/${total}${eta}…`);
  };
}

// ── Designed pages ───────────────────────────────────────────────────────────
// A certificate, a diploma, a flyer: a picture over the whole page and a few
// lines of text set on it. Rebuilt as flowing paragraphs, such a page fell
// apart — the picture cut into strips around the text, the text pulled to the
// left margin, a two-place signature line joined (a teacher's certificate,
// 2026-11-17, where another converter kept the page as it looks). Such a page
// is laid out as PDF→PowerPoint lays a slide (js/pdf2pptLayered.js): the page
// drawn without its text, behind the text, and the text at its own places
// (_p2wLayeredPage) — its size, weight, colour and alignment kept, editable.
const _P2W_DESIGNED_COVER = 0.5;   // pictures and coloured shapes over half the page or more
const _P2W_DESIGNED_LINES = 80;    // and at most this many lines of text
const _P2W_LAYER_DPI = 200;
// Not a page one table holds: its coloured cells count as cover, but it is
// data — a Word table edits better than frames (a water-quality report, 51 of
// its 57 lines in one 48×11 grid, came out with its cells' text piled up).
// One grid, not all of them: a flyer's floor plans and boxes are grids too,
// each with a few of its lines (2026-11-17, cloud corpus).
const _P2W_ONE_TABLE = 0.6;
// Not an article in columns over a coloured ground: a designed page's lines
// are set one under another, side-by-side columns' lines joined into one, and
// Arabic newsletters were read across their columns, row by row (nightly
// Arabic run, 2026-11-18: reading order 0.93 → 0.67, 0.85 → 0.68, 0.96 → 0.72).
// Prose columns: two or more, each of 8 lines and more of 40 letters a line
// on average (a CJK character counts two), or of 30 lines and more however
// long. A flyer's pieces side by side are a few lines, or short ones — on 12
// designed pages the nearest held a column of 33 letters a line, and none a
// column of more than 19 lines; the newsletters' columns 44–86 letters, and
// a page of bulleted lists two columns of 34 lines at 35 and 44 (0525394
// p. 5, read across its columns: order 0.927 → 0.894, 2026-11-19).
const _P2W_PROSE_LINES = 8;
const _P2W_PROSE_LETTERS = 40;
const _P2W_LONG_COLUMN = 30;
const _P2W_WIDE_RE = /[\u1100-\u11FF\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/;
function _p2wProseColumns(pd) {
  const regions = pd.columnRegions;
  if (!(regions?.length > 1)) return false;
  return regions.every((_, k) => {
    const lines = linesInRegion(pd.lines, regions, k);
    const letters = lines.reduce((n, ln) => n + [...ln.items.map(i => i.str).join('').trim()].reduce((a, ch) => a + (_P2W_WIDE_RE.test(ch) ? 2 : 1), 0), 0);
    return lines.length >= _P2W_LONG_COLUMN || (lines.length >= _P2W_PROSE_LINES && letters / lines.length >= _P2W_PROSE_LETTERS);
  });
}
function _p2wDesignedPage(pd) {
  if (pd.ocr || !(pd.cover >= _P2W_DESIGNED_COVER) || !pd.lines.length || pd.lines.length > _P2W_DESIGNED_LINES) return false;
  if (_p2wProseColumns(pd)) return false;
  return !(pd.borderGrids || []).some(g => g.rowCount >= 3 && g.colCount >= 3 &&
    pd.lines.filter(ln => ln.y >= g.y && ln.y <= g.y + g.h).length >= _P2W_ONE_TABLE * pd.lines.length);
}

// The page as a section of its own: { layered, pageW, pageH, children } —
// null for a turned page. Its text is the page's lines as ordinary
// paragraphs, not frames: each line a paragraph at its own height (the space
// above it), its first piece at the paragraph's
// indent, the line's other pieces at tab stops — "A.Ismailov" at the left and
// "18" at the right of one line. Edited as text and scored as text: in frames
// the same page measured 54 % on the structure check ("100 % of text trapped
// in text boxes"), another converter's flowing layout 92 %.
const _P2W_LINE = 1.2;   // a line's height, em
const _P2W_BASE = 0.95;  // its baseline under its top, em
async function _p2wLayeredPage(pdfDoc, pageNum, pd) {
  const { Paragraph, TextRun, ImageRun, Tab, AlignmentType } = window.__pdfreeDocxBuilder;
  const page = await pdfDoc.getPage(pageNum);
  const viewport = page.getViewport({ scale: _P2W_LAYER_DPI / 72 });
  if (viewport.rotation !== 0) return null;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const rows = pd.lines.map(ln => lineRunsForSlide(ln, cutsForLine(ln, pd.borderGrids || []))).filter(r => r.length);
  const runs = rows.flat();
  // "preserve" (a run with an unmapped glyph, and every run touching it, kept as
  // the page's picture — #342) is PowerPoint's: here those runs' text stayed out
  // of the Word document, and an Arabic report lost 30 readable numbers on its
  // designed pages (corpus nightly red 2026-12-06 … 12-22, 7366052.pdf)
  for (const r of runs) delete r.preserve;
  const capture = captureText(ctx, (x, y) => viewport.convertToPdfPoint(x, y), runs);
  try {
    await page.render({ canvasContext: ctx, viewport }).promise;
  } finally {
    capture.restore();
  }
  if (runs.some(r => r.color === null)) {
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    if (eraseUnpaintedRuns(img, runs, (x, y) => viewport.convertToViewportPoint(x, y))) ctx.putImageData(img, 0, 0);
  }
  page.cleanup?.();
  // text that is not drawn (a scan's hidden OCR layer): the page stays the
  // flowing text it was — laid over its picture it would be invisible
  if (runs.filter(r => r.color === null).length * 2 > runs.length) { canvas.width = 0; canvas.height = 0; return null; }
  const fmt = _p2wDetectFormat(canvas);
  const blob = await new Promise(res => canvas.toBlob(res, `image/${fmt}`, fmt === 'jpeg' ? 0.92 : undefined));
  const measureCtx = document.createElement('canvas').getContext('2d');
  canvas.width = 0; canvas.height = 0;
  if (!blob) return null;
  const pageW = viewport.width * 72 / _P2W_LAYER_DPI, pageH = viewport.height * 72 / _P2W_LAYER_DPI;
  const px = pt => Math.round(pt * 96 / 72), tw = pt => Math.max(0, Math.round(pt * 20));
  const background = new ImageRun({
    data: await blob.arrayBuffer(), type: fmt === 'png' ? 'png' : 'jpg',
    transformation: { width: px(pageW), height: px(pageH) },
    floating: {
      horizontalPosition: { relative: 'page', offset: 0 }, verticalPosition: { relative: 'page', offset: 0 },
      behindDocument: true, allowOverlap: true, lockAnchor: true,
    },
  });
  // a sans-serif font Word may not have (CircularStd, an embedded subset) is
  // set in Arial — with no font named, Word and LibreOffice set it in their
  // serif default (the certificate came out in Times)
  // Arial for Latin, Cyrillic and Greek; a script Arial lacks keeps the
  // theme's font for its language
  const faceOf = r => (r.rtl || /[\u0590-\u1DFF\u2E80-\uFFFF]/.test(r.text) ? undefined : r.fontFace ?? 'Arial');
  const sizeOf = r => fittedFontSize({ ...r, lines: [r.text] }, (text, size) => {
    measureCtx.font = `${r.italic ? 'italic ' : ''}${r.bold ? 'bold ' : ''}${size}px "${faceOf(r) || 'Arial'}", sans-serif`;
    return measureCtx.measureText(text).width;
  });
  // the picture in a paragraph of its own, 1 pt high: anchored in the first
  // line, it went when that line's text was hidden (LibreOffice drew a
  // poster's white text on white)
  const children = [new Paragraph({ spacing: { before: 0, after: 0, line: 20, lineRule: 'exact' }, children: [background] })];
  let bottom = 1;   // where the last line ends, points from the page's top
  // lines of two columns side by side, a little apart in height, are one
  // line here: one paragraph each, the columns' lines took more height than
  // the page has and ran onto a second page (a two-column flyer: 74 lines,
  // 73 of them closer than a line's height to the one before)
  // A line of digits and marks only (an Urdu list's "1.") has no direction
  // of its own: it joins the line beside it either way.
  const lines = [];
  const neutral = row => row.every(r => !/\p{L}/u.test(r.text));
  for (const row of [...rows].sort((a, b) => b[0].y - a[0].y)) {
    const last = lines[lines.length - 1];
    const fsOf = r => r.fontSize || 10;
    if (last && (last.rtl === row.some(r => r.rtl) || neutral(row) || last.neutral) &&
        last.y - row[0].y < 0.85 * _P2W_LINE * Math.max(...last.pieces.map(fsOf), ...row.map(fsOf)) &&
        row.every(r => last.pieces.every(q => r.x1 + 2 < q.x0 || q.x1 + 2 < r.x0))) {
      last.pieces.push(...row);
      last.rtl ||= row.some(r => r.rtl);
      last.neutral &&= neutral(row);
    } else lines.push({ y: row[0].y, rtl: row.some(r => r.rtl), neutral: neutral(row), pieces: [...row] });
  }
  for (const line of lines) {
    const rtl = line.rtl;
    const row = line.pieces;
    const pieces = [...row].sort((a, b) => (rtl ? b.x1 - a.x1 : a.x0 - b.x0));
    const sizes = pieces.map(sizeOf);
    const fs = Math.max(...sizes);
    const baseline = pageH - line.y;
    // a line _P2W_LINE em high, its baseline _P2W_BASE em from its top; the
    // space above it puts that baseline where the page has it. Not one tall
    // exact line instead: where in it the text sits differs — LibreOffice
    // sets it at the top, and the certificate's first line rose 60 pt
    const lineH = _P2W_LINE * fs;
    const before = Math.max(0, baseline - _P2W_BASE * fs - bottom);
    bottom += before + lineH;
    const runOf = (r, k) => styledParts(r).map(part => new TextRun({
      text: part.text, bold: part.bold, italics: r.italic, size: Math.max(2, Math.round(sizes[k] * 2)),
      ...(faceOf(r) ? { font: faceOf(r) } : {}),
      ...(r.color === null ? { vanish: true } : { color: r.color ?? '000000' }),
      ...(r.rtl ? { rightToLeft: true } : {}),
    }));
    // a right-to-left line of several pieces (an item's number and its text,
    // two columns): each piece in a frame at its place. Tab stops are measured
    // from the left edge in LibreOffice and from the right in Word in such a
    // paragraph — an Urdu list's numbers went one way and its text the other
    if (rtl && pieces.length > 1) {
      // each frame from the page's left edge to its piece's right edge, the
      // text set to the right: its right edge stays put, and a wider font
      // than the page's (Urdu) runs left instead of wrapping onto the next line
      pieces.forEach((r, k) => {
        const right = Math.min(pageW, r.x1 + sizes[k] * 0.15);
        children.push(new Paragraph({
          frame: { type: 'absolute', position: { x: 0, y: tw(baseline - _P2W_BASE * sizes[k]) },
            width: tw(right), height: tw(_P2W_LINE * sizes[k]), anchor: { horizontal: 'page', vertical: 'page' }, rule: 'atLeast', wrap: 'none' },
          alignment: AlignmentType.RIGHT, bidirectional: true,
          spacing: { before: 0, after: 0, line: Math.round(_P2W_LINE * sizes[k] * 20), lineRule: 'exact' },
          children: runOf(r, k),
        }));
      });
      bottom -= before + lineH;   // frames take no height of the page's flow
      continue;
    }
    const at = r => (rtl ? pageW - r.x1 : r.x0);
    // one piece centred on the page: centred, not set at its left edge — in
    // Arial for the page's narrower font a centred title ran right
    const centred = pieces.length === 1 && Math.abs((pieces[0].x0 + pieces[0].x1) / 2 - pageW / 2) <= 0.02 * pageW;
    children.push(new Paragraph({
      alignment: centred ? AlignmentType.CENTER : rtl ? AlignmentType.RIGHT : AlignmentType.LEFT,
      ...(centred ? { ...(rtl ? { bidirectional: true } : {}), indent: { left: 0, right: 0 } }
        : rtl ? { bidirectional: true, indent: { right: tw(at(pieces[0])), left: 0 } } : { indent: { left: tw(at(pieces[0])), right: 0 } }),
      tabStops: pieces.slice(1).map(r => ({ type: 'left', position: tw(r.x0) })),
      spacing: { before: Math.round(before * 20), after: 0, line: Math.round(lineH * 20), lineRule: 'exact' },
      children: [
        ...pieces.flatMap((r, k) => [...(k ? [new TextRun({ children: [new Tab()] })] : []), ...runOf(r, k)]),
      ],
    }));
  }
  return { layered: true, pageW, pageH, children };
}

// The document's sections: a designed page (_p2wLayeredPage) is one of its
// own, its size, no margins; the pages around it flow as before.
function _p2wSections(children, furniture) {
  const sections = [];
  let flow = [];
  const close = () => { if (flow.length) sections.push({ ...furniture, children: flow }); flow = []; };
  for (const c of children) {
    if (!c?.layered) { flow.push(c); continue; }
    close();
    sections.push({
      properties: { page: { size: { width: Math.round(c.pageW * 20), height: Math.round(c.pageH * 20) },
        margin: { top: 0, right: 0, bottom: 0, left: 0, header: 0, footer: 0 } } },
      children: c.children,
    });
  }
  close();
  return sections.length ? sections : [{ ...furniture, children: [] }];
}

// Renders a PDF page that has no extractable text (diagram-only page) as a
// single full-page ImageRun. Used when lines.length === 0 in text mode.
async function _p2wRenderFullPage(pdfDoc, pageNum, ImageRun) {
  const _RENDER_DPI = 150;
  const _MAX_W_PX   = 594;

  const scale  = _RENDER_DPI / 72;
  const page   = await pdfDoc.getPage(pageNum);
  const vp     = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width  = Math.round(vp.width);
  canvas.height = Math.round(vp.height);
  const ctx = canvas.getContext('2d');
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  page.cleanup?.();

  const fmt  = _p2wDetectFormat(canvas);
  const blob = await new Promise(res =>
    canvas.toBlob(res, `image/${fmt}`, fmt === 'jpeg' ? 0.92 : undefined));
  canvas.width = 0; canvas.height = 0;
  canvas.remove();
  if (!blob) return null;

  const buf = await blob.arrayBuffer();
  let w = Math.round(vp.width  * 96 / _RENDER_DPI);
  let h = Math.round(vp.height * 96 / _RENDER_DPI);
  if (w > _MAX_W_PX) { h = Math.round(h * _MAX_W_PX / w); w = _MAX_W_PX; }

  return new ImageRun({ data: buf, transformation: { width: w, height: h }, type: fmt === 'png' ? 'png' : 'jpg' });
}

// Image mode: render each page to canvas → embed JPEG in docx.
// Uses same canvas yield strategy as _runPdf2Jpg.
//
// Memory note: all ImageRun buffers live in RAM simultaneously until
// Packer.toBuffer() flushes them into the ZIP. The page cap (MAX_IMAGE_PAGES)
// in _runPdf2Word prevents unbounded accumulation.
// Quality is auto-reduced on large PDFs to minimise per-page buffer size.
async function _p2wRenderImages(pdfDoc, dpi, pageLimit) {
  // window.__pdfreeDocxBuilder — see the namespace-collision comment on
  // _buildPdf2WordDocxBlob's own window.__pdfreeDocxBuilder read, above.
  const { Paragraph, ImageRun } = window.__pdfreeDocxBuilder;
  const scale = dpi / 72;

  // Automatically lower JPEG quality for large page counts to reduce peak RAM.
  // At 150 DPI: 0.85 → ~500 KB/page; 0.72 → ~360 KB/page; 0.60 → ~260 KB/page.
  const quality = pageLimit > 300 ? 0.60
                : pageLimit > 150 ? 0.72
                : 0.85;

  let canvas  = document.createElement('canvas');
  const ctx   = canvas.getContext('2d');
  const paragraphs = [];

  try {
    let frameStart = performance.now();

    for (let p = 1; p <= pageLimit; p++) {
      if (!isProcessing) break;
      setProgress(10 + Math.round((p / pageLimit) * 80),
                  `Rendering page ${p}/${pageLimit}…`);

      const page     = await pdfDoc.getPage(p);
      const viewport = page.getViewport({ scale });
      canvas.width   = Math.round(viewport.width);
      canvas.height  = Math.round(viewport.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      page.cleanup?.();

      const blob        = await new Promise(res => canvas.toBlob(res, 'image/jpeg', quality));
      const arrayBuffer = await blob.arrayBuffer();

      // docx ImageRun.transformation: pixel dimensions at 96 DPI
      // 594 px = 6.19 inches @ 96 DPI — fits A4 (6.27") and Letter (6.5") default margins
      const MAX_W = 594;
      let w = Math.round(canvas.width  * 96 / dpi);
      let h = Math.round(canvas.height * 96 / dpi);
      if (w > MAX_W) { h = Math.round(h * MAX_W / w); w = MAX_W; }

      // pageBreakBefore on the image paragraph itself — avoids the separate
      // empty paragraph that Word counts as content and renders as a blank page.
      paragraphs.push(new Paragraph({
        pageBreakBefore: p > 1,
        children: [new ImageRun({ data: arrayBuffer, transformation: { width: w, height: h }, type: 'jpg' })],
      }));

      const now = performance.now();
      if (now - frameStart >= _FRAME_BUDGET_MS) {
        await _yieldToUI();
        frameStart = performance.now();
      }
    }
  } finally {
    canvas.width = 0; canvas.height = 0;
    canvas.remove(); canvas = null;
  }

  return paragraphs;
}

// ── Script-detection helpers ──────────────────────────────────

// RTL: Hebrew U+0590–05FF, Arabic U+0600–06FF / U+0750–077F / U+FB50–FDFF / U+FE70–FEFF,
//      and associated presentation forms / extended blocks.
function _isRtl(str) {
  return /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\uFB1D-\uFB4F\uFB50-\uFDFF\uFE70-\uFEFF]/.test(str);
}

// DOCX right-to-left markup: w:bidi on a paragraph sets its direction, w:rtl on a
// run tells Word the run is right-to-left complex-script text (its cs font, size
// and bold apply; digits and punctuation take the run's direction). Word writes
// both for Arabic/Hebrew; pdf2word wrote only w:bidi, and only on body paragraphs
// — ground truth 2026-10-01: 0% of RTL runs had w:rtl.
function _rtlRun(text) { return _isRtl(text) ? { rightToLeft: true } : {}; }
// A right-to-left table — most of its non-empty cells RTL text — is written in
// reading order (first cell = rightmost column) with <w:bidiVisual/>: it looks
// the same in Word, and Tab, copying and screen readers go right to left.
// Written left to right, as drawn, an Arabic invoice read date-first (2026-10-09).
// Numbers are neutral: an invoice's cells are mostly figures, and counted as
// left-to-right they outvoted its Arabic labels.
function _isRtlTable(rows) {
  const cells = rows.flat().filter(c => c && c.trim());
  const rtl = cells.filter(_isRtl).length;
  return rtl > cells.filter(c => !_isRtl(c) && /\p{L}/u.test(c)).length;
}
function _rtlPara(text) { return _isRtl(text) ? { bidirectional: true } : {}; }

// _isCjk moved to textLayoutUtils.js (shared with pdf2md's core).

// Devanagari: U+0900–097F (used for Hindi, Marathi, Sanskrit, Nepali …)
const _ARABIC_END_RE = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF][\u064B-\u0652\u0670]*$/;
const _ARABIC_START_RE = /^[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;
function _isDevanagari(str) {
  return /[\u0900-\u097F]/.test(str);
}

// ── Stub ──────────────────────────────────────────────────────

async function _runStub(tool) {
  const msg = TOOLS[tool]?.comingSoon || '🚧 This tool is coming soon!';
  await new Promise(r => setTimeout(r, 400));
  if (!isProcessing) return;
  isProcessing = false;
  setFilesLocked(false);
  hideCancelBtn();
  hideProgress();
  setButtonReady(TOOLS[tool].btn);
  showToast(msg, 5000);
}

// ── Error ──────────────────────────────────────────────────────

// Deterministic 4-hex-char hash — same (tool, errorType) pair always
// produces the same code, so recurring reports of the same underlying
// failure show up as the same quotable ID (e.g. "MERGE-7F32") instead of a
// fresh one each time. Not a request/session ID — there's no backend store
// to look it up in, so a per-instance ID would be unactionable. This is
// closer to a Windows/Stripe-style error *code*: enough to tell "is this
// the same bug as last week's report" apart from "a new one", by eye, in a
// Telegram thread with no database behind it.
function _hashCode(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0;
  return (h >>> 0).toString(16).toUpperCase().padStart(4, '0').slice(-4);
}

function _errorId(tool, errorType) {
  return `${tool.toUpperCase()}-${_hashCode(`${tool}:${errorType}`)}`;
}

// A file the user selected, read. The browser can refuse a file it accepted
// earlier: saved again by another app, moved or deleted, a cloud-drive file
// not on the device (OneDrive, iCloud), a drive unplugged. Chrome then says
// "The requested file could not be read, typically due to permission
// problems that have occurred after a reference to a file was acquired." —
// shown as is on a Merge error card (MERGE-C308, 2026-10-13), the user left
// to guess. Its name goes with the error so they know which file to re-add.
const _UNREADABLE = 'FILE_UNREADABLE:';
let _unreadable = null;   // the last file _readSelected couldn't read, for _handleError's report
async function _readSelected(file) {
  try {
    return await file.arrayBuffer();
  } catch (err) {
    if (err?.name === 'NotReadableError' || err?.name === 'NotFoundError') {
      _unreadable = { name: file.name, copy: file._copyState ?? 'unknown', size: file.size };
      throw new Error(_UNREADABLE + file.name, { cause: err });
    }
    throw err;
  }
}
// why the file named in a "couldn't read" message had no copy — 'unknown'
// unless _readSelected saw that very file fail
function _reportUnreadable(tool, name) {
  const seen = _unreadable?.name === name ? _unreadable : null;
  trackFileUnreadable(tool, seen?.copy ?? 'unknown', seen?.size ?? 0);
  _unreadable = null;
  if (name) markUnreadable(name);
}

function _handleError(tool, message, errorType = null) {
  hideProgress();
  setButtonReady(TOOLS[tool]?.btn || 'Try again');

  // Classify + translate worker error codes into user-friendly messages.
  // Skipped entirely when the caller already passed an explicit errorType —
  // that means the caller already knows exactly what went wrong and built
  // the right message for it (e.g. unlock's "The password is incorrect"),
  // so re-sniffing that message for keywords must not run: it used to
  // clobber that exact message, because it contains the substring
  // "password", with the generic encrypted/corrupted-PDF text below —
  // showing "unusual or corrupted structure" for an ordinary wrong-password
  // case (real bug, reported by a user via feedback).
  let friendly = message;
  if (errorType !== null) {
    // caller already classified this — trust their message as-is.
  } else if (message?.startsWith(_UNREADABLE)) {
    friendly   = t('err_file_unreadable', { name: message.slice(_UNREADABLE.length) });
    errorType  = 'file_unreadable';
    _reportUnreadable(tool, message.slice(_UNREADABLE.length));
  } else if (
    // the same refusal read elsewhere (a worker, a UI module): Chrome's text,
    // and Firefox's and Safari's "The I/O read operation failed"
    /could not be read, typically due to permission|could not be found at the time an operation|I\/O read operation failed|NotReadableError|NotFoundError/i.test(message || '')
  ) {
    friendly   = t('err_file_unreadable_any');
    errorType  = 'file_unreadable';
    _reportUnreadable(tool, null);
  } else if (message === 'Worker error' || /Failed to execute 'importScripts'/.test(message ?? '')) {
    // A worker whose script didn't load — the connection dropped before the
    // tool's code was in the cache (see warmToolScripts): "Worker error" from
    // its onerror, Chrome's "NetworkError: Failed to execute 'importScripts'".
    friendly   = t('err_worker_load');
    errorType  = 'worker_load_failed';
  } else if (message?.includes('ENCRYPTOR_UNAVAILABLE')) {
    friendly   = t('err_enc_unavailable');
    errorType  = 'enc_lib_failed';
  } else if (message?.includes('ENCRYPTOR_')) {
    friendly   = t('err_enc_failed');
    errorType  = 'enc_failed';
  } else if (
    // pdf-lib throws this when AES-encrypted objects can't be parsed.
    // The PDF has owner-password restrictions (e.g. copy:no, change:no).
    // ignoreEncryption:true bypasses the header check but not AES decryption.
    message?.toLowerCase().includes('pdfdict') ||
    message?.toLowerCase().includes('expected instance') ||
    message?.toLowerCase().includes('encrypt') ||
    message?.toLowerCase().includes('password')
  ) {
    friendly   = t('err_encrypted_pdf');
    errorType  = 'pdf_restricted';
  } else if (
    // A damaged file, in pdf-lib's and pako's words: a compressed stream that
    // won't inflate, a catalog that isn't one. Shown as is before ("Unknown
    // compression method in flate stream: 87, 85", "r.catalog.Pages is not a
    // function" — resize, compress, 2026-10-12); same advice as a file with
    // an unusual structure.
    // + "Bad encoding in flate stream" (a stream cut short) and
    // "catalog.Pages(...).traverse is not a function", both reproduced
    // 2026-10-14 — they still reached users as raw text.
    // + pdf.js's word for a broken page tree, "Page dictionary kids object
    // is not an array", and pdf-lib's "Invalid header in flate stream" and
    // "Failed to parse PDF document (line… ): Failed to parse invalid PDF
    // object" (nightly robustness run 2026-10-14, real web PDFs).
    // + Merge's own word when none of its files would load, "All files failed to
    // load: 公司章程….pdf (CORRUPT)" — shown raw, in English, with no repair, to a
    // Chinese user (feedback, MERGE-C308, 2026-12-29); an encrypted one is read
    // as restricted above.
    // + the rest of pdf-lib's parse errors: 'Failed to parse number (line:56946
    // col:3 …): ""' came 13 times from one Split user in two days, raw and with
    // no repair (2026-12-28); a qpdf repair rebuilds such a file.
    /unknown compression method|incorrect header check|invalid header in flate stream|invalid (?:stored )?block|invalid distance|bad encoding in flate stream|catalog\.pages\b.*is not a function|kids object is not an array|failed to parse pdf document|invalid pdf structure|all files failed to load: .*\((?:corrupt|unknown)\)|failed to parse (?:number|pdf object|pdf stream|pdf literal string)|expected next byte to be|parser stalled|did not find expected keyword|missing catalog|due to corrupt page tree/i.test(message || '')
  ) {
    friendly   = t('err_encrypted_pdf');
    errorType  = 'pdf_damaged';
  } else if (
    // Raw JS-engine error text (V8/JSC), not something this app's own code
    // constructs — thrown directly by `new ArrayBuffer(n)` (or an internal
    // equivalent inside pdf-lib/JSZip) when the browser can't get the
    // requested memory block. Real device/browser memory ceiling, most
    // common on large multi-hundred-page PDFs in a "separate files" mode
    // (many buffers held at once) or on a low-RAM device. Previously fell
    // through with no classification — the user saw this exact raw engine
    // string verbatim, no explanation, no suggested next step.
    message?.toLowerCase().includes('array buffer allocation failed') ||
    message?.toLowerCase().includes('invalid array buffer length') ||
    message?.toLowerCase().includes('out of memory') ||
    message?.toLowerCase().includes('allocation failed')
  ) {
    friendly   = t('err_out_of_memory');
    errorType  = 'out_of_memory';
  } else if (/Setting up fake worker failed|Failed to fetch dynamically imported module|Cannot load script at/.test(message || '')) {
    // pdf.js could not start its worker, and its main-thread fallback failed
    // too: every later press fails the same way until the page is reloaded
    // (a Chinese Android user pressed 8 times in a row after cancelling a
    // 10–50 MB file, 2026-12-02; 4 sessions in 90 days, PDF→PowerPoint and
    // PDF→Word). The tap reloads the page — the one thing that helps.
    friendly   = t('err_reload_needed');
    errorType  = 'pdfjs_worker_failed';
  } else if (message?.includes('Unexpected result')) {
    errorType  = 'worker_crash';
  } else if (message?.toLowerCase().includes('worker error') || message?.toLowerCase().includes('worker crash')) {
    errorType  = 'worker_crash';
  }

  const resolvedType = errorType ?? 'unknown';
  const errorId = _errorId(tool, resolvedType);
  // When nothing above could classify the error, the raw engine/library
  // message is still real signal — send a truncated slice of it instead of
  // a flat 'unknown' so Analytics Engine can reveal what's actually failing
  // (found via docx2pdf: 115/116 Tool Errors were 'unknown', hiding the
  // real failure distribution entirely). Kept OUT of resolvedType itself —
  // _errorId()/the user-facing toast stay on the stable 'unknown' bucket,
  // so this doesn't fragment the Telegram-report correlation ID.
  // A file called restricted or damaged: what the library said and what the
  // preflight saw of its encryption go along — EXTRACT-85E1 (a homeschool
  // math worksheet, 2026-10-30) arrived as a bare "pdf_restricted", nothing to
  // tell an encrypted file pdf-lib couldn't read from a malformed one.
  const enc = () => {
    const f = selectedFiles.find(x => x._pdfMeta) ?? selectedFiles[0], m = f?._pdfMeta ?? {};
    return `[enc ${m.isEncrypted ? 1 : 0}${m.mayBeEncrypted ? 1 : 0}${f?._decryptedBuffer ? 1 : 0}${f?._decryptFailed ? 1 : 0}]`;
  };
  trackToolError(tool, resolvedType === 'unknown' && message
    ? `unknown: ${message.slice(0, 60)}`
    : (resolvedType === 'pdf_restricted' || resolvedType === 'pdf_damaged') && message
      ? `${resolvedType}: ${enc()} ${message.slice(0, 60)}`
      : resolvedType);
  // Mirrors the 'pdfree:success' dispatch below — found missing while
  // adding embed-SDK contract tests: embed/sdk.js's public onError callback
  // and js/embedBridge.js's listener both already existed and expected this
  // event, but nothing ever dispatched it, so onError could never fire for
  // an embedded tool's real failures. No change needed on the embed side —
  // just this dispatch, so every existing consumer (including a future one)
  // gets it automatically.
  document.dispatchEvent(new CustomEvent('pdfree:error', {
    detail: { tool, message: friendly, errorType: resolvedType, errorId }
  }));
  // A damaged file: the most useful next step is repairing it, so the tap
  // offers that — and still the report when there was nothing to repair.
  if (resolvedType === 'pdf_damaged') {
    showToast(
      t('error_msg', { msg: friendly }) + '  ' + t('error_id_label', { id: errorId }),
      0, null,
      { action: { label: t('repair_button'), onClick: () => _repairAndRetry(tool, { message: friendly, errorId }) } },
    );
    return;
  }
  // pdf.js can't start again in this page: the tap reloads it (counted)
  if (resolvedType === 'pdfjs_worker_failed') {
    showToast(friendly + '  ' + t('error_id_label', { id: errorId }), 20000, () => {
      trackToolNotice(tool, 'reload_after_worker_failed');
      setTimeout(() => location.reload(), 150);   // the count leaves first (keepalive)
    });
    return;
  }
  // Clickable toast: the moment of an actual failure is the highest-signal
  // point to hear from a user — opens the same feedback modal used on
  // success, pre-filled with the tool + error as read-only context.
  showToast(
    t('error_msg', { msg: friendly }) + t('error_report_hint') + '  ' + t('error_id_label', { id: errorId }),
    8000,
    () => openFeedback('error', { tool, message: friendly, errorId }),
  );
}

// Repairs the selected files (js/repairPdf.js) and runs the tool again —
// the repaired bytes sit where every runner reads first. Nothing repaired:
// says so, and the tap opens the error report as before.
async function _repairAndRetry(tool, report) {
  showToast(t('repair_working'), 20000);
  const { repairFiles } = await import('./repairPdf.js');
  const repaired = await repairFiles(selectedFiles);
  trackRepair(tool, repaired ? 'repaired' : 'nothing');
  if (!repaired) {
    showToast(t('repair_nothing'), 8000, () => openFeedback('error', { tool, ...report }));
    return;
  }
  showToast(t('repair_done'), 4000);
  document.getElementById('mergeBtn')?.click();
}

// ── True PDF Redaction ─────────────────────────────────────────
// Renders redacted pages to canvas (text physically removed) and
// assembles final PDF in a dedicated worker. Non-redacted pages
// are copied from the original, preserving text layer and quality.

async function _runRedactTrue(filesSnapshot, params) {
  const file = filesSnapshot[0];
  if (!file) { _abortUI(); return; }

  // opacity intentionally not destructured from params — see the fillHex comment below,
  // true-redact always fills fully opaque regardless of what the UI would have sent.
  const { rectsByPage = {}, applyAll = false, fillColor = [0,0,0], removeMetadata = false } = params;

  setProgress(8, 'Reading PDF…');
  const pdfBytes = await (file._decryptedBuffer ? file._decryptedBuffer.slice(0) : file.arrayBuffer());

  // ── Build set of page indices that have redactions (0-based) ──
  let redactedPageSet = new Set();
  if (applyAll) {
    const rects = params.rects || [];
    if (rects.length > 0) {
      // Will apply to all pages — we find out count from PDF.js
      redactedPageSet = 'all';
    }
  } else {
    for (const k in rectsByPage) {
      if (rectsByPage[k]?.length > 0) redactedPageSet.add(parseInt(k, 10) - 1); // 0-based
    }
  }

  if (redactedPageSet !== 'all' && redactedPageSet.size === 0) {
    showToast('Draw at least one area to redact');
    _abortUI();
    return;
  }

  setProgress(15, 'Loading PDF renderer…');
  await loadPdfJs();

  const pdfDoc = await window.pdfjsLib.getDocument({ isEvalSupported: false,
    data: new Uint8Array(pdfBytes.slice(0)),
    disableWorker: true,
  }).promise;

  const pageCount = pdfDoc.numPages;
  if (redactedPageSet === 'all') {
    redactedPageSet = new Set(Array.from({ length: pageCount }, (_, i) => i));
  }

  // ── Render each redacted page to canvas ───────────────────────
  setProgress(20, 'Rendering redacted pages…');

  const redactedImages = {};
  const RENDER_SCALE = 2; // 2× for good print quality

  const [fr, fg, fb] = fillColor;
  // Security invariant, not a style choice: this is the TRUE-redact path (canvas-flatten,
  // "cannot be recovered" per rdct_banner_true) — the fill MUST be fully opaque. At any
  // opacity < 1, ctx.fillRect's source-over alpha compositing leaves the original pixel
  // value linearly recoverable (original = result / (1 - alpha)), so params.opacity is
  // deliberately ignored here regardless of what the UI slider was set to.
  const fillHex = `rgba(${Math.round(fr*255)},${Math.round(fg*255)},${Math.round(fb*255)},1)`;

  for (const pageIdx of redactedPageSet) {
    const pageNum = pageIdx + 1; // pdf.js is 1-based
    if (pageNum < 1 || pageNum > pageCount) continue;

    const progressVal = 20 + Math.round((pageIdx / pageCount) * 35);
    setProgress(progressVal, `Rendering page ${pageNum} of ${pageCount}…`);

    const page = await pdfDoc.getPage(pageNum);
    const vp0  = page.getViewport({ scale: 1 });
    const vp   = page.getViewport({ scale: RENDER_SCALE });

    const canvas = typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(vp.width, vp.height)  // eslint-disable-line compat/compat
      : Object.assign(document.createElement('canvas'), { width: vp.width, height: vp.height });
    const ctx = canvas.getContext('2d');
    await page.render({ canvasContext: ctx, viewport: vp }).promise;

    // Draw redaction rectangles — coordinates are in PDF points (scale=1)
    const rects = applyAll ? (params.rects || []) : (rectsByPage[pageNum] || []);
    ctx.fillStyle = fillHex;
    for (const r of rects) {
      if (r.type && r.type !== 'rect') continue; // only rect shapes are true redaction
      // PDF coords: origin bottom-left; canvas origin top-left
      const cx = r.x * RENDER_SCALE;
      const cy = (vp0.height - r.y - r.h) * RENDER_SCALE;
      const cw = r.w * RENDER_SCALE;
      const ch = r.h * RENDER_SCALE;
      ctx.fillRect(cx, cy, cw, ch);
    }

    const blob = canvas.convertToBlob
      ? await canvas.convertToBlob({ type: 'image/png' })
      : await new Promise(r => canvas.toBlob(r, 'image/png'));
    const dataUrl = await _blobToDataUrl(blob);
    redactedImages[pageIdx] = { dataUrl, width: vp.width, height: vp.height };
  }

  // ── Launch redact-worker.js ────────────────────────────────────
  setProgress(60, 'Permanently removing content…');

  await new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./redact-worker.js', import.meta.url));

    worker.onmessage = (ev) => {
      const data = ev.data;
      if (data.type === 'progress') {
        setProgress(data.value, data.label);
      } else if (data.type === 'done') {
        worker.terminate();
        isProcessing = false;
        setFilesLocked(false);
        hideCancelBtn();
        setProgress(100, t('prog_done'));

        const blob = new Blob([data.result], { type: 'application/pdf' });
        const baseName = file.name.replace(/\.pdf$/i, '');
        const redactedPageCount = Object.keys(redactedImages).length;
        const preservedCount    = pageCount - redactedPageCount;

        // Count rects by source tag for the report
        const sourceCounts = {};
        for (const pageIdx of redactedPageSet) {
          const pageNum = pageIdx + 1;
          const rects = applyAll ? (params.rects || []) : (rectsByPage[pageNum] || []);
          for (const r of rects) {
            const src = r.source || 'area';
            sourceCounts[src] = (sourceCounts[src] || 0) + 1;
          }
        }
        const totalAreas = Object.values(sourceCounts).reduce((a, b) => a + b, 0);

        const SOURCE_LABELS = { email: 'email', phone: 'phone number', cc: 'credit card number', iban: 'IBAN', url: 'URL', text: 'text match', regex: 'pattern match', area: 'area' };
        const sourceLines = Object.entries(sourceCounts)
          .map(([src, n]) => `${n} ${SOURCE_LABELS[src] || src}${n !== 1 && !SOURCE_LABELS[src]?.endsWith('s') ? 's' : ''}`)
          .join(', ');

        const desc = [
          `${redactedPageCount} page${redactedPageCount !== 1 ? 's' : ''} redacted`,
          `${preservedCount} preserved`,
          totalAreas > 0 ? sourceLines : null,
          removeMetadata ? 'metadata removed' : null,
        ].filter(Boolean).join(' · ');

        document.dispatchEvent(new CustomEvent('pdfree:success', {
          detail: { tool: 'redact', blob, desc, filename: `${baseName}_redacted.pdf` }
        }));
        resolve();
      } else if (data.type === 'error') {
        worker.terminate();
        reject(new Error(data.message));
      }
    };

    worker.onerror = (ev) => {
      worker.terminate();
      reject(new Error(ev.message || 'redact-worker crashed'));
    };

    worker.postMessage({ pdfBytes: pdfBytes.slice(0), redactedImages, removeMetadata });
  });
}

function _blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload  = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('FileReader failed'));
    reader.readAsDataURL(blob);
  });
}
