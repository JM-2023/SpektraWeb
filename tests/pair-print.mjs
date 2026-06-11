import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { tiffPixels } from './tiff.mjs';

const baseURL = process.env.SPEKTRA_URL ?? 'http://127.0.0.1:5173';
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined,
  args: ['--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ baseURL, locale: 'en-US', viewport: { width: 1440, height: 900 } });
const folder = await mkdtemp(join(tmpdir(), 'spektra-pair-'));
const errors = [];
let auth;
const requestedPairs=[];
page.on('pageerror', e=>errors.push(e.message));
page.on('request', r=>{
  if(r.headers().authorization) auth = r.headers().authorization;
  if(/\/host\/(open|redecode)$/.test(new URL(r.url()).pathname)) {
    const pair=r.postDataJSON()?.decode?.pair;
    if(pair)requestedPairs.push(pair);
  }
});

async function exportTIFF() {
  await page.getByTestId('export-button').click();
  const dialog = page.getByTestId('export-page');
  await dialog.getByText('TIFF 16-bit · ProPhoto', { exact:true }).click();
  const downloading = page.waitForEvent('download', {timeout:120000});
  await page.getByTestId('export-run').click();
  const result = tiffPixels(await readFile(await (await downloading).path()));
  await dialog.getByRole('button', { name:'Close', exact:true }).click();
  return result;
}
function compare(before, after, insideGate = false) {
  assert.deepEqual([after.width, after.height], [before.width, before.height]);
  const means = [0, 0], counts = [0, 0];
  for (let y = 0; y < before.height; y++) {
    for (let x = 0; x < before.width; x++) {
      const nx = before.width > before.height ? (x + .5) / before.width : (y + .5) / before.height;
      const perpendicular=before.width>before.height?(y+.5)/before.height:(x+.5)/before.width;
      if(insideGate && (perpendicular<.15 || perpendicular>.85))continue;
      if (nx < .05 || nx > .95 || Math.abs(nx-.5) < .08) continue;
      const side = Number(nx > .5);
      for (let c = 0; c < 3; c++) {
        const i = 6 * (y * before.width + x) + 2 * c;
        means[side] += Math.abs(after.pixels.readUInt16LE(i) - before.pixels.readUInt16LE(i));
        counts[side]++;
      }
    }
  }
  return means.map((v, s)=>v / counts[s]);
}
try {
  execFileSync('python3', ['-B', fileURLToPath(new URL('../server/verify_native.py', import.meta.url)), '--fixture', folder]);
  await page.routeWebSocket('**/*',()=>{});
  await page.goto('/');
  const chosen = page.waitForEvent('filechooser');
  await page.getByTestId('open-button').click();
  await (await chosen).setFiles(join(folder,'target.tif'));
  await page.getByTestId('tier-badge').waitFor({ timeout:180000 });
  await page.locator('[data-section="filmFormat"]').getByRole('button', { name:'More' }).click();
  await page.getByRole('menuitem', {name:'All effects off'}).click();
  const exposure = page.locator('.native-options > details').filter({has:page.getByText('Second exposure',{exact:true})});
  await exposure.locator(':scope > summary').click();
  await page.locator('.native-file input').setInputFiles(join(folder,'sensor.dng'));
  // Choosing a second file opens a new library photograph with its own controls.
  await page.locator('#spk-pair-mode:disabled').waitFor({state:'attached',timeout:180000});
  const enlarger = page.locator('[data-section="enlarger"] .disclosure');
  if (await enlarger.getAttribute('aria-expanded') === 'false') await enlarger.click();
  await page.getByTestId('pair-print-target').waitFor();
  const before = await exportTIFF();
  assert.ok(before.height > before.width, 'a landscape original starts with stacked half frames');
  await page.getByTestId('pair-print-target').click();
  await page.getByRole('menuitem', {name:'First frame',exact:true}).click();
  await page.getByRole('switch', {name:'Also adjust the film strip'}).click();
  const input = page.getByTestId('enlarger-brightness').locator('input');
  await input.fill('1');
  await input.press('Enter');
  const after = await exportTIFF();
  const [first, second] = compare(before, after);
  assert.ok(first > 100 && second < 2, 'only the selected half changes: ' + [first, second]);
  if (!await exposure.evaluate(details=>details.open)) await exposure.locator(':scope > summary').click();
  const hole = exposure.locator('fieldset').first();
  const placement = hole.locator('details');
  await hole.getByLabel('Meter',{exact:true}).selectOption('balanced');
  const meterState=()=>page.evaluate(async()=>{
    const {documentsUnder}=await import('/src/platform/documents.ts');
    const e=Object.values(await documentsUnder('spk.sidecar:')).find(v=>v?.decode?.exposurePair?.mode==='pair');
    return {reading:e?.decode.exposurePair?.meterReadings?.first,scope:e?.decode.exposurePair?.exposureScope?.first,
      trim:e?.params.printBrightnessStops,frame:e?.decode.exposurePair?.firstEV};
  });
  await expect.poll(async()=>(await meterState()).reading?.key??'',{timeout:30000}).toContain('balanced');
  const initialMeter=await meterState();
  await placement.locator('summary').click();
  await placement.getByRole('slider', {name:/Scale/}).fill('2');
  await placement.getByRole('slider', {name:/Horizontal offset/}).fill('0.5');
  const zoomed = await exportTIFF();
  const zoom = compare(after, zoomed);
  assert.ok(zoom[0] > 100 && zoom[1] < 2, 'reframing affects only its own gate: ' + zoom);
  await page.getByLabel('Pair orientation').selectOption('level');
  await page.waitForFunction(() => [...document.querySelectorAll('select')].find(s=>s.options[0]?.value==='level')?.value==='level');
  const horizontal = await exportTIFF();
  assert.ok(horizontal.width > horizontal.height, 'turning the piece puts both gates side by side');
  assert.deepEqual((await meterState()).reading,initialMeter.reading);
  assert.ok(requestedPairs.some(p=>p.first_placement?.scale===2 && p.first_reading_ev===initialMeter.reading.ev));
  const frameExposure=hole.getByRole('slider',{name:/Film exposure/});
  await frameExposure.fill('1');
  const frameOnly=await exportTIFF();
  await frameExposure.fill('0');
  await hole.getByLabel('Exposure scope').selectOption('film');
  const originalTrim=(await meterState()).trim;
  await frameExposure.fill('1');
  await expect.poll(async()=>(await meterState()).trim).toBe(originalTrim+1);
  const exposed=await exportTIFF();
  const drift=compare(frameOnly,exposed,true);
  assert.deepEqual(drift,[0,0],'both print interiors must match the same exposures with the original strip brightness');
  await page.reload();
  await page.locator('.tier-badge.full').waitFor({timeout:120000});
  const restored=await meterState();
  assert.deepEqual(restored.reading,initialMeter.reading);
  assert.equal(restored.scope,'film');
  assert.equal(restored.trim,originalTrim+1);
  console.log('Half-frame reading after moving, rotating and reloading:',restored.reading.ev,'EV; exposure scope:',restored.scope);
  console.log('Independent print and placement RGB16 change', {first,second,zoom,
    stacked:[before.width,before.height], level:[horizontal.width,horizontal.height]});
  assert.deepEqual(errors, []);
} finally {
  if (auth) await page.request.delete(baseURL + '/api/session', {headers:{Authorization:auth}}).catch(()=>{});
  await browser.close();
  await rm(folder, {recursive:true});
}
