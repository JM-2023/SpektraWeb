// Run against Vite to compare a single native RGBA16 texture with several
// texture slices on the same GPU, including interpolated samples on the seams.
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || undefined,
  args: ['--enable-unsafe-swiftshader'],
});
try {
  const page = await browser.newPage({ baseURL: process.env.SPEKTRA_URL || 'http://127.0.0.1:5173' });
  await page.goto('/assets/sample.jpg');
  const result = await page.evaluate(async () => {
    const { GLRenderer } = await import('/src/canvas/glRenderer.ts');
    const { GEOMETRY_DEFAULT } = await import('/src/shared/geometry.ts');
    const { ADJUSTMENTS_DEFAULT } = await import('/src/shared/adjustments.ts');
    const renderer = new GLRenderer(document.createElement('canvas'));
    const sourceSize = { width: 97, height: 81 };
    const viewport = { width: 193, height: 139 };
    const pixels = new Uint16Array(sourceSize.width * sourceSize.height * 4);
    for (let i = 0; i < pixels.length; i += 4) {
      const p = i / 4;
      pixels.set([p * 2039, p * 511, p * 13, 65535], i);
    }
    const frame = { ...sourceSize, data: new Uint8Array(pixels.buffer) };
    const state = { viewport, offset: { x: 0, y: 0 }, outSize: viewport, display: GEOMETRY_DEFAULT,
      editingCrop: null, sourceSize, adjustments: ADJUSTMENTS_DEFAULT, compare: 0, split: 0.5, surround: 0 };
    const read = () => {
      renderer.setImage(frame);
      return renderer.renderOutput(state, viewport.width, viewport.height);
    };
    const single = read();
    // Emulate a smaller device without allocating a multi-gigabyte test image.
    Object.defineProperty(renderer, 'maxTexture', { value: 32 });
    const tiled = read();
    let different = 0, min = 255, max = 0;
    for (let i = 0; i < single.length; i++) {
      if (single[i] !== tiled[i]) different++;
      if (i % 4 === 0) { min = Math.min(min, tiled[i]); max = Math.max(max, tiled[i]); }
    }
    return { different, range: max - min, bytes: tiled.length, glError: renderer.gl.getError() };
  });
  assert.equal(result.glError, 0);
  assert.equal(result.bytes, 193 * 139 * 4);
  assert.ok(result.range > 120);
  assert.equal(result.different, 0);
  console.log('RGBA16 texture slices and fractional zoom', result);
} finally {
  await browser.close();
}
