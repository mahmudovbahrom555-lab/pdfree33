// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { chromium } from 'playwright';

const base = new URL(process.env.PDFREE_BASE_URL || 'http://127.0.0.1:8934');
const real = process.env.PDFREE_REAL_TRANSLATOR === '1';
const browser = await chromium.launch({
  channel: process.env.PDFREE_BROWSER_CHANNEL,
  ...(real ? { ignoreDefaultArgs: ['--disable-component-update'] } : {}),
});
const first = 'The meeting begins at nine.';
const second = 'Bring the acceptance report.';
const buttons = {
  translate: '#mergeBtn',
  cancel: '#cancelBtn',
  download: '#pdfTranslationDownload',
};
const selector = {
  file: '#pdfTranslationFile',
  source: '#pdfTranslationSource',
  target: '#pdfTranslationTarget',
  pair: '#pdfTranslationPair',
  status: '#pdfTranslationStatus',
  text: '#pdfTranslationText',
};

async function makePdf(pages, name = 'meeting.pdf') {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const text of pages) {
    const page = pdf.addPage([430, 520]);
    if (text) page.drawText(text, { font, size: 13, x: 32, y: 460 });
    else page.drawRectangle({ x: 20, y: 20, width: 390, height: 480, color: rgb(.8, .8, .8) });
  }
  return { name, mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) };
}

async function scenario(name, fn, { mode = 'normal', chinese = false, mobile = false } = {}) {
  const context = await browser.newContext({
    serviceWorkers: 'block',
    colorScheme: mobile ? 'dark' : 'light',
    viewport: mobile ? { width: 390, height: 664 } : { width: 1440, height: 900 },
  });
  const violations = [];
  await context.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    const hasDocumentData = /meeting|acceptance|report|reuni[oó]n|aceptaci[oó]n/i.test(decodeURIComponent(url.href));
    if (url.origin === base.origin && ['GET', 'HEAD'].includes(request.method()) && !request.postData() && !hasDocumentData) {
      return route.continue();
    }
    violations.push([request.method(), url.origin, url.pathname]);
    return route.abort();
  });
  if (!real) await context.addInitScript(({ mode }) => {
    window.translationCalls = [];
    let fails = mode === 'failOnce';
    let delayed = mode === 'slow';
    Object.defineProperty(window, 'Translator', {
      configurable: true,
      value: mode === 'noApi' ? undefined : {
        async availability({ sourceLanguage, targetLanguage }) {
          if (sourceLanguage === 'ar' && targetLanguage === 'es') return 'unavailable';
          return 'downloadable';
        },
        async create({ signal, sourceLanguage, monitor }) {
          monitor({
            addEventListener(_, callback) { callback({ loaded: .25 }); },
          });
          if (delayed) {
            delayed = false;
            await new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
          }
          return {
            sourceLanguage,
            inputQuota: mode === 'shortInput' ? 38 : Infinity,
            async measureInputUsage(text) { return text.length; },
            async translate(text) {
              window.translationCalls.push(text);
              if (fails && text.includes('Bring')) {
                fails = false;
                throw new DOMException('Simulated model error', 'OperationError');
              }
              return text.replace('The meeting begins at nine.', 'La reunión comienza a las nueve.')
                .replace('Bring the acceptance report.', 'Traiga el informe de aceptación.');
            },
            destroy() {},
          };
        },
      },
    });
  }, { mode });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    const response = await page.goto(new URL(chinese ? '/zh/fanyi-pdf/' : '/translate-pdf/', base).href);
    assert.equal(response.status(), 200);
    await fn(page);
    assert.deepEqual(errors, []);
    assert.deepEqual(violations, []);
    console.log('✓ ' + name);
  } finally {
    await context.close();
  }
}
const select = (page, pdf) => page.locator(selector.file).setInputFiles(pdf);
const begin = page => page.locator(buttons.translate).click();
const done = page => page.locator(buttons.download + ':enabled').waitFor({ timeout: real ? 150000 : 20000 });
const shows = (page, selector, text) => page.locator(selector).filter({ hasText: text }).waitFor();

async function download(page) {
  const [file] = await Promise.all([
    page.waitForEvent('download'), page.locator(buttons.download).click(),
  ]);
  return { filename: file.suggestedFilename(), text: await readFile(await file.path(), 'utf8') };
}

try {
  await scenario('translates a local PDF and downloads the pages in order', async page => {
    await select(page, await makePdf([first, '', second]));
    await begin(page);
    await done(page);
    await shows(page, selector.text, /reuni[oó]n/i);
    await page.locator('#pdfTranslationOriginal').click();
    await shows(page, selector.text, first);
    await page.locator('#pdfTranslationNext').click();
    await shows(page, selector.text, /No extractable text/);
    await page.locator('#pdfTranslationNext').click();
    await shows(page, selector.text, second);
    const result = await download(page);
    assert.equal(result.filename, 'meeting-es.txt');
    assert.match(result.text, /Page 1 of 3\n.*reuni[oó]n/im);
    assert.match(result.text, /Page 2 of 3\nNo extractable text[\s\S]*Page 3 of 3\n.*informe/im);
    if (process.env.PDFREE_TRANSLATION_SCREENSHOT) {
      await page.screenshot({ path: process.env.PDFREE_TRANSLATION_SCREENSHOT, fullPage: true });
    }
  });
  if (!real) {
    await scenario('shows the unsupported-browser state', async page => {
      await shows(page, selector.pair, /unavailable in this browser/);
      assert(await page.locator(selector.file).isDisabled());
      assert(await page.locator(buttons.translate).isDisabled());
    }, { mode: 'noApi' });
    await scenario('disables same-language and unsupported pairs', async page => {
      await page.locator(selector.target).selectOption('en');
      await shows(page, selector.pair, /different languages/);
      await page.locator(selector.target).selectOption('es');
      await page.locator(selector.source).selectOption('ar');
      await shows(page, selector.pair, /language pair is unavailable/);
      assert(await page.locator(buttons.translate).isDisabled());
      await page.locator(selector.source).selectOption('en');
      await select(page, await makePdf([first]));
      await begin(page);
      await done(page);
    });
    await scenario('cancels a model download and restarts', async page => {
      await select(page, await makePdf([first]));
      await begin(page);
      await shows(page, selector.status, '25%');
      await page.locator(buttons.cancel).click();
      await shows(page, selector.status, 'Cancelled.');
      assert(await page.locator(buttons.download).isDisabled());
      await begin(page);
      await done(page);
    }, { mode: 'slow' });
    await scenario('replacing a PDF ignores the result from the cancelled run', async page => {
      await select(page, await makePdf([first]));
      await begin(page);
      await shows(page, selector.status, '25%');
      await select(page, await makePdf([second], 'replacement.pdf'));
      await begin(page);
      await done(page);
      const file = await download(page);
      assert.equal(file.filename, 'replacement-es.txt');
      assert.match(file.text, /informe/);
      assert.doesNotMatch(file.text, /reuni[oó]n/);
    }, { mode: 'slow' });
    await scenario('resumes from the last translated page after an error', async page => {
      await select(page, await makePdf([first, second]));
      await begin(page);
      await shows(page, selector.status, /Translation did not finish/);
      assert(await page.locator(buttons.download).isDisabled());
      await begin(page);
      await done(page);
      const calls = await page.evaluate(() => window.translationCalls);
      assert.equal(calls.filter(text => text.includes('meeting')).length, 1);
      assert.equal(calls.filter(text => text.includes('Bring')).length, 2);
    }, { mode: 'failOnce' });
    await scenario('splits over-quota paragraphs and keeps both sentences', async page => {
      await select(page, await makePdf([first + ' ' + second]));
      await begin(page);
      await done(page);
      assert.match((await download(page)).text, /nueve\. Traiga el informe/);
      assert.equal(await page.evaluate(() => window.translationCalls.length), 2);
    }, { mode: 'shortInput' });
    await scenario('honors a PDF text-copy restriction', async page => {
      const buffer = await readFile(new URL('../fixtures/qpdf-recovery/restricted-no-open-password.pdf', import.meta.url));
      await select(page, { name: 'restricted.pdf', mimeType: 'application/pdf', buffer });
      await shows(page, selector.status, /restricts copying/);
      assert(await page.locator(buttons.translate).isDisabled());
    });
    await scenario('links a scan-only PDF to the Chinese OCR tool on a short viewport', async page => {
      await select(page, await makePdf(['']));
      await shows(page, selector.status, /没有可提取的文本/);
      assert.equal(await page.locator('#pdfTranslationOcr').getAttribute('href'), '/zh/pdf-wenzi-shibie/');
      assert(await page.locator(buttons.translate).isDisabled());
      const bounds = await page.locator(buttons.translate).boundingBox();
      assert(bounds.height >= 44 && bounds.y + bounds.height <= 664);
      assert(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth));
    }, { chinese: true, mobile: true });
  }
} finally {
  await browser.close();
}
