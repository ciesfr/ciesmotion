import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeZip } from './ziputil.mjs';

function makeSineWav(seconds, freq = 440, sampleRate = 22050) {
  const n = Math.floor(seconds * sampleRate);
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24); buf.writeUInt32LE(sampleRate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.sin(2 * Math.PI * freq * i / sampleRate) * 16000), 44 + i * 2);
  return buf;
}

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 850 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('http://localhost:8000/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.getElementById('overlay').hidden, null, { timeout: 30000 });

  const pngB64 = (hex) => page.evaluate((color) => new Promise(res => {
    const c = document.createElement('canvas'); c.width = 256; c.height = 256;
    const x = c.getContext('2d'); x.fillStyle = color; x.fillRect(0, 0, 256, 256);
    c.toBlob(b => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.readAsDataURL(b); }, 'image/png');
  }), hex);

  const bluePng = Buffer.from(await pngB64('#2266ee'), 'base64');
  const redPng = Buffer.from(await pngB64('#ff1010'), 'base64');
  const xml = `<?xml version="1.0"?><scene title="OmPreviewTest" width="1080" height="1080" totalTime="4000" fps="30" amver="1028425" am="com.alightcreative.motion/5.0.273" amplatform="android" bgcolor="#ff101010">
  <media uri="amproj:img.png" filename="img.png" type="image/png" />
  <media uri="amproj:tone.wav" filename="tone.wav" type="audio/wav" />
  <shape id="1" startTime="0" endTime="4000" fillType="media" fillImage="amproj:img.png" mediaFillMode="fill" s=".rect">
    <transform><location value="540,540"/></transform><property name="size" type="vec2" value="500,500"/>
    <effect id="com.alightcreative.effects.exposure"><property name="exposure" value="0"/></effect>
    <effect id="com.alightcreative.effects.motionblur4"><property name="tune" value="1"/><property name="usePos" value="true"/><property name="useScale" value="true"/><property name="useAngle" value="true"/></effect>
    <effect id="com.alightcreative.effects.shake2"><property name="mag" value="12"/><property name="freq" value="1.5"/><property name="angle" value="120"/></effect>
    <effect id="com.alightcreative.effects.swing2"><property name="freq" value="2.5"/><property name="a1" value="1"/><property name="a2" value="-1"/><property name="type" value="0"/></effect>
    <effect id="com.alightcreative.effects.tile"><property name="scale" value="1.045"/><property name="mirror" value="true"/><property name="angle" value="0"/></effect>
  </shape>
  <audio id="a1" startTime="0" endTime="4000" src="amproj:tone.wav" />
</scene>`;
  const zip = makeZip({ 'project.xml': xml, 'img.png': bluePng, 'tone.wav': makeSineWav(4) });

  await page.evaluate((b64) => {
    const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const f = new File([bin], 'omtest.zip', { type: 'application/zip' });
    const dt = new DataTransfer(); dt.items.add(f);
    const inp = document.getElementById('fileInput'); inp.files = dt.files;
    inp.dispatchEvent(new Event('change', { bubbles: true }));
  }, Buffer.from(zip).toString('base64'));

  await page.waitForFunction(() => document.getElementById('overlay').hidden && document.querySelector('#sceneInfo .title')?.textContent === 'OmPreviewTest', null, { timeout: 180000 });
  await page.waitForFunction(() => document.getElementById('sceneInfo').innerText.includes('WebGL GPU'), null, { timeout: 30000 });

  const centerPixel = () => page.evaluate(() => {
    const iframe = Array.from(document.querySelectorAll('iframe')).find(f => f.src.includes('/openmotion/'));
    iframe.contentWindow.OMBridge.renderAt(0.2, false, true);
    const cv = iframe.contentWindow.renderer.canvas;
    const c = document.createElement('canvas'); c.width = cv.width; c.height = cv.height;
    const cx = c.getContext('2d'); cx.drawImage(cv, 0, 0);
    return Array.from(cx.getImageData(Math.floor(cv.width / 2), Math.floor(cv.height / 2), 1, 1).data).slice(0, 3);
  });
  const blueCenter = await centerPixel();
  assert.ok(blueCenter[2] > 150 && blueCenter[0] < 100, `expected blue image center before replace, got ${blueCenter}`);

  // Play -> audio track plays and time advances.
  await page.locator('#playBtn').click();
  await page.waitForTimeout(1200);
  const audioState = await page.evaluate(() => {
    const a = document.querySelector('[data-audio-tracks] audio');
    return { count: document.querySelectorAll('[data-audio-tracks] audio').length, paused: a?.paused, time: a?.currentTime, btn: document.getElementById('playBtn').textContent };
  });
  assert.equal(audioState.count, 1);
  assert.equal(audioState.paused, false, `expected audio playing during transport play: ${JSON.stringify(audioState)}`);
  assert.ok(audioState.time > 0.1, `expected audio currentTime advancing, got ${audioState.time}`);
  await page.locator('#playBtn').click();
  await page.waitForTimeout(200);

  // Replace image -> center pixel becomes red live in WebGL preview.
  await page.locator('input[data-replace]').first().setInputFiles({ name: 'red.png', mimeType: 'image/png', buffer: redPng });
  await page.waitForFunction(() => document.getElementById('overlay').hidden && document.querySelectorAll('.media-card.replaced').length === 1, null, { timeout: 20000 });
  const redCenter = await centerPixel();
  assert.ok(redCenter[0] > 180 && redCenter[1] < 80 && redCenter[2] < 80, `expected red image center after replace, got ${redCenter}`);

  // Export -> zip has red PNG bytes and untouched XML.
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 20000 }),
    page.click('#exportBtn'),
  ]);
  const outPath = '/tmp/om-preview-export.zip';
  await download.saveAs(outPath);
  const z = fs.readFileSync(outPath);
  const dv = new DataView(z.buffer, z.byteOffset, z.byteLength);
  const entries = new Map();
  for (let p = 0; p + 30 <= z.length;) {
    if (dv.getUint32(p, true) !== 0x04034b50) break;
    const method = dv.getUint16(p + 8, true), size = dv.getUint32(p + 18, true), nlen = dv.getUint16(p + 26, true), elen = dv.getUint16(p + 28, true);
    const name = z.subarray(p + 30, p + 30 + nlen).toString('utf8');
    const start = p + 30 + nlen + elen;
    assert.equal(method, 0, 'export entries stored');
    entries.set(name, z.subarray(start, start + size));
    p = start + size;
  }
  const xmlOut = entries.get('project.xml')?.toString('utf8');
  assert.equal(xmlOut, xml, 'project XML must be byte-preserved on export');
  assert.equal(Buffer.compare(entries.get('img.png'), redPng), 0, 'replaced red PNG bytes embedded in zip');
  assert.equal(errors.length, 0, `page errors: ${errors.join('; ')}`);
  console.log('om-preview pass', JSON.stringify({ blueCenter, audioState, redCenter, zipEntries: entries.size }));
} finally {
  await browser.close();
}
