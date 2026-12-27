import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';

const xml = `<?xml version="1.0"?>
<scene title="ShapingTest" width="1080" height="1080" totalTime="2000" fps="30" bgcolor="#ff101010">
  <text id="1" startTime="0" endTime="2000" fillType="color" size="60" font="sans-serif" wrapWidth="900" align="center">
    <transform><location value="540,120"/></transform><fillColor value="#ffffffff"/><content>مرحبا بالعالم</content>
  </text>
  <text id="2" startTime="0" endTime="2000" fillType="color" size="70" font="googlefonts?name=Inter&amp;weight=400" wrapWidth="900" align="center">
    <transform><location value="540,270"/></transform><fillColor value="#ffffffff"/><content>office fine</content>
  </text>
  <text id="3" startTime="0" endTime="2000" fillType="color" size="50" font="googlefonts?name=Inter&amp;weight=400" wrapWidth="900" align="center">
    <transform><location value="270,430"/></transform><fillColor value="#ffffffff"/><content>WEIGHT</content>
    <effect id="com.alightcreative.effects.fontweight"><property name="weight" value="200"/></effect>
  </text>
  <text id="4" startTime="0" endTime="2000" fillType="color" size="50" font="googlefonts?name=Inter&amp;weight=400" wrapWidth="900" align="center">
    <transform><location value="790,430"/></transform><fillColor value="#ffffffff"/><content>WEIGHT</content>
    <effect id="com.alightcreative.effects.fontweight"><property name="weight" value="900"/></effect>
  </text>
  <text id="5" startTime="0" endTime="2000" fillType="color" size="36" font="sans-serif" wrapWidth="1200" align="left">
    <transform><location value="700,600"/></transform><fillColor value="#ff44ddff"/><content>SPACING</content>
    <effect id="com.alightcreative.effects.textspacing"><property name="letterspacing" value="0.6"/><property name="linespacing" value="1"/></effect>
  </text>
  <text id="6" startTime="0" endTime="2000" fillType="color" size="48" font="sans-serif" wrapWidth="500" align="left">
    <transform><location value="450,780"/></transform><fillColor value="#ffffcc33"/><content>ABCDEFGHIJ</content>
    <effect id="com.alightcreative.effects.textprogress"><property name="start" value="0"/><property name="end" value="0.5"/></effect>
  </text>
</scene>`;
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
const errs = []; page.on('pageerror', (e) => errs.push(e.message));
await page.goto('http://localhost:8000/', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(400);
await page.locator('#fileInput').setInputFiles({ name: 'shape.xml', mimeType: 'text/xml', buffer: Buffer.from(xml) });
await page.waitForFunction(() => document.getElementById('overlay').hidden && document.querySelector('#sceneInfo .title')?.textContent === 'ShapingTest', null, { timeout: 30000 });
await page.waitForTimeout(400);
await page.locator('#canvas').screenshot({ path: '/data/tmp/shaping-test.png' });
const m = await page.evaluate(() => {
  const cv = document.getElementById('canvas'); const t = document.createElement('canvas'); t.width = cv.width; t.height = cv.height;
  const cx = t.getContext('2d', { willReadFrequently: true }); cx.drawImage(cv, 0, 0);
  const band = (x0, y0, x1, y1) => { let count = 0, minX = 1e9, maxX = -1; const bx0 = Math.floor(x0 / 1080 * t.width), by0 = Math.floor(y0 / 1080 * t.height), bx1 = Math.ceil(x1 / 1080 * t.width), by1 = Math.ceil(y1 / 1080 * t.height); for (let y = by0; y < by1; y++) for (let x = bx0; x < bx1; x++) { const d = cx.getImageData(x, y, 1, 1).data; if (d[0] + d[1] + d[2] > 160) { count++; const sx = x / t.width * 1080; minX = Math.min(minX, sx); maxX = Math.max(maxX, sx); } } return { count, w: maxX > minX ? maxX - minX : 0, minX, maxX }; };
  return { ar: band(150, 50, 930, 190), lig: band(100, 200, 980, 340), light: band(80, 370, 460, 490), heavy: band(610, 370, 980, 490), spacing: band(60, 550, 1080, 660), prog: band(150, 710, 1050, 840), info: document.getElementById('sceneInfo').innerText };
});
console.log(JSON.stringify({ ...m, info: m.info.replace(/\n/g, ' | ').slice(0, 180) }), 'errs', errs);
assert.equal(errs.length, 0);
assert(m.ar.count > 500, 'Arabic text should render connected glyphs');
assert(m.lig.count > 300, 'ligature text should render');
assert(m.heavy.count > m.light.count * 1.5, `heavy weight (${m.heavy.count}) should exceed light (${m.light.count})`);
assert(m.spacing.w > 650, `em letter spacing 0.6 should spread SPACING width, got ${m.spacing.w}`);
assert(m.prog.w < 650 && m.prog.w > 350, `cursor textprogress 0.5 should show about half the characters, got width ${m.prog.w}`);
assert(m.info.includes('All effects previewed'));
await browser.close();
console.log('shaping-xml pass');
