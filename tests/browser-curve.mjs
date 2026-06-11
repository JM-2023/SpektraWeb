// Run against Vite and the native renderer. Exercise an actual pointer edit,
// reopen the original, and verify the table passed to the export session.
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args:['--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ baseURL: process.env.SPEKTRA_URL || 'http://127.0.0.1:5173', locale:'en-US', viewport:{width:1420,height:900} });
let authorization;
const opens = [];
page.on('request', r => {
  if(r.headers().authorization) authorization=r.headers().authorization;
  if(r.url().includes('/api/host/open?')) opens.push(r.postDataJSON()?.params?.scene_curve);
});
try {
  await page.goto('/', {waitUntil:'networkidle'});
  await page.getByTestId('open-button').waitFor();
  const data = await page.evaluate(() => {
    const c=document.createElement('canvas');c.width=96;c.height=64;const ctx=c.getContext('2d');
    for(let x=0;x<96;x++){ctx.fillStyle='rgb('+Math.round(x*2.5)+',102,91)';ctx.fillRect(x,0,1,64);}
    return c.toDataURL().split(',')[1];
  });
  const choosing=page.waitForEvent('filechooser');
  await page.getByTestId('open-button').click();
  await (await choosing).setFiles({name:'curve.png',mimeType:'image/png',buffer:Buffer.from(data,'base64')});
  const full=page.getByTestId('tier-badge');
  await expect(full).toHaveClass(/full/,{timeout:180000});
  const before=await page.evaluate(async()=>{
    const {frameImages}=await import('/src/state/frames.ts');
    window.printImage=()=>Array.from(frameImages.print.data);
    return window.printImage();
  });
  const section=page.locator('[data-section=decodeCurve]'), plot=page.getByTestId('decode-curve-editor');
  if(!await plot.isVisible()) await section.locator('.disclosure').click();
  await section.getByRole('button',{name:'Red',exact:true}).click();
  const size=await plot.boundingBox();
  const next = page.waitForRequest(r => {
    if (!r.url().includes('/api/host/set_params?')) return false;
    const table = r.postDataJSON()?.delta?.scene_curve;
    return typeof table === 'string' && Number(table.split(',')[2*129+49]) > 0.58;
  }, {timeout:30000});
  const x = size.x + size.width*0.38;
  await page.mouse.move(x,size.y+size.height*0.62);
  await page.mouse.down();
  await page.mouse.move(x,size.y+size.height*0.30);
  await page.mouse.up();
  const wire=(await next).postDataJSON().delta.scene_curve;
  assert.equal(wire.split(',').length,645);
  await page.waitForFunction(bytes=>window.printImage().some((v,i)=>v!==bytes[i]),before,{timeout:120000});
  await expect(full).toHaveClass(/full/,{timeout:180000});
  await page.reload();
  await expect(full).toHaveClass(/full/,{timeout:180000});
  assert.equal(opens.at(-1),wire);
  await page.getByTestId('export-button').click();
  await page.getByTestId('export-page').getByText('TIFF 16-bit · ProPhoto',{exact:true}).click();
  const pending=page.waitForEvent('download',{timeout:180000});
  await page.getByTestId('export-run').click();
  const file=await pending;
  assert.equal(file.suggestedFilename(),'curve.tif');
  assert.equal(opens.at(-1),wire);
  console.log('Pointer edit changed native preview pixels; reload and TIFF export sent the same 645-value curve.');
} finally {
  if(authorization) await page.request.delete('/api/session',{headers:{Authorization:authorization}}).catch(()=>{});
  await browser.close();
}
