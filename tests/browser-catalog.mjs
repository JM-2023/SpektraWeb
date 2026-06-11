// Run against Vite with a real rendering service configured.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
const page = await browser.newPage({ baseURL: process.env.SPEKTRA_URL || 'http://127.0.0.1:5173' });
try {
  await page.route('**/catalog-test', route => route.fulfill({ contentType: 'text/html', body: '<body>SpektraWeb catalogue</body>' }));
  await page.goto('/catalog-test');
  const imported = await page.evaluate(async () => {
    const { readCatalogue, saveSnapshot } = await import('/src/library/catalog.ts');
    const first = crypto.randomUUID(), second = crypto.randomUUID();
    const collection = label => ({ version: 1, items: [{ name: label, stage: 'scene' }] });
    const frames = [first, second].map((id, i) => ({
      id, fileName: 'same.png', picture: { relative: { _0: 'pictures/same.png' } }, variant: 'v' + i,
      edit: { schemaVersion: 5, params: { filmStock: 'kodak_portra_400' }, layers: collection('embedded') },
    }));
    const database = new File([JSON.stringify({ schemaVersion: 1, frames })], 'library.json');
    const shelf = label => new File([JSON.stringify({ version: 1, frames: {
      [second.toUpperCase()]: collection(label),
    } })], 'layers.json');
    const original = await readCatalogue([database]);
    const joined = await readCatalogue([database, shelf('side file')]);
    await saveSnapshot(joined);
    const again = await readCatalogue([database, shelf('side file')]);
    const changed = await readCatalogue([database, shelf('changed')]);
    return {
      variants: joined.manifest.images[0].variants.map(v => v.edit.layers.items[0].name),
      original: original.manifest.images[0].variants[1].edit.layers.items[0].name,
      modified: changed.manifest.images[0].variants[1].edit.layers.items[0].name,
      identities: new Set([original.id, joined.id, changed.id]).size, reused: again.id === joined.id,
    };
  });
  assert.deepEqual(imported, { variants: ['embedded', 'side file'], original: 'embedded', modified: 'changed', identities: 3, reused: true });
  await page.evaluate(async () => {
    const { host } = await import('/src/host/client.ts');
    const { importFiles } = await import('/src/platform/library.ts');
    const { newSidecar } = await import('/src/shared/sidecar.ts');
    const { StockCatalog } = await import('/src/shared/stocks.ts');
    const { DEFAULT_RECIPES } = await import('/src/export/recipes.ts');
    const { exportFrame } = await import('/src/export/exporter.ts');
    const canvas = document.createElement('canvas');
    canvas.width = 96; canvas.height = 64;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#856c58'; ctx.fillRect(0, 0, 96, 64);
    const png = await new Promise(resolve => canvas.toBlob(resolve));
    const [path] = await importFiles([new File([png], 'di.png')]);
    const engine = host(), edit = newSidecar();
    edit.params = { ...edit.params, printStock: 'kodak_portra_endura' };
    const opened = await engine.open(path, { film_stock: edit.params.filmStock, print_stock: edit.params.printStock });
    window.saveNegative = async () => exportFrame({ ...DEFAULT_RECIPES[0], format: 'di', existing: 'overwrite' }, {
      path, session: opened.session, params: edit.params, geometry: edit.geometry,
      adjustments: edit.adjustments, native: { width: opened.width, height: opened.height },
    }, new StockCatalog([]), ['write_image']);
  });
  for (let n = 0; n < 2; n++) {
    const pending = page.waitForEvent('download', { timeout: 180000 });
    const result = await page.evaluate(() => window.saveNegative());
    assert.equal(result.kind, 'written', result.message);
    const file = await pending;
    assert.equal(file.suggestedFilename(), 'di.tif');
    const bytes = await readFile(await file.path());
    const ifd = bytes.readUInt32LE(4), tags = new Map();
    for (let i = 0; i < bytes.readUInt16LE(ifd); i++) {
      const offset = ifd + 2 + 12 * i;
      tags.set(bytes.readUInt16LE(offset), bytes.readUInt32LE(offset + 8));
    }
    assert.deepEqual([result.width, result.height, tags.get(256), tags.get(257)], [96, 64, 96, 64]);
  }
  console.log('Native library variants retained their own mask records. Both digital intermediate exports wrote a 96 × 64 TIFF.');
} finally {
  await page.evaluate(async () => {
    const token = sessionStorage.getItem('spk.render.workspace');
    if (token) await fetch('/api/session', { method: 'DELETE', headers: { Authorization: 'Bearer ' + token } });
  }).catch(() => {});
  await browser.close();
}
