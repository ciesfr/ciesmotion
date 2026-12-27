import { chromium } from 'playwright-core';
import fs from 'fs';
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox','--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('console', m => console.log('CONSOLE', m.type(), m.text()));
page.on('pageerror', e => console.log('PAGEERROR', e.message));
await page.goto('http://localhost:8000', { waitUntil: 'networkidle' });
await page.waitForTimeout(800);
console.log('title', await page.title(), 'media cards', await page.locator('.media-card').count());
await page.screenshot({ path: '/data/workspace/absent-web/screenshot-demo.png' });
await page.fill('#linkInput', 'https://alight.link/Z9HYTtqXUSu6xCtw5');
await page.click('#loadBtn');
await page.waitForFunction(() => !document.getElementById('overlay').hidden || document.querySelector('#sceneInfo .title')?.textContent?.includes('New Project'), null, { timeout: 60000 }); await page.waitForFunction(() => document.getElementById('overlay').hidden, null, { timeout: 60000 });
await page.waitForTimeout(1500);
console.log('after link cards', await page.locator('.media-card').count(), 'info:', (await page.locator('#sceneInfo').innerText()).slice(0,300).replace(/\n/g,' | '));
await page.screenshot({ path: '/data/workspace/absent-web/screenshot-link.png' });
const files = fs.readdirSync('/data/workspace/sample/extracted').filter(f => f.endsWith('.jpg'));
await page.locator('input[data-replace]').first().setInputFiles('/data/workspace/sample/extracted/' + files[0]);
await page.waitForTimeout(1500);
console.log('after replace:', (await page.locator('#sceneInfo').innerText()).slice(0,260).replace(/\n/g,' | '));
await page.screenshot({ path: '/data/workspace/absent-web/screenshot-replaced.png' });
await page.locator('#timeRange').fill('1400');
await page.waitForTimeout(500);
await page.screenshot({ path: '/data/workspace/absent-web/screenshot-time.png' });
const [download] = await Promise.all([
  page.waitForEvent('download', { timeout: 15000 }),
  page.click('#exportBtn2'),
]);
const out = '/tmp/exported.zip';
await download.saveAs(out);
console.log('downloaded', download.suggestedFilename(), fs.statSync(out).size);
await browser.close();
