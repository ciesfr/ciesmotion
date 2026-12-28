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

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--autoplay-policy=no-user-gesture-required'] });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 850 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('http://localhost:8000/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.getElementById('overlay').hidden, null, { timeout: 30000 });

  const bluePng = await page.evaluate(() => new Promise(res => {
    const c = document.createElement('canvas'); c.width = 256; c.height = 256;
    const x = c.getContext('2d'); x.fillStyle = '#2266ee'; x.fillRect(0, 0, 256, 256);
    c.toBlob(b => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.readAsDataURL(b); }, 'image/png');
  })).then(s => Buffer.from(s, 'base64'));

  const xml = `<?xml version="1.0"?><scene title="Mp4ExportTest" width="1080" height="1080" totalTime="3000" fps="30" amver="1028425" am="com.alightcreative.motion/5.0.273" amplatform="android" bgcolor="#ffffffff">
  <media uri="amproj:img.png" filename="img.png" type="image/png" />
  <media uri="amproj:tone.wav" filename="tone.wav" type="audio/wav" />
  <shape id="1" startTime="0" endTime="3000" fillType="media" fillImage="amproj:img.png" mediaFillMode="fill" s=".rect">
    <transform><location value="540,540"/></transform><property name="size" type="vec2" value="400,400"/>
  </shape>
  <audio id="a1" startTime="0" endTime="3000" src="amproj:tone.wav" />
</scene>`;
  const zip = makeZip({ 'project.xml': xml, 'img.png': bluePng, 'tone.wav': makeSineWav(3.2) });

  await page.evaluate((b64) => {
    const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const f = new File([bin], 'mp4test.zip', { type: 'application/zip' });
    const dt = new DataTransfer(); dt.items.add(f);
    const inp = document.getElementById('fileInput'); inp.files = dt.files;
    inp.dispatchEvent(new Event('change', { bubbles: true }));
  }, Buffer.from(zip).toString('base64'));

  await page.waitForFunction(() => document.getElementById('overlay').hidden && document.querySelector('#sceneInfo .title')?.textContent === 'Mp4ExportTest', null, { timeout: 180000 });
  await page.waitForFunction(() => document.getElementById('sceneInfo').innerText.includes('WebGL GPU'), null, { timeout: 30000 });

  await page.click('#exportMp4Btn');
  assert.equal(await page.evaluate(() => document.getElementById('mp4Dialog').open), true, 'MP4 dialog opens');
  await page.waitForTimeout(350);
  const dialogShotB64 = (await page.screenshot()).toString('base64');
  const dialogPixels = await page.evaluate(async (b64) => {
    const bmp = await createImageBitmap(await (await fetch('data:image/png;base64,' + b64)).blob());
    const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
    const x = c.getContext('2d'); x.drawImage(bmp, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data;
    let accent = 0, card = 0;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i + 1], b = d[i + 2];
      if (r > 60 && r < 140 && g > 175 && b > 230) accent++;
      if (r >= 21 && r <= 33 && g >= 23 && g <= 35 && b >= 26 && b <= 38) card++;
    }
    return { accent, card };
  }, dialogShotB64);
  assert.ok(dialogPixels.accent > 300, `expected visible cyan MP4 Start button pixels on dialog, got ${dialogPixels.accent}`);
  assert.ok(dialogPixels.card > 20000, `expected solid dialog card pixels above backdrop, got ${dialogPixels.card}`);
  await page.selectOption('#mp4Size', '540x540');
  await page.click('#mp4CloseBtn');
  assert.equal(await page.evaluate(() => document.getElementById('mp4Dialog').open), false, 'MP4 dialog closes');

  await page.click('#exportMp4Btn');
  await page.selectOption('#mp4Size', '540x540');
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 180000 }),
    page.click('#mp4StartBtn'),
  ]);
  assert.ok(download.suggestedFilename().endsWith('.mp4'), `expected .mp4 filename, got ${download.suggestedFilename()}`);
  const outPath = '/tmp/mp4-export-test.mp4';
  await download.saveAs(outPath);
  const mp4 = fs.readFileSync(outPath);
  assert.ok(mp4.length > 20000, `expected non-trivial MP4 size, got ${mp4.length}`);
  assert.equal(mp4.subarray(4, 8).toString('ascii'), 'ftyp');
  const tags = { avc1: mp4.indexOf('avc1'), soun: mp4.indexOf('soun'), opus: mp4.indexOf('Opus'), mp4a: mp4.indexOf('mp4a'), moov: mp4.indexOf('moov') };
  assert.ok(tags.avc1 > 0, 'MP4 has H.264 avc1 track');
  assert.ok(tags.soun > 0 && (tags.opus > 0 || tags.mp4a > 0), 'MP4 has audio track');

  const playback = await page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const video = document.createElement('video');
    video.muted = true;
    video.src = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }));
    document.body.appendChild(video);
    await new Promise((res, rej) => { video.onloadeddata = res; video.onerror = () => rej(new Error('video decode error')); });
    const cv = document.createElement('canvas'); cv.width = video.videoWidth; cv.height = video.videoHeight;
    const cx = cv.getContext('2d');
    const samples = [];
    for (const t of [0.3, 1.5, 2.7]) {
      await new Promise(res => { video.onseeked = res; video.currentTime = t; });
      await new Promise(res => { const id = setTimeout(res, 3000); video.requestVideoFrameCallback(() => { clearTimeout(id); res(); }); });
      cx.drawImage(video, 0, 0, cv.width, cv.height);
      const center = Array.from(cx.getImageData(Math.floor(cv.width / 2), Math.floor(cv.height / 2), 1, 1).data).slice(0, 3);
      const corner = Array.from(cx.getImageData(5, 5, 1, 1).data).slice(0, 3);
      samples.push({ t, center, corner });
    }
    video.remove();
    const ac = new AudioContext();
    const audio = await ac.decodeAudioData(bytes.slice().buffer);
    await ac.close();
    const ch = audio.getChannelData(0);
    let peak = 0;
    for (let i = 0; i < ch.length; i++) { const a = Math.abs(ch[i]); if (a > peak) peak = a; }
    return { duration: video.duration, w: video.videoWidth, h: video.videoHeight, samples, audioDuration: audio.duration, audioPeak: peak };
  }, mp4.toString('base64'));

  assert.equal(playback.w, 540);
  assert.equal(playback.h, 540);
  assert.ok(Math.abs(playback.duration - 3) < 0.2, `expected ~3s duration, got ${playback.duration}`);
  for (const s of playback.samples) {
    assert.ok(s.center[2] > 170 && s.center[0] < 90, `expected blue media in video center at ${s.t}s, got ${s.center}`);
    assert.ok(s.corner[0] > 220 && s.corner[1] > 220, `expected white background in corner at ${s.t}s, got ${s.corner}`);
  }
  assert.ok(Math.abs(playback.audioDuration - 3) < 0.2, `expected ~3s audio duration, got ${playback.audioDuration}`);
  assert.ok(playback.audioPeak > 0.3, `expected non-silent audio in MP4, peak ${playback.audioPeak}`);
  assert.equal(errors.length, 0, `page errors: ${errors.join('; ')}`);
  console.log('mp4-export pass', JSON.stringify({ bytes: mp4.length, tags, duration: playback.duration, audioDuration: playback.audioDuration, audioPeak: +playback.audioPeak.toFixed(3), samples: playback.samples }));
} finally {
  await browser.close();
}
process.exit(0);
