// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// A run the browser cut short (2026-12-29). On a phone short of memory Android
// kills the tab's process in the middle of a big run (Redmi 8, Compress 140 MB:
// "sandboxed_process0 … has died", twice) — the page comes back empty, as if
// nothing had happened, and nothing says why. While a tool works, the tool's
// name is kept in this tab's sessionStorage; a normal end, cancel, error or a
// page the person leaves (pagehide) removes it. Still there at the next load
// of the same tab means the page was closed under the run.
// Privacy page: "What Is Stored on Your Device".

const KEY = 'pdfree-run';

export function markRun(tool) {
  try { sessionStorage.setItem(KEY, tool); } catch { /* storage blocked: nothing said later */ }
}

export function unmarkRun() {
  try { sessionStorage.removeItem(KEY); } catch { /* storage blocked */ }
}

/** The tool whose run the browser cut short in this tab, once — or null. */
export function takeCutShortRun() {
  try {
    const tool = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    return tool || null;
  } catch { return null; }
}
