// SPDX-License-Identifier: AGPL-3.0-only

import { t } from './i18n.js';
import { excelAreaBounds } from './pdf2excelArea.js';

const MAX_PREVIEW_EDGE = 1400;
const clamp = n => Math.min(1, Math.max(0, n));

export function mountExcelAreaPicker(container, { pageCount, currentArea, onChange, openDocument }) {
  container.innerHTML = `
    <details class="p2e-area">
      <summary><span>${t('p2e_area_select')}</span><span id="p2eAreaSelection"></span></summary>
      <fieldset id="p2eAreaControls">
        <div class="p2e-area__controls">
          <label>${t('p2e_area_page')} <input id="p2eAreaPage" type="number" min="1" max="${pageCount}" value="1" inputmode="numeric"></label>
          <button id="p2eAreaClear" class="btn" type="button" hidden>${t('p2e_area_clear')}</button>
        </div>
        <p id="p2eAreaHint">${t('p2e_area_hint')}</p>
        <p id="p2eAreaStatus" role="status" aria-live="polite" hidden></p>
        <div id="p2eAreaPreview" class="p2e-area__surface" tabindex="0" role="group" aria-describedby="p2eAreaHint" hidden>
          <span class="p2e-area__box" hidden></span>
          <span class="p2e-area__cursor" aria-hidden="true"></span>
        </div>
      </fieldset>
    </details>`;
  const details = container.querySelector('details');
  const controls = container.querySelector('#p2eAreaControls');
  const pageInput = container.querySelector('#p2eAreaPage');
  const clear = container.querySelector('#p2eAreaClear');
  const label = container.querySelector('#p2eAreaSelection');
  const status = container.querySelector('#p2eAreaStatus');
  const surface = container.querySelector('#p2eAreaPreview');
  surface.setAttribute('aria-label', t('p2e_area_select'));
  label.setAttribute('aria-live', 'polite');
  const box = surface.querySelector('.p2e-area__box');
  const cursor = surface.querySelector('.p2e-area__cursor');
  let area = currentArea;
  let pageNumber = area?.page ?? 1;
  let generation = 0;
  let task = null;
  let render = null;
  let viewport = null;
  let canvas = null;
  let anchor = null;
  let activePointer = null;
  let keyPoint = [0.5, 0.5];

  function showStatus(text = '') {
    status.textContent = text;
    status.hidden = !text;
  }

  function refreshLabel() {
    label.textContent = area ? t('p2e_area_chosen', { n: area.page }) : '';
    clear.hidden = !area;
  }

  function showBox(outline = area?.page === pageNumber ? area.outline : null) {
    box.hidden = !outline;
    if (!outline) return;
    const [left, top, right, bottom] = outline;
    box.style.left = `${left * 100}%`;
    box.style.top = `${top * 100}%`;
    box.style.width = `${(right - left) * 100}%`;
    box.style.height = `${(bottom - top) * 100}%`;
  }

  function setArea(value) {
    area = value;
    onChange(value);
    refreshLabel();
    showBox();
  }

  function resetDraft() {
    activePointer = null;
    anchor = null;
    showBox();
  }

  function releasePreview() {
    ++generation;
    render?.cancel();
    render = null;
    if (task) void task.destroy().catch(() => {});
    task = null;
    viewport = null;
    canvas?.remove();
    canvas = null;
    surface.hidden = true;
    resetDraft();
  }

  async function drawPage() {
    if (!details.isConnected) return;
    releasePreview();
    const gen = generation;
    const isCurrent = () => gen === generation;
    showStatus(t('val_analysing_pdf'));
    try {
      const previewTask = await openDocument(isCurrent);
      if (!previewTask) return;
      if (!isCurrent()) { await previewTask.destroy(); return; }
      task = previewTask;
      const doc = await task.promise;
      if (!isCurrent()) return;
      const page = await doc.getPage(pageNumber);
      if (!isCurrent()) return;

      const size = page.getViewport({ scale: 1 });
      const shown = page.getViewport({ scale: Math.min(3, MAX_PREVIEW_EDGE / Math.max(size.width, size.height)) });
      const bitmap = document.createElement('canvas');
      bitmap.width = Math.ceil(shown.width);
      bitmap.height = Math.ceil(shown.height);
      const transform = [bitmap.width / shown.width, 0, 0, bitmap.height / shown.height, 0, 0];
      render = page.render({ canvasContext: bitmap.getContext('2d'), viewport: shown, transform });
      await render.promise;
      if (!isCurrent()) return;
      page.cleanup?.();

      viewport = shown;
      canvas = bitmap;
      canvas.dataset.page = String(pageNumber);
      surface.prepend(bitmap);
      surface.hidden = false;
      showBox();
      showStatus();
    } catch {
      if (isCurrent()) showStatus(t('p2e_area_preview_error'));
    } finally {
      if (isCurrent()) {
        render = null;
        if (task) void task.destroy().catch(() => {});
        task = null;
      }
    }
  }

  function at(event) {
    const rect = canvas.getBoundingClientRect();
    return [clamp((event.clientX - rect.left) / rect.width), clamp((event.clientY - rect.top) / rect.height)];
  }

  function outlineTo([x, y]) {
    const [ax, ay] = anchor;
    return [Math.min(ax, x), Math.min(ay, y), Math.max(ax, x), Math.max(ay, y)];
  }

  function finish(point) {
    const outline = outlineTo(point);
    resetDraft();
    if (outline[2] - outline[0] < 0.01 || outline[3] - outline[1] < 0.01) return;
    setArea({ page: pageNumber, outline, bounds: excelAreaBounds(viewport, outline) });
  }

  surface.addEventListener('pointerdown', event => {
    if (!canvas || controls.disabled || activePointer !== null || event.button !== 0) return;
    surface.setPointerCapture(event.pointerId);
    activePointer = event.pointerId;
    anchor = at(event);
    showBox(outlineTo(anchor));
  });
  surface.addEventListener('pointermove', event => {
    if (event.pointerId === activePointer && !controls.disabled) showBox(outlineTo(at(event)));
  });
  surface.addEventListener('pointerup', event => {
    if (event.pointerId !== activePointer) return;
    if (controls.disabled) resetDraft();
    else finish(at(event));
  });
  surface.addEventListener('lostpointercapture', event => {
    if (event.pointerId === activePointer) resetDraft();
  });
  surface.addEventListener('keydown', event => {
    if (!canvas || controls.disabled || activePointer !== null) return;
    const moves = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (anchor) finish(keyPoint);
      else anchor = keyPoint;
    } else if (event.key === 'Escape' && anchor) {
      event.preventDefault();
      event.stopPropagation();
      resetDraft();
    } else if (Object.prototype.hasOwnProperty.call(moves, event.key)) {
      event.preventDefault();
      const [dx, dy] = moves[event.key];
      const step = event.shiftKey ? 0.005 : 0.025;
      keyPoint = [clamp(keyPoint[0] + dx * step), clamp(keyPoint[1] + dy * step)];
      cursor.style.left = `${keyPoint[0] * 100}%`;
      cursor.style.top = `${keyPoint[1] * 100}%`;
      if (anchor) showBox(outlineTo(keyPoint));
    }
  });
  pageInput.value = pageNumber;
  pageInput.disabled = pageCount === 1;
  pageInput.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    pageInput.blur();
  });
  pageInput.addEventListener('change', () => {
    const next = Math.min(pageCount, Math.max(1, Math.round(pageInput.valueAsNumber || pageNumber)));
    pageInput.value = next;
    if (next === pageNumber) return;
    pageNumber = next;
    void drawPage();
  });
  clear.addEventListener('click', () => setArea(null));
  details.addEventListener('toggle', () => {
    if (details.open) void drawPage();
    else releasePreview();
  });

  refreshLabel();
  return releasePreview;
}
