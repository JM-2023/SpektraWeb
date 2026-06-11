// Run against the native service and Vite (or Wrangler), using the 96 × 64 reference TIFF.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

import { tiffPixels } from './tiff.mjs';

function columnDifferences(on, off) {
  assert.equal(on.width, off.width);
  assert.equal(on.height, off.height);
  return Array.from({ length: on.width }, (_, x) => {
    let total = 0;
    for (let y = 4; y < on.height - 4; y++) {
      for (let c = 0; c < 3; c++) {
        const i = 6 * (y * on.width + x) + 2 * c;
        total += Math.abs(on.pixels.readUInt16LE(i) - off.pixels.readUInt16LE(i));
      }
    }
    return total / (3 * (on.height - 8));
  });
}

const mean = values => values.reduce((a, b) => a + b, 0) / values.length;
const baseURL = process.env.SPEKTRA_URL ?? 'http://127.0.0.1:5483';
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ baseURL, locale: 'en-US', viewport: { width: 1420, height: 900 } });
let auth, folder;
const errors = [];
page.on('pageerror', error => errors.push(error.message));
page.on('request', r => { if (r.headers().authorization) auth = r.headers().authorization; });
page.on('response', async response => {
  const path = new URL(response.url()).pathname;
  if (path.startsWith('/api/') && response.status() >= 400) {
    console.error(response.status(), path, (await response.text()).slice(0,500));
  }
});

async function exportPixels() {
  await page.getByTestId('export-button').click();
  const dialog = page.getByTestId('export-page');
  await dialog.getByText('TIFF 16-bit · ProPhoto', { exact: true }).click();
  const downloading = page.waitForEvent('download', { timeout: 180000 });
  await page.getByTestId('export-run').click();
  const download = await downloading;
  const pixels = tiffPixels(await readFile(await download.path()));
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  return pixels;
}

async function openSection(name) {
  const disclosure = page.locator('[data-section="' + name + '"] .disclosure');
  if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
}

async function moveAnchor(name, x, y) {
  const editor = page.locator('.mask-editor');
  await editor.scrollIntoViewIfNeeded();
  const area = await editor.boundingBox();
  const handle = await page.getByRole('button', { name }).boundingBox();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(area.x + area.width * x, area.y + area.height * y, { steps: 6 });
  await page.mouse.up();
}

try {
  let file = process.env.SPEKTRA_INPUT;
  if (!file) {
    folder = await mkdtemp(join(tmpdir(), 'spektra-mask-test-'));
    execFileSync('python3', ['-B', fileURLToPath(new URL('../server/verify_native.py', import.meta.url)), '--fixture', folder]);
    file = join(folder, 'target.tif');
  }
  await page.goto('/');
  await page.getByTestId('open-button').waitFor();
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByTestId('open-button').click(),
  ]);
  await chooser.setFiles(file);
  await page.getByTestId('tier-badge').waitFor({ timeout: 180000 });
  await page.locator('[data-section="filmFormat"]').getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'All effects off' }).click();
  await openSection('scene-masks');
  await page.getByRole('button', { name: '+ Linear gradient', exact: true }).click();
  await page.locator('.mask-editor').waitFor();
  await moveAnchor('Mask start point', 0.23, 0.5);
  await moveAnchor('Mask end point', 0.35, 0.5);
  const exposure = page.getByTestId('mask-exposure').locator('input');
  await exposure.fill('2');
  await exposure.press('Enter');
  const toggle = page.getByRole('switch', { name: 'Enable layer' });
  const fullOn = await exportPixels();
  await toggle.click();
  const fullOff = await exportPixels();

  await page.getByTestId('crop-tool').click();
  await openSection('crop');
  await page.getByTestId('crop-aspect').click();
  await page.getByRole('menuitem', { name: '1:1', exact: true }).click();
  await page.getByTestId('crop-tool').click();
  const cropOff = await exportPixels();
  await toggle.click();
  const cropOn = await exportPixels();

  assert.deepEqual([fullOn.width, fullOn.height, cropOn.width, cropOn.height], [96, 64, 64, 64]);
  const full = columnDifferences(fullOn, fullOff);
  const crop = columnDifferences(cropOn, cropOff);
  const masked = mean(full.slice(8, 20)), clear = mean(full.slice(45, 85));
  // The centred crop removes 16 columns from each side. A gradient rebuilt in crop
  // coordinates would have the wrong transition, even if it still affects pixels.
  const aligned = mean(crop.map((delta, x) => Math.abs(delta - full[x + 16])));
  const scaled = mean(crop.map((delta, x) => Math.abs(delta - full[Math.floor(x * 1.5)])));
  console.log({ masked, clear, aligned, scaled });
  assert.ok(masked > 100, 'exposure changes the masked pixels');
  assert.ok(clear < 2, 'pixels outside the gradient remain within two codes on average');
  assert.ok(mean(crop.slice(0, 6)) > 5 * mean(crop.slice(28, 55)), 'cropped export retains the gradient');
  assert.ok(aligned < 32 && aligned < 0.1 * scaled, 'crop preserves original mask coordinates');
  assert.deepEqual(errors, []);
} finally {
  if (auth) await page.request.delete(baseURL + '/api/session', { headers: { Authorization: auth } }).catch(() => {});
  await browser.close();
  if (folder) await rm(folder, { recursive: true, force: true });
}
