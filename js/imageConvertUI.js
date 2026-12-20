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
    // A browser that can't write WebP returns PNG for it (the worker would then
    // stop after decoding everything): not offered there, said why
    if (!_canEncode('image/webp')) {
      const webp = panel.querySelector('option[value="webp"]');
      webp.disabled = true;
      webp.textContent = `WebP — ${t('imagec_webp_unsupported')}`;
    }
    id('imageConvertFormat').addEventListener('change', () => {
      document.dispatchEvent(new CustomEvent('pdfree:image-convert-settings-changed'));
    });
  }
  panel.style.display = 'block';
}

let _encodes = null;
function _canEncode(type) {
  _encodes ??= {};
  if (!(type in _encodes)) {
    try {
      const c = document.createElement('canvas');
      c.width = c.height = 1;
      _encodes[type] = c.toDataURL(type).startsWith(`data:${type}`);
    } catch { _encodes[type] = false; }
  }
  return _encodes[type];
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
