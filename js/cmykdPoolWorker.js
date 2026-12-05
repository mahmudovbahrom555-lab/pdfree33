// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// One of Compress's image workers (js/cmykD.js _cmykdPool, started from
// js/compressPrepWorker.js): takes one image job at a time and returns what
// _cmykdEncodeJob makes of it — { jpg } or { skip } — or null when it failed,
// and the prep worker then works on that image itself.

importScripts('./vendor/pdf-lib.min.js', './cmykD.js');

self.onmessage = async (e) => {
  const { job, urls } = e.data;
  let r = null;
  try {
    if (job.screen && !self.cmykRgbLut) importScripts('./cmykRgbLut.js');   // Screen & email only: 263 KB
    r = await self.cmykD.encodeJob(job, urls, self.cmykRgbLut);
  } catch { r = null; }
  self.postMessage(r, r?.jpg ? [r.jpg.buffer] : []);
};
