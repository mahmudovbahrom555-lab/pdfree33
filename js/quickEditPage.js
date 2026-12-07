// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// ============================================================
//  quickEditPage.js — Quick Edit's in-place editor: the original page,
//  its text lines clickable over it; an edited line is replaced in the PDF
//  itself (js/quickEditOriginal.js: MuPDF removes exactly its glyphs, the
//  new text is drawn in place, every changed page is read back) — nothing
//  else on the page or in the file is rebuilt.
//
//  Why (step 0 of the Quick Edit stage, 2026-11-12, 32 public PDFs + a
//  300-page Chinese book): the old path rebuilt the whole document — the
//  page count held on 3 of 20, untouched pages changed by 35 % of their
//  pixels, and no Chinese, Japanese, Korean, Arabic or Hebrew file could be
//  saved. In place, 23 of 31 saved with untouched pages unchanged (0.0 %).
//
//  One page is drawn at a time (a 300-page book on a phone keeps one
//  canvas). Edits are kept per line; the rest of the file is never touched.
// ============================================================

import { originalLines } from './quickEditOriginal.js';
import { t } from './i18n.js';
import { RADICAL_IDEOGRAPH } from './cjkRadicals.js';

// What a person types for what a PDF stores: NFC turns a CJK compatibility
// ideograph (更 U+F901) into the ordinary one; a Kangxi radical (⽂ U+2F42 for
// 文) only NFKC maps, applied to it alone so full-width punctuation (，) stays;
// a CJK Radicals Supplement character (⻚ for 页) no normalization maps — the
// table from Noto SC's glyphs does (Chrome-printed Chinese, 2026-11-13).
const plain = value => value.normalize('NFC')
  .replace(/[\u2F00-\u2FDF]/g, c => c.normalize('NFKC'))
  .replace(/[\u2E80-\u2EFF]/g, c => RADICAL_IDEOGRAPH.get(c) ?? c);

// Use the dominant paint behind the glyphs in the rendered line box.
function paintLine(span, context, viewport, line, scale) {
  if (span.style.getPropertyValue('--qe-line-background')) return;
  const { canvas } = context;
  const x = Math.max(0, Math.floor(line.x * scale));
  const y = Math.max(0, Math.floor((viewport.height - line.y - line.size) * scale));
  const width = Math.min(canvas.width, Math.ceil(line.right * scale)) - x;
  const height = Math.min(canvas.height, Math.ceil((viewport.height - line.y) * scale)) - y;
  if (width <= 0 || height <= 0) return;

  const { data } = context.getImageData(x, y, width, height);
  const colors = new Map();
  let dominant = 0xffffff, votes = 0;
  for (let row = 0; row < height; row += Math.max(1, Math.floor(height / 8))) {
    for (let col = 0; col < width; col += Math.max(1, Math.floor(width / 24))) {
      const i = (row * width + col) * 4;
      const color = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
      const count = (colors.get(color) ?? 0) + 1;
      colors.set(color, count);
      if (count > votes) { dominant = color; votes = count; }
    }
  }
  const rgb = [dominant >> 16, (dominant >> 8) & 255, dominant & 255];
  const [r, g, b] = rgb.map(channel => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  span.style.setProperty('--qe-line-background', `rgb(${rgb.join(', ')})`);
  span.style.setProperty('--qe-line-ink', luminance < 0.179 ? '#fff' : '#111');
}

// → { edits(): [{ line, text }], count(): number, destroy() }
export function createPageEditor(stage, original, { onChange } = {}) {
  const edits = new Map();              // "page:x:y" → { line, text }
  const total = original.pdf.numPages;
  let pageIndex = 0, version = 0, active = null;

  const root = document.createElement('div');
  root.className = 'qe-page-editor';
  root.innerHTML = `
    <form class="qe-find" data-find aria-labelledby="qeFindTitle">
      <h2 id="qeFindTitle" class="qe-find__title" tabindex="-1">${t('quickedit_find_title')}</h2>
      <div class="qe-find__fields">
        <label>${t('quickedit_find')}<input type="text" data-find-text enterkeyhint="search" dir="auto"></label>
        <label>${t('quickedit_replace_with')}<input type="text" data-replace-text dir="auto"></label>
      </div>
      <div class="qe-find__actions">
        <button type="submit" class="qe-copies__button">${t('quickedit_find_btn')}</button>
        <button type="button" class="qe-copies__button qe-copies__button--primary" data-replace-all disabled>${t('quickedit_replace_all')}</button>
        <button type="button" class="qe-copies__button" data-undo-batch hidden>${t('quickedit_undo_batch')}</button>
      </div>
      <p class="qe-find__status" data-find-status role="status"></p>
    </form>
    <div class="qe-repeats" data-repeats hidden></div>
    <div class="qe-page-nav">
      <button type="button" class="qe-copies__button" data-prev aria-label="${t('quickedit_prev_page')}">‹</button>
      <span data-page-label role="status"></span>
      <button type="button" class="qe-copies__button" data-next aria-label="${t('quickedit_next_page')}">›</button>
      <button type="button" class="qe-copies__button" data-zoom aria-label="${t('quickedit_zoom')}">100%</button>
    </div>
    <p class="qe-page-hint">${t('quickedit_page_hint')}</p>
    <div class="qe-original-page" data-page></div>`;
  stage.appendChild(root);
  const view = root.querySelector('[data-page]');
  const label = root.querySelector('[data-page-label]');
  const prev = root.querySelector('[data-prev]');
  const next = root.querySelector('[data-next]');
  // Zoom: on a phone a line of text is ~10 px tall, too small to tap — larger
  // pages scroll sideways inside the editor, never the site
  const zoomBtn = root.querySelector('[data-zoom]');
  const ZOOMS = [1, 1.5, 2];
  let zoom = 0;
  zoomBtn.addEventListener('click', () => {
    zoom = (zoom + 1) % ZOOMS.length;
    zoomBtn.textContent = `${ZOOMS[zoom] * 100}%`;
    view.style.width = `${ZOOMS[zoom] * 100}%`;
    view.style.maxWidth = ZOOMS[zoom] === 1 ? view.dataset.maxWidth : 'none';
    view.style.marginInline = ZOOMS[zoom] === 1 ? 'auto' : '0';   // zoomed: scrolls from the left edge
  });

  function commit(span, entry) {
    if (active !== span) return;
    active = null;
    span.contentEditable = 'false';
    span.classList.remove('qe-page-line--active');
    const before = edits.get(entry.key)?.text;
    const text = plain(span.textContent).replace(/\s+/g, ' ').trim();
    if (text === plain(entry.line.text).replace(/\s+/g, ' ').trim()) edits.delete(entry.key);
    else edits.set(entry.key, { line: entry.line, text });
    showSavedLine(span, entry);
    if (edits.get(entry.key)?.text !== before) {
      forgetResults();
      lastBatch.delete(entry.key);
      undoBatch.hidden = lastBatch.size === 0;
    }
    changed();
  }

  function showSavedLine(span, { key, line }) {
    const text = edits.get(key)?.text;
    span.textContent = text || line.text;
    span.classList.toggle('qe-page-line--edited', !!text);
    span.classList.toggle('qe-page-line--removed', text === '');
  }

  function edit(span, entry) {
    if (active && active !== span) active.blur();
    active = span;
    span.textContent = edits.get(entry.key)?.text ?? entry.line.text;
    span.classList.remove('qe-page-line--removed');
    span.contentEditable = 'plaintext-only';
    if (span.contentEditable !== 'plaintext-only') span.contentEditable = 'true';
    span.classList.add('qe-page-line--active');
    span.focus();
    const range = document.createRange();
    range.selectNodeContents(span);
    range.collapse(false);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    span.addEventListener('blur', () => commit(span, entry), { once: true });
  }

  // One page's editable lines — the same for drawing it and for Find, so a
  // match is always a line the person could also tap
  async function readPage(index) {
    const page = await original.pdf.getPage(index + 1);
    const viewport = page.getViewport({ scale: 1 });
    const [{ items }, ops] = await Promise.all([page.getTextContent(), page.getOperatorList()]);
    // A scan with an OCR layer: its text is drawn invisible (render mode 3)
    // under the page picture — an edit would change only hidden text, never
    // what a reader sees (Internet Archive books, 2026-11-12)
    const { OPS } = window.pdfjsLib;
    const modes = ops.fnArray.map((fn, i) => (fn === OPS.setTextRenderingMode ? ops.argsArray[i][0] : null)).filter(m => m !== null);
    const hiddenOnly = modes.length > 0 && modes.every(m => m === 3 || m === 7);
    // the font a pdf.js id stands for, its subset tag (ABCDEF+) dropped;
    // fonts are known once the operator list above has been read
    const fontKey = id => {
      try { return page.commonObjs.get(id)?.name?.replace(/^[A-Z]{6}\+/, '') || id; } catch { return id; }
    };
    const lines = hiddenOnly ? [] : originalLines(items, { splitFonts: true, fontKey });
    for (const line of lines) {
      const right = lines.find(other => other.y === line.y && other.x > line.right);
      line.page = index;
      // free space to the next piece on the line, else to the page margin
      line.maxRight = right ? Math.max(line.right, right.x - 12) : Math.max(line.right, viewport.width - 36);
    }
    return { page, viewport, lines, hiddenOnly };
  }
  const keyOf = line => `${line.page}:${line.x}:${line.y}`;

  async function render() {
    const mine = ++version;
    label.textContent = t('quickedit_page_of', { n: pageIndex + 1, total });
    prev.disabled = pageIndex === 0;
    next.disabled = pageIndex >= total - 1;
    const { page, viewport, lines, hiddenOnly } = await readPage(pageIndex);
    if (mine !== version || !root.isConnected) return;
    const scale = Math.min(2, (window.devicePixelRatio || 1) * Math.max(1, (view.clientWidth || viewport.width) / viewport.width));
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width * scale);
    canvas.height = Math.ceil(viewport.height * scale);
    const context = canvas.getContext('2d');
    await page.render({ canvasContext: context, viewport: page.getViewport({ scale }) }).promise;
    if (mine !== version || !root.isConnected) return;
    view.style.aspectRatio = `${viewport.width} / ${viewport.height}`;
    view.dataset.maxWidth = `${viewport.width * 1.5}px`;
    if (ZOOMS[zoom] === 1) view.style.maxWidth = view.dataset.maxWidth;
    view.replaceChildren(canvas);
    if (!lines.length) {
      const note = document.createElement('p');
      note.className = 'qe-page-empty';
      note.textContent = hiddenOnly
        ? t('quickedit_page_scan_hidden')
        : t('quickedit_page_no_text');
      view.appendChild(note);
    }
    for (const line of lines) {
      const key = keyOf(line);
      const span = document.createElement('span');
      span.className = 'qe-original-line qe-page-line';
      const entry = { key, line };
      showSavedLine(span, entry);
      if (edits.has(key)) paintLine(span, context, viewport, line, scale);
      if (matchedLines.has(key)) span.classList.add('qe-page-line--match');
      span.style.left = `${line.x / viewport.width * 100}%`;
      span.style.top = `${(viewport.height - line.y - line.size) / viewport.height * 100}%`;
      span.style.minWidth = `${(line.right - line.x) / viewport.width * 100}%`;
      span.style.fontSize = `${line.size / viewport.width * 100}cqw`;
      span.tabIndex = 0;
      span.setAttribute('role', 'button');
      const activate = () => {
        paintLine(span, context, viewport, line, scale);
        edit(span, entry);
      };
      span.addEventListener('click', () => { if (active !== span) activate(); });
      span.addEventListener('keydown', e => {
        if (active === span) {
          if (e.key === 'Enter') { e.preventDefault(); span.blur(); }
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); span.textContent = edits.get(key)?.text ?? line.text; span.blur(); }
        } else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(); }
      });
      view.appendChild(span);
    }
  }

  // ── Find & replace on every page (like a word processor's Replace all) ──
  // A match lies inside one line: a phrase broken across two lines isn't
  // found, and the status says so when nothing is. Latin case is ignored,
  // as a word processor does by default.
  const findForm = root.querySelector('[data-find]');
  const findText = root.querySelector('[data-find-text]');
  const replaceText = root.querySelector('[data-replace-text]');
  const replaceAll = root.querySelector('[data-replace-all]');
  const undoBatch = root.querySelector('[data-undo-batch]');
  const findStatus = root.querySelector('[data-find-status]');
  let found = [], search = 0, matchCount = 0;
  let matchedLines = new Set();
  const lastBatch = new Map();

  function updateApplyButton() {
    replaceAll.disabled = !matchCount;
    replaceAll.textContent = matchCount
      ? t(replaceText.value.trim() ? 'quickedit_replace_matches' : 'quickedit_remove_matches', { n: matchCount })
      : t('quickedit_replace_all');
  }

  function forgetResults() {
    search++;
    found = [];
    matchCount = 0;
    matchedLines.clear();
    view.querySelectorAll('.qe-page-line--match').forEach(span => span.classList.remove('qe-page-line--match'));
    findStatus.textContent = '';
    updateApplyButton();
  }

  findText.addEventListener('input', forgetResults);
  replaceText.addEventListener('input', updateApplyButton);

  // Compared after NFC + lower case, per character so a match maps back to
  // the line: Chinese PDFs often map a glyph to a CJK compatibility
  // ideograph (更 as U+F901 in a Noto subset, 2026-11-13) — it looks the same
  // as the 更 a person types (U+66F4) and NFC makes them equal, while
  // full-width punctuation (，) stays as it is.
  const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : null;
  const fold = value => plain(value).toLowerCase().replace(/\s+/g, ' ');
  function occurrences(text, query) {
    const parts = segmenter ? [...segmenter.segment(text)].map(({ segment, index }) => ({ segment, index }))
      : Array.from(text, (segment, i, all) => ({ segment, index: all.slice(0, i).join('').length }));
    let haystack = '';
    const from = [];   // haystack position → [start, end) in the line's own text
    for (const { segment, index } of parts) {
      // any space (a no-break space too) is one space; a run of them counts once
      const folded = /^\s+$/.test(segment) ? ' ' : fold(segment);
      if (folded === ' ' && haystack.endsWith(' ')) continue;
      for (let k = 0; k < folded.length; k++) from.push([index, index + segment.length]);
      haystack += folded;
    }
    const target = fold(query);
    const at = [];
    for (let i = haystack.indexOf(target); i >= 0 && target; i = haystack.indexOf(target, i + target.length)) {
      at.push([from[i][0], from[i + target.length - 1][1]]);
    }
    return at;
  }

  findForm.addEventListener('submit', async event => {
    event.preventDefault();
    active?.blur();
    const query = findText.value.replace(/\s+/g, ' ').trim();
    forgetResults();
    const mine = search;
    if (!query) { findText.focus(); return; }
    const matches = [];
    let count = 0;
    const pages = new Set();
    try {
      for (let index = 0; index < total; index++) {
        if (mine !== search || !root.isConnected) return;
        if (index % 10 === 0) findStatus.textContent = t('quickedit_searching', { n: index + 1, total });
        const { lines } = await readPage(index);
        for (const line of lines) {
          const text = edits.get(keyOf(line))?.text ?? line.text;
          const at = occurrences(text, query);
          if (!at.length) continue;
          matches.push({ line, text, at });
          count += at.length;
          pages.add(index);
        }
      }
    } catch {
      if (mine === search && root.isConnected) findStatus.textContent = t('quickedit_find_failed');
      return;
    }
    if (mine !== search || !root.isConnected) return;
    found = matches;
    matchCount = count;
    matchedLines = new Set(found.map(({ line }) => keyOf(line)));
    findStatus.textContent = count ? t('quickedit_found', { n: count, pages: pages.size }) : t('quickedit_found_none');
    updateApplyButton();
    if (count) {
      pageIndex = found[0].line.page;
      void render().catch(() => {});
    }
  });

  replaceAll.addEventListener('click', () => {
    active?.blur();
    if (!found.length) return;
    const replacement = replaceText.value.trim() ? replaceText.value : '';
    const undo = new Map();
    for (const { line, text: current, at } of found) {
      let text = current;
      for (const [start, end] of [...at].reverse()) text = text.slice(0, start) + replacement + text.slice(end);
      // NFC: a compatibility ideograph left in the line is written as the
      // ordinary one, which the replacement font has
      text = plain(text).replace(/\s+/g, ' ').trim();
      if (text === plain(current).replace(/\s+/g, ' ').trim()) continue;
      const key = keyOf(line);
      undo.set(key, edits.get(key));
      if (text === plain(line.text).replace(/\s+/g, ' ').trim()) edits.delete(key);
      else edits.set(key, { line, text });
    }
    if (undo.size) {
      lastBatch.clear();
      for (const [key, before] of undo) lastBatch.set(key, before);
      undoBatch.hidden = false;
    }
    forgetResults();
    findStatus.textContent = t('quickedit_replaced', { n: undo.size });
    changed();
    void render().catch(() => {});
  });

  undoBatch.addEventListener('click', () => {
    active?.blur();
    for (const [key, before] of lastBatch) {
      if (before) edits.set(key, before);
      else edits.delete(key);
    }
    lastBatch.clear();
    undoBatch.hidden = true;
    forgetResults();
    findStatus.textContent = t('quickedit_batch_undone');
    changed();
    findForm.querySelector('[type="submit"]').focus();
    void render().catch(() => {});
  });

  // ── Lines repeated on most pages, offered for removal (2026-11-13) ──
  // The person who asked for Find & replace couldn't even select the promo
  // line at the foot of every page of her e-books. Grouped by text with digits
  // ignored ("Page 3 of 10"), at about the same height (±15 pt of the group's
  // median), on at least half the pages; bare numbers (page numbers) aren't
  // offered, and a line whose numbers change must stand on 80 % of the
  // pages. Removing one is the same in-place edit as any other, checked on
  // save.
  const repeatsBox = root.querySelector('[data-repeats]');
  const repeatRows = [];
  async function findRepeats() {
    if (total < 3 || total > 1000) return;
    const need = Math.max(3, Math.ceil(total / 2));
    const groups = new Map();
    for (let index = 0; index < total; index++) {
      if (!root.isConnected) return;
      const { lines } = await readPage(index);
      for (const line of lines) {
        const text = plain(line.text).replace(/\s+/g, ' ').trim();
        if ((text.match(/\p{L}/gu) || []).length < 2) continue;
        const key = text.toLowerCase().replace(/\d+/g, '#');
        let group = groups.get(key);
        if (!group) groups.set(key, group = { text, texts: new Set(), lines: [], pages: new Set() });
        group.texts.add(text);
        group.lines.push(line);
        group.pages.add(index);
      }
      if (index % 20 === 19) await new Promise(resolve => setTimeout(resolve, 0));
    }
    const offers = [];
    for (const group of groups.values()) {
      if (group.pages.size < need) continue;
      const heights = group.lines.map(line => line.y).sort((a, b) => a - b);
      const median = heights[heights.length >> 1];
      const near = group.lines.filter(line => Math.abs(line.y - median) <= 15);
      const pages = new Set(near.map(line => line.page)).size;
      // a line whose numbers change (a page or chapter line) stands on nearly
      // every page: "Table 1: … Table 3:" captions at one height, on 3 of 5
      // pages of a paper, are not one (2026-11-13)
      if (group.texts.size > 1 && pages < Math.max(3, Math.ceil(total * 0.8))) continue;
      // numbers that change (chapters, pages) shown as first … last
      const texts = near.map(line => plain(line.text).replace(/\s+/g, ' ').trim());
      const text = group.texts.size > 1 ? `${texts[0]} … ${texts[texts.length - 1]}` : group.text;
      if (pages >= need) offers.push({ text, lines: near, pages, varies: group.texts.size > 1 });
    }
    if (!offers.length || !root.isConnected) return;
    // most pages first; a line repeated word for word (a promo, a watermark)
    // before one whose numbers change (a running chapter or page line)
    offers.sort((a, b) => b.pages - a.pages || a.varies - b.varies);
    repeatsBox.replaceChildren(...offers.slice(0, 3).map(offer => {
      const row = document.createElement('div');
      row.className = 'qe-repeat';
      const say = document.createElement('p');
      say.className = 'qe-repeat__text';
      const quote = document.createElement('q');
      quote.textContent = offer.text.length > 90 ? `${offer.text.slice(0, 88)}…` : offer.text;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'qe-copies__button';
      remove.textContent = t('quickedit_repeat_remove');
      remove.addEventListener('click', () => {
        active?.blur();
        for (const line of offer.lines) {
          const key = keyOf(line);
          edits.set(key, { line, text: '' });
          lastBatch.delete(key);
        }
        undoBatch.hidden = lastBatch.size === 0;
        forgetResults();
        changed();
        void render();
      });
      row.append(say, remove);
      repeatRows.push({ offer, say, quote, remove });
      return row;
    }));
    syncRepeats();
    repeatsBox.hidden = false;
  }

  // An offer shows what the edits say, however they were made: removed by
  // Find & replace, it no longer offers "Remove all" (2026-11-27); undone,
  // it offers it again.
  function syncRepeats() {
    for (const { offer, say, quote, remove } of repeatRows) {
      const gone = offer.lines.every(line => edits.get(keyOf(line))?.text === '');
      if (gone) say.textContent = t('quickedit_repeat_removed', { pages: offer.pages });
      else say.replaceChildren(t('quickedit_repeat_found', { pages: offer.pages, total }), ' ', quote);
      remove.hidden = gone;
    }
  }

  function changed() {
    syncRepeats();
    onChange?.(edits.size);
  }

  prev.addEventListener('click', () => { if (pageIndex > 0) { active?.blur(); pageIndex--; void render(); } });
  next.addEventListener('click', () => { if (pageIndex < total - 1) { active?.blur(); pageIndex++; void render(); } });
  void render().then(() => findRepeats()).catch(() => {});

  return {
    root,
    edits: () => { active?.blur(); return [...edits.values()]; },
    count: () => edits.size,
    destroy: () => { version++; root.remove(); },
  };
}
