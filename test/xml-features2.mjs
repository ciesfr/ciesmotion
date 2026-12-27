import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';

const xml = `<?xml version="1.0"?>
<scene title="ParityExtras" width="1080" height="1080" totalTime="2000" fps="30" bgcolor="#ff101010">
  <shape id="src" startTime="0" endTime="2000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="150,0"/></transform>
    <fillColor value="#ff333333"/><property name="size" type="vec2" value="20,20"/>
  </shape>
  <shape id="linked" startTime="0" endTime="2000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="0,500"><valueLink layer="src" property="location" sourceComponent="0" multiply="1" add="300"/></location></transform>
    <fillColor value="#ffffff00"/><property name="size" type="vec2" value="30,30"/>
  </shape>
  <shape id="grad" startTime="0" endTime="2000" fillType="gradient" mediaFillMode="fill" s=".rect">
    <transform><location value="250,250"/></transform>
    <gradient type="linear" startColor="#ffff0000" endColor="#ff0000ff" start="0,0.5" end="1,0.5"/>
    <border direction="outside"><color value="#ffffffff"/><size value="8"/></border>
    <property name="size" type="vec2" value="100,100"/>
  </shape>
  <shape id="clipBase" startTime="0" endTime="2000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="200,750"/></transform>
    <fillColor value="#ffff0000"/><property name="size" type="vec2" value="100,100"/>
  </shape>
  <shape id="clipTop" clippingMask="true" startTime="0" endTime="2000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="200,750"/></transform>
    <fillColor value="#ff00ff00"/><property name="size" type="vec2" value="25,200"/>
  </shape>
  <shape id="guide" startTime="0" endTime="2000" fillType="color" mediaFillMode="fill" s=".custom">
    <transform><location value="800,800"/></transform>
    <fillColor value="#00000000"/><path d="M -200 40 C -100 -120 100 -120 200 40" closed="false"/>
    <property name="size" type="vec2" value="100,100"/>
  </shape>
  <text id="pathText" startTime="0" endTime="2000" fillType="color" size="22" font="googlefonts?name=Inter&amp;weight=800" wrapWidth="600" align="center">
    <transform><location value="800,800"/></transform>
    <fillColor value="#ff00ffee"/><content>ON GUIDE</content>
    <effect id="com.alightcreative.effects.textpath"><property name="shape" value="2"/><property name="position" value="0.5"/></effect>
  </text>
  <embedScene id="grp" startTime="0" endTime="2000">
    <transform><location value="540,540"/></transform>
    <scene width="1080" height="1080" totalTime="1000" fps="30" retime="loop" retimeIn="0" retimeOut="500" bgcolor="#00000000">
      <shape id="loopShape" startTime="0" endTime="1000" fillType="color" mediaFillMode="fill" s=".rect">
        <transform><location value="0,120"><kf t="0" v="0,120" e="local linear"/><kf t="1" v="400,120" e="local linear"/></location></transform>
        <fillColor value="#ffff00ff"/><property name="size" type="vec2" value="20,20"/>
      </shape>
    </scene>
  </embedScene>
</scene>`;

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto('http://localhost:8000/', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(400);
await page.locator('#fileInput').setInputFiles({ name: 'extras.xml', mimeType: 'text/xml', buffer: Buffer.from(xml) });
await page.waitForFunction(() => document.getElementById('overlay').hidden && document.querySelector('#sceneInfo .title')?.textContent === 'ParityExtras', null, { timeout: 30000 });

const readSample = async (time) => page.evaluate((ms) => {
  const r = document.getElementById('timeRange'); r.value = String(ms); r.dispatchEvent(new Event('input', { bubbles: true }));
  const cv = document.getElementById('canvas');
  const tmp = document.createElement('canvas'); tmp.width = cv.width; tmp.height = cv.height;
  const cx = tmp.getContext('2d'); cx.drawImage(cv, 0, 0);
  const px = (sx, sy) => Array.from(cx.getImageData(Math.round(sx / 1080 * cv.width), Math.round(sy / 1080 * cv.height), 1, 1).data);
  let minX = 1e9, maxX = -1, magentaCount = 0, guideCount = 0, gyMin = 1e9, gyMax = -1;
  for (let y = 0; y < tmp.height; y += 2) for (let x = 0; x < tmp.width; x += 2) {
    const d = cx.getImageData(x, y, 1, 1).data;
    if (d[0] > 180 && d[2] > 150 && d[1] < 100) { const sx = x / tmp.width * 1080; minX = Math.min(minX, sx); maxX = Math.max(maxX, sx); magentaCount++; }
    if (d[1] > 180 && d[2] > 180 && d[0] < 100) { guideCount++; const sy = y / tmp.height * 1080; gyMin = Math.min(gyMin, sy); gyMax = Math.max(gyMax, sy); }
  }
  return { linked: px(450, 500), gradLeft: px(180, 250), gradRight: px(320, 250), border: px(146, 250), clipCenter: px(200, 750), clipOutsideTop: px(130, 750), clipBg: px(130, 900), guideCount, guideSpan: gyMax - gyMin, magentaCount, minX: magentaCount ? Math.round(minX) : null, maxX: magentaCount ? Math.round(maxX) : null };
}, time);

const s = await readSample(300);
assert(s.linked[0] > 230 && s.linked[1] > 230, `valueLink target expected yellow at 450,500 got ${JSON.stringify(s.linked)}`);
assert(s.gradLeft[0] > 180 && s.gradLeft[2] < 100, `gradient left should be red got ${JSON.stringify(s.gradLeft)}`);
assert(s.gradRight[2] > 180 && s.gradRight[0] < 100, `gradient right should be blue got ${JSON.stringify(s.gradRight)}`);
assert(s.border[0] > 200 && s.border[1] > 200, `outside border expected white got ${JSON.stringify(s.border)}`);
assert(s.clipCenter[1] > 200 && s.clipCenter[0] < 80, `clipping center should be green got ${JSON.stringify(s.clipCenter)}`);
assert(s.clipOutsideTop[0] > 200 && s.clipOutsideTop[1] < 80, `outside inner strip should show base red got ${JSON.stringify(s.clipOutsideTop)}`);
assert(s.guideCount > 20, `expected guide-path text pixels, got ${s.guideCount}`);
assert(s.guideSpan > 35, `expected guide-path text to follow curved path, vertical span ${s.guideSpan}`);

const s250 = await readSample(250);
const s400 = await readSample(400);
const s750 = await readSample(750);
assert.notEqual(s250.minX, null);
assert.equal(s250.minX, s750.minX, 'loop retiming should repeat position every 500ms');
assert.notEqual(s250.minX, s400.minX, 'loop retiming should move inside the loop segment');
assert.equal(errors.length, 0, `page errors: ${errors.join('; ')}`);
console.log('xml-features2 pass', JSON.stringify({ linked: s.linked, gradLeft: s.gradLeft, gradRight: s.gradRight, guideCount: s.guideCount, loopX: [s250.minX, s400.minX, s750.minX] }));
await browser.close();
