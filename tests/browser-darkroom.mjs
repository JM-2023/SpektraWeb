// Run against Vite and a native rendering service with SPEKTRA_URL and optional CHROME_PATH.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { tiffPixels } from './tiff.mjs';

const baseURL = process.env.SPEKTRA_URL ?? 'http://127.0.0.1:5173';
const profile = `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"
    xmlns:c="http://ns.adobe.com/photoshop/1.0/camera-profile">
  <rdf:Description c:Make="Canon" c:LensPrettyName="Canon Regression Prime" c:FocalLength="45">
    <c:PerspectiveModel c:FocalLengthX="1.25" c:ImageXCenter=".42" c:ImageYCenter=".55" c:RadialDistortParam1=".5"/>
  </rdf:Description></rdf:RDF>`;
const browser = await chromium.launch({executablePath:process.env.CHROME_PATH || undefined, args:['--enable-unsafe-swiftshader']});
const page = await browser.newPage({baseURL, locale:'en-US', viewport:{width:1440,height:960}});
const folder = await mkdtemp(join(tmpdir(),'spektra-darkroom-'));
const errors = [];
const auth = new Set();
page.on('pageerror',e=>errors.push(e.message));
page.on('request',r=>{const token = r.headers().authorization; if (token) auth.add(token);});

async function section(id) {
  const panel = page.locator('[data-section="'+id+'"]');
  const head = panel.locator('.disclosure');
  if (await head.getAttribute('aria-expanded')==='false') await head.click();
  return panel;
}
async function tiff() {
  await page.getByTestId('export-button').click();
  const dialog = page.getByTestId('export-page');
  await dialog.getByText('TIFF 16-bit · ProPhoto',{exact:true}).click();
  const download = page.waitForEvent('download',{timeout:120000});
  await page.getByTestId('export-run').click();
  const data = tiffPixels(await readFile(await (await download).path()));
  await dialog.getByRole('button',{name:'Close',exact:true}).click();
  return data;
}
async function checkLens() {
  const before = await tiff();
  await page.getByText('Native controls',{exact:true}).click();
  const lens = page.locator('details').filter({has:page.locator('summary',{hasText:/^Lens correction$/})}).last();
  await lens.locator(':scope > summary').click();
  await lens.locator('input[type=file]').setInputFiles({name:'regression.lcp',mimeType:'application/xml',buffer:Buffer.from(profile)});
  const active = page.waitForRequest(r=>/\/host\/(open|redecode)$/.test(new URL(r.url()).pathname) &&
    r.postDataJSON()?.decode?.lcp?.name==='Canon Regression Prime' && r.postDataJSON().decode.lcp.table.length===4096);
  await lens.getByRole('combobox').first().selectOption({label:'Canon · Canon Regression Prime'});
  await active;
  const corrected = await tiff();
  assert.deepEqual([corrected.width,corrected.height],[before.width,before.height]);
  let changed = 0, max = 0;
  for (let i=0;i<before.pixels.length;i+=2) {
    const delta = Math.abs(corrected.pixels.readUInt16LE(i)-before.pixels.readUInt16LE(i));
    if (delta) ++changed;
    max = Math.max(max,delta);
  }
  assert.ok(changed>20 && max>10,'The selected lens profile must change the rendered RGB16 values.');
  await page.reload();
  await page.locator('.tier-badge.full').waitFor({timeout:120000});
  assert.deepEqual((await tiff()).pixels,corrected.pixels,'The profile must produce identical pixels after reload.');
  return {changed,max};
}
async function checkDarkroom() {
  await section('camera');
  const film = page.getByTestId('film-exposure');
  const slider = film.getByRole('slider');
  for (const [key,value] of [['Home',-8],['End',8]]) {
    await slider.press(key);
    assert.equal(Number(await slider.getAttribute('aria-valuenow')),value);
  }
  const entry = film.locator('input');
  await entry.fill('0'); await entry.press('Enter');
  for (const [id,value] of [['wb-temperature',9950],['wb-tint',149]]) {
    const control = page.getByTestId(id).getByRole('slider');
    await control.press('End'); await control.press('ArrowLeft');
    assert.equal(Number(await control.getAttribute('aria-valuenow')),value,id);
  }
  const local = await section('local-scene');
  await local.getByRole('button',{name:'Add mask layer'}).click();
  await local.getByRole('button',{name:'Edit on canvas'}).click();
  const stage = page.getByTestId('photo-tool-stage');
  const rect = await stage.locator('canvas').boundingBox();
  assert.ok(rect && rect.width>400 && rect.height>250);
  await page.mouse.move(rect.x+.25*rect.width,rect.y+.3*rect.height);
  await page.mouse.down();
  await page.mouse.move(rect.x+.7*rect.width,rect.y+.7*rect.height,{steps:6});
  await page.mouse.up();
  await stage.getByRole('button',{name:'Done'}).click();
  let stroke;
  await expect.poll(async()=>{
    stroke = await page.evaluate(async()=>{
      const {documentsUnder} = await import('/src/platform/documents.ts');
      return Object.values(await documentsUnder('spk.sidecar:')).flatMap(d=>d?.layers?.items??[])
        .flatMap(l=>l.parts??[]).flatMap(p=>p.brush?.strokes??[])[0];
    });
    return !!stroke;
  },{timeout:15000}).toBe(true);
  assert.deepEqual([stroke.radius,stroke.hardness],[.01,.5]);
  const points = Buffer.from(stroke.points,'base64');
  assert.ok(points.length>=12 && points.length%4===0);
  const coords = [0,2,points.length-4,points.length-2].map(off=>points.readUInt16LE(off)/65535);
  [.25,.3,.7,.7].forEach((expected,i)=>assert.ok(Math.abs(expected-coords[i])<.01,`Stroke endpoint ${i}: ${coords[i]}`));
  await page.getByRole('navigation').getByRole('button',{name:'Edit',exact:true}).click();
  await section('exposure2');
  for (const id of ['adj-blackPoint','adj-whitePoint']) {
    const row = page.getByTestId(id), input = row.locator('input');
    await input.fill('-24'); await input.press('Enter');
    assert.equal(Number(await row.getByRole('slider').getAttribute('aria-valuenow')),-24,id);
  }
  return {canvas:[Math.round(rect.width),Math.round(rect.height)],points:points.length/4};
}

try {
  execFileSync('python3',['-B',fileURLToPath(new URL('../server/verify_native.py',import.meta.url)),'--fixture',folder]);
  await page.goto('/');
  const choosing = page.waitForEvent('filechooser');
  await page.getByTestId('open-button').click();
  await (await choosing).setFiles(join(folder,'sensor.dng'));
  await page.locator('.tier-badge.full').waitFor({timeout:120000});
  const lens = await checkLens();
  const darkroom = await checkDarkroom();
  assert.deepEqual(errors,[]);
  console.log('LCP TIFF comparison and reload, film exposure, RAW steps, black and white points, canvas stroke verified.',{lens,darkroom});
} finally {
  for (const token of auth) await page.request.delete('/api/session',{headers:{Authorization:token}}).catch(()=>{});
  await browser.close();
  await rm(folder,{recursive:true,force:true});
}
