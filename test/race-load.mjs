import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto('http://localhost:8000/', { waitUntil: 'domcontentloaded' });
const xml = `<scene title="RaceWins" width="1080" height="1080" totalTime="1000" fps="30" bgcolor="#ff101010">
  <shape id="1" startTime="0" endTime="1000" fillType="color" s=".rect"><transform><location value="540,540"/></transform><fillColor value="#ff00eeff"/><property name="size" type="vec2" value="600,600"/></shape>
</scene>`;
await page.locator('#fileInput').setInputFiles({ name: 'race.xml', mimeType: 'text/xml', buffer: Buffer.from(xml) });
await page.waitForFunction(() => document.getElementById('overlay').hidden && document.querySelector('#sceneInfo .title')?.textContent === 'RaceWins', null, { timeout: 30000 });
await page.waitForTimeout(1500);
const r = await page.evaluate(() => {
  const cv = document.getElementById('canvas');
  const c = document.createElement('canvas'); c.width = cv.width; c.height = cv.height;
  const cx = c.getContext('2d'); cx.drawImage(cv, 0, 0);
  const d = cx.getImageData(0, 0, c.width, c.height).data;
  let cyan = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 80 && d[i + 1] > 200 && d[i + 2] > 200) cyan++;
  return { title: document.querySelector('#sceneInfo .title').textContent, hidden: document.getElementById('overlay').hidden, cyan, cw: cv.width };
});
assert.equal(r.title, 'RaceWins');
assert.equal(r.hidden, true);
assert.ok(r.cyan > 1000, `expected cyan pixels from winning load, got ${r.cyan}`);
assert.equal(errors.length, 0, `page errors: ${errors.join('; ')}`);
console.log('race-load pass', JSON.stringify(r));
await browser.close();
