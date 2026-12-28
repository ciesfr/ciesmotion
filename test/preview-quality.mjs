import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { makeZip } from './ziputil.mjs';

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 850 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('http://localhost:8000/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.getElementById('overlay').hidden, null, { timeout: 30000 });

  const bluePng = Buffer.from(await page.evaluate(() => new Promise(res => {
    const c = document.createElement('canvas'); c.width = 256; c.height = 256;
    const x = c.getContext('2d'); x.fillStyle = '#2266ee'; x.fillRect(0, 0, 256, 256);
    c.toBlob(b => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.readAsDataURL(b); }, 'image/png');
  })), 'base64');
  const xml = `<?xml version="1.0"?><scene title="PreviewQualityTest" width="1080" height="1080" totalTime="1000" fps="30" amver="1028425" am="com.alightcreative.motion/5.0.273" amplatform="android" bgcolor="#ff101010">
  <media uri="amproj:img.png" filename="img.png" type="image/png" />
  <shape id="1" startTime="0" endTime="1000" fillType="media" fillImage="amproj:img.png" mediaFillMode="fill" s=".rect">
    <transform><location value="540,540"/></transform><property name="size" type="vec2" value="500,500"/>
    <effect id="com.alightcreative.effects.motionblur4"><property name="tune" value="1"/><property name="usePos" value="true"/><property name="useScale" value="true"/><property name="useAngle" value="true"/></effect>
    <effect id="com.alightcreative.effects.shake2"><property name="mag" value="12"/><property name="freq" value="1.5"/><property name="angle" value="120"/></effect>
    <effect id="com.alightcreative.effects.swing2"><property name="freq" value="2.5"/><property name="a1" value="1"/><property name="a2" value="-1"/><property name="type" value="0"/></effect>
    <effect id="com.alightcreative.effects.tile"><property name="scale" value="1.045"/><property name="mirror" value="true"/><property name="angle" value="0"/></effect>
  </shape>
</scene>`;
  const zip = makeZip({ 'project.xml': xml, 'img.png': bluePng });
  await page.evaluate((b64) => {
    const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const f = new File([bin], 'preview-quality.zip', { type: 'application/zip' });
    const dt = new DataTransfer(); dt.items.add(f);
    const inp = document.getElementById('fileInput'); inp.files = dt.files;
    inp.dispatchEvent(new Event('change', { bubbles: true }));
  }, Buffer.from(zip).toString('base64'));
  await page.waitForFunction(() => document.getElementById('overlay').hidden && document.querySelector('#sceneInfo .title')?.textContent === 'PreviewQualityTest', null, { timeout: 180000 });
  await page.waitForFunction(() => document.getElementById('sceneInfo').innerText.includes('WebGL GPU'), null, { timeout: 30000 });

  const engine = await page.evaluate(() => {
    const iframe = Array.from(document.querySelectorAll('iframe')).find(f => f.src.includes('/openmotion/'));
    const w = iframe.contentWindow;
    const shape = w.model.layers.find(l => l.amImport?.sourceId === '1');
    return {
      quality: w.localStorage.getItem('oms_preview_quality'),
      ignoredInStack: (shape?.effectStack || []).filter(e => /(?:motionblur4|shake2|swing2|tile)$/.test(e.specId || '')).map(e => ({ id: e.specId, enabled: e.enabled })),
      ignoredRaw: (shape?.amImport?.effects || []).filter(x => /(?:motionblur4|shake2|swing2|tile)"/.test(String(x))).length,
    };
  });
  assert.equal(engine.quality, '1', `expected full preview quality, got ${JSON.stringify(engine)}`);
  assert.equal(engine.ignoredInStack.length, 4, `expected four effects on the shape, got ${JSON.stringify(engine)}`);
  assert.ok(engine.ignoredInStack.every(e => e.enabled === true), `effects must stay active, got ${JSON.stringify(engine)}`);
  assert.equal(engine.ignoredRaw, 4, `effects must stay in raw AM effects: ${JSON.stringify(engine)}`);

  const qualities = {};
  for (const q of ['0.5', '0.25', '1']) {
    await page.locator(`#previewQuality [data-quality="${q}"]`).click();
    await page.waitForTimeout(350);
    qualities[q] = await page.evaluate(() => {
      const iframe = Array.from(document.querySelectorAll('iframe')).find(f => f.src.includes('/openmotion/'));
      const w = iframe.contentWindow;
      return { pref: w.omsPreviewQualityPreference?.(), scale: w.omsPreviewQualityScale?.(), stored: localStorage.getItem('oms_preview_quality'), canvas: w.renderer.canvas.width };
    });
  }
  assert.equal(qualities['0.5'].scale, 0.5, `expected half preview quality, got ${JSON.stringify(qualities)}`);
  assert.equal(qualities['0.25'].scale, 0.25, `expected quarter preview quality, got ${JSON.stringify(qualities)}`);
  assert.equal(qualities['1'].scale, 1, `expected full preview quality, got ${JSON.stringify(qualities)}`);
  assert.equal(qualities['0.5']?.canvas, 540, `expected half preview canvas 540, got ${JSON.stringify(qualities)}`);
  assert.equal(qualities['0.25']?.canvas, 270, `expected quarter preview canvas 270, got ${JSON.stringify(qualities)}`);
  assert.equal(qualities['1']?.canvas, 1080, `expected full preview canvas 1080, got ${JSON.stringify(qualities)}`);

  const cap = await page.evaluate(() => new Promise((resolve, reject) => {
    const iframe = Array.from(document.querySelectorAll('iframe')).find(f => f.src.includes('/openmotion/'));
    const timer = setTimeout(() => reject(new Error('captureRaw timeout')), 20000);
    const onMsg = (ev) => {
      if (!ev.data || ev.data.ciesOmReply !== 1 || ev.data.reqId !== 777) return;
      clearTimeout(timer);
      window.removeEventListener('message', onMsg);
      const r = ev.data.result || {};
      const px = new Uint8Array(r.pixels || []);
      const idx = (Math.floor((r.h || 1) / 2) * (r.w || 1) + Math.floor((r.w || 1) / 2)) * 4;
      resolve({ ok: ev.data.ok, error: ev.data.error, w: r.w, h: r.h, len: px.length, center: [px[idx], px[idx + 1], px[idx + 2]] });
    };
    window.addEventListener('message', onMsg);
    iframe.contentWindow.postMessage({ ciesOmRpc: 1, reqId: 777, op: 'captureRaw', tSec: 0.2, w: 270, h: 270 }, location.origin);
  }));
  assert.equal(cap.ok, true, `captureRaw failed: ${JSON.stringify(cap)}`);
  assert.deepEqual([cap.w, cap.h, cap.len], [270, 270, 270 * 270 * 4], `capture must render at requested size: ${JSON.stringify(cap)}`);
  assert.ok(cap.center[2] > 150 && cap.center[0] < 100, `captureRaw center must be blue: ${JSON.stringify(cap.center)}`);

  const after = await page.evaluate(() => {
    const iframe = Array.from(document.querySelectorAll('iframe')).find(f => f.src.includes('/openmotion/'));
    const w = iframe.contentWindow;
    w.OMBridge.renderAt(0.2, false, true);
    return { width: w.renderer.canvas.width, height: w.renderer.canvas.height, target: w.renderer._nativeExportTarget };
  });
  assert.deepEqual(after, { width: 1080, height: 1080, target: null }, `normal render must restore preview canvas size: ${JSON.stringify(after)}`);
  assert.equal(errors.length, 0, `page errors: ${errors.join('; ')}`);
  console.log('preview-quality pass', JSON.stringify({ engine, qualities, cap: { w: cap.w, h: cap.h, len: cap.len, center: cap.center }, after }));
} finally {
  await browser.close();
}
process.exit(0);
