import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { makeZip } from './ziputil.mjs';

const sha1 = (buf) => crypto.createHash('sha1').update(buf).digest('hex').toUpperCase();
const red = fs.readFileSync(new URL('./fixtures/red.mp4', import.meta.url));
const blue = fs.readFileSync(new URL('./fixtures/blue.mp4', import.meta.url));
const xml = `<?xml version="1.0"?><scene title="EditTest" width="270" height="270" totalTime="1000" fps="30" am="com.alightcreative.motion/5.0" amver="1028425" amplatform="android" bgcolor="#ff101010">
  <media uri="amproj:clip.mp4" filename="clip.mp4" type="video/mp4" />
  <shape id="1" startTime="0" endTime="1000" fillType="media" fillVideo="amproj:clip.mp4" mediaFillMode="fill" s=".rect">
    <transform><location value="135,135"/></transform><property name="size" type="vec2" value="100,100"/>
  </shape>
  <text id="2" startTime="0" endTime="1000" fillType="color" size="20" font="googlefonts?name=Inter&amp;weight=800" wrapWidth="220" align="center">
    <transform><location value="135,220"/></transform><fillColor value="#ffffffff"/><content>First</content>
  </text>
  <embedScene id="3" startTime="0" endTime="1000" fillType="intrinsic">
    <scene title="" width="270" height="270" totalTime="1000" fps="30">
      <text id="2" startTime="0" endTime="1000" fillType="color" size="20" font="googlefonts?name=Inter&amp;weight=800" wrapWidth="220" align="center">
        <transform><location value="135,245"/></transform><fillColor value="#ffffffff"/><content>Second</content>
      </text>
    </scene>
  </embedScene>
</scene>`;
const manifest = `${sha1(Buffer.from(xml))}:project.xml\n${sha1(red)}:clip.mp4\n`;
const zip = makeZip({ 'project.xml': xml, 'clip.mp4': red, 'manifest.txt': manifest });

function readZipEntries(buf) {
  const z = Buffer.from(buf);
  const dv = new DataView(z.buffer, z.byteOffset, z.byteLength);
  const entries = new Map();
  for (let p = 0; p + 30 <= z.length;) {
    if (dv.getUint32(p, true) !== 0x04034b50) break;
    const method = dv.getUint16(p + 8, true), size = dv.getUint32(p + 18, true), nlen = dv.getUint16(p + 26, true), elen = dv.getUint16(p + 28, true);
    assert.equal(method, 0, 'export entries stored');
    const name = z.subarray(p + 30, p + 30 + nlen).toString('utf8');
    const start = p + 30 + nlen + elen;
    entries.set(name, z.subarray(start, start + size));
    p = start + size;
  }
  return entries;
}

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--autoplay-policy=no-user-gesture-required'] });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('http://localhost:8000/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.getElementById('overlay')?.hidden, null, { timeout: 60000 });
  await page.evaluate((b64) => {
    const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const f = new File([bin], 'edit-test.zip', { type: 'application/zip' });
    const dt = new DataTransfer(); dt.items.add(f);
    const inp = document.getElementById('fileInput'); inp.files = dt.files;
    inp.dispatchEvent(new Event('change', { bubbles: true }));
  }, Buffer.from(zip).toString('base64'));
  await page.waitForFunction(() => document.getElementById('overlay')?.hidden && document.querySelector('#sceneInfo .title')?.textContent === 'EditTest' && document.getElementById('sceneInfo').innerText.includes('WebGL GPU'), null, { timeout: 120000 });

  await page.waitForTimeout(400);
  await page.locator('#timeRange').fill('200');
  await page.waitForTimeout(800);
  const om = page.frames().find(f => f.url().includes('openmotion/index.html'));
  const center = () => page.evaluate(async () => {
    const iframe = Array.from(document.querySelectorAll('iframe')).find(f => f.src.includes('/openmotion/'));
    const w = iframe.contentWindow;
    await w.OMBridge.renderAt(0.2, false, true);
    const cv = w.renderer.canvas;
    const c = document.createElement('canvas'); c.width = cv.width; c.height = cv.height;
    const x = c.getContext('2d'); x.drawImage(cv, 0, 0);
    return Array.from(x.getImageData(cv.width >> 1, cv.height >> 1, 1, 1).data).slice(0, 3);
  });
  const textState = () => om.evaluate(() => window.model.layers.filter(l => l.type === 'text' && String(l.amImport?.sourceId) === '2').map(l => l.text).reverse());

  assert.equal(await page.locator('.text-card').count(), 2, 'two text cards shown');
  assert.equal(await page.locator('.media-card').count(), 1, 'one video card shown');
  assert.equal(await page.locator('input[data-replace]').first().getAttribute('accept'), 'video/*', 'video card accepts video files');
  assert.deepEqual(await textState(), ['First', 'Second']);
  const initialCenter = await center();
  assert.ok(initialCenter[0] > 180 && initialCenter[2] < 90, `expected red video frame, got ${initialCenter}`);

  const secondIdx = await page.evaluate(() => [...document.querySelectorAll('textarea[data-text-edit]')].findIndex(a => a.value === 'Second'));
  assert.equal(secondIdx, 1, 'second text occurrence is editable');
  await page.locator(`textarea[data-text-edit="${secondIdx}"]`).fill('Edited Text');
  await page.locator(`textarea[data-text-edit="${secondIdx}"]`).blur();
  await page.waitForFunction(() => {
    const iframe = Array.from(document.querySelectorAll('iframe')).find(f => f.src.includes('/openmotion/'));
    const texts = iframe.contentWindow.model.layers.filter(l => l.type === 'text' && String(l.amImport?.sourceId) === '2').map(l => l.text);
    return texts.includes('Edited Text') && texts.includes('First');
  }, null, { timeout: 10000 });
  assert.deepEqual(await textState(), ['First', 'Edited Text']);
  assert.ok((await page.locator('#sceneInfo').innerText()).includes('1 text edited'));

  await page.locator('input[data-replace]').first().setInputFiles({ name: 'blue.mp4', mimeType: 'video/mp4', buffer: blue });
  await page.waitForFunction(() => document.getElementById('overlay')?.hidden && document.querySelectorAll('.media-card.replaced').length === 1, null, { timeout: 30000 });
  await page.waitForTimeout(500);
  const blueCenter = await center();
  assert.ok(blueCenter[2] > 180 && blueCenter[0] < 90, `expected blue video frame after replace, got ${blueCenter}`);
  assert.ok((await page.locator('#sceneInfo').innerText()).includes('1 media replaced'));

  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.click('#exportBtn2')]);
  const outPath = '/tmp/edit-media-text-export.zip';
  await download.saveAs(outPath);
  const entries = readZipEntries(fs.readFileSync(outPath));
  const xmlOut = entries.get('project.xml')?.toString('utf8') || '';
  assert.ok(xmlOut.includes('<content>First</content>'), 'first duplicate text untouched');
  assert.ok(xmlOut.includes('<content>Edited Text</content>'), 'edited text written to XML');
  assert.ok(!xmlOut.includes('<content>Second</content>'), 'old second text replaced');
  assert.equal(xmlOut.replace('<content>Edited Text</content>', '<content>Second</content>'), xml, 'XML stays byte-identical outside edited content');
  assert.equal(Buffer.compare(entries.get('clip.mp4'), blue), 0, 'replaced video bytes embedded in zip');
  const manOut = entries.get('manifest.txt')?.toString('utf8') || '';
  assert.ok(manOut.includes(`${sha1(entries.get('project.xml'))}:project.xml`), 'manifest XML hash refreshed');
  assert.ok(manOut.includes(`${sha1(blue)}:clip.mp4`), 'manifest video hash refreshed');

  await page.locator(`[data-text-reset="${secondIdx}"]`).click();
  await page.waitForFunction(() => {
    const iframe = Array.from(document.querySelectorAll('iframe')).find(f => f.src.includes('/openmotion/'));
    return iframe.contentWindow.model.layers.filter(l => l.type === 'text' && String(l.amImport?.sourceId) === '2').some(l => l.text === 'Second');
  }, null, { timeout: 10000 });
  assert.deepEqual(await textState(), ['First', 'Second']);
  await page.locator('[data-reset]').first().click();
  await page.waitForTimeout(500);
  const resetCenter = await center();
  assert.ok(resetCenter[0] > 180 && resetCenter[2] < 90, `expected red video after reset, got ${resetCenter}`);
  assert.equal(await page.locator('#exportBtn2').isDisabled(), true, 'export disabled after resetting all edits');
  assert.equal(errors.length, 0, `page errors: ${errors.join('; ')}`);
  console.log('edit-media-text pass', JSON.stringify({ initialCenter, blueCenter, resetCenter, texts: await textState() }));
} finally {
  await browser.close();
}
process.exit(0);
