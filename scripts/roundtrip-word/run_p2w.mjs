// node run_p2w.mjs <base> <out-dir> <pdf>… — each PDF through the real PDF→Word page (default mode); saves <name>.docx
import { chromium } from '/Users/murodjon/pdfree33/pdfree33/node_modules/playwright/index.mjs';
import fs from 'fs'; import path from 'path';
const [base, out, ...files] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
for (const f of files) {
  const ctx = await b.newContext({ serviceWorkers: 'block' }); const p = await ctx.newPage();
  await p.addInitScript(() => { window.__x = null; const o = URL.createObjectURL.bind(URL);
    URL.createObjectURL = x => { if (x instanceof Blob && /word|document|zip/.test(x.type)) window.__x = x; return o(x); }; });
  await p.goto(base + '/pdf-to-word/', { waitUntil: 'load' });
  await p.setInputFiles('#fileInput', f); await p.waitForTimeout(1500);
  await p.click('#mergeBtn');
  const t0 = Date.now();
  try {
    await p.waitForFunction(() => window.__x, null, { timeout: 300000 });
    const b64 = await p.evaluate(async () => { const u = new Uint8Array(await window.__x.arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); });
    fs.writeFileSync(path.join(out, path.basename(f, '.pdf') + '.docx'), Buffer.from(b64, 'base64'));
    console.log('ok', path.basename(f), ((Date.now() - t0) / 1000).toFixed(1) + 's');
  } catch (e) { console.log('FAIL', path.basename(f), e.message.slice(0, 80)); }
  await ctx.close();
}
await b.close();
