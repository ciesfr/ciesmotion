#!/usr/bin/env node
// Renders reference (AbsentMotion C++ rules) vs the live website preview at requested timestamps
// and writes PNG pairs plus an HTML comparison report.
// Usage: node tools/compare-preset.mjs [outDir] [comma-separated-ms]
// Env: COMPARE_URL (default http://localhost:8000/compare.html)
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const outDir = process.argv[2] || 'comparison-out';
const url = process.env.COMPARE_URL || 'http://localhost:8000/compare.html';
const customMs = process.argv[3] ? process.argv[3].split(',').map(Number).filter(Number.isFinite) : null;

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const withTimeout = (p, ms, label) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(label + ' timed out after ' + ms + 'ms')), ms))]);

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--autoplay-policy=no-user-gesture-required'] });
try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  page.on('pageerror', e => console.error('PAGEERROR', e.message));
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await withTimeout(page.waitForFunction(() => window.compareApi && (window.compareApi.ready() || document.getElementById('compareStatus').classList.contains('err')), null, { timeout: 120000 }), 125000, 'reference build');
  const checkErr = async (phase) => {
    const s = await page.evaluate(() => ({ cls: document.getElementById('compareStatus').className, text: document.getElementById('compareStatus').textContent }));
    if (s.cls === 'err') throw new Error(phase + ': ' + s.text);
  };
  await checkErr('reference');
  await withTimeout(page.waitForFunction(() => document.getElementById('compareStatus').textContent.startsWith('Loaded') || document.getElementById('compareStatus').classList.contains('err'), null, { timeout: 300000 }), 305000, 'website load');
  await checkErr('website load');
  const totalTime = await page.evaluate(() => Number(document.getElementById('timeRange').max) || 23015);

  const times = customMs || (() => {
    const set = new Set();
    for (let t = 0; t <= 2000; t += 100) set.add(t);
    for (let t = 883; t <= 1600; t += 25) set.add(t);
    for (let t = 2500; t <= totalTime; t += 500) set.add(t);
    return [...set].sort((a, b) => a - b);
  })();

  const rows = [];
  for (const t of times) {
    const t0 = Date.now();
    const r = await withTimeout(page.evaluate((ms) => window.compareApi.captureAt(ms), t), 60000, 'captureAt(' + t + ')');
    const safe = String(Math.round(t)).padStart(5, '0');
    fs.writeFileSync(path.join(outDir, `ref-${safe}.png`), Buffer.from(r.ref.split(',')[1], 'base64'));
    fs.writeFileSync(path.join(outDir, `site-${safe}.png`), Buffer.from(r.site.split(',')[1], 'base64'));
    fs.writeFileSync(path.join(outDir, `diff-${safe}.png`), Buffer.from(r.diff.split(',')[1], 'base64'));
    rows.push({ timeMs: t, counts: r.counts, missing: r.rows.filter(x => x.status === 'missing'), wrong: r.rows.filter(x => x.status === 'wrong') });
    console.log(`t=${t}ms (${Date.now() - t0}ms) missing=${r.counts.missing || 0} wrong=${r.counts.wrong || 0} partial=${r.counts.partial || 0} ok=${r.counts.ok || 0}`);
  }

  const worst = rows.slice().sort((a, b) => (b.counts.missing || 0) - (a.counts.missing || 0)).slice(0, 15);
  const worstSet = new Set(worst.map(w => w.timeMs));
  const showcase = rows.filter(r => worstSet.has(r.timeMs) || (r.timeMs >= 880 && r.timeMs <= 1250)).slice(0, 24);

  const cardHtml = showcase.map(r => {
    const p = String(Math.round(r.timeMs)).padStart(5, '0');
    return `<div class="card"><div>Time <b>${r.timeMs} ms</b> · missing <span class="badge">${r.counts.missing || 0}</span> · wrong ${r.counts.wrong || 0}</div><div><img src="ref-${p}.png" /><img src="site-${p}.png" /><img src="diff-${p}.png" /></div></div>`;
  }).join('\n');

  const html = `<!doctype html><meta charset="utf-8"><title>Reference vs website comparison report</title>
<style>body{margin:0;background:#11131a;color:#eef;font:13px system-ui;padding:16px}h1{font-size:20px}table{width:100%;border-collapse:collapse;margin:12px 0}td,th{padding:5px 8px;border-bottom:1px solid #2a2e40;text-align:left}tr:hover td{background:#22283a}.card{background:#1a1e2a;border:1px solid #2c3145;border-radius:10px;padding:10px;margin:14px 0}.card img{width:32%;aspect-ratio:1;background:#000;object-fit:contain}.badge{color:#ff758e;font-weight:700}</style>
<h1>Reference vs website comparison</h1>
<p>Preset: somebody to you - @prstfaiz · ${rows.length} timestamps compared · each card shows <b>Reference | Website | Difference</b>.</p>
<table><thead><tr><th>Time (ms)</th><th>Missing</th><th>Wrong content</th><th>Partial</th><th>OK</th><th>Missing layer IDs</th></tr></thead><tbody>
${rows.map(r => `<tr><td>${r.timeMs}</td><td class="badge">${r.counts.missing || 0}</td><td>${r.counts.wrong || 0}</td><td>${r.counts.partial || 0}</td><td>${r.counts.ok || 0}</td><td>${r.missing.map(m => String(m.id) + ' (' + String(m.label).replace(/</g, '&lt;') + ')').join(', ')}</td></tr>`).join('')}
</tbody></table>
<h2>Worst timestamps and first-second frames</h2>
${cardHtml}
`;
  fs.writeFileSync(path.join(outDir, 'report.html'), html);
  fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(rows.map(r => ({ timeMs: r.timeMs, counts: r.counts, missingIds: r.missing.map(m => m.id), wrongIds: r.wrong.map(w => w.id) })), null, 2));

  console.log('Compared', rows.length, 'timestamps. Top missing counts:');
  for (const w of worst.slice(0, 12)) console.log(`  t=${w.timeMs}ms missing=${w.counts.missing || 0} wrong=${w.counts.wrong || 0} ids=${w.missing.map(m => m.id).slice(0, 8).join(',')}`);
  console.log('Report:', path.join(outDir, 'report.html'));
} finally {
  await browser.close();
}
process.exit(0);
