import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1200, height: 600 } });
await page.goto('http://localhost:8000/', { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => document.getElementById('overlay').hidden, null, { timeout: 30000 });
const xml = `<scene title="ColorFix" width="1080" height="360" totalTime="1000" fps="30" bgcolor="#ff000000">
  <shape id="1" startTime="0" endTime="1000" fillType="color" s=".rect"><transform><location value="180,180"/></transform><fillColor value="#ff4080bf"/><property name="size" type="vec2" value="200,200"/>
    <effect id="com.alightcreative.effects.invert"><property name="amount" value="1"/></effect></shape>
  <shape id="2" startTime="0" endTime="1000" fillType="color" s=".rect"><transform><location value="540,180"/></transform><fillColor value="#ff666666"/><property name="size" type="vec2" value="200,200"/>
    <effect id="com.alightcreative.effects.brightcont"><property name="contrast" value="1"/><property name="brightness" value="0"/></effect></shape>
  <shape id="3" startTime="0" endTime="1000" fillType="color" s=".rect"><transform><location value="900,180"/></transform><fillColor value="#ff404040"/><property name="size" type="vec2" value="200,200"/>
    <effect id="com.alightcreative.effects.exposure"><property name="exposure" value="0"/><property name="gamma" value="1"/><property name="offset" value="0.2"/></effect></shape>
</scene>`;
await page.locator('#fileInput').setInputFiles({ name: 'c.xml', mimeType: 'text/xml', buffer: Buffer.from(xml) });
await page.waitForFunction(() => document.getElementById('overlay').hidden && document.querySelector('#sceneInfo .title')?.textContent === 'ColorFix', null, { timeout: 30000 });
await page.waitForTimeout(300);
const px = await page.evaluate(() => {
  const cv = document.getElementById('canvas');
  const c = document.createElement('canvas'); c.width = cv.width; c.height = cv.height;
  const cx = c.getContext('2d'); cx.drawImage(cv, 0, 0);
  const at = (nx) => { const x = Math.round(nx * cv.width / 1080), y = Math.round(cv.height / 2); return Array.from(cx.getImageData(x, y, 1, 1).data).slice(0, 3); };
  return { inv: at(180), con: at(540), exp: at(900) };
});
const near = (got, exp, tol, label) => exp.forEach((e, i) => assert.ok(Math.abs(got[i] - e) <= tol, `${label}: expected ~${exp}, got ${got}`));
near(px.inv, [191, 127, 64], 4, 'invert');
near(px.con, [76, 76, 76], 5, 'contrast');
near(px.exp, [115, 115, 115], 5, 'exposure offset');
console.log('native-color pass', JSON.stringify(px));
await browser.close();
