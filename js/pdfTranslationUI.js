// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 PDFree Contributors

import { readTranslationPages, translatePage, translationAsText } from './pdfTranslationCore.js';

const locale = document.documentElement.lang;
const chinese = locale.startsWith('zh');
const strings = chinese ? {
  unsupported: '当前浏览器不提供本地翻译。请尝试电脑版 Chrome 或 Microsoft Edge。',
  check: '正在检查所选语言…',
  pairError: '暂时无法检查所选语言。请重新选择语言后再试。',
  same: '请选择两种不同的语言。',
  unavailable: '此设备目前无法翻译这两种语言。请选择其他语言。',
  downloadable: '首次翻译时，浏览器可能需要下载语言模型。',
  downloading: value => '正在准备语言模型' + (value == null ? '…' : `（${value}%）`),
  reading: '正在读取 PDF 文本…',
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
} : {
  unsupported: 'On-device translation is unavailable in this browser. Try desktop Chrome or Microsoft Edge.',
  check: 'Checking the selected languages…',
  pairError: 'Could not check these languages. Select them again to retry.',
  same: 'Choose two different languages.',
  unavailable: 'This language pair is unavailable on this device. Choose different languages.',
  downloadable: 'Your browser may download a language model the first time you translate.',
  downloading: value => 'Preparing the language model' + (value == null ? '…' : ` (${value}%)`),
  reading: 'Reading the PDF text…',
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
const copy = byId('pdfTranslationCopy');

const translator = globalThis.Translator;
const canTranslate = typeof translator?.availability === 'function'
  && typeof translator?.create === 'function';
let pairAvailable = false;
let pairCheck = 0;
let readJob;
let translationJob;
let fileName;
let pages = [];
let translations = [];
let completed = false;
let currentPage = 0;
let viewOriginal = false;

function updateControls() {
  translate.disabled = !pairAvailable || !pages.some(blocks => blocks.length) || !!translationJob || completed;
  cancel.hidden = !readJob && !translationJob;
  copy.disabled = download.disabled = !completed;
}

function setProgress(value) {
  progress.hidden = value === null;
  if (Number.isFinite(value)) progress.value = value;
  else progress.removeAttribute('value');
}

function resetTranslation() {
  translationJob?.abort();
  translationJob = null;
  translations = [];
  currentPage = 0;
  viewOriginal = false;
  completed = false;
  result.hidden = true;
}

async function checkPair() {
  const revision = ++pairCheck;
  pairAvailable = false;
  updateControls();
  if (!canTranslate) {
    pairStatus.textContent = strings.unsupported;
    return;
  }
  if (source.value === target.value) {
    pairStatus.textContent = strings.same;
    return;
  }

  pairStatus.textContent = strings.check;
  try {
    const available = await translator.availability({ sourceLanguage: source.value, targetLanguage: target.value });
    if (revision !== pairCheck) return;
    pairAvailable = ['available', 'downloadable', 'downloading'].includes(available);
    pairStatus.textContent = available === 'available' ? ''
      : pairAvailable ? strings.downloadable : strings.unavailable;
  } catch {
    if (revision !== pairCheck) return;
    pairStatus.textContent = strings.pairError;
  }
  updateControls();
}

async function selectFile(file) {
  readJob?.abort();
  readJob = null;
  resetTranslation();
  pages = [];
  ocrLink.hidden = true;
  setProgress(null);
  runStatus.textContent = '';
  updateControls();

  if (!file || !canTranslate) return;
  if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') {
    runStatus.textContent = strings.fileError;
    return;
  }

  fileName = file.name;
  const job = new AbortController();
  readJob = job;
  runStatus.textContent = strings.reading;
  setProgress(undefined);
  updateControls();

  try {
    const extracted = await readTranslationPages(file, {
      signal: job.signal,
      onProgress: value => {
        if (readJob === job) setProgress(Math.max(0, (value - 10) * 2.5));
      },
    });
    if (readJob !== job) return;
    pages = extracted;
    const missing = pages.filter(blocks => !blocks.length).length;
    ocrLink.hidden = !missing;
    runStatus.textContent = missing === pages.length ? strings.noText
      : missing ? strings.partial(missing) : '';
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
  pageText.lang = viewOriginal ? source.value : target.value;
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
  let session;

  try {
    // Keep this call inside the original click. A cold model can require user activation.
    session = await translator.create({
      sourceLanguage: source.value,
      targetLanguage: target.value,
      signal: job.signal,
      monitor(monitor) {
        monitor.addEventListener('downloadprogress', event => {
          if (translationJob !== job || !Number.isFinite(event.loaded)) return;
          const value = Math.max(0, Math.min(100, Math.round(event.loaded * 100)));
          setProgress(value);
          runStatus.textContent = strings.downloading(value);
        });
      },
    });
    if (translationJob !== job) return;
    pairStatus.textContent = '';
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
    const missing = pages.filter(blocks => !blocks.length).length;
    runStatus.textContent = missing ? strings.partial(missing) : strings.done;
  } catch {
    if (translationJob === job) runStatus.textContent = session ? strings.failed : strings.prepareError;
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
  runStatus.textContent = strings.cancelled;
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
    resetTranslation();
    if (!readJob) {
      runStatus.textContent = pages.length && !pages.some(blocks => blocks.length) ? strings.noText : '';
      setProgress(null);
    }
    checkPair();
  });
}
source.value = 'en';
target.value = chinese ? 'zh' : 'es';
picker.disabled = !canTranslate;
picker.addEventListener('change', () => selectFile(picker.files[0]));
translate.addEventListener('click', startTranslation);
cancel.addEventListener('click', cancelCurrent);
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
download.addEventListener('click', () => {
  const text = translationAsText(translations, strings.page, strings.missing);
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName.replace(/\.pdf$/i, '') + '-' + target.value + '.txt';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

checkPair();
