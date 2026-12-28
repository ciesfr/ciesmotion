import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { makeZip } from './ziputil.mjs';

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--autoplay-policy=no-user-gesture-required'] });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('http://localhost:8000/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.getElementById('overlay')?.hidden && (document.querySelector('#sceneInfo .title')?.textContent || '') === 'Demo Template', null, { timeout: 60000 });

  const gaps = await page.evaluate(() => {
    const out = {};
    for (const sel of ['label[for="fileInput"]', '#exportBtn']) {
      const el = document.querySelector(sel);
      const sp = el.querySelector('.wide-only');
      if (getComputedStyle(sp).display === 'none') { out[sel] = 'hidden'; continue; }
      const range = document.createRange();
      range.selectNodeContents(el.firstChild);
      out[sel] = +(sp.getBoundingClientRect().left - range.getBoundingClientRect().right).toFixed(1);
    }
    return out;
  });
  for (const v of Object.values(gaps)) assert.ok(v === 'hidden' || v >= 3, `expected visible gap between label words, got ${JSON.stringify(gaps)}`);

  await page.locator('#exportMp4Btn').focus();
  await page.keyboard.press('Space');
  assert.equal(await page.evaluate(() => document.getElementById('mp4Dialog').open), true, 'Space on Export MP4 button opens dialog');
  await page.keyboard.press('ArrowLeft');
  const dialogState = await page.evaluate(() => ({
    open: document.getElementById('mp4Dialog').open,
    t0: document.getElementById('timeRange').value,
  }));
  await page.keyboard.press('ArrowLeft');
  const tAfter = await page.evaluate(() => document.getElementById('timeRange').value);
  assert.equal(tAfter, dialogState.t0, 'ArrowLeft inside open dialog does not scrub background timeline');
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => document.getElementById('mp4Dialog').open), false, 'Escape closes non-exporting MP4 dialog');

  const makeTinyZip = (title, colorHex) => {
    const xml = `<?xml version="1.0"?><scene title="${title}" width="540" height="540" totalTime="2000" fps="30" bgcolor="#ffffffff" amver="1028425" am="com.alightcreative.motion/5.0" amplatform="android">
  <media uri="amproj:p.png" filename="p.png" type="image/png" />
  <shape id="1" startTime="0" endTime="2000" fillType="media" fillImage="amproj:p.png" s=".rect"><transform><location value="270,270"/></transform><property name="size" type="vec2" value="200,200"/></shape>
</scene>`;
    return { xml, title, colorHex };
  };
  const pngB64 = (color) => page.evaluate((c) => new Promise(res => {
    const cv = document.createElement('canvas'); cv.width = 64; cv.height = 64;
    const x = cv.getContext('2d'); x.fillStyle = c; x.fillRect(0, 0, 64, 64);
    cv.toBlob(b => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.readAsDataURL(b); }, 'image/png');
  }), color);

  const projA = makeTinyZip('BaseProject', '#0000ff');
  const zipA = makeZip({ 'project.xml': projA.xml, 'p.png': Buffer.from(await pngB64('#0000ff'), 'base64') });
  await page.setInputFiles('#fileInput', { name: 'base.zip', mimeType: 'application/zip', buffer: Buffer.from(zipA) });
  await page.waitForFunction(() => document.querySelector('#sceneInfo .title')?.textContent === 'BaseProject' && document.getElementById('overlay')?.hidden, null, { timeout: 60000 });

  const projB = makeTinyZip('DroppedZipProject', '#00aa44');
  const zipB = Buffer.from(makeZip({ 'project.xml': projB.xml, 'p.png': Buffer.from(await pngB64('#00aa44'), 'base64') })).toString('base64');
  await page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const f = new File([bytes], 'dropped-project.zip', { type: 'application/zip' });
    const dt = new DataTransfer(); dt.items.add(f);
    document.querySelector('.media-card').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, zipB);
  await page.waitForFunction(() => document.querySelector('#sceneInfo .title')?.textContent === 'DroppedZipProject' && document.getElementById('overlay')?.hidden, null, { timeout: 60000 });
  const toastAfterZipDrop = await page.evaluate(() => document.getElementById('toast')?.textContent || '');
  assert.ok(!toastAfterZipDrop.includes('Drop a photo'), `zip dropped on media card should load project, got toast ${toastAfterZipDrop}`);

  const redPngB64 = await pngB64('#ff2222');
  const dragResult = await page.evaluate((pngB64) => {
    const bytes = Uint8Array.from(atob(pngB64), c => c.charCodeAt(0));
    const f = new File([bytes], 'photo-red.png', { type: 'image/png' });
    const stageDt = new DataTransfer(); stageDt.items.add(f);
    document.getElementById('stageView').dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: stageDt }));
    const bodyDraggingOnStage = document.body.classList.contains('dragging');
    const card = document.querySelector('.media-card');
    card.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: stageDt }));
    const bodyDraggingOnCard = document.body.classList.contains('dragging');
    const cardHighlighted = card.classList.contains('drop-target');
    const dropDt = new DataTransfer(); dropDt.items.add(f);
    card.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dropDt }));
    return { bodyDraggingOnStage, bodyDraggingOnCard, cardHighlighted };
  }, redPngB64);
  assert.deepEqual(dragResult, { bodyDraggingOnStage: true, bodyDraggingOnCard: false, cardHighlighted: true }, `drag veil and card highlight states wrong: ${JSON.stringify(dragResult)}`);
  await page.waitForFunction(() => document.querySelectorAll('.media-card.replaced').length === 1 && document.getElementById('overlay')?.hidden, null, { timeout: 30000 });
  assert.equal(await page.evaluate(() => document.body.classList.contains('dragging') || document.querySelectorAll('.drop-target').length > 0), false, 'no leftover drag highlight after photo drop');

  const c = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await c.goto('http://localhost:8000/compare.html', { waitUntil: 'domcontentloaded' });
  await c.waitForFunction(() => document.getElementById('compareStatus')?.textContent.startsWith('Loaded'), null, { timeout: 180000 });
  const cmp = await c.evaluate(() => {
    const nd = document.querySelector('.note-details');
    const sum = nd.querySelector('summary');
    return {
      summaryColor: getComputedStyle(sum).color,
      noteBorder: getComputedStyle(nd).borderTopWidth,
      brandText: document.querySelector('h1')?.textContent,
    };
  });
  assert.equal(cmp.noteBorder, '0px', `compare explainer should have no card border, got ${cmp.noteBorder}`);
  assert.ok(cmp.brandText.includes('ciesmotion'), `compare header should name ciesmotion, got ${cmp.brandText}`);
  assert.equal(errors.length, 0, `page errors: ${errors.join('; ')}`);
  console.log('ui-interactions pass', JSON.stringify({ gaps, toastAfterZipDrop, dragResult, compare: cmp }));
} finally {
  await browser.close();
}
process.exit(0);
