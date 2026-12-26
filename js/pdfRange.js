// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33
//
// A page preview's pdf.js document, read from the File in pieces: pdf.js asks
// for byte ranges and they are read from the file (its copy, files.js) as
// asked, so only what the drawn pages need is in memory. A copy of the whole
// file sat in pdf.js while a preview was open: a 484 MB PDF took Organize's
// tab to 3.1 GB at its peak, 1.6 GB read in pieces; Split's tab 1 074 → 377 MB
// after adding it, its thumbnails 3.7 → 1.3 s (2026-12-26).
//
// A file that can no longer be read stops the loading: the task's promise
// rejects, where a failed read of the whole file always ended.

/** pdfjsLib.getDocument() for a File, read in pieces — returns the loading task. */
export function getDocumentFromFile(file, options = {}) {
  const range = new window.pdfjsLib.PDFDataRangeTransport(file.size, new Uint8Array(0));
  let task = null;
  range.requestDataRange = (begin, end) => {
    file.slice(begin, end).arrayBuffer()
      .then(bytes => range.onDataRange(begin, new Uint8Array(bytes)))
      .catch(() => task?.destroy());
  };
  task = window.pdfjsLib.getDocument({
    ...options, range, length: file.size,
    rangeChunkSize: 1 << 18, disableAutoFetch: true, disableStream: true,
  });
  return task;
}
