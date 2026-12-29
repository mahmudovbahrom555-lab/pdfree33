// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// Largest file each tool accepts, in MB. Every file is processed on the user's
// own device, so a cap protects that device's memory — it is not a paywall, and
// a capable computer can take more than a phone. The one source of these numbers:
// runners (processor.js), the tools' own panels and the site copy all read them
// from here.
//
// BASE: every device. LARGE: a desktop Chromium browser reporting 8 GB or more of
// memory. navigator.deviceMemory is Chromium-only and stops at 8 (a 32 GB machine
// also says 8); userAgentData.mobile is Chromium-only too, and keeps an Android
// phone that reports 8 GB out of the desktop tier. Safari, Firefox and phones give
// no such signal and stay on BASE.
//
// LARGE only lists tools measured on such a device (real 150–800 MB scans, real
// page, 8 GB Mac, 2026-10-03): merge, compress and split all completed 800 MB at
// ~2.1 GB peak memory, so 500 MB leaves room for the user's other tabs. An
// unmeasured tool keeps its BASE cap until it is measured.
const BASE = {
  merge: 300,          // all files of one merge together
  split: 200,
  extract: 200,
  organize: 200,
  resize: 200,
  nup: 200,           // all files together
  mangaSplit: 200,
  fill: 200,
  watermark: 200,
  formFields: 200,
  pagenum: 200,
  meta: 200,
  protect: 200,
  flatten: 200,
  rotate: 150,
  redact: 150,
  compress: 150,
  glossary: 150,
  cleanScan: 150,
  ereader: 150,
  pdf2word: 150,
  pdf2excel: 150,
  pdf2ppt: 150,
  pdf2md: 150,
  unlock: 150,
  ocr: 200,
  pdf2jpg: 100,
  docx2pdf: 60,
  jpg2pdf: 50,         // each image
  imageConvert: 50,   // each image
  excel2pdf: 30,      // each workbook
};
const LARGE = {
  merge: 500,
  split: 500,
  extract: 500,
  compress: 500,
};
const DEFAULT_MB = 200;

export const MAX_IMAGE_CONVERT_PIXELS = 32000000;

export function isLargeDevice(nav = globalThis.navigator) {
  return (nav?.deviceMemory ?? 0) >= 8 && nav?.userAgentData?.mobile === false;
}

// Images Compress works on at once, each on a worker of its own (js/cmykD.js):
// 4 with 8+ cores and 8 GB; 2 with 4+ cores when the browser doesn't say its
// memory (Safari, Firefox); 1 — as before — on a phone, under 4 cores, or
// under 8 GB. Images at once cost memory: up to +230 MB at the peak on an
// 8 GB desktop, +140 MB with 2 (2026-12-05); a phone or a 4 GB laptop is
// where Compress already runs short, so they stay one image after another.
export function imageLanes(nav = globalThis.navigator) {
  if (!nav || /Mobi|Android/i.test(nav.userAgent ?? '') || nav.userAgentData?.mobile) return 1;
  const cores = nav.hardwareConcurrency ?? 0, mem = nav.deviceMemory;
  if (mem !== undefined && mem < 8) return 1;
  return cores >= 8 && mem >= 8 ? 4 : cores >= 4 ? 2 : 1;
}

export function maxFileMb(tool, nav = globalThis.navigator) {
  return (isLargeDevice(nav) && LARGE[tool]) || BASE[tool] || DEFAULT_MB;
}

// What can be done with a file over a tool's limit here (2026-12-26): split it
// first only when Split itself takes the file on this device — "use Split PDF
// first" was said inside Split too, where 8 of 18 stuck sessions were; else a
// computer, when the tool's limit is higher there and the file fits it.
export function tooLargeTip(tool, bytes, nav = globalThis.navigator) {
  if (tool !== 'split' && bytes <= maxFileMb('split', nav) * 1048576) return { key: 'too_large_tip_split' };
  if (!isLargeDevice(nav) && LARGE[tool] && bytes <= LARGE[tool] * 1048576) return { key: 'too_large_tip_computer', max: LARGE[tool] };
  return null;
}

// A phone that says it has 2 GB of memory or less (Redmi 8: 3 GB, says 2) and a
// file of 100 MB or more: Android closed the tab in the middle of Compress on a
// 140 MB file (2026-12-27, twice, with other apps open) and Compress finished
// a 155 MB one once — a risk to say when the file is added, not a limit.
// deviceMemory is Chromium-only: Safari and Firefox are never told.
const SHORT_MEMORY_MB = 100;
export function mayRunShort(bytes, nav = globalThis.navigator) {
  const phone = nav?.userAgentData?.mobile ?? /Android|iPhone|iPad/i.test(nav?.userAgent ?? '');
  return !!phone && nav.deviceMemory !== undefined && nav.deviceMemory <= 2 && bytes >= SHORT_MEMORY_MB * 1048576;
}
