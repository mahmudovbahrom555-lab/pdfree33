// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// Excel → PDF options: paper, orientation, size. The defaults turn a file into
// a PDF with one press: A4 (Letter where the browser's region uses it), the
// orientation chosen per sheet (js/excel2pdfCore.js planPages), every column
// fitted to the page width.
import { id, esc } from './utils.js';
import { t } from './i18n.js';

// the US and Canada print on Letter (as Excel's own default there)
const LETTER = /-(US|CA|MX|PH)$/i;

export function initExcel2PdfOptions(files) {
  const panel = id('excel2pdfOptions');
  if (!panel) return;
  if (!files.length) { hideExcel2PdfOptions(); return; }
  if (!panel.firstElementChild) {
    const letter = LETTER.test(navigator.language || '');
    panel.innerHTML = `
      <fieldset id="excel2pdfSettings" class="image-convert-settings">
        <div class="image-convert-field">
          <label for="excel2pdfPaper">${esc(t('x2p_paper'))}</label>
          <select id="excel2pdfPaper">
            <option value="a4"${letter ? '' : ' selected'}>A4</option>
            <option value="letter"${letter ? ' selected' : ''}>Letter</option>
          </select>
        </div>
        <div class="image-convert-field">
          <label for="excel2pdfOrientation">${esc(t('x2p_orient'))}</label>
          <select id="excel2pdfOrientation">
            <option value="auto">${esc(t('x2p_auto'))}</option>
            <option value="portrait">${esc(t('x2p_portrait'))}</option>
            <option value="landscape">${esc(t('x2p_landscape'))}</option>
          </select>
        </div>
        <div class="image-convert-field">
          <label for="excel2pdfFit">${esc(t('x2p_fit'))}</label>
          <select id="excel2pdfFit">
            <option value="width">${esc(t('x2p_fit_width'))}</option>
            <option value="actual">${esc(t('x2p_actual'))}</option>
          </select>
        </div>
      </fieldset>`;
  }
  panel.style.display = 'block';
}

export function hideExcel2PdfOptions() {
  const panel = id('excel2pdfOptions');
  if (!panel) return;
  panel.style.display = 'none';
  panel.replaceChildren();
}

export function getExcel2PdfParams() {
  return {
    paper: id('excel2pdfPaper')?.value || 'a4',
    orientation: id('excel2pdfOrientation')?.value || 'auto',
    fit: id('excel2pdfFit')?.value || 'width',
  };
}
