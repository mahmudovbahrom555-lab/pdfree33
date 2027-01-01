// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// ============================================================
//  splitWorker.js — Dedicated Web Worker for Split (separate-files
//  mode) and Extract (single-file mode).
//
//  Deliberately NOT part of worker.js (off-limits per CLAUDE.md).
//  Same pattern as js/organizeWorker.js / js/resizeWorker.js: a
//  standalone classic worker, driven by js/processor.js's
//  _runSplit() on the main thread.
//
//  Forked out of worker.js's own handleSplit() (js/worker.js:613-735)
//  to fix an O(N pages) peak-memory bug: the old shared-worker path
//  built every per-page PDF into one `results[]` array before a single
//  final postMessage, holding N page-buffers in RAM at once — a real
//  user hit an out-of-memory crash this way (error ID SPLIT-7058).
//  This version streams each page back via its OWN postMessage the
//  moment it's ready, so processor.js can feed it straight into JSZip
//  and drop the reference — same "don't accumulate, stream+discard"
//  principle as pdf2jpg's export pipeline (processor.js's own
//  "Memory-efficient streaming pipeline" comment, ~line 1789), just
//  running in a worker instead of on the main thread.
//
//  Message contract:
//   in  → { file: ArrayBuffer, options: {
//             pages: number[], mode: 'single'|'separate'|'groups',
//             groups?: number[][]   ('groups': one PDF per group, as 'separate')
//             removeWatermarks: boolean } }
//   out (mode:'single', byte-identical to the old shared-worker contract):
//        { type: 'progress', value, label }
//        { type: 'done', result: ArrayBuffer, mode: 'single', totalPages }
//        [ArrayBuffer transferred]
//   out (mode:'separate', NEW streaming contract):
//        { type: 'progress', value, label }
//        { type: 'page', name: string, buffer: ArrayBuffer,
//          index: number, total: number }   [buffer transferred, ONE per page]
//        { type: 'done', mode: 'separate', totalPages }   (no buffers — all
//          already delivered via individual 'page' messages)
//   error (either mode): { type: 'error', message }
//
//  _stripAnnotations/_stripOCGs/_removeWatermarks and
//  _filterOutlinesForSurvivors below are VERBATIM copies of worker.js's
//  own versions (js/worker.js:153-283, 535-612) — same "deliberately
//  duplicated, not imported" approach js/mangaSplitWorker.js and
//  js/resizeWorker.js already use for _flattenPageTreeResources
//  (worker.js is off-limits and this is a separate classic-worker
//  context with no module import). Sync manually if worker.js's
//  versions ever change. _flattenPageTreeResources itself is NOT
//  needed here — confirmed it's only used by handleMerge, never by
//  handleSplit.
//
//  THIS FILE IS THE ONLY LIVE SPLIT/EXTRACT IMPLEMENTATION. worker.js's
//  own handleSplit()/case 'split' (and its private
//  _filterOutlinesForSurvivors) are dead code — processor.js's _runSplit
//  always routes here via _ensureSplitWorker(), never to the shared
//  worker. worker.js is off-limits so that dead copy can't be removed;
//  don't mistake it for a second implementation or "fix" a bug there —
//  it will never run. (dead-code audit, 2026-09-23)
// ============================================================

importScripts('./vendor/pdf-lib.min.js');
importScripts('./pageTreeCounts.js');

self.onmessage = async (e) => {
  // the job holds the file's bytes, not this event: let go of after loading —
  // pdf-lib copies every stream it reads, so the bytes are needed no longer
  // (organize, a 208 MB scan: run peak −30 %, 2026-12-26)
  const job = { file: e.data.file, options: e.data.options };
  e = null;
  try {
    await handleSplit(job, job.options);
  } catch (err) {
    self.postMessage({ type: 'error', message: err.message });
  }
};

// ── Watermark removal (verbatim copy of worker.js:153-283) ─────────────

function _stripAnnotations(pdf) {
  const { PDFName, PDFArray, PDFRef } = PDFLib;
  const ctx = pdf.context;

  for (const page of pdf.getPages()) {
    const annotsVal = page.node.get(PDFName.of('Annots'));
    if (!annotsVal) continue;

    // /Annots may be a direct array or an indirect reference — resolve both
    const annots = annotsVal instanceof PDFRef ? ctx.lookup(annotsVal) : annotsVal;
    if (!(annots instanceof PDFArray)) continue;

    const kept = [];
    for (let i = 0; i < annots.size(); i++) {
      const itemRef = annots.get(i);
      const item    = itemRef instanceof PDFRef ? ctx.lookup(itemRef) : itemRef;

      // If annotation is unreadable, keep it (safe default)
      const subtype = item?.get?.(PDFName.of('Subtype'))?.toString() ?? '';
      if (subtype !== '/Stamp' && subtype !== '/Watermark') {
        kept.push(itemRef);
      }
    }

    if (kept.length === annots.size()) continue;  // nothing matched, skip

    if (kept.length === 0) {
      page.node.delete(PDFName.of('Annots'));
    } else {
      const newAnnots = PDFArray.withContext(ctx);
      kept.forEach(ref => newAnnots.push(ref));
      page.node.set(PDFName.of('Annots'), newAnnots);
    }
  }
}

// Phase 2: disable OCGs (Optional Content Groups / layers) whose /Name
// matches common watermark patterns. Modifies /OCProperties/D/OFF in the
// catalog — never touches page content streams. Returns count disabled.
function _stripOCGs(pdf) {
  const { PDFName, PDFArray, PDFRef, PDFDict, PDFString, PDFHexString } = PDFLib;
  const ctx = pdf.context;

  const WM_NAMES = /watermark|wm\b|stamp|draft|confidential|background|bg\b|overlay|sample|do.not.copy/i;

  const ocpVal = pdf.catalog.get(PDFName.of('OCProperties'));
  if (!ocpVal) return 0;
  const ocp = ocpVal instanceof PDFRef ? ctx.lookup(ocpVal) : ocpVal;
  if (!(ocp instanceof PDFDict)) return 0;

  const ocgsVal = ocp.get(PDFName.of('OCGs'));
  if (!ocgsVal) return 0;
  const ocgs = ocgsVal instanceof PDFRef ? ctx.lookup(ocgsVal) : ocgsVal;
  if (!(ocgs instanceof PDFArray)) return 0;

  // Collect refs of OCGs whose name matches watermark patterns
  const toOff = [];
  for (let i = 0; i < ocgs.size(); i++) {
    const ref = ocgs.get(i);
    const ocg = ref instanceof PDFRef ? ctx.lookup(ref) : ref;
    if (!(ocg instanceof PDFDict)) continue;

    const nameObj = ocg.get(PDFName.of('Name'));
    let name = '';
    if (nameObj instanceof PDFString || nameObj instanceof PDFHexString) {
      name = nameObj.decodeText();
    }
    if (WM_NAMES.test(name)) toOff.push(ref);
  }
  if (toOff.length === 0) return 0;

  // Get default view dictionary /D
  const dVal = ocp.get(PDFName.of('D'));
  if (!dVal) return 0;
  const d = dVal instanceof PDFRef ? ctx.lookup(dVal) : dVal;
  if (!(d instanceof PDFDict)) return 0;

  const toOffNums = new Set(toOff.map(r => r instanceof PDFRef ? r.objectNumber : -1));
  const baseState = d.get(PDFName.of('BaseState'))?.toString() ?? '/ON';

  // Helper: rebuild /ON array excluding toOff targets
  const _filterOn = () => {
    const onVal = d.get(PDFName.of('ON'));
    if (!onVal) return;
    const on = onVal instanceof PDFRef ? ctx.lookup(onVal) : onVal;
    if (!(on instanceof PDFArray)) return;
    const kept = PDFArray.withContext(ctx);
    for (let i = 0; i < on.size(); i++) {
      const r = on.get(i);
      if (!toOffNums.has(r instanceof PDFRef ? r.objectNumber : -1)) kept.push(r);
    }
    d.set(PDFName.of('ON'), kept);
  };

  if (baseState === '/OFF') {
    // Default is OFF — just remove targets from /ON so they stay hidden
    _filterOn();
  } else {
    // Default is ON — push targets into /OFF and remove from /ON
    let offArray;
    const offVal = d.get(PDFName.of('OFF'));
    if (offVal) {
      const existing = offVal instanceof PDFRef ? ctx.lookup(offVal) : offVal;
      offArray = existing instanceof PDFArray ? existing : PDFArray.withContext(ctx);
    } else {
      offArray = PDFArray.withContext(ctx);
      d.set(PDFName.of('OFF'), offArray);
    }

    const alreadyOff = new Set();
    for (let i = 0; i < offArray.size(); i++) {
      const r = offArray.get(i);
      if (r instanceof PDFRef) alreadyOff.add(r.objectNumber);
    }
    for (const ref of toOff) {
      if (ref instanceof PDFRef && !alreadyOff.has(ref.objectNumber)) {
        offArray.push(ref);
        alreadyOff.add(ref.objectNumber);
      }
    }
    _filterOn();
  }

  return toOff.length;
}

// Combined entry point called by all handlers
function _removeWatermarks(pdf) {
  _stripAnnotations(pdf);
  _stripOCGs(pdf);
}

// ── Bookmark-preserving Outlines filter (verbatim copy of worker.js:502-612) ──
// Used by handleSplit below instead of unconditionally deleting /Outlines
// whenever pages are removed (see that fix's own history: dangling bookmarks
// pointing at excluded pages leaked their full content, since removePage()
// only unlinks a page from /Pages — the page object itself, and anything
// still referencing it from elsewhere in the catalog like /Outlines, is
// untouched and still resolves).
//
// This keeps whichever bookmarks still point at a SURVIVING page, dropping
// only the ones that pointed at excluded pages — matches competitor A's observed
// behavior (competitor comparison, 2026-09), a real UX improvement over
// blanket-deleting every bookmark just because SOME page was removed.
//
// No page-index renumbering is needed: a PDF /Dest array's first element is
// a direct object reference to the target page dictionary, not an ordinal
// index — removePage() never reassigns a surviving page's object identity,
// only its position in the /Pages tree, so a kept page's bookmark reference
// is still exactly correct regardless of where that page ends up.
//
// Deliberately scoped, fail-closed: only handles the two destination shapes
// pdf-lib itself and virtually every real-world PDF generator use — a direct
// /Dest array, or a /GoTo action's /D array. Named destinations (resolved via
// the catalog's /Names/Dests tree) and any other action type (/GoToR, /URI,
// …) are NOT resolved here — if a bookmark's target page can't be proven to
// survive, it's dropped rather than kept, matching the original fix's own
// priority: losing a benign bookmark is an acceptable cost, leaking excluded
// content through an unhandled destination shape is not.
//
// Also doesn't promote orphaned grandchildren: if a bookmark's OWN target
// page was removed, its entire subtree is dropped too, even if some
// descendant bookmark pointed at a surviving page — a real but rare shape
// (a removed section's own heading bookmark with a kept sub-bookmark inside
// it), not handled to keep this correct and reviewable rather than exhaustive.
function _filterOutlinesForSurvivors(doc, survivingRefTags) {
  const { PDFName, PDFDict, PDFArray, PDFRef, PDFNumber } = PDFLib;
  const outlinesObj = doc.catalog.get(PDFName.of('Outlines'));
  if (!outlinesObj) return; // no bookmarks at all — nothing to do

  const outlinesDict = doc.context.lookup(outlinesObj, PDFDict);
  if (!outlinesDict) return;

  // Types checked by hand, NOT via lookupMaybe(key, PDFArray): that THROWS on
  // any other type instead of returning undefined, so a named destination (a
  // string/name — what LaTeX/hyperref writes, i.e. essentially every arXiv
  // paper) crashed the whole split/extract ("Expected instance of PDFArray,
  // but got instance of PDFString" — 8 of 9 real arXiv papers in the
  // regression corpus) instead of being dropped as documented above.
  const asArray = v => { const o = doc.context.lookup(v); return o instanceof PDFArray ? o : null; };
  function destPageRef(itemDict) {
    let destArr = asArray(itemDict.get(PDFName.of('Dest')));
    if (!destArr) {
      const action = doc.context.lookup(itemDict.get(PDFName.of('A')));
      if (action instanceof PDFDict) destArr = asArray(action.get(PDFName.of('D')));
    }
    if (!destArr || destArr.size() === 0) return null;
    const first = destArr.get(0);
    return first instanceof PDFRef ? first : null;
  }

  // Prunes the sibling chain starting at `firstRef` (mutating items in place
  // to relink around dropped siblings/children). Returns the new
  // { first, last, count } for this level, or null if nothing survived.
  function prune(firstRef) {
    let curRef = firstRef;
    let newFirst = null, newLast = null, count = 0;
    while (curRef) {
      const item    = doc.context.lookup(curRef, PDFDict);
      const nextRef = item.get(PDFName.of('Next'));

      const childFirstRef = item.get(PDFName.of('First'));
      let childResult = null;
      if (childFirstRef) {
        childResult = prune(childFirstRef);
        if (childResult) {
          item.set(PDFName.of('First'), childResult.first);
          item.set(PDFName.of('Last'), childResult.last);
          item.set(PDFName.of('Count'), PDFNumber.of(childResult.count));
        } else {
          item.delete(PDFName.of('First'));
          item.delete(PDFName.of('Last'));
          item.delete(PDFName.of('Count'));
        }
      }

      const pageRef = destPageRef(item);
      if (pageRef && survivingRefTags.has(pageRef.tag)) {
        if (newFirst === null) {
          item.delete(PDFName.of('Prev'));
        } else {
          item.set(PDFName.of('Prev'), newLast);
          doc.context.lookup(newLast, PDFDict).set(PDFName.of('Next'), curRef);
        }
        newFirst = newFirst ?? curRef;
        newLast  = curRef;
        count   += 1 + (childResult ? childResult.count : 0);
      }
      // else: drop this item — its Next is simply never followed into the
      // new chain, and (since it's now unreachable from the catalog) neither
      // is whatever remained of its own already-pruned subtree.

      curRef = nextRef;
    }
    if (newLast !== null) doc.context.lookup(newLast, PDFDict).delete(PDFName.of('Next'));
    return newFirst ? { first: newFirst, last: newLast, count } : null;
  }

  const firstRef = outlinesDict.get(PDFName.of('First'));
  const result    = firstRef ? prune(firstRef) : null;

  if (result) {
    outlinesDict.set(PDFName.of('First'), result.first);
    outlinesDict.set(PDFName.of('Last'), result.last);
    outlinesDict.set(PDFName.of('Count'), PDFNumber.of(result.count));
  } else {
    doc.catalog.delete(PDFName.of('Outlines'));
  }
}

// pdf-lib's save() writes every object the document holds, reachable or not, and
// removePage() only unlinks a page from the /Pages tree — so each "one-page" file
// still carried every other page's images, fonts and content: splitting a 150 MB
// 47-page scan produced 47 files of 150 MB each (a 7 GB ZIP that ran the tab out
// of memory), and an extracted page still contained the pages the user left out,
// recoverable from the file (measured 2026-10-03). Unlinking is not enough either:
// document-wide structures still point at every page — LaTeX's named
// destinations (/Names /Dests), the accessibility tag tree (/StructTreeRoot, each
// tag's /Pg), form widgets (/P) — and through a removed page its content stays
// reachable. So a reference to a removed page is cut to null wherever it sits
// (a reference to a missing object reads as null anyway, PDF 32000-1 §7.3.10):
// links and tags for the kept pages stay intact, and whatever only the removed
// pages used is no longer reached from the catalog or document info and is
// dropped before saving.
// A form's fields are listed in the catalog's /AcroForm, not in the pages:
// removePage() left every field of every page — its value too — in each
// output, not shown but in the file (found 2027-01-01 testing a zh Split
// report). Same class as the bookmarks above. Kept: the fields with a widget
// on a page that stays, and of those only those widgets; the rest leaves
// /Fields and /CO and its value, and _pruneUnreachable drops it. XFA holds
// every field's data as well: it goes when a page goes (viewers then show
// the AcroForm fields).
function _filterFormForSurvivors(doc) {
  const { PDFName, PDFDict, PDFArray, PDFRef } = PDFLib;
  const ctx = doc.context;
  const acro = doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
  if (!acro) return;
  // widgets of the pages left — read from the page tree, as getPages()'s
  // cache still lists the removed pages (see 'separate' below)
  const onPage = new Set();
  const walk = node => {
    const kids = node.lookupMaybe(PDFName.of('Kids'), PDFArray);
    for (let i = 0; kids && i < kids.size(); i++) {
      const kid = ctx.lookup(kids.get(i));
      if (!(kid instanceof PDFDict)) continue;
      if (kid.get(PDFName.of('Type')) === PDFName.of('Page')) {
        const annots = kid.lookupMaybe(PDFName.of('Annots'), PDFArray);
        for (let a = 0; annots && a < annots.size(); a++) { const ref = annots.get(a); if (ref instanceof PDFRef) onPage.add(ref.tag); }
      } else walk(kid);
    }
  };
  walk(doc.catalog.lookup(PDFName.of('Pages'), PDFDict));
  const kept = new Set();
  const keep = ref => {
    const node = ctx.lookup(ref);
    if (!(node instanceof PDFDict)) return false;
    const kids = node.lookupMaybe(PDFName.of('Kids'), PDFArray);
    let stays = !kids && ref instanceof PDFRef && onPage.has(ref.tag);
    if (kids) {
      const left = PDFArray.withContext(ctx);
      for (let i = 0; i < kids.size(); i++) if (keep(kids.get(i))) left.push(kids.get(i));
      node.set(PDFName.of('Kids'), left);
      stays = left.size() > 0;
    }
    if (stays) { if (ref instanceof PDFRef) kept.add(ref.tag); return true; }
    for (const key of ['V', 'DV', 'RV', 'AP']) node.delete(PDFName.of(key));
    return false;
  };
  const fields = acro.lookupMaybe(PDFName.of('Fields'), PDFArray);
  if (fields) {
    const left = PDFArray.withContext(ctx);
    for (let i = 0; i < fields.size(); i++) if (keep(fields.get(i))) left.push(fields.get(i));
    acro.set(PDFName.of('Fields'), left);
  }
  const order = acro.lookupMaybe(PDFName.of('CO'), PDFArray);
  if (order) {
    const left = PDFArray.withContext(ctx);
    for (let i = 0; i < order.size(); i++) { const ref = order.get(i); if (ref instanceof PDFRef && kept.has(ref.tag)) left.push(ref); }
    if (left.size()) acro.set(PDFName.of('CO'), left); else acro.delete(PDFName.of('CO'));
  }
  if (acro.has(PDFName.of('XFA'))) {
    acro.delete(PDFName.of('XFA'));
    doc.catalog.delete(PDFName.of('NeedsRendering'));
  }
}

function _pruneUnreachable(doc) {
  const { PDFRef, PDFDict, PDFArray, PDFStream, PDFName, PDFNull } = PDFLib;
  const ctx = doc.context;
  const isPage = obj => obj instanceof PDFDict && obj.get(PDFName.of('Type')) === PDFName.of('Page');
  // the pages still in the /Pages tree (getPages() is cached and goes stale after removePage)
  const kept = new Set();
  const walkTree = node => {
    const kids = node.lookupMaybe(PDFName.of('Kids'), PDFArray);
    for (let i = 0; kids && i < kids.size(); i++) {
      const ref = kids.get(i);
      const kid = ctx.lookup(ref);
      if (isPage(kid)) kept.add(ref.tag); else if (kid instanceof PDFDict) walkTree(kid);
    }
  };
  walkTree(doc.catalog.lookup(PDFName.of('Pages'), PDFDict));
  const removedPage = value => value instanceof PDFRef && !kept.has(value.tag) && isPage(ctx.lookup(value));

  const reached = new Set();
  // the trailer's roots: catalog, document info and, for an encrypted file, its /Encrypt dictionary
  const stack = [ctx.trailerInfo.Root, ctx.trailerInfo.Info, ctx.trailerInfo.Encrypt].filter(Boolean);
  while (stack.length) {
    const obj = stack.pop();
    if (obj instanceof PDFRef) {
      if (reached.has(obj.tag)) continue;
      reached.add(obj.tag);
      const target = ctx.lookup(obj);
      if (target) stack.push(target);
    } else if (obj instanceof PDFDict) {
      for (const [key, value] of obj.entries()) {
        if (removedPage(value)) obj.set(key, PDFNull); else stack.push(value);
      }
    } else if (obj instanceof PDFArray) {
      for (let i = 0; i < obj.size(); i++) {
        const value = obj.get(i);
        if (removedPage(value)) obj.set(i, PDFNull); else stack.push(value);
      }
    } else if (obj instanceof PDFStream) {
      stack.push(obj.dict);
    }
  }
  for (const [ref] of ctx.enumerateIndirectObjects()) {
    if (!reached.has(ref.tag)) ctx.delete(ref);
  }
}

// A document as PDFDocument.load() would give it again, made from one already
// parsed: each output page used to parse the whole file anew, and a 155 MB
// 660-page book took ~34 min that way (3.1 s a parse) — 20 % of the >50 MB
// splits never got a file (2026-12-10). Dictionaries and arrays are copied all
// the way down, since what follows edits them in place (removePage, the bookmark
// filter, _pruneUnreachable cutting references to other pages); stream bytes,
// which nothing edits, are shared. Same object numbers, so the same file.
function _copyDoc(src) {
  const { PDFDocument, PDFContext, PDFDict, PDFArray, PDFRawStream, PDFPageLeaf } = PDFLib;
  const ctx = PDFContext.create();
  ctx.header = src.context.header;
  const copy = obj => {
    if (obj instanceof PDFDict) {
      const map = new Map();
      for (const [key, value] of obj.entries()) map.set(key, copy(value));
      return obj instanceof PDFPageLeaf
        ? PDFPageLeaf.fromMapWithContext(map, ctx, obj.autoNormalizeCTM)
        : obj.constructor.fromMapWithContext(map, ctx);
    }
    if (obj instanceof PDFArray) {
      const array = PDFArray.withContext(ctx);
      for (let i = 0; i < obj.size(); i++) array.push(copy(obj.get(i)));
      return array;
    }
    if (obj instanceof PDFRawStream) return PDFRawStream.of(copy(obj.dict), obj.contents);
    return obj;   // names, numbers, strings, refs, null: never edited
  };
  for (const [ref, obj] of src.context.enumerateIndirectObjects()) ctx.assign(ref, copy(obj));
  ctx.largestObjectNumber = src.context.largestObjectNumber;
  ctx.trailerInfo = { ...src.context.trailerInfo };
  return new PDFDocument(ctx, true, true);   // load()'s own steps: ignoreEncryption, updateMetadata
}

// The pages given, in their order, as one PDF: a copy of the parsed source
// with every other page removed — see the comments inside for why removal
// (not copyPages) and why bookmarks of removed pages go too. Shared by
// 'single' (one file) and 'groups' (one file per group of pages).
async function _keepPages(peekDoc, pageCount, pages, options) {
  // ── Extract: keep only selected pages, preserve all shared resources ──
  // pdf-lib copyPages() misses inherited page-tree resources (fonts, XObjects
  // referenced at the /Pages node level), producing blank pages for many PDFs.
  // removePage() operates within the same document context so all inherited
  // resources remain reachable by the kept pages.
  const srcDoc = _copyDoc(peekDoc);
  // removePage() finds pages by /Count — a wrong one fails it (SPLIT-37EA)
  self.fixPageTreeCounts(srcDoc);
  if (options.removeWatermarks) _removeWatermarks(srcDoc);
  const keepSet = new Set(pages.map(p => p - 1)); // convert to 0-indexed
  // Captured BEFORE removePage() — page object identity (and therefore a
  // bookmark's /Dest reference to it) is unaffected by removal, only the
  // /Pages tree linkage changes, so these refs stay valid for the filter
  // below regardless of the pages' new ordinal positions.
  const survivingRefTags = new Set();
  const pagesBeforeRemoval = srcDoc.getPages();
  for (const idx of keepSet) survivingRefTags.add(pagesBeforeRemoval[idx].ref.tag);
  // Captured BEFORE removal for the same reason as survivingRefTags above —
  // these PDFPage objects stay valid (same doc, same underlying refs) no
  // matter what removePage() does below, and this is the sequence Extract's
  // "reverse page order" option (and any future out-of-order selection)
  // actually needs in the output.
  const orderedPageObjs = pages.map(p => pagesBeforeRemoval[p - 1]);
  for (let i = pageCount - 1; i >= 0; i--) {
    if (!keepSet.has(i)) srcDoc.removePage(i);
  }
  // removePage() only removes pages, it never reorders the survivors — they
  // stay in their original relative order regardless of what sequence
  // `pages` was given in. That's correct for a plain subset extraction, but
  // silently ignores the "reverse" option and any other non-ascending
  // selection. Only pay for a reorder pass when the requested order and the
  // now-ascending survivor order actually differ (the common case — no
  // reverse, ascending pick — needs none).
  const needsReorder = pages.some((p, i) => i > 0 && p <= pages[i - 1]);
  if (needsReorder) {
    for (let i = srcDoc.getPageCount() - 1; i >= 0; i--) srcDoc.removePage(i);
    for (const pageObj of orderedPageObjs) srcDoc.addPage(pageObj);
  }
  // removePage() only unlinks a page from the /Pages tree — the source
  // document's /Outlines (bookmarks) still reference the removed pages by
  // object ref, and those refs still resolve (pdf-lib's save() doesn't
  // garbage-collect objects reachable from ANY part of the catalog, not
  // just /Pages). Left alone, the exported file both shows dangling
  // bookmarks pointing outside the visible page range AND keeps the
  // "removed" pages' full content recoverable through them — a real
  // content-retention bug for the common case of extracting a subset to
  // deliberately exclude other pages before sharing. Filtering /Outlines
  // down to only the bookmarks whose target page survived (see
  // _filterOutlinesForSurvivors's own header comment) closes the same leak
  // while preserving navigation for the pages that are actually still here.
  if (pages.length < pageCount) {
    _filterOutlinesForSurvivors(srcDoc, survivingRefTags);
    _filterFormForSurvivors(srcDoc);
  }
  _pruneUnreachable(srcDoc);
  return srcDoc.save();
}

// ── Split handler ────────────────────────────────────────────────────
// 'single' branch is a verbatim copy of worker.js:630-685 (unchanged wire
// shape). 'separate' branch is worker.js:693-716's same per-page algorithm,
// but streams each page back via its own postMessage instead of
// accumulating into one results[] array — see this file's header comment
// for the memory-fix rationale.

async function handleSplit(job, options) {
  const { PDFDocument } = PDFLib;

  // Parsed once; every output is a _copyDoc() of it. Not updated itself
  // (updateMetadata: false) — each copy gets its own dates, as a fresh load did.
  const peekDoc   = await PDFDocument.load(job.file, { ignoreEncryption: true, updateMetadata: false });
  job.file = null;
  // AES-encrypted PDFs load without throwing (ignoreEncryption bypasses the header check)
  // but their content streams remain encrypted → saved output has white/blank pages.
  if (peekDoc.context.trailerInfo?.Encrypt) throw new Error('pdf-aes-encrypted');
  const pageCount = peekDoc.getPageCount();

  // Filter to pages that actually exist in the document
  const pages = (options.pages || []).filter(p => p >= 1 && p <= pageCount);
  if (pages.length === 0) throw new Error('No valid pages selected');

  self.postMessage({ type: 'progress', value: 5, label: 'Loading PDF...' });

  if (options.mode === 'single') {
    self.postMessage({ type: 'progress', value: 50, label: 'Saving...' });
    const bytes = await _keepPages(peekDoc, pageCount, pages, options);
    self.postMessage(
      { type: 'done', result: bytes.buffer, mode: 'single', totalPages: pages.length },
      [bytes.buffer]
    );

  } else if (options.mode === 'groups') {
    // ── Split into parts: each group of pages (a range the person cut) → one
    // PDF, streamed back one at a time like 'separate' (2026-12-25: people
    // re-ran Split up to 69 times on one file, one range per run).
    const groups = (options.groups || [])
      .map(g => g.filter(p => p >= 1 && p <= pageCount))
      .filter(g => g.length);
    if (!groups.length) throw new Error('No valid pages selected');
    const width = String(groups.length).length;
    for (let i = 0; i < groups.length; i++) {
      const group = groups[i];
      const bytes = await _keepPages(peekDoc, pageCount, group, options);
      // the pages it holds, runs as "6-8": a painted file of pages 1 and 5 is
      // "1_5", never "1-5"
      const span = group.reduce((runs, p) => {
        const run = runs[runs.length - 1];
        if (run && p === run[1] + 1) run[1] = p; else runs.push([p, p]);
        return runs;
      }, []).map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join('_');
      self.postMessage(
        { type: 'page', name: `part_${String(i + 1).padStart(width, '0')}_pages_${span}.pdf`, buffer: bytes.buffer, index: i, total: groups.length },
        [bytes.buffer]
      );
      self.postMessage({
        type:  'progress',
        value: 10 + Math.round(((i + 1) / groups.length) * 80),
        label: `Part ${i + 1} of ${groups.length}...`,
      });
    }
    self.postMessage({ type: 'done', mode: 'groups', totalPages: groups.length });

  } else {
    // ── Split: each selected page → individual PDF, streamed back one at a
    // time (the fix — see this file's header comment). Same resource-
    // preservation approach as 'single': a fresh copy of the doc per page
    // (_copyDoc, not a re-parse) with all other pages removed.
    for (let i = 0; i < pages.length; i++) {
      const pageNum = pages[i];
      const pageDoc = _copyDoc(peekDoc);
      self.fixPageTreeCounts(pageDoc);     // as in 'single' (SPLIT-37EA)
      if (options.removeWatermarks) _removeWatermarks(pageDoc);
      // Captured BEFORE removePage() — pdf-lib's getPages() is backed by a
      // cache that removePage() never invalidates (only insert/add paths do,
      // confirmed by reading pdf-lib's own source), so reading it AFTER the
      // removal loop below would silently return the stale pre-removal
      // array every time, always resolving to the wrong (original index 0)
      // page. Matches the same "capture refs before mutating" approach the
      // 'single' branch above already uses for this exact reason.
      const survivingRefTag = pageDoc.getPages()[pageNum - 1].ref.tag;
      for (let j = pageCount - 1; j >= 0; j--) {
        if (j !== pageNum - 1) pageDoc.removePage(j);
      }
      // Same dangling-bookmark/content-retention fix as the 'single' branch
      // above — every per-page split here removes all but 1 page, so this is
      // unconditional whenever the source had more than 1 page. Only one page
      // object survives per output, so the surviving set is just that page's
      // own ref — any bookmark that was pointing at THIS specific page (there
      // may be more than one) is kept, everything else dropped.
      if (pageCount > 1) {
        _filterOutlinesForSurvivors(pageDoc, new Set([survivingRefTag]));
        _filterFormForSurvivors(pageDoc);   // and its form fields, as in 'single'
      }
      _pruneUnreachable(pageDoc);
      const bytes = await pageDoc.save();
      // THE FIX: send this page immediately and let its buffer be transferred
      // (detached, freed) rather than accumulating into an array that would
      // hold all N pages' bytes in memory simultaneously until the loop ends.
      self.postMessage(
        { type: 'page', name: `page_${pageNum}.pdf`, buffer: bytes.buffer, index: i, total: pages.length },
        [bytes.buffer]
      );
      self.postMessage({
        type:  'progress',
        value: 10 + Math.round(((i + 1) / pages.length) * 80),
        label: `Page ${i + 1} of ${pages.length}...`,
      });
    }
    self.postMessage({ type: 'done', mode: 'separate', totalPages: pages.length });
  }
}
