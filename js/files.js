// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// ============================================================
//  files.js — File management: add, remove, render, reorder
// ============================================================

import { sniffFileType, esc, fmtSize, id, hide, isFileAccepted, isMergeImage, isPresentationFile } from './utils.js';
import { showToast, acceptsPhotos } from './ui.js';
import { ACCEPTED_MIME, TOOLS, getLocalizedTool } from './config.js';
import { t, tp } from './i18n.js';
import { decryptOwnerOnly, rebuildPdf } from './decryptPdf.js';
import { hasUpdate, staleObjectCopies } from './staleCopies.js';
import { detectSignature } from './signedPdf.js';
import { trackToolNotice, trackFileRejected } from './analytics.js';
import { maxFileMb, tooLargeTip, mayRunShort } from './fileLimits.js';
import { bindDragReorder } from './dragReorder.js';
import { getWmRemove } from './watermarkRemoveUI.js';
import { getMergeOrder } from './mergeOrderUI.js';
import { mergeRotationHtml, rememberMergePages, syncMergePages, handleMergeRotationClick } from './mergeRotationUI.js';

// ── PDF encryption preflight ──────────────────────────────────
//
// Detects AES-encrypted PDFs immediately on file add — BEFORE pdf-lib
// touches the file. Reads only the last 8 KB (xref/trailer area) via
// slice(), so it's instant even for 100 MB files.
//
// WHY ONLY AES (not RC4):
//   pdf-lib with ignoreEncryption:true successfully loads and processes
//   RC4-encrypted PDFs — split, compress, rotate all work. AES-encrypted
//   PDFs fail with "Expected instance of PDFDict" because ignoreEncryption
//   only skips the header check, not actual AES decryption of object streams.
//   Flagging RC4 PDFs would be a false warning — they work fine.
//
// WHY NOT "trailer keyword only":
//   PDF 1.5+ (iText, modern Acrobat) use cross-reference streams instead
//   of the traditional "trailer" keyword. Searching for "trailer" would
//   miss most AES-encrypted PDFs from real-world tools. Tail-8KB search
//   covers both traditional trailers and xref streams reliably.
//
// FALSE POSITIVE SAFETY (tested):
//   - Page content with "/Filter /Standard" text → not detected (content
//     streams are compressed, pattern can't appear as plaintext in tail)
//   - PDFs with "encrypt" in metadata/title → not detected
//   - RC4-encrypted PDFs → correctly not flagged (they work fine)
//   - AES-encrypted PDFs → correctly detected
//
// Returns { isEncrypted, hasAES, restrictions[] } or null for non-PDFs.
// Result stored in file._pdfMeta so UI can read without re-scanning.

async function _preflightPDF(file) {
  if (!file.name.toLowerCase().endsWith('.pdf')) return null;
  try {
    // Verify the PDF header (%PDF-) before any further processing.
    // Extension check alone is insufficient — a renamed .exe or .html passes it.
    // Searched in the first 1024 bytes, not only at byte 0: readers (Acrobat,
    // pdf.js, pdf-lib — all our engines) accept a header anywhere there, and
    // real files carry leading bytes — a mail/HTTP header or a few NULs left by
    // the program that saved them. Rejecting those turned a file every viewer
    // opens into "not a valid PDF" here (found 2026-10-14 testing damaged files).
    const head  = new TextDecoder('latin1').decode(await file.slice(0, 1024).arrayBuffer());
    if (!head.includes('%PDF-')) return { notPDF: true };

    // Read last 8 KB — covers xref table / xref stream / Encrypt dict.
    // 64 KB: a trailer's /Encrypt is not always in the last few KB — a real
    // 332-page Persian book had it 4.9 KB from the end (cloud corpus,
    // 2026-10-14); same window as decryptPdf.js's _looksEncrypted.
    // The head as well: a linearized ("fast web view") PDF names /Encrypt
    // only in its first-page trailer, near the start, and never at the end
    // (qpdf --linearize: byte 471–603 of 816 KB, 2026-10-30) — such a file
    // was never flagged here, its lock badge and Unlock's password check
    // missing, its decryption left to the run.
    const TAIL = 65536;
    const dec     = new TextDecoder('latin1');
    const tailBuf = await file.slice(Math.max(0, file.size - TAIL)).arrayBuffer();
    const headBuf = file.size > TAIL ? await file.slice(0, TAIL).arrayBuffer() : new ArrayBuffer(0);
    const tail    = dec.decode(headBuf) + '\n' + dec.decode(tailBuf);

    // Triple-AND detection — all three must match in the tail area:
    //   /Encrypt N N R  — reference to encryption dict (xref/trailer)
    //   /Filter /Standard — Standard Security Handler (PDF spec §3.5)
    //   /AESV2 or /AESV3 — AES-128 or AES-256 algorithm marker
    //
    // Requiring all three virtually eliminates false positives:
    //   - embedded files or metadata containing "AESV2" as a string
    //     won't also have /Encrypt N N R in the xref area
    //   - /Filter /Standard in compressed page streams is unreadable
    //     as plaintext in the tail, so it can't match by accident
    //   - only RC4 PDFs missing AESV2/V3 are correctly NOT flagged
    //     (tested: pdf-lib handles RC4 fine with ignoreEncryption:true)
    // Either a reference (Acrobat, qpdf) or a DIRECT dictionary in the trailer
    // (MuPDF / PyMuPDF / mutool write `/Encrypt<</Filter/Standard …>>`) — both
    // valid. Matching only the reference form missed the latter entirely: such
    // files were treated as unencrypted, tools processed the ciphertext into a
    // corrupt output, and Unlock claimed no password was needed (2026-09-30).
    const hasEncryptRef = /\/Encrypt\s*(?:\d+\s+\d+\s+R|<<)/.test(tail);
    const hasStandard   = /\/Filter\s*\/Standard/.test(tail);
    const hasAES        = /\/AESV[23]/.test(tail);

    // `isEncrypted` below stays AES-specific (see WHY ONLY AES above) — every
    // other tool's warning banner depends on that meaning and must not start
    // firing for RC4 files that actually work fine with ignoreEncryption:true.
    //
    // `mayBeEncrypted` is broader on purpose: just "/Encrypt N N R" present,
    // regardless of algorithm — same signal _looksEncrypted() in decryptPdf.js
    // already uses. unlockUI.js needs this wider flag specifically, because an
    // RC4-encrypted PDF can still require a real user password to open (only
    // AES-vs-RC4 determines whether OTHER tools can process it without one).
    if (!hasEncryptRef || !hasStandard || !hasAES) {
      return { isEncrypted: false, mayBeEncrypted: hasEncryptRef };
    }

    // Distinguish AES-128 (AESV2) from AES-256 (AESV3) for the UX message.
    const aesVersion = /\/AESV3/.test(tail) ? 'AES-256' : 'AES-128';

    // Parse /P permission flags for the "Why?" explanation
    const restrictions = [];
    // /P of the encryption dictionary itself, not an annotation's "/P 12 0 R"
    // (the head searched now holds page objects too)
    const std    = tail.search(/\/Filter\s*\/Standard/);
    const pMatch = tail.slice(Math.max(0, std - 600), std + 600).match(/\/P\s*(-?\d+)(?!\s+\d+\s+R)/);
    if (pMatch) {
      const P = parseInt(pMatch[1], 10);
      if (!(P & 0x04)) restrictions.push('print');
      if (!(P & 0x08)) restrictions.push('modify');
      if (!(P & 0x10)) restrictions.push('copy');
    }

    return { isEncrypted: true, hasAES: true, aesVersion, restrictions, mayBeEncrypted: true };
  } catch (err) {
    // Any error here (e.g. a cloud-sync placeholder file — OneDrive/Google Drive
    // "Files On-Demand" — that hasn't actually downloaded yet, so file.slice()
    // rejects) used to be swallowed with zero trace, making a stuck file look
    // like "nothing happened" with no way to diagnose from a bug report alone.
    console.warn('[PDFree] preflight read failed for', file.name, '—', err?.name, err?.message);
    return null;  // treat as normal file, let pdf-lib handle it (or fail loudly later)
  }
}

/** @type {File[]} Выбранные пользователем файлы */
export let selectedFiles = [];

/** Имя текущего активного инструмента */
let _currentTool   = 'merge';
/** Строка accept текущего инструмента (нужна для валидации) */
let _currentAccept = '.pdf';
/** Флаг блокировки интерактивности во время обработки */
let _locked        = false;

export function setCurrentTool(tool, accept) {
  if (_currentTool === 'merge' && tool !== 'merge') {
    syncMergePages([], id('fileList'));
    id('mergeFileOrderStatus')?.remove();
  }
  _currentTool   = tool;
  _currentAccept = accept;
}

// ── Lock / Unlock (п.2 и п.6: блокировка во время обработки) ──

/**
 * Блокирует/разблокирует файловые элементы управления.
 * Вызывается из processor.js в начале и конце doProcess.
 * @param {boolean} locked
 */
export function setFilesLocked(locked) {
  // aria-busy сообщает скринридерам об активной обработке
  const toolArea = document.getElementById('toolArea');
  if (toolArea) toolArea.setAttribute('aria-busy', locked ? 'true' : 'false');
  _locked = locked;
  const dz = id('dropZone');
  dz.style.opacity       = locked ? '0.5' : '';
  dz.style.pointerEvents = locked ? 'none' : '';
  const chooseBtn = id('chooseFilesBtn');
  chooseBtn.disabled = locked;
  for (const setting of [id('p2eDecimalSeparator'), id('p2eAreaControls'), id('imageConvertSettings')]) {
    if (setting) setting.disabled = locked;
  }
  // aria-disabled дублирует disabled для скринридеров которые не всегда
  // читают disabled на кастомных компонентах
  chooseBtn.setAttribute('aria-disabled', locked ? 'true' : 'false');
}

/** @returns {boolean} true while a tool is actively processing */
export function isFilesLocked() {
  return _locked;
}

// ── Add / Remove ───────────────────────────────────────────

/**
 * Добавляет файлы с проверкой типа и дублей.
 * Защита от drag-and-drop неподходящих файлов (п.5).
 * @param {File[]} files
 */
export function addFiles(files) {
  if (_locked) return; // (п.2) игнорируем добавление во время обработки

  // Captured before the push loop below — NOT the same as "selectedFiles.
  // length === 1 after adding", which misses a multi-select first pick
  // (e.g. a user's very first "Choose files" tap selecting 3 files at once
  // jumps straight from 0 to 3, never passing through exactly 1). Consumers
  // that care about "was this genuinely the first add" (e.g. app.js's
  // scroll-into-view fix for #fileList rendering under the sticky
  // #mergeBtn) need the real before/after transition, not a length snapshot.
  const _wasEmpty = selectedFiles.length === 0;

  // Tools with multi:false (config.js) accept exactly one file — a second
  // "Choose file" pick must replace-or-block, not silently append to a list
  // the tool's UI never re-reads past files[0]. split keeps its own wording;
  // every other single-file tool (pdf2jpg, redact, extract, meta, fill, ocr,
  // unlock, pdf2pdfa) shares a generic message.
  if (TOOLS[_currentTool]?.multi === false && selectedFiles.length >= 1) {
    showToast(_currentTool === 'split' ? t('split_one_only') : t('single_file_only'));
    return;
  }

  let dupes   = 0;
  const added = [];

  // Fingerprint includes lastModified so re-saved files with same name+size are admitted.
  const _fp = f => `${f.name}|${f.size}|${f.lastModified}`;
  const existingFPs = new Set(selectedFiles.map(_fp));

  const unnamed = [];   // refused by name: looked at by content first (_addByContent)
  files.forEach(f => {
    // п.5: валидация MIME / расширения
    if (!isFileAccepted(f, _currentAccept, ACCEPTED_MIME)) {
      unnamed.push(f);
      return;
    }
    if (existingFPs.has(_fp(f))) {
      dupes++;
      return;
    }
    existingFPs.add(_fp(f));
    delete f._batchStatus; // defensive: clear any stale batch queue status from a prior tool/run
    selectedFiles.push(f);
    added.push(f);
  });

  if (unnamed.length) _addByContent(unnamed);
  if (dupes > 0) showToast(tp(dupes, 'dupe_skip_one', 'dupe_skip_many'));

  if (selectedFiles.length > 0) {
    document.dispatchEvent(new CustomEvent('pdfree:files-added', { detail: { wasEmpty: _wasEmpty } }));
  }

  renderList();
  _afterAdd(added);
  _sayTooLarge(added);
}

// the tools whose limit is for all their files together (processor.js _checkTotalSize)
const _TOTAL_LIMIT_TOOLS = new Set(['merge', 'nup']);
const _overLimit = f => !!_currentTool && !_TOTAL_LIMIT_TOOLS.has(_currentTool) && f.size > maxFileMb(_currentTool) * 1048576;
const _shortHere = f => !!_currentTool && !_TOTAL_LIMIT_TOOLS.has(_currentTool) && !_overLimit(f) && mayRunShort(f.size);

/** The message for a file (or files together) over a tool's limit here, with
 *  what can be done about it — the same at add time and at Start. */
export function tooLargeMessage(tool, bytes, maxMb, { total = false } = {}) {
  const msg = t(total ? 'warn_total_too_large' : 'warn_file_too_large', { size: fmtSize(bytes), max: maxMb });
  const tip = total ? null : tooLargeTip(tool, bytes);
  return tip ? `${msg} ${t(tip.key, { max: tip.max })}` : msg;
}

// Said when the file is added, and kept on its row — it was said only after
// Start, for 8 s, and 17 of 18 sessions that pressed Start again and again
// with no result had a file over the limit (2026-12-20..26).
function _sayTooLarge(added) {
  if (!added.length || !_currentTool) return;
  const max = maxFileMb(_currentTool);
  if (_TOTAL_LIMIT_TOOLS.has(_currentTool)) {
    const total = selectedFiles.reduce((sum, f) => sum + f.size, 0);
    if (total > max * 1048576) showToast(tooLargeMessage(_currentTool, total, max, { total: true }), 12000);
    else if (mayRunShort(total)) _sayShortMemory(total);
    return;
  }
  const big = added.find(_overLimit);
  if (big) showToast(tooLargeMessage(_currentTool, big.size, max), 12000);
  else { const risky = added.find(_shortHere); if (risky) _sayShortMemory(risky.size); }
}

// A big file on a phone with little memory (fileLimits.js mayRunShort): said,
// not refused — the run may well finish.
function _sayShortMemory(bytes) {
  const tip = tooLargeTip(_currentTool, bytes);
  const msg = t('file_may_run_short', { size: fmtSize(bytes) });
  showToast(tip?.key === 'too_large_tip_split' ? `${msg} ${t(tip.key)}` : msg, 12000);
  trackToolNotice(_currentTool, 'short_memory');
}

// What every newly added file goes through: its copy, then the preflight.
function _afterAdd(added) {
  // kept on the file so the process button can wait for the copy (app.js)
  for (const f of added) f._copyDone = _keepCopy(f).catch(() => {});

  // Run preflight on newly added PDFs — async, non-blocking.
  // Annotates file._pdfMeta. For AES- or RC4-encrypted files, tries QPDF
  // silent decryption (owner-only / empty user password) before showing badge.
  // Digitally signed? (C28) — a tool that writes a new PDF asks first (app.js)
  for (const f of added) {
    if (!f.name.toLowerCase().endsWith('.pdf')) continue;
    f._signatureCheck = detectSignature(f).then(sig => {
      f._signed = sig;
      if (sig) { trackToolNotice(_currentTool, sig.certified ? 'signed_pdf_certified' : 'signed_pdf'); renderList(); }
    }).catch(() => { /* unreadable: the file's own error says so */ });
  }
  for (const f of added) {
    // Kept on the file so the process button can wait for it (see
    // app.js's password guard) — a click right after adding must not race it.
    f._encryptionCheck = _preflightPDF(f).then(async meta => {
      if (!meta) return;
      if (meta.notPDF) {
        // File has .pdf extension but missing %PDF- magic bytes — reject it.
        import('./ui.js').then(({ showToast }) =>
          showToast(t('not_valid_pdf', { name: f.name }), 5000)
        );
        // damaged files are counted, for a repair to come (owner, 2026-12-05)
        trackToolNotice(_currentTool, 'file_damaged_not_pdf');
        removeFile(selectedFiles.indexOf(f));
        return;
      }
      f._pdfMeta = meta;
      if (meta.isEncrypted || meta.mayBeEncrypted) {
        // Try silent decryption — owner-only PDFs (empty user password) open fine.
        // Runs for RC4 too (meta.mayBeEncrypted), not just AES (meta.isEncrypted):
        // qpdf handles both, and an RC4 file can be owner-only just like an AES one
        // — without this, Unlock would show a password field for RC4 files that
        // actually need none, since mayBeEncrypted alone can't tell owner-only
        // apart from a real user password.
        // QPDF WASM loads lazily here; only fires on first encrypted PDF.
        try {
          const bytes = new Uint8Array(await f.arrayBuffer());
          const decrypted = await decryptOwnerOnly(bytes);
          if (decrypted) {
            f._decryptedBuffer = decrypted.buffer;  // cache for processor.js
            f._pdfMeta.isEncrypted    = false;       // suppress lock badge
            f._pdfMeta.mayBeEncrypted = false;       // suppress Unlock's password field
          } else if (await _pdfjsNeedsPassword(f)) {
            // qpdf ran and couldn't open it without a real user password (a
            // WASM init failure throws instead, below — never flagged here).
            // pdf.js asked too: qpdf also fails on a damaged file, and that
            // is no password to ask for (a damaged linearized one — only now
            // seen as encrypted, 2026-10-30 — would have been told so).
            f._needsPassword = true;
          } else {
            // Encrypted, no password needed, yet qpdf couldn't decrypt it (a
            // damaged file): tools that write a PDF made one still locked or
            // unopenable and called it a success (9 of them, 2026-10-30) —
            // they stop now (app.js); the ones reading through pdf.js go on.
            f._decryptFailed = true;
            trackToolNotice(_currentTool, 'file_damaged_encrypted');
          }
        } catch (err) {
          // qpdf out of memory (a stream over ~4.5 MB): no verdict on the
          // password — pdf.js gives it. Needing none, the file opens in pdf.js
          // as it is: tools that only read it go ahead, the rest say why they
          // can't (app.js). Else WASM init failure — keep flags as detected.
          // Any other qpdf failure (QPDF_FAILED, C33) is no verdict either.
          if (err?.message === 'QPDF_OUT_OF_MEMORY' || err?.message === 'QPDF_FAILED') {
            if (await _pdfjsNeedsPassword(f)) f._needsPassword = true;
            else { f._decryptFailed = true; trackToolNotice(_currentTool, 'file_damaged_encrypted'); }
          }
        }
        // Re-init tool options either way — the first init ran before this
        // resolved and saw no _pdfMeta at all. Owner-only success clears the
        // lock (tools can now process the file); a real password staying
        // required also needs a re-render (e.g. Unlock's password field
        // must appear, not default to "no password needed").
        document.dispatchEvent(new CustomEvent('pdfree:file-decrypted'));
        renderList();
      } else if (f.size <= STALE_SCAN_MAX && await hasUpdate(f).catch(() => false)) {
        await _rebuildStale(f);
      }
    });
  }
}

// A file saved with an update whose xref names an older copy of an object
// than the last one in the file (staleCopies.js): every viewer and our
// preview show the page, pdf-lib read the stale copy — pages came out empty
// (reproduced 2027-01-01 after a Split report on a signed Chinese PDF).
// Rewritten here by qpdf, which reads it as viewers do, into the
// prepared-bytes slot every tool reads. Its signature is no longer valid, as
// the tool's own output's would not be (signedConfirm.js asks either way).
// Counted, rewritten or not. Over 100 MB not looked at: qpdf runs out of
// memory there (decryptPdf.js), and a phone would spend seconds reading it.
const STALE_SCAN_MAX = 100 * 1024 * 1024;
async function _rebuildStale(f) {
  const bytes = new Uint8Array(await f.arrayBuffer());
  if (!await staleObjectCopies(bytes).catch(() => 0)) return;
  const rebuilt = await rebuildPdf(bytes).catch(() => null);
  if (rebuilt) f._decryptedBuffer = rebuilt.slice().buffer;
  trackToolNotice(_currentTool, rebuilt ? 'stale_copies_rebuilt' : 'stale_copies_kept');
}

// Whether pdf.js asks for a password to open `file` (an empty one isn't enough).
async function _pdfjsNeedsPassword(file) {
  try {
    const { loadPdfJs } = await import('./pdf2jpgUI.js');
    await loadPdfJs();
    const doc = await window.pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    await doc.destroy();
    return false;
  } catch (err) {
    return err?.name === 'PasswordException';
  }
}

// A private copy of each added file, read once when it is added. A browser
// File is only a reference to a file on disk: saved again in another app,
// moved, deleted, a cloud-drive file swapped by its sync, an Android pick
// whose permission lapsed while the tab sat in the background — and reading it
// again when the user presses the button fails ("Couldn't read …", ORGANIZE-
// 1455, 2026-10-16: a merged PDF opened in Organize, pages arranged, then
// unreadable). Every read of the file — arrayBuffer, slice, stream, text, by
// any tool, at any time — is served from the copy once it is made. Copies
// share a budget (big merges must not double the tab's memory); a file past
// it stays a reference, as before. A file that can't be read even now is
// taken off the list at once, with what to do — not after minutes of work.
// (read when a file is added, not at import: the Node test runner has no navigator)
const _copyBudget = () => (navigator.deviceMemory ?? 8) < 4 || /Android|iPhone|iPad/i.test(navigator.userAgent)
  ? 150 * 1048576 : 600 * 1048576;
// Why a file has no copy, kept on it (`_copyState`) and sent with a
// "couldn't read" error — the only causes left since the copy (SPLIT-DFCC,
// 2026-10-23: a file over 50 MB unreadable 12 s after it was added — past the
// budget, still being copied, or changed while copied; nothing told which).
// Only what the code knows: no state at all is reported as 'unknown'.
// Whether the file can still be read at its start and its end — a cheap
// question (two small reads), asked when a read has already failed.
export async function isReadable(f) {
  try {
    await f.slice(0, 1).arrayBuffer();
    if (f.size > 1) await f.slice(f.size - 1).arrayBuffer();
    return true;
  } catch { return false; }
}

async function _keepCopy(f) {
  if (typeof navigator === 'undefined' || typeof f.stream !== 'function' && typeof f.arrayBuffer !== 'function') return;
  const copied = selectedFiles.reduce((sum, x) => sum + (x !== f && x._copy ? x.size : 0), 0);
  if (copied + f.size > _copyBudget()) { f._copyState = 'over_budget'; return; }
  f._copyState = 'copying';
  let copy;
  try {
    // streamed: the copy is the browser's (paged to disk for big files), not a JS buffer
    copy = f.stream ? await new Response(f.stream()).blob() : new Blob([await f.arrayBuffer()]);
  } catch (err) {
    f._copyState = `copy_failed:${err?.name || 'unknown'}`;
    // A streamed copy reports a file that stops being readable midway as
    // "TypeError: Failed to fetch", not NotReadableError (tested in Chromium):
    // the file stayed on the list and failed later as "damaged" (Split and
    // Compress, Android/Edge, files over 10 MB, 2026-11-11). Ask the file itself.
    const gone = err?.name === 'NotReadableError' || err?.name === 'NotFoundError'
      || (err?.name === 'TypeError' && !(await isReadable(f)));
    if (!gone) return;
    const i = selectedFiles.indexOf(f);
    if (i === -1) return;
    selectedFiles.splice(i, 1);
    renderList();
    if (selectedFiles.length > 0) document.dispatchEvent(new CustomEvent('pdfree:file-removed'));
    showToast(t('err_file_unreadable_added', { name: f.name }), 9000);
    return;
  }
  if (copy.size !== f.size) { f._copyState = 'size_changed'; return; }
  if (!selectedFiles.includes(f)) { f._copyState = 'removed'; return; }
  f._copy = copy;
  f._copyState = 'copied';
  for (const m of ['arrayBuffer', 'slice', 'stream', 'text']) {
    Object.defineProperty(f, m, { value: copy[m].bind(copy), configurable: true });
  }
}

// What a file this tool doesn't take was. Word→PDF said "Please select a JPG or
// PNG image" to an old .doc (2026-11-14): only PDF and images had a message.
// A file refused by its name is read (its first KB) before it is refused: a
// PDF, JPEG, PNG or WebP this tool takes is added under a name that says what
// it is ("scan" → "scan.pdf"), so every check after this one reads it right.
// What it really isn't, is refused as before (toast, File Rejected).
async function _addByContent(files) {
  const tool = _currentTool, accept = _currentAccept;
  const named = [], refused = [], pdfs = [];
  for (const f of files) {
    let kind = null;
    try { kind = sniffFileType(await f.slice(0, 1024).arrayBuffer()); } catch { /* unreadable: refused below */ }
    const base = f.name.replace(/\.[^.]*$/, '') || f.name;
    const renamed = kind && new File([f], `${base}.${kind.ext}`, { type: kind.type, lastModified: f.lastModified });
    if (renamed && isFileAccepted(renamed, accept, ACCEPTED_MIME)) named.push(renamed);
    else {
      refused.push(f);
      if (kind?.ext === 'pdf') pdfs.push(renamed);
    }
  }
  if (tool !== _currentTool) return;   // another tool was opened meanwhile
  if (named.length) {
    trackToolNotice(tool, 'file_type_from_content');
    addFiles(named);
  }
  if (!refused.length) return;
  trackFileRejected(tool, refused.map(f => f.name));
  if (tool === 'jpg2pdf' && pdfs.length === refused.length) _offerPdfTool(pdfs);
  else showToast(_invalidMessage(refused), refused.some(isPresentationFile) ? 10000 : 5000);
}

// A PDF dropped on JPG to PDF: 38 people in 90 days (File Rejected, .pdf on
// jpg2pdf, 2026-12-04). It is not refused with "select a JPG or PNG": with
// photos beside it, Merge takes both into one PDF; alone, the user most
// likely wanted the other way round, its pages as JPG. One tap opens that
// tool with the files (app.js 'pdfree:open-tool').
function _offerPdfTool(pdfs) {
  const toMerge = selectedFiles.length > 0;
  const target = toMerge ? 'merge' : 'pdf2jpg';
  const files = toMerge ? [...selectedFiles, ...pdfs] : pdfs.slice(0, 1);   // PDF to JPG takes one file
  trackToolNotice('jpg2pdf', `pdf_offer_${target}`);
  const title = getLocalizedTool(TOOLS[target]).title;
  showToast(t(toMerge ? 'jpg2pdf_pdf_to_merge' : 'jpg2pdf_pdf_to_pdf2jpg', { tool: title }), 10000, () => {
    trackToolNotice('jpg2pdf', `pdf_offer_${target}_taken`);
    document.dispatchEvent(new CustomEvent('pdfree:open-tool', { detail: { tool: target, files } }));
  });
}

function _invalidMessage(files) {
  if (files.some(isPresentationFile)) return t('invalid_presentation');
  // a format the picker shows but the tool doesn't read yet (config pickerAlso)
  const also = (TOOLS[_currentTool]?.pickerAlso || '').split(',').filter(Boolean);
  if (also.length && files.some(f => also.some(ext => (f?.name || '').toLowerCase().endsWith(ext)))) return t('invoice_xml_no_face');
  if (_currentAccept.startsWith('.pdf')) return t(acceptsPhotos(_currentAccept) ? 'invalid_pdf_or_img' : 'invalid_pdf');
  if (_currentAccept.startsWith('.xlsx')) return files.some(f => /\.xls$/i.test(f?.name || '')) ? t('x2p_xls') : t('rc_wrong_type');
  if (_currentAccept.startsWith('.docx')) {
    return files.some(f => /\.doc$/i.test(f?.name || '')) ? t('err_docx_legacy_doc') : t('invalid_docx');
  }
  return t('invalid_img');
}

/**
 * A file the browser refused to read when the tool ran (js/processor.js):
 * marked in the list with a button to choose it again, in its place — the
 * other files, their order and the tool's settings stay (SPLIT-DFCC: one user
 * pressed the button 15 times in 3 s and got the same error each time).
 * @param {string} name
 */
export function markUnreadable(name) {
  const f = selectedFiles.find(x => x.name === name && !x._unreadable);
  if (!f) return;
  f._unreadable = true;
  renderList(true);
}

/**
 * Puts a newly chosen file where the unreadable one was.
 * @param {number} index
 * @param {File} file
 */
export function replaceFile(index, file) {
  if (_locked || !file || !selectedFiles[index]) return;
  if (!isFileAccepted(file, _currentAccept, ACCEPTED_MIME)) {
    showToast(_invalidMessage([file]), isPresentationFile(file) ? 10000 : 5000);
    return;
  }
  selectedFiles.splice(index, 1, file);
  renderList();
  _afterAdd([file]);
  document.dispatchEvent(new CustomEvent('pdfree:files-added', { detail: { wasEmpty: false } }));
}

/**
 * Удаляет файл по индексу
 * @param {number} index
 */
export function removeFile(index) {
  if (_locked) return; // (п.2) блокируем удаление во время обработки
  selectedFiles.splice(index, 1);
  renderList();
  // Re-init the active tool so it picks up the new files[0] (single-source-of-truth).
  // Without this, tools like OCR keep a stale _file reference to the removed file.
  if (selectedFiles.length > 0 || _currentTool === 'pdf2excel') {
    document.dispatchEvent(new CustomEvent('pdfree:file-removed'));
  }
}

/** Очищает весь список файлов */
export function clearFiles() {
  selectedFiles = [];
  renderList();
}

// ── Render ─────────────────────────────────────────────────

/** Перерисовывает список файлов и обновляет счётчик / кнопку */
export function renderList(keepSuccess = false) {
  const list = id('fileList');
  const mergeFocus = _currentTool === 'merge' ? rememberMergePages(list) : null;
  if (_currentTool === 'merge') {
    const previousStatus = id('mergeFileOrderStatus');
    if (selectedFiles.length === 0) previousStatus?.remove();
    else if (!previousStatus) {
      const status = document.createElement('div');
      status.id = 'mergeFileOrderStatus';
      status.className = 'sr-only';
      status.setAttribute('role', 'status');
      list.after(status);
    }
  }
  list.innerHTML = '';

  // jpg2pdf renders its own reorderable thumbnail grid (jpg2pdfUI.js) —
  // the numbered row list would just duplicate the same files a second
  // time on screen. Meta line / success-card / body-class side effects
  // below still need to run, so this isn't a full early return.
  //
  // scanDocument reuses that exact same thumbnail-grid UI (js/scanDocumentUI.js's
  // _previewsHtml, deliberately copied from jpg2pdfUI.js's own — see that
  // file's header) but was missing from this check, a real gap found via
  // real Playwright testing: #fileList rendered a second, fully redundant
  // "1. receipt_shadow.jpg  400 KB  ×" / "2. contract_brightcorner.jpg ..."
  // row list directly ABOVE the tool's own thumbnail grid showing the exact
  // same 2 files, on every real scan (confirmed live, not just in theory) —
  // wasted vertical space and visibly confusing on a small phone screen,
  // worse in Telegram Mini App's already-constrained WebView viewport.
  if (_currentTool === 'jpg2pdf' || _currentTool === 'scanDocument') {
    _updateMeta();
    if (!keepSuccess) id('successCard').style.display = 'none';
    document.body.classList.toggle('has-files', selectedFiles.length > 0);
    return;
  }

  selectedFiles.forEach((f, i) => {
    const el = document.createElement('div');
    el.className = 'file-item';
    // п.6: drag разрешён только когда не идёт обработка
    el.draggable  = _currentTool === 'merge' && !_locked;
    el.dataset.i  = i;

    const meta  = f._pdfMeta;
    const locked = meta?.isEncrypted;
    const lockTip = locked
      ? (meta.hasAES
          ? `AES-encrypted · cannot modify (restrictions: ${meta.restrictions.join(', ') || 'unknown'})`
          : 'Password-protected · cannot modify without owner password')
      : '';

    const isDraggable = _currentTool === 'merge' && !_locked;
    const isDuplicate = _currentTool === 'merge' &&
      selectedFiles.some((g, j) => j !== i && g.name === f.name);

    const pages = f._mergePageCount > 0 ? ` · ${f._mergePageCount}p` : '';
    const canRotate = _currentTool === 'merge' && !locked && !f._unreadable;
    const showPages = f._mergePageCount > 0 && !isMergeImage(f);
    el.innerHTML = `
      ${isDraggable ? '<span class="file-item-drag" aria-hidden="true">⠿</span>' : ''}
      <span style="font-size:16px;flex-shrink:0">${locked ? '🔒' : '📄'}</span>
      <span class="file-item-num">${i + 1}</span>
      <div class="file-item-info">
        <span class="file-item-name" title="${esc(f.name)}">${esc(f.name)}</span>
        ${isDuplicate ? '<span class="file-item-dup">⚠ Duplicate</span>' : ''}
        ${f._unreadable ? `<span class="file-item-unreadable">⚠ ${esc(t('file_unreadable_badge'))}
          <button type="button" class="file-item-reselect" data-reselect="${i}" ${_locked ? 'disabled' : ''}>${esc(t('file_choose_again'))}</button>
        </span>` : ''}
        ${_overLimit(f) ? `<span class="file-item-unreadable">⚠ ${esc(t('file_over_limit', { max: maxFileMb(_currentTool) }))}</span>` : ''}
        ${_shortHere(f) ? `<span class="file-item-unreadable">⚠ ${esc(t('file_short_memory_badge'))}</span>` : ''}
        ${f._signed ? `<span class="file-item-signed" title="${esc(t('sig_badge_tip'))}">✍ ${esc(t('sig_badge'))}</span>` : ''}
        ${locked ? `<span class="file-item-enc-warn" title="${esc(lockTip)}">
          🔒 ${meta.aesVersion || 'AES'}-encrypted — editing blocked.
          <a class="file-item-enc-help" href="#" data-enc-help="${i}" tabindex="0">How to fix ↗</a>
        </span>` : ''}
      </div>
      <span class="file-item-size">${fmtSize(f.size)}${pages}</span>
      ${_batchStatusBadge(f._batchStatus)}
      <button class="file-item-del" data-i="${i}" ${_locked ? 'disabled aria-disabled="true"' : ''}>×</button>
      ${_currentTool === 'merge' && (canRotate || selectedFiles.length > 1)
        ? mergeRotationHtml(f, i, _locked, showPages, { count: selectedFiles.length, canRotate }) : ''}
    `;

    el.querySelector('.file-item-del').setAttribute('aria-label', t('j2p_remove_image', { name: f.name }));
    list.appendChild(el);
  });

  if (_currentTool === 'merge') syncMergePages(selectedFiles, list, mergeFocus);

  if (_currentTool === 'merge' && !_locked) {
    bindDragReorder({
      container:  list,
      itemSelector: '.file-item',
      arrays:     [selectedFiles],
      onReorder:  () => document.dispatchEvent(new CustomEvent('pdfree:merge-order-changed', { detail: { via: 'drag' } })),
      isLocked:   () => _locked,
      mode:       'list',
    });
  }

  // Delegation: delete button + encryption help link
  list.onclick = e => {
    if (_locked) return;
    const btn = e.target.closest('.file-item-del');
    if (btn) { removeFile(+btn.dataset.i); return; }

    if (_currentTool === 'merge') {
      if (handleMergeRotationClick(e.target)) return;
      const move = e.target.closest('[data-merge-move]');
      if (move) {
        if (move.getAttribute('aria-disabled') === 'true') return;
        const index = Number(move.closest('.file-item').dataset.i);
        const to = index + Number(move.dataset.mergeMove);
        const [file] = selectedFiles.splice(index, 1);
        selectedFiles.splice(to, 0, file);
        document.dispatchEvent(new CustomEvent('pdfree:merge-order-changed', { detail: { via: 'buttons' } }));
        id('mergeFileOrderStatus').textContent = t('merge_file_position', {
          name: file.name, position: to + 1, total: selectedFiles.length,
        });
        return;
      }
    }

    const again = e.target.closest('[data-reselect]');
    if (again) {
      e.preventDefault();
      const idx = +again.dataset.reselect;
      const pick = document.createElement('input');
      pick.type = 'file';
      pick.accept = _currentAccept + (TOOLS[_currentTool]?.pickerAlso ? `,${TOOLS[_currentTool].pickerAlso}` : '');
      pick.onchange = () => replaceFile(idx, pick.files?.[0]);
      pick.click();
      return;
    }

    const help = e.target.closest('[data-enc-help]');
    if (help) {
      e.preventDefault();
      const idx  = parseInt(help.dataset.encHelp, 10);
      const meta = selectedFiles[idx]?._pdfMeta;
      const restricted = meta?.restrictions?.length > 0
        ? `Restrictions detected: ${meta.restrictions.join(', ')}.`
        : '';
      const ver = meta?.aesVersion || 'AES';
      showToast(t('aes_help', { ver, restricted }), 12000);
    }
  };

  _updateMeta();
  if (!keepSuccess) id('successCard').style.display = 'none';
  document.body.classList.toggle('has-files', selectedFiles.length > 0);
}

// ── Batch queue status badge ───────────────────────────────
//
// Set on individual File objects (f._batchStatus) only by processor.js's
// _runBatch(), for the compress/watermark/protect/pagenum/flatten multi-file
// queue flow.
// Absent on every other tool and on single-file selections — this renders
// nothing for those, so single-file row markup is unchanged.

const _BATCH_STATUS_ICON = { pending: '⏳', processing: '⚙️', done: '✓', error: '✗' };
const _BATCH_STATUS_KEY  = {
  pending:    'batch_status_pending',
  processing: 'batch_status_processing',
  done:       'batch_status_done',
  error:      'batch_status_error',
};

function _batchStatusBadge(status) {
  if (!status || !_BATCH_STATUS_ICON[status]) return '';
  const label = t(_BATCH_STATUS_KEY[status]);
  return `<span class="file-item-batch-status file-item-batch-status--${status}" title="${esc(label)}" aria-label="${esc(label)}">${_BATCH_STATUS_ICON[status]}</span>`;
}

/** Обновляет счётчик файлов, подсказку перетаскивания и состояние кнопки */
function _updateMeta() {
  const count = selectedFiles.length;
  const total = selectedFiles.reduce((s, f) => s + f.size, 0);
  const btn   = id('mergeBtn');

  if (count > 0) {
    const countEl = id('fileCount');
    countEl.style.display = 'block';
    let metaStr = tp(count, 'file_count_one', 'file_count_many');
    if (_currentTool === 'merge') {
      const scanned   = selectedFiles.filter(f => f._mergePageCount != null);
      const pageTotal = scanned.reduce((s, f) => s + (f._mergePageCount || 0), 0);
      if (scanned.length > 0) metaStr += ` · ${tp(pageTotal, 'page_count_one', 'page_count_many')}`;
    }
    metaStr += ` · ${fmtSize(total)}`;
    // Watermark removal and alternating the two halves of one scan accept one PDF.
    const mergeMin = _currentTool === 'merge' && !getWmRemove() && getMergeOrder().order !== 'alternate' ? 2 : 1;
    if (!_locked && count < mergeMin) metaStr += ` · ${t('merge_add_one_more')}`;
    countEl.textContent = metaStr;
    if (!_locked && count < mergeMin && !isMergeImage(selectedFiles[0]) && !selectedFiles[0]._unreadable) {
      const rotate = document.createElement('button');
      rotate.type = 'button';
      rotate.className = 'merge-open-rotate';
      rotate.textContent = t('merge_open_rotate');
      rotate.onclick = () => {
        if (_locked || selectedFiles.length !== 1) return;
        const [file] = selectedFiles;
        file._mergeRotateHandoff = { whole: file._rotate || 0, pages: file._pageTurns?.slice() || [] };
        document.dispatchEvent(new CustomEvent('pdfree:open-tool', { detail: { tool: 'rotate', files: [file] } }));
      };
      countEl.append(' ', rotate);
    }

    const showHint = count > 1 && _currentTool === 'merge' && !_locked;
    const hint = id('reorderHint');
    if (hint) hint.hidden = !showHint;

    if (!_locked) btn.disabled = count < mergeMin;
  } else {
    hide('fileCount');
    hide('reorderHint');
    if (!_locked) btn.disabled = true;
  }
}



// A tool panel that can't open a file asks this before showing an error of
// its own: a file that isn't a PDF at all is removed by _preflightPDF, which
// says so — a parser's raw "Failed to parse PDF document … No PDF header
// found" on top of that only confused (Resize, Pages per Sheet; found by the
// nightly robustness run, 2026-10-14).
export async function wasRejectedAsNotPdf(files) {
  await Promise.all(files.map(f => f._encryptionCheck).filter(Boolean));
  return files.some(f => !selectedFiles.includes(f));
}

// ── Setup input listeners ──────────────────────────────────

/**
 * Инициализирует слушатели для fileInput и drop zone.
 * Вызывается один раз из app.js.
 */
export function initFileListeners() {
  const fileInput = id('fileInput');
  const dropZone  = id('dropZone');

  // Keep keyboard focus clear of Merge's sticky header and download button.
  id('fileList').addEventListener('focusin', e => {
    const control = e.target.closest('button, a');
    if (_currentTool === 'merge' && control?.matches(':focus-visible')) {
      control.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  });

  fileInput.addEventListener('change', function (e) {
    if (_locked) return;
    addFiles(Array.from(e.target.files));
    this.value = '';
  });

  dropZone.addEventListener('dragover',  e => { e.preventDefault(); if (!_locked) dropZone.classList.add('drag-over'); });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag-over'));
  dropZone.addEventListener('drop', e => {
    e.preventDefault();
    dropZone.classList.remove('drag-over');
    if (!_locked) addFiles(Array.from(e.dataTransfer.files));
  });
}
