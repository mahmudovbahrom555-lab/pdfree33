// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

import { id, esc } from './utils.js';
import { t } from './i18n.js';

export function initImageConvertOptions(files) {
  const panel = id('imageConvertOptions');
  if (!files.length) { hideImageConvertOptions(); return; }
  if (!panel.firstElementChild) {
    panel.innerHTML = `
      <div class="image-convert-settings">
        <label for="imageConvertFormat">${esc(t('ext_step_output_format'))}</label>
        <select id="imageConvertFormat">
          <option value="jpg">JPG</option>
          <option value="png">PNG</option>
          <option value="webp">WebP</option>
        </select>
      </div>`;
    id('imageConvertFormat').addEventListener('change', () => {
      document.dispatchEvent(new CustomEvent('pdfree:image-convert-settings-changed'));
    });
  }
  panel.style.display = 'block';
}

export function hideImageConvertOptions() {
  const panel = id('imageConvertOptions');
  if (!panel) return;
  panel.style.display = 'none';
  panel.replaceChildren();
}

export function getImageConvertParams() {
  return { format: id('imageConvertFormat')?.value ?? 'jpg' };
}
