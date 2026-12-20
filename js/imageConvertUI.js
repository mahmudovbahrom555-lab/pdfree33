// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

import { id, esc } from './utils.js';
import { t } from './i18n.js';

const TARGET_PRESETS = [50, 100, 200, 300, 500];
const MAX_TARGET_KB = 50000;

function syncTargetOptions() {
  const target = id('imageConvertTarget');
  const hint = id('imageConvertTargetHint');
  id('imageConvertCustomTarget').hidden = target.value !== 'custom';
  hint.hidden = !target.value || id('imageConvertFormat').value !== 'png';
  if (hint.hidden) target.removeAttribute('aria-describedby');
  else target.setAttribute('aria-describedby', hint.id);
}

export function initImageConvertOptions(files) {
  const panel = id('imageConvertOptions');
  if (!files.length) { hideImageConvertOptions(); return; }
  if (!panel.firstElementChild) {
    panel.innerHTML = `
      <fieldset id="imageConvertSettings" class="image-convert-settings">
        <div class="image-convert-field">
          <label for="imageConvertFormat">${esc(t('ext_step_output_format'))}</label>
          <select id="imageConvertFormat">
            <option value="jpg">JPG</option>
            <option value="png">PNG</option>
            <option value="webp">WebP</option>
          </select>
        </div>
        <div class="image-convert-field">
          <label for="imageConvertTarget">${esc(t('imagec_target_label'))}</label>
          <select id="imageConvertTarget">
            <option value="">${esc(t('imagec_target_off'))}</option>
            ${TARGET_PRESETS.map(n => `<option value="${n}">${n} KB</option>`).join('')}
            <option value="custom">${esc(t('pn_customize'))}</option>
          </select>
        </div>
        <div class="image-convert-field" id="imageConvertCustomTarget" hidden>
          <label for="imageConvertTargetKb">${esc(t('imagec_target_custom'))}</label>
          <input id="imageConvertTargetKb" type="number" inputmode="numeric" min="1" max="${MAX_TARGET_KB}" step="1" value="100">
        </div>
        <p id="imageConvertTargetHint" class="image-convert-hint" hidden>${esc(t('imagec_target_png'))}</p>
      </fieldset>`;
    if (!_canEncode('image/webp')) {
      const webp = panel.querySelector('option[value="webp"]');
      webp.disabled = true;
      webp.textContent = `WebP — ${t('imagec_webp_unsupported')}`;
    }
    id('imageConvertSettings').addEventListener('change', () => {
      syncTargetOptions();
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
  const format = id('imageConvertFormat')?.value ?? 'jpg';
  const target = id('imageConvertTarget')?.value || '';
  const targetKb = target === 'custom' ? id('imageConvertTargetKb').valueAsNumber : Number(target);
  const targetBytes = Number.isInteger(targetKb) && targetKb >= 1 && targetKb <= MAX_TARGET_KB ? targetKb * 1000 : null;
  return { format, target, targetBytes };
}

export function validateImageConvertParams({ target, targetBytes }) {
  return target && targetBytes == null ? t('imagec_target_invalid', { max: MAX_TARGET_KB }) : null;
}
