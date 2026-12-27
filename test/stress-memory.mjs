import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';

const xml = `<?xml version="1.0"?>
<scene title="StressMem" width="720" height="720" totalTime="3000" fps="30" bgcolor="#ff101820">
  <shape id="1" startTime="0" endTime="3000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="360,360"/></transform><fillColor value="#ff44aa88"/><property name="size" type="vec2" value="80,80"/>
  </shape>
  <shape id="2" startTime="0" endTime="3000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="360,360"/></transform><fillColor value="#ffff8833"/><property name="size" type="vec2" value="60,60"/>
    <effect id="com.alightcreative.effects.ominoglass"><property name="blur" value="8"/></effect>
  </shape>
  <shape id="3" startTime="0" endTime="3000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="300,300"/><scale value="1,1"><kf t="0" v="1,1"/><kf t="1" v="1.4,1.4"/></scale></transform>
    <fillColor value="#ffffee44"/><property name="size" type="vec2" value="55,55"/>
    <effect id="com.alightcreative.effects.palettemap"><property name="palette" value="0"/></effect>
    <effect id="com.alightcreative.effects.magnifybg"><property name="scale" value="1.2"/></effect>
  </shape>
  <text id="4" startTime="0" endTime="3000" fillType="color" size="40" font="googlefonts?name=Inter&amp;weight=700" wrapWidth="700" align="center">
    <transform><location value="360,580"/></transform><fillColor value="#ffffffff"/><content>Stress Test مرحبا</content>
    <effect id="com.alightcreative.effects.textshake"><property name="amount" value="4"/></effect>
  </text>
  <shape id="5" startTime="0" endTime="3000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="120,120"/></transform><fillColor value="#ff00ffee"/><property name="size" type="vec2" value="55,55"/>
  </shape>
  <text id="6" blending="mask" startTime="0" endTime="3000" fillType="color" size="90" font="sans-serif" wrapWidth="400" align="center">
    <transform><location value="120,120"/></transform><fillColor value="#ffffffff"/><content>O</content>
  </text>
</scene>`;

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox', '--enable-precise-memory-info'] });
const page = await browser.newPage({ viewport: { width: 900, height: 800 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e.message || e)));
await page.goto('http://localhost:8000/', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(400);
await page.locator('#fileInput').setInputFiles({ name: 'stress.xml', mimeType: 'text/xml', buffer: Buffer.from(xml) });
await page.waitForFunction(() => document.getElementById('overlay').hidden && document.querySelector('#sceneInfo .title')?.textContent === 'StressMem', null, { timeout: 30000 });
await page.waitForTimeout(300);
const res = await page.evaluate(async () => {
  const r = document.getElementById('timeRange');
  const memBefore = performance.memory ? performance.memory.usedJSHeapSize : 0;
  const t0 = performance.now();
  for (let i = 0; i < 80; i++) {
    r.value = String((i * 37) % 3000);
    r.dispatchEvent(new Event('input', { bubbles: true }));
    if (i % 10 === 9) await new Promise((res) => setTimeout(res, 0));
  }
  const t1 = performance.now();
  await new Promise((res) => setTimeout(res, 200));
  return { elapsedMs: Math.round(t1 - t0), memDeltaMB: memBefore ? Math.round((performance.memory.usedJSHeapSize - memBefore) / 1048576) : null, overlayHidden: document.getElementById('overlay').hidden };
});
console.log(JSON.stringify(res), 'errors', errors);
assert.equal(errors.length, 0, `page errors during stress: ${errors.join('; ')}`);
assert(res.overlayHidden);
assert(res.elapsedMs < 60000, `stress renders took ${res.elapsedMs}ms`);
await browser.close();
console.log('stress-memory pass');
