import { chromium } from 'playwright-core';
const xml = `<?xml version="1.0"?>
<scene title="FeaturesTest" width="1080" height="1080" totalTime="3000" fps="30" bgcolor="#ff101018" am="com.alightcreative.motion/5.0">
  <shape id="1" startTime="0" endTime="3000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="200,200"/><scale value="1,1"/></transform>
    <fillColor value="#ffff6644"/><property name="size" type="vec2" value="120,120"/>
  </shape>
  <shape id="2" startTime="0" endTime="3000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="330,200"/><scale value="1,1"/></transform>
    <fillColor value="#ff44ccff"/><property name="size" type="vec2" value="120,120"/>
  </shape>
  <shape id="3" startTime="0" endTime="3000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="260,270"/><scale value="1,1"/></transform>
    <fillColor value="#00000000"/><property name="size" type="vec2" value="160,100"/>
    <effect id="com.alightcreative.effects.backdrop"><property name="mix" value="0"/><property name="mask" value="true"/></effect>
    <effect id="com.alightcreative.effects.swirl"><property name="strength" value="0.5"/><property name="radius" value="0.9"/></effect>
  </shape>
  <shape id="4" startTime="0" endTime="3000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="760,260"/><scale value="1,1"/></transform>
    <fillColor value="#ff000000"/><property name="size" type="vec2" value="360,300"/>
    <effect id="com.alightcreative.effects.volumetricclouds"><property name="fill" value="0.7"/><property name="densityParam" value="1.2"/><property name="lightColor" value="#ffffe0b0"/><property name="shadowColor" value="#ff334466"/></effect>
  </shape>
  <text id="5" label="Tilt" startTime="0" endTime="3000" fillType="color" size="60" font="googlefonts?name=Inter&amp;weight=800" wrapWidth="900" align="center">
    <transform><location value="540,560"/><tilt value="0,55"/></transform>
    <fillColor value="#ffffffff"/><content>TILTED TEXT</content>
  </text>
  <text id="6" label="Path" startTime="0" endTime="3000" fillType="color" size="25" font="googlefonts?name=Inter&amp;weight=500" wrapWidth="900" align="center">
    <transform><location value="540,760"/></transform>
    <fillColor value="#ff66ffcc"/><content>TEXT ON A CURVE</content>
    <effect id="com.alightcreative.effects.textpath"><property name="shape" value="0"/><property name="position" value="0.5"/><property name="start" value="-420,120"/><property name="control1" value="-180,-180"/><property name="control2" value="180,-180"/><property name="end" value="420,120"/></effect>
  </text>
  <text id="7" label="Shake" startTime="0" endTime="3000" fillType="color" size="30" font="googlefonts?name=Inter&amp;weight=500" wrapWidth="900" align="center">
    <transform><location value="300,900"/></transform>
    <fillColor value="#ffffcc44"/><content>SHAKE ME</content>
    <effect id="com.alightcreative.effects.textshake"><property name="style" value="1"/><property name="amount" value="10"/><property name="speed" value="12"/><property name="seed" value="2"/></effect>
  </text>
  <text id="8" label="Blips" startTime="0" endTime="3000" fillType="color" size="30" font="googlefonts?name=Inter&amp;weight=500" wrapWidth="900" align="center">
    <transform><location value="780,900"/></transform>
    <fillColor value="#ff88aaff"/><content>TYPEWRITER</content>
    <effect id="com.alightcreative.effects.textblips"><property name="speed" value="4"/><property name="reveal" value="true"/></effect>
  </text>
  <nullobj id="10" startTime="0" endTime="3000">
    <transform><location value="200,650"/><rotation value="35"/></transform>
  </nullobj>
  <shape id="11" parent="10" startTime="0" endTime="3000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="90,0"/><scale value="1,1"/></transform>
    <fillColor value="#ffcc66ff"/><property name="size" type="vec2" value="80,80"/>
    <effect id="com.alightcreative.effects.parenthelper"><property name="scaleMode" value="1"/><property name="rotateMode" value="1"/></effect>
  </shape>
  <text id="12" label="Physics" startTime="0" endTime="3000" fillType="color" size="24" font="googlefonts?name=Inter&amp;weight=800" wrapWidth="900" align="center">
    <transform><location value="650,620"/></transform>
    <fillColor value="#ffff6688"/><content>PHYSICS</content>
    <effect id="com.alightcreative.effects.textphysics"><property name="startTime" value="0.2"/><property name="gravity" value="9.8"/><property name="floorY" value="0.62"/></effect>
  </text>
</scene>`;
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
page.on('console', m => { if (m.type() === 'error' || m.text().includes('SkSL') || m.text().includes('failed') || m.text().includes('Font')) console.log('CONSOLE', m.type(), m.text()); });
page.on('pageerror', e => console.log('PAGEERROR', e.message));
const fontReqs = [];
page.on('response', r => { if (r.url().includes('/api/font')) fontReqs.push(r.status() + ' ' + r.url()); });
await page.goto('http://localhost:8000/', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(500);
await page.locator('#fileInput').setInputFiles({ name: 'test.xml', mimeType: 'text/xml', buffer: Buffer.from(xml) });
await page.waitForFunction(() => document.getElementById('overlay').hidden && document.querySelector('#sceneInfo .title'), null, { timeout: 30000 });
await page.locator('#timeRange').fill('1500');
await page.waitForTimeout(500);
await page.locator('#canvas').screenshot({ path: '/data/tmp/features-test.png' });
console.log('fonts:', fontReqs.join(' ; '));
console.log('info:', (await page.locator('#sceneInfo').innerText()).replace(/\n/g, ' | ').slice(0, 500));
await browser.close();
