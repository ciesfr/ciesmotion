import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { makeZip } from './ziputil.mjs';
import fs from 'node:fs';
const obj = `v -1 -1 -1
v 1 -1 -1
v 1 1 -1
v -1 1 -1
v -1 -1 1
v 1 -1 1
v 1 1 1
v -1 1 1
f 1 2 3 4
f 5 8 7 6
f 1 5 6 2
f 2 6 7 3
f 3 7 8 4
f 5 1 4 8
`;
const xml = `<?xml version="1.0"?>
<scene title="ModelDraw" width="1080" height="1080" totalTime="3000" fps="30" bgcolor="#ff101820">
  <model id="1" src="cube.obj" startTime="0" endTime="3000">
    <transform><location value="350,350"/><tilt value="20,30"/></transform>
    <property name="size" type="float" value="150"/>
    <property name="spin" type="float" value="20"/>
    <property name="ambient" type="float" value="0.4"/>
    <property name="intensity" type="float" value="0.9"/>
    <material index="0" tint="#ff44aaff"/>
  </model>
  <light id="2" type="point" startTime="0" endTime="3000">
    <transform><location value="100,100,500"/></transform>
    <property name="intensity" type="float" value="2.5"/>
  </light>
  <drawing id="3" startTime="0" endTime="3000" fillType="color">
    <transform><location value="700,300"/></transform>
    <stroke type="pen" color="#ffff3388" width="24" points="-80,0,1;-40,40,1;0,0,1;40,-40,1;80,0,1;"/>
  </drawing>
  <shape id="4" startTime="0" endTime="3000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="550,750"/></transform>
    <fillColor value="#ffff2222"/><property name="size" type="vec2" value="120,120"/>
    <paint><stroke type="pen" color="#ff22ffff" width="24" points="-80,-80,1;80,80,1"/></paint>
  </shape>
</scene>`;
fs.writeFileSync('/data/tmp/model-draw.zip', makeZip({ 'project.xml': xml, 'cube.obj': obj }));
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
page.on('console', (m) => { if (m.type() === 'warning' || m.type() === 'error') console.log('console', m.type(), m.text().slice(0, 160)); });
await page.goto('http://localhost:8000/', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(400);
await page.locator('#fileInput').setInputFiles('/data/tmp/model-draw.zip');
await page.waitForFunction(() => document.getElementById('overlay').hidden && document.querySelector('#sceneInfo .title')?.textContent === 'ModelDraw', null, { timeout: 30000 });
await page.locator('#timeRange').fill('1000');
await page.waitForTimeout(400);
await page.locator('#canvas').screenshot({ path: '/data/tmp/model-draw.png' });
const res = await page.evaluate(() => {
  const cv = document.getElementById('canvas');
  const tmp = document.createElement('canvas'); tmp.width = cv.width; tmp.height = cv.height;
  const cx = tmp.getContext('2d'); cx.drawImage(cv, 0, 0);
  let modelPixels = 0, drawPixels = 0; const shades = new Set();
  for (let y = 0; y < tmp.height; y++) for (let x = 0; x < tmp.width; x++) {
    const d = cx.getImageData(x, y, 1, 1).data;
    const sx = x / tmp.width * 1080, sy = y / tmp.height * 1080;
    if (sx > 150 && sx < 550 && sy > 150 && sy < 550 && (d[0] > 50 || d[1] > 80 || d[2] > 100)) { modelPixels++; shades.add((d[0]>>3)+':'+(d[1]>>3)+':'+(d[2]>>3)); }
    if (sx > 580 && sx < 820 && sy > 180 && sy < 420 && d[0] > 180 && d[1] < 100) drawPixels++;
  }
  return { shades: shades.size, modelPixels, drawPixels, info: document.getElementById('sceneInfo').innerText.slice(0, 200) };
});
console.log(JSON.stringify(res), 'errs', errs);
assert(errs.length === 0);
assert(res.shades >= 3, `expected lighting shade variation got ${res.shades}`);
assert(res.modelPixels > 2000, `model pixels expected, got ${res.modelPixels}`);
assert(res.drawPixels > 300, `freehand drawing pixels expected, got ${res.drawPixels}`);
await browser.close();
