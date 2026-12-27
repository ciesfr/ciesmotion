import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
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

const wav = makeSineWav(6);
const xml = `<scene title="AudioTest" width="1080" height="1080" totalTime="6000" fps="30" bgcolor="#ff101010">
  <media uri="amproj:tone.wav" filename="tone.wav" type="audio/wav" />
  <media uri="amproj:tone2.wav" filename="tone2.wav" type="audio/wav" />
  <shape id="1" startTime="0" endTime="6000" fillType="color" s=".rect"><transform><location value="540,540"/></transform><fillColor value="#ff224488"/><property name="size" type="vec2" value="400,400"/></shape>
  <audio id="a1" startTime="500" endTime="4500" inTime="1000" outTime="4000" src="amproj:tone.wav"><gain value="0.5" /></audio>
  <audio id="a2" startTime="2000" endTime="3200" src="amproj:tone2.wav" />
  <audio id="a3" startTime="0" endTime="6000" src="amproj:tone.wav" hidden="true" />
</scene>`;
const zip = makeZip({ 'project.xml': xml, 'tone.wav': wav, 'tone2.wav': wav });

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1100, height: 850 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
await page.goto('http://localhost:8000/', { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => document.getElementById('overlay').hidden, null, { timeout: 30000 });
await page.locator('#fileInput').setInputFiles({ name: 'audio.zip', mimeType: 'application/zip', buffer: Buffer.from(zip) });
await page.waitForFunction(() => document.getElementById('overlay').hidden && document.querySelector('#sceneInfo .title')?.textContent === 'AudioTest', null, { timeout: 30000 });

const readAudio = () => page.evaluate(() => Array.from(document.querySelectorAll('[data-audio-tracks] audio')).map((el) => ({
  paused: el.paused, time: el.currentTime, volume: el.volume, rate: el.playbackRate, readyState: el.readyState,
})));

const init = await readAudio();
assert.equal(init.length, 3, `expected 3 audio elements, got ${init.length}`);
assert.ok(init.every((a) => a.paused), 'all audio paused before Play');

await page.evaluate(() => {
  const el = document.querySelector('[data-audio-tracks] audio');
  window.__audioSamples = [];
  const id = setInterval(() => window.__audioSamples.push(el.currentTime), 120);
  setTimeout(() => clearInterval(id), 1600);
});
await page.click('#playBtn');
await page.waitForFunction(() => Number(document.getElementById('timeRange').value) >= 1100, null, { timeout: 10000 });
const mid1 = await readAudio();
assert.equal(mid1[0].paused, false, `track A should be playing at t~1.1s, got ${JSON.stringify(mid1[0])}`);
assert.ok(mid1[0].time > 1.2 && mid1[0].time < 2.8, `track A source time should be trim offset (~0.6s into source + 1.0s = ~1.6s), got ${mid1[0].time}`);
assert.ok(Math.abs(mid1[0].volume - 0.5) < 0.01, `track A gain 0.5 expected, got ${mid1[0].volume}`);
assert.equal(mid1[1].paused, true, 'track B before 2000ms start should be paused');
assert.equal(mid1[2].paused, true, 'hidden track C must stay paused');

await page.waitForTimeout(1100);
const samples = await page.evaluate(() => window.__audioSamples);
let maxBackstep = 0;
for (let i = 1; i < samples.length; i++) maxBackstep = Math.max(maxBackstep, samples[i - 1] - samples[i]);
assert.ok(samples.length > 5 && samples[samples.length - 1] > samples[0], `audio clock must advance, samples=${JSON.stringify(samples)}`);
assert.ok(maxBackstep < 0.12, `audio must not stutter from repeated seeking (maxBackstep=${maxBackstep.toFixed(3)}s)`);

await page.evaluate(() => { const r = document.getElementById('timeRange'); r.value = '2500'; r.dispatchEvent(new Event('input', { bubbles: true })); });
await page.waitForTimeout(600);
const mid2 = await readAudio();
assert.equal(mid2[0].paused, false, 'track A active after seek');
assert.equal(mid2[1].paused, false, 'track B active after seek to 2.5s');
assert.ok(mid2[1].time > 0.3 && mid2[1].time < 1.4, `track B position should be ~0.5s after seek to 2.5s (inTime=0), got ${mid2[1].time}`);
assert.equal(mid2[2].paused, true, 'hidden track C still paused');

await page.evaluate(() => { const r = document.getElementById('timeRange'); r.value = '5000'; r.dispatchEvent(new Event('input', { bubbles: true })); });
await page.waitForTimeout(400);
const afterEnd = await readAudio();
assert.ok(afterEnd.every((a) => a.paused), `all tracks past endTime should be paused, got ${JSON.stringify(afterEnd)}`);

await page.click('#playBtn');
await page.evaluate(() => { const r = document.getElementById('timeRange'); r.value = '1200'; r.dispatchEvent(new Event('input', { bubbles: true })); });
await page.waitForTimeout(200);
const pausedState = await readAudio();
assert.ok(pausedState.every((a) => a.paused), 'all audio paused when transport paused');

await page.evaluate(() => { const r = document.getElementById('timeRange'); r.value = '1000'; r.dispatchEvent(new Event('input', { bubbles: true })); });
await page.click('#playBtn');
await page.click('#playBtn');
await page.waitForTimeout(600);
const racePaused = await readAudio();
assert.ok(racePaused.every((a) => a.paused), `play-then-immediate-pause race must leave audio paused, got ${JSON.stringify(racePaused)}`);

await page.locator('#fileInput').setInputFiles({ name: 'noaudio.xml', mimeType: 'text/xml', buffer: Buffer.from('<scene title="NoAudio" width="540" height="540" totalTime="1000" fps="30"><shape id="1" startTime="0" endTime="1000" fillType="color" s=".rect"><property name="size" type="vec2" value="100,100"/></shape></scene>') });
await page.waitForFunction(() => document.getElementById('overlay').hidden && document.querySelector('#sceneInfo .title')?.textContent === 'NoAudio', null, { timeout: 30000 });
const remaining = await page.evaluate(() => document.querySelectorAll('[data-audio-tracks] audio').length);
assert.equal(remaining, 0, 'audio elements cleaned up on project switch');
assert.equal(pageErrors.length, 0, `page errors: ${pageErrors.join('; ')}`);

console.log('audio-play pass', JSON.stringify({ initialCount: init.length, trackAAt1s: mid1[0], trackBAfterSeek: mid2[1] }));
await browser.close();
