// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// theme.js — synchronous theme init (no defer!) + toggle button wiring
// Runs before first paint so stored preference is applied without FOUC.
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

// A Chinese browser that arrives on another language's page goes to the same
// page in Chinese (owner, 2026-12-09): 22 % of the tool opens from China were
// English pages, where 15–30 % added a file against 58–72 % on the Chinese
// ones (Analytics, 30 days to 12-08). Before the first paint, so nothing
// flashes; only on arrival from outside (a search, a link, a bookmark) —
// never on a move inside the site — only when the browser's first language
// is Simplified Chinese and the page names its Chinese version
// (<link rel="alternate" hreflang="zh-CN">), never in an automated browser,
// and never again once the person chose a language: "English" on the note
// that follows, or the language menu. The next page counts it (app.js,
// "Lang Switch"; the privacy page says so).
(function () {
  try {
    if (navigator.webdriver || localStorage.getItem('pdfree-lang-choice')) return;
    const first = String((navigator.languages && navigator.languages[0]) || navigator.language || '').toLowerCase();
    if (!/^zh(-cn|-sg|-hans(-\w+)?)?$/.test(first)) return;
    const pageLang = document.documentElement.lang || '';
    if (/^zh/i.test(pageLang)) return;
    if (document.referrer && new URL(document.referrer).origin === location.origin) return;
    const alt = document.querySelector('link[rel="alternate"][hreflang="zh-CN"]');
    if (!alt) return;
    const to = new URL(alt.getAttribute('href'), location.href).pathname;
    if (!to || to === location.pathname) return;
    sessionStorage.setItem('pdfree-lang-auto', JSON.stringify({ from: location.pathname + location.search + location.hash, fromLang: pageLang, to: 'zh-CN' }));
    location.replace(to + location.search + location.hash);
  } catch { /* storage or URL unavailable: stay where we are */ }
})();

(function () {
  const MOON = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
  const SUN  = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><line x1="12" y1="2" x2="12" y2="6"/><line x1="12" y1="18" x2="12" y2="22"/><line x1="4.93" y1="4.93" x2="7.76" y2="7.76"/><line x1="16.24" y1="16.24" x2="19.07" y2="19.07"/><line x1="2" y1="12" x2="6" y2="12"/><line x1="18" y1="12" x2="22" y2="12"/><line x1="4.93" y1="19.07" x2="7.76" y2="16.24"/><line x1="16.24" y1="7.76" x2="19.07" y2="4.93"/></svg>';

  const stored = localStorage.getItem('pdfree-theme');
  if (stored === 'dark' || stored === 'light') {
    document.documentElement.dataset.theme = stored;
  }

  function _isDark() {
    const t = document.documentElement.dataset.theme;
    return t === 'dark' || (!t && window.matchMedia('(prefers-color-scheme: dark)').matches);
  }

  function _updateBtn(btn) {
    const dark = _isDark();
    btn.innerHTML = dark ? SUN : MOON;
    const localized = dark ? btn.dataset.lightLabel : btn.dataset.darkLabel;
    btn.setAttribute('aria-label', localized || (dark ? 'Switch to light mode' : 'Switch to dark mode'));
    if (localized) btn.title = localized;
  }

  // the language menu is a choice: no automatic switch after it
  document.addEventListener('click', function (e) {
    if (e.target.closest && e.target.closest('#langSwitch a')) {
      try { localStorage.setItem('pdfree-lang-choice', 'menu'); } catch { /* private mode */ }
    }
  });

  // after an automatic switch: one line saying so, and the way back
  document.addEventListener('DOMContentLoaded', function () {
    let auto = null;
    try { auto = JSON.parse(sessionStorage.getItem('pdfree-lang-auto') || 'null'); } catch { auto = null; }
    if (!auto || auto.shown) return;
    auto.shown = true;
    try { sessionStorage.setItem('pdfree-lang-auto', JSON.stringify(auto)); } catch { /* fine */ }
    const back = Array.from(document.querySelectorAll('#langSwitch a')).find(function (a) {
      try { return new URL(a.href).pathname === auto.from.split(/[?#]/)[0]; } catch { return false; }
    });
    const note = document.createElement('div');
    note.className = 'lang-auto-note';
    note.setAttribute('role', 'status');
    note.innerHTML = '<span>已为您切换到中文版</span>';
    const link = document.createElement('a');
    link.href = auto.from;
    link.lang = auto.fromLang;
    link.textContent = (back && back.textContent.trim()) || 'English';
    link.addEventListener('click', function () {
      try {
        localStorage.setItem('pdfree-lang-choice', auto.fromLang || 'back');
        sessionStorage.setItem('pdfree-lang-back', JSON.stringify(auto));
      } catch { /* the link still works */ }
    });
    const close = document.createElement('button');
    close.type = 'button';
    close.setAttribute('aria-label', '关闭');
    close.textContent = '×';
    close.addEventListener('click', function () { note.remove(); });
    note.append(link, close);
    document.body.appendChild(note);
    setTimeout(function () { note.remove(); }, 12000);
  });

  document.addEventListener('DOMContentLoaded', function () {
    const btn = document.getElementById('themeToggle');
    if (!btn) return;
    _updateBtn(btn);
    btn.addEventListener('click', function () {
      const next = _isDark() ? 'light' : 'dark';
      document.documentElement.dataset.theme = next;
      localStorage.setItem('pdfree-theme', next);
      _updateBtn(btn);
    });
  });
}());
