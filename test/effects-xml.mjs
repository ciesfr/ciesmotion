import { chromium } from 'playwright-core';
const xml = `<?xml version="1.0"?>
<scene title="EffectsTest" width="1080" height="1080" totalTime="3000" fps="30" bgcolor="#ff202020" am="com.alightcreative.motion/5.0">
  <shape id="1" startTime="0" endTime="3000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="280,300"/><scale value="1,1"/></transform>
    <fillColor value="#ffff3333"/>
    <property name="size" type="vec2" value="140,140"/>
    <effect id="com.alightcreative.effects.swirl"><property name="strength" value="0.45"/><property name="radius" value="0.8"/></effect>
  </shape>
  <shape id="2" startTime="0" endTime="3000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="800,300"/><scale value="1,1"/></transform>
    <fillColor value="#ff33ff33"/>
    <property name="size" type="vec2" value="140,140"/>
    <effect id="absent.bulge"><property name="amount" value="-0.8"/><property name="radius" value="0.9"/></effect>
  </shape>
  <shape id="3" startTime="0" endTime="3000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="280,700"/><scale value="1,1"/></transform>
    <fillColor value="#ff3333ff"/>
    <property name="size" type="vec2" value="140,140"/>
    <effect id="com.alightcreative.effects.wavewarp"><property name="yamp" value="40"/><property name="yspace" value="25"/><property name="xamp" value="20"/><property name="xspace" value="30"/><property name="phase" value="20"/></effect>
  </shape>
  <shape id="4" startTime="0" endTime="3000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="800,700"/><scale value="1,1"/></transform>
    <fillColor value="#ffffff33"/>
    <property name="size" type="vec2" value="140,140"/>
    <effect id="com.alightcreative.effects.box"><property name="position" value="0,0,0"/><property name="width" value="0.8"/><property name="height" value="0.8"/><property name="depth" value="0.4"/></effect>
  </shape>
  <shape id="5" startTime="0" endTime="3000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="540,540"/><scale value="1,1"/></transform>
    <fillColor value="#00ffffff"/>
    <property name="size" type="vec2" value="200,200"/>
    <effect id="com.alightcreative.effects.particles"><property name="kind" value="6"/><property name="emitter" value="1"/><property name="rate" value="80"/><property name="lifetime" value="2"/><property name="speed" value="80"/><property name="gravity" value="120"/><property name="size" value="1.2"/><property name="color" value="#ffffcc33"/></effect>
  </shape>
  <shape id="6" startTime="0" endTime="3000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="540,200"/><scale value="1,1"/></transform>
    <fillColor value="#ff224466"/><property name="size" type="vec2" value="180,120"/>
    <effect id="com.alightcreative.effects.clouds"><property name="scale" value="2"/><property name="intensity" value="0.6"/><property name="color1" value="#ff000033"/><property name="color2" value="#ff88ccff"/></effect>
  </shape>
  <shape id="7" startTime="0" endTime="3000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="540,900"/><scale value="1,1"/></transform>
    <fillColor value="#ff6633aa"/><property name="size" type="vec2" value="140,100"/>
    <effect id="com.alightcreative.effects.starfield"><property name="zoom" value="2"/><property name="brightness" value="0.5"/></effect>
  </shape>
  <shape id="8" startTime="0" endTime="3000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="120,120"/><scale value="1,1"/></transform>
    <fillColor value="#00000000"/><property name="size" type="vec2" value="100,100"/>
    <effect id="com.alightcreative.effects.lightning"><property name="width" value="8"/><property name="glow" value="20"/><property name="color" value="#ffffcc44"/></effect>
  </shape>
  <shape id="9" startTime="0" endTime="3000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="960,900"/><scale value="1,1"/></transform>
    <fillColor value="#ff22aa66"/><property name="size" type="vec2" value="120,120"/>
    <effect id="com.alightcreative.effects.kaleidoscope"><property name="rcount" value="6"/></effect>
  </shape>
  <shape id="10" startTime="0" endTime="3000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="200,950"/><scale value="1,1"/></transform>
    <fillColor value="#ffdd44ff"/><property name="size" type="vec2" value="70,50"/>
    <effect id="com.alightcreative.effects.flip2"><property name="angle" value="70"/><property name="axis" value="0"/></effect>
  </shape>
  <shape id="11" startTime="0" endTime="3000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="400,950"/><scale value="1,1"/></transform>
    <fillColor value="#ff44ddaa"/><property name="size" type="vec2" value="70,50"/>
    <effect id="com.alightcreative.effects.stretch2"><property name="stretch" value="2"/></effect>
  </shape>
  <shape id="12" startTime="0" endTime="3000" fillType="color" mediaFillMode="fill" s=".rect">
    <transform><location value="620,950"/><scale value="1,1"/></transform>
    <fillColor value="#ffffaa33"/><property name="size" type="vec2" value="70,50"/>
    <effect id="com.alightcreative.effects.spinblur2"><property name="angle" value="60"/></effect>
  </shape>
</scene>`;
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
page.on('console', m => { if (m.type() === 'error' || m.text().includes('SkSL') || m.text().includes('failed')) console.log('CONSOLE', m.type(), m.text()); });
page.on('pageerror', e => console.log('PAGEERROR', e.message));
await page.goto('http://localhost:8000/', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(500);
await page.locator('#fileInput').setInputFiles({ name: 'test.xml', mimeType: 'text/xml', buffer: Buffer.from(xml) });
await page.waitForFunction(() => document.getElementById('overlay').hidden && document.querySelector('#sceneInfo .title'), null, { timeout: 30000 });
await page.locator('#timeRange').fill('1500');
await page.waitForTimeout(500);
await page.locator('#canvas').screenshot({ path: '/data/tmp/effects-test.png' });
console.log('info:', (await page.locator('#sceneInfo').innerText()).replace(/\n/g, ' | ').slice(0, 500));
await browser.close();
