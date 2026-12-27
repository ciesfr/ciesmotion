import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
const xml = `<?xml version="1.0"?>
<scene title="TextMask" width="1080" height="1080" totalTime="1000" fps="30" bgcolor="#ff101010">
  <shape id="1" startTime="0" endTime="1000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="540,540"/></transform><fillColor value="#ff2266ff"/><property name="size" type="vec2" value="300,200"/>
  </shape>
  <text id="2" blending="mask" startTime="0" endTime="1000" fillType="color" size="160" font="sans-serif" wrapWidth="600" align="center">
    <transform><location value="540,540"/></transform><fillColor value="#ffffffff"/><content>O</content>
  </text>
</scene>`;
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
await page.goto('http://localhost:8000/', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(400);
await page.locator('#fileInput').setInputFiles({ name: 'tm.xml', mimeType: 'text/xml', buffer: Buffer.from(xml) });
await page.waitForFunction(() => document.getElementById('overlay').hidden && document.querySelector('#sceneInfo .title')?.textContent === 'TextMask', null, { timeout: 30000 });
await page.waitForTimeout(300);
const res = await page.evaluate(() => {
  const cv = document.getElementById('canvas'); const t = document.createElement('canvas'); t.width = cv.width; t.height = cv.height;
  const cx = t.getContext('2d', { willReadFrequently: true }); cx.drawImage(cv, 0, 0);
  let blue = 0, minX = 1e9, maxX = -1, minY = 1e9, maxY = -1;
  for (let y = 0; y < t.height; y++) for (let x = 0; x < t.width; x++) {
    const d = cx.getImageData(x, y, 1, 1).data;
    if (d[2] > 200 && d[0] < 80) { blue++; const sx = x / t.width * 1080, sy = y / t.height * 1080; minX = Math.min(minX, sx); maxX = Math.max(maxX, sx); minY = Math.min(minY, sy); maxY = Math.max(maxY, sy); }
  }
  const px = (sx, sy) => Array.from(cx.getImageData(Math.round(sx / 1080 * t.width), Math.round(sy / 1080 * t.height), 1, 1).data);
  return { blue, box: [Math.round(minX), Math.round(minY), Math.round(maxX), Math.round(maxY)], center: px((minX + maxX) / 2, (minY + maxY) / 2), leftStroke: px(minX + 15, (minY + maxY) / 2) };
});
console.log(JSON.stringify(res));
assert(res.blue > 1000 && res.blue < 30000, `mask should limit blue rect area, got ${res.blue}`);
assert(res.center[2] < 100, `center of O should be hollow/transparent, got ${JSON.stringify(res.center)}`);
assert(res.leftStroke[2] > 200, `left stroke of O should show blue layer, got ${JSON.stringify(res.leftStroke)}`);
await browser.close();
console.log('textmask pass');
