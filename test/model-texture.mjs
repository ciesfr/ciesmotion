import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { makeZip } from './ziputil.mjs';

function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32 ? zlib.crc32(body) : crc32(body));
  return Buffer.concat([len, body, crc]);
}
function crc32(buf) { let c = 0xffffffff; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; } return (c ^ 0xffffffff) >>> 0; }
function makePng(w, h, pixelAt) {
  const raw = [];
  for (let y = 0; y < h; y++) { raw.push(Buffer.from([0])); for (let x = 0; x < w; x++) raw.push(Buffer.from(pixelAt(x, y))); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(raw))), chunk('IEND', Buffer.alloc(0))]);
}
const png = makePng(64, 64, (x) => (x < 32 ? [255, 20, 20, 255] : [20, 255, 40, 255]));
const obj = 'mtllib tex.mtl\nv -1 -1 0\nv 1 -1 0\nv 1 1 0\nv -1 1 0\nvt 0 0\nvt 1 0\nvt 1 1\nvt 0 1\nvn 0 0 1\nusemtl texmat\nf 1/1/1 2/2/1 3/3/1 4/4/1\n';
const mtl = 'newmtl texmat\nKd 1 1 1\nmap_Kd tex.png\n';
const xml = `<?xml version="1.0"?>
<scene title="TexModel" width="800" height="600" totalTime="1000" fps="30" bgcolor="#ff101010">
  <model id="1" src="plane.obj" startTime="0" endTime="1000">
    <transform><location value="400,300"/></transform>
    <property name="size" type="float" value="200"/>
    <property name="ambient" type="float" value="1.0"/>
    <property name="intensity" type="float" value="0"/>
  </model>
</scene>`;

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
const errs = []; page.on('pageerror', (e) => errs.push(e.message));
await page.goto('http://localhost:8000/', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(300);
await page.locator('#fileInput').setInputFiles({ name: 'tex.zip', mimeType: 'application/zip', buffer: Buffer.from(makeZip({ 'project.xml': xml, 'plane.obj': obj, 'tex.mtl': mtl, 'tex.png': png })) });
await page.waitForFunction(() => document.getElementById('overlay').hidden && document.querySelector('#sceneInfo .title')?.textContent === 'TexModel', null, { timeout: 30000 });
const r = await page.evaluate(() => {
  const cv = document.getElementById('canvas'); const t = document.createElement('canvas'); t.width = cv.width; t.height = cv.height;
  const cx = t.getContext('2d', { willReadFrequently: true }); cx.drawImage(cv, 0, 0);
  const px = (sx, sy) => Array.from(cx.getImageData(Math.round(sx / 800 * t.width), Math.round(sy / 600 * t.height), 1, 1).data);
  return { left: px(330, 300), right: px(470, 300), bg: px(30, 30) };
});
assert.equal(errs.length, 0);
assert(r.left[0] > 180 && r.left[1] < 100, `left half should be red texture got ${r.left}`);
assert(r.right[1] > 180 && r.right[0] < 100, `right half should be green texture got ${r.right}`);
await browser.close();
console.log('model-texture pass');
