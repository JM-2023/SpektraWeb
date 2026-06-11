// A single photograph may occupy both slots of a double. Its two meter histories
// are independent even then. Verify the actual decode requests as well as the file.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium,expect} from '@playwright/test';
import {tiffPixels} from './tiff.mjs';

const baseURL=process.env.SPEKTRA_URL ?? 'http://127.0.0.1:5173';
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH || undefined,args:['--enable-unsafe-swiftshader']});
const page=await browser.newPage({baseURL,locale:'en-US',viewport:{width:1440,height:960}});
const folder=await mkdtemp(join(tmpdir(),'spektra-double-'));
const sent=[], errors=[];
let auth;
page.on('pageerror',e=>errors.push(e.message));
page.on('request',r=>{
  if(r.headers().authorization)auth=r.headers().authorization;
  if(/\/host\/(open|redecode)$/.test(new URL(r.url()).pathname)){
    const double=r.postDataJSON()?.decode?.double;
    if(double)sent.push(double);
  }
});
const saved=()=>page.evaluate(async()=>{
  const {documentsUnder}=await import('/src/platform/documents.ts');
  const edits=Object.values(await documentsUnder('spk.sidecar:'));
  return edits.find(e=>e?.decode?.exposurePair?.mode==='double')?.decode.exposurePair;
});
try {
  execFileSync('python3',['-B',fileURLToPath(new URL('../server/verify_native.py',import.meta.url)),'--fixture',folder]);
  await page.routeWebSocket('**/*',()=>{});
  await page.goto('/');
  const chosen=page.waitForEvent('filechooser');
  await page.getByTestId('open-button').click();
  await (await chosen).setFiles(join(folder,'target.tif'));
  await page.locator('.tier-badge.full').waitFor({timeout:120000});
  const exposure=page.locator('.native-options > details').filter({has:page.getByText('Second exposure',{exact:true})});
  await exposure.locator(':scope > summary').click();
  const second=page.locator('#spk-pair-second');
  await expect(second.locator('option')).toHaveCount(1);
  await page.locator('#spk-pair-mode').selectOption('double');
  await expect(second.locator('option')).toHaveCount(2);
  await second.selectOption({index:1});
  await page.locator('#spk-pair-mode:disabled').waitFor({state:'attached',timeout:120000});
  await expect.poll(async()=>Object.keys((await saved())?.meterReadings??{}).length,{timeout:60000}).toBe(2);
  const initial=await saved();
  assert.ok(initial.secondPlacement.flipped && !initial.firstPlacement?.flipped);
  const {first,second:top}=initial.meterReadings;
  const held=d=>d.first_reading_ev===first.ev && d.second_reading_ev===top.ev;
  if(!await exposure.evaluate(e=>e.open))await exposure.locator(':scope > summary').click();
  const bottom=exposure.locator('fieldset').first();
  await bottom.locator('summary').click();
  await bottom.getByRole('slider',{name:/Scale/}).fill('2');
  await bottom.getByRole('slider',{name:/Horizontal offset/}).fill('-1');
  await expect.poll(()=>sent.some(d=>held(d) && d.first_placement.x===-1),{timeout:30000}).toBe(true);
  const meter=bottom.getByLabel('Meter',{exact:true});
  const alternate=initial.firstMeter==='balanced'?'average':'balanced';
  await meter.selectOption(alternate);
  await expect.poll(async()=>(await saved())?.meterReadings.first.key,{timeout:60000}).toContain(alternate);
  assert.ok(sent.some(d=>d.first_meter===alternate && d.first_reading_ev===undefined && d.second_reading_ev===top.ev));
  await meter.selectOption(initial.firstMeter);
  await expect.poll(async()=>(await saved())?.firstMeter,{timeout:30000}).toBe(initial.firstMeter);
  const beforeSolo=await saved();
  await bottom.getByRole('button',{name:'View alone'}).click();
  const solo=page.locator('dialog.exposure-preview');
  await expect(solo.locator('img')).toBeVisible({timeout:60000});
  assert.ok(sent.some(d=>d.second_placement.hidden && !d.first_placement.hidden && d.first_ev===0));
  await solo.getByRole('button',{name:'Close'}).click();
  assert.deepEqual(await saved(),beforeSolo);
  const swap=exposure.getByRole('button',{name:'Swap top and bottom'});
  await swap.click();
  await expect.poll(async()=>(await saved())?.firstPlacement?.flipped,{timeout:30000}).toBe(true);
  assert.equal((await saved()).secondPlacement.x,-1);
  await bottom.getByRole('button',{name:'Remove exposure'}).click();
  await expect.poll(async()=>(await saved())?.empty,{timeout:30000}).toBe('first');
  await expect.poll(()=>sent.some(d=>d.first_placement.hidden && d.second_ev===-1),{timeout:30000}).toBe(true);
  for(let i=0;i<2;i++){
    await page.evaluate(async()=>{
      const {undo,flushSave}=await import('/src/state/session.ts');
      undo();await flushSave();
    });
  }
  assert.deepEqual(await saved(),beforeSolo);
  sent.length=0;
  await page.reload();
  await page.locator('.tier-badge.full').waitFor({timeout:120000});
  assert.ok(sent.some(d=>held(d) && d.first_placement.x===-1),'reopened with both initial readings');
  sent.length=0;
  await page.getByTestId('export-button').click();
  await page.getByTestId('export-page').getByText('TIFF 16-bit · ProPhoto',{exact:true}).click();
  const download=page.waitForEvent('download',{timeout:120000});
  await page.getByTestId('export-run').click();
  const file=tiffPixels(await readFile(await (await download).path()));
  assert.deepEqual([file.width,file.height],[96,64]);
  assert.ok(file.pixels.some(v=>v>0));
  assert.ok(sent.some(d=>held(d) && d.first_placement.scale===2 && d.second_placement.flipped));
  assert.deepEqual(errors,[]);
  console.log('Both readings persisted through placement, meter changes, reload and TIFF export.',first.ev,top.ev);
} finally {
  if(auth)await page.request.delete(baseURL+'/api/session',{headers:{Authorization:auth}}).catch(()=>{});
  await browser.close();
  await rm(folder,{recursive:true});
}
