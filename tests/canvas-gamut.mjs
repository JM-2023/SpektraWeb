// Compare the WebGL proof to the Mac's OutputTransform.swift Metal kernel on a 4³ Display P3 cube.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from '@playwright/test';
const reference=JSON.parse(await readFile(new URL('./fixtures/mac-canvas-gamuts.json',import.meta.url)));
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined,args:['--enable-unsafe-swiftshader']});
try{
  const page=await browser.newPage({baseURL:process.env.SPEKTRA_URL||'http://127.0.0.1:5173'});
  await page.route('**/test-canvas-gamut',r=>r.fulfill({contentType:'text/html',body:'<body></body>'}));
  await page.goto('/test-canvas-gamut');
  const result=await page.evaluate(async()=>{
    const {GLRenderer}=await import('/src/canvas/glRenderer.ts');
    const {loadGamut}=await import('/src/canvas/gamut.ts');
    const {GEOMETRY_DEFAULT}=await import('/src/shared/geometry.ts');
    const {ADJUSTMENTS_DEFAULT}=await import('/src/shared/adjustments.ts');
    const r=new GLRenderer(document.createElement('canvas'));
    const size={width:64,height:1},pixels=new Uint16Array(64*4);
    for(let i=0;i<64;i++)pixels.set([i>>4,(i>>2)&3,i&3,3].map(v=>v*21845),i*4);
    r.setImage({...size,data:new Uint8Array(pixels.buffer)});
    const state={viewport:size,offset:{x:0,y:0},outSize:size,sourceSize:size,display:GEOMETRY_DEFAULT,editingCrop:null,
      adjustments:ADJUSTMENTS_DEFAULT,compare:0,split:.5,surround:0};
    const values={};
    for(const [key,gamut] of [['srgb','sRGB'],['adobe','adobe-rgb'],['p3','display-p3'],['prophoto','prophoto']]){
      r.setGamut(await loadGamut(gamut));
      values[key]=[...r.renderOutput(state,64,1,true,true)].filter((_,i)=>i%4!==3);
    }
    r.dispose();return values;
  });
  for(const key of ['srgb','adobe']){
    const delta=result[key].map((v,i)=>Math.abs(v-reference[key][i]));
    console.log(key,'worst RGB channel difference from native Metal',Math.max(...delta));
    assert(Math.max(...delta)<=2);
  }
  assert.deepEqual(result.p3,result.prophoto);
  assert.notDeepEqual(result.p3,result.srgb);
}finally{await browser.close();}
