/**
 * Rasterizes client/public/icons/icon.svg into the PNG sizes the web app manifest needs.
 * Usage: node scripts/build-icons.mjs (requires the Playwright Chromium used by the end-to-end tests).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const directory = new URL('../client/public/icons/', import.meta.url);
const svg = readFileSync(new URL('icon.svg', directory), 'utf8');
const browser = await chromium.launch();

async function render(name, size, { inset = 0, square = false } = {}) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  const inner = size * (1 - inset * 2);
  // Maskable and Apple icons are cropped by the platform, so they fill the square with the background color.
  await page.setContent(
    `<style>*{margin:0}body{width:${size}px;height:${size}px;display:grid;place-items:center;background:${square ? '#0b5c6b' : 'transparent'}}svg{width:${inner}px;height:${inner}px;display:block}</style>${svg}`,
  );
  await page.screenshot({ path: fileURLToPath(new URL(name, directory)), omitBackground: !square });
  await page.close();
}

await render('icon-192.png', 192);
await render('icon-512.png', 512);
await render('icon-maskable-512.png', 512, { inset: 0.1, square: true });
await render('apple-touch-icon.png', 180, { inset: 0.04, square: true });
await browser.close();
