// vertical-ja.pdf: Japanese written top to bottom, columns right to left
// (CSS writing-mode: vertical-rl, printed by Chromium — one item a character),
// under a title written across. Noto Sans JP (OFL, js/vendor/noto).
// Run from the repo root: node tests/fixtures/pdf2word/make-vertical.mjs
import { chromium } from 'playwright';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const font = path.join(here, '..', '..', '..', 'js', 'vendor', 'noto', 'notosansjp-v56.ttf');
const PARAS = [
  '皆さん、今学期の春の運動会は四月十五日に学校の校庭で行われますので、早めに準備してください。',
  '競技は徒競走、走り幅跳び、走り高跳び、リレーで、各クラスから少なくとも五人が参加します。',
  'ご不明な点は体育係の山田先生までお問い合わせください。よい春をお過ごしください。',
];
const browser = await chromium.launch();
const page = await browser.newPage();
const html = path.join(os.tmpdir(), `vertical-ja-${process.pid}.html`);   // a file page may load the font from disk
fs.writeFileSync(html, `<html lang="ja"><style>@font-face { font-family: N; src: url("file://${font}"); } body { font-family: N; margin: 40px; }</style><body>
  <h1 style="font-size:22px;margin:0 0 16px">春の行事のお知らせ</h1>
  <div style="writing-mode:vertical-rl;height:420px;font-size:18px;line-height:1.8">${PARAS.map(p => `<p style="margin:0 0 0 12px">${p}</p>`).join('')}</div>
</body></html>`);
await page.goto(`file://${html}`, { waitUntil: 'load' });
await page.evaluate(() => document.fonts.ready);
await page.pdf({ path: path.join(here, 'vertical-ja.pdf'), width: '595px', height: '640px' });
await browser.close();
fs.rmSync(html);
