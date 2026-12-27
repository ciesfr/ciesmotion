import { chromium } from 'playwright-core';
const xml = `<?xml version="1.0"?>
<scene title="Camera3D" width="1080" height="1080" totalTime="3000" fps="30" bgcolor="#ff151522" am="com.alightcreative.motion/5.0" depthOrder="true">
  <camera id="90" startTime="0" endTime="3000" type="perspective">
    <transform><location value="540,540,-935"/><rotation value="0"/></transform>
    <fov value="60"/>
    <focus-blur enabled="true"><strength value="0.4"/><depth-of-field value="200"/><distance value="935"/></focus-blur>
  </camera>
  <shape id="1" startTime="0" endTime="3000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="300,300,-300"/><scale value="1,1"/></transform>
    <fillColor value="#ff44ccff"/><property name="size" type="vec2" value="80,80"/>
  </shape>
  <shape id="2" startTime="0" endTime="3000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="300,560,300"/><scale value="1,1"/></transform>
    <fillColor value="#ffff6666"/><property name="size" type="vec2" value="80,80"/>
  </shape>
  <nullobj id="10" startTime="0" endTime="3000">
    <transform><location value="680,380"/><tilt value="30,45"/></transform>
  </nullobj>
  <shape id="11" parent="10" startTime="0" endTime="3000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="100,0"/><scale value="1,1"/></transform>
    <fillColor value="#ff66ff88"/><property name="size" type="vec2" value="90,90"/>
  </shape>
  <text id="20" startTime="0" endTime="3000" fillType="color" size="36" font="googlefonts?name=Inter&amp;weight=800" wrapWidth="700" align="center">
    <transform><location value="540,780"/><tilt value="35,-35"/></transform>
    <fillColor value="#ffffffff"/><content>3D SPACE</content>
  </text>
  <shape id="21" startTime="0" endTime="3000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="850,850"/><scale value="1,1"/></transform>
    <fillColor value="#ffffcc33"/><property name="size" type="vec2" value="50,50"/>
  </shape>
</scene>`;
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
page.on('console', m => { if (m.type() === 'error' || m.text().includes('failed')) console.log('CONSOLE', m.type(), m.text()); });
page.on('pageerror', e => console.log('PAGEERROR', e.message));
await page.goto('http://localhost:8000/', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(500);
await page.locator('#fileInput').setInputFiles({ name: 'cam.xml', mimeType: 'text/xml', buffer: Buffer.from(xml) });
await page.waitForFunction(() => document.getElementById('overlay').hidden && document.querySelector('#sceneInfo .title')?.textContent === 'Camera3D', null, { timeout: 30000 });
await page.locator('#timeRange').fill('1200');
await page.waitForTimeout(500);
await page.locator('#canvas').screenshot({ path: '/data/tmp/camera-test.png' });
console.log('info:', (await page.locator('#sceneInfo').innerText()).replace(/\n/g, ' | ').slice(0, 300));
await browser.close();
