// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

import { t } from './i18n.js';
import { esc } from './utils.js';

let dialog;
let preview;
let renderTask;
let revision = 0;

export function openMergePagePreview(options) {
  if (!dialog) createDialog();
  preview = options;
  dialog.setAttribute('aria-label', t('org_lightbox_aria'));
  dialog.showModal();
  renderPage();
}

export function closeMergePagePreview(file) {
  if (!preview || preview.file !== file) return;
  // Stop the canvas render before the caller releases the PDF document.
  invalidateRender();
  dialog.close();
}

function createDialog() {
  dialog = document.createElement('dialog');
  dialog.className = 'merge-page-preview';
  dialog.innerHTML = `
    <div class="merge-page-preview__header">
      <span class="merge-page-preview__filename"></span>
      <button type="button" data-preview-action="close" aria-label="${esc(t('org_lightbox_close'))}" autofocus>×</button>
    </div>
    <div class="merge-page-preview__stage">
      <canvas class="org-lightbox__canvas" hidden></canvas>
      <span class="merge-page-preview__status" role="status"></span>
    </div>
    <div class="merge-page-preview__footer">
      <button type="button" data-preview-action="previous" aria-label="${esc(t('org_lightbox_prev'))}">‹</button>
      <output class="merge-page-preview__counter" aria-live="polite"></output>
      <button type="button" data-preview-action="next" aria-label="${esc(t('org_lightbox_next'))}">›</button>
      <div class="merge-page-preview__turn" role="group" aria-label="${esc(t('rot_toolbar_aria'))}">
        <button type="button" data-preview-action="left" aria-label="${esc(t('rot_ccw_title'))}">↺</button>
        <button type="button" data-preview-action="right" aria-label="${esc(t('rot_cw_title'))}">↻</button>
      </div>
    </div>`;
  dialog.addEventListener('click', event => {
    const button = event.target.closest('button');
    const action = button?.dataset.previewAction;
    if (!action || !preview || button.getAttribute('aria-disabled') === 'true') return;
    if (action === 'close') closeMergePagePreview(preview.file);
    else if (action === 'previous' || action === 'next') step(action === 'previous' ? -1 : 1);
    else {
      preview.turn(preview.index, action === 'left' ? -90 : 90);
      renderPage();
    }
  });
  dialog.addEventListener('keydown', event => {
    if (event.key === 'Tab') {
      const buttons = dialog.querySelectorAll('button:not(:disabled)');
      const first = buttons[0], last = buttons[buttons.length - 1];
      if (document.activeElement === (event.shiftKey ? first : last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
      return;
    }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const rtl = getComputedStyle(dialog).direction === 'rtl';
    step((event.key === 'ArrowLeft' ? -1 : 1) * (rtl ? -1 : 1));
  });
  dialog.addEventListener('cancel', invalidateRender);
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    invalidateRender();
    // The dialog normally restores focus itself. Only help if the original
    // thumbnail was replaced, and leave any subsequent keyboard action alone.
    if (document.activeElement === document.body || dialog.contains(document.activeElement)) {
      preview?.restoreFocus();
    }
    preview = null;
  });
  window.addEventListener('resize', () => {
    if (dialog.open) renderPage();
  });
  document.body.appendChild(dialog);
}

function step(change) {
  const index = preview.index + change;
  if (index < 0 || index >= preview.count) return;
  preview.index = index;
  renderPage();
}

function invalidateRender() {
  revision++;
  renderTask?.cancel();
  renderTask = null;
}

async function renderPage() {
  invalidateRender();
  const { file, index, count, getPage, rotation } = preview;
  const token = revision;
  const stage = dialog.querySelector('.merge-page-preview__stage');
  const canvas = stage.querySelector('canvas');
  const status = stage.querySelector('[role="status"]');
  dialog.querySelector('.merge-page-preview__filename').textContent = file.name;
  dialog.querySelector('.merge-page-preview__counter').textContent = `${index + 1} / ${count}`;
  // Keep the navigation button focused after reaching the first or last page.
  dialog.querySelector('[data-preview-action="previous"]').setAttribute('aria-disabled', String(index === 0));
  dialog.querySelector('[data-preview-action="next"]').setAttribute('aria-disabled', String(index === count - 1));
  canvas.hidden = true;
  status.hidden = false;
  status.textContent = t('rot_loading');

  let page;
  try {
    page = await getPage(index);
    if (token !== revision) return;
    if (!page) throw new Error('Page unavailable');
    const angle = rotation(page, index);
    const base = page.getViewport({ scale: 1, rotation: angle });
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const scale = Math.min(stage.clientWidth / base.width, stage.clientHeight / base.height);
    const viewport = page.getViewport({ scale: scale * dpr, rotation: angle });
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    canvas.style.width = `${viewport.width / dpr}px`;
    canvas.style.height = `${viewport.height / dpr}px`;
    renderTask = page.render({ canvasContext: canvas.getContext('2d'), viewport });
    await renderTask.promise;
    if (token !== revision) return;
    status.hidden = true;
    canvas.hidden = false;
  } catch {
    if (token === revision) status.textContent = t('wm_preview_failed');
  } finally {
    if (token === revision) renderTask = null;
    page?.cleanup();
  }
}
