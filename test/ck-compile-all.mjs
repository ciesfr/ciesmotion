import { chromium } from 'playwright-core';
import fs from 'fs';
const files = fs.readdirSync('public/effects').filter(f => f.endsWith('.json') && f !== 'foreign.json' && f !== 'index.json');
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.goto('http://localhost:8000/', { waitUntil: 'domcontentloaded' });
const r = await page.evaluate(async (files) => {
  await new Promise((res, rej) => { const s = document.createElement('script'); s.src = '/ck/canvaskit.js'; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
  const CK = await window.CanvasKitInit({ locateFile: (f) => '/ck/' + f });
  const fail = [], ok = [];
  for (const f of files) {
    try {
      const d = await (await fetch('/effects/' + f)).json();
      if (!d.sksl) continue;
      const sksl = d.sksl.replace(/\bsample\s*\(\s*([A-Za-z_]\w*)\s*,/g, '$1.eval(');
      let err = '';
      const rt = CK.RuntimeEffect.Make(sksl, (e) => { err = e; });
      if (rt) { ok.push(f); rt.delete(); } else fail.push([f, String(err).split('\n')[0]]);
    } catch (e) { fail.push([f, String(e).slice(0, 100)]); }
  }
  return { ok: ok.length, fail };
}, files);
console.log(JSON.stringify(r, null, 1));
await browser.close();
