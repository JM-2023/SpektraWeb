// Run against the actual service (Vite + native host or Wrangler).
// A test failure must not leave a billable remote session open.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const baseURL = process.env.SPEKTRA_URL ?? 'http://127.0.0.1:5483';
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || undefined,
  args: ['--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ baseURL, locale: 'en-US', viewport: { width: 1420, height: 900 } });
const failures = [];
let auth;
page.on('pageerror', e => failures.push(e.message));
page.on('request', request => { const headers = request.headers(); if (headers.authorization) auth = headers.authorization; });
page.on('response', async response => {
  if (response.url().includes('/api/') && response.status() >= 400) {
    console.error(response.status(), new URL(response.url()).pathname, (await response.text()).slice(0, 600));
  }
});
try {
  await page.goto('/');
  const file = process.env.SPEKTRA_INPUT ?? fileURLToPath(new URL('../public/assets/sample.jpg', import.meta.url));
  const chooser = page.waitForEvent('filechooser');
  await page.getByTestId('open-button').click();
  await (await chooser).setFiles(file);
  await page.getByTestId('tier-badge').waitFor({ timeout: 180000 });
  assert.equal(await page.locator('.canvas-message').count(), 0);
  // The proof is a readback of the transformed WebGL frame. A nonempty
  // screenshot could contain only the controls even with a broken shader.
  if (!await page.getByTestId('navigator').isVisible()) await page.locator('[data-section="navigator"] .disclosure').click();
  const range = await page.waitForFunction(() => {
    const c = document.querySelector('[data-testid="navigator"] canvas');
    if (!c || !c.width || !c.height) return false;
    const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let lo = 255, hi = 0;
    for (let i = 0; i < data.length; i += 4) { lo = Math.min(lo, data[i]); hi = Math.max(hi, data[i]); }
    return hi - lo > 8 && hi - lo;
  }, undefined, { timeout: 60000 });
  console.log('Navigator pixel range', await range.jsonValue());
  // A GPU context can disappear when a large image tab is backgrounded.
  // Restore it and read the actual visible framebuffer before editing again.
  await page.evaluate(async () => {
    const canvas = document.querySelector('.canvas-gl');
    const gl = canvas.getContext('webgl2');
    const extension = gl.getExtension('WEBGL_lose_context');
    if (!extension) throw Error('Chromium did not expose the context-loss test extension');
    const restored = new Promise(resolve => canvas.addEventListener('webglcontextrestored', resolve, { once:true }));
    const lost = new Promise(resolve => canvas.addEventListener('webglcontextlost', resolve, { once:true }));
    extension.loseContext();
    await lost;
    await new Promise(resolve => setTimeout(resolve, 100));
    extension.restoreContext();
    await restored;
  });
  await page.waitForFunction(() => {
    const gl = document.querySelector('.canvas-gl').getContext('webgl2');
    if (gl.isContextLost()) return false;
    const row = new Uint8Array(gl.drawingBufferWidth * 4);
    gl.readPixels(0, Math.floor(gl.drawingBufferHeight / 2), row.length / 4, 1, gl.RGBA, gl.UNSIGNED_BYTE, row);
    let lo = 255, hi = 0;
    for (let i=0; i<row.length; i+=4) { lo = Math.min(lo, row[i]); hi = Math.max(hi,row[i]); }
    return hi-lo > 16;
  }, undefined, { timeout:15000 });
  await page.getByTestId('crop-tool').click();
  if (!await page.getByTestId('rotate-right').isVisible()) await page.locator('[data-section="crop"] .disclosure').click();
  await page.getByTestId('rotate-right').click();
  await page.getByTestId('crop-tool').click();
  await page.getByRole('navigation').getByRole('button', {name: 'Edit', exact: true}).click();
  const exposure = page.getByTestId('adj-exposure').locator('input');
  if (!await exposure.isVisible()) await page.locator('[data-section="exposure2"] .disclosure').click();
  await exposure.fill('0.5');
  await exposure.press('Enter');
  await page.getByTestId('export-button').click();
  await page.getByTestId('export-page').getByText('TIFF 16-bit · ProPhoto', { exact: true }).click();
  const downloaded = page.waitForEvent('download', { timeout: 180000 });
  await page.getByTestId('export-run').click();
  const download = await downloaded;
  const bytes = await readFile(await download.path());
  assert.equal(bytes.subarray(0, 2).toString(), 'II');
  const tags = new Map();
  const ifd = bytes.readUInt32LE(4);
  for (let i = 0; i < bytes.readUInt16LE(ifd); i++) {
    const offset = ifd + 2 + i * 12;
    tags.set(bytes.readUInt16LE(offset), bytes.readUInt32LE(offset + 8));
  }
  assert.ok(tags.has(34675), 'embedded ICC profile');
  assert.ok(tags.has(258) && bytes.readUInt16LE(tags.get(258)) === 16, 'TIFF samples are 16-bit');
  if (process.env.SPEKTRA_EXPECT_WIDTH) assert.equal(tags.get(256), Number(process.env.SPEKTRA_EXPECT_WIDTH));
  if (process.env.SPEKTRA_EXPECT_HEIGHT) assert.equal(tags.get(257), Number(process.env.SPEKTRA_EXPECT_HEIGHT));
  console.log('Downloaded', download.suggestedFilename(), tags.get(256), '×', tags.get(257), bytes.length, 'bytes');
  await page.reload();
  await page.locator('.tier-badge.full').waitFor({ timeout: 180000 });
  if (!await page.getByTestId('navigator').isVisible()) await page.locator('[data-section="navigator"] .disclosure').click();
  // The library thumbnail must keep the finished crop and exposure after the full render lands.
  const thumbError = await page.waitForFunction(() => {
    const nav = document.querySelector('[data-testid="navigator"] canvas');
    const thumb = document.querySelector('.filmstrip .thumb.open canvas');
    if (!nav || !thumb || Math.abs(nav.width / nav.height - thumb.width / thumb.height) > 0.03) return false;
    function mean(canvas) {
      const {data} = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      const sums = [0, 0, 0];
      if (data[3] !== 255) return null;
      for (let i = 0; i < data.length; i += 4)
        for (let c = 0; c < 3; c++) sums[c] += data[i+c];
      return sums.map(value => value / (canvas.width * canvas.height));
    }
    const a = mean(nav), b = mean(thumb);
    if (!a || !b) return false;
    const delta = Math.max(...a.map((v,c) => Math.abs(v - b[c])));
    return delta < 4 && {delta};
  }, undefined, {timeout: 15000});
  console.log('Navigator and library thumbnail maximum mean-channel difference', (await thumbError.jsonValue()).delta);
  for (const mode of ['Library', 'Light table']) {
    await page.getByRole('navigation').getByRole('button', { name:mode, exact:true }).click();
    await page.getByTestId('export-button').click();
    await page.waitForFunction(ratio => {
      const c = document.querySelector('[data-testid="export-proof"]');
      if (!c || !c.height || Math.abs(c.width / c.height - ratio) > 0.01) return false;
      return c.getContext('2d').getImageData(c.width / 2, c.height / 2, 1, 1).data[3] === 255;
    }, tags.get(256)/tags.get(257), { timeout:15000 });
    await page.getByTestId('export-page').getByRole('button', { name:'Close', exact:true }).click();
  }
  assert.deepEqual(failures, []);
} finally {
  if (auth) await page.request.delete(baseURL + '/api/session', { headers: { Authorization: auth } }).catch(() => {});
  await browser.close();
}
