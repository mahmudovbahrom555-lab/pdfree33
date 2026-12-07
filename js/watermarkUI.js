// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// ============================================================
//  watermarkUI.js — Watermark PDF options panel
//
//  Live preview design:
//  • Renders the selected page via pdfjsLib (progressive — falls
//    back to fake content lines while loading or if unavailable).
//  • _drawWatermarkLayer() delegates to computeWatermarkLayout()
//    from watermarkLayout.js — the canonical source of tile math.
//  • DPR-aware canvas — crisp on Retina/HiDPI displays.
//  • Slider debounce — only redraws watermark layer over cached
//    ImageData; never re-renders the PDF page on drag.
// ============================================================

import { id }       from './utils.js';
import { chipGroup, sliderRow, group, presetRememberCard } from './uiComponents.js';
import { loadPdfJs } from './pdf2jpgUI.js';
import { computeWatermarkLayout } from './watermarkLayout.js';
import { showToast } from './ui.js';
import { replaceFile } from './files.js';
import { t, tp } from './i18n.js';
import { loadPreset, clearPreset } from './presets.js';
import { bindRecipientImport, RECIPIENT_LIMIT } from './quickEditRecipients.js';
import './watermarkWrap.js';   // sets globalThis.pdfreeWatermarkWrap, shared with watermarkTextWorker.js

const LOGO_MAX_MB = 10;

// ── Constants ──────────────────────────────────────────────────
const PREVIEW_W = 440;
const PREVIEW_H = 640;

// Personalized copies (the users' "watermark-batch" request, 2026-11): the
// text may hold {name}; with copies on, one PDF per name from the list, the
// name in place of {name}. The names live only in this tab's memory — never
// in localStorage (presetFilter keeps style only) and never sent anywhere.
const NAME_TOKEN = '{name}';

// ── State ──────────────────────────────────────────────────────
let _kind     = 'text';         // 'text' | 'image'
let _text     = '';
let _copies   = false;          // personalized copies on/off (not remembered)
let _namesText = '';            // the pasted/imported list, one name per line (not remembered)
let _opacity  = 0.3;
let _position = 'center';       // 'center' | 'top' | 'bottom' | 'tile'
let _fontSize = 40;
let _color    = 'gray';         // 'gray' | 'red' | 'blue'

// Competitor-parity additions (competitors A, B and D all have these three
// — see watermark_competitor_comparison_2026_09 memory). Defaults chosen to
// be 100% behavior-identical to before these existed, so nobody's existing
// workflow changes unless they touch the new controls:
// 'auto' rotation mirrors the exact old hardcoded per-position values
// (-25° center/tile, 0° top/bottom) — only an explicit numeric choice
// overrides that. fromPage/toPage default to the whole document, matching
// "watermark every page" (the only behavior that existed before). layer
// defaults to 'front', matching the only behavior that existed before
// (drawText/drawImage always append on top of existing content).
let _rotation = 'auto';         // 'auto' | '0' | '45' | '90' | '180' | '270'
let _fromPage = 1;              // 1-based, first page to watermark
let _toPage   = null;           // 1-based, last page to watermark; null = last page
let _layer    = 'front';        // 'front' | 'behind'

// Logo (image) mode state
let _logoBytes   = null;  // Uint8Array — raw file bytes, sent to the worker as-is
let _logoMime    = null;  // 'image/png' | 'image/jpeg'
let _logoImg     = null;  // cached HTMLImageElement, for preview drawing only
let _logoObjectUrl = null; // the blob: URL currently backing _logoImg.src — revoke before replacing
let _logoSize    = 0.25;  // logo width as a fraction of page width (0..1)
// Separate, lower-range opacity for logo mode. A text watermark is thin
// font strokes with lots of empty space, so 30-80% still reads fine
// underneath; a logo often has large solid-fill shapes (a bold silhouette,
// not an outline), so the same opacity range turns it into a redaction
// block over the document text instead of a watermark. Default and cap
// both sit lower here on purpose.
let _logoOpacity = 0.15;

// Preview state — reset on each initWatermarkOptions() call
let _pageW       = 595;   // actual page width in PDF pts (A4 default)
let _pageH       = 842;   // actual page height in PDF pts (A4 default)
let _bgImageData = null;  // cached selected-page render (physical canvas pixels)
let _preview = null;     // one loading task and one render for the current file
let _rememberLoaded = false; // "Remember my settings" applied once per tool session

export function getWatermarkParams() {
  const common = { rotation: _rotation, fromPage: _fromPage, toPage: _toPage, layer: _layer };
  if (_kind === 'image') {
    return { kind: 'image', bytes: _logoBytes, mime: _logoMime,
              opacity: _logoOpacity, size: _logoSize, position: _position, ...common };
  }
  return { kind: 'text', text: _text, opacity: _opacity, position: _position,
           fontSize: _fontSize, color: _color, copies: _copies ? _names() : null, ...common };
}

// ── Public API ─────────────────────────────────────────────────

// Revokes whatever blob: URL is currently backing the logo preview, if any —
// call before every reassignment of _logoImg's source. Without this, every
// new logo upload (or tool re-open) orphaned the previous blob: URL for the
// life of the tab; same leak class as [[scan_document_code_review_2026_08]]'s
// crop-review modal, found the same way (grep createObjectURL vs revokeObjectURL
// counts sitewide, then checked which files never matched).
function _clearLogoObjectUrl() {
  if (_logoObjectUrl) { URL.revokeObjectURL(_logoObjectUrl); _logoObjectUrl = null; }
}

export function initWatermarkOptions(file) {
  _clearPreview();
  _preview = { name: file?.name || '', number: 1, revision: 0, failed: !file };
  _pageW = 595;
  _pageH = 842;
  _kind = 'text';
  _logoBytes = null;
  _logoMime = null;
  _clearLogoObjectUrl();
  _logoImg = null;
  _logoOpacity = 0.15;
  // fromPage/toPage always reset per document — a remembered page range
  // from a previous file's page count would be meaningless here.
  _fromPage = 1;
  _toPage   = null;
  // Restore saved text-watermark settings once per tool session — image
  // mode is always reset above and never saved (see presetFilter in
  // toolRegistrations.js), so there's nothing to restore for it.
  if (!_rememberLoaded) {
    _rememberLoaded = true;
    const saved = loadPreset('watermark');
    if (saved) {
      _text     = saved.text     ?? _text;
      _opacity  = saved.opacity  ?? _opacity;
      _position = saved.position ?? _position;
      _fontSize = saved.fontSize ?? _fontSize;
      _color    = saved.color    ?? _color;
      _rotation = saved.rotation ?? _rotation;
      _layer    = saved.layer    ?? _layer;
    }
  }

  const container = id('watermarkOptions');
  if (!container) return;
  container.style.display = 'block';
  _render();
  if (file) void _openPreview(file, _preview);
}

export function hideWatermarkOptions() {
  clearTimeout(_previewTimer);
  _clearPreview();
  const container = id('watermarkOptions');
  if (!container) return;
  container.style.display = 'none';
  container.innerHTML = '';
  _bgImageData = null;
  _rememberLoaded = false;
  _clearLogoObjectUrl();
  _logoImg = null;
}

// ── Render ─────────────────────────────────────────────────────

function _render() {
  const advancedOpen = id('wmAdvanced')?.open;
  const container = id('watermarkOptions');
  if (!container) return;

  const isImage    = _kind === 'image';
  const pctOpacity = Math.round((isImage ? _logoOpacity : _opacity) * 100);
  const pctSize    = Math.round(_logoSize * 100);

  container.innerHTML = `
    <div class="wm-row">
      <div class="wm-controls">

        ${group(t('wm_type_label'), chipGroup('wmKind', [
          { value: 'text',  label: `Aa ${t('wm_type_text')}` },
          { value: 'image', label: `🖼 ${t('wm_type_image')}` },
        ], _kind, t('wm_type_label')))}

        ${isImage ? `
          ${group(t('wm_upload_logo'), `
            <label class="wm-logo-drop" for="wmLogoInput">
              <input type="file" id="wmLogoInput" accept="image/png,image/jpeg" style="display:none">
              ${_logoImg
                ? `<img src="${_logoImg.src}" alt="${t('wm_logo_preview_alt')}" class="wm-logo-drop__preview">`
                : `<span class="wm-logo-drop__icon" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg></span>
                   <span class="wm-logo-drop__btn">${t('wm_logo_choose')}</span>
                   <span class="wm-logo-drop__hint">${t('wm_logo_hint')}</span>`}
            </label>`)}
        ` : `
          ${group(t('wm_text_label'), `
            <input type="text" id="wmText" class="wm-text-input"
                   value="${_escAttr(_text)}" maxlength="60"
                   placeholder="${_escAttr(t('wm_text_placeholder'))}" aria-label="${_escAttr(t('wm_text_label'))}">`)}
          ${_copiesSection()}
        `}

        ${group(t('wm_position_label'), chipGroup('wmPos', [
          { value: 'center', label: `✦ ${t('wm_pos_center')}` },
          { value: 'top',    label: `↑ ${t('wm_pos_top')}`    },
          { value: 'bottom', label: `↓ ${t('wm_pos_bottom')}` },
          { value: 'tile',   label: `⠿ ${t('wm_pos_tile')}`   },
        ], _position, t('wm_position_label')))}

        ${!isImage ? group(t('wm_color_label'), `
          <div class="wm-colors" role="group" aria-label="${_escAttr(t('wm_color_label'))}">
            ${[
              { v: 'gray', name: t('wm_color_gray') },
              { v: 'red',  name: t('wm_color_red')  },
              { v: 'blue', name: t('wm_color_blue') },
            ].map(c => `
              <label class="wm-color wm-color--${c.v}${_color === c.v ? ' wm-color--active' : ''}"
                     data-value="${c.v}" data-name="wmColor" title="${_escAttr(c.name)}">
                <input type="radio" name="wmColor" value="${c.v}"${_color === c.v ? ' checked' : ''}>
                <span class="wm-color__swatch" aria-hidden="true"></span>
                <span class="wm-color__name">${c.name}</span>
              </label>`).join('')}
          </div>
        `) : ''}

        ${isImage
          ? sliderRow({ id: 'wmOpacity', label: t('wm_opacity_label'), valId: 'wmOpacityVal',
                        valText: pctOpacity + '%', min: 5, max: 50, step: 5,
                        value: pctOpacity, ariaLabel: t('wm_aria_opacity', { pct: pctOpacity }) })
          : sliderRow({ id: 'wmOpacity', label: t('wm_opacity_label'), valId: 'wmOpacityVal',
                        valText: pctOpacity + '%', min: 5, max: 80, step: 5,
                        value: pctOpacity, ariaLabel: t('wm_aria_opacity', { pct: pctOpacity }) })}
        ${isImage ? `<p class="wm-hint">${t('wm_opacity_hint')}</p>` : ''}

        ${isImage
          ? sliderRow({ id: 'wmLogoSize', label: t('wm_size_label'), valId: 'wmLogoSizeVal',
                        valText: pctSize + '%', min: 10, max: 60, step: 5,
                        value: pctSize, ariaLabel: t('wm_aria_logo_size', { pct: pctSize }) })
          : sliderRow({ id: 'wmFontSize', label: t('wm_size_label'), valId: 'wmFontSizeVal',
                        valText: _fontSize + 'pt', min: 16, max: 80, step: 4,
                        value: _fontSize, ariaLabel: t('wm_aria_font_size', { size: _fontSize }) })}

        ${group(t('wm_pagerange_label'), _pageRangeControl())}

        <details id="wmAdvanced" class="wm-advanced" ${advancedOpen ? 'open' : ''}>
          <summary>${t('wm_advanced')}</summary>
          ${!isImage ? group(t('wm_rotation_label'), chipGroup('wmRotation', [
            { value: 'auto', label: t('wm_rotation_auto') },
            { value: '0',    label: '0°'   },
            { value: '45',   label: '45°'  },
            { value: '90',   label: '90°'  },
            { value: '180',  label: '180°' },
            { value: '270',  label: '270°' },
          ], _rotation, t('wm_rotation_label'))) : ''}

          ${group(t('wm_layer_label'), `
            ${chipGroup('wmLayer', [
              { value: 'front',  label: t('wm_layer_front')  },
              { value: 'behind', label: t('wm_layer_behind') },
            ], _layer, t('wm_layer_label'))}
            ${_layer === 'behind' ? `<p class="wm-hint">${t('wm_layer_behind_hint')}</p>` : ''}
          `)}

          ${!isImage ? presetRememberCard({
            id:       'watermarkRememberCheck',
            checked:  loadPreset('watermark') !== null,
            title:    '💾 ' + t('preset_remember_title'),
            subtitle: t('preset_remember_sub'),
            ariaLabel: t('preset_remember_title'),
          }) : ''}
        </details>

      </div>

      <div class="wm-preview-wrap" aria-label="${_escAttr(t('wm_preview_aria'))}">
        <div class="wm-preview__header">
          <span id="wmPreviewFile" class="wm-preview__file"></span>
          <button type="button" class="wm-preview__replace" id="wmReplaceFile">${t('wm_replace_file')}</button>
          <input hidden type="file" accept=".pdf,application/pdf" id="wmReplaceInput">
        </div>
        <canvas id="wmPreview" class="wm-preview" role="img"
                aria-label="${_escAttr(t('wm_preview_img_aria'))}"></canvas>
        <div class="wm-preview__nav">
          <button type="button" class="wm-pr-stepper" id="wmPreviewPrev"
                  aria-label="${_escAttr(t('rdct_prev_page'))}">‹</button>
          <span id="wmPreviewPage" role="status"></span>
          <button type="button" class="wm-pr-stepper" id="wmPreviewNext"
                  aria-label="${_escAttr(t('rdct_next_page'))}">›</button>
          <button type="button" class="wm-pr-stepper wm-preview__zoom" id="wmPreviewZoom">${t('p2j_zoom')}</button>
        </div>
        <p id="wmPreviewStatus" class="wm-preview__status" role="status"></p>
        <dialog id="wmPreviewDialog" class="wm-preview-dialog" aria-label="${_escAttr(t('wm_preview_aria'))}">
          <form method="dialog">
            <button class="wm-pr-stepper" aria-label="${_escAttr(t('org_lightbox_close'))}">×</button>
          </form>
          <canvas id="wmPreviewLarge" role="img" aria-label="${_escAttr(t('wm_preview_img_aria'))}"></canvas>
        </dialog>
      </div>
    </div>
    <div id="wmApplySummary" class="wm-apply-summary" role="status"></div>
  `;

  _bindEvents();
  _updatePreviewChrome();
  _drawPreview();
}

// ── Page-range control ────────────────────────────────────────
// Mirrors pageNumUI.js's fromPage/toPage stepper pattern (own CSS
// namespace, own <style> tag injected per render — same idiom that file
// already uses, harmless to re-inject on every full _render()).

const WM_NUM_INPUT_STYLE = `
  width:56px;height:30px;text-align:center;font-size:14px;
  border:1px solid var(--border);border-radius:6px;
  background:var(--surface);color:var(--text);
  -moz-appearance:textfield;
`.replace(/\n\s*/g, '');

function _wmNumInput(inputId, value, placeholder = '') {
  return `<input type="number" id="${inputId}" min="1" max="9999" step="1"
    value="${value ?? ''}" placeholder="${placeholder}"
    style="${WM_NUM_INPUT_STYLE}" aria-label="${inputId}">`;
}

function _pageRangeControl() {
  return `
    <style>
      .wm-pr-row { display:flex;align-items:center;gap:8px;flex-wrap:wrap; }
      .wm-pr-field { display:flex;flex-direction:column;gap:4px; }
      .wm-pr-field-label { font-size:12px;color:var(--text2); }
      .wm-pr-stepper {
        width:28px;height:30px;border:1px solid var(--border);
        border-radius:6px;background:var(--surface);color:var(--text);
        font-size:16px;cursor:pointer;display:flex;align-items:center;
        justify-content:center;flex-shrink:0;
      }
      .wm-pr-stepper:hover { background:var(--border); }
      input[type=number]::-webkit-inner-spin-button,
      input[type=number]::-webkit-outer-spin-button { -webkit-appearance:none; }
    </style>
    <div class="wm-pr-row">
      <div class="wm-pr-field">
        <span class="wm-pr-field-label">${t('wm_from_page')}</span>
        <div class="wm-pr-row">
          <button type="button" class="wm-pr-stepper" id="wmFromMinus" aria-label="${_escAttr(t('wm_aria_dec_from'))}">−</button>
          ${_wmNumInput('wmFromInput', _fromPage)}
          <button type="button" class="wm-pr-stepper" id="wmFromPlus" aria-label="${_escAttr(t('wm_aria_inc_from'))}">+</button>
        </div>
      </div>
      <div style="font-size:18px;color:var(--text3);padding-top:18px">→</div>
      <div class="wm-pr-field">
        <span class="wm-pr-field-label">${t('wm_to_page')} <span style="opacity:.5;font-weight:400">${t('wm_to_page_all')}</span></span>
        <div class="wm-pr-row">
          <button type="button" class="wm-pr-stepper" id="wmToMinus" aria-label="${_escAttr(t('wm_aria_dec_to'))}">−</button>
          ${_wmNumInput('wmToInput', _toPage, '∞')}
          <button type="button" class="wm-pr-stepper" id="wmToPlus" aria-label="${_escAttr(t('wm_aria_inc_to'))}">+</button>
        </div>
      </div>
    </div>
  `;
}

// ── Events ─────────────────────────────────────────────────────

function _bindEvents() {
  const container = id('watermarkOptions');

  id('wmText')?.addEventListener('input', e => {
    _text = e.target.value;
    _schedulePreview();  // debounced — typing fast won't flood redraws
  });

  container.addEventListener('change', e => {
    if (e.target.name === 'wmKind') {
      _kind = e.target.value;
      _render();  // controls differ enough between modes to re-render the whole panel
      return;
    }
    if (e.target.name === 'wmPos') {
      _position = e.target.value;
      container.querySelectorAll('[data-name="wmPos"]').forEach(el =>
        el.classList.toggle('j2p-chip--active', el.dataset.value === _position));
      _drawPreview();  // immediate — discrete choice
    }
    if (e.target.name === 'wmColor') {
      _color = e.target.value;
      container.querySelectorAll('[data-name="wmColor"]').forEach(el =>
        el.classList.toggle('wm-color--active', el.dataset.value === _color));
      _drawPreview();  // immediate — discrete choice
    }
    if (e.target.name === 'wmRotation') {
      _rotation = e.target.value;
      container.querySelectorAll('[data-name="wmRotation"]').forEach(el =>
        el.classList.toggle('j2p-chip--active', el.dataset.value === _rotation));
      _drawPreview();  // immediate — discrete choice
    }
    if (e.target.name === 'wmLayer') {
      _layer = e.target.value;
      // Full re-render (not just class toggling) — the behind-content hint
      // text below the chips needs to appear/disappear with the choice.
      _render();
      return;
    }
    // Unchecking forgets immediately — saving happens centrally in app.js
    // (_maybeSavePreset) right before processing starts.
    if (e.target.id === 'watermarkRememberCheck' && !e.target.checked) {
      clearPreset('watermark');
    }
  });

  const replaceInput = id('wmReplaceInput');
  id('wmReplaceFile')?.addEventListener('click', () => replaceInput.click());
  replaceInput?.addEventListener('change', () => {
    replaceFile(0, replaceInput.files[0]);
    replaceInput.value = '';
  });

  id('wmPreviewPrev')?.addEventListener('click', () => void _showPreviewPage(_preview.number - 1));
  id('wmPreviewNext')?.addEventListener('click', () => void _showPreviewPage(_preview.number + 1));
  id('wmPreviewZoom')?.addEventListener('click', () => {
    const src = id('wmPreview'), large = id('wmPreviewLarge'), dialog = id('wmPreviewDialog');
    if (!src || !large || !dialog || !_bgImageData) return;
    large.width = src.width;
    large.height = src.height;
    large.getContext('2d').drawImage(src, 0, 0);
    dialog.showModal();
  });

  id('wmFromInput')?.addEventListener('input', e => {
    const v = parseInt(e.target.value, 10);
    if (!isNaN(v) && v >= 1 && v <= 9999) { _fromPage = v; _rangeChanged(true); }
  });
  id('wmFromInput')?.addEventListener('change', e => {
    let v = parseInt(e.target.value, 10);
    if (isNaN(v) || v < 1) v = 1;
    if (v > 9999) v = 9999;
    _fromPage = v; e.target.value = v; _rangeChanged(true);
  });
  id('wmFromMinus')?.addEventListener('click', () => {
    if (_fromPage > 1) {
      _fromPage--;
      const el = id('wmFromInput'); if (el) el.value = _fromPage;
      _rangeChanged(true);
    }
  });
  id('wmFromPlus')?.addEventListener('click', () => {
    if (_fromPage < 9999) {
      _fromPage++;
      const el = id('wmFromInput'); if (el) el.value = _fromPage;
      _rangeChanged(true);
    }
  });

  id('wmToInput')?.addEventListener('input', e => {
    const raw = e.target.value;
    _toPage = (raw === '') ? null : Math.max(1, Math.min(9999, parseInt(raw, 10) || 1));
    _rangeChanged();
  });
  id('wmToInput')?.addEventListener('change', e => {
    const raw = e.target.value;
    _toPage = (raw === '' || raw === '∞') ? null : Math.max(1, Math.min(9999, parseInt(raw, 10) || 1));
    e.target.value = _toPage ?? ''; _rangeChanged();
  });
  id('wmToMinus')?.addEventListener('click', () => {
    const cur = _toPage ?? 2;
    if (cur > 1) {
      _toPage = cur - 1;
      const el = id('wmToInput'); if (el) el.value = _toPage;
      _rangeChanged();
    }
  });
  id('wmToPlus')?.addEventListener('click', () => {
    _toPage = (_toPage ?? _fromPage) + 1;
    const el = id('wmToInput'); if (el) el.value = _toPage;
    _rangeChanged();
  });

  id('wmOpacity')?.addEventListener('input', e => {
    if (_kind === 'image') {
      _logoOpacity = e.target.value / 100;
    } else {
      _opacity = e.target.value / 100;
    }
    const val = id('wmOpacityVal');
    if (val) val.textContent = e.target.value + '%';
    _schedulePreview();  // debounced — continuous drag
  });

  id('wmFontSize')?.addEventListener('input', e => {
    _fontSize = parseInt(e.target.value, 10) || 40;
    const val = id('wmFontSizeVal');
    if (val) val.textContent = e.target.value + 'pt';
    _schedulePreview();  // debounced — continuous drag
  });

  id('wmLogoSize')?.addEventListener('input', e => {
    _logoSize = e.target.value / 100;
    const val = id('wmLogoSizeVal');
    if (val) val.textContent = e.target.value + '%';
    _schedulePreview();  // debounced — continuous drag
  });

  id('wmLogoInput')?.addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file) return;
    if (file.type !== 'image/png' && file.type !== 'image/jpeg') {
      showToast(t('wm_toast_invalid_type'));
      return;
    }
    if (file.size > LOGO_MAX_MB * 1024 * 1024) {
      showToast(t('wm_toast_too_large', { max: LOGO_MAX_MB }));
      return;
    }

    const img = new Image();
    const _rawObjectUrl = URL.createObjectURL(file);
    img.onload = async () => {
      if (file.type === 'image/png') {
        // Some PNGs (indexed/palette color, 16-bit depth — common from
        // stock-asset sites) aren't reliably alpha-decoded by pdf-lib's
        // embedPng(), and render as an opaque white block instead of a
        // transparent logo. Re-encoding through canvas normalizes any
        // input into standard 8-bit RGBA, which pdf-lib always handles.
        const canvas = document.createElement('canvas');
        canvas.width  = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0);
        // img (and its blob: URL) has done its job — everything from here
        // draws from the canvas. This URL was never the persistent
        // _logoObjectUrl, so revoke it directly rather than through
        // _clearLogoObjectUrl().
        URL.revokeObjectURL(_rawObjectUrl);

        // De-matte: many exported PNGs bake a white background into the
        // RGB of every semi-transparent (anti-aliased edge) pixel, rather
        // than storing the "true" color under a straight alpha channel.
        // On artwork with lots of soft/thin edges (fine linework, hair,
        // feathers) this shows up as a faint white haze over the whole
        // logo once composited, even though the alpha channel itself
        // decodes fine. Reverse the over-white blend per pixel:
        //   observed = true*a + 255*(1-a)  ⇒  true = (observed - 255*(1-a)) / a
        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const d = imgData.data;
        for (let i = 0; i < d.length; i += 4) {
          const a = d[i + 3] / 255;
          if (a > 0 && a < 1) {
            d[i]     = Math.max(0, Math.min(255, (d[i]     - 255 * (1 - a)) / a));
            d[i + 1] = Math.max(0, Math.min(255, (d[i + 1] - 255 * (1 - a)) / a));
            d[i + 2] = Math.max(0, Math.min(255, (d[i + 2] - 255 * (1 - a)) / a));
          }
        }
        ctx.putImageData(imgData, 0, 0);

        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        _logoBytes = new Uint8Array(await blob.arrayBuffer());
        _logoMime  = 'image/png';

        // Preview from the de-matted canvas, not the raw upload, so the
        // preview matches what actually gets embedded in the PDF.
        const correctedImg = new Image();
        _clearLogoObjectUrl();  // revoke whatever logo (if any) was loaded before this one
        _logoObjectUrl = URL.createObjectURL(blob);
        correctedImg.onload = () => { _logoImg = correctedImg; _render(); };
        correctedImg.src = _logoObjectUrl;
        return;
      }

      _logoBytes = new Uint8Array(await file.arrayBuffer());
      _logoMime  = file.type;
      // ".jpg" that isn't a JPEG inside (a WebP or PNG renamed — the browser
      // types a file by its name and still shows it): pdf-lib reads only real
      // JPEG bytes and stopped with "SOI not found in JPEG" (3 people,
      // 2026-11-17). Such a file is drawn once and saved as a real JPEG.
      if (!(_logoBytes[0] === 0xFF && _logoBytes[1] === 0xD8)) {
        const canvas = document.createElement('canvas');
        canvas.width  = img.naturalWidth;
        canvas.height = img.naturalHeight;
        canvas.getContext('2d').drawImage(img, 0, 0);
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.92));
        canvas.width = 0; canvas.height = 0;
        if (!blob) { showToast(t('wm_toast_invalid_type')); return; }
        _logoBytes = new Uint8Array(await blob.arrayBuffer());
        _logoMime  = 'image/jpeg';
      }
      _logoImg   = img;
      _clearLogoObjectUrl();  // revoke whatever logo (if any) was loaded before this one
      _logoObjectUrl = _rawObjectUrl;  // JPEG path uses the raw upload directly, no de-matte pass
      _render();  // re-render to swap the upload placeholder for the preview thumbnail
    };
    img.src = _rawObjectUrl;
  });

  _bindCopies();
}

// ── Personalized copies ──────────────────────────────────────────

function _names() {
  return _namesText.split(/\r?\n/).map(n => n.trim()).filter(Boolean);
}

function _namesCountText() {
  const n = _names().length;
  return n > RECIPIENT_LIMIT
    ? t('wmc_limit', { n, max: RECIPIENT_LIMIT })
    : tp(n, 'wmc_count_one', 'wmc_count_many', { n });
}

function _copiesSection() {
  return `<div class="wm-copies" id="wmCopiesPanel">
    <label class="wm-copies__toggle">
      <input type="checkbox" id="wmCopies" ${_copies ? 'checked' : ''}>
      <span>${t('wmc_toggle')}</span>
    </label>
    <div id="wmCopiesBody" class="wm-copies__body" ${_copies ? '' : 'hidden'}>
      <input type="file" id="wmRecipientFile" class="sr-only" data-recipient-file accept=".xlsx,.csv,.tsv">
      <label for="wmRecipientFile" class="wm-copies__upload" id="wmUpload">📄 ${t('wmc_upload')}</label>
      <p id="wmImportStatus" class="wm-hint" role="status"></p>
      <div data-import-options hidden class="wm-copies__import">
        <label for="wmRecipientSheet">${t('rc_sheet')}</label>
        <select id="wmRecipientSheet" data-import-sheet></select>
        <label for="wmRecipientStart">${t('rc_first_row')}</label>
        <input id="wmRecipientStart" data-import-start type="number" min="1" value="2">
        <fieldset class="rc-columns">
          <legend>${t('rc_columns')}</legend>
          <div data-import-column></div>
        </fieldset>
        <p data-import-preview class="wm-hint"></p>
        <button type="button" class="wm-copies__btn" data-import-apply disabled>${t('rc_use')}</button>
      </div>
      <p id="wmNamesHint" class="wm-hint">${t('wmc_hint', { token: NAME_TOKEN, max: RECIPIENT_LIMIT })}</p>
      <button type="button" id="wmInsertName" class="wm-copies__btn">${t('wmc_insert', { token: NAME_TOKEN })}</button>
      <label for="wmNames" class="wm-copies__label">${t('wmc_names_label')}</label>
      <textarea id="wmNames" class="wm-copies__names" rows="4" spellcheck="false" aria-describedby="wmNamesHint"
        placeholder="${_escAttr(t('wmc_names_placeholder'))}">${_escAttr(_namesText)}</textarea>
      <p id="wmNamesCount" class="wm-hint" role="status">${_namesCountText()}</p>
    </div>
  </div>`;
}

function _bindCopies() {
  const toggle = id('wmCopies');
  if (!toggle) return;
  const body = id('wmCopiesBody'), names = id('wmNames'), text = id('wmText');
  toggle.addEventListener('change', () => {
    _copies = toggle.checked;
    body.hidden = !_copies;
    if (_copies && !_text.includes(NAME_TOKEN)) {   // a ready template the user can edit
      const suffix = ` — ${NAME_TOKEN}`;
      _text = (_text || t('wm_default_text')).slice(0, 60 - suffix.length) + suffix;
      text.value = _text;
    }
    _schedulePreview();
  });
  id('wmInsertName').addEventListener('click', () => {
    const at = text.selectionStart ?? _text.length, end = text.selectionEnd ?? at;
    const start = Math.min(at, 60 - NAME_TOKEN.length);
    _text = (_text.slice(0, start) + NAME_TOKEN + _text.slice(end)).slice(0, 60);
    text.value = _text;
    text.focus();
    text.setSelectionRange(start + NAME_TOKEN.length, start + NAME_TOKEN.length);
    _schedulePreview();
  });
  names.addEventListener('input', () => {
    _namesText = names.value;
    id('wmNamesCount').textContent = _namesCountText();
    _schedulePreview();
  });
  bindRecipientImport(id('wmCopiesPanel'), names, id('wmImportStatus'));
}

// ── Canvas size helper ─────────────────────────────────────────

function _previewSize(width, height) {
  const scale = Math.min(PREVIEW_W / width, PREVIEW_H / height);
  return [Math.max(1, width * scale), Math.max(1, height * scale)];
}

function _setCanvasSize(canvas, displayW, displayH) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width        = Math.round(displayW * dpr);
  canvas.height       = Math.round(displayH * dpr);
}

// One PDF.js session per file. Render into a detached canvas so changing
// pages or adding another file can't paint stale pixels into the preview.
function _clearPreview() {
  const preview = _preview;
  _preview = null;
  _bgImageData = null;
  preview?.task?.cancel();
  preview?.loading?.destroy().catch(() => {});
}

async function _openPreview(file, preview) {
  try {
    await loadPdfJs();
    const bytes = file._decryptedBuffer ? file._decryptedBuffer.slice(0) : await file.arrayBuffer();
    if (preview !== _preview) return;
    preview.loading = window.pdfjsLib.getDocument({ isEvalSupported: false, disableJavaScript: true, data: new Uint8Array(bytes) });
    preview.doc = await preview.loading.promise;
    if (preview !== _preview) return;
    await _showPreviewPage(_fromPage);
  } catch {
    if (preview !== _preview) return;
    preview.failed = true;
    _updatePreviewChrome();
  }
}

async function _showPreviewPage(number) {
  const preview = _preview;
  if (!preview?.doc) return;
  number = Math.max(1, Math.min(number, preview.doc.numPages));
  if (number === preview.number && (preview.task || _bgImageData)) return;

  const revision = ++preview.revision;
  preview.task?.cancel();
  preview.task = null;
  preview.number = number;
  preview.failed = false;
  _bgImageData = null;
  _updatePreviewChrome();
  _drawPreview();
  const isCurrent = () => preview === _preview && revision === preview.revision;

  try {
    const page = await preview.doc.getPage(number);
    if (!isCurrent()) return;
    const dimensions = page.getViewport({ scale: 1 });
    const canvas = document.createElement('canvas');
    const [width, height] = _previewSize(dimensions.width, dimensions.height);
    _setCanvasSize(canvas, width, height);
    const viewport = page.getViewport({ scale: Math.min(canvas.width / dimensions.width, canvas.height / dimensions.height) });
    const context = canvas.getContext('2d');
    preview.task = page.render({ canvasContext: context, viewport });
    await preview.task.promise;
    if (!isCurrent()) return;
    _pageW = dimensions.width;
    _pageH = dimensions.height;
    _bgImageData = context.getImageData(0, 0, canvas.width, canvas.height);
  } catch {
    if (isCurrent()) preview.failed = true;
  } finally {
    if (isCurrent()) {
      preview.task = null;
      _updatePreviewChrome();
      _drawPreview();
    }
  }
}

function _rangeChanged(followStart = false) {
  if (followStart && _preview?.doc) void _showPreviewPage(_fromPage);
  _updatePreviewChrome();
  _drawPreview();
}

function _pageReceivesWatermark(page) {
  return page >= _fromPage && (_toPage === null || page <= _toPage);
}

function _updatePreviewChrome() {
  if (!id('wmPreviewPage')) return;
  const { doc, name, number, failed } = _preview ?? {};
  const total = doc?.numPages ?? 0;
  const filename = id('wmPreviewFile');
  filename.textContent = name ?? '';
  filename.title = filename.textContent;
  id('wmPreviewPage').textContent = total ? t('rdct_page_of', { cur: number, total }) : t('wm_preview_label');
  id('wmPreviewPrev').disabled = !total || number <= 1;
  id('wmPreviewNext').disabled = !total || number >= total;
  id('wmPreviewZoom').disabled = !_bgImageData;
  id('wmPreviewStatus').textContent = failed ? t('wm_preview_failed')
    : !_bgImageData ? t('rsz_loading')
    : !_pageReceivesWatermark(number) ? t('wm_preview_outside_range') : '';

  const last = total ? Math.min(total, _toPage ?? total) : 0;
  const summary = id('wmApplySummary');
  if (!last) summary.textContent = '';
  else if (last < _fromPage) summary.textContent = t('wm_preview_outside_range');
  else {
    const pages = _fromPage === last ? String(last) : `${_fromPage}–${last}`;
    const count = tp(last - _fromPage + 1, 'page_count_one', 'page_count_many');
    summary.textContent = `${name} · ${t('wm_pagerange_label')} ${pages} · ${count}`;
  }
}

// ── Live canvas preview ────────────────────────────────────────

const COLOR_MAP = {
  gray: 'rgba(128,128,128,',
  red:  'rgba(200,0,0,',
  blue: 'rgba(0,60,200,',
};

// Fake content lines — deterministic widths so preview doesn't jitter on drag
const LINE_WIDTHS = [110, 140, 85, 130, 70, 150, 95, 125, 60, 140, 80, 120, 100, 145, 75, 135, 90, 115];

let _previewTimer = null;
function _schedulePreview() {
  clearTimeout(_previewTimer);
  _previewTimer = setTimeout(_drawPreview, 60);
}

function _drawPreview() {
  const canvas = id('wmPreview');
  if (!canvas) return;

  const dpr      = Math.min(window.devicePixelRatio || 1, 2);
  const [displayW, displayH] = _previewSize(_pageW, _pageH);
  _setCanvasSize(canvas, displayW, displayH);

  const ctx = canvas.getContext('2d');

  if (_bgImageData) {
    // Restore cached page render — putImageData writes to physical pixels
    // and bypasses the current transform, so no scale() needed here.
    ctx.putImageData(_bgImageData, 0, 0);
  } else {
    // Fallback: white page + placeholder content lines
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#e8e8e8';
    let li = 0;
    for (let y = 20; y < displayH - 20; y += 14) {
      ctx.fillRect(16, y, LINE_WIDTHS[li % LINE_WIDTHS.length], 5);
      li++;
    }
    ctx.restore();
  }

  // Watermark layer in logical CSS pixel space
  ctx.save();
  ctx.scale(dpr, dpr);
  _drawWatermarkLayer(ctx, displayW, displayH);
  ctx.restore();
}

// Watermark drawing — uses computeWatermarkLayout() from watermarkLayout.js.
// Positions are returned in PDF coordinate space (y=0 at bottom); we flip
// the y-axis when converting to canvas (y=0 at top):
//   canvasX = x * scaleX
//   canvasY = H - y * scaleY
function _drawWatermarkLayer(ctx, W, H) {
  if (!_bgImageData || !_pageReceivesWatermark(_preview?.number)) return;

  if (_kind === 'image') {
    _drawLogoLayer(ctx, W, H);
    return;
  }

  const text     = (_text || t('wm_default_text')).replaceAll(NAME_TOKEN, (_copies && _names()[0]) || t('wmc_name'));
  const scaleX   = W / _pageW;
  const scaleY   = H / _pageH;
  const colorStr = (COLOR_MAP[_color] || COLOR_MAP.gray) + _opacity + ')';

  const items = computeWatermarkLayout({
    pageWidth:  _pageW,
    pageHeight: _pageH,
    fontSize:   _fontSize,
    position:   _position,
    rotation:   _rotation,
  });

  ctx.save();
  ctx.fillStyle    = colorStr;
  ctx.textAlign    = 'center';

  // Centre/top/bottom: the same lines as the PDF (watermarkWrap.js), each
  // on its own baseline across the turned text
  ctx.font = 'bold 100px sans-serif';
  const measure = str => ctx.measureText(str).width / 100;
  const { maxLineWidth, wrapWatermark, lineBaselines } = globalThis.pdfreeWatermarkWrap;

  for (const { x, y, angle, size } of items) {
    const { lines, size: lineSize } = _position === 'tile'
      ? { lines: [text], size }
      : wrapWatermark(text, measure, size, maxLineWidth(_pageW, _pageH, angle * 180 / Math.PI));
    const baselines = _position === 'tile' ? [-size * 0.35] : lineBaselines(lines.length, lineSize, _position);
    ctx.save();
    ctx.font = `bold ${Math.round(lineSize * scaleX)}px sans-serif`;
    ctx.translate(x * scaleX, H - y * scaleY);
    ctx.rotate(-angle);  // y-axis flip (PDF y-up → canvas y-down) reverses rotation
    lines.forEach((line, i) => ctx.fillText(line, 0, -baselines[i] * scaleY));
    ctx.restore();
  }

  ctx.restore();
}

// Logo preview — mirrors the geometry in js/watermarkImage.js (worker-side,
// PDF-point space) so the preview matches the actual output. Keep the two
// in sync when changing margins/gap factor.
const IMG_TILE_GAP_FACTOR = 1.6;

function _drawLogoLayer(ctx, W, H) {
  if (!_logoImg) return;
  const scaleX = W / _pageW;
  const scaleY = H / _pageH;
  const aspect = _logoImg.naturalHeight / _logoImg.naturalWidth;
  const w = _pageW * _logoSize;
  const h = w * aspect;

  ctx.save();
  ctx.globalAlpha = _logoOpacity;

  const drawAt = (x, y) => {
    // PDF space is y-up from bottom-left; canvas is y-down from top-left.
    ctx.drawImage(_logoImg, x * scaleX, H - (y + h) * scaleY, w * scaleX, h * scaleY);
  };

  if (_position === 'tile') {
    const gapX = w * IMG_TILE_GAP_FACTOR;
    const gapY = h * IMG_TILE_GAP_FACTOR;
    const cols = Math.ceil(_pageW / gapX) + 2;
    const rows = Math.ceil(_pageH / gapY) + 2;
    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        drawAt(col * gapX + (row % 2) * (gapX / 2), row * gapY);
      }
    }
  } else {
    const x = (_pageW - w) / 2;
    const y = _position === 'top'    ? _pageH - h - 40
            : _position === 'bottom' ? 40
            :                          (_pageH - h) / 2;
    drawAt(x, y);
  }

  ctx.restore();
}

// ── Helpers ────────────────────────────────────────────────────

// Attribute-safe escaping — pure string, no DOM dependency.
function _escAttr(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
