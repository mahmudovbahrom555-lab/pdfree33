// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

import { id, esc } from './utils.js';
import { t } from './i18n.js';
import { MAX_IMAGE_CONVERT_PIXELS } from './fileLimits.js';

const TARGET_PRESETS = [50, 100, 200, 300, 500];
const MAX_TARGET_KB = 50000;
const DPI_PRESETS = [72, 150, 300];
const MAX_DPI = 65535;

function selectedDpi(option) {
  const value = option === 'custom' ? id('imageConvertDpiValue').valueAsNumber : Number(option);
  return Number.isInteger(value) && value >= 1 && value <= MAX_DPI ? value : null;
}

function selectedDimensions(unit, dpi) {
  const width = id('imageConvertWidth')?.valueAsNumber;
  const height = id('imageConvertHeight')?.valueAsNumber;
  if (unit === 'px' && Number.isInteger(width) && Number.isInteger(height)) return { width, height };
  if ((unit === 'cm' || unit === 'mm') && dpi) {
    const pxPerUnit = dpi / (unit === 'cm' ? 2.54 : 25.4);
    return { width: Math.round(width * pxPerUnit), height: Math.round(height * pxPerUnit) };
  }
  return null;
}

function syncResolutionOptions() {
  const webp = id('imageConvertFormat').value === 'webp';
  const dpi = id('imageConvertDpi');
  dpi.disabled = webp;
  const units = id('imageConvertSizeUnit');
  for (const option of units.querySelectorAll('option[data-physical]')) option.disabled = webp;
  if (webp && (units.value === 'cm' || units.value === 'mm')) {
    const exact = selectedDimensions(units.value, selectedDpi(dpi.value));
    units.value = 'px';
    id('imageConvertWidth').value = Number.isFinite(exact?.width) ? exact.width : '';
    id('imageConvertHeight').value = Number.isFinite(exact?.height) ? exact.height : '';
  }
  id('imageConvertDpiHint').hidden = !webp;
  id('imageConvertCustomDpi').hidden = webp || dpi.value !== 'custom';
  const unit = units.value;
  id('imageConvertDimensions').hidden = !unit;
  for (const input of [id('imageConvertWidth'), id('imageConvertHeight')]) {
    input.step = unit === 'px' ? '1' : 'any';
    input.min = unit === 'px' ? '1' : '0';
  }
  id('imageConvertWidthLabel').textContent = t('imagec_width', { unit });
  id('imageConvertHeightLabel').textContent = t('imagec_height', { unit });
}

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
        <div class="image-convert-field">
          <label for="imageConvertDpi">DPI</label>
          <select id="imageConvertDpi" aria-describedby="imageConvertDpiHint">
            <option value="">${esc(t('imagec_dpi_keep'))}</option>
            ${DPI_PRESETS.map(n => `<option value="${n}">${n} DPI</option>`).join('')}
            <option value="custom">${esc(t('pn_customize'))}</option>
          </select>
        </div>
        <div class="image-convert-field" id="imageConvertCustomDpi" hidden>
          <label for="imageConvertDpiValue">${esc(t('imagec_dpi_custom'))}</label>
          <input id="imageConvertDpiValue" type="number" inputmode="numeric" min="1" max="${MAX_DPI}" step="1" value="300">
        </div>
        <div class="image-convert-field">
          <label for="imageConvertSizeUnit">${esc(t('imagec_dimensions'))}</label>
          <select id="imageConvertSizeUnit">
            <option value="">${esc(t('imagec_dimensions_keep'))}</option>
            <option value="px">px</option>
            <option value="cm" data-physical>cm</option>
            <option value="mm" data-physical>mm</option>
          </select>
        </div>
        <p id="imageConvertDpiHint" class="image-convert-hint" hidden>${esc(t('imagec_dpi_webp'))}</p>
        <div class="image-convert-dimensions" id="imageConvertDimensions" hidden>
          <div class="image-convert-field">
            <label id="imageConvertWidthLabel" for="imageConvertWidth"></label>
            <input id="imageConvertWidth" type="number" inputmode="decimal" aria-describedby="imageConvertFitHint">
          </div>
          <div class="image-convert-field">
            <label id="imageConvertHeightLabel" for="imageConvertHeight"></label>
            <input id="imageConvertHeight" type="number" inputmode="decimal" aria-describedby="imageConvertFitHint">
          </div>
          <p id="imageConvertFitHint" class="image-convert-hint">${esc(t('imagec_dimensions_fit'))}</p>
        </div>
      </fieldset>`;
    if (!_canEncode('image/webp')) {
      const webp = panel.querySelector('option[value="webp"]');
      webp.disabled = true;
      webp.textContent = `WebP — ${t('imagec_webp_unsupported')}`;
    }
    id('imageConvertSettings').addEventListener('change', () => {
      syncTargetOptions();
      syncResolutionOptions();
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
  const dpiChoice = format !== 'webp' ? (id('imageConvertDpi')?.value || '') : '';
  const dpi = selectedDpi(dpiChoice);
  const unit = id('imageConvertSizeUnit')?.value || '';
  const exact = selectedDimensions(unit, dpi);
  return { format, target, targetBytes, dpiChoice, dpi, unit, exact };
}

export function validateImageConvertParams({ target, targetBytes, dpiChoice, dpi, unit, exact }) {
  if (target && targetBytes == null) return t('imagec_target_invalid', { max: MAX_TARGET_KB });
  if (dpiChoice && dpi == null) return t('imagec_dpi_invalid', { max: MAX_DPI });
  if ((unit === 'cm' || unit === 'mm') && dpi == null) return t('imagec_dimensions_dpi');
  if (unit && !(exact?.width >= 1 && exact?.height >= 1)) return t('imagec_dimensions_invalid');
  if (exact && exact.width * exact.height > MAX_IMAGE_CONVERT_PIXELS) return t('imagec_dimensions_limit');
  return null;
}
