import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
const xml = `<?xml version="1.0"?>
<scene title="NativeParams" width="1080" height="1080" totalTime="2000" fps="30" bgcolor="#ff101010">
  <shape id="1" startTime="0" endTime="2000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="200,200"/></transform><fillColor value="#ffff0000"/><property name="size" type="vec2" value="80,80"/>
    <effect id="com.alightcreative.effects.hueshift"><property name="hue" value="120"/></effect>
  </shape>
  <shape id="2" startTime="0" endTime="2000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="540,200"/></transform><fillColor value="#ff808080"/><property name="size" type="vec2" value="80,80"/>
    <effect id="com.alightcreative.effects.exposure"><property name="exposure" value="2"/></effect>
  </shape>
  <shape id="3" startTime="0" endTime="2000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="880,200"/></transform><fillColor value="#ff808080"/><property name="size" type="vec2" value="80,80"/>
    <effect id="com.alightcreative.effects.threshold"><property name="threshold" value="0.8"/></effect>
  </shape>
  <shape id="4" startTime="0" endTime="2000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="200,500"/></transform><fillColor value="#ffff00ff"/><property name="size" type="vec2" value="50,50"/>
    <effect id="com.alightcreative.effects.oscillate2"><property name="mag" value="120"/><property name="freq" value="3"/><property name="type" value="0"/><property name="angle" value="0"/></effect>
  </shape>
</scene>`;
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
const errs = []; page.on('pageerror', (e) => errs.push(e.message));
await page.goto('http://localhost:8000/', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(400);
await page.locator('#fileInput').setInputFiles({ name: 'np.xml', mimeType: 'text/xml', buffer: Buffer.from(xml) });
await page.waitForFunction(() => document.getElementById('overlay').hidden && document.querySelector('#sceneInfo .title')?.textContent === 'NativeParams', null, { timeout: 30000 });
const sampleAt = (ms) => page.evaluate((t) => {
  const r = document.getElementById('timeRange'); r.value = String(t); r.dispatchEvent(new Event('input', { bubbles: true }));
  const cv = document.getElementById('canvas'); const tmp = document.createElement('canvas'); tmp.width = cv.width; tmp.height = cv.height;
  const cx = tmp.getContext('2d', { willReadFrequently: true }); cx.drawImage(cv, 0, 0);
  const px = (sx, sy) => Array.from(cx.getImageData(Math.round(sx / 1080 * cv.width), Math.round(sy / 1080 * cv.height), 1, 1).data);
  let sumX = 0, cnt = 0;
  for (let y = 0; y < tmp.height; y++) for (let x = 0; x < tmp.width; x++) { const d = cx.getImageData(x, y, 1, 1).data; if (d[0] > 200 && d[2] > 200 && d[1] < 60) { sumX += x / tmp.width * 1080; cnt++; } }
  return { hue: px(200, 200), exp: px(540, 200), thr: px(880, 200), oscX: cnt ? sumX / cnt : null };
}, ms);
const a = await sampleAt(0);
const b = await sampleAt(120);
console.log(JSON.stringify({ a, b }), 'errs', errs);
assert.equal(errs.length, 0);
assert(a.hue[2] > 200 && a.hue[0] < 80, `hue shift +120 uses radians(-hue) so red becomes blue got ${JSON.stringify(a.hue)}`);
assert(a.exp[0] > 220 && a.exp[1] > 220, `exposure +2 on mid gray should be bright got ${JSON.stringify(a.exp)}`);
assert(a.thr[0] < 80, `threshold 0.8 on mid gray should cut to dark got ${JSON.stringify(a.thr)}`);
assert(a.oscX !== null && b.oscX !== null && Math.abs(a.oscX - b.oscX) > 10, `oscillate2 should move via converted mag/freq got ${a.oscX}, ${b.oscX}`);
await browser.close();
console.log('native-params pass');
