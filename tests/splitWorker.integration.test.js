// ============================================================
//  tests/splitWorker.integration.test.js
//
//  Integration tests for js/splitWorker.js's handleSplit().
//
//  Sibling of (NOT a replacement for) tests/worker.integration.test.js's
//  own handleSplit tests — that file keeps testing js/worker.js's own
//  now-dead copy of handleSplit (worker.js is off-limits so it's left
//  untouched, harmless dead code). This file tests the LIVE copy that
//  js/splitWorker.js actually ships, forked out specifically to fix an
//  O(N pages) peak-memory bug in 'separate' mode (see splitWorker.js's
//  own header comment — a real user hit an out-of-memory crash,
//  error ID SPLIT-7058).
//
//  Same harness pattern as tests/resizeWorker.integration.test.js — see
//  that file's header for why we test the handler function directly
//  instead of the real Worker (postMessage doesn't exist in Node).
//
//  'single' mode assertions below are ported UNCHANGED from
//  worker.integration.test.js's own handleSplit coverage — the fork was
//  verified byte-identical for this branch (see splitWorker.js's header),
//  and these tests are the regression guard for that claim staying true
//  over time, not just at fork time. 'separate' mode assertions are NEW:
//  the streaming message contract (individual 'page' messages instead of
//  one batched 'done' with a results array) is the actual behavior change.
//
//  Run: node tests/splitWorker.integration.test.js
// ============================================================

import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dir = dirname(fileURLToPath(import.meta.url));

const PDFLib = await import('pdf-lib');

const messages = [];
global.self = {
  postMessage: (msg) => messages.push(msg),
  onmessage:   null,
};
global.PDFLib = PDFLib;   // splitWorker.js reads PDFLib from global scope (verbatim copy of worker.js's own convention)

const FIXTURES = join(__dir, 'fixtures');

function toArrayBuffer(buf) {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}
const fix = (name) => toArrayBuffer(readFileSync(join(FIXTURES, name)));

const _normal1 = fix('normal-1page.pdf');
const _normal3 = fix('normal-3page.pdf');
const clone = (buf) => buf.slice(0);  // ArrayBuffer.slice() = fresh copy — handleSplit transfers (detaches) buffers
const normal1 = () => clone(_normal1);
const normal3 = () => clone(_normal3);

// Same bookmarked-3-page fixture construction as worker.integration.test.js's
// _buildBookmarked3Page — duplicated here rather than imported (that file
// doesn't export it, and it's cheap to rebuild).
async function _buildBookmarked3Page() {
  const { PDFDocument, PDFName, PDFString } = PDFLib;
  const doc = await PDFDocument.load(_normal3.slice(0));
  const pages = doc.getPages();
  const itemRefs = pages.map(() => doc.context.nextRef());
  pages.forEach((page, i) => {
    const item = doc.context.obj({
      Title: PDFString.of(`Bookmark ${i + 1}`),
      Dest:  [page.ref, PDFName.of('Fit')],
    });
    if (i < pages.length - 1) item.set(PDFName.of('Next'), itemRefs[i + 1]);
    if (i > 0) item.set(PDFName.of('Prev'), itemRefs[i - 1]);
    doc.context.assign(itemRefs[i], item);
  });
  const outlineRef = doc.context.register(doc.context.obj({
    Type:  PDFName.of('Outlines'),
    First: itemRefs[0],
    Last:  itemRefs[itemRefs.length - 1],
    Count: pages.length,
  }));
  itemRefs.forEach(ref => {
    doc.context.lookup(ref).set(PDFName.of('Parent'), outlineRef);
  });
  doc.catalog.set(PDFName.of('Outlines'), outlineRef);
  const bytes = await doc.save();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}
const _bookmarked3 = await _buildBookmarked3Page();
const bookmarked3 = () => clone(_bookmarked3);

function _collectOutlineEntries(doc) {
  const { PDFName, PDFDict, PDFArray, PDFRef, PDFString } = PDFLib;
  const entries = [];
  const outlinesObj = doc.catalog.get(PDFName.of('Outlines'));
  if (!outlinesObj) return entries;
  const outlinesDict = doc.context.lookup(outlinesObj, PDFDict);

  function walk(ref) {
    let cur = ref;
    while (cur) {
      const item  = doc.context.lookup(cur, PDFDict);
      const titleObj = item.lookup(PDFName.of('Title'));
      const title = titleObj instanceof PDFString ? titleObj.decodeText() : titleObj.toString();
      const destArr = item.lookupMaybe(PDFName.of('Dest'), PDFArray);
      const first = destArr && destArr.size() > 0 ? destArr.get(0) : null;
      entries.push({ title, pageRef: first instanceof PDFRef ? first : null });
      const childFirst = item.get(PDFName.of('First'));
      if (childFirst) walk(childFirst);
      cur = item.get(PDFName.of('Next'));
    }
  }
  const first = outlinesDict.get(PDFName.of('First'));
  if (first) walk(first);
  return entries;
}

// ── Extract handleSplit from splitWorker.js ────────────────────
// its importScripts'd helper, as the worker loads it
global.self.PDFLib = PDFLib;
new Function(readFileSync(join(__dir, '../js/pageTreeCounts.js'), 'utf8'))();
const workerSrc = readFileSync(join(__dir, '../js/splitWorker.js'), 'utf8')
  .replace(/importScripts\([^)]+\);?/g, '')
  .replace(/self\.onmessage\s*=[\s\S]*?^};/m, '');

const AsyncFunction = Object.getPrototypeOf(async function(){}).constructor;
const workerModule = new AsyncFunction(workerSrc + '\nreturn { handleSplit };');
const { handleSplit } = await workerModule();

// ── Test runner (same shape as worker.integration.test.js) ─────

let passed = 0, failed = 0;

async function test(name, fn) {
  messages.length = 0;
  try {
    await fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (e) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${e.message}`);
    failed++;
  }
}

function expect(actual) {
  return {
    toBe:           (e) => { if (actual !== e) throw new Error(`Expected ${JSON.stringify(e)}, got ${JSON.stringify(actual)}`); },
    toBeTruthy:     ()  => { if (!actual) throw new Error(`Expected truthy, got ${JSON.stringify(actual)}`); },
    toBeFalsy:      ()  => { if (actual)  throw new Error(`Expected falsy, got ${JSON.stringify(actual)}`); },
    toBeGreaterThan:(n) => { if (actual <= n) throw new Error(`Expected ${actual} > ${n}`); },
    toBeInstanceOf: (T) => { if (!(actual instanceof T)) throw new Error(`Expected instanceof ${T.name}`); },
  };
}

function lastDone()   { return messages.findLast(m => m.type === 'done'); }
function pageMsgs()   { return messages.filter(m => m.type === 'page'); }

console.log('\nsplitWorker.js — handleSplit (dedicated worker, forked for the SPLIT-7058 memory fix):');

// ── Single mode — ported unchanged from worker.integration.test.js ─────

await test('single mode: extracts subset of pages (unchanged from the shared-worker version)', async () => {
  await handleSplit({ file: normal3() }, { pages: [1, 3], mode: 'single' });
  const done = lastDone();
  expect(done.mode).toBe('single');
  expect(done.totalPages).toBe(2);
  expect(done.result).toBeInstanceOf(ArrayBuffer);
  expect(String.fromCharCode(...new Uint8Array(done.result).slice(0, 4))).toBe('%PDF');
});

await test('split throws on no valid pages', async () => {
  let threw = false;
  try { await handleSplit({ file: normal1() }, { pages: [99], mode: 'single' }); }
  catch { threw = true; }
  expect(threw).toBeTruthy();
});

await test('single mode: extracting a SUBSET of a bookmarked PDF keeps ONLY the surviving pages\' bookmarks', async () => {
  const { PDFDocument } = PDFLib;
  await handleSplit({ file: bookmarked3() }, { pages: [1, 2], mode: 'single' }); // page 3 removed
  const done = lastDone();
  const out  = await PDFDocument.load(done.result);
  expect(out.getPageCount()).toBe(2);

  const entries = _collectOutlineEntries(out);
  expect(entries.length).toBe(2);
  expect(entries.map(e => e.title).sort().join(',')).toBe('Bookmark 1,Bookmark 2');
  expect(entries.some(e => e.title === 'Bookmark 3')).toBeFalsy();

  const pageRefTags = new Set(out.getPages().map(p => p.ref.tag));
  for (const e of entries) {
    expect(e.pageRef !== null).toBeTruthy();
    expect(pageRefTags.has(e.pageRef.tag)).toBeTruthy();
  }
});

await test('single mode: pages=[3,1,2] (full reorder, nothing removed) outputs in that exact order', async () => {
  const { PDFDocument } = PDFLib;
  await handleSplit({ file: bookmarked3() }, { pages: [3, 1, 2], mode: 'single' });
  const done = lastDone();
  const out  = await PDFDocument.load(done.result);
  expect(out.getPageCount()).toBe(3);

  const entries = _collectOutlineEntries(out);
  const titleForRef = tag => entries.find(e => e.pageRef.tag === tag)?.title;
  const outputOrder = out.getPages().map(p => titleForRef(p.ref.tag));
  expect(outputOrder.join(',')).toBe('Bookmark 3,Bookmark 1,Bookmark 2');
});

// ── Separate mode — NEW streaming-contract assertions ───────────────────
// This is the actual behavior change: was one 'done' message carrying a
// results[] array of every page's buffer; now it's one 'page' message per
// finished page (so processor.js's _runSplit can zip-and-discard each one
// as it arrives instead of waiting for all of them), followed by a 'done'
// with no result field at all.

await test('separate mode: streams one \'page\' message per page, not a batched result array', async () => {
  await handleSplit({ file: normal3() }, { pages: [1, 2], mode: 'separate' });
  const pages = pageMsgs();
  expect(pages.length).toBe(2);
  expect(pages[0].name).toBe('page_1.pdf');
  expect(pages[1].name).toBe('page_2.pdf');
  expect(pages[0].buffer).toBeInstanceOf(ArrayBuffer);
  expect(pages[1].buffer).toBeInstanceOf(ArrayBuffer);
  expect(String.fromCharCode(...new Uint8Array(pages[0].buffer).slice(0, 4))).toBe('%PDF');

  const done = lastDone();
  expect(done.mode).toBe('separate');
  expect(done.totalPages).toBe(2);
  expect('result' in done).toBeFalsy(); // no batched array anymore — all pages already streamed
});

await test('separate mode: \'page\' messages arrive in ascending index order', async () => {
  await handleSplit({ file: normal3() }, { pages: [1, 2, 3], mode: 'separate' });
  const pages = pageMsgs();
  expect(pages.length).toBe(3);
  expect(pages.map(p => p.index).join(',')).toBe('0,1,2');
  expect(pages.every(p => p.total === 3)).toBeTruthy();
});

// A parse a page made a 155 MB 660-page book take ~34 min (2026-12-10).
await test('the file is parsed once, not once per page (separate and single mode)', async () => {
  let loads = 0;
  class CountingDocument extends PDFLib.PDFDocument {
    static load(...args) { loads++; return super.load(...args); }
  }
  global.PDFLib = { ...PDFLib, PDFDocument: CountingDocument };
  try {
    await handleSplit({ file: normal3() }, { pages: [1, 2, 3], mode: 'separate' });
    expect(loads).toBe(1);
    await handleSplit({ file: normal3() }, { pages: [3, 1], mode: 'single' });
    expect(loads).toBe(2);
  } finally {
    global.PDFLib = PDFLib;
  }
  const got = [];
  for (const m of pageMsgs()) got.push((await PDFLib.PDFDocument.load(m.buffer)).getPageCount());
  expect(got.join()).toBe('1,1,1');
});

await test('separate mode: each per-page split of a bookmarked PDF keeps ONLY that page\'s own bookmark', async () => {
  const { PDFDocument } = PDFLib;
  await handleSplit({ file: bookmarked3() }, { pages: [1, 2, 3], mode: 'separate' });
  const pages = pageMsgs();
  expect(pages.length).toBe(3);
  for (let i = 0; i < pages.length; i++) {
    const out = await PDFDocument.load(pages[i].buffer);
    expect(out.getPageCount()).toBe(1);
    const entries = _collectOutlineEntries(out);
    expect(entries.length).toBe(1);
    expect(entries[0].title).toBe(`Bookmark ${i + 1}`);
    expect(entries[0].pageRef.tag).toBe(out.getPages()[0].ref.tag);
  }
});

await test('AES-encrypted PDF still throws pdf-aes-encrypted in separate mode (same guard as single mode)', async () => {
  const { PDFDocument, PDFName, PDFDict } = PDFLib;
  const doc = await PDFDocument.load(_normal1.slice(0));
  // Minimal fake /Encrypt entry — handleSplit only checks for its presence,
  // never actually decrypts, matching the real guard's own logic.
  const encRef = doc.context.register(doc.context.obj({ Filter: PDFName.of('Standard') }));
  doc.context.trailerInfo.Encrypt = encRef;
  const bytes = await doc.save({ useObjectStreams: false });
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

  let threw = null;
  try { await handleSplit({ file: buf }, { pages: [1], mode: 'separate' }); }
  catch (e) { threw = e; }
  expect(threw !== null).toBeTruthy();
  expect(threw.message).toBe('pdf-aes-encrypted');
});

// ── Named destinations (LaTeX/hyperref, i.e. every arXiv paper) ──────
// A bookmark whose /Dest is a NAME resolved via /Names → /Dests, not an
// explicit [page …] array. _filterOutlinesForSurvivors is documented to DROP
// such bookmarks (it can't prove their page survives) — but it looked the
// /Dest up with lookupMaybe(…, PDFArray), which throws on a string, so the
// whole split crashed: "Expected instance of PDFArray, but got instance of
// PDFString" — 8 of 9 real arXiv papers in tests/corpus (2026-09-30).
async function _buildNamedDest3Page() {
  const { PDFDocument, PDFName, PDFString } = PDFLib;
  const doc = await PDFDocument.load(_normal3.slice(0));
  const pages = doc.getPages();
  const itemRefs = pages.map(() => doc.context.nextRef());
  pages.forEach((page, i) => {
    const item = doc.context.obj({
      Title: PDFString.of(`Section ${i + 1}`),
      // page 2's bookmark is an explicit array; the others are named, hyperref-style
      Dest:  i === 1 ? [page.ref, PDFName.of('Fit')] : PDFString.of(`sec${i + 1}`),
    });
    if (i < pages.length - 1) item.set(PDFName.of('Next'), itemRefs[i + 1]);
    if (i > 0) item.set(PDFName.of('Prev'), itemRefs[i - 1]);
    doc.context.assign(itemRefs[i], item);
  });
  const outlineRef = doc.context.register(doc.context.obj({
    Type: PDFName.of('Outlines'), First: itemRefs[0], Last: itemRefs[itemRefs.length - 1], Count: pages.length,
  }));
  itemRefs.forEach(ref => doc.context.lookup(ref).set(PDFName.of('Parent'), outlineRef));
  doc.catalog.set(PDFName.of('Outlines'), outlineRef);
  const names = [];
  pages.forEach((page, i) => { if (i !== 1) names.push(PDFString.of(`sec${i + 1}`), doc.context.obj([page.ref, PDFName.of('Fit')])); });
  doc.catalog.set(PDFName.of('Names'), doc.context.obj({ Dests: doc.context.obj({ Names: names }) }));
  const bytes = await doc.save();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}
const _namedDest3 = await _buildNamedDest3Page();

await test('separate mode: named-destination bookmarks (hyperref) no longer crash the split', async () => {
  await handleSplit({ file: clone(_namedDest3) }, { pages: [1, 2, 3], mode: 'separate' });
  expect(pageMsgs().length).toBe(3);
});

await test('single mode (extract): named-destination bookmarks are dropped, the explicit one kept', async () => {
  const { PDFDocument } = PDFLib;
  await handleSplit({ file: clone(_namedDest3) }, { pages: [2], mode: 'single' });
  const out = await PDFDocument.load(lastDone().result);
  expect(out.getPageCount()).toBe(1);
  const entries = _collectOutlineEntries(out);
  expect(entries.map(e => e.title).join(',')).toBe('Section 2');
});

// ── Each output holds only its own pages (2026-10-03) ──────────
// pdf-lib's save() wrote every object, so each one-page file carried the whole
// source (a 150 MB 47-page scan split into 47 × 150 MB and ran the tab out of
// memory) and an extracted page still contained the left-out pages' images.
// Fixture: 3 pages, each drawing its own incompressible image, plus the two
// catalog structures that kept every page reachable in real PDFs — named
// destinations (LaTeX) and a tag tree whose elements point at their page (/Pg).
async function _buildImagePerPage3() {
  const { PDFDocument, PDFName, PDFString } = PDFLib;
  const doc = await PDFDocument.create();
  const pageRefs = [], tags = [];
  for (let i = 0; i < 3; i++) {
    const page = doc.addPage([200, 200]);
    const pixels = new Uint8Array(60 * 60 * 3).map(() => Math.floor(Math.random() * 256));
    const image = doc.context.register(doc.context.stream(pixels, {
      Type: 'XObject', Subtype: 'Image', Width: 60, Height: 60, ColorSpace: 'DeviceRGB', BitsPerComponent: 8,
    }));
    page.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { Im0: image } }));
    page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.stream('q 100 0 0 100 50 50 cm /Im0 Do Q')));
    pageRefs.push(page.ref);
    tags.push(doc.context.obj({ Type: 'StructElem', S: 'Figure', Pg: page.ref }));
  }
  doc.catalog.set(PDFName.of('Names'), doc.context.obj({
    Dests: doc.context.obj({ Names: pageRefs.flatMap((ref, i) => [PDFString.of(`sec${i + 1}`), doc.context.obj([ref, PDFName.of('Fit')])]) }),
  }));
  doc.catalog.set(PDFName.of('StructTreeRoot'), doc.context.register(doc.context.obj({ Type: 'StructTreeRoot', K: tags })));
  const bytes = await doc.save();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}
const _imagePerPage3 = await _buildImagePerPage3();
async function _imagesIn(buffer) {
  const { PDFDocument, PDFName, PDFStream } = PDFLib;
  const doc = await PDFDocument.load(buffer);
  let images = 0;
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFStream && obj.dict.get(PDFName.of('Subtype')) === PDFName.of('Image')) images++;
  }
  return { images, pages: doc.getPageCount() };
}

await test('separate mode: each one-page file holds only its own page\'s image, not the whole source', async () => {
  await handleSplit({ file: clone(_imagePerPage3) }, { pages: [1, 2, 3], mode: 'separate' });
  for (const msg of pageMsgs()) {
    const { images, pages } = await _imagesIn(msg.buffer);
    expect(pages).toBe(1);
    expect(images).toBe(1);
    if (msg.buffer.byteLength > _imagePerPage3.byteLength * 0.6) throw new Error(`${msg.name} is ${msg.buffer.byteLength} B of a ${_imagePerPage3.byteLength} B source`);
  }
});

await test('single mode (extract): the pages left out are not in the file (named dests and tags pointed at them)', async () => {
  await handleSplit({ file: clone(_imagePerPage3) }, { pages: [2], mode: 'single' });
  const { images, pages } = await _imagesIn(lastDone().result);
  expect(pages).toBe(1);
  expect(images).toBe(1);
});

await test('single mode (extract): keeping every page keeps every image', async () => {
  await handleSplit({ file: clone(_imagePerPage3) }, { pages: [1, 2, 3], mode: 'single' });
  const { images, pages } = await _imagesIn(lastDone().result);
  expect(pages).toBe(3);
  expect(images).toBe(3);
});

// ── SPLIT-37EA: a page tree whose /Count entries don't add up ─────
// Six pages under two nodes: A holds pages 1–3 but says /Count 5; B holds
// pages 4–6, which inherit Rotate 90 and a 300×400 MediaBox from it. Viewers
// read it fine; pdf-lib's removePage() failed at page 5 ("Failed to
// removeLeafNode at targetIndex=4 … 'Count' entries are invalid").
async function _buildBadCount6() {
  const { PDFDocument, PDFName, PDFNumber, PDFPageTree, StandardFonts } = PDFLib;
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= 6; i++) {
    const page = doc.addPage([200, 200]);
    page.drawText('page ' + i, { x: 40, y: 100, font, size: 20 });
    page.node.set(PDFName.of('TestId'), PDFNumber.of(i));     // which page is which, after the split
  }
  const ctx = doc.context, rootRef = doc.catalog.get(PDFName.of('Pages')), root = ctx.lookup(rootRef);
  const kids = root.Kids().asArray();
  const node = refs => {
    const n = PDFPageTree.withContext(ctx), r = ctx.register(n);
    n.set(PDFName.of('Parent'), rootRef);
    for (const k of refs) { n.Kids().push(k); ctx.lookup(k).set(PDFName.of('Parent'), r); }
    n.set(PDFName.of('Count'), PDFNumber.of(refs.length));
    return [r, n];
  };
  const [ra, a] = node(kids.slice(0, 3)), [rb, b] = node(kids.slice(3));
  for (const k of kids.slice(3)) { ctx.lookup(k).delete(PDFName.of('MediaBox')); ctx.lookup(k).delete(PDFName.of('Rotate')); }
  b.set(PDFName.of('Rotate'), PDFNumber.of(90));
  b.set(PDFName.of('MediaBox'), ctx.obj([0, 0, 300, 400]));
  root.set(PDFName.of('Kids'), ctx.obj([ra, rb]));
  a.set(PDFName.of('Count'), PDFNumber.of(5));
  return toArrayBuffer(Buffer.from(await doc.save({ useObjectStreams: false })));
}
const _badCount6 = await _buildBadCount6();
const pageIds = async buf => (await PDFLib.PDFDocument.load(buf)).getPages().map(p => p.node.get(PDFLib.PDFName.of('TestId'))?.asNumber());

await test('SPLIT-37EA: the test file reproduces the failure without the fix', async () => {
  const doc = await PDFLib.PDFDocument.load(clone(_badCount6));
  let message = '';
  try { doc.removePage(4); } catch (e) { message = e.message; }
  expect(/Count' entries are invalid/.test(message)).toBeTruthy();
});

await test('SPLIT-37EA: single mode with wrong /Count entries — the chosen pages, in order, inherited Rotate and MediaBox kept', async () => {
  await handleSplit({ file: clone(_badCount6) }, { pages: [2, 5, 6], mode: 'single' });
  const out = await PDFLib.PDFDocument.load(lastDone().result);
  expect(out.getPageCount()).toBe(3);
  expect((await pageIds(lastDone().result)).join()).toBe('2,5,6');
  const p5 = out.getPage(1);
  expect(p5.getRotation().angle).toBe(90);
  expect(p5.getSize().width).toBe(300);
  expect(p5.getSize().height).toBe(400);
  expect(out.getPage(0).getRotation().angle).toBe(0);
});

await test('SPLIT-37EA: separate mode with wrong /Count entries — one file a page, each its own page', async () => {
  messages.length = 0;
  await handleSplit({ file: clone(_badCount6) }, { pages: [1, 4, 5, 6], mode: 'separate' });
  const pms = pageMsgs();
  expect(pms.length).toBe(4);
  const got = [];
  for (const m of pms) got.push((await pageIds(m.buffer)).join());
  expect(got.join()).toBe('1,4,5,6');
});

await test('SPLIT-37EA: a tree that isn\'t one (a page listed twice) is left as it was', async () => {
  const { PDFDocument, PDFName } = PDFLib;
  const doc = await PDFDocument.load(clone(_normal3));
  const root = doc.context.lookup(doc.catalog.get(PDFName.of('Pages')));
  root.Kids().push(root.Kids().get(0));
  const before = root.get(PDFName.of('Count')).asNumber();
  expect(self.fixPageTreeCounts(doc)).toBe(-1);
  expect(root.get(PDFName.of('Count')).asNumber()).toBe(before);
});

await test('SPLIT-37EA: a healthy tree has nothing to recount', async () => {
  const doc = await PDFLib.PDFDocument.load(clone(_normal3));
  expect(self.fixPageTreeCounts(doc)).toBe(0);
});

// ── Form fields of removed pages (2027-01-01) ──────────────────
// A form's fields live in the catalog's /AcroForm, not in the pages: a split
// kept every field of every page — with its value — in each output, not shown
// but in the file (found testing a zh Split report). Same class as the
// bookmarks of removed pages above.
async function _buildForm3Page() {
  const { PDFDocument, PDFName } = PDFLib;
  const doc = await PDFDocument.load(_normal3.slice(0));
  const form = doc.getForm();
  const pages = doc.getPages();
  pages.forEach((page, i) => {
    const f = form.createTextField(`f${i + 1}`);
    f.setText(`SECRET-${i + 1}`);
    f.addToPage(page, { x: 50, y: 50, width: 200, height: 20 });
  });
  const shared = form.createTextField('shared');   // one field, widgets on pages 1 and 3
  shared.setText('SHARED-VALUE');
  shared.addToPage(pages[0], { x: 50, y: 100, width: 200, height: 20 });
  shared.addToPage(pages[2], { x: 50, y: 100, width: 200, height: 20 });
  doc.catalog.lookup(PDFName.of('AcroForm')).set(PDFName.of('CO'), doc.context.obj([form.getTextField('f1').ref, form.getTextField('f3').ref]));
  // XFA in a second save: a save after getForm() drops it
  const withXfa = await PDFDocument.load(await doc.save());
  withXfa.catalog.lookup(PDFName.of('AcroForm')).set(PDFName.of('XFA'), withXfa.context.register(withXfa.context.flateStream('<xdp><f1>SECRET-1</f1><f3>SECRET-3</f3></xdp>')));
  withXfa.catalog.set(PDFName.of('NeedsRendering'), PDFLib.PDFBool.True);
  const bytes = await withXfa.save();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}
const _form3 = await _buildForm3Page();
// every string and stream in the file, decoded — what anyone opening it can read
async function _allText(buf) {
  const doc = await PDFLib.PDFDocument.load(buf);
  let text = '';
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    text += obj.toString();
    if (obj instanceof PDFLib.PDFRawStream) { try { text += new TextDecoder().decode(PDFLib.decodePDFRawStream(obj).decode()); } catch { /* not decodable */ } }
  }
  text += text.replace(/<([0-9A-Fa-f]+)>/g, (_, h) => h.match(/../g).map(b => String.fromCharCode(parseInt(b, 16))).join(''));   // hex strings
  const acro = doc.catalog.lookup(PDFLib.PDFName.of('AcroForm'));
  const xfa = !!acro?.has(PDFLib.PDFName.of('XFA')), needsRendering = doc.catalog.has(PDFLib.PDFName.of('NeedsRendering'));
  return { doc, text, xfa, needsRendering };   // read before getForm(), which drops /XFA from its copy
}
const fieldNames = doc => doc.getForm().getFields().map(f => f.getName()).sort();

await test('form: the test file holds every value, and the split of it did too (the leak)', async () => {
  const { text, xfa } = await _allText(clone(_form3));
  expect(xfa).toBe(true);
  for (const v of ['SECRET-1', 'SECRET-2', 'SECRET-3', 'SHARED-VALUE']) expect(text.includes(v)).toBe(true);
});

await test('form, single mode: page 2 alone keeps its own field and value, none of pages 1 and 3, no XFA', async () => {
  await handleSplit({ file: clone(_form3) }, { pages: [2], mode: 'single' });
  const { doc, text, xfa, needsRendering } = await _allText(lastDone().result);
  expect(xfa).toBe(false);
  expect(needsRendering).toBe(false);
  expect(JSON.stringify(fieldNames(doc))).toBe('["f2"]');
  expect(doc.getForm().getTextField('f2').getText()).toBe('SECRET-2');
  for (const v of ['SECRET-1', 'SECRET-3', 'SHARED-VALUE']) if (text.includes(v)) throw new Error(`${v} still in the file`);
});

await test('form, single mode: a field with widgets on pages 1 and 3 keeps only page 1\'s widget; /CO lists only kept fields', async () => {
  await handleSplit({ file: clone(_form3) }, { pages: [1, 2], mode: 'single' });
  const { doc, text } = await _allText(lastDone().result);
  const co = doc.catalog.lookup(PDFLib.PDFName.of('AcroForm')).lookup(PDFLib.PDFName.of('CO'));
  expect(co.size()).toBe(1);
  expect(JSON.stringify(fieldNames(doc))).toBe('["f1","f2","shared"]');
  expect(doc.getForm().getTextField('shared').acroField.getWidgets().length).toBe(1);
  expect(text.includes('SECRET-3')).toBe(false);
});

await test('form, separate mode: each page\'s file holds only that page\'s fields', async () => {
  await handleSplit({ file: clone(_form3) }, { pages: [1, 2, 3], mode: 'separate' });
  const parts = messages.filter(m => m.type === 'page');
  const seen = [];
  for (const p of parts) {
    const { doc, text } = await _allText(p.buffer);
    seen.push(fieldNames(doc).join(','));
    const own = new Set(fieldNames(doc));
    for (const [name, v] of [['f1', 'SECRET-1'], ['f2', 'SECRET-2'], ['f3', 'SECRET-3']]) if (!own.has(name) && text.includes(v)) throw new Error(`${p.name}: ${v}`);
  }
  expect(JSON.stringify(seen)).toBe('["f1,shared","f2","f3,shared"]');
});

await test('form: all pages kept — the form is left as it was (XFA too)', async () => {
  await handleSplit({ file: clone(_form3) }, { pages: [1, 2, 3], mode: 'single' });
  const { doc, xfa } = await _allText(lastDone().result);
  expect(xfa).toBe(true);
  expect(JSON.stringify(fieldNames(doc))).toBe('["f1","f2","f3","shared"]');
});

console.log(`\n${'─'.repeat(40)}`);
console.log(`Tests: ${passed + failed} | ✓ ${passed} | ${failed > 0 ? '✗ ' + failed : '0 failed'}`);
if (failed > 0) process.exit(1);
