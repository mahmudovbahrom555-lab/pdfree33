// SPDX-License-Identifier: AGPL-3.0-only
// ============================================================
//  tests/e2e/tool-urls.e2e.mjs — the address a homepage gives a tool
//  (2026-11-28), in a real browser.
//
//  Opening a tool from the homepage search put an address in the bar built
//  from the tool's key or taken from the English page list: a PDF chosen on
//  the Quick Edit result went to "/quickEdit-pdf/" (404), Read PDF showed
//  "/read-pdf/" (404 on reload), every tool opened from /zh/ showed its
//  English address, and the logo "went home" to the tool's address — so a
//  reload or a shared link landed somewhere else.
//  Run: node tests/e2e/tool-urls.e2e.mjs   (dist/ served on :8934)
// ============================================================

import { chromium } from 'playwright';
import path from 'path';
import { fileURLToPath } from 'url';

const BASE_URL = process.env.PDFREE_BASE_URL || 'http://localhost:8934';
const PDF = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'normal-1page.pdf');

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); failed++; }
}

const browser = await chromium.launch();
async function home(urlPath) {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' })).newPage();
  await page.goto(BASE_URL + urlPath, { waitUntil: 'load' });
  return page;
}
// search, then choose a file on the result card
async function openFromSearch(page, query) {
  await page.fill('#toolSearch', query);
  await page.locator('label[for="srFileInput"]').first().waitFor();
  await page.setInputFiles('#srFileInput', PDF);
}
const pathOf = page => { const u = new URL(page.url()); return u.pathname + u.search; };
async function status(page) {
  return (await page.request.get(page.url())).status();
}
function expectEqual(actual, expected, what) {
  if (actual !== expected) throw new Error(`${what}: ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
}

try {
  for (const [lang, query, target] of [['/', 'quick edit', '/quick-edit-pdf/'], ['/zh/', '快速编辑', '/zh/kuaisu-bianji-pdf/']]) {
    await test(`${lang}: a PDF chosen on the Quick Edit result opens ${target}`, async () => {
      const page = await home(lang);
      try {
        await openFromSearch(page, query);
        await page.waitForURL(url => new URL(url).pathname === target, { timeout: 15000 });
        expectEqual(await status(page), 200, 'status');
      } finally { await page.close(); }
    });
  }

  await test('/zh/: a tool opened from search shows its Chinese address, and the logo goes back to /zh/', async () => {
    const page = await home('/zh/');
    try {
      await openFromSearch(page, '合并');
      await page.waitForFunction(() => location.pathname !== '/zh/');
      expectEqual(pathOf(page), '/zh/hebing-pdf/', 'tool address');
      await page.click('#logo');
      await page.waitForFunction(() => location.pathname === '/zh/');
      await page.reload({ waitUntil: 'load' });
      expectEqual(await page.locator('#toolSearch').isVisible(), true, 'homepage after reload');
    } finally { await page.close(); }
  });

  await test('Read PDF (no page of its own) gets ?tool=read on its homepage, and a reload opens it again', async () => {
    const page = await home('/zh/');
    try {
      await openFromSearch(page, 'read pdf');
      await page.waitForFunction(() => location.search === '?tool=read');
      expectEqual(pathOf(page), '/zh/?tool=read', 'address');
      expectEqual(await status(page), 200, 'status');
      await page.reload({ waitUntil: 'load' });
      await page.waitForFunction(() => getComputedStyle(document.getElementById('toolArea')).display !== 'none');
    } finally { await page.close(); }
  });

  // A Chinese browser arriving on another language's page goes to the same
  // page in Chinese (owner, 2026-12-09) — on arrival from outside only, once
  // a choice is made never again; other browsers stay. Counted as Lang Switch
  // (caught here, never sent).
  async function arrive(locale, urlPath, { referer, storage } = {}) {
    const ctx = await browser.newContext({ locale, serviceWorkers: 'block' });
    const events = [];
    await ctx.route('**/api/analytics', r => {
      const d = JSON.parse(r.request().postData() || '{}');
      if (d.event === 'Lang Switch') events.push(d.props);
      return r.fulfill({ status: 204, body: '' });
    });
    await ctx.addInitScript(([choice]) => {
      Object.defineProperty(navigator, 'webdriver', { get: () => false });
      if (choice && !sessionStorage.getItem('__seeded')) { localStorage.setItem('pdfree-lang-choice', choice); sessionStorage.setItem('__seeded', '1'); }
    }, [storage]);
    const page = await ctx.newPage();
    await page.goto(BASE_URL + urlPath, { waitUntil: 'load', ...(referer ? { referer } : {}) });
    await page.waitForTimeout(800);
    return { ctx, page, events };
  }
  const landedOn = page => new URL(page.url()).pathname;

  await test('a Chinese browser from a search lands on the Chinese PDF to Word page, told so, counted once', async () => {
    const { ctx, page, events } = await arrive('zh-CN', '/pdf-to-word/', { referer: 'https://www.bing.com/' });
    try {
      if (!landedOn(page).startsWith('/zh/')) throw new Error(`stayed on ${landedOn(page)}`);
      expectEqual(await page.evaluate(() => document.documentElement.lang), 'zh-CN', 'landed on');
      const note = page.locator('.lang-auto-note');
      if (!(await note.isVisible())) throw new Error('no note after the switch');
      const back = note.locator('a');
      const box = await back.boundingBox();
      if (!(box.height >= 44)) throw new Error(`back link ${box.height} px`);
      if (events.length !== 1 || events[0].action !== 'auto' || events[0].from !== 'en' || events[0].to !== 'zh-CN') throw new Error(JSON.stringify(events));
      await back.click();
      await page.waitForLoadState('load'); await page.waitForTimeout(800);
      expectEqual(landedOn(page), '/pdf-to-word/', 'landed on');
      if (!events.some(e => e.action === 'back')) throw new Error(`back not counted: ${JSON.stringify(events)}`);
      // the choice holds: another English page from outside stays English
      await page.goto(BASE_URL + '/merge-pdf/', { waitUntil: 'load', referer: 'https://www.bing.com/' });
      await page.waitForTimeout(500);
      expectEqual(landedOn(page), '/merge-pdf/', 'landed on');
    } finally { await ctx.close(); }
  });

  await test('the homepage switches too; a move inside the site, a language picked from the menu, an English or a Traditional Chinese browser: no switch', async () => {
    let r = await arrive('zh-CN', '/');
    try { expectEqual(landedOn(r.page), '/zh/', 'landed on'); } finally { await r.ctx.close(); }
    r = await arrive('zh-CN', '/split-pdf/', { referer: BASE_URL + '/' });
    try { expectEqual(landedOn(r.page), '/split-pdf/', 'landed on'); } finally { await r.ctx.close(); }
    r = await arrive('zh-CN', '/split-pdf/', { storage: 'menu' });
    try { expectEqual(landedOn(r.page), '/split-pdf/', 'landed on'); } finally { await r.ctx.close(); }
    for (const locale of ['en-US', 'zh-TW']) {
      r = await arrive(locale, '/split-pdf/');
      try {
        expectEqual(landedOn(r.page), '/split-pdf/', 'landed on');
        if (r.events.length) throw new Error(`${locale}: counted ${JSON.stringify(r.events)}`);
      } finally { await r.ctx.close(); }
    }
  });
  // A tool page's title as served is written for search results; the page
  // replaced it with its short UI label once it ran ("PDF to Word — PDFree"),
  // which is what a search engine rendering the page saw (2026-12-15)
  await test('a tool page keeps its served title after it runs (en, ar, zh); another tool opened in it takes its own label', async () => {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    const page = await ctx.newPage();
    try {
      for (const path of ['/pdf-to-word/', '/ar/damj-pdf/', '/zh/hebing-pdf/']) {
        const served = ((await (await fetch(BASE_URL + path)).text()).match(/<title>([^<]*)<\/title>/) || [])[1]
          ?.replace(/&amp;/g, '&');
        await page.goto(BASE_URL + path, { waitUntil: 'load' });
        await page.waitForTimeout(1500);
        expectEqual(await page.title(), served, `${path} title`);
      }
      await page.goto(BASE_URL + '/pdf-to-word/', { waitUntil: 'load' });
      await page.waitForTimeout(1000);
      await page.evaluate(() => document.dispatchEvent(new CustomEvent('pdfree:open-tool', { detail: { tool: 'merge', files: [] } })));
      await page.waitForTimeout(1500);
      const other = await page.title();
      if (!/— PDFree$/.test(other) || /Word/.test(other)) throw new Error(`another tool's title: "${other}"`);
    } finally { await ctx.close(); }
  });
  // The homepages' WebSite markup says pdfree.io/?q=… searches; nothing read
  // ?q until 2026-12-18. The literal template Google crawled finds nothing.
  await test('a search in the address: /?q=compress and /zh/?q=合并 show their tool; ?q={search_term_string} shows none', async () => {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    const page = await ctx.newPage();
    try {
      for (const [path, want] of [['/?q=compress', /Compress/i], ['/zh/?q=' + encodeURIComponent('合并'), /合并/]]) {
        await page.goto(BASE_URL + path, { waitUntil: 'load' });
        await page.waitForFunction(() => document.getElementById('searchResult') && !document.getElementById('searchResult').hidden && getComputedStyle(document.getElementById('searchResult')).display !== 'none', null, { timeout: 10000 });
        const name = await page.textContent('#srName');
        if (!want.test(name)) throw new Error(`${path}: "${name}"`);
      }
      await page.goto(BASE_URL + '/?q={search_term_string}', { waitUntil: 'load' });
      await page.waitForTimeout(1000);
      expectEqual(await page.inputValue('#toolSearch'), '', 'search box for the literal template');
    } finally { await ctx.close(); }
  });
} finally {
  await browser.close();
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
