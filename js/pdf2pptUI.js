// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors

import { id } from './utils.js';
import { loadPdfJs } from './pdf2jpgUI.js';
import { getDocumentFromFile } from './pdfRange.js';
import { preprocessPdfBuffer } from './decryptPdf.js';
import { chipGroup, group } from './uiComponents.js';
import { t, tp } from './i18n.js';
import { getLang } from './config.js';

// ── Constants ─────────────────────────────────────────────────────────────────
// JPEG compression ratio at quality 0.85 over typical PDF content — same
// estimate pdf2wordUI.js uses for its image mode.
const JPEG_RATIO = 12;
const WARN_MB    = 80;
const DANGER_MB  = 200;

// ── State ─────────────────────────────────────────────────────────────────────
let _file      = null;
let _mode      = 'text';   // editable text by default (owner, 2026-10-16): same speed, smaller files
let _dpi       = 150;
let _pageCount = 0;
let _vpW       = 0;
let _vpH       = 0;
let _loading   = false;

export function getPdf2PptParams() {
  return { mode: _mode, dpi: _dpi, pageCount: _pageCount, loading: _loading };
}

// ── Public API ────────────────────────────────────────────────────────────────

export async function initPdf2PptOptions(file) {
  const el = id('pdf2pptOptions');
  if (!el) return;

  _file    = file;
  _loading = true;
  el.innerHTML    = `<div class="compress-scan">${t('val_analysing_pdf')}</div>`;
  el.style.display = '';

  try {
    await loadPdfJs();
    // a file the add-time check found not encrypted is read in pieces
    // (pdfRange.js; this panel reads the page count and a page or two);
    // anything else whole, as before — see pdf2jpgUI.js
    await file._encryptionCheck?.catch(() => {});
    const inPieces = !file._decryptedBuffer && file._pdfMeta?.mayBeEncrypted === false;
    const opts = { isEvalSupported: false, useSystemFonts: false, verbosity: 0, disableJavaScript: true };
    const rawBuf = inPieces ? null : file._decryptedBuffer
      ? file._decryptedBuffer.slice(0)
      : await preprocessPdfBuffer(await file.arrayBuffer());
    const doc = await (inPieces
      ? getDocumentFromFile(file, opts)
      : window.pdfjsLib.getDocument({ ...opts, data: new Uint8Array(rawBuf) })).promise;

    _pageCount = doc.numPages;

    const firstPage = await doc.getPage(1);
    const vp        = firstPage.getViewport({ scale: 1 });
    _vpW = vp.width;
    _vpH = vp.height;
    firstPage.cleanup?.();

    _loading = false;
    _render(file);
  } catch (err) {
    _loading = false;
    el.innerHTML = `
      <div class="compress-scan compress-scan--found" role="alert">
        ${t('p2w_cannot_read', { msg: _esc(err.message) })}
      </div>`;
  }
}

export function hidePdf2PptOptions() {
  const el = id('pdf2pptOptions');
  if (el) { el.style.display = 'none'; el.innerHTML = ''; }
  _file = null; _mode = 'text'; _dpi = 150; _pageCount = 0; _vpW = 0; _vpH = 0; _loading = false;
}

// ── Size estimation ───────────────────────────────────────────────────────────
function _estimateMB(dpi) {
  if (!_vpW || !_vpH) return null;
  const scale = dpi / 72;
  const w     = _vpW * scale;
  const h     = _vpH * scale;
  return (w * h * 3 / JPEG_RATIO / 1024 / 1024) * _pageCount;
}

// ── Render ────────────────────────────────────────────────────────────────────

function _render(file) {
  const el = id('pdf2pptOptions');
  if (!el) return;

  const name = file.name.length > 35 ? file.name.slice(0, 32) + '…' : file.name;

  el.innerHTML = `
    <div class="compress-info">
      <span class="compress-info__name" title="${_esc(file.name)}">${_esc(name)}</span>
      <span class="compress-info__dot">·</span>
      <span class="compress-info__meta">${tp(_pageCount, 'split_info_page', 'split_info_pages', { n: _pageCount })} → ${tp(_pageCount, 'p2p_slide_one', 'p2p_slide_many', { n: _pageCount })}</span>
    </div>

    ${group(t('p2p_output_mode'), chipGroup('p2pMode', [
      { value: 'text',  label: t('p2p_mode_text') },
      { value: 'image', label: t('p2p_mode_image') },
    ], _mode, t('p2p_conversion_mode_aria')))}

    ${group(t('p2p_quality_label'), `
      <div class="j2p-chips" role="group" aria-label="${t('p2p_quality_aria')}">
        ${_dpiChip('72',  t('p2w_dpi_compact'),  '72',  _dpi)}
        ${_dpiChip('150', t('p2w_dpi_balanced'), '150', _dpi, true)}
        ${_dpiChip('300', t('p2w_dpi_high'),     '300', _dpi)}
      </div>
    `)}
    <div id="p2pSizeHint" style="margin-top:8px">${_sizeHintHTML(_dpi)}</div>

    <div id="p2pModeHint" class="compress-scan compress-scan--ok" role="status" aria-live="polite" style="margin-top:8px">
      ${_modeHintText()}
    </div>
    ${el.dataset.worksheet ? `<button id="p2pWorksheet" class="j2p-chip p2p-worksheet-launch" type="button">${t('p2p_worksheet')}</button>` : ''}
  `;

  const worksheet = id('p2pWorksheet');
  if (worksheet) worksheet.onclick = () => _openWorksheet(file, el.dataset.worksheet);

  el.removeEventListener('change', _onChange);
  el.addEventListener('change', _onChange);
}

function _openWorksheet(file, url) {
  if (_file !== file) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'p2p-worksheet-dialog';
  dialog.setAttribute('aria-labelledby', 'p2pWorksheetTitle');
  const header = document.createElement('header');
  const title = document.createElement('h2');
  title.id = 'p2pWorksheetTitle';
  title.textContent = t('p2p_worksheet');
  const close = document.createElement('button');
  close.type = 'button';
  close.autofocus = true;
  close.className = 'j2p-chip';
  close.textContent = t('scan_cam_close');
  close.onclick = () => dialog.close();
  const frame = document.createElement('iframe');
  frame.title = t('p2p_worksheet');
  frame.onload = () => {
    frame.onload = null;
    frame.contentWindow?.postMessage({
      type: 'pdfree-worksheet-file', file, decryptedBuffer: file._decryptedBuffer,
    }, location.origin);
  };
  frame.src = `${url}?embedded=1&lang=${encodeURIComponent(getLang())}`;
  header.append(title, close);
  dialog.append(header, frame);
  id('pdf2pptOptions').append(dialog);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.showModal();
}

// Unlike pdf2word's own image/text toggle (js/pdf2wordUI.js), the DPI/
// quality picker here stays visible in BOTH modes, not hidden in text mode:
// "Editable text" lays its text boxes over a picture of the page drawn
// without its text (js/pdf2pptLayered.js), so image quality still matters in
// text mode too. Don't "fix" this to match pdf2word's pattern.
function _modeHintText() {
  return _mode === 'text' ? t('p2p_mode_text_hint') : t('p2p_mode_hint');
}

function _dpiChip(value, label, display, current, recommended = false) {
  const active  = current === parseInt(value) ? ' j2p-chip--active' : '';
  const checked = current === parseInt(value) ? ' checked' : '';
  const badge   = recommended
    ? ' <span style="font-size:10px;opacity:.7;font-weight:600">★</span>'
    : '';
  return `<label class="j2p-chip${active}" data-value="${value}" data-name="p2pDpi">
    <input type="radio" name="p2pDpi" value="${value}"${checked}>
    ${label}${badge} <span style="opacity:.55;font-size:11px">${display} dpi</span>
  </label>`;
}

function _sizeHintHTML(dpi) {
  const mb = _estimateMB(dpi);
  if (!mb) return '';

  const mbStr = mb < 1 ? '<1' : Math.round(mb);
  const isSafari = /^((?!chrome|android).)*safari/i.test(navigator.userAgent);

  if (mb >= DANGER_MB) {
    return `<div class="compress-scan compress-scan--found" style="margin:0" role="alert">
      ${t('p2p_size_danger', { mb: mbStr })}
      ${isSafari ? t('p2w_safari_note') : ''}
    </div>`;
  }
  if (mb >= WARN_MB) {
    return `<div class="compress-scan" style="margin:0;background:rgba(200,130,0,.08);border:1px solid rgba(200,130,0,.3);border-radius:8px;padding:10px 12px;font-size:13px;color:var(--text2)">
      ${t('p2p_size_warn', { mb: mbStr, safari: isSafari ? t('p2w_size_warn_safari') : '' })}
    </div>`;
  }
  return `<div style="font-size:12px;color:var(--text3);padding:4px 0">${t('p2p_size_normal', { mb: mbStr })}</div>`;
}

// ── Events ────────────────────────────────────────────────────────────────────

function _onChange(e) {
  if (e.target.name === 'p2pDpi') {
    _dpi = parseInt(e.target.value);
    document.querySelectorAll('[data-name="p2pDpi"]').forEach(el => {
      el.classList.toggle('j2p-chip--active', el.dataset.value === String(_dpi));
    });
    const sizeHint = id('p2pSizeHint');
    if (sizeHint) sizeHint.innerHTML = _sizeHintHTML(_dpi);
  } else if (e.target.name === 'p2pMode') {
    _mode = e.target.value;
    document.querySelectorAll('[data-name="p2pMode"]').forEach(el => {
      el.classList.toggle('j2p-chip--active', el.dataset.value === _mode);
    });
    const hint = id('p2pModeHint');
    if (hint) hint.textContent = _modeHintText();
  }
}

function _esc(str) {
  const d = document.createElement('div'); d.textContent = str; return d.innerHTML.replace(/"/g, '&quot;');
}
