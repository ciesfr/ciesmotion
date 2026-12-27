import { chromium } from 'playwright-core';
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on('pageerror', e => console.log('PAGEERROR', e.message));
await page.goto('http://localhost:8000/?url=' + encodeURIComponent('https://alightcreative.com/am/share/u/cpXu9sjWvdNKLWvmIINMSywbdb93/p/ujTep5T5FH-f165c64a184479fe'), { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => document.getElementById('overlay').hidden && (document.querySelector('#sceneInfo .title')?.textContent || '').includes('somebody'), null, { timeout: 90000 });
await page.waitForTimeout(500);
console.log((await page.locator('#sceneInfo').innerText()).slice(0, 400).replace(/\n/g, ' | '));
for (const t of [1000, 3000, 7000, 12000]) {
  await page.locator('#timeRange').fill(String(t));
  await page.waitForTimeout(300);
  await page.screenshot({ path: `screenshot-link2-${t}.png` });
}
await browser.close();
