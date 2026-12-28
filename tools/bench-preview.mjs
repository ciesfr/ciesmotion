import { chromium } from 'playwright-core';
import fs from 'node:fs';

const URL = process.env.BENCH_URL || 'http://localhost:8000/';
const ZIP = process.env.BENCH_ZIP || '/tmp/preset-pkg.zip';
const THROTTLE = Number(process.env.BENCH_CPU || 4);

function pct(sorted, p) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i];
}

const browser = await chromium.launch({
  executablePath: '/usr/bin/chromium',
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--autoplay-policy=no-user-gesture-required'],
});
try {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  await context.addInitScript(() => {
    try {
      Object.defineProperty(navigator, 'deviceMemory', { get: () => 2 });
      Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => 4 });
    } catch { }
  });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE });
  const responses = [];
  page.on('response', (r) => {
    try {
      const url = r.url();
      if (new globalThis.URL(url).origin !== new globalThis.URL(URL).origin) return;
      responses.push({ url, bytes: Number(r.headers()['content-length'] || 0), enc: r.headers()['content-encoding'] || '' });
    } catch { }
  });

  const tCold = performance.now();
  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.getElementById('overlay')?.hidden && document.querySelector('#sceneInfo .title')?.textContent === 'Demo Template', null, { timeout: 120000 });
  const demoColdMs = Math.round(performance.now() - tCold);
  const demoMeta = await page.evaluate(() => ({
    mobile: matchMedia('(pointer:coarse)').matches,
    memory: navigator.deviceMemory,
    quality: localStorage.getItem('oms_preview_quality'),
    canvaskit: [...document.scripts].some((s) => s.src.includes('canvaskit')),
    canvas: (() => { const cv = document.querySelector('#canvasBox canvas:not(#canvas)'); return cv ? cv.width : 0; })(),
  }));
  const loadBytes = responses.reduce((a, r) => a + r.bytes, 0);
  const origin = new globalThis.URL(URL).origin;
  const biggest = responses.slice().sort((a, b) => b.bytes - a.bytes).slice(0, 6).map((r) => ({ url: r.url.replace(origin, ''), bytes: r.bytes, enc: r.enc }));

  let presetColdMs = null;
  let presetBytes = 0;
  let frames = null;
  if (fs.existsSync(ZIP)) {
    const before = responses.length;
    const tPreset = performance.now();
    await page.setInputFiles('#fileInput', { name: 'preset.zip', mimeType: 'application/zip', buffer: fs.readFileSync(ZIP) });
    await page.waitForFunction(() => document.getElementById('overlay')?.hidden && (document.querySelector('#sceneInfo .title')?.textContent || '').includes('somebody') && document.getElementById('sceneInfo')?.innerText.includes('WebGL GPU'), null, { timeout: 240000 });
    presetColdMs = Math.round(performance.now() - tPreset);
    presetBytes = responses.slice(before).reduce((a, r) => a + r.bytes, 0);
    const om = page.frames().find((f) => f.url().includes('openmotion/index.html'));
    frames = {};
    for (const [label, q] of [['full', '1'], ['half', '0.5'], ['quarter', '0.25']]) {
      await page.evaluate((val) => document.querySelector(`#previewQuality [data-quality="${val}"]`)?.click(), q);
      await page.waitForTimeout(500);
      const result = await om.evaluate(async () => {
        const times = [950, 1300, 2000, 4000, 6500, 10000, 15000, 18000];
        const ms = [];
        for (let pass = 0; pass < 2; pass++) {
          for (const t of times) {
            const a = performance.now();
            window.OMBridge._render(t / 1000, false, true);
            ms.push(performance.now() - a);
          }
        }
        const sorted = ms.slice().sort((a, b) => a - b);
        const sum = sorted.reduce((a, b) => a + b, 0);
        return {
          canvas: [window.renderer.canvas.width, window.renderer.canvas.height],
          medianMs: +sorted[Math.floor(sorted.length / 2)].toFixed(1),
          p95Ms: +sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))].toFixed(1),
          meanMs: +(sum / sorted.length).toFixed(1),
          samples: sorted.length,
        };
      });
      frames[label] = result;
    }
  }

  const out = {
    baselineCommit: process.env.BENCH_LABEL || '',
    profile: { viewport: '390x844@2', cpuThrottle: THROTTLE, deviceMemory: 2, hasTouch: true },
    demoColdMs,
    demoMeta,
    loadBytes,
    biggest,
    presetColdMs,
    presetBytes,
    frames,
  };
  console.log(JSON.stringify(out, null, 2));
  if (process.env.BENCH_OUT) fs.writeFileSync(process.env.BENCH_OUT, JSON.stringify(out, null, 2));
} finally {
  await browser.close();
}
process.exit(0);
