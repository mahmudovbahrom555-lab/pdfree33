// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// ============================================================
//  analytics.js — Privacy-first analytics via Workers Analytics Engine
//
//  🎯 Сверх ТЗ:
//  1. File size buckets ("< 1 MB", "1–10 MB", "10–50 MB", "> 50 MB")
//     вместо точных цифр — никаких fingerprinting-рисков.
//  2. Все события через один helper _track() — единая точка,
//     если транспорт снова сменится, менять только его.
//  3. Tool timings — замеряем сколько секунд заняла обработка
//     (rounded to nearest 5s) — помогает понять performance.
//  4. Graceful: сетевая ошибка / отсутствие бэкенда — молча
//     ничего не делает, никогда не ломает приложение.
//
//  Transport: fire-and-forget POST to /api/analytics (same-origin
//  Cloudflare Worker route), which relays to Workers Analytics Engine
//  via env.ANALYTICS.writeDataPoint() — see src/index.js. Replaced the
//  previous Plausible integration (paid service); Analytics Engine has
//  no client-side JS API, so every event now needs this server round-
//  trip instead of a direct window.plausible() call.
// ============================================================

import { getLang } from './config.js';
import { safetyReportProps, safetyResultProps, safetyErrorType } from './safetyAnalytics.js';
import { visitSource } from './visitSource.js';
import { markRun, unmarkRun } from './cutShortRun.js';

// Ephemeral, in-memory-only grouping key — generated fresh on every page
// load, never written to localStorage/sessionStorage/cookies, never sent
// anywhere except as an opaque value on this page load's own events. Not a
// persistent user ID: it can't be linked across page loads or devices and
// identifies nothing about the person — it only answers "did these two
// events, within this one visit, come from the same tab" (e.g. did a
// Tool Error get followed by a Tool Success). Falls back to Math.random()
// for browsers without crypto.randomUUID (older Safari).
const _sessionId = (typeof crypto !== 'undefined' && crypto.randomUUID)
  ? crypto.randomUUID()
  : Math.random().toString(36).slice(2);

/** Rounded size bucket for privacy-safe reporting */
function _sizeBucket(bytes) {
  if (!bytes || bytes <= 0)        return 'unknown';
  const mb = bytes / 1048576;
  if (mb < 1)   return '< 1 MB';
  if (mb < 10)  return '1–10 MB';
  if (mb < 50)  return '10–50 MB';
  return '> 50 MB';
}

/** Round duration to nearest 5 seconds for privacy */
function _roundDuration(ms) {
  const s = Math.round(ms / 1000);
  return Math.round(s / 5) * 5;
}

/** Custom event wrapper — fire-and-forget, never throws into the caller */
function _track(eventName, props = {}) {
  try {
    if (typeof window === 'undefined') return;
    // Automated browsers (Playwright/Puppeteer/Selenium set navigator.webdriver)
    // are not users: the corpus gate and e2e runs against production added
    // ~300 fake Merge "Tool Success" events in one week (2026-10-01 cross-sell
    // re-check), and automated bots would skew the numbers the same way. A test
    // that must see a real event can override the flag in an init script:
    // Object.defineProperty(navigator, 'webdriver', { get: () => false }).
    // An AI agent's cloud browser may be automated too (2026-11-24): Tool Open
    // and Tool Success still go out, marked, and the server keeps them only
    // when the request is signed by an agent (src/index.js _classifyAgent).
    if (navigator.webdriver) {
      if (eventName !== 'Tool Open' && eventName !== 'Tool Success') return;
      props = { ...props, x_webdriver: 'yes' };
    }
    // locale/session first — no caller ever passes these explicitly, but
    // this keeps the merge order intentional rather than accidental.
    const fullProps = { locale: getLang(), session: _sessionId, ...props };
    if (typeof fetch === 'function') {
      fetch('/api/analytics', {
        method: 'POST',
        // delivered after the page is gone too (Tool Leave, sent as it closes)
        keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event: eventName, props: fullProps }),
      }).catch(() => { /* offline/adblock/etc — never let this break the app */ });
    }
    // In development, log to console instead
    if (window._pdfreeDevMode) {
      console.info(`[Analytics] ${eventName}`, fullProps);
    }
  } catch { /* Never let analytics break the app */ }
}

// ── Per-tool timing ───────────────────────────────────────────
const _timers = {};

// Tool Leave (from 2026-11-18): the page was closed, or left, while a tool
// worked — after Tool Start, before its success, error or cancel. Numbers
// only: the progress it had reached (x_pct, to the nearest 10 — OCR: 10 the
// language, 10–50 the pages, 95 the file; double1) and the seconds since the
// press (x_after_s, to 5 s; double2). Without it, three people who pressed
// OCR and got nothing — no result, no error, no cancel — left no trace of
// where they gave up (2026-11-17).
function _progressPct() {
  const fill = typeof document !== 'undefined' && document.getElementById('progressFill');
  return Math.round((parseFloat(fill?.style.width) || 0) / 10) * 10;
}
if (typeof globalThis.window?.addEventListener === 'function') {   // none in Node; tests stub a bare window
  window.addEventListener('pagehide', () => {
    for (const tool of Object.keys(_timers)) {
      _track('Tool Leave', { tool, x_pct: _progressPct(), x_after_s: _roundDuration(performance.now() - _timers[tool]) });
    }
    unmarkRun();   // left by the person, not cut short by the browser
    if (_lastTool && !_fileAdded && !Object.keys(_timers).length) {
      _track('Left Without File', { tool: _lastTool, x_open: _openBand(performance.now() - _openedAt), x_drop_seen: _dropSeen ? 'yes' : 'no', x_tools: String(_toolsOpened) });
    }
  });
  window.addEventListener('pageshow', e => { const tool = Object.keys(_timers)[0]; if (e.persisted && tool) markRun(tool); });
}
// the run's mark goes with the last run still going (js/cutShortRun.js)
function _runEnded() { if (!Object.keys(_timers).length) unmarkRun(); }
const _inputs = {};   // tool → bytes in, from trackToolStart (no caller passed a size: every success said "unknown")

/**
 * Call when a tool becomes visible to the user (step 1 of the funnel).
 * Plausible funnel: Tool Open → File Added → Tool Start → Tool Success/Cancel/Error
 */
let _lastTool = '';   // the tool whose page is open (Rage Click)
// where this page load came from, as a category only (js/visitSource.js) — read once, lazily
let _source = null;
function _visitSource() {
  if (_source === null) {
    try { _source = visitSource(document.referrer, location.search, location.hostname); } catch { _source = 'other'; }
  }
  return _source;
}
export function trackToolOpen(tool) {
  _lastTool = tool;
  if (!_openedAt) _openedAt = performance.now();
  _toolsOpened++;
  _track('Tool Open', { tool, x_src: _visitSource() });
}

// Left Without File (2026-12-30): half of the sessions that opened a tool
// added no file anywhere, and 93 % of those never opened the file picker —
// whether they went in 3 s (not the page they wanted) or after a minute
// (read it, unsure) isn't known. When the page goes with a tool opened, no
// file added and nothing running: how long it was open (a band), whether the
// file area was ever on screen, how many tools were opened — nothing else
// (privacy page: "the page was left without adding a file").
let _openedAt = 0, _toolsOpened = 0, _fileAdded = false, _dropSeen = false;
function _openBand(ms) {
  const s = ms / 1000;
  return s < 5 ? '<5s' : s < 15 ? '5-15s' : s < 30 ? '15-30s' : s < 60 ? '30-60s' : s < 180 ? '1-3min' : '>3min';
}
if (typeof document !== 'undefined') {
  // a file chosen or dropped anywhere: tools with their own pickers (Read,
  // PDF translation) don't go through trackFileAdded
  document.addEventListener('change', e => { if (e.target?.type === 'file' && e.target.files?.length) _fileAdded = true; }, true);
  document.addEventListener('drop', e => { if (e.dataTransfer?.files?.length) _fileAdded = true; }, true);
}
if (typeof document !== 'undefined' && typeof IntersectionObserver === 'function') {
  const watch = () => {
    const zones = ['dropZone', 'heroDropZone'].map(id => document.getElementById(id)).filter(Boolean);
    if (!zones.length) return;
    const io = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting && e.target.offsetHeight)) { _dropSeen = true; io.disconnect(); }
    });
    zones.forEach(z => io.observe(z));
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watch, { once: true }); else watch();
}

/** Call when a tool starts processing — inputSize: bytes of the files it was given.
 *  Sent as its own event (2026-11-17): without it, a person who added a file and
 *  left at once and one who pressed the button, waited and closed the tab look
 *  the same — no event after "File Added" (most of a week's no-result sessions). */
export function trackToolStart(tool, inputSize = 0) {
  _timers[tool] = performance.now();
  _inputs[tool] = inputSize;
  _hiddenSinceStart = typeof document !== 'undefined' && document.hidden;
  markRun(tool);
  _track('Tool Start', { tool, size: _sizeBucket(inputSize) });
}

/**
 * Call when a tool completes successfully.
 * @param {string} tool
 * @param {{ inputSize?: number, outputSize?: number, requestedCount?: number, successCount?: number, mode?: string, pages?: number, ocrPages?: number }} opts
 */
export function trackToolSuccess(tool, { inputSize = 0, outputSize = 0, requestedCount, successCount, mode, pages, ocrPages } = {}) {
  const durationMs = _timers[tool] ? performance.now() - _timers[tool] : null;
  delete _timers[tool];
  _runEnded();
  inputSize ||= _inputs[tool] || 0;
  delete _inputs[tool];

  const props = {
    tool,
    input_size:  _sizeBucket(inputSize),
    output_size: _sizeBucket(outputSize),
  };
  if (durationMs !== null) {
    props.duration_s = _roundDuration(durationMs);
  }
  // Only set for a genuine shortfall (e.g. pdf2jpg: some pages rendered,
  // some didn't) — a plain full success omits these two fields entirely,
  // so existing queries against 'Tool Success' see no shape change at all.
  if (requestedCount !== undefined && successCount !== undefined && successCount < requestedCount) {
    props.requested_count = requestedCount;
    props.success_count   = successCount;
  }
  // Set by pdf2word and pdf2ppt ('text'/'image') and nup (its layout:
  // 'invoices-2-cut', 'pages-4', 'booklet') — absent for every other tool,
  // same shape-stability convention as requested_count/success_count.
  if (mode !== undefined) {
    props.mode = mode;
  }
  // Set by pdf2word (where its time goes: many pages, or text recognition)
  // and nup (how many pages are put together) — as ranges.
  if (pages !== undefined) Object.assign(props, workProps({ pages, ocrPages }));

  _track('Tool Success', props);
}

// A file a tool turned away when it was added (2026-11-14): only its
// extension, never its name — anything not shaped like ".doc" is "other".
// Word to PDF turns old .doc files away; how many people bring one decides
// whether converting them is worth a ~100 MB converter (privacy page: "for a
// file a tool doesn't take").
export function rejectedExt(name) {
  const m = String(name || '').toLowerCase().match(/(\.[a-z0-9]{1,8})$/);
  if (m) return m[1];
  return /\.[^./\\]*$/.test(String(name || '')) ? 'other' : 'none';
}
export function trackFileRejected(tool, names) {
  for (const ext of new Set(names.map(rejectedExt))) _track('File Rejected', { tool, ext });
}

// PDF to Word (2026-11-14): a quarter of 1–10 MB conversions took over 2 minutes,
// and nothing said why. The page count as a range and whether any page needed
// text recognition — never the text (privacy page: "for PDF to Word").
export function workProps({ pages, ocrPages }) {
  const band = pages <= 5 ? '1–5' : pages <= 20 ? '6–20' : pages <= 100 ? '21–100' : '> 100';
  // whether text recognition ran — only for a tool that reads text (PDF to Word)
  return ocrPages === undefined ? { pages: band } : { pages: band, ocr: ocrPages > 0 ? 'yes' : 'no' };
}

// Compress "fit into a size" (2026-11-13): which sizes people ask for, how
// often they're reached and what reaching them cost — numbers only, never the
// file (privacy page: "for Compress's fit into a size"). The size asked for is
// kept as typed (a portal's limit — "4 MB", "500 KB" — names no one).
export function compressTargetProps({ targetBytes, inputSize, outputSize, met, step, runs }) {
  const mb = targetBytes / 1_000_000;
  const target = mb >= 1 ? `${+mb.toFixed(1)} MB` : `${Math.round(targetBytes / 1_000)} KB`;
  const ratio = outputSize / targetBytes;
  const result = met ? 'fits' : ratio <= 1.1 ? 'over ≤10%' : ratio <= 1.5 ? 'over 10–50%' : ratio <= 2 ? 'over 50–100%' : 'over >2×';
  return { tool: 'compress', target, input_size: _sizeBucket(inputSize), result, step, runs };
}

export function trackCompressTarget(details) {
  _track('Compress Target', compressTargetProps(details));
}

/** Track tool cancellations — useful for UX insight */
export function trackToolCancel(tool) {
  delete _timers[tool];
  _runEnded();
  delete _inputs[tool];
  _track('Tool Cancel', { tool });
}

/** Track first file added — measures "activation rate" */
// def 2 (from 2026-10-25): once per attempt, any number of files (js/app.js).
// Before it, only adds that left exactly one file in the list were counted —
// compare File Added only within one definition.
export function trackFileAdded(tool, fileSize = 0) {
  _fileAdded = true;
  _track('File Added', { tool, size: _sizeBucket(fileSize), def: 2 });
}

/**
 * Track tool errors — the single most useful signal for knowing what to fix.
 *
 * error_type taxonomy (based on actual runtime error sources):
 *   enc_lib_failed      — encryption library failed to load from CDN
 *   enc_failed          — encryption failed (unsupported PDF format)
 *   pdf_restricted      — PDF has AES owner-password restrictions
 *   renderer_not_loaded — pdf.js renderer was not initialized
 *   render_all_failed   — pdf2jpg: every page failed to render
 *   pdf_engine_failed   — pdf.js failed to load from CDN
 *   pdf_read_failed     — could not read PDF page metadata
 *   worker_crash        — unhandled worker error
 *   no_pages            — user submitted with no pages selected (UX gap)
 *   password_protected  — OCR: the PDF needs its password (a person who
 *                         says no to OCR's long-document question is a
 *                         Tool Cancel, not an error)
 *   unknown             — unclassified
 */
// Context for an error, after the fields saved queries read (src/index.js
// puts x_… keys last): the file's size band; whether the tab was hidden at any
// time since the run started (frozen background tabs — most Compress timeouts
// were Edge on desktop, 2026-11-11); whether a person ever pressed or typed on
// the page (an error with no one acting is an automated visit, as the N-up
// "[object Object]" of 17 sessions was). Strings, so they stay blobs.
let _acted = false;
let _hiddenSinceStart = false;
if (typeof document !== 'undefined') {
  const acted = () => { _acted = true; };
  for (const type of ['pointerdown', 'keydown', 'touchstart', 'drop']) document.addEventListener(type, acted, { capture: true, once: true, passive: true });
  document.addEventListener('visibilitychange', () => { if (document.hidden) _hiddenSinceStart = true; });
}

export function trackToolError(tool, errorType = 'unknown') {
  const size = _inputs[tool];
  delete _timers[tool];
  _runEnded();
  delete _inputs[tool];
  _track('Tool Error', { tool, error_type: errorType,
    x_size: _sizeBucket(size), x_hidden: _hiddenSinceStart ? 'yes' : 'no', x_acted: _acted ? 'yes' : 'no' });
}

/**
 * A selected file the browser refused to read: why it had no copy (js/files.js
 * `_copyState`: over_budget, copying, size_changed, copy_failed:<error>,
 * removed, copied — or unknown) and its size band. Its own event, so Tool Error's
 * columns stay where saved queries expect them.
 */
export function trackFileUnreadable(tool, copy = 'unknown', size = 0) {
  // past 50 MB, bands at the copy budgets (150 MB small devices, 600 MB others)
  const mb = size / 1048576;
  const band = mb <= 50 ? _sizeBucket(size) : mb <= 150 ? '50–150 MB' : mb <= 600 ? '150–600 MB' : '> 600 MB';
  _track('File Unreadable', { tool, copy, size: band });
}

/** Track install prompt shown / accepted / dismissed */
export function trackInstallPrompt(action) {
  // action: 'shown' | 'accepted' | 'dismissed'
  _track('PWA Install', { action });
}

/** Track file download — measures real conversion (processed → saved) */
export function trackDownload(tool, outputSize = 0) {
  _track('Download', { tool, output_size: _sizeBucket(outputSize) });
}

/**
 * Track the "Share this tool" flow — separate from Download/Send (file sharing).
 * action: 'open' (button clicked) | 'success' (native share completed) |
 *         'cancel' (native share dismissed) | 'fallback_open' (no navigator.share —
 *         custom menu shown) | 'copy_link' | 'whatsapp' | 'telegram' | 'email'
 * (the last four are fallback-menu channel clicks)
 */
export function trackShareTool(action, tool) {
  _track('Share Tool', { action, tool });
}

/**
 * Fake-door demand signal — fired when a user clicks a "I'd use this"
 * interest vote for a not-yet-built capability (e.g. personalized/batch
 * watermark copies). `feature` identifies which unbuilt capability, so
 * multiple fake-door tests can share this one event and still be told
 * apart in Analytics Engine queries.
 */
/**
 * A tool stopped short of a result by design, not by an error: Fill on a
 * PDF with no form fields. 45 of 57 people who added a file to Fill
 * (2026-10-26..29) left with no result and no error — this tells how many
 * of them met that stop.
 */
export function trackToolNotice(tool, notice) {
  _track('Tool Notice', { tool, notice });
}

/** A file (or files together) over the device's size limit (processor.js
 *  _checkSize/_checkTotalSize): an 8 s toast and the run stops — never
 *  counted, so a person pressing Start ten times with a 300 MB file showed up
 *  only as Tool Starts with no outcome (229 sessions in 30 days, 2026-12-19).
 *  The size in coarse bands above 50 MB, and the limit that applied. */
export function trackTooLarge(tool, bytes, limitMb) {
  const mb = bytes / 1048576;
  const size = mb < 50 ? '< 50 MB' : mb < 100 ? '50–100 MB' : mb < 200 ? '100–200 MB'
    : mb < 300 ? '200–300 MB' : mb < 500 ? '300–500 MB' : mb < 1024 ? '500 MB–1 GB' : '> 1 GB';
  _track('Tool Notice', { tool, notice: 'too_large', size, limit: `${limitMb} MB` });
}

/** A page switched to the browser's language on arrival (theme.js), or the
 *  person went back from it — action 'auto' | 'back', the two page languages. */
export function trackLangSwitch(action, from, to) {
  _track('Lang Switch', { action, from, to });
}

export function trackFeatureInterest(feature) {
  _track('Feature Interest', { feature });
}

// ── Behavioral quality signals ────────────────────────────────
// These fire without asking the user — behavior reveals satisfaction.

/** Same file converted 2+ times this session → result was likely wrong */
export function trackBehaviorRetry(tool, attempt) {
  _track('Retry Conversion', { tool, attempt: String(attempt) });
}

/** New conversion <90s after previous download → user checked result and came back fast */
export function trackBehaviorQuickRetry(tool, gapS) {
  _track('Quick Retry', { tool, gap_s: String(_roundDuration(gapS * 1000)) });
}

/**
 * The site opened as an installed app (PWA) — how often people come back,
 * counted with nothing stored on their device (2026-10-25: the "Return
 * Visit" signal kept the last download's time in localStorage for it).
 */
export function trackAppLaunch() {
  _track('App Launch', {});
}

/**
 * User clicked a "Continue in X" cross-sell link (Merge → Extract,
 * Clean Scan → OCR) — the sole signal for whether this feature (js/app.js's
 * NEXT_STEP handoff) is actually used, since the underlying data-handoff
 * mechanism itself fires no event of its own.
 */
export function trackBehaviorCrossSell(fromTool, toTool) {
  _track('Cross Sell Click', { from: fromTool, to: toTool });
}

/**
 * User clicked "Download again" within seconds of the automatic download
 * firing → the automatic one very likely failed silently (blocked by the
 * browser, a save dialog was dismissed, iOS Safari opened the PDF instead
 * of saving it). Strongest available signal for "the file was ready but
 * the user never actually got it" — see behavioralSignals.js.
 */
export function trackBehaviorAutoDownloadRecovery(tool) {
  _track('Auto Download Recovery', { tool });
}

/**
 * "Tap to repair it and try again" on a damaged-file error (2026-10-14):
 * outcome 'repaired' (a file was changed and the tool re-run) or 'nothing'
 * (nothing the repair knows how to fix). Whether the re-run then succeeds
 * shows up as the usual Tool Success / Tool Error right after it.
 */
export function trackRepair(tool, outcome) {
  _track('Repair', { tool, outcome });
}

// ── Batch processing funnel ─────────────────────────────────────
// Layered on top of the generic Tool Open → File Added → Tool Start →
// Tool Success funnel above (app.js's shared pdfree:success handler calls
// trackToolSuccess for batch runs too, via the same _timers[tool] set by
// the trackToolStart call before doProcess() — that's left untouched here).
// These batch-specific events add file-count and per-batch success-rate
// visibility that the generic funnel can't express.
const _batchTimers = {};

/** Call when a batch run begins (2+ files selected on a batch-eligible tool). */
export function trackBatchStart(tool, fileCount) {
  _batchTimers[tool] = performance.now();
  _track('Batch Start', { tool, files: String(fileCount) });
}

/**
 * Call when a batch run finishes and a ZIP was produced (even if some
 * individual files failed — see trackToolError('batch_item_failed') for
 * per-file failures and trackToolError('batch_all_failed') when none succeed).
 */
export function trackBatchSuccess(tool, fileCount, succeeded) {
  const durationMs = _batchTimers[tool] ? performance.now() - _batchTimers[tool] : null;
  delete _batchTimers[tool];
  const props = { tool, files: String(fileCount), succeeded: String(succeeded) };
  if (durationMs !== null) props.duration_s = _roundDuration(durationMs);
  _track('Batch Success', props);
}

// ── Search funnel ─────────────────────────────────────────────

/** User typed a query and got results — how many, not what was typed */
export function trackSearchQuery(hits) {
  _track('Search Query', { hits: String(hits) });
}

/** User typed a query and got zero results — its text (50 chars at most): what the search is missing */
export function trackSearchMiss(query) {
  _track('Search Miss', { query: query.slice(0, 50) });
}

/** User clicked a search result and launched that tool — the tool, not the query */
export function trackSearchSelect(tool) {
  _track('Search Select', { tool });
}

// ── Hero drop zone funnel ──────────────────────────────────────

/**
 * User selected file(s) in the hero drop zone.
 * @param {number} fileCount
 * @param {'drop'|'button'} source
 */
export function trackHeroFileSelect(fileCount, source) {
  _track('Hero File Select', { count: String(fileCount), source });
}

/**
 * User clicked a popular chip.
 * @param {string} key   — tool key (e.g. 'merge', 'compress')
 * @param {'file-first'|'search-first'|'image-hint'|'search-candidate'|'search-fallback'} flow
 *   file-first  = had a pending file → chip launches tool immediately
 *   search-first = no file → chip opens result card for file selection
 *   image-hint  = clicked the hero-zone "have an image?" escape hatch
 *   search-candidate = picked one of several tools a query narrowed down to
 *   search-fallback  = query matched nothing → picked one of the popular
 *                      tools shown as a fallback instead
 */
export function trackChipClick(key, flow) {
  _track('Chip Click', { tool: key, flow });
}

// ── Homepage engagement signals ─────────────────────────────────
// Homepage-only — tool pages already get an equivalent "did nothing" rate
// for free from the gap between Tool Open and File Added counts above.
// Kept independent of each other by design: each event's meaning stays
// literal (e.g. "No Interaction" means zero clicks/input, full stop), and
// any cross-referencing (e.g. "left without scrolling past 25%") is left
// to Plausible's own segmentation UI rather than baked into the code.
// See js/homepageEngagement.js for the signal-detection wiring.

/**
 * User's first click/input anywhere on the homepage after load. Fired at
 * most once per pageview. Answers "how long before someone engages" —
 * informs whether the hero/above-the-fold content prompts immediate action.
 * @param {number} elapsedMs — ms from navigation/bootstrap to first interaction
 */
export function trackHomepageTimeToInteract(elapsedMs) {
  _track('Homepage Time To Interact', { seconds: String(_roundDuration(elapsedMs)) });
}

/**
 * Homepage tab hidden (backgrounded/closed/navigated away) with zero
 * clicks or input events recorded during this pageview. Fired at most
 * once per pageview.
 * @param {number} elapsedMs — ms from navigation/bootstrap to hidden
 */
export function trackHomepageNoInteraction(elapsedMs) {
  _track('Homepage No Interaction', { seconds: String(_roundDuration(elapsedMs)) });
}

/**
 * User's vertical scroll passed a milestone percentage of the page. Fired
 * at most once per milestone per pageview. Directly answers whether
 * content below the hero (tool cards, FAQ) gets seen at all.
 * @param {25|50|75|100} depth
 */
export function trackHomepageScrollDepth(depth) {
  _track('Homepage Scroll Depth', { depth: String(depth) });
}

// ── Rage clicks ────────────────────────────────────────────────
// Site-wide (not homepage-only, unlike the signals above) — a dead/
// unresponsive button is just as relevant on a tool page as on the
// homepage. See js/rageClicks.js for the burst-detection logic; this is
// just the wrapper. Fired at most once per element per ~5s burst.

/**
 * 3+ clicks landed on the same element within ~1s with no page
 * navigation/state change in between — the standard "rage click" signal
 * for a dead button, confusing disabled control, or unresponsive UI.
 * @param {string} target — best-effort element descriptor (#id, tag.class, or bare tag)
 */
export function trackRageClick(target) {
  // which tool's page (blob2, a fixed slot: nothing moves) — on the homepage none
  const onTool = typeof document !== 'undefined' && document.getElementById('toolArea')?.offsetParent;
  _track('Rage Click', { tool: onTool ? _lastTool : '', target });
}

// ── Manga Split post-use survey ──────────────────────────────────
// Mom-Test-style demand-validation signal for the Split Manga Pages tool
// (see mangaSplitUI.js's renderMangaSurvey) — reuses this same generic
// _track()/_api/analytics pipeline, no new endpoint or backend change.

/**
 * @param {'why'|'annoying'|'before'|'pay'} question
 * @param {string} answer
 */
export function trackMangaSurveyAnswer(question, answer) {
  _track('Manga Survey Answer', { question, answer });
}

// ── PDF safety check ──────────────────────────────────────────
// Only categories: js/safetyAnalytics.js builds every value from fixed lists,
// so nothing of a checked file (its name, links, sites, QR codes, attachments,
// scripts, text) can reach this — tests/safetyAnalytics.test.js shows it.

/** The report shown for a checked file: level, kinds of findings, yes/no flags. */
export function trackSafetyReport(report, scan, extra) {
  _track('Safety Report', safetyReportProps(report, scan, extra));
}

/** A copy downloaded: cleaned ('clean') or redrawn ('pictures'), parts taken out as a band. */
export function trackSafetyResult(mode, removedCount, outputSize = 0) {
  _track('Tool Success', { ...safetyResultProps(mode, removedCount), output_size: _sizeBucket(outputSize) });
}

/** Why a file couldn't be checked or cleaned — a kind from a fixed list. */
export function trackSafetyError(kind) {
  trackToolError('safety', safetyErrorType(kind));
}
