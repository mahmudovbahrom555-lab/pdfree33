// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

import { esc } from './utils.js';
import { t } from './i18n.js';
import { openMergePagePreview, closeMergePagePreview } from './mergePagePreview.js';
import { getDocumentFromFile } from './pdfRange.js';

const MAX_RENDERS = 3;
const states = new Map();
let listFiles = [];

function stateFor(file) {
  if (!states.has(file)) {
    states.set(file, {
      open: false, history: [], urls: [], queue: [], pending: new Set(),
      active: 0, revision: 0, scrollLeft: 0,
    });
  }
  return states.get(file);
}

const normalize = angle => ((angle % 360) + 360) % 360;
const fileAngle = file => file._rotate || 0;
const pageAngle = (file, index) => file._pageTurns?.[index] || 0;

export function mergeRotationHtml(file, index, locked, showPages, { count = 0, canRotate = true } = {}) {
  const state = states.get(file);
  const angle = fileAngle(file);
  const disabled = locked ? 'disabled' : '';
  const pagesLabel = file._mergePageCount === 1 ? t('org_lightbox_aria') : t('merge_pages_show');
  return `<div class="merge-file-actions">
    ${canRotate ? `<div class="merge-file-rotation" role="group" aria-label="${esc(`${t('merge_rotate_file_label')} · ${file.name}`)}">
      <span>${esc(t('merge_rotate_file_label'))}</span>
      <button type="button" class="merge-rotation-btn" data-merge-rotation="file-left" aria-label="${esc(t('rot_ccw_title'))}" ${disabled}>↺</button>
      <button type="button" class="merge-rotation-btn" data-merge-rotation="file-right" aria-label="${esc(t('rot_cw_title'))}" ${disabled}>↻</button>
      <span class="merge-file-angle${angle ? ' merge-file-angle--turned' : ''}" data-merge-angle role="status">${angle}°</span>
    </div>
    <button type="button" class="merge-rotation-undo" data-merge-rotation="undo"
       aria-disabled="${!state?.history.length || locked}" ${disabled}>${esc(t('rot_undo'))}</button>
    ${showPages ? `<button type="button" class="file-item-pages" data-merge-rotation="pages"
       aria-label="${esc(pagesLabel)}" aria-expanded="${!!state?.open}" ${state?.open ? `aria-controls="mergePages-${index}"` : ''} ${disabled}>${esc(pagesLabel)}</button>` : ''}` : ''}
    ${count > 1 ? `<div class="merge-file-order" role="group" aria-label="${esc(t('merge_file_order'))}">
      <button type="button" class="merge-rotation-btn" data-merge-move="-1" aria-disabled="${index === 0}"
         aria-label="${esc(t('merge_move_file_up', { name: file.name }))}" ${disabled}>↑</button>
      <button type="button" class="merge-rotation-btn" data-merge-move="1" aria-disabled="${index === count - 1}"
         aria-label="${esc(t('merge_move_file_down', { name: file.name }))}" ${disabled}>↓</button>
    </div>` : ''}
  </div>
  ${canRotate && showPages && state?.open ? pagesStripHtml(file, index, state, locked) : ''}`;
}

function pagesStripHtml(file, fileIndex, state, locked) {
  const disabled = locked ? 'disabled' : '';
  let cells = '';
  for (let index = 0; index < file._mergePageCount; index++) {
    const angle = pageAngle(file, index);
    const pageLabel = esc(t('org_page_alt', { n: index + 1 }));
    cells += `<div class="mpage${angle ? ' mpage--on' : ''}" data-page="${index}" style="--merge-page-angle:${angle}deg">
      <button type="button" class="mpage__img" data-merge-rotation="preview"
         aria-haspopup="dialog" aria-label="${esc(t('org_lightbox_aria'))} · ${pageLabel}" ${disabled}>
        ${state.urls[index] ? `<img src="${state.urls[index]}" alt="">` : ''}
      </button>
      <span class="mpage__num">${index + 1}<span data-merge-page-angle ${angle ? '' : 'hidden'}> · ${angle}°</span></span>
      <div class="mpage__rotation" role="group" aria-label="${pageLabel}">
        <button type="button" class="merge-rotation-btn" data-merge-rotation="page-left" aria-label="${esc(t('rot_ccw_title'))}" ${disabled}>↺</button>
        <button type="button" class="merge-rotation-btn" data-merge-rotation="page-right" aria-label="${esc(t('rot_cw_title'))}" ${disabled}>↻</button>
      </div>
    </div>`;
  }
  return `<div class="mpages" id="mergePages-${fileIndex}" data-strip="${fileIndex}" style="--merge-file-angle:${fileAngle(file)}deg">${cells}</div>`;
}

export function rememberMergePages(list) {
  for (const strip of list.querySelectorAll('.mpages')) {
    const state = states.get(listFiles[Number(strip.dataset.strip)]);
    if (state) state.scrollLeft = strip.scrollLeft;
  }

  const active = document.activeElement;
  const action = active?.dataset.mergeRotation;
  const move = active?.dataset.mergeMove;
  const row = active?.closest('.file-item');
  if ((action || move) && row && list.contains(row)) {
    return {
      file: listFiles[Number(row.dataset.i)],
      selector: move ? `[data-merge-move="${move}"]` : `[data-merge-rotation="${action}"]`,
      page: active.closest('[data-page]')?.dataset.page,
      move,
    };
  }
  return null;
}

// Rebind only after an external list update (file added, sorted, etc.).
// Rotation and expanding a strip update the existing nodes in place.
export function syncMergePages(files, list, focus) {
  listFiles = [...files];
  for (const [file, state] of states) {
    if (files.includes(file)) continue;
    closeMergePagePreview(file);
    closeDocument(state);
    state.urls.forEach(url => url && URL.revokeObjectURL(url));
    states.delete(file);
  }
  files.forEach((file, index) => {
    const state = states.get(file);
    if (!state?.open) return;
    const strip = list.querySelector(`[data-strip="${index}"]`);
    if (!strip) {
      state.open = false;
      closeMergePagePreview(file);
      closeDocument(state);
      return;
    }
    observe(file, state, strip);
  });

  if (focus && listFiles.includes(focus.file)) {
    const row = list.querySelector(`.file-item[data-i="${listFiles.indexOf(focus.file)}"]`);
    const parent = focus.page == null ? row : row?.querySelector(`[data-page="${focus.page}"]`);
    const target = parent?.querySelector(`${focus.selector}:not(:disabled)`);
    target?.focus({ preventScroll: true });
    if (focus.move) target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}

function togglePages(file, state, row, button) {
  state.open = !state.open;
  button.setAttribute('aria-expanded', String(state.open));
  if (state.open) {
    row.insertAdjacentHTML('beforeend', pagesStripHtml(file, Number(row.dataset.i), state, false));
    button.setAttribute('aria-controls', row.lastElementChild.id);
    observe(file, state, row.lastElementChild);
  } else {
    const strip = state.strip;
    state.scrollLeft = strip.scrollLeft;
    closeDocument(state);
    strip.remove();
    button.removeAttribute('aria-controls');
  }
}

function updateRotation(file, state, row, index, angle, undoing = false) {
  if (index == null) {
    file._rotate = angle;
    const label = row.querySelector('[data-merge-angle]');
    label.textContent = `${angle}°`;
    label.classList.toggle('merge-file-angle--turned', !!angle);
    state.strip?.style.setProperty('--merge-file-angle', `${angle}deg`);
  } else {
    file._pageTurns ??= [];
    file._pageTurns[index] = angle;
    const cell = state.strip?.querySelector(`[data-page="${index}"]`);
    if (cell) {
      cell.style.setProperty('--merge-page-angle', `${angle}deg`);
      cell.classList.toggle('mpage--on', !!angle);
      const label = cell.querySelector('[data-merge-page-angle]');
      label.hidden = !angle;
      label.textContent = ` · ${angle}°`;
    }
  }

  row.querySelector('[data-merge-rotation="undo"]').setAttribute('aria-disabled', String(!state.history.length));
  document.dispatchEvent(new CustomEvent('pdfree:merge-file-rotated', {
    detail: { page: index != null, undo: undoing },
  }));
}

function turn(file, state, row, index, change) {
  const previous = index == null ? fileAngle(file) : pageAngle(file, index);
  state.history.push({ index, previous });
  updateRotation(file, state, row, index, normalize(previous + change));
}

export function handleMergeRotationClick(target) {
  const button = target.closest('[data-merge-rotation]');
  if (!button) return false;
  const action = button.dataset.mergeRotation;
  const row = button.closest('.file-item');
  const file = listFiles[Number(row.dataset.i)];
  if (!file || button.getAttribute('aria-disabled') === 'true') return true;
  const state = stateFor(file);

  if (action === 'pages') {
    togglePages(file, state, row, button);
  } else if (action === 'undo') {
    const { index, previous } = state.history.pop();
    updateRotation(file, state, row, index, previous, true);
  } else if (action === 'preview') {
    const index = Number(button.closest('[data-page]').dataset.page);
    openMergePagePreview({
      file, index, count: file._mergePageCount,
      async getPage(index) {
        const pdf = await documentFor(file, state);
        return pdf?.getPage(index + 1);
      },
      rotation: (page, index) => normalize(page.rotate + fileAngle(file) + pageAngle(file, index)),
      turn: (index, change) => turn(file, state, state.strip.closest('.file-item'), index, change),
      restoreFocus: () => state.strip?.querySelector(`[data-page="${index}"] [data-merge-rotation="preview"]`)?.focus({ preventScroll: true }),
    });
  } else {
    const index = action.startsWith('page-') ? Number(button.closest('[data-page]').dataset.page) : null;
    turn(file, state, row, index, action.endsWith('-left') ? -90 : 90);
  }
  return true;
}

function observe(file, state, strip) {
  state.observer?.disconnect();
  state.strip = strip;
  strip.scrollLeft = state.scrollLeft;
  state.observer = new IntersectionObserver(entries => {
    if (state.strip !== strip) return;
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      state.observer.unobserve(entry.target);
      const index = Number(entry.target.dataset.page);
      if (!state.urls[index] && !state.pending.has(index)) {
        state.pending.add(index);
        state.queue.push(index);
      }
    }
    drain(file, state);
  }, { root: strip, rootMargin: '0px 200px' });
  strip.querySelectorAll('[data-page]').forEach(cell => {
    if (!state.urls[Number(cell.dataset.page)]) state.observer.observe(cell);
  });
}

function documentFor(file, state) {
  if (!state.loading) {
    const revision = state.revision;
    const loading = (async () => {
      const { loadPdfJs } = await import('./pdfjsLoader.js');
      await loadPdfJs();
      if (state.revision !== revision) return null;
      // the file read in pieces (pdfRange.js); repaired/decrypted bytes whole
      const opts = { isEvalSupported: false, disableWorker: true };
      state.task = file._decryptedBuffer
        ? window.pdfjsLib.getDocument({ ...opts, data: new Uint8Array(file._decryptedBuffer.slice(0)) })
        : getDocumentFromFile(file, opts);
      return state.task.promise;
    })();
    state.loading = loading;
    loading.catch(() => { if (state.loading === loading) state.loading = null; });
  }
  return state.loading;
}

function drain(file, state) {
  while (state.active < MAX_RENDERS && state.queue.length) {
    const index = state.queue.shift();
    const revision = state.revision;
    state.active++;
    renderThumbnail(file, state, index, revision).finally(() => {
      if (state.revision === revision) state.pending.delete(index);
      state.active--;
      drain(file, state);
    });
  }
}

async function renderThumbnail(file, state, index, revision) {
  let page;
  try {
    const pdf = await documentFor(file, state);
    if (state.revision !== revision || !pdf) return;
    page = await pdf.getPage(index + 1);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: 140 / Math.max(base.width, base.height) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.72));
    if (!blob || state.revision !== revision) return;
    state.urls[index] = URL.createObjectURL(blob);
    const box = state.strip?.querySelector(`[data-page="${index}"] .mpage__img`);
    if (box) {
      const img = document.createElement('img');
      img.src = state.urls[index];
      img.alt = '';
      box.replaceChildren(img);
    }
  } catch { /* The page can still be rotated without a thumbnail. */ }
  finally { page?.cleanup(); }
}

function closeDocument(state) {
  state.revision++;
  state.observer?.disconnect();
  state.strip = null;
  state.queue = [];
  state.pending.clear();
  state.task?.destroy().catch(() => {});
  state.task = null;
  state.loading = null;
}
