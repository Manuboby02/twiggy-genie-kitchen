import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { startSandbox } from './harness.js';
const executable =
  process.env.CHROME_PATH ||
  [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].find(existsSync);
if (!executable) throw Error('Set CHROME_PATH to your Chromium browser executable.');
const hostedUrl = process.argv[2];
const host = hostedUrl ? undefined : await startSandbox();
let browser;
try {
  browser = await chromium.launch({ executablePath: executable, headless: true });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(hostedUrl ?? host.url, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.getByText('None specified').waitFor();
  await page.locator('.food1').evaluate(async (el) => {
    const i = new Image();
    i.src = getComputedStyle(el).backgroundImage.slice(5, -2);
    await i.decode();
  });
  mkdirSync('test-results', { recursive: true });
  await page.screenshot({ path: 'test-results/genie-desktop.png', fullPage: true });
  await page.getByRole('button', { name: /Comfort food/ }).click();
  await page.getByRole('button', { name: 'Yes, place order' }).waitFor();
  await page.locator('#count').filter({ hasText: /^1 item$/ }).waitFor();
  await page.getByRole('button', { name: 'Yes, place order' }).click();
  await page.getByText('Order placed at', { exact: false }).waitFor();
  await page.getByText('Your cart is empty').waitFor();
  await page.getByRole('button', { name: 'Orders', exact: true }).click();
  await page.locator('#orders .order').waitFor();
  await page.getByRole('button', { name: 'Kitchens', exact: true }).click();
  await page.getByRole('button', { name: 'View menu' }).first().click();
  await page.getByRole('button', { name: 'Add to cart' }).first().waitFor();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Genie', exact: true }).click();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await page.screenshot({ path: 'test-results/genie-mobile.png', fullPage: true });
  assert.deepEqual(errors, []);
  console.log(
    'PASS desktop ordering, live cart, confirmations, order history, kitchen menus, mobile viewport and browser console.',
  );
} finally {
  await browser?.close();
  await host?.close();
}
