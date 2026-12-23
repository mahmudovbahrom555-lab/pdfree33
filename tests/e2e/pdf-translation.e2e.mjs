// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { chromium } from 'playwright';

const base = new URL(process.env.PDFREE_BASE_URL || 'http://127.0.0.1:8934');
const real = process.env.PDFREE_REAL_TRANSLATOR === '1';
const browser = await chromium.launch({
  channel: process.env.PDFREE_BROWSER_CHANNEL,
  ...(real ? {
    ignoreDefaultArgs: ['--disable-component-update', '--disable-background-networking'],
    // Playwright normally disables OptimizationHints, which also blocks the detector model.
    args: ['--disable-features=MediaRouter'],
  } : {}),
});
const first = 'The meeting begins at nine.';
const second = 'Bring the acceptance report.';
const english = first + ' The project team will discuss the results and agree on a schedule for next month.';
const french = 'Le document présente les résultats du projet et les prochaines étapes prévues pour le mois de septembre.';
const buttons = {
  translate: '#mergeBtn',
  cancel: '#cancelBtn',
  download: '#pdfTranslationDownload',
  pdf: '#pdfTranslationDownloadPdf',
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
    if (text) page.drawText(text, { font, size: 13, x: 32, y: 460, maxWidth: 365, lineHeight: 19 });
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
    // the site's own usage counter (2026-12-22): allowed, but never with the
    // document's text, its translation or the file's name
    if (url.origin === base.origin && url.pathname === '/api/analytics' && request.method() === 'POST') {
      const body = request.postData() || '';
      if (/meeting|acceptance|report|reuni[oó]n|aceptaci[oó]n|\.pdf/i.test(body)) violations.push(['POST', url.origin, url.pathname, 'document data in analytics']);
      return route.fulfill({ status: 204, body: '' });
    }
    violations.push([request.method(), url.origin, url.pathname]);
    return route.abort();
  });
  if (!real) await context.addInitScript(({ mode }) => {
    window.translationCalls = [];
    window.detectionSamples = [];
    window.translationSources = [];
    Object.defineProperty(window, 'LanguageDetector', {
      configurable: true,
      value: mode.startsWith('detect') ? {
        async create() {
          if (mode === 'detectUnavailable' || !navigator.userActivation.isActive) {
            throw new DOMException('Model unavailable', 'NotAllowedError');
          }
          return {
            async detect(text) {
              window.detectionSamples.push(text);
              if (mode === 'detectUncertain') {
                return [{ detectedLanguage: 'en', confidence: .51 }, { detectedLanguage: 'und', confidence: .49 }];
              }
              return [{ detectedLanguage: text.includes('résultats') ? 'fr' : 'en', confidence: .99 }];
            },
            destroy() {},
          };
        },
      } : undefined,
    });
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
          window.translationSources.push(sourceLanguage);
          monitor?.({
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
              if (mode === 'cjk' && text.includes('attack each other')) return '1. 在棋盘上摆放皇后、象、马和车，使它们互相不攻击，并且每一个棋子都不能被其他棋子吃掉。';
              // as Chrome's model answers: names kept in Latin letters, so the last line gets "Goofy and John。"
              if (mode === 'cjkLatin' && text.includes('attack each other')) return '1. 有4只猫，它们的名字是 Alf、Bill、Vitya、Goofy and John。';
              if (mode === 'paragraph' && text.includes('attack each other')) return 'Coloca la reina, el alfil, el caballo y la torre de modo que no se ataquen entre sí.';
              if (mode === 'longLayout') return 'Una traducción significativamente más larga que la línea original y que no cabe en el área disponible, incluso con un tamaño de letra más pequeño.';
              if (mode === 'layout') return text.replace('Quarterly sales and revenue report', 'Ventas del trimestre');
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
async function chooseFile(page, pdf) {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'), page.locator(selector.file).click(),
  ]);
  await chooser.setFiles(pdf);
}
const begin = page => page.locator(buttons.translate).click();
const done = page => page.locator(buttons.download + ':enabled').waitFor({ timeout: real ? 150000 : 20000 });
const shows = (page, selector, text) => page.locator(selector).filter({ hasText: text })
  .waitFor({ timeout: real ? 150000 : 30000 });

async function download(page) {
  const [file] = await Promise.all([
    page.waitForEvent('download'), page.locator(buttons.download).click(),
  ]);
  return { filename: file.suggestedFilename(), text: await readFile(await file.path(), 'utf8') };
}

try {
  await scenario('translates a local PDF and downloads the pages in order', async page => {
    if (real) {
      assert.equal(await page.locator(selector.source).inputValue(), 'auto');
      await chooseFile(page, await makePdf([english, '', second]));
      await shows(page, selector.pair, /Detected source language: English/);
    } else {
      await select(page, await makePdf([first, '', second]));
    }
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
    await scenario('automatically detects a PDF and needs only one translation click', async page => {
      assert.equal(await page.locator(selector.source).inputValue(), 'auto');
      await chooseFile(page, await makePdf([french]));
      await shows(page, selector.pair, 'Detected source language: French.');
      await begin(page);
      await done(page);
      assert.deepEqual(await page.evaluate(() => window.translationSources), ['fr']);
      await page.locator('#pdfTranslationOriginal').click();
      assert.equal(await page.locator(selector.text).getAttribute('lang'), 'fr');
    }, { mode: 'detect' });
    await scenario('looks beyond the first page before selecting a source language', async page => {
      await chooseFile(page, await makePdf([...Array(9).fill(english), french]));
      await shows(page, selector.pair, /Choose it manually/);
      assert(await page.locator(buttons.translate).isDisabled());
      const samples = await page.evaluate(() => window.detectionSamples);
      assert.equal(samples.length, 5);
      assert.match(samples.at(-1), /résultats/);
      await page.locator(selector.source).selectOption('fr');
      await begin(page);
      await done(page);
    }, { mode: 'detect' });
    await scenario('does not guess the language of a short PDF', async page => {
      await chooseFile(page, await makePdf(['ABC 123']));
      await shows(page, selector.pair, /Choose it manually/);
      assert.deepEqual(await page.evaluate(() => window.detectionSamples), []);
      assert(await page.locator(buttons.translate).isDisabled());
    }, { mode: 'detect' });
    await scenario('asks for a manual language at low confidence', async page => {
      await chooseFile(page, await makePdf([english]));
      await shows(page, selector.pair, /Choose it manually/);
      assert(await page.locator(buttons.translate).isDisabled());
    }, { mode: 'detectUncertain' });
    await scenario('manual translation stays available if the detector cannot start', async page => {
      await chooseFile(page, await makePdf([english]));
      await shows(page, selector.pair, /Choose it manually/);
      await page.locator(selector.source).selectOption('en');
      await begin(page);
      await done(page);
    }, { mode: 'detectUnavailable' });
    await scenario('detects the language again when the document changes', async page => {
      await chooseFile(page, await makePdf([french]));
      await shows(page, selector.pair, 'Detected source language: French.');
      await chooseFile(page, await makePdf([english], 'new.pdf'));
      await shows(page, selector.pair, 'Detected source language: English.');
      await begin(page);
      await done(page);
      assert.deepEqual(await page.evaluate(() => window.translationSources), ['en']);
    }, { mode: 'detect' });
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
    await scenario('exports a PDF within the original line bounds while keeping the image in place', async page => {
      const pdf = await PDFDocument.create();
      const sheet = pdf.addPage([430, 520]);
      const photo = await pdf.embedJpg(await readFile(new URL('../fixtures/merge_exif_rot6.jpg', import.meta.url)));
      sheet.drawText('Quarterly sales and revenue report', { size: 17, x: 38, y: 454 });
      sheet.drawImage(photo, { x: 44, y: 220, width: 136, height: 110 });
      const buffer = Buffer.from(await pdf.save());
      await select(page, { name: 'artwork.pdf', mimeType: 'application/pdf', buffer });
      await begin(page);
      await done(page);
      const [file] = await Promise.all([page.waitForEvent('download'), page.locator(buttons.pdf).click()]);
      assert.equal(file.suggestedFilename(), 'artwork-es.pdf');
      const output = await readFile(await file.path());
      const [source, result] = await page.evaluate(async ({ before, after }) => {
        const { loadPdfJs } = await import('/js/pdfjsLoader.js');
        await loadPdfJs();
        return Promise.all([before, after].map(async encoded => {
          const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
          const task = window.pdfjsLib.getDocument({ data: bytes, isEvalSupported: false });
          try {
            const pdf = await task.promise;
            const first = await pdf.getPage(1);
            const view = first.getViewport({ scale: 1 });
            const canvas = document.createElement('canvas');
            canvas.width = view.width;
            canvas.height = view.height;
            const context = canvas.getContext('2d');
            await first.render({ canvasContext: context, viewport: view }).promise;
            const image = context.getImageData(44, 190, 136, 110).data;
            const pixel = Array.from(image);
            const { items } = await first.getTextContent();
            const block = items.find(item => item.str?.trim());
            return { count: pdf.numPages, size: [view.width, view.height], text: block.str, origin: block.transform.slice(4), pixel };
          } finally { await task.destroy(); }
        }));
      }, { before: buffer.toString('base64'), after: output.toString('base64') });
      assert.deepEqual(result.size, source.size);
      assert.equal(result.count, source.count);
      assert.deepEqual(result.origin, source.origin);
      assert.equal(result.text, 'Ventas del trimestre');
      assert.deepEqual(result.pixel, source.pixel);
    }, { mode: 'layout' });
    // Chinese has no spaces: split on spaces, "1. 在棋盘上…" was "1." alone on the
    // first line and the whole sentence on the second (2026-12-22)
    await scenario('lays a Chinese translation over both lines of a wrapped numbered item', async page => {
      const pdf = await PDFDocument.create();
      const sheet = pdf.addPage([430, 520]);
      const bold = await pdf.embedFont(StandardFonts.HelveticaBold), regular = await pdf.embedFont(StandardFonts.Helvetica);
      sheet.drawText('1.', { font: bold, size: 12, x: 32, y: 460 });
      sheet.drawText('Arrange the queen, bishop, knight and rook so that they', { font: regular, size: 12, x: 48, y: 460 });
      sheet.drawText('do not attack each other.', { font: regular, size: 12, x: 48, y: 445 });
      await select(page, { name: 'chess.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
      await page.locator(selector.target).selectOption('zh');
      await begin(page);
      await done(page);
      const [file] = await Promise.all([page.waitForEvent('download'), page.locator(buttons.pdf).click()]);
      const output = await readFile(await file.path());
      const lines = await page.evaluate(async encoded => {
        const { loadPdfJs } = await import('/js/pdfjsLoader.js');
        await loadPdfJs();
        const task = window.pdfjsLib.getDocument({ data: Uint8Array.from(atob(encoded), char => char.charCodeAt(0)), isEvalSupported: false });
        try {
          const { items } = await (await (await task.promise).getPage(1)).getTextContent();
          const rows = {};
          for (const item of items) if (item.str.trim()) rows[Math.round(item.transform[5])] = (rows[Math.round(item.transform[5])] || '') + item.str;
          return Object.entries(rows).sort((a, b) => b[0] - a[0]).map(([, text]) => text);
        } finally { await task.destroy(); }
      }, output.toString('base64'));
      assert.equal(lines.length, 2, JSON.stringify(lines));
      assert.match(lines[0], /1\.\s*在棋盘上/u, JSON.stringify(lines));
      assert.match(lines[1], /\p{Script=Han}/u, JSON.stringify(lines));
      assert.doesNotMatch(lines[1], /^[、，。]/u, JSON.stringify(lines));
    }, { mode: 'cjk' });
    // A line of the translation with no Chinese character but a Chinese full stop
    // ("Goofy and John。"): the Latin font lacks 。 and the whole PDF was refused;
    // a digit among Chinese characters came back as 盬 and failed the check after
    // writing (the owner's olympiad through Chrome's real model, ru → zh, 2026-12-23)
    await scenario('a translated line in Latin letters ending with a Chinese full stop, and a digit among Chinese characters, still give a PDF', async page => {
      const pdf = await PDFDocument.create();
      const sheet = pdf.addPage([430, 520]);
      const font = await pdf.embedFont(StandardFonts.Helvetica);
      sheet.drawText('1. Arrange the queen, bishop, knight and rook so that they', { font, size: 12, x: 32, y: 460 });
      sheet.drawText('do not attack each other.', { font, size: 12, x: 32, y: 445 });
      await select(page, { name: 'names.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
      await page.locator(selector.target).selectOption('zh');
      await begin(page);
      await done(page);
      const [file] = await Promise.all([page.waitForEvent('download'), page.locator(buttons.pdf).click()]);
      assert.match(file.suggestedFilename(), /\.pdf$/, file.suggestedFilename());
      const output = await readFile(await file.path());
      const text = await page.evaluate(async encoded => {
        const { loadPdfJs } = await import('/js/pdfjsLoader.js');
        await loadPdfJs();
        const task = window.pdfjsLib.getDocument({ data: Uint8Array.from(atob(encoded), char => char.charCodeAt(0)), isEvalSupported: false });
        try { const { items } = await (await (await task.promise).getPage(1)).getTextContent(); return items.map(item => item.str).join(''); }
        finally { await task.destroy(); }
      }, output.toString('base64'));
      assert.match(text.replace(/\s/g, ''), /John。/u, text);
      // a digit among Chinese characters stays a digit (fontkit laid it out as 盬 in the Chinese font)
      assert.match(text.replace(/\s/g, ''), /有4只猫/u, text);
    }, { mode: 'cjkLatin' });
    // A numbered item in two fonts ("1." bold) whose sentence wraps onto the next line:
    // refused before (2026-12-22, the owner's worksheet) — now one paragraph, laid back over both lines
    await scenario('exports a numbered item in two fonts whose sentence wraps onto the next line', async page => {
      const pdf = await PDFDocument.create();
      const sheet = pdf.addPage([430, 520]);
      const bold = await pdf.embedFont(StandardFonts.HelveticaBold), regular = await pdf.embedFont(StandardFonts.Helvetica);
      sheet.drawText('1.', { font: bold, size: 12, x: 32, y: 460 });
      sheet.drawText('Arrange the queen, bishop, knight and rook so that they', { font: regular, size: 12, x: 48, y: 460 });
      sheet.drawText('do not attack each other.', { font: regular, size: 12, x: 48, y: 445 });
      await select(page, { name: 'chess.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
      await begin(page);
      await done(page);
      const [file] = await Promise.all([page.waitForEvent('download'), page.locator(buttons.pdf).click()]);
      const calls = await page.evaluate(() => window.translationCalls);
      assert(calls.some(text => /they do not attack each other/.test(text)), JSON.stringify(calls));
      const output = await readFile(await file.path());
      const text = await page.evaluate(async encoded => {
        const { loadPdfJs } = await import('/js/pdfjsLoader.js');
        await loadPdfJs();
        const task = window.pdfjsLib.getDocument({ data: Uint8Array.from(atob(encoded), char => char.charCodeAt(0)), isEvalSupported: false });
        try { const { items } = await (await (await task.promise).getPage(1)).getTextContent(); return items.map(item => item.str).join(' '); }
        finally { await task.destroy(); }
      }, output.toString('base64'));
      assert.match(text, /Coloca la reina/);
      assert.match(text, /entre sí/);
      assert.doesNotMatch(text, /attack/);
    }, { mode: 'paragraph' });
    // The owner's own try (2026-12-22): a file dragged in or handed over from the
    // homepage gets no tap, so Chrome won't start the detector — the language
    // comes from the alphabet; "4х4" (Cyrillic х) reaches the translator as 4×4;
    // the translated PDF is the main button
    await scenario('names Russian from the alphabet when the detector cannot start, keeps 4×4, offers PDF first', async page => {
      const buffer = await readFile(new URL('../fixtures/translate/ru-worksheet.pdf', import.meta.url));
      await select(page, { name: 'worksheet.pdf', mimeType: 'application/pdf', buffer });
      await shows(page, selector.pair, /from the alphabet: Russian/);
      assert.equal(await page.locator(selector.source).inputValue(), 'auto');
      await begin(page);
      await done(page);
      const calls = await page.evaluate(() => window.translationCalls);
      assert(calls.some(text => text.includes('4×4')), JSON.stringify(calls));
      assert(!calls.some(text => /4\s*[хx]\s*4/u.test(text)), JSON.stringify(calls));
      assert(await page.locator(buttons.pdf).evaluate(el => el.classList.contains('translation-primary')));
      assert(!(await page.locator(buttons.download).evaluate(el => el.classList.contains('translation-primary'))));
      const order = await page.locator('#successCard button').evaluateAll(els => els.map(el => el.id));
      assert(order.indexOf('pdfTranslationDownloadPdf') < order.indexOf('pdfTranslationDownload'), order.join());
    }, { mode: 'detectUnavailable' });
    // The owner's ru → ar try (2026-12-22): the preview and TXT showed "…друг" / "друга."
    // apart, and Download PDF was offered first, then said the layout couldn't be kept
    await scenario('joins a sentence wrapped under its numbered item; an Arabic target offers TXT, not PDF', async page => {
      const buffer = await readFile(new URL('../fixtures/translate/ru-worksheet.pdf', import.meta.url));
      await select(page, { name: 'worksheet.pdf', mimeType: 'application/pdf', buffer });
      await page.locator(selector.source).selectOption('ru');
      await page.locator(selector.target).selectOption('ar');
      await begin(page);
      await done(page);
      const calls = await page.evaluate(() => window.translationCalls);
      assert(calls.some(text => /так, чтобы они не били друг друга\./.test(text)), JSON.stringify(calls));
      assert(!calls.some(text => /^они не били/.test(text.trim())), JSON.stringify(calls));
      assert(await page.locator(buttons.pdf).isDisabled());
      await shows(page, '#pdfTranslationPdfNote', /right-to-left/);
      assert(await page.locator(buttons.download).evaluate(el => el.classList.contains('translation-primary')));
    });
    await scenario('keeps TXT available when translated text will not fit its source line', async page => {
      await select(page, await makePdf([first]));
      await begin(page);
      await done(page);
      await page.locator(buttons.pdf).click();
      await shows(page, '#pdfTranslationPdfNote', /could not preserve the layout on page 1/i);
      assert(!(await page.locator(buttons.download).isDisabled()));
    }, { mode: 'longLayout' });
    await scenario('runs the shared OCR on a scanned page in a mixed file', async page => {
      const encoded = await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = 1160;
        canvas.height = 1450;
        const context = canvas.getContext('2d');
        context.fillStyle = 'white';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.fillStyle = 'black';
        context.font = 'bold 36px sans-serif';
        [
          'The meeting begins at nine in the morning.',
          'Bring the quarterly revenue and sales report.',
          'The project team will review all regional results.',
          'Please send questions before the meeting.',
          'We will publish the final schedule next month.',
          'The department will meet again on Monday.',
        ].forEach((text, index) => context.fillText(text, 80, 150 + index * 80));
        return canvas.toDataURL();
      });
      const pdf = await PDFDocument.create();
      pdf.addPage([430, 520]).drawText('This is a digital overview of the meeting agenda.', { x: 38, y: 454 });
      const scan = await pdf.embedPng(encoded);
      pdf.addPage([430, 520]).drawImage(scan, { x: 0, y: 0, width: 430, height: 520 });
      await select(page, { name: 'mixed.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
      await page.locator(buttons.translate).click({ timeout: 90000 });
      await done(page);
      await page.locator('#pdfTranslationNext').click();
      await shows(page, selector.text, /quarterly revenue and sales report/i);
      assert(await page.locator(buttons.pdf).isDisabled());
      await shows(page, '#pdfTranslationPdfNote', /Text on scanned pages is part of the image/);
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
