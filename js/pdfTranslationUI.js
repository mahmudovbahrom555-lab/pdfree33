// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 PDFree Contributors

import { readTranslationPages, translatePage, translationAsText } from './pdfTranslationCore.js';
import { detectDocumentLanguage, scriptLanguage } from './pdfTranslationLanguage.js';
import { restoreHandoff } from './handoff.js';
import { trackToolOpen, trackToolStart, trackToolSuccess, trackToolError, trackToolNotice } from './analytics.js';

// Counted (2026-12-22): whether the browser has a translator, whether the chosen
// pair is ready / needs a model download / isn't offered (China: Google's model
// download may not reach it — the hypothesis this answers), and how runs end.
// Language codes only; never the file's text or name.
const TOOL = 'translatePdf';
const _noticed = new Set();
function countNotice(name) {
  if (_noticed.has(name)) return;
  _noticed.add(name);
  trackToolNotice(TOOL, name);
}

const locale = document.documentElement.lang;
const chinese = locale.startsWith('zh');
const strings = chinese ? {
  unsupported: '当前浏览器不提供本地翻译。请尝试电脑版 Chrome 或 Microsoft Edge。',
  auto: '自动检测',
  detecting: '正在检测原文语言…',
  detected: language => `检测到原文语言为${language}。`,
  detectedScript: language => `根据文字判断原文语言为${language}，如不对请更改。`,
  chooseSource: '无法确定原文语言。请选择原文语言后继续。',
  check: '正在检查所选语言…',
  pairError: '暂时无法检查所选语言。请重新选择语言后再试。',
  same: '请选择两种不同的语言。',
  unavailable: '此设备目前无法翻译这两种语言。请选择其他语言。',
  downloadable: '首次翻译时，浏览器可能需要下载语言模型。',
  downloading: value => '正在准备语言模型' + (value == null ? '…' : `（${value}%）`),
  reading: '正在读取 PDF 文本…',
  ocr: '正在准备扫描页文字识别…',
  ocrDownload: size => `正在准备文字识别，已下载 ${size} MB…`,
  ocrPage: page => `正在识别第 ${page} 页的文字…`,
  fileError: '请选择一个 PDF 文件。',
  readError: '无法读取此 PDF。请尝试另一个文件。',
  locked: '此 PDF 需要密码或限制复制文本。请使用有权解锁或复制的副本。',
  noText: '此 PDF 中没有可提取的文本。可先识别扫描件中的文字。',
  missing: '本页没有可提取的文本。',
  partial: count => `${count} 页没有可提取的文本，已在结果中标明。`,
  progress: (page, count) => `正在翻译第 ${page} / ${count} 页…`,
  page: (page, count) => `第 ${page} / ${count} 页`,
  prepareError: '无法准备语言模型。请检查网络连接后重试。',
  failed: '翻译未完成。请重试，已译完的页面会保留。',
  pending: '本页尚未翻译。',
  cancelled: '已取消。',
  done: '翻译完成。',
  copied: '已复制译文。',
  copyError: '无法复制。请使用「下载 TXT」。',
  pdfPreparing: '正在准备保留原版式的 PDF…',
  pdfProgress: (page, count) => `正在处理 PDF 第 ${page} / ${count} 页…`,
  pdfSaving: '正在保存 PDF…',
  pdfDone: 'PDF 已生成。',
  pdfScan: '扫描页的文字在图片内。识别结果可下载为 TXT。',
  pdfRtl: '阿拉伯文、希伯来文等从右到左的文字暂时无法生成 PDF，请下载 TXT。',
  pdfError: page => page
    ? `第 ${page} 页无法保留原版式。可下载 TXT 译文。`
    : '此文件无法保留原版式。可下载 TXT 译文。',
} : {
  unsupported: 'On-device translation is unavailable in this browser. Try desktop Chrome or Microsoft Edge.',
  auto: 'Detect automatically',
  detecting: 'Detecting the source language…',
  detected: language => `Detected source language: ${language}.`,
  detectedScript: language => `Source language from the alphabet: ${language} — change it if that's wrong.`,
  chooseSource: 'Could not identify the source language. Choose it manually to continue.',
  check: 'Checking the selected languages…',
  pairError: 'Could not check these languages. Select them again to retry.',
  same: 'Choose two different languages.',
  unavailable: 'This language pair is unavailable on this device. Choose different languages.',
  downloadable: 'Your browser may download a language model the first time you translate.',
  downloading: value => 'Preparing the language model' + (value == null ? '…' : ` (${value}%)`),
  reading: 'Reading the PDF text…',
  ocr: 'Preparing text recognition for scanned pages…',
  ocrDownload: size => `Preparing text recognition, ${size} MB downloaded…`,
  ocrPage: page => `Recognizing text on page ${page}…`,
  fileError: 'Choose one PDF file.',
  readError: 'This PDF could not be read. Try another file.',
  locked: 'This PDF requires a password or restricts copying. Use a copy that you are allowed to unlock or copy.',
  noText: 'This PDF has no extractable text. You can run text recognition on the scan first.',
  missing: 'No extractable text on this page.',
  partial: count => count === 1
    ? 'One page has no extractable text and is marked in the result.'
    : `${count} pages have no extractable text and are marked in the result.`,
  progress: (page, count) => `Translating page ${page} of ${count}…`,
  page: (page, count) => `Page ${page} of ${count}`,
  prepareError: 'Could not prepare the language model. Check your connection and try again.',
  failed: 'Translation did not finish. Try again to continue from the last completed page.',
  pending: 'This page has not been translated yet.',
  cancelled: 'Cancelled.',
  done: 'Translation complete.',
  copied: 'Translation copied.',
  copyError: 'Could not copy the translation. Use Download TXT.',
  pdfPreparing: 'Preparing a PDF with the original layout…',
  pdfProgress: (page, count) => `Preparing PDF page ${page} of ${count}…`,
  pdfSaving: 'Saving the PDF…',
  pdfDone: 'PDF is ready.',
  pdfScan: 'Text on scanned pages is part of the image. You can download the recognized translation as TXT.',
  pdfRtl: 'A translated PDF in a right-to-left language (Arabic, Hebrew, Persian, Urdu) isn\'t available yet. Download the translation as TXT.',
  pdfError: page => page
    ? `The translation could not preserve the layout on page ${page}. You can download the translation as TXT.`
    : 'This file’s layout could not be preserved. You can download the translation as TXT.',
};

const languages = ['ar', 'zh', 'zh-Hant', 'en', 'fr', 'de', 'hi', 'id', 'it', 'ja', 'ko',
  'nl', 'pl', 'pt', 'ru', 'es', 'tr', 'uk', 'vi'];
const DisplayNames = globalThis.Intl.DisplayNames;
const languageNames = DisplayNames ? new DisplayNames([locale], { type: 'language' }) : null;
const languageOptions = languages.map(code => [languageNames?.of(code) || code, code])
  .sort(([left], [right]) => left.localeCompare(right, locale));
const byId = id => document.getElementById(id);
const picker = byId('pdfTranslationFile');
const source = byId('pdfTranslationSource');
const target = byId('pdfTranslationTarget');
const translate = byId('mergeBtn');
const cancel = byId('cancelBtn');
const pairStatus = byId('pdfTranslationPair');
const runStatus = byId('pdfTranslationStatus');
const progress = byId('pdfTranslationProgress');
const ocrLink = byId('pdfTranslationOcr');
const result = byId('successCard');
const pageLabel = byId('pdfTranslationPage');
const pageText = byId('pdfTranslationText');
const previous = byId('pdfTranslationPrevious');
const next = byId('pdfTranslationNext');
const original = byId('pdfTranslationOriginal');
const translated = byId('pdfTranslationTranslated');
const download = byId('pdfTranslationDownload');
const downloadPdf = byId('pdfTranslationDownloadPdf');
const cancelPdf = byId('pdfTranslationCancelPdf');
const pdfNote = byId('pdfTranslationPdfNote');
const copy = byId('pdfTranslationCopy');

const translator = globalThis.Translator;
const canTranslate = typeof translator?.availability === 'function'
  && typeof translator?.create === 'function';
const languageDetector = globalThis.LanguageDetector;
const canDetect = canTranslate && typeof languageDetector?.create === 'function';
trackToolOpen(TOOL);
if (!canTranslate) countNotice('no_translator');
let detectorSession;
let detection;
let sourceLanguage = '';
let byScript = false;      // the source language was named from the alphabet (scriptLanguage)
let pdfRefused = false;    // the translated PDF couldn't keep the layout: TXT becomes the main button
let pairAvailable = false;
let pairCheck = 0;
let readJob;
let translationJob;
let layoutJob;
let selectedPdf;
let containsScans = false;
let pages = [];
let translations = [];
let completed = false;
let currentPage = 0;
let viewOriginal = false;

function updateControls() {
  translate.disabled = !pairAvailable || !pages.some(blocks => blocks.length) || !!translationJob || completed;
  cancel.hidden = !readJob && !translationJob;
  cancelPdf.hidden = !layoutJob;
  copy.disabled = download.disabled = !completed;
  // the PDF writer can't join right-to-left letters yet (pdfTranslationExport refuses
  // them): said before the click, not as "the layout couldn't be kept" after it (2026-12-22)
  const rtlTarget = /^(ar|fa|ur|he|iw|ps|sd|yi|dv|ug|ckb)(-|$)/.test(target.value);
  downloadPdf.disabled = !completed || containsScans || rtlTarget || !!layoutJob;
  if (completed && rtlTarget) pdfNote.textContent = strings.pdfRtl;
  // people come for the document: a translated PDF is the main button, TXT the
  // second — TXT leads only where a PDF can't be made (owner, 2026-12-22)
  const pdfFirst = !containsScans && !pdfRefused && !rtlTarget;
  downloadPdf.classList.toggle('translation-primary', pdfFirst);
  download.classList.toggle('translation-primary', !pdfFirst);
}

function setProgress(value) {
  progress.hidden = value === null;
  if (Number.isFinite(value)) progress.value = value;
  else progress.removeAttribute('value');
}

function resetTranslation() {
  translationJob?.abort();
  translationJob = null;
  layoutJob?.abort();
  layoutJob = null;
  pdfNote.textContent = '';
  translations = [];
  currentPage = 0;
  viewOriginal = false;
  completed = false;
  result.hidden = true;
}

function getDetector() {
  // Start preparing the model during the file-picker click. A browser can
  // require a fresh user gesture before downloading the detection model.
  detectorSession ??= languageDetector.create().catch(() => {
    detectorSession = null;
    return null;
  });
  return detectorSession;
}

function languageNotice(language, message = '') {
  const detected = source.value === 'auto' && language
    ? (byScript ? strings.detectedScript : strings.detected)(languageNames?.of(language) || language) : '';
  return [detected, message].filter(Boolean).join(' ');
}

async function checkPair() {
  const revision = ++pairCheck;
  pairAvailable = false;
  updateControls();
  if (!canTranslate) {
    pairStatus.textContent = strings.unsupported;
    return;
  }
  let checkedSource = source.value;
  if (checkedSource === 'auto') {
    pairStatus.textContent = '';
    if (!pages.some(blocks => blocks.length)) return;
    pairStatus.textContent = strings.detecting;
    detection ??= detectDocumentLanguage(pages, getDetector).catch(() => '').then(language => {
      if (language) return language;
      const guess = scriptLanguage(pages);
      if (guess) { byScript = true; countNotice('detect_script_fallback'); }
      return guess;
    });
    checkedSource = await detection;
    if (revision !== pairCheck) return;
    if (!checkedSource) {
      countNotice('detect_failed');
      pairStatus.textContent = strings.chooseSource;
      return;
    }
  }

  sourceLanguage = checkedSource;
  if (checkedSource === target.value) {
    pairStatus.textContent = languageNotice(checkedSource, strings.same);
    return;
  }

  pairStatus.textContent = languageNotice(checkedSource, strings.check);
  try {
    const available = await translator.availability({ sourceLanguage: checkedSource, targetLanguage: target.value });
    if (revision !== pairCheck) return;
    pairAvailable = ['available', 'downloadable', 'downloading'].includes(available);
    countNotice(`pair_${available}_${checkedSource}-${target.value}`);
    const notice = available === 'available' ? '' : pairAvailable ? strings.downloadable : strings.unavailable;
    pairStatus.textContent = languageNotice(checkedSource, notice);
  } catch {
    if (revision !== pairCheck) return;
    countNotice('pair_error');
    pairStatus.textContent = languageNotice(checkedSource, strings.pairError);
  }
  updateControls();
}

async function selectFile(file) {
  readJob?.abort();
  readJob = null;
  resetTranslation();
  pages = [];
  selectedPdf = null;
  containsScans = false;
  detection = null;
  byScript = false;
  pdfRefused = false;
  ocrLink.hidden = true;
  setProgress(null);
  runStatus.textContent = '';
  checkPair();

  if (!file || !canTranslate) return;
  if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') {
    runStatus.textContent = strings.fileError;
    return;
  }

  selectedPdf = file;
  const job = new AbortController();
  readJob = job;
  runStatus.textContent = strings.reading;
  setProgress(undefined);
  updateControls();

  try {
    const extracted = await readTranslationPages(file, {
      signal: job.signal,
      onProgress: value => {
        if (readJob !== job) return;
        setProgress(Math.max(0, (value - 10) * 2.5));
        runStatus.textContent = strings.reading;
      },
      onOcr: (page, loaded) => {
        if (readJob !== job) return;
        runStatus.textContent = page ? strings.ocrPage(page)
          : loaded ? strings.ocrDownload(loaded) : strings.ocr;
      },
    });
    if (readJob !== job) return;
    pages = extracted.pages;
    containsScans = extracted.scannedPages.length > 0;
    const missing = pages.filter(blocks => !blocks.length).length;
    ocrLink.hidden = !missing;
    runStatus.textContent = missing === pages.length ? strings.noText
      : missing ? strings.partial(missing) : '';
    checkPair();
  } catch (error) {
    if (readJob !== job) return;
    runStatus.textContent = ['PasswordException', 'NotAllowedError'].includes(error.name)
      ? strings.locked : strings.readError;
  } finally {
    if (readJob === job) {
      readJob = null;
      setProgress(null);
      updateControls();
    }
  }
}

function renderPage() {
  if (result.hidden) return;
  pageLabel.textContent = strings.page(currentPage + 1, pages.length);
  previous.disabled = currentPage === 0;
  next.disabled = currentPage === pages.length - 1;
  original.setAttribute('aria-pressed', String(viewOriginal));
  translated.setAttribute('aria-pressed', String(!viewOriginal));
  pageText.lang = viewOriginal ? sourceLanguage : target.value;
  pageText.replaceChildren();
  const blocks = viewOriginal ? pages[currentPage] : translations[currentPage];
  if (!pages[currentPage].length || !blocks) {
    pageText.textContent = pages[currentPage].length ? strings.pending : strings.missing;
    return;
  }
  for (const block of blocks) {
    if (block.type === 'table') {
      const table = document.createElement('table');
      for (const row of block.rows) {
        const line = table.insertRow();
        for (const entry of row) {
          const cell = line.insertCell();
          cell.textContent = entry.text;
          cell.colSpan = entry.span || 1;
        }
      }
      pageText.append(table);
      continue;
    }
    const paragraph = document.createElement(block.type === 'heading' ? 'h3' : 'p');
    paragraph.dir = 'auto';
    paragraph.textContent = block.type === 'list-item' && block.ordinal !== 'number' ? '• ' + block.text : block.text;
    pageText.append(paragraph);
  }
}

async function startTranslation() {
  if (translate.disabled) return;
  const job = new AbortController();
  translationJob = job;
  updateControls();
  runStatus.textContent = strings.downloading(null);
  setProgress(undefined);
  let session, downloaded = false;
  trackToolStart(TOOL, selectedPdf?.size || 0);

  try {
    // Keep this call inside the original click. A cold model can require user activation.
    session = await translator.create({
      sourceLanguage,
      targetLanguage: target.value,
      signal: job.signal,
      monitor(monitor) {
        monitor.addEventListener('downloadprogress', event => {
          if (!downloaded) { downloaded = true; countNotice('model_download_started'); }
          if (translationJob !== job || !Number.isFinite(event.loaded)) return;
          const value = Math.max(0, Math.min(100, Math.round(event.loaded * 100)));
          setProgress(value);
          runStatus.textContent = strings.downloading(value);
        });
      },
    });
    if (translationJob !== job) return;
    if (downloaded) countNotice('model_ready');
    pairStatus.textContent = languageNotice(sourceLanguage);
    for (let page = 0; page < pages.length; page++) {
      if (translationJob !== job) return;
      if (translations[page]) continue;
      setProgress((page / pages.length) * 100);
      runStatus.textContent = strings.progress(page + 1, pages.length);
      const blocks = await translatePage(pages[page], session, job.signal);
      if (translationJob !== job) return;
      translations[page] = blocks;
      result.hidden = false;
      if (page === currentPage || page === 0) renderPage();
    }
    completed = true;
    pdfNote.textContent = containsScans ? strings.pdfScan : '';
    const missing = pages.filter(blocks => !blocks.length).length;
    runStatus.textContent = missing ? strings.partial(missing) : strings.done;
    trackToolSuccess(TOOL, { inputSize: selectedPdf?.size || 0, mode: `${sourceLanguage}-${target.value}${containsScans ? ';ocr' : ''}${missing ? ';partial' : ''}`, pages: pages.length });
  } catch {
    if (translationJob === job) {
      runStatus.textContent = session ? strings.failed : strings.prepareError;
      trackToolError(TOOL, session ? 'translate_failed' : (downloaded ? 'model_download_failed' : 'model_prepare_failed'));
    }
  } finally {
    if (session && !job.signal.aborted) session.destroy();
    if (translationJob === job) {
      translationJob = null;
      setProgress(null);
      updateControls();
    }
  }
}

function cancelCurrent() {
  if (readJob) picker.value = '';
  readJob?.abort();
  readJob = null;
  translationJob?.abort();
  translationJob = null;
  if (layoutJob) {
    layoutJob.abort();
    layoutJob = null;
    pdfNote.textContent = strings.cancelled;
  } else {
    runStatus.textContent = strings.cancelled;
  }
  setProgress(null);
  updateControls();
}

for (const select of [source, target]) {
  for (const [name, code] of languageOptions) {
    const option = document.createElement('option');
    option.value = code;
    option.textContent = name;
    select.append(option);
  }
  select.disabled = !canTranslate;
  select.addEventListener('change', () => {
    if (select === source && source.value === 'auto' && pages.length && !detectorSession) {
      detection = null;
      getDetector();
    }
    resetTranslation();
    if (!readJob) {
      runStatus.textContent = pages.length && !pages.some(blocks => blocks.length) ? strings.noText : '';
      setProgress(null);
    }
    checkPair();
  });
}
if (canDetect) {
  const automatic = document.createElement('option');
  automatic.value = 'auto';
  automatic.textContent = strings.auto;
  source.prepend(automatic);
}
source.value = canDetect ? 'auto' : 'en';
target.value = chinese ? 'zh' : 'es';
picker.disabled = !canTranslate;
picker.addEventListener('click', () => {
  if (source.value === 'auto') getDetector();
});
picker.addEventListener('change', () => selectFile(picker.files[0]));
window.addEventListener('pagehide', event => {
  if (!event.persisted) detectorSession?.then(detector => detector?.destroy());
});
translate.addEventListener('click', startTranslation);
cancel.addEventListener('click', cancelCurrent);
cancelPdf.addEventListener('click', cancelCurrent);
previous.addEventListener('click', () => { currentPage--; renderPage(); });
next.addEventListener('click', () => { currentPage++; renderPage(); });
original.addEventListener('click', () => { viewOriginal = true; renderPage(); });
translated.addEventListener('click', () => { viewOriginal = false; renderPage(); });
copy.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(translationAsText(translations, strings.page, strings.missing));
    runStatus.textContent = strings.copied;
  } catch {
    runStatus.textContent = strings.copyError;
  }
});
function downloadTranslation(blob, extension) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = selectedPdf.name.replace(/\.pdf$/i, '') + '-' + target.value + '.' + extension;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

download.addEventListener('click', () => {
  const text = translationAsText(translations, strings.page, strings.missing);
  downloadTranslation(new Blob([text], { type: 'text/plain;charset=utf-8' }), 'txt');
});

downloadPdf.addEventListener('click', async () => {
  if (downloadPdf.disabled) return;
  const job = new AbortController();
  layoutJob = job;
  updateControls();
  pdfNote.textContent = strings.pdfPreparing;
  let session;
  try {
    session = await translator.create({ sourceLanguage, targetLanguage: target.value, signal: job.signal });
    job.signal.throwIfAborted();
    const { exportTranslatedLayout } = await import('./pdfTranslationExport.js');
    job.signal.throwIfAborted();
    const pdf = await exportTranslatedLayout(selectedPdf, session, {
      signal: job.signal,
      onProgress: (page, count) => {
        if (layoutJob === job) pdfNote.textContent = page ? strings.pdfProgress(page, count) : strings.pdfSaving;
      },
    });
    if (layoutJob !== job) return;
    downloadTranslation(pdf, 'pdf');
    pdfNote.textContent = strings.pdfDone;
    countNotice('pdf_exported');
  } catch (error) {
    if (layoutJob === job) {
      pdfNote.textContent = strings.pdfError(error.page);
      pdfRefused = true;
      countNotice('pdf_export_refused');
      // why, as a code (a line too long, a character no font has…) — the
      // owner's Chinese worksheet was refused twice before anyone saw the cause
      countNotice(`pdf_export_refused_${error.reason || 'other'}`);
    }
  } finally {
    if (session && !job.signal.aborted) session.destroy();
    if (layoutJob === job) {
      layoutJob = null;
      updateControls();
    }
  }
});

checkPair();

if (canTranslate && globalThis.indexedDB) {
  restoreHandoff().then(entry => {
    if (!entry || picker.files.length || selectedPdf || entry.blob.type !== 'application/pdf') return;
    const file = new File([entry.blob], entry.filename, { type: entry.blob.type });
    if (globalThis.DataTransfer) {
      const input = new globalThis.DataTransfer();
      input.items.add(file);
      picker.files = input.files;
    }
    selectFile(file);
  }).catch(() => {});
}
