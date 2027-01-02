// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// ============================================================
//  app.js — Main entry point
//  Роутинг, состояние, склейка всех модулей
// ============================================================

// Prevent browser scroll restoration — always start at top of page
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

import { TOOLS, APP_VERSION, getLocalizedTool }   from './config.js';
import { id, hide, setText, fmtSize, truncateMiddle, isMergeImage, isPresentationFile } from './utils.js';
import { wireShareButton, resetShareButton } from './shareButton.js';

// Fires on every load — open DevTools Console to confirm active version.
// If you see an old version here after deploying, clear SW cache:
//   DevTools → Application → Service Workers → Unregister → Ctrl+F5
console.info(`[PDFree] v${APP_VERSION} loaded — rotate implemented: ${TOOLS.rotate?.implemented}`);
import { looksEncrypted } from './decryptPdf.js';
import { showHomePage, showToolPage,
         renderToolHeader, setButtonReady, setButtonProcessing,
         setButtonDisabled, hideCancelBtn,
         showToast, setDropHint, setBatchHint, clearLongOpHint } from './ui.js';
import { initFileListeners, setCurrentTool,
         clearFiles, selectedFiles, addFiles,
         renderList }                             from './files.js';
import { doProcess, isProcessing,
         cancelProcess, cancelCompressScan, cancelMergeScan,
         startCompressScan, startMergeBatchScan,
         getProcessStartMs, warmToolScripts }     from './processor.js';
import { hideAllToolOptions, initToolOptions,
         collectToolParams, notifyToolSuccess,
         getPresetFilter, getToolDescriptor }      from './toolRegistry.js';
import { savePreset } from './presets.js';
import { updateMergeDefaultFilename } from './toolRegistrations.js';
import { renderWorkerScanReport }               from './compressUI.js';
import { trackToolStart, trackToolSuccess, trackCompressTarget,
         trackToolCancel, trackFileAdded,
         trackToolOpen, trackInstallPrompt,
         trackToolError, trackDownload,
         trackSearchQuery, trackSearchMiss,
         trackSearchSelect, trackAppLaunch,
         trackHeroFileSelect, trackChipClick,
         trackShareTool, trackBehaviorCrossSell, trackToolNotice, trackLangSwitch } from './analytics.js';
import { confirmSignedCopy } from './signedConfirm.js';
import { buildIndex, search,
         minQueryLength, missText }          from './search.js';
import { COPY_MODE, COPY_MODE_QUERY, quickEditExamples, selectQuickEditMode } from './quickEditUI.js';
import { loadPdfLib }                              from './lazyLibs.js';
import { forgetStoredSignals, recordDownload,
         checkAndRecordConversion,
         checkAutoDownloadRecovery }               from './behavioralSignals.js';
import { initHomepageEngagement }                 from './homepageEngagement.js';
import { initRageClickDetection }                 from './rageClicks.js';
import { t }                                      from './i18n.js';
import { saveHandoff, restoreHandoff, sweepExpiredHandoff } from './handoff.js';
import { takeCutShortRun } from './cutShortRun.js';

// ── Module-level constants ────────────────────────────────────
const TRANSLATE_PDF = 'translatePdf';
const TOOL_SLUGS = {
  [TRANSLATE_PDF]: '/translate-pdf/',
  jpg2pdf:  '/jpg2pdf/',   pdf2jpg:  '/pdf2jpg/',
  scanDocument: '/scan-document/',
  glossary: '/glossary-pdf/',
  quickEdit: '/quick-edit-pdf/',
  merge:    '/merge-pdf/',             split:    '/split-pdf/',
  compress: '/compress-pdf/',          extract: '/extract-pdf/',
  watermark:'/watermark-pdf/', pagenum: '/pagenum-pdf/',
  meta:     '/metadata-pdf/', redact:   '/redact-pdf/',
  rotate:   '/rotate-pdf/', protect: '/protect-pdf/',
  fill:     '/fill/',
  formFields: '/add-form-fields/',
  'compress-email': '/compress-pdf-for-email/',
  'draw-pdf':       '/draw-on-pdf/',
  'ocr':            '/ocr-pdf/',
  flatten:          '/flatten-pdf/',
  compare:          '/compare-pdf/',
  cleanScan:        '/clean-scan/',
  ereader:          '/optimize-pdf-for-ereader/',
  organize:         '/organize-pdf/',
  resize:           '/resize-pdf-for-printing/',
  nup:              '/pages-per-sheet/',
  imageConvert:     '/image-converter/',
  excel2pdf:        '/excel-to-pdf/',
  mangaSplit:       '/split-manga-pages/',
  unlock:           '/unlock-pdf/',
  docx2pdf:         '/word-to-pdf/',
  pdf2word:         '/pdf-to-word/',
  pdf2excel:        '/pdf-to-excel/',
  pdf2ppt:          '/pdf-to-powerpoint/',
  pdf2md:           '/pdf-to-markdown/',
  pdf2pdfa:         '/pdf-to-pdfa/',
};

// Reverse map pathname → tool key (primary tool slug URLs).
// CSP blocks inline <script> tags so window.PDFREE_INITIAL_TOOL is unreliable.
// Tool detection priority: data-tool body attribute → URL path → query param.
const _PATH_TO_TOOL = Object.fromEntries(
  Object.entries(TOOL_SLUGS).map(([tool, slug]) => [slug, tool])
);

// The tool's page in this page's language: the build puts localized links
// in every tool page's nav, and homepages carry them in nav and tool cards.
// Without this a cross-sell from /ru/… landed on the English page, in
// English (getLang() reads the page's lang).
// A tool with no page of its own (Read PDF) opens on its homepage by
// ?tool= — "/read-pdf/" made from its key was a 404 (2026-11-28).
function _toolHref(tool) {
  if (tool === 'compare' && document.documentElement.lang === 'zh-CN') return '/zh/duibi-pdf/';
  const link = document.querySelector(`a.nav-link[data-tool="${tool}"], .tools-grid a[data-tool="${tool}"], a[data-tool="${tool}"][href^="/"]`);
  if (link) return new URL(link.getAttribute('href'), location.href).pathname;
  return TOOL_SLUGS[tool] || `${_HOME_PATH}?tool=${encodeURIComponent(tool)}`;
}

// The homepage this page belongs to ("/zh/" for the Chinese one): where the
// logo goes back to. It went "home" to the open tool's address before, so a
// reload reopened the tool — on its English page (2026-11-28).
const _HOME_PATH = (() => {
  if (typeof document === 'undefined') return '/';
  if (document.getElementById('toolSearch')) return location.pathname;
  const logo = document.getElementById('logo');
  return logo?.tagName === 'A' ? new URL(logo.getAttribute('href'), location.href).pathname : '/';
})();

function _toolFromPath(pathname) {
  const p = pathname.endsWith('/') ? pathname : pathname + '/';
  return _PATH_TO_TOOL[p] || null;
}

function _detectTool() {
  // 1. data-tool on <body> — set by template, CSP-safe, works for all landing pages
  const bodyTool = document.body.dataset.tool;
  if (bodyTool && TOOLS[bodyTool]) return bodyTool;
  // 2. URL path — works for primary tool slug URLs even without data-tool
  return _toolFromPath(location.pathname)
      || new URLSearchParams(location.search).get('tool')
      || null;
}

// ── App state ─────────────────────────────────────────────────
let currentTool    = 'merge';
let _resultUrl     = null;
let _resultBlob    = null;   // kept for Web Share API (not revoked after share)
let _resultFilename = 'document.pdf';
let _successGen    = 0;      // incremented on each success to cancel stale timeouts

// Returns the current result blob if it is a PDF and still in memory.
// Used by the handoff click interceptor before navigating to the next tool.
function _getResultForHandoff() {
  if (!_resultBlob || _resultBlob.type !== 'application/pdf') return null;
  return { blob: _resultBlob, filename: _resultFilename };
}

function _freeResultUrl() {
  if (_resultUrl) { URL.revokeObjectURL(_resultUrl); _resultUrl = null; }
  _resultBlob    = null;
  _resultFilename = 'document.pdf';
  resetShareButton();
}

// ── Share this tool (referral link, not the output file) ──────
// Separate from _doShare()/#shareBtn above — that shares the converted
// PDF via Web Share API's file support. This shares a link to the tool
// itself so the recipient lands on the exact page that was used.

function _closeShareFallback() {
  const menu = id('shareFallbackMenu');
  const btn  = id('shareToolBtn');
  if (menu) { menu.hidden = true; menu.innerHTML = ''; }
  if (btn)  btn.setAttribute('aria-expanded', 'false');
  document.removeEventListener('click', _onShareFallbackOutsideClick);
}

function _onShareFallbackOutsideClick(e) {
  const wrap = id('shareToolBtn')?.closest('.share-tool-menu-wrap');
  if (wrap && !wrap.contains(e.target)) _closeShareFallback();
}

function _openShareFallback(tool, url, msg, copyLabel, copiedLabel) {
  const menu = id('shareFallbackMenu');
  const btn  = id('shareToolBtn');
  if (!menu || !btn) return;

  trackShareTool('fallback_open', tool);

  const encodedText = encodeURIComponent(`${msg} ${url}`);
  const encodedUrl  = encodeURIComponent(url);

  // Built via createElement/textContent, not innerHTML+template-literal —
  // matches this file's own established safer DOM-construction pattern
  // elsewhere (_showHeroDetected/_buildRecsGrid). copyLabel/copiedLabel are
  // developer-set i18n strings today, not attacker input, but building this
  // the same way as the rest of the file removes the one place a future
  // edit threading in a less-trusted value wouldn't have any structural
  // signal warning it's stepping outside the file's own safe-by-default
  // pattern.
  menu.innerHTML = '';
  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'share-fallback-item';
  copyBtn.id = 'shareCopyLink';
  copyBtn.setAttribute('role', 'menuitem');
  copyBtn.textContent = copyLabel;
  copyBtn.onclick = async () => {
    trackShareTool('copy_link', tool);
    try {
      await navigator.clipboard.writeText(url);
      copyBtn.textContent = copiedLabel;
      setTimeout(_closeShareFallback, 900);
    } catch { /* clipboard unavailable — leave menu open */ }
  };
  menu.appendChild(copyBtn);

  const channels = [
    { name: 'WhatsApp', channel: 'whatsapp', href: `https://wa.me/?text=${encodedText}` },
    { name: 'Telegram', channel: 'telegram', href: `https://t.me/share/url?url=${encodedUrl}&text=${encodeURIComponent(msg)}` },
    { name: 'Email',    channel: 'email',    href: `mailto:?subject=${encodeURIComponent('PDFree')}&body=${encodedText}` },
  ];
  channels.forEach(({ name, channel, href }) => {
    const a = document.createElement('a');
    a.className = 'share-fallback-item';
    a.setAttribute('role', 'menuitem');
    if (channel !== 'email') { a.target = '_blank'; a.rel = 'noopener'; }
    a.href = href;
    a.textContent = name;
    a.addEventListener('click', () => trackShareTool(channel, tool));
    menu.appendChild(a);
  });

  menu.hidden = false;
  btn.setAttribute('aria-expanded', 'true');
  // Defer so this click doesn't immediately trigger the outside-click listener.
  setTimeout(() => document.addEventListener('click', _onShareFallbackOutsideClick), 0);
}

async function _doShareTool(tool) {
  const btn = id('shareToolBtn');
  if (!btn) return;

  trackShareTool('open', tool);

  const url          = location.href.split('#')[0].split('?')[0];
  const msg           = btn.dataset.msg || 'PDFree';
  const copyLabel     = btn.dataset.copy   || 'Copy link';
  const copiedLabel   = btn.dataset.copied || 'Link copied!';

  if (navigator.share) {
    try {
      // Some share targets (WhatsApp, SMS, etc.) only surface `text` and
      // silently drop the separate `url` field — fold the link into the
      // text so the recipient always gets it.
      await navigator.share({ title: 'PDFree', text: `${msg} ${url}` });
      trackShareTool('success', tool);
    } catch (err) {
      if (err.name === 'AbortError') {
        trackShareTool('cancel', tool);
      } else {
        _openShareFallback(tool, url, msg, copyLabel, copiedLabel);
      }
    }
  } else {
    _openShareFallback(tool, url, msg, copyLabel, copiedLabel);
  }
}

// ── Navigation ────────────────────────────────────────────────

function goHome() {
  if (isProcessing) { showToast(t('wait_processing')); return; }
  showHomePage();                                    // visual feedback — immediate
  history.pushState({}, 'PDFree', _HOME_PATH);
  document.title = t('home_title');
  requestAnimationFrame(() => hideAllToolOptions()); // heavy DOM — after paint
}

// File Added sent for the current attempt (the files-added listener); a tool
// that delivers its result itself (Draw) ends the attempt with pdfree:attempt-done
let _fileAddedThisAttempt = false;
// The file picker opened, and closed with nothing chosen — once per attempt,
// before a file came in. Where people open a tool and leave without a file
// (PDF to PowerPoint: 31 from ChatGPT, 8 with a file, 2026-12-23), this tells
// "tried and found no file it takes" from "never tried". Never a file name.
const _pickerNoticed = new Set();
document.addEventListener('pdfree:attempt-done', () => { _fileAddedThisAttempt = false; _pickerNoticed.clear(); });
function _pickerNotice(name) {
  if (_fileAddedThisAttempt || _pickerNoticed.has(name)) return;
  _pickerNoticed.add(name);
  trackToolNotice(currentTool, name);
}

function showTool(tool, pushHistory = true, preFiles = null) {
  if (!TOOLS[tool]) return;
  if (isProcessing) { showToast(t('wait_processing')); return; }
  if (!TOOLS[tool].implemented) {
    showToast(TOOLS[tool].comingSoon || t('coming_soon'), 4000);
    return;
  }

  currentTool = tool;
  const lt = getLocalizedTool(TOOLS[tool]);
  trackToolOpen(tool);
  _fileAddedThisAttempt = false;   // a new attempt (see the files-added listener)
  _pickerNoticed.clear();
  // its worker's scripts into the cache while the page is idle (warmToolScripts)
  (window.requestIdleCallback ?? (f => setTimeout(f, 1500)))(() => warmToolScripts(tool));

  // Visual feedback — immediate so browser paints before heavy DOM work
  showToolPage();
  window.scrollTo({ top: 0, behavior: 'instant' }); // scroll before first paint
  if (pushHistory) {
    history.pushState({ tool }, lt.title, _toolHref(tool));   // the page's own language
  }

  // Heavy DOM work deferred to after first paint — keeps INP under 200ms.
  // A file chosen or dropped before that frame (a slow phone draws the tool
  // page late) is added again after the reset below instead of being wiped
  // with no message (2026-11-13).
  const before = [...selectedFiles];
  requestAnimationFrame(() => {
    const early = selectedFiles.filter(f => !before.includes(f));
    renderToolHeader(lt, tool);
    setCurrentTool(tool, lt.accept);
    setDropHint(lt.accept);
    setBatchHint(lt.batch);
    id('fileInput').multiple = lt.multi;
    id('fileInput').accept   = lt.accept + (lt.pickerAlso ? `,${lt.pickerAlso}` : '');
    resetState();   // already calls hideAllToolOptions internally
    if (preFiles || early.length) addFiles([...(preFiles || []), ...early]);
  });
}

// Tools with inline:false have no options container in the homepage-embedded
// #toolArea (only their dedicated page HTML has it) — calling showTool() with
// preFiles for one of these would silently no-op (container missing) instead
// of rendering the tool. Route those through a real navigation + IndexedDB
// handoff instead, same mechanism already used by cross-sell result links.
function _openToolWithFiles(key, files) {
  const copies = key === COPY_MODE;
  if (copies) key = 'quickEdit';
  if (key === TRANSLATE_PDF || (TOOLS[key]?.inline === false && (files[0] || copies))) {
    // the page's own link: /zh/kuaisu-bianji-pdf/ on the Chinese homepage, not
    // "/quickEdit-pdf/" made from the tool's key (a 404, 2026-11-28)
    const href = _toolHref(key) + (copies ? COPY_MODE_QUERY : '');
    const file = files[0];
    if (!file) { location.href = href; return; }
    const pdf = key === TRANSLATE_PDF && !file.type && /\.pdf$/i.test(file.name)
      ? new File([file], file.name, { type: 'application/pdf' }) : file;
    saveHandoff(pdf, pdf.name, currentTool, href)
      .catch(() => {})
      .then(() => { location.href = href; });
    return;
  }
  showTool(key, true, files);
}

// ── State reset ───────────────────────────────────────────────

function resetState() {
  if (isProcessing) return;

  ++_pressTicket;
  ++_successGen;   // invalidate any in-flight 1500ms download timeout
  clearFiles();
  _freeResultUrl();
  hideAllToolOptions();
  id('compressReport')?.remove();   // убираем breakdown из success card
  id('targetVerdict')?.remove();    // убираем target size verdict (Fix 3)
  id('nupLedgerAsk')?.remove();     // Pages per Sheet's ledger question (nupUI.js)
  id('p2wLayoutOffer')?.remove();   // PDF to Word's keep-the-layout offer (pdf2wordUI.js)

  id('fileList').innerHTML = '';
  hide('fileCount');
  hide('reorderHint');
  hide('successCard');
  id('privacyCleared')?.classList.remove('visible');
  const dlBtn = id('downloadBtn');
  if (dlBtn) { dlBtn.textContent = '⬇ Download'; dlBtn.disabled = false; dlBtn.style.opacity = ''; }
  const autoHint = id('successAutoHint');
  if (autoHint) autoHint.style.display = 'none';
  const shareBtn = id('shareBtn');
  if (shareBtn) { shareBtn.style.display = 'none'; shareBtn.disabled = false; }
  _closeShareFallback();
  hide('progressBar');
  hide('progressLabel');
  id('progressFill').style.width = '0%';
  clearLongOpHint();

  hideCancelBtn();

  const btn        = id('mergeBtn');
  btn.dataset.mode = 'process';
  setButtonReady(getLocalizedTool(TOOLS[currentTool]).btn);
  setButtonDisabled();
}

// ── Success handler ───────────────────────────────────────────

// A PDF handed back still encrypted is no success, unless it was asked for
// (Protect). A restricted file qpdf couldn't decrypt came out of nine tools
// locked or unopenable, shown as done (2026-10-30). Head and tail are read,
// as decryptPdf.js's check reads them.
async function _successUnlessLocked(detail) {
  const { tool, blob } = detail;
  if (tool !== 'protect' && /pdf/.test(blob?.type || '')) {
    const part = async (a, b) => new Uint8Array(await blob.slice(a, b).arrayBuffer());
    const head = await part(0, 65536), tail = blob.size > 65536 ? await part(blob.size - 65536, blob.size) : new Uint8Array(0);
    const both = new Uint8Array(head.length + tail.length);
    both.set(head); both.set(tail, head.length);
    if (looksEncrypted(both)) {
      trackToolError(tool, 'output_still_encrypted');
      setButtonReady(getLocalizedTool(TOOLS[tool]).btn);
      showToast(t('err_restrictions_unremovable'), 12000);
      return;
    }
  }
  _handleSuccess(detail);
}

function _handleSuccess({ tool, blob, desc, filename, downloadWarning, compressionReport, batchCompressSummary, pageCounts, confidence, atlasEri, requestedCount, successCount, mode, pages, ocrPages }) {
  _freeResultUrl();
  _resultUrl      = URL.createObjectURL(blob);
  _resultBlob     = blob;
  _resultFilename = filename;

  // Analytics: track success with file size bucket. requestedCount/successCount
  // are only ever set by pdf2jpg's per-page render loop (undefined otherwise,
  // same convention as pageCounts/confidence/atlasEri above) — lets a partial
  // render failure (some pages exported, some didn't) show up distinctly from
  // a real full success in Analytics Engine instead of both looking identical.
  // mode is set by pdf2word and pdf2ppt ('text'/'image') — for pdf2word it
  // measures whether the Text/Image relabel (js/pdf2wordUI.js) shifted usage;
  // for pdf2ppt, how many use "Editable text" (a Chinese user's report on it,
  // 2026-10-15, couldn't be told apart from Image mode).
  trackToolSuccess(tool, { outputSize: blob.size, requestedCount, successCount, mode, pages, ocrPages });
  if (compressionReport?.target) {
    const { originalSize, compressedSize, targetBytes, target } = compressionReport;
    trackCompressTarget({ targetBytes, inputSize: originalSize, outputSize: compressedSize,
      met: target.met, step: target.step, runs: target.tried.length });
  }
  _fileAddedThisAttempt = false;   // the attempt is done: the next file starts another
  _pickerNoticed.clear();

  const card = id('successCard');
  card.style.display = 'block';

  // "Moment of value" — show processing time + privacy confirmation at peak loyalty
  const startMs    = getProcessStartMs();
  const elapsedRaw = startMs ? (Date.now() - startMs) / 1000 : null;
  // Show "< 1s" if under a second — "0.0s" looks broken even if correct
  const elapsedStr = elapsedRaw === null  ? null
                   : elapsedRaw < 1       ? '< 1'
                   :                        elapsedRaw.toFixed(1);
  const speedMsg = elapsedStr
    ? t('done_time', { time: elapsedStr })
    : t('done_no_time');

  setText('successTitle', speedMsg);
  setText('successDesc',  desc);

  // Capture URL at wiring time — module-level _resultUrl changes on next conversion.
  const _capturedUrl = _resultUrl;
  id('nupPrintResult')?.remove();
  if (tool === 'nup') {
    const print = document.createElement('p');
    print.id = 'nupPrintResult';
    print.textContent = t('nup_print_hint') + ' ';
    const open = document.createElement('a');
    open.href = _capturedUrl;
    open.target = '_blank';
    open.rel = 'noopener';
    open.textContent = t('nup_open_result');
    print.append(open);
    id('successDesc')?.after(print);
  }

  // Generation token — prevents stale 1500ms timeout from corrupting the next result.
  const _thisGen = ++_successGen;

  // Auto-download: trigger immediately so user gets the file without an extra click.
  // We do NOT revoke the blob here — the "Download again" button still needs it.
  trackDownload(tool, blob.size);
  recordDownload();
  const _autoA = document.createElement('a');
  _autoA.href = _capturedUrl; _autoA.download = filename;
  document.body.appendChild(_autoA); _autoA.click(); document.body.removeChild(_autoA);
  const _autoDownloadAtMs = Date.now();

  // Show hint + update button to "Download again" fallback. Truncated for
  // DISPLAY only — a long OS-generated name (screenshots, camera exports)
  // would otherwise wrap the confirmation onto 3+ lines; the actual saved
  // file above still uses the full, untruncated filename.
  const _displayName = truncateMiddle(filename);
  const _hint = id('successAutoHint');
  if (_hint) { _hint.textContent = t('auto_download_hint', { filename: _displayName }); _hint.style.display = ''; }
  // Desktop browsers save silently into Downloads with a small toolbar icon:
  // "Download again" was clicked within seconds after 2–3 % of successes,
  // nearly all on desktop Edge/Chrome, none on iPhone (2026-10-13) — the
  // file had very likely arrived. Where to find it, on a mouse-driven screen.
  let _where = id('successWhere');
  if (_hint && window.matchMedia('(pointer: fine)').matches) {
    if (!_where) {
      _where = document.createElement('div');
      _where.id = 'successWhere';
      _where.style.cssText = 'font-size:13px;color:var(--text2);margin-top:4px;';
      _hint.after(_where);
    }
    const mac = /Mac/i.test(navigator.userAgentData?.platform || navigator.platform || '');
    _where.textContent = t('downloads_where_hint', { keys: mac ? '⌥⌘L' : 'Ctrl+J' });
  }

  // Keep a partial-result warning visible. Cancel the delayed download
  // notice if the displayed result has already been invalidated.
  if (downloadWarning) showToast(downloadWarning, 8000);
  else setTimeout(() => {
    if (_successGen === _thisGen) showToast(t('download_toast', { filename: _displayName }), 3000);
  }, 400);
  const _dlBtn = id('downloadBtn');
  if (_dlBtn) {
    _dlBtn.textContent = t('download_again');
    _dlBtn.onclick = () => {
      // A manual click landing seconds after the automatic download fired
      // is the strongest available signal that the automatic one silently
      // failed (blocked, dismissed save dialog, iOS opening instead of saving).
      checkAutoDownloadRecovery(tool, _autoDownloadAtMs);
      // Disable immediately to prevent double-download on rapid re-click.
      _dlBtn.disabled = true;
      const a = document.createElement('a');
      a.href = _capturedUrl; a.download = filename;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      // Show privacy-cleared banner 1.5s after manual download, then revoke blob.
      // Guard with generation token — if a new result arrived in < 1.5s, abort.
      setTimeout(() => {
        if (_successGen !== _thisGen) return;
        const banner = id('privacyCleared');
        if (banner) banner.classList.add('visible');
        _freeResultUrl();
        _dlBtn.textContent    = t('saved_device');
        _dlBtn.disabled       = true;
        _dlBtn.style.opacity  = '0.5';
        const shareBtn = id('shareBtn');
        if (shareBtn) shareBtn.style.display = 'none';
      }, 1500);
    };
  }

  // Wire share button — show only where Web Share API supports files
  wireShareButton(blob, filename);

  // Wire "Share this tool" — always shown on real success, closed/reset on each new run.
  const shareToolBtn = id('shareToolBtn');
  if (shareToolBtn) {
    _closeShareFallback();
    shareToolBtn.onclick = () => _doShareTool(tool);
  }

  // Next-step cross-sell — Merge → Extract, Clean Scan → OCR, Resize →
  // Pages per Sheet, Split Manga → a right-to-left booklet. Reuses the
  // existing data-handoff mechanism (see the document click listener below):
  // the click saves the still-in-memory result blob to IndexedDB and
  // navigates, so the destination tool's own init (Extract's pdf.js
  // thumbnail render / OCR's own analysis) picks it up with zero extra
  // clicks — no new plumbing needed here beyond the markup + i18n text.
  // A printed manga is read right to left, so its booklet binds on the
  // right — unless the spreads were split left to right (western comics).
  const NEXT_STEP = {
    merge:      { icon: '📑', titleKey: 'merge_next_extract_title',  subKey: 'merge_next_extract_sub',  toTool: 'extract' },
    cleanScan:  { icon: '🔍', titleKey: 'cleanscan_next_ocr_title',  subKey: 'cleanscan_next_ocr_sub',  toTool: 'ocr' },
    resize:     { icon: '🗂️', titleKey: 'resize_next_nup_title',     subKey: 'resize_next_nup_sub',     toTool: 'nup' },
    mangaSplit: { icon: '🗂️', titleKey: 'manga_next_booklet_title',  subKey: 'manga_next_booklet_sub',  toTool: 'nup',
                  query: () => `?mode=booklet&rtl=${collectToolParams('mangaSplit').params.rtl ? 1 : 0}` },
    // A photo of a paper page comes out of JPG→PDF still a photo (a user's
    // report, 2026-11-16). One photo only — the scanner crops one at a time —
    // and not PNG (mostly screenshots) or TIFF (already scanned). No EXIF
    // check: messengers strip it. Carries the photo, not the PDF.
    jpg2pdf:    { icon: '📷', titleKey: 'jpg2pdf_next_scan_title',   subKey: 'jpg2pdf_next_scan_sub',   toTool: 'scanDocument',
                  input: true, notice: 'scan_hint',
                  when: () => selectedFiles.length === 1 && /^image\/(jpeg|webp|hei[cf])$/.test(selectedFiles[0].type) },
  };
  const nextStepEl = id('nextStepRow');
  if (nextStepEl) {
    const step = NEXT_STEP[tool];
    if (step && (!step.when || step.when())) {
      const href = _toolHref(step.toTool) + (step.query ? step.query() : '');
      if (step.notice) trackToolNotice(tool, step.notice);
      nextStepEl.innerHTML = `
        <a href="${href}" class="next-step-row" data-handoff${step.input ? ' data-handoff-input' : ''} data-cross-sell-to="${step.toTool}">
          <div class="next-step-row__icon" aria-hidden="true">${step.icon}</div>
          <div class="next-step-row__body">
            <p class="next-step-row__title">${t(step.titleKey)}</p>
            <p class="next-step-row__sub">${t(step.subKey)}</p>
          </div>
          <div class="next-step-row__arrow" aria-hidden="true">→</div>
        </a>`;
      nextStepEl.style.display = '';
    } else {
      nextStepEl.style.display = 'none';
      nextStepEl.innerHTML     = '';
    }
  }

  const btn        = id('mergeBtn');
  btn.textContent  = t('process_again');
  btn.disabled     = false;
  btn.dataset.mode = 'reset';
  // Bypasses ui.js's setButtonReady() (this handler sets its own label/mode),
  // so the processing-feedback class/fill it applies (css/components.css's
  // .merge-btn--processing) needs the same manual cleanup here — found via
  // real Playwright testing: without this, a successful run left the button
  // stuck fully-filled and still pulsing after processing had already ended.
  btn.classList.remove('merge-btn--processing');
  btn.style.setProperty('--fill-pct', '0%');

  hide('progressBar');
  hide('progressLabel');
  // Real bug found via a user report + screenshot: a slow merge that had
  // armed the 12s "Still working…" hint (startLongOpHint in processor.js's
  // doProcess) left it stuck visible after success — this function hid the
  // progress bar/label directly instead of going through ui.js's own
  // hideProgress(), which is the only place that also calls
  // clearLongOpHint(). Same class of bug already fixed once for the batch
  // runner specifically (see processor.js:1955's comment) but not at this
  // shared, sitewide success handler — so it recurred for every other tool.
  clearLongOpHint();
  card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

  notifyToolSuccess(tool, { compressionReport, batchCompressSummary, confidence, atlasEri });

  // Per-file breakdown is genuinely useful to verify a small merge (which
  // files, what order, how many pages each) — but past a handful of files it
  // turns into an unreadable wall of text that inflates .success-top's height
  // and pushes everything below it (including #nextStepRow) past what
  // card.scrollIntoView({block:'nearest'}) actually brings into view, since
  // that call only guarantees the card's TOP is visible, not its full height.
  // Found via a real report: a 13-file merge made the Extract cross-sell
  // "disappear" — it was still there, just scrolled out of reach below a
  // dozen-file-name list nobody was going to read anyway.
  if (tool === 'merge' && pageCounts?.length > 1 && pageCounts.length <= 5) {
    const breakdown = pageCounts
      .map(f => `${f.name.replace(/\.pdf$/i, '')} (${f.pages}p)`)
      .join(' + ');
    const existingDesc = id('successDesc');
    if (existingDesc) existingDesc.textContent += ` — ${breakdown}`;
  }

  if (tool === 'merge' && blob.size > 10 * 1024 * 1024) {
    showToast(`📦 ${fmtSize(blob.size)} merged — consider compressing it to reduce size`, 6000);
  }

  _maybeShowPwaNudge();
}

// ── PWA install nudge ────────────────────────────────────────

function _maybeShowPwaNudge() {
  if (!_installPromptEvent) return;
  const nudge = id('pwaNudge');
  if (!nudge) return;
  nudge.style.display = 'flex';

  // onclick, not addEventListener: shown after every result, the nudge
  // gathered one listener per result, and one click called prompt() once per
  // listener — all but the first without the click's user activation
  // ("prompt() method must be called with a user gesture", Split: 3 people,
  // 2026-11-17). The event can prompt once, so it is let go at once.
  const btn = id('pwaNudgeBtn');
  if (btn) btn.onclick = () => {
    nudge.style.display = 'none';
    const ev = _installPromptEvent;
    _installPromptEvent = null;
    ev?.prompt();
  };

  const skip = id('pwaNudgeSkip');
  if (skip) skip.onclick = () => {
    nudge.style.display = 'none';
    _installPromptEvent = null;
  };
}


// ── Button handler ────────────────────────────────────────────

// Tools with a dedicated UI module that owns button, progress, and result
// entirely on their own. app.js must NOT call doProcess for these — doing so
// would fire _runStub (no registry runner) and show a "coming soon" toast.
//
// NOTE: registering in capture phase does NOT help when both listeners are on
// the same element (#mergeBtn). Order is determined by registration time, not
// phase. The guard below is the reliable fix.
//
// To add a new self-managed tool: append its key here + build its own UI module.
const SELF_MANAGED_TOOLS = new Set(['ocr', 'compare', 'pdf2pdfa', 'read']);

// "Remember my settings" — only tools with a registered presetFilter are
// eligible (see toolRegistrations.js). The checkbox lives in that tool's
// own options panel as #<tool>RememberCheck; each XOptions container is
// mounted in the DOM simultaneously (one visible at a time), so the id
// is tool-prefixed to avoid duplicate-id collisions across panels.
function _maybeSavePreset(tool, params) {
  const filter = getPresetFilter(tool);
  if (!filter) return;
  if (!id(`${tool}RememberCheck`)?.checked) return;
  const filtered = filter(params);
  if (filtered) savePreset(tool, filtered);
}

// A press on the button while the tool is still reading the file was turned
// away ("Analysing PDF…") and nothing started — the user had to press again
// (found 2026-10-28; the corpus run counted such files as refused). The press
// now waits for the reading to finish and goes through the same path. Another
// press, another file or another tool meanwhile drops the wait; so does a
// reading that never ends (5 min).
let _pressTicket = 0;
function _startWhenAnalysed(tool) {
  const ticket = ++_pressTicket;
  const files = selectedFiles.slice();
  const until = Date.now() + 5 * 60_000;
  const tick = () => {
    if (ticket !== _pressTicket || currentTool !== tool || Date.now() > until) return;
    if (selectedFiles.length !== files.length || selectedFiles.some((f, i) => f !== files[i])) return;
    if (collectToolParams(tool).params?.loading) { setTimeout(tick, 200); return; }
    _pressTicket++;
    _onMergeBtnClick();
  };
  setTimeout(tick, 200);
}

// A wait before the tool starts (the files' copies, their encryption check)
// shows on the button once it lasts past 150 ms: a press with no visible
// answer gets pressed again (Rage Click on #mergeBtn, 21 people in a week,
// analytics 2026-11-11). The tool sets its own state next; a stop before it
// (a password needed…) gets the button back.
async function _visiblyWait(promise) {
  let shown = false;
  const timer = setTimeout(() => { shown = true; setButtonProcessing(); }, 150);
  try { await promise; } finally {
    clearTimeout(timer);
    if (shown) setButtonReady(getLocalizedTool(TOOLS[currentTool]).btn);
  }
}

function _onMergeBtnClick() {
  const mode = id('mergeBtn').dataset.mode || 'process';
  if (mode === 'reset') {
    resetState();
    return;
  }

  if (SELF_MANAGED_TOOLS.has(currentTool)) return;

  // Deferred to next frame — same reasoning/pattern as showTool()'s own
  // rAF split ("keeps INP under 200ms"): none of collectToolParams/
  // _maybeSavePreset/tracking/doProcess's synchronous DOM work (button
  // state, progress bar, cancel button) needs to land in the SAME frame
  // as the click; letting the browser paint first (e.g. the button's own
  // :active state) before doing it measurably shrinks the click's input
  // delay. Real, measured: this click was the single slowest interaction
  // found in a throttled-CPU Playwright pass (88ms vs 0-16ms for every
  // other tested interaction), the only one in the app not already using
  // this pattern.
  requestAnimationFrame(async () => {
    if (isProcessing || id('mergeBtn').classList.contains('merge-btn--processing')) return;
    // A file the browser already refused to read: the same press would only
    // repeat the error (SPLIT-DFCC: 15 times in 3 s) — point to the file and
    // its "choose again" in the list instead.
    const unreadable = selectedFiles.find(f => f._unreadable);
    if (unreadable) { showToast(t('err_file_unreadable_marked', { name: unreadable.name }), 8000); return; }
    // The private copies still being made (files.js _keepCopy): a press right
    // after adding read the file itself, which an Android pick may no longer
    // give — "file_unreadable", copy=copying, 3 s after adding (jpg2pdf,
    // analytics 2026-11-11). Wait for them (a copy that fails takes its file
    // off the list with why); bounded, so a slow copy never blocks the tool.
    const copying = selectedFiles.filter(f => f._copyState === 'copying').map(f => f._copyDone);
    if (copying.length) await _visiblyWait(Promise.race([Promise.all(copying), new Promise(r => setTimeout(r, 15000))]));
    if (!selectedFiles.length) return;
    // A PDF that still needs its user password can't be processed: every
    // pdf-lib tool loads with ignoreEncryption, so compress/watermark/page
    // numbers/metadata silently returned a corrupt file (0 pages even with
    // the password) and rotate/split/pdf2jpg said "select at least one page"
    // (found by the corpus gate, 2026-09-30). Checked BEFORE the tool's own
    // validation so that misleading message never shows. Unlock is the one
    // tool meant to receive it; it caches _decryptedBuffer, which clears this.
    if (currentTool !== 'unlock') {
      await _visiblyWait(Promise.all(selectedFiles.map(f => f._encryptionCheck)));
      // Editing restrictions qpdf couldn't remove — out of memory on a stream
      // over ~4.5 MB (decryptPdf.js), no password asked. pdf.js opens such a
      // file itself, so the converters that only read it through pdf.js work
      // (checked one by one, 2026-10-25); the rest would write a file still
      // encrypted (Compress, Watermark, OCR's searchable PDF: unopenable) or
      // fail (Rotate, Split).
      const blocked = f => (f._needsPassword && !f._decryptedBuffer ? 'password'
        : !_READS_RESTRICTED.has(currentTool) && f._decryptFailed && !f._decryptedBuffer ? 'restrictions' : null);
      // A batch goes on without them: one locked file among 50 stopped all 50,
      // with a message naming none (2026-11-21). They are skipped and named
      // like any file that fails (processor.js _runBatch); all of them locked,
      // or one file, still stops here.
      selectedFiles.forEach(f => { f._batchSkip = null; });
      const reasons = selectedFiles.map(blocked);
      const batch = TOOLS[currentTool]?.batch && selectedFiles.length > 1;
      if (batch && reasons.some(r => !r)) {
        selectedFiles.forEach((f, i) => { f._batchSkip = reasons[i]; });
      } else if (reasons.includes('password')) {
        showToast(t('ocr_password_protected_inline'), 8000);
        trackToolNotice(currentTool, 'blocked_password');
        return;
      } else if (reasons.includes('restrictions')) {
        // a restricted file qpdf couldn't open (damaged): stopped with why —
        // and counted, it sent nothing before (a 243 MB textbook, 2026-12-05)
        showToast(t('err_restrictions_unremovable'), 10000);
        trackToolNotice(currentTool, 'blocked_restrictions');
        return;
      }
    }
    // A digitally signed PDF (C28): a tool that writes a new PDF makes a copy
    // whose signature is no longer valid — said before it runs, and nothing
    // starts until the user chooses to make the copy. Converters to another
    // format, and tools whose input isn't a PDF, don't ask.
    if (!_NO_SIGNED_PROMPT.has(currentTool)) {
      await Promise.all(selectedFiles.map(f => f._signatureCheck));
      const signed = selectedFiles.filter(f => f._signed && !f._signedAck);
      if (signed.length) {
        const ok = await confirmSignedCopy(signed.map(f => ({ name: f.name, certified: f._signed.certified })));
        trackToolNotice(currentTool, ok ? 'signed_pdf_copy' : 'signed_pdf_cancel');
        if (!ok) return;
        signed.forEach(f => { f._signedAck = true; });   // asked once per file
      }
    }
    // Registry dispatch — no more if-else per tool
    const tool = currentTool;
    let { params, error } = collectToolParams(tool);
    if (params?.cropProcessing) {
      const ticket = ++_pressTicket;
      const button = id('mergeBtn');
      setButtonProcessing();
      const applied = await params.cropProcessing;
      if (ticket !== _pressTicket || tool !== currentTool) return;
      setButtonReady(getLocalizedTool(TOOLS[tool]).btn);
      button.disabled = selectedFiles.length === 0;
      if (!applied || !selectedFiles.length) return;
      ({ params, error } = collectToolParams(tool));
    }
    if (error) {
      // still reading the file ("Analysing PDF…"): the press is kept, not lost
      if (params?.loading) _startWhenAnalysed(currentTool);
      showToast(error);
      return;
    }
    _pressTicket++;   // started: a press kept from the reading is done with
    _maybeSavePreset(currentTool, params);
    checkAndRecordConversion(currentTool, selectedFiles[0]);  // fire-and-forget
    trackToolStart(currentTool, selectedFiles.reduce((sum, f) => sum + (f.size || 0), 0));
    doProcess(currentTool, params);
  });
}

// ── Events ────────────────────────────────────────────────────

function initEvents() {
  // Landing pages use <a class="logo"> without id="logo" — skip SPA handler,
  // let the <a href> navigate normally. Use ?. to avoid crash on null.
  id('logo')?.addEventListener('click',   goHome);
  id('logo')?.addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    goHome();
  });

  document.querySelectorAll('[data-tool]').forEach(el => {
    // <body data-tool> is for routing only — never a click target.
    if (el.tagName === 'BODY') return;
    // <a> elements navigate via their href — nav links and standalone tool
    // cards that need their own page (draw-on-pdf, etc.). Only <div>/<button>
    // tool cards do SPA navigation.
    if (el.tagName === 'A') return;
    const handler = (e) => {
      if (e.type === 'keydown' && e.key !== 'Enter') return;
      e.preventDefault();
      showTool(el.dataset.tool, true);
    };
    el.addEventListener('click',   handler);
    el.addEventListener('keydown', handler);
  });

  id('mergeBtn')?.addEventListener('click', _onMergeBtnClick);
  // The tool's big button sits disabled until a file is added, and clicking
  // it did nothing at all — a dead button right under a new visitor's
  // cursor (CLAUDE.md UX rule 5). With no file, it opens the file picker.
  // A disabled button gets no click, but pointer events reach it (Chromium,
  // WebKit), and pointerup carries the user activation the picker needs.
  id('mergeBtn')?.addEventListener('pointerup', e => {
    if (!e.currentTarget.disabled || selectedFiles.length || e.button !== 0) return;
    id('fileInput').click();
  });

  const cancelBtn = id('cancelBtn');
  if (cancelBtn) cancelBtn.addEventListener('click', () => {
    trackToolCancel(currentTool);
    // A self-managed tool (e.g. Read) runs its own pipeline outside
    // doProcess()/js/worker.js — cancelProcess() only knows how to stop
    // that shared worker, so it can't cancel one of these. Use the tool's
    // own `cancel` registry hook when it declares one (see toolRegistry.js).
    const ownCancel = getToolDescriptor(currentTool)?.cancel;
    if (ownCancel) { ownCancel(); return; }
    cancelProcess(currentTool);
  });

  id('dropZone').addEventListener('click', e => {
    // Skip synthetic event from fileInput.click() itself bubbling back up.
    if (e.target === id('fileInput')) return;
    // Skip clicks on the choose-files label — the native <label for> association
    // already activated the input; calling .click() again causes a double-open
    // that immediately closes the picker (invisible bug on iOS).
    if (e.target.closest('#chooseFilesBtn')) return;
    // The 2nd and 3rd click of a double/triple click (a folder habit) opened
    // the picker again after each choice — 26 people in a week clicked the
    // zone three times in a second (Rage Click, analytics 2026-11-11).
    if (e.detail > 1) return;
    id('fileInput').click();
  });
  id('dropZone').addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    id('fileInput').click();
  });
  // chooseFilesBtn is a <label for="fileInput"> — the browser opens the picker
  // natively without any JS. No click handler needed here.
  // a click reaches the input however the picker is opened (the label, the zone)
  id('fileInput').addEventListener('click', () => _pickerNotice('picker_opened'));
  id('fileInput').addEventListener('cancel', () => _pickerNotice('picker_cancelled'));

  // Zone B: после первого файла
  document.addEventListener('pdfree:files-added', () => {
    // Analytics: once per attempt — from a tool opening, or a result, to the
    // next result — however many files come at once. It fired only when the
    // list held exactly one file, so Merge and JPG→PDF, whose files come
    // several at a time, counted 11 % and 9 % of opens adding one (Split 65 %,
    // 2026-10-25). Removing files and adding again is the same attempt.
    if (!_fileAddedThisAttempt && selectedFiles.length) {
      _fileAddedThisAttempt = true;
      trackFileAdded(currentTool, selectedFiles[0]?.size ?? 0);
    }
  });

  // A PDF→Excel result belongs to the file and number format it was made
  // with — a new file or format hides it until the next conversion. The
  // files stay (unlike "Process again"), so the next press converts them.
  function invalidateResult(tool) {
    ++_successGen;
    _freeResultUrl();
    hide('successCard');
    id('p2wLayoutOffer')?.remove();
    const button = id('mergeBtn');
    button.dataset.mode = 'process';
    button.textContent = getLocalizedTool(TOOLS[tool]).btn;
  }

  // Tool-specific UI init — dispatched through registry
  document.addEventListener('pdfree:files-added', () => {
    if (currentTool === 'pdf2excel') invalidateResult('pdf2excel');
    initToolOptions(currentTool, [...selectedFiles]);
  });

  // Real mobile bug found live (reported on 2 real devices, reproduced with
  // Playwright's iPhone 13 emulation + a real filechooser interaction —
  // setInputFiles() alone didn't surface it): #mergeBtn's position:sticky
  // (bottom: 16px, see css/components.css) pins it to a fixed VIEWPORT
  // position, not a document position. On a short mobile viewport, the
  // page's fixed preceding content (nav + hero + drop-zone + privacy badge)
  // happens to total almost exactly one viewport height — so right after
  // the FIRST file is added, #fileList renders into the exact same on-
  // screen band the sticky button is pinned to. The file gets added
  // correctly (confirmed via direct DOM inspection: real filename/size/page
  // count all present), it's just invisible AND untappable underneath the
  // button — from the user's perspective, tapping "Choose files" appeared
  // to do nothing. Scrolling the newly-populated list into view on the
  // FIRST add only (not on every subsequent add — that would yank the
  // viewport away from a user who's already scrolled down to review
  // options) is the standard fix for a sticky-bottom-CTA covering
  // just-added content. Not 'center': once a row grew a rotation toolbar
  // (Merge, #383) two rows centred reached under the button (the CI gate
  // mobile-sticky-overlap, 2026-12-19) — the list's bottom is put just
  // above the button's band; a list taller than the room shows its top.
  //
  // `e.detail.wasEmpty` (set by files.js's addFiles(), captured BEFORE its
  // push loop) — not `selectedFiles.length === 1` — because a first pick
  // that selects several files at once jumps straight from 0 to N, never
  // passing through exactly 1, which would silently skip the scroll on
  // exactly the multi-select-first-pick case real users hit.
  document.addEventListener('pdfree:files-added', (e) => {
    if (!e.detail?.wasEmpty) return;
    const list = id('fileList');
    if (!list) return;
    const bringIntoView = () => {
      const band = (id('mergeBtn')?.offsetHeight || 56) + 28;   // the sticky button, its 16 px and a margin
      const nav = document.querySelector('nav');
      const top = nav && /fixed|sticky/.test(getComputedStyle(nav).position) ? nav.getBoundingClientRect().bottom : 0;
      const r = list.getBoundingClientRect(), room = window.innerHeight - band;
      if (r.top >= top && r.bottom <= room) return;   // already in view, clear of the button
      window.scrollBy({ top: r.height <= room - top - 8 ? r.bottom - room : r.top - top - 8, behavior: 'smooth' });
    };
    // once the list is drawn, and again after the smooth scroll: what renders
    // around it (the file count line, a tool's options) moved it by ~40 px
    requestAnimationFrame(bringIntoView);
    setTimeout(bringIntoView, 700);
  });

  // Re-init after a file is removed so the active tool always uses the current files[0].
  // Without this, tools like OCR keep a stale _file reference to the removed file.
  document.addEventListener('pdfree:file-removed', () => {
    if (currentTool === 'pdf2excel') invalidateResult('pdf2excel');
    initToolOptions(currentTool, [...selectedFiles]);
    if (currentTool === 'compress' || currentTool === 'compress-email') {
      cancelCompressScan();
    }
    if (currentTool === 'merge') {
      cancelMergeScan();
    }
  });

  // Background compress scan: runs in worker as soon as a file is dropped,
  // so recommendations and preset auto-selection appear before the user clicks Compress.
  // Real race condition found while auditing this for the 2026-08-20/21
  // testing pass: startCompressScan(file) is async and can take real time
  // on a large file — if the user removes that file and drops a different
  // one before the scan resolves, the OLD file's scan (wrong page count,
  // wrong recommended preset, wrong encrypted badge) would render onto the
  // panel for the NEW file, since renderWorkerScanReport only checked that
  // the panel was visible, never that the report still matched the current
  // selection. Guarded by capturing the file reference before awaiting and
  // discarding the result if it no longer matches selectedFiles[0].
  document.addEventListener('pdfree:files-added', async () => {
    if (currentTool !== 'compress' && currentTool !== 'compress-email') return;
    const file = selectedFiles[0];
    if (!file) return;
    const report = await startCompressScan(file);
    if (report && selectedFiles[0] === file) renderWorkerScanReport(report, selectedFiles.length);
  });

  // Background merge page-count scan: runs as soon as files are added to the merge list,
  // so "contract.pdf · 2.4 MB · 12p" appears in the file list before the user clicks Merge.
  document.addEventListener('pdfree:files-added', async () => {
    if (currentTool !== 'merge') return;
    updateMergeDefaultFilename([...selectedFiles]);
    // a picture is one page — the page-count scan reads PDFs only
    for (const f of selectedFiles) if (f._mergePageCount == null && isMergeImage(f)) f._mergePageCount = 1;
    const unscanned = selectedFiles.filter(f => f._mergePageCount == null);
    if (unscanned.length === 0) return;
    const results = await startMergeBatchScan(unscanned);
    results.forEach(({ index, pageCount }) => {
      // Store unconditionally so 0-page/corrupt files don't retry on every files-added event
      if (unscanned[index]) unscanned[index]._mergePageCount = pageCount;
    });
    renderList(true);
  });

  // Re-init after silent owner-password decryption completes (files.js dispatches this).
  // First init ran before WASM finished — decrypted bytes weren't available yet.
  document.addEventListener('pdfree:file-decrypted', () => {
    initToolOptions(currentTool, [...selectedFiles]);
  });

  // Merge's process button depends partly on the shared watermark-removal toggle
  // (see files.js's _updateMeta) — refresh it the moment the toggle changes, not
  // just on the next file add/remove.
  document.addEventListener('pdfree:wm-remove-changed', () => renderList(true));
  // whether people reorder with the ↑/↓ buttons (#395) or by dragging — once each a page load
  const orderCounted = new Set();
  document.addEventListener('pdfree:merge-order-changed', e => {
    if (currentTool !== 'merge' || isProcessing) return;
    invalidateResult('merge');
    renderList(true);
    const via = e.detail?.via;
    if (via && !orderCounted.has(via)) {
      orderCounted.add(via);
      trackToolNotice('merge', via === 'buttons' ? 'order_buttons' : 'order_drag');
    }
  });
  // A file turned in Merge's list: the merged file shown no longer matches it,
  // and how many people turn a file says whether pages need it too (2026-12-11).
  document.addEventListener('pdfree:merge-file-rotated', e => {
    if (currentTool !== 'merge' || isProcessing) return;
    invalidateResult('merge');
    if (!e.detail?.undo) trackToolNotice('merge', e.detail?.page ? 'rotate_page' : 'rotate_file');
  });

  document.addEventListener('pdfree:image-convert-settings-changed', () => {
    if (currentTool === 'imageConvert' && !isProcessing) invalidateResult('imageConvert');
  });

  document.addEventListener('pdfree:excel-format-changed', () => {
    if (currentTool === 'pdf2excel' && !isProcessing) invalidateResult('pdf2excel');
  });

  // A tool asking to convert the same files again with a setting it just
  // changed (PDF to Word's keep-the-layout offer, pdf2wordUI.js): the result
  // goes, the files stay, and the conversion runs as a press would run it.
  document.addEventListener('pdfree:run-again', e => {
    if (currentTool !== e.detail?.tool || isProcessing || !selectedFiles.length) return;
    invalidateResult(currentTool);
    _onMergeBtnClick();
  });

  document.addEventListener('pdfree:success', e => _successUnlessLocked(e.detail));
  document.addEventListener('pdfree:open-tool', e => _openToolWithFiles(e.detail.tool, e.detail.files));

  // Cross-sell handoff: when user clicks a link with data-handoff and a result
  // PDF is still in memory, save it to IndexedDB before navigating so the
  // destination tool page can auto-load it without requiring a re-upload.
  document.addEventListener('click', e => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return; // let new-tab intent through
    const link = e.target.closest('a[data-handoff]');
    if (!link) return;
    if (link.classList.contains('handoff-link--busy')) { e.preventDefault(); return; } // already in flight
    // No result yet but the link carries the file in hand (Fill's "no
    // fields — use Draw on PDF"): the person would otherwise add it again.
    // A link that carries the input takes it even when a result exists:
    // JPG→PDF's scanner hint sends the photo, not the PDF made from it.
    const input  = 'handoffInput' in link.dataset && selectedFiles[0];
    const result = (input ? { blob: input, filename: input.name } : null) || _getResultForHandoff();
    if (!result) return;              // blob already revoked → normal navigation
    e.preventDefault();
    // A big merged/converted blob makes the IndexedDB write real, visible work
    // with no native progress event — kick+pulse (no fill, no real percent to
    // drive one) says "working" instead of leaving the click looking inert.
    // Always torn down by the navigation below, success or failure alike.
    link.classList.add('handoff-link--busy');
    link.setAttribute('aria-busy', 'true');
    if (link.dataset.crossSellTo) trackBehaviorCrossSell(currentTool, link.dataset.crossSellTo);
    saveHandoff(result.blob, result.filename, currentTool, link.href)
      .catch(() => {})               // IDB failure → still navigate
      .then(() => { location.href = link.href; });
  });

  // Compress scan findings arrive from worker mid-compression — update the
  // scan banner in #compressOptions with real data instead of the placeholder.
  document.addEventListener('pdfree:scan-report', e => {
    renderWorkerScanReport(e.detail.report, selectedFiles.length);
  });

  window.addEventListener('popstate', e => {
    if (e.state?.tool) showTool(e.state.tool, false);
    else goHome();
  });
}

// ── Intent search ────────────────────────────────────────────

// Tool order for chips: first slot changes based on pending file count
const CHIP_TOOLS_DEFAULT  = ['merge', 'compress', 'split', 'pdf2jpg', 'protect', 'pdf2word'];
const CHIP_TOOLS_ONE_FILE = ['compress', 'split', 'pdf2jpg', 'protect', 'merge'];
const CHIP_TOOLS_MULTI    = ['merge', 'compress', 'split', 'pdf2jpg', 'protect'];

function initSearch() {
  const searchEl    = id('toolSearch');
  const resultEl    = id('searchResult');
  const missEl      = id('searchMiss');
  const popularEl   = id('searchPopular');
  const srIcon      = id('srIcon');
  const srName      = id('srName');
  const srDesc      = id('srDesc');
  const srFileInput   = id('srFileInput');
  const srDropHint    = id('srDropHint');
  const srInfoLabel   = id('srInfoLabel');
  const srPendingFile = id('srPendingFile');

  // Hero drop zone refs
  const heroSection     = id('hero');
  const heroDetected    = id('heroDetected');
  const heroBanner      = id('heroBanner');
  const heroChipsLabel  = id('heroChipsLabel');
  const heroDropZone    = id('heroDropZone');
  const heroFileInput   = id('heroFileInput');
  const heroDropIdle    = id('heroDropIdle');
  const heroDropReady   = id('heroDropReady');
  const heroFileName    = id('heroFileName');
  const heroClearFile   = id('heroClearFile');
  const heroDropLabel   = id('heroDropLabel');
  const heroDropOr      = id('heroDropOr');
  const heroDropChoose  = id('heroDropChooseBtn');
  const searchOrLabel   = id('searchOrLabel');

  if (!searchEl) return;
  if (!heroDropZone) return;  // safety: only exists on homepage

  // Localize search result card strings
  searchEl.placeholder = t('search_placeholder');
  searchEl.setAttribute('aria-label', t('search_aria'));
  if (srDropHint)  srDropHint.textContent  = t('search_drop');

  // Localize hero drop zone strings
  if (heroDropLabel)  heroDropLabel.textContent  = t('hero_drop');
  if (heroDropOr)     heroDropOr.textContent     = t('hero_or');
  if (heroDropChoose) heroDropChoose.textContent = t('hero_drop_choose');
  if (searchOrLabel)  searchOrLabel.textContent  = t('hero_or_search');

  const lang  = document.documentElement.lang || 'en';
  // Merge two independent synonym sources into buildIndex()'s single
  // localeTags slot: hand-written per-locale synonyms (window.PDFREE_LOCALE
  // .search_tags, translator-curated) plus real SEO keyword research
  // (window.PDFREE_SEO_KEYWORDS, generated at build time from data/
  // tools-config.json's `keywords` field — see scripts/build.py's
  // _generate_search_keywords()) — so a long-tail phrase a user would also
  // type into Google (e.g. "merge pdf without uploading") finds the right
  // tool from the homepage search box too, not just short hand-written
  // synonyms. Neither source is required — both default to {} when a page
  // has nothing for the current language, same as before this merge.
  const seoKeywords = window.PDFREE_SEO_KEYWORDS?.[lang] || {};
  const localeTags  = { ...(window.PDFREE_LOCALE?.search_tags || {}) };
  for (const [key, phrases] of Object.entries(seoKeywords)) {
    localeTags[key] = [...(localeTags[key] || []), ...phrases];
  }
  const translationCard = document.querySelector('.tools-grid a[data-tool="translatePdf"]');
  const searchTools = {
    ...TOOLS,
    [TRANSLATE_PDF]: {
      implemented: true,
      icon: '🌐',
      title: 'Translate PDF',
      titles: { [lang]: translationCard?.querySelector('.tool-name')?.textContent },
      descs: { [lang]: translationCard?.querySelector('.tool-desc')?.textContent },
      tags: ['translate pdf', 'pdf translator', 'pdf translation', '翻译PDF', 'PDF翻譯'],
      btn: translationCard?.querySelector('.tool-name')?.textContent || 'Translate PDF',
      accept: '.pdf,application/pdf',
    },
    [COPY_MODE]: {
      implemented: true,
      title: 'Personalized PDF copies',
      titles: { 'zh-CN': '批量生成个性化 PDF', ru: 'Именные копии PDF' },
      desc: 'One PDF and a recipient list → one PDF per person',
      descs: {
        'zh-CN': '一个 PDF 加一份名单，为每人生成一份 PDF',
        ru: 'Один PDF и список имён → отдельный PDF для каждого',
      },
      tags: ['pdf mail merge', 'personalized pdf from excel', 'batch watermark', 'one pdf per recipient',
        '批量生成PDF', 'Excel名单生成PDF', '一人一份PDF', 'один pdf для каждого клиента', 'именные pdf из excel'],
    },
  };
  const index = buildIndex(searchTools, lang, localeTags);
  // A request in a script this page's language isn't written in — 编辑 or
  // 漂白 on the English page, Подпись there (2026-12-29) — is searched with
  // the synonyms of the languages that are (build.py ships them in
  // searchKeywords.js). Only for such a request — "pdf" would otherwise
  // half-match every "pdf转word" — and not on those languages' own pages.
  const SCRIPT_LOCALES = [[/[\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7A3]/, ['zh-CN', 'ja', 'ko']], [/[\u0400-\u04FF]/, ['ru']], [/[\u0600-\u06FF]/, ['ar']]];
  const _scriptIndex = new Map();
  const indexFor = q => {
    const locales = SCRIPT_LOCALES.find(([re, lcs]) => re.test(q) && !lcs.includes(lang))?.[1];
    if (!locales) return index;
    if (!_scriptIndex.has(locales)) {
      const tags = { ...localeTags };
      for (const lc of locales) {
        const more = { ...(window.PDFREE_SCRIPT_TAGS?.[lc] || {}) };
        for (const [key, phrases] of Object.entries(window.PDFREE_SEO_KEYWORDS?.[lc] || {})) {
          more[key] = [...(more[key] || []), ...phrases];
        }
        for (const [key, phrases] of Object.entries(more)) tags[key] = [...(tags[key] || []), ...phrases];
      }
      _scriptIndex.set(locales, buildIndex(searchTools, lang, tags));
    }
    return _scriptIndex.get(locales);
  };

  // ── Hero drop zone ──────────────────────────────────────────────
  let _pendingFiles     = null;
  let _pendingKind      = null;   // 'pdf' | 'image' — which flow _pendingFiles belongs to
  let _heroHintEl       = null;   // created once, reused
  let _bannerDismissed  = false;  // stays true once user closes banner this session

  // Hero accepts PDF or image, routing to the right tool by type. MIME type
  // is trusted first (reliable in Chromium/Firefox drag&drop and most file
  // pickers); extension is the fallback for the cases noted elsewhere in
  // this file where MIME can be empty (e.g. iOS PDFs).
  //
  // Real gap found via a live user report (Android/Redmi 8, hero "Choose
  // File"): this only recognized jpeg/png, while jpg2pdf's and
  // scanDocument's own accept lists (config.js) both already include
  // webp/heic/heif — a real photo in one of those formats got rejected as
  // 'mixed' right at the hero gate, before ever reaching either tool's own
  // (already-capable) pipeline. Broadened to match, plus a generic
  // image/* MIME fallback for any other browser-native-decodable format —
  // safe for both tools since their actual decode step (a plain <img> src)
  // never special-cases the format itself.
  const _isPdfFile   = f => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
  const _isImageFile = f => /^image\//.test(f.type) || /\.(jpe?g|png|webp|heic|heif|tiff?)$/i.test(f.name);
  // TIFF: only Images → PDF decodes it (js/tiffDecode.js) — Scan Document can't
  const _isTiffFile  = f => f.type === 'image/tiff' || /\.tiff?$/i.test(f.name);
  // Word to PDF is the first hero-reachable tool whose input isn't PDF or
  // image — MIME first, extension fallback (same pattern as the other two
  // predicates above), per CLAUDE.md's "hero routing checklist" for a new
  // raw input file type.
  const _isDocxFile  = f => f.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' || /\.docx$/i.test(f.name);
  // OFD e-invoices (发票, China's fixed-layout format): Pages per Sheet reads
  // them (ofdRender.js), and takes PDFs and photos beside them
  const _isOfdFile   = f => f.type === 'application/ofd' || /\.ofd$/i.test(f.name);
  // An Excel workbook or a CSV: Excel → PDF (2026-12-23)
  const _isSheetFile = f => /spreadsheetml|ms-excel\.sheet\.macroEnabled|^text\/(csv|tab-separated-values)$/.test(f.type) || /\.(xlsx|xlsm|csv|tsv)$/i.test(f.name);
  function _classifyHeroFiles(files) {
    if (files.every(_isPdfFile))   return 'pdf';
    if (files.every(_isImageFile)) return 'image';
    if (files.every(_isDocxFile))  return 'docx';
    if (files.every(_isSheetFile)) return 'sheet';
    if (files.some(_isOfdFile) && files.every(f => _isOfdFile(f) || _isPdfFile(f) || _isImageFile(f))) return 'ofd';
    return 'mixed';
  }

  id('heroBannerClose')?.addEventListener('click', () => {
    _bannerDismissed = true;
    if (heroBanner) heroBanner.hidden = true;
  });

  function _fmtSize(bytes) {
    return bytes < 1024 * 1024
      ? `${(bytes / 1024).toFixed(0)} KB`
      : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }

  function _showHeroDetected(files) {
    if (!heroDetected) return;

    heroDetected.innerHTML = '';

    const kind = _classifyHeroFiles(files); // 'mixed' can't reach here — _setHeroFiles rejects it first

    // Multi-file: summary card + type-appropriate recs grid
    if (files.length > 1) {
      const totalSize = files.reduce((s, f) => s + f.size, 0);
      const summary = document.createElement('div');
      summary.className = 'hero-det-card';
      const row = document.createElement('div');
      row.className = 'hero-det-row';
      const iconEl = document.createElement('span');
      iconEl.className = 'hero-det-icon';
      iconEl.textContent = kind === 'image' ? '🖼️' : '📄';
      const metaEl = document.createElement('div');
      metaEl.className = 'hero-det-meta';
      const nameEl = document.createElement('span');
      nameEl.className = 'hero-det-name';
      nameEl.textContent = t(kind === 'image' ? 'hero_multi_image_label' : kind === 'docx' ? 'hero_multi_docx_label' : kind === 'sheet' ? 'hero_multi_sheet_label' : kind === 'ofd' ? 'hero_multi_invoice_label' : 'hero_multi_pdf_label', { n: files.length });
      const sizeEl = document.createElement('span');
      sizeEl.className = 'hero-det-size';
      sizeEl.textContent = _fmtSize(totalSize);
      metaEl.append(nameEl, sizeEl);
      const changeBtn = document.createElement('button');
      changeBtn.type = 'button';
      changeBtn.className = 'hero-det-replace';
      changeBtn.textContent = 'Change';
      changeBtn.addEventListener('click', () => heroFileInput.click());
      row.append(iconEl, metaEl, changeBtn);
      summary.appendChild(row);
      heroDetected.appendChild(summary);
      heroDetected.appendChild(kind === 'image'
        ? _buildRecsGrid(files.some(_isTiffFile) ? ['jpg2pdf', 'imageConvert'] : ['jpg2pdf', 'imageConvert', 'scanDocument'], 'jpg2pdf')
        : kind === 'docx'
        ? _buildRecsGrid(['docx2pdf'], 'docx2pdf')
        : kind === 'sheet'
        ? _buildRecsGrid(['excel2pdf'], 'excel2pdf')
        : kind === 'ofd'
        ? _buildRecsGrid(['nup'], 'nup')
        : _buildRecsGrid(['merge', 'compress', 'protect', 'split'], 'merge'));
      heroDetected.hidden = false;
      return;
    }

    // Single file: card immediately, grid appended after scan (PDF only —
    // an image has nothing to scan, its recs grid is immediate too)
    const file = files[0];
    const card = document.createElement('div');
    card.className = 'hero-det-card';

    const row = document.createElement('div');
    row.className = 'hero-det-row';

    const iconEl = document.createElement('span');
    iconEl.className = 'hero-det-icon';
    iconEl.textContent = kind === 'image' ? '🖼️' : '📄';

    const metaEl = document.createElement('div');
    metaEl.className = 'hero-det-meta';
    const nameEl = document.createElement('span');
    nameEl.className = 'hero-det-name';
    nameEl.textContent = file.name;
    const sizeEl = document.createElement('span');
    sizeEl.className = 'hero-det-size';
    sizeEl.textContent = _fmtSize(file.size);
    metaEl.append(nameEl, sizeEl);

    const badgesEl = document.createElement('div');
    badgesEl.className = 'hero-det-badges';

    if (kind === 'image') {
      row.append(iconEl, metaEl);
      card.appendChild(row);
      heroDetected.appendChild(card);
      // A single photo is very plausibly "just photographed a document" —
      // scanDocument (crop/perspective-correct) is the better default there
      // than jpg2pdf (embeds the raw image as-is), but both stay one tap
      // away since we can't reliably tell camera-capture from gallery-pick.
      heroDetected.appendChild(files.some(_isTiffFile)
        ? _buildRecsGrid(['jpg2pdf', 'imageConvert'], 'jpg2pdf')
        : _buildRecsGrid(['scanDocument', 'imageConvert', 'jpg2pdf'], 'scanDocument'));
      heroDetected.hidden = false;
      return;
    }

    if (kind === 'ofd') {
      // an OFD e-invoice: nothing to pre-scan (pdf-lib can't read it); the
      // invoice tool reads it
      row.append(iconEl, metaEl);
      card.appendChild(row);
      heroDetected.appendChild(card);
      heroDetected.appendChild(_buildRecsGrid(['nup'], 'nup'));
      heroDetected.hidden = false;
      return;
    }

    if (kind === 'sheet') {
      // a workbook isn't a PDF: nothing to pre-scan, as for a .docx below
      row.append(iconEl, metaEl);
      card.appendChild(row);
      heroDetected.appendChild(card);
      heroDetected.appendChild(_buildRecsGrid(['excel2pdf'], 'excel2pdf'));
      heroDetected.hidden = false;
      return;
    }

    if (kind === 'docx') {
      // No _scanHeroFile() here — that path is PDF-specific (pdf-lib
      // PDFDocument.load()), would throw on a .docx. Nothing meaningful to
      // pre-scan for this tool anyway (same reasoning as docx2pdfUI.js's
      // own init — the conversion itself IS the analysis).
      row.append(iconEl, metaEl);
      card.appendChild(row);
      heroDetected.appendChild(card);
      heroDetected.appendChild(_buildRecsGrid(['docx2pdf'], 'docx2pdf'));
      heroDetected.hidden = false;
      return;
    }

    const loadingBadge = document.createElement('span');
    loadingBadge.className = 'hero-det-badge';
    loadingBadge.textContent = 'Analyzing…';
    badgesEl.appendChild(loadingBadge);

    const replaceBtn = document.createElement('button');
    replaceBtn.type = 'button';
    replaceBtn.className = 'hero-det-replace';
    replaceBtn.textContent = 'Replace';
    replaceBtn.addEventListener('click', () => heroFileInput.click());

    row.append(iconEl, metaEl, badgesEl, replaceBtn);
    card.appendChild(row);
    heroDetected.appendChild(card);
    heroDetected.hidden = false;

    _scanHeroFile(file, card, badgesEl);
  }

  async function _scanHeroFile(file, card, badgesEl) {
    try {
      await loadPdfLib();
      const { PDFDocument, PDFName, PDFRawStream } = window.PDFLib;
      const buf = await file.arrayBuffer();
      const pdf = await PDFDocument.load(buf, { ignoreEncryption: true });
      const pages       = pdf.getPageCount();
      const isEncrypted = pdf.isEncrypted;
      const hasForms    = pdf.catalog.has(PDFName.of('AcroForm'));

      // Detect scanned / image-dominant PDF (same heuristic as compressUI)
      let imageBytes = 0, imageCount = 0;
      pdf.context.enumerateIndirectObjects().forEach(([, obj]) => {
        if (!(obj instanceof PDFRawStream)) return;
        if (obj.dict.get(PDFName.of('Subtype'))?.toString() === '/Image') {
          imageBytes += obj.contents.length;
          imageCount++;
        }
      });
      const isScanned = imageCount > 0 && (imageBytes / file.size) > 0.5;

      if (!card.isConnected) return;
      badgesEl.innerHTML = '';

      const _badge = (text, mod) => {
        const b = document.createElement('span');
        b.className = 'hero-det-badge' + (mod ? ' hero-det-badge--' + mod : '');
        b.textContent = text;
        badgesEl.appendChild(b);
      };
      _badge(isScanned ? 'Scanned PDF' : 'Text PDF', isScanned ? 'scan' : '');
      _badge(`${pages} page${pages !== 1 ? 's' : ''}`);
      _badge(isEncrypted ? '🔒 Protected' : 'No password', isEncrypted ? 'warn' : 'ok');
      if (!isScanned) {
        _badge(hasForms ? 'Fillable form' : 'No forms', hasForms ? 'info' : 'ok');
        _badge('Not scanned', 'ok');
      }

      // Contextual recommendations grid
      let tools, bestMatch;
      if (isScanned) {
        tools = ['ocr', 'compress', 'split', 'pdf2jpg'];   bestMatch = 'ocr';
      } else if (hasForms) {
        tools = ['fill', 'protect', 'compress', 'pdf2word']; bestMatch = 'fill';
      } else if (isEncrypted) {
        tools = ['protect', 'compress', 'split', 'pdf2word']; bestMatch = null;
      } else {
        tools = ['compress', 'pdf2word', 'merge', 'split']; bestMatch = null;
      }

      heroDetected.appendChild(_buildRecsGrid(tools, bestMatch));
    } catch {
      if (!card.isConnected) return;
      badgesEl.innerHTML = '';
      const b = document.createElement('span');
      b.className = 'hero-det-badge';
      b.textContent = 'Could not analyze';
      badgesEl.appendChild(b);
      heroDetected.appendChild(_buildRecsGrid(['compress', 'pdf2word', 'merge', 'split'], null));
    }
  }

  function _buildRecsGrid(tools, bestMatchKey) {
    const REC_CTA = {
      compress:     'Compress',
      pdf2word:     'Convert to Word',
      merge:        'Merge',
      split:        'Split',
      ocr:          'Extract text',
      pdf2jpg:      'Export images',
      protect:      'Protect',
      fill:         'Fill form',
      jpg2pdf:      'Convert to PDF',
      scanDocument: 'Scan & Save',
      docx2pdf:     'Convert to PDF',
      nup:          'Print invoices',
      imageConvert: t('imagec_cta'),
    };
    const wrapper = document.createElement('div');
    const labelEl = document.createElement('p');
    labelEl.className = 'hero-chips-label';
    labelEl.textContent = "What's best to do with this file?";
    wrapper.appendChild(labelEl);
    const grid = document.createElement('div');
    grid.className = 'hero-recs';
    tools.forEach(key => {
      const tool = TOOLS[key];
      if (!tool) return;
      const isBest = key === bestMatchKey;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hero-rec-card' + (isBest ? ' hero-rec-card--best' : '');
      const iconEl = document.createElement('span');
      iconEl.className = 'hero-rec-icon';
      iconEl.textContent = tool.icon || '📄';
      const nameEl = document.createElement('span');
      nameEl.className = 'hero-rec-name';
      nameEl.textContent = key === 'imageConvert' ? getLocalizedTool(tool).title : tool.title;
      btn.append(iconEl, nameEl);
      if (isBest) {
        const matchEl = document.createElement('span');
        matchEl.className = 'hero-rec-match';
        matchEl.textContent = '⭐ Best Match';
        btn.appendChild(matchEl);
      }
      const ctaEl = document.createElement('span');
      ctaEl.className = 'hero-rec-cta';
      ctaEl.textContent = (REC_CTA[key] || tool.title) + ' →';
      btn.appendChild(ctaEl);
      btn.addEventListener('click', () => {
        if (_pendingFiles) showTool(key, true, _pendingFiles);
      });
      grid.appendChild(btn);
    });
    wrapper.appendChild(grid);
    return wrapper;
  }

  function _getHintEl() {
    if (!_heroHintEl) {
      _heroHintEl = document.createElement('p');
      _heroHintEl.className = 'hero-drop-zone__hint';
      _heroHintEl.addEventListener('click', () => {
        const key = _heroHintEl.dataset.toolKey;
        if (key && _pendingFiles) {
          trackChipClick(key, 'file-first');
          showTool(key, true, _pendingFiles);
        }
      });
      heroDropZone.appendChild(_heroHintEl);
    }
    return _heroHintEl;
  }

  function _setHeroFiles(files, source = 'drop') {
    const kind = _classifyHeroFiles(files);
    if (kind === 'mixed') {
      showToast(t('hero_mixed_files'));
      return;
    }
    _pendingFiles = files;
    _pendingKind  = kind;
    heroFileInput.value = ''; // reset so re-selecting the same file fires change
    heroDropIdle.hidden = true;
    heroFileName.textContent = files.length === 1
      ? t('hero_file_single', { name: files[0].name, size: _fmtSize(files[0].size) })
      : t('hero_file_multi',  { n: files.length });
    heroDropReady.hidden = false;
    heroDropZone.classList.add('has-file');
    if (heroSection) heroSection.classList.add('has-file');

    // Recommendation hint for multi-file context (clickable shortcut)
    const hintEl = _getHintEl();
    if (files.length > 1) {
      const recEntry = index.find(e => e.key === (kind === 'image' ? 'jpg2pdf' : kind === 'docx' ? 'docx2pdf' : kind === 'sheet' ? 'excel2pdf' : 'merge'));
      if (recEntry) {
        hintEl.textContent = t('hero_hint_multi', { tool: `${recEntry.icon} ${recEntry.displayName}` });
        hintEl.dataset.toolKey = recEntry.key;
        hintEl.style.cursor = 'pointer';
        hintEl.hidden = false;
      }
    } else {
      hintEl.hidden = true;
      hintEl.dataset.toolKey = '';
    }

    trackHeroFileSelect(files.length, source);
    if (heroBanner && !_bannerDismissed) heroBanner.hidden = false;
    if (heroChipsLabel) heroChipsLabel.hidden = true;
    _showHeroDetected(files);
    _renderChips();
    searchEl.focus();
  }

  function _clearHeroFiles() {
    _pendingFiles = null;
    _pendingKind  = null;
    heroDropIdle.hidden = false;
    heroDropReady.hidden = true;
    heroDropZone.classList.remove('has-file');
    if (heroSection) heroSection.classList.remove('has-file');
    if (heroBanner)     heroBanner.hidden     = true;
    if (heroChipsLabel) heroChipsLabel.hidden = true;
    if (heroDetected)   heroDetected.hidden   = true;
    heroFileInput.value = '';
    if (_heroHintEl) _heroHintEl.hidden = true;
    _renderChips();
    // Re-render result card if open: remove file name, restore "Choose File →"
    if (_activeResult) _applyResult(_activeResult);
  }

  heroFileInput.addEventListener('change', () => {
    // accept=".pdf,image/*" filters the OS picker, but a picker can still
    // return a mix (some let you multi-select across an "All files" toggle)
    // — _setHeroFiles rejects that explicitly rather than guessing.
    const files = Array.from(heroFileInput.files);
    if (files.length) _setHeroFiles(files, 'button');
  });

  heroClearFile.addEventListener('click', _clearHeroFiles);

  heroDropZone.addEventListener('dragover', e => {
    e.preventDefault();
    heroDropZone.classList.add('drag-over');
  });
  heroDropZone.addEventListener('dragleave', e => {
    if (!heroDropZone.contains(e.relatedTarget)) heroDropZone.classList.remove('drag-over');
  });
  heroDropZone.addEventListener('drop', e => {
    e.preventDefault();
    heroDropZone.classList.remove('drag-over');
    const allFiles = Array.from(e.dataTransfer.files);
    const files = allFiles.filter(f => _isPdfFile(f) || _isImageFile(f) || _isDocxFile(f) || _isOfdFile(f) || _isSheetFile(f));
    if (files.length) {
      _setHeroFiles(files, 'drop');
    } else if (allFiles.length) {
      // Previously a silent no-op — dropping e.g. a .docx just reset back to
      // idle with zero explanation. Real bug, found via drag&drop testing
      // (accept= only filters the native picker dialog, never drag&drop).
      // .docx itself is now a real supported hero input (Word to PDF) —
      // this toast now only fires for genuinely unsupported types.
      if (allFiles.some(isPresentationFile)) showToast(t('invalid_presentation'), 10000);
      else showToast(t('hero_unsupported_file'));
    }
  });

  // ── File picker (shown when multi-files + single-file tool clicked) ─
  function _showFilePicker(entry) {
    heroDropReady.hidden = true;

    const pick = document.createElement('div');
    pick.className = 'hero-drop-zone__pick';

    const label = document.createElement('p');
    label.className = 'hero-drop-zone__pick-label';
    label.textContent = `${entry.icon} ${entry.displayName} — ${t('hero_pick_which')}`;
    pick.appendChild(label);

    const filesRow = document.createElement('div');
    filesRow.className = 'hero-drop-zone__pick-files';
    _pendingFiles.forEach(file => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hero-drop-zone__pick-file';
      btn.textContent = file.name;
      btn.title = file.name;
      btn.addEventListener('click', () => {
        pick.remove();
        heroDropReady.hidden = false;
        trackChipClick(entry.key, 'file-first');
        showTool(entry.key, true, [file]);
      });
      filesRow.appendChild(btn);
    });
    pick.appendChild(filesRow);

    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'hero-drop-zone__pick-back';
    backBtn.textContent = t('hero_pick_back');
    backBtn.addEventListener('click', () => {
      pick.remove();
      heroDropReady.hidden = false;
    });
    pick.appendChild(backBtn);

    heroDropZone.appendChild(pick);
  }

  // ── Chips (re-rendered on file state change) ─────────────────────
  function _renderChips() {
    popularEl.innerHTML = '';
    const multiFiles = _pendingFiles && _pendingFiles.length > 1;
    const toolOrder = _pendingFiles
      ? (multiFiles ? CHIP_TOOLS_MULTI : CHIP_TOOLS_ONE_FILE)
      : CHIP_TOOLS_DEFAULT;

    toolOrder.forEach(key => {
      const entry = index.find(e => e.key === key);
      if (!entry) return;
      const chip = document.createElement('button');

      // Visual: when multi files, dim chips that don't support multi
      let cls = 'search-chip';
      if (_pendingFiles) cls += ' search-chip--active';
      if (multiFiles && !entry.multi) cls += ' search-chip--single-only';
      chip.className = cls;
      const singleSuffix = (multiFiles && !entry.multi)
        ? ` (${t('hero_chip_one_file')})`
        : '';
      chip.textContent = `${entry.icon} ${entry.displayName}${singleSuffix}`;

      chip.addEventListener('click', () => {
        if (_pendingFiles) {
          if (!entry.multi && _pendingFiles.length > 1) {
            // Single-file tool + multiple files → let user pick which file
            _showFilePicker(entry);
            return;
          }
          trackChipClick(key, 'file-first');
          showTool(key, true, _pendingFiles);
          return;
        }
        trackChipClick(key, 'search-first');
        searchEl.value = entry.displayName;
        _applyResult(entry);
      });
      popularEl.appendChild(chip);
    });
  }

  _renderChips();

  // ── Intent search ────────────────────────────────────────────────
  let _debounce = null;
  let _activeResult = null;

  // Narrowing candidate list: sits between the search input and the applied-
  // result card. A query can match several tools at once (e.g. "pdf2" or
  // "pdf to" plausibly means any of pdf2word/pdf2excel/pdf2ppt/pdf2md/
  // pdf2jpg) — rather than silently guessing one and hiding the rest, the
  // top guess is still applied to the result card below (so the fast path
  // — type, drop a file — stays instant for the common single-match case),
  // and every candidate is also listed here as a click-to-pick alternative.
  // The same element/rendering doubles as the empty-query-miss fallback:
  // when nothing matches at all, it's populated with the popular-tools
  // list instead of leaving the user looking at blank space.
  const candidatesEl = document.createElement('div');
  candidatesEl.className = 'search-candidates';
  candidatesEl.hidden = true;
  candidatesEl.setAttribute('role', 'listbox');
  candidatesEl.setAttribute('aria-label', t('search_candidates_label'));
  resultEl.insertAdjacentElement('beforebegin', candidatesEl);

  const MAX_CANDIDATES = 5;

  function _renderCandidates(entries, flow) {
    candidatesEl.innerHTML = '';
    const shown = entries.slice(0, MAX_CANDIDATES);
    if (!shown.length) { candidatesEl.hidden = true; return; }
    shown.forEach(entry => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'search-chip';
      chip.setAttribute('role', 'option');
      chip.textContent = `${entry.icon} ${entry.displayName}`;
      chip.addEventListener('click', () => {
        trackChipClick(entry.key, flow);
        searchEl.value = entry.displayName;
        _applyResult(entry);
        candidatesEl.hidden = true;
      });
      candidatesEl.appendChild(chip);
    });
    candidatesEl.hidden = false;
  }

  // Not while a Chinese/Japanese keyboard is still composing: its pinyin or
  // zhuyin ("bian'ji", "p'd", "PDF轉成ㄌ") was searched letter by letter —
  // "no results" flickering under the user, and each sent as a Search Miss
  // (the zh-CN misses were mostly these, 2026-10-13). compositionend runs
  // the search on the characters chosen.
  const _scheduleSearch = () => {
    clearTimeout(_debounce);
    _debounce = setTimeout(() => _runSearch(searchEl.value), 200);
  };
  searchEl.addEventListener('input', e => { if (!e.isComposing) _scheduleSearch(); });
  searchEl.addEventListener('compositionend', _scheduleSearch);

  // One Search Miss per request, sent when the person stops typing (3 s),
  // leaves the box or the page — not one per letter: "covert to m",
  // "covert to ma", … each went out (2026-11-28). missText keeps file names
  // and document text out of it.
  let _pendingMiss = null, _missTimer = null;
  const _sendMiss = () => {
    clearTimeout(_missTimer);
    if (_pendingMiss) trackSearchMiss(missText(_pendingMiss) ?? '(private)');
    _pendingMiss = null;
  };
  const _dropMiss = () => { clearTimeout(_missTimer); _pendingMiss = null; };
  searchEl.addEventListener('blur', _sendMiss);
  window.addEventListener('pagehide', _sendMiss);

  // A search in the address — pdfree.io/?q=compress — as the homepages'
  // WebSite markup tells search engines (SearchAction urlTemplate). Nothing
  // read it: Google crawled ?q={search_term_string} on three homepages and
  // found the plain page (2026-12-18). The literal template isn't a search.
  const _qParam = new URLSearchParams(location.search).get('q');
  if (_qParam && !/[{}]/.test(_qParam)) {
    searchEl.value = _qParam.slice(0, 100);
    _runSearch(searchEl.value);
  }

  function _runSearch(query) {
    const q = query.trim();
    if (q.length < 2) { _dropMiss(); _clearResult(); return; }

    const results = search(q, indexFor(q));
    if (results.length) {
      _dropMiss();
      trackSearchQuery(results.length);
      _applyResult(results[0]);
      // The list is for genuinely plausible alternatives, not every hit —
      // scores below 50 are the typo-tolerance/description tiers, which
      // exist so a real typo still resolves to *something*, but are too
      // weak to display as a second option once a confident (score ≥50)
      // match already exists (e.g. "merge" exact-matches merge at 100, but
      // also coincidentally fuzzy-matches "large" in compress-email's tags
      // at a distance of 2 — real but not worth surfacing next to a 100).
      const listable = results.filter(r => r.score >= 50);
      if (listable.length > 1) _renderCandidates(listable, 'search-candidate');
      else candidatesEl.hidden = true;
    } else {
      // "cl", "pd": a word still being typed, not a miss.
      if (q.length >= minQueryLength(q)) {
        _pendingMiss = q;
        clearTimeout(_missTimer);
        _missTimer = setTimeout(_sendMiss, 3000);
      } else _dropMiss();
      resultEl.hidden = true;
      _activeResult   = null;
      // A short/early query (e.g. still mid-word) isn't a real "miss" yet —
      // only label it as not-found once it's long enough to plausibly be a
      // finished, deliberate attempt. Either way, show the popular tools
      // instead of leaving the user looking at nothing.
      if (q.length >= 4) {
        missEl.textContent = t('search_miss', { q });
        missEl.hidden = false;
      } else {
        missEl.hidden = true;
      }
      const fallback = CHIP_TOOLS_DEFAULT.map(key => index.find(e => e.key === key)).filter(Boolean);
      _renderCandidates(fallback, 'search-fallback');
    }
  }

  function _applyResult(entry) {
    _activeResult = entry;
    const directLink = entry.key === COPY_MODE || entry.key === TRANSLATE_PDF;
    if (directLink) {
      srInfoLabel?.setAttribute('tabindex', '0');
      srInfoLabel?.setAttribute('role', 'link');
    } else {
      srInfoLabel?.removeAttribute('tabindex');
      srInfoLabel?.removeAttribute('role');
    }
    if (srDesc) srDesc.textContent = entry.desc || '';
    srFileInput.accept    = entry.accept || '.pdf,application/pdf';
    srFileInput.multiple  = !!entry.multi;

    // If user already has a file in the hero zone: fold the CTA into the title
    // itself (e.g. "🔄 Rotate PDF") — entry.btn already carries the icon prefix,
    // so hide the separate icon span to avoid showing it twice.
    if (_pendingFiles) {
      const label = _pendingFiles.length === 1
        ? `📄 ${_pendingFiles[0].name}`
        : `📄 ${_pendingFiles.length} PDFs`;
      if (srPendingFile) { srPendingFile.textContent = label; srPendingFile.hidden = false; }
      if (srIcon) srIcon.hidden = true;
      srName.textContent = entry.btn || t('search_start');
      if (srDropHint)  srDropHint.hidden = true;
    } else {
      if (srPendingFile) srPendingFile.hidden = true;
      if (srIcon) { srIcon.hidden = false; srIcon.textContent = entry.icon; }
      srName.textContent = entry.displayName;
      if (srDropHint)  srDropHint.hidden = false;
    }

    resultEl.hidden = false;
    missEl.hidden   = true;
  }

  function _clearResult() {
    resultEl.hidden = true;
    missEl.hidden   = true;
    candidatesEl.hidden = true;
    _activeResult   = null;
    if (srPendingFile) srPendingFile.hidden = true;
    if (srDropHint)  srDropHint.hidden = false;
  }

  // Whole info row (icon + name + desc) is a <label for="srFileInput"> — clicking
  // it opens the native file picker by default. When a file is already pending,
  // intercept and launch the tool directly instead of re-prompting for a file.
  if (srInfoLabel) {
    srInfoLabel.addEventListener('keydown', e => {
      if (e.key !== 'Enter' || ![COPY_MODE, TRANSLATE_PDF].includes(_activeResult?.key)) return;
      e.preventDefault();
      srInfoLabel.click();
    });
    srInfoLabel.addEventListener('click', e => {
      const key = _activeResult?.key;
      if ([COPY_MODE, TRANSLATE_PDF].includes(key) && (!_pendingFiles || _pendingFiles.length === 1)) {
        e.preventDefault();
        trackSearchSelect(key);
        _openToolWithFiles(key, _pendingFiles || []);
        return;
      }
      if (_pendingFiles && _activeResult) {
        e.preventDefault();
        if (!_activeResult.multi && _pendingFiles.length > 1) {
          _showFilePicker(_activeResult);
          return;
        }
        trackChipClick(_activeResult.key, 'file-first');
        _openToolWithFiles(_activeResult.key, _pendingFiles);
      }
    });
  }

  // File chosen via search result card (no pending file path)
  srFileInput.addEventListener('change', () => {
    const files = Array.from(srFileInput.files);
    srFileInput.value = ''; // reset so re-selecting the same file fires change again
    if (!files.length || !_activeResult) return;
    trackSearchSelect(_activeResult.key);
    _openToolWithFiles(_activeResult.key, files);
  });

  // Drag-and-drop on search result card drop zone
  srDropHint.addEventListener('dragover', e => {
    e.preventDefault();
    srDropHint.classList.add('drag-over');
  });
  srDropHint.addEventListener('dragleave', () => srDropHint.classList.remove('drag-over'));
  srDropHint.addEventListener('drop', e => {
    e.preventDefault();
    srDropHint.classList.remove('drag-over');
    const files = Array.from(e.dataTransfer.files).filter(f => f.type === 'application/pdf');
    if (!files.length || !_activeResult) return;
    trackSearchSelect(_activeResult.key);
    _openToolWithFiles(_activeResult.key, files);
  });

  // When files are loaded in the hero zone, intercept nav and featured-card
  // clicks so the tool opens inline with the pending files instead of
  // navigating away and losing them.
  // Tools with inline:false in config require dedicated-page HTML and
  // must always navigate (they are not intercepted here).
  document.addEventListener('click', e => {
    if (!_pendingFiles) return;
    const anchor = e.target.closest('a[data-tool]');
    if (!anchor) return;
    const tool = anchor.dataset.tool;
    if (!TOOLS[tool] || !TOOLS[tool].implemented) return;
    if (TOOLS[tool].inline === false) return;
    e.preventDefault();
    showTool(tool, true, _pendingFiles);
  }, true); // capture phase: runs before inline onclick, after analytics
}

// Tools that read a restricted PDF qpdf couldn't decrypt through pdf.js alone (see the guard in _onMergeBtnClick).
// Tools that only read a PDF through pdf.js (which decrypts by itself): they
// work on a restricted file qpdf couldn't decrypt — checked on a damaged one,
// 2026-10-30, the last four added then.
const _READS_RESTRICTED = new Set(['pdf2word', 'pdf2excel', 'pdf2ppt', 'pdf2jpg', 'pdf2md', 'cleanScan', 'mangaSplit', 'ereader']);
// Tools whose result isn't a new version of the PDF given (another format,
// or the input isn't a PDF): a digital signature doesn't concern them (C28).
// PDF/A is left out too: it finds an applied signature itself and refuses to
// convert (pdfaAnalyze), so asking "make the copy?" first would contradict it.
// Pages per Sheet makes sheets to print: a digital signature is never checked
// on paper, and every Chinese e-invoice is signed — the dialog stopped every
// run on the fapiao page (owner, 2026-12-04). It says so in a line instead
// (nupUI.js, nup_signed_note).
const _NO_SIGNED_PROMPT = new Set(['pdf2jpg', 'pdf2word', 'pdf2excel', 'pdf2ppt', 'pdf2md', 'compare', 'read', 'jpg2pdf', 'docx2pdf', 'scanDocument', 'pdf2pdfa', 'nup']);

// ── Initial routing ──────────────────────────────────────────

function initQuickEditEntry() {
  const entry = id('qeEntry');
  if (!entry) return;
  const buttons = [...entry.querySelectorAll('[data-qe-mode]')];
  const example = id('qeTryExample');
  selectQuickEditMode(new URLSearchParams(location.search).get('mode') === COPY_MODE ? COPY_MODE : 'edit');
  buttons.forEach(button => button.addEventListener('click', () => {
    if (button.getAttribute('aria-pressed') === 'true') return;
    selectQuickEditMode(button.dataset.qeMode, true);
    if (selectedFiles.length) initToolOptions('quickEdit', [...selectedFiles]);
  }));
  example.addEventListener('click', async () => {
    if (selectedFiles.length) {
      showToast(t('single_file_only'));
      return;
    }
    example.disabled = true;
    const lang = document.documentElement.lang;
    try {
      await loadPdfLib();
      const pdf = await window.PDFLib.PDFDocument.create();
      const page = pdf.addPage([460, 240]);
      page.drawText('Event invitation', { x: 36, y: 185, size: 24 });
      page.drawText('Recipient: SAMPLE NAME', { x: 36, y: 131, size: 16 });
      page.drawText('You are invited to our annual customer event.', { x: 36, y: 86, size: 13 });
      const bytes = await pdf.save();
      if (selectedFiles.length) return;
      const file = new File([bytes], 'sample-invitation.pdf', { type: 'application/pdf' });
      quickEditExamples.set(file, lang.startsWith('zh') ? '王晓明\n陈小雨' : lang === 'ru' ? 'Анна Иванова\nИван Петров' : 'Alex Morgan\nJamie Chen');
      selectQuickEditMode(COPY_MODE, true);
      addFiles([file]);
    } catch {
      showToast(lang.startsWith('zh') ? '无法打开示例，请重试。' : lang === 'ru' ? 'Не удалось открыть пример. Попробуйте ещё раз.' : 'Could not open the example. Please try again.');
    } finally {
      example.disabled = false;
    }
  });
}

// theme.js switched this page to the browser's language, or the person went
// back from such a switch: counted once, here, where analytics is loaded.
function _countLangSwitch() {
  try {
    const auto = JSON.parse(sessionStorage.getItem('pdfree-lang-auto') || 'null');
    if (auto && !auto.counted) {
      trackLangSwitch('auto', auto.fromLang, auto.to);
      sessionStorage.setItem('pdfree-lang-auto', JSON.stringify({ ...auto, counted: true }));
    }
    const back = JSON.parse(sessionStorage.getItem('pdfree-lang-back') || 'null');
    if (back) {
      trackLangSwitch('back', back.to, back.fromLang);
      sessionStorage.removeItem('pdfree-lang-back');
    }
  } catch { /* storage unavailable: not counted */ }
}

// The browser closed this tab under a run (js/cutShortRun.js): the page came
// back empty, and the person was told nothing.
function _sayCutShortRun() {
  const tool = takeCutShortRun();
  if (!tool) return;
  const msg = t('run_cut_short');
  const splitHelps = !['split', 'jpg2pdf', 'imageConvert', 'docx2pdf', 'excel2pdf'].includes(tool);   // a PDF in, and not Split itself
  showToast(splitHelps ? `${msg} ${t('too_large_tip_split')}` : msg, 20000);
  trackToolNotice(tool, 'cut_short');
}

document.addEventListener('DOMContentLoaded', () => {
  forgetStoredSignals();
  // opened as an installed app: a return, counted with nothing stored
  if (window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone) trackAppLaunch();
  _countLangSwitch();
  // Abandoned handoff cleanup (user clicked a cross-sell link, then never
  // landed on the destination page) — restoreHandoff() below only clears an
  // expired entry as a side effect of running on the CORRECT tool page, so
  // it can't be relied on alone to enforce the 5-minute TTL. Runs on every
  // page load, not just tool pages, so an abandoned blob never outlives its
  // TTL by more than "however long until the next page load" — see
  // handoff.js's own comment for the full reasoning.
  sweepExpiredHandoff().catch(() => {});
  // Detect tool via data-tool attribute or URL — both CSP-safe.
  const requestedTool = _detectTool();

  // Show #toolArea immediately on tool landing pages, before any other init.
  if (requestedTool) showToolPage();

  initFileListeners();
  initEvents();
  _sayCutShortRun();
  initRageClickDetection();
  _initPWA();
  _prefetchHeavyAssets();

  if (requestedTool && TOOLS[requestedTool]) {
    showTool(requestedTool, false);
    initQuickEditEntry();
    // Restore a handoff blob from the previous tool page (if any).
    // IDB resolves asynchronously — by then showTool's RAF has already run,
    // so addFiles() fires into a fully-initialised tool UI.
    restoreHandoff().then(handoff => {
      if (!handoff) return;
      const type = handoff.blob.type || 'application/pdf';
      const file = new File([handoff.blob], handoff.filename, { type });
      requestAnimationFrame(() => {
        addFiles([file]);
        // a photo opens the scanner's crop review straight away — that says it
        if (type === 'application/pdf') showToast(`📂 PDF ready — continue without re-uploading`);
        // the session id is per page load: this ties the scan to the hint's click
        else trackToolNotice(requestedTool, `photo_from_${handoff.sourceTool}`);
      });
    }).catch(() => {});
  } else {
    showHomePage();
    initSearch();
    initHomepageEngagement();
    window.scrollTo({ top: 0, behavior: 'instant' });
  }
});

// ── Lazy prefetch of heavy assets ────────────────────────────
// pdf.js's worker (1.4 MB) and library (~400 KB) are NOT loaded
// on page start. They are prefetched with requestIdleCallback so the
// browser downloads them in the background when the CPU is idle,
// after the critical path (FCP, LCP) is done.
// This gives 2-3s faster First Contentful Paint on 3G/4G while
// ensuring the assets are already cached when the user opens a PDF tool.

function _prefetchHeavyAssets() {
  if (!('requestIdleCallback' in window)) return;  // Safari 15- fallback: just skip
  requestIdleCallback(() => {
    // Resolve absolute URL to /js/ folder regardless of current page location.
    // CRITICAL for localized subfolders — without this, prefetch hits /de/js/...
    const baseUrl = new URL('./', import.meta.url).toString();
    // Prefetch via <link rel="prefetch"> — tells browser to fetch when idle,
    // but not execute. The actual loading is triggered by _ensurePdfJs() / loadPdfJs().
    // the worker of the pdf.js js/pdfjsLoader.js loads — not the 3.11 file
    // kept beside it for cached old loaders (it would be a wasted 1 MB)
    for (const path of [
      'vendor/pdfjs-4.10.38/pdf.worker.min.js',
    ]) {
      try {
        const link = document.createElement('link');
        link.rel  = 'prefetch';
        link.href = baseUrl + path;
        link.as   = 'script';
        document.head.appendChild(link);
      } catch { /* non-critical */ }
    }
  }, { timeout: 3000 });
}

// ── PWA Install prompt ────────────────────────────────────────
// Capture the browser's beforeinstallprompt and show our own
// tasteful prompt after the first successful tool use.
// We never show it on first visit — only after demonstrated value.

let _installPromptEvent = null;

// ── Direct version-mismatch check ───────────────────────────────
// Complementary to the Service-Worker-lifecycle-based update path in
// _initPWA() below (controllerchange + reg.update() on focus/pageshow/
// timer) — this checks "does the server's actual current build differ
// from what I'm running" directly, instead of inferring staleness from
// SW events. Built after a real 2026-09 report where the SW-lifecycle
// path didn't detect/apply an update even across a genuine full app
// close+reopen on an Android Chrome PWA — the SW mechanism assumes
// register()'s update check and controllerchange always fire reliably,
// which isn't universally true in practice on every real device.
//
// `<meta name="pdfree-build">`'s content is the SAME cache_version hash
// baked into every page at build time (scripts/build.py's _inject_hashes,
// __CACHE_VERSION__ token — the one that already covers every js/*.js +
// css/*.css + sw.js + HTML-shell change, not just app.js) — compared
// against a freshly fetched dist/version.json, which carries the actual
// current deploy's own cache_version. The `?t=` query param (not just
// `cache: 'no-store'`) is required to actually get a fresh answer: a
// Service Worker's fetch handler gets first refusal on every same-origin
// request regardless of the page's own cache option, and version.json
// isn't in STATIC_ASSETS, so an old SW's cacheFirst() strategy would
// cache the FIRST check's response and keep serving that same stale
// answer forever after — a unique query string guarantees a real cache
// miss (and therefore a real network fetch) on every single check.
function _currentBuildVersion() {
  return document.querySelector('meta[name="pdfree-build"]')?.content || null;
}

async function _checkVersionMismatch() {
  if (isProcessing) return;  // never yank a file mid-conversion
  const current = _currentBuildVersion();
  if (!current) return;
  try {
    const res = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    if (!data.cache_version || data.cache_version === current) return;

    // Reload once per detected target version, not on every check — if
    // we're STILL mismatched after that reload, the SW itself is stuck
    // (this exact check would otherwise loop reload→detect→reload
    // forever). sessionStorage (not a module variable) so the guard
    // survives the reload it's guarding against, and clears itself on a
    // genuine fresh session.
    const attemptKey = 'pdfree_version_reload_attempted';
    let alreadyTried = false;
    try { alreadyTried = sessionStorage.getItem(attemptKey) === data.cache_version; } catch { /* storage blocked — treat as not-yet-tried */ }
    if (alreadyTried) {
      _showUpdateBanner(null);
      return;
    }
    try { sessionStorage.setItem(attemptKey, data.cache_version); } catch { /* storage blocked — reload still proceeds, just without loop protection */ }

    // A bare reload() is not enough: it fires a 'navigate' fetch event, and
    // sw.js's navigateFallback() returns a cached HTML response IMMEDIATELY
    // when one exists — the fresh fetch only updates the cache silently for
    // NEXT time. If an old SW is still in control with a stale cache, reload()
    // alone can re-serve the exact same stale page. Unregister the SW and
    // wipe Cache Storage first so the reload's navigate request has nothing
    // stale left to hit and goes straight to the network.
    try {
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map(r => r.unregister()));
      }
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map(k => caches.delete(k)));
      }
    } catch { /* best-effort — reload proceeds regardless */ }

    window.location.reload();
  } catch { /* offline/blocked — never let this break the app */ }
}

function _initPWA() {
  // Register service worker
  if ('serviceWorker' in navigator) {
    // Capture BEFORE registration — distinguishes first-install from update.
    // On first install: controller is null → hadController = false → no reload.
    // On update: controller already exists → hadController = true → reload.
    const hadController = !!navigator.serviceWorker.controller;

    // SW uses skipWaiting() so it activates immediately (no "waiting" phase).
    // controllerchange fires when the new SW takes over all tabs via clients.claim().
    // This is the reliable signal to reload and serve fresh files.
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) return;  // first-time install, not an update
      if (isProcessing) {
        // User is mid-operation — show banner, let them choose when to reload
        _showUpdateBanner(null);
      } else {
        window.location.reload();
      }
    });

    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then(reg => {
      // Fallback: show banner if a waiting SW already exists on page load
      // (can happen if skipWaiting() was not in the older SW version)
      if (reg.waiting && navigator.serviceWorker.controller) {
        _showUpdateBanner(reg);
      }

      // The browser only checks '/sw.js' for a new version on navigation —
      // a tab left open for hours/days (no reload, no new nav) can sit on a
      // stale worker indefinitely, since nothing here re-triggers the check.
      // A real report: merge-pdf silently doing nothing on both Windows
      // Chrome and Mac Safari, but working fine in a fresh incognito window
      // — same stale-SW shape on two unrelated engines/OSes, ruled out as
      // an app bug once it reproduced on neither Chromium nor WebKit here.
      // Re-check whenever the tab regains focus (the common "left it open,
      // came back later" case) and on a slow interval as a backstop for
      // tabs that are simply never backgrounded.
      //
      // visibilitychange alone is not enough for an installed PWA
      // (manifest.json display:"standalone"): iOS/WebKit has long-standing
      // bugs where visibilitychange does not reliably fire when a
      // home-screen web app is resumed from the app switcher — the page
      // never re-visible-izes from the SW's point of view, so it can sit on
      // a stale worker indefinitely even though the user is actively using
      // it. Real report (2026-09): a user on iOS said the site worked fine
      // in a fresh incognito tab (nothing to be stale) but stayed stale in
      // both the installed PWA and the regular (non-incognito) browser tab
      // — exactly the shape this gap produces. pageshow/focus fire more
      // reliably across engines and cover both the installed-PWA and the
      // plain-backgrounded-tab case as extra signals, not replacements.
      // Debounced to avoid 2-3 of these events firing back-to-back on a
      // single app-switch and issuing redundant network checks.
      let _lastRecheck = 0;
      const _recheckForUpdate = () => {
        const now = Date.now();
        if (now - _lastRecheck < 5000) return;
        _lastRecheck = now;
        reg.update().catch(() => {});
        _checkVersionMismatch();
      };
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') _recheckForUpdate();
      });
      window.addEventListener('pageshow', _recheckForUpdate);
      window.addEventListener('focus', _recheckForUpdate);
      // 30 min backstop for tabs that are simply never backgrounded.
      // Codebase convention here is self-rescheduling setTimeout, not
      // setInterval (see eslint globals — setInterval isn't allow-listed).
      (function _scheduleRecheck() {
        setTimeout(() => { _recheckForUpdate(); _scheduleRecheck(); }, 30 * 60 * 1000);
      })();
      // Also run once immediately — a real 2026-09 report showed the
      // SW-lifecycle path above (register()'s own update check +
      // controllerchange) can fail to detect/apply an update even across a
      // genuine full app close+reopen on Android Chrome PWA (not just the
      // iOS visibilitychange gap this file already documents) — the user
      // force-closed the installed app from the recent-apps switcher and
      // relaunched it, and a bug from an earlier, already-fixed deploy was
      // still reproducing. _checkVersionMismatch() below is a direct,
      // SW-independent check ("does the server's actual current build
      // differ from what I'm running") rather than inferring staleness
      // from SW events that, per this report, aren't universally reliable
      // — worth running on the very first load, not just later triggers.
      _checkVersionMismatch();

      // ── Share Target: retrieve file sent via OS share sheet ─
      const sharedUuid = new URL(location.href).searchParams.get('shared');
      if (sharedUuid && navigator.serviceWorker.controller) {
        history.replaceState(null, '', location.pathname);
        _retrieveSharedFile(sharedUuid);
      }
    }).catch(err => console.warn('[SW] Registration failed:', err));
  }

  // ── File Handler API (launchQueue) — open PDFs clicked in OS ─
  if ('launchQueue' in window) {
    window.launchQueue.setConsumer(async launchParams => {
      if (!launchParams.files.length) return;
      try {
        const files = await Promise.all(launchParams.files.map(h => h.getFile()));
        if (files.length) addFiles(files);
      } catch { /* file handle revoked or permission denied */ }
    });
  }

  // Capture the deferred install prompt
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    _installPromptEvent = e;
    trackInstallPrompt('available');
  });

  window.addEventListener('appinstalled', () => {
    _installPromptEvent = null;
    trackInstallPrompt('accepted');
    id('pwaPrompt')?.remove();
  });
}

// ── Update banner ─────────────────────────────────────────────

function _showUpdateBanner(reg) {
  const banner = id('swUpdateBanner');
  if (!banner || banner.dataset.shown) return;
  banner.dataset.shown = '1';
  banner.style.display = 'flex';

  id('swUpdateNow')?.addEventListener('click', () => {
    banner.style.display = 'none';
    if (reg?.waiting) {
      // Older path: SW is waiting — tell it to skip waiting, then reload on controllerchange
      reg.waiting.postMessage({ type: 'SKIP_WAITING' });
      navigator.serviceWorker.addEventListener('controllerchange',
        () => location.reload(), { once: true });
    } else {
      // New path: SW already activated (skipWaiting in install) — just reload
      location.reload();
    }
  }, { once: true });

  id('swUpdateLater')?.addEventListener('click', () => {
    banner.style.display = 'none';
  }, { once: true });
}

// ── Share Target file retrieval ───────────────────────────────

function _retrieveSharedFile(uuid) {
  const channel = new MessageChannel();
  channel.port1.onmessage = ({ data }) => {
    if (data.files?.length) addFiles(data.files);
  };
  navigator.serviceWorker.controller.postMessage(
    { type: 'GET_SHARED_FILE', uuid },
    [channel.port2]
  );
}

// ── Global error handlers ────────────────────────────────────
// Catches errors that no individual try/catch handles — worker crashes,
// CDN load failures, unexpected exceptions. Closed over `currentTool`
// so no window global needed.
// Each distinct error is tracked once per page load, with its message: a
// repeating one (Tesseract throwing per failed job) sent 714 bare 'js_error'
// events from one session and drowned every error metric, with nothing to say
// what it was (2026-10-09).
const _trackedErrors = new Set();
function _trackUncaught(kind, message, where = '') {
  // which script a worker couldn't load — past the 80 characters Chrome's
  // own words take ("…importScripts' on 'WorkerGlobalScope': The script at …")
  const script = String(message || '').match(/importScripts'.*?script at '(?:https?:\/\/[^/]+)?([^']+)'/);
  const type = (script ? `${kind}: importScripts failed: ${script[1].slice(0, 80)}` : `${kind}: ${String(message || '').slice(0, 80)}`) + where;
  if (_trackedErrors.has(type)) return;
  _trackedErrors.add(type);
  trackToolError(currentTool, type);
}
// A rejection with something other than an Error: its kind, the names of its
// fields and an event-like `type` — never the other values (a file name could
// be one). "[object Object]" alone was the top N-up error for a week
// (10 people) and said nothing (2026-11-11).
function _describeReason(reason) {
  // a file that stopped being readable: where its private copy stood (files.js
  // _copyState) — the only clue to which read failed (Split, Android, 2026-11-11)
  if (reason?.name === 'NotReadableError') return `NotReadableError [copy=${selectedFiles.map(f => f._copyState || 'none').join(',')}]`;
  if (reason?.message) return reason.message;
  if (reason === null || typeof reason !== 'object') return reason;
  const kind = reason.constructor?.name || 'Object';
  let keys = [];
  try { keys = Object.keys(reason).slice(0, 6); } catch { /* exotic object */ }
  return `${kind} {${keys.join(',')}}` + (reason.type ? ` type=${String(reason.type).slice(0, 20)}` : '');
}
// Which file and line of our own code a rejection came from (privacy page:
// "which file and line of PDFree's own code"): the first frame of its stack, or
// of the Error inside a `{ error }` object, as "nupUI.js:74" — never a path,
// never another site's script. Two N-up errors (2026-11-14) — one at page
// load with no file, one a file that stopped being readable — couldn't be
// traced from their text alone.
function _whereFrom(reason) {
  const stack = String(reason?.stack || reason?.error?.stack || '');
  for (const line of stack.split('\n')) {
    const m = line.match(/((?:https?:|blob:)[^\s()]+?):(\d+):\d+/);
    if (!m) continue;
    if (!_isOwnScript(m[1])) return ' @external';
    return ` @${m[1].split(/[/?#]/).filter(Boolean).pop()}:${m[2]}`;
  }
  return '';
}
window.addEventListener('unhandledrejection', event => {
  console.error('[PDFree] Unhandled rejection:', event.reason);
  _trackUncaught('unhandled_rejection', _describeReason(event.reason), _whereFrom(event.reason));
});

// Where an uncaught error came from: our own files (/js/, a worker's blob:)
// and the libraries we load from CDNs are ours; any other script — one a
// browser or an extension puts into the page — is 'external_script'. A
// browser's own script that calls eval, which the page's CSP refuses, was
// the top tool error for a week (13 people, Chinese desktop "Chrome" on the
// manga page) while the same people kept using the tool (2026-10-22).
// No source given (a worker's failure, a cross-origin "Script error.") stays
// ours, as before — except an eval the page's CSP refused: a script the
// browser runs in the page has no source (tested: its EvalError reaches us
// with filename ""), and nothing of ours calls eval (a library of ours would
// come with its file).
const _CDN_SCRIPT_RE = /^https:\/\/(cdnjs\.cloudflare\.com|cdn\.jsdelivr\.net|unpkg\.com|esm\.sh)\//;
function _isOwnScript(file) {
  if (!file) return true;
  try {
    const u = new URL(file, location.href);
    return u.protocol === 'blob:' || (u.origin === location.origin && u.pathname.includes('/js/')) || _CDN_SCRIPT_RE.test(u.href);
  } catch { return true; }
}
window.addEventListener('error', event => {
  if (!event.message) return;          // some browser events fire without message
  console.error('[PDFree] Uncaught error:', event.message);
  const external = !_isOwnScript(event.filename) || (!event.filename && /^Uncaught EvalError/.test(event.message));
  const where = !external && event.filename
    ? ` @${String(event.filename).split(/[/?#]/).filter(Boolean).pop()}:${event.lineno || 0}` : '';
  _trackUncaught(external ? 'external_script' : 'js_error', event.message, where);
});

