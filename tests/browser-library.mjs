// Run against a local Vite development server, without a rendering service.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
const root = await mkdtemp(join(tmpdir(), 'Spektra-roll-'));
try {
  const photo = join(root, 'Camera', 'photo.dng');
  await mkdir(join(root, 'Camera'));
  await writeFile(photo, 'original bytes');
  await writeFile(join(root, 'ignored.txt'), 'outside the roll');
  const page = await browser.newPage({ baseURL: process.env.SPEKTRA_URL || 'http://127.0.0.1:5173' });
  await page.route('**/library-test', route => route.fulfill({ contentType: 'text/html', body: '<body>SpektraWeb library</body>' }));
  await page.goto('/library-test');
  await page.evaluate(async () => {
    const { platform } = await import('/src/platform/index.ts');
    window.platform = platform();
    const { importFiles } = await import('/src/platform/library.ts');
    await importFiles([new File(['original bytes'], 'photo.dng')]);
    const { reviewEvent } = await import('/src/library/importReview.ts');
    window.addEventListener(reviewEvent, event => { event.preventDefault(); event.detail.finish(event.detail.candidates); });
    window.platform.onDrop(paths => { window.received = paths; });
  });
  const cdp = await page.context().newCDPSession(page);
  const data = { items: [], files: [root], dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop']) {
    await cdp.send('Input.dispatchDragEvent', { type, x: 20, y: 20, data });
  }
  await page.waitForFunction(() => window.received?.length === 1, undefined, { timeout: 15000 });
  const path = await page.evaluate(() => window.received[0]);
  const files = await page.evaluate(async () => (await import('/src/platform/library.ts')).library());
  assert.equal(files.length, 1);
  assert.equal(files[0].path, path);
  assert.ok(files[0].relativePath.endsWith('/Camera/photo.dng'));
  const size = 6 * 1024 * 1024;
  await page.evaluate(async ({ path, size }) => {
    const {deleteDocuments}=await import('/src/platform/documents.ts');
    await deleteDocuments(['spk.sidecar:'+path]);
    localStorage.setItem('spk.sidecar:' + path, '{"version":1}');
    if ((await window.platform.sidecarLoad(path)).version !== 1) throw Error('Existing edits did not migrate.');
    await window.platform.sidecarSave(path, { version: 2, data: 'x'.repeat(size) });
  }, { path, size });
  await page.reload();
  const persisted = await page.evaluate(async path => {
    const { platform } = await import('/src/platform/index.ts');
    const { documentsUnder } = await import('/src/platform/documents.ts');
    const { original } = await import('/src/platform/library.ts');
    const edit = await platform().sidecarLoad(path);
    const backup = await documentsUnder('spk.sidecar:');
    return { version: edit.version, bytes: edit.data.length, backupBytes: backup[path].data.length,
      source: await (await original(path)).text(), legacy: localStorage.getItem('spk.sidecar:' + path) };
  }, path);
  assert.deepEqual(persisted, { version: 2, bytes: size, backupBytes: size, source: 'original bytes', legacy: null });
  console.log('Directory drop, original deduplication, legacy settings and a 6 MiB edit survived reload.');
  const paths=await page.evaluate(async()=>{
    const {applyCatalogue,saveSnapshot,platform,thumbs,readThumb,thumbnailSignature,decodeSidecar,splitHistory}=await import('/tests/libraryHarness.js');
    const file=new File(['source photograph'],'two-looks.jpg');
    const edit=value=>({schemaVersion:5,state:{processed:{}},params:{printBrightnessStops:value}});
    const manifest={kind:'spektralab',name:'Two looks',albums:[],warnings:[],images:[
      {id:'photo',path:'two-looks.jpg',name:'two-looks.jpg',rating:null,color:null,
        variants:['red','green'].map((id,i)=>({id,position:i+1,rating:i,color:null,keywords:[id],edit:edit(i)}))}
    ],history:{green:{cursor:1,earlier:false,steps:[0,1].map(i=>({seq:i,time:1700000000+i,label:{key:'Brightness'},revision:{edit:edit(i)}}))}}};
    const result=await applyCatalogue({id:'two-looks',manifest,links:{}},new Map([['photo',{id:'file',file,name:file.name,relative:file.name}]]),{photos:{},albums:[]},()=>{});
    await saveSnapshot(result.snapshot);
    const paths=result.snapshot.links.photo;
    for(const [i,path] of paths.entries()){
      const expected=['red','green'][i],stored=await platform().sidecarLoad(path,true);
      if(result.notes.photos[path].keywords[0]!==expected || splitHistory(stored).history.undo.length!==i)throw Error('Variant import lost keywords or history');
      const sidecar=decodeSidecar(stored),canvas=new OffscreenCanvas(2,2),ctx=canvas.getContext('2d');
      ctx.fillStyle=i?'#00ff00':'#ff0000';ctx.fillRect(0,0,2,2);
      thumbs.setPrint(path,URL.createObjectURL(await canvas.convertToBlob()),true,sidecar);
      for(let tick=0;tick<100;tick++){
        const cached=await readThumb(path,thumbnailSignature(sidecar));
        if(cached){URL.revokeObjectURL(cached.url);break;}
        await new Promise(resolve=>setTimeout(resolve,10));
        if(tick===99)throw Error('Thumbnail did not persist');
      }
    }
    return paths;
  });
  await page.reload();
  const pixels=await page.evaluate(async paths=>{
    const {thumbs}=await import('/src/state/thumbs.ts');
    const values=[];
    for(const path of paths){
      let url;
      for(let tick=0;tick<100&&!url;tick++){url=thumbs.get(path);if(!url)await new Promise(resolve=>setTimeout(resolve,10));}
      if(!url||!thumbs.hasPrint(path)||!thumbs.alreadyCropped(path))throw Error('Lost the variant print after reload');
      const picture=await createImageBitmap(await (await fetch(url)).blob()),ctx=new OffscreenCanvas(2,2).getContext('2d');
      ctx.drawImage(picture,0,0);picture.close();values.push([...ctx.getImageData(0,0,1,1).data]);
    }return values;
  },paths);
  assert.deepEqual(pixels,[[255,0,0,255],[0,255,0,255]]);
  console.log('The catalog retained both variants, keywords and edit history. Reload restored two distinct developed thumbnails.');
  const restoredTable=await page.evaluate(async paths=>{
    const {host,importMacTable,readTable,readFilm,saveTable}=await import('/tests/libraryHarness.js');
    const engine=host(),shape={width:4,height:3,metadata:{}};
    engine.probe=async()=>shape;engine.open=async()=>({...shape,session:'table-import'});engine.close=async()=>{};
    engine.transport.request=async()=>({result:{image:{width:4,height:3,row_bytes:32}},payload:new Uint8Array(4*3*8).fill(255)});
    const native={schemaVersion:2,paper:'a6',portrait:true,places:[
      {frame:'front',on:true,x:3,y:4,rot:Math.PI/2,z:1},{frame:'back',on:true,x:-6,y:-7,rot:0,z:0}]};
    const frames=new Map([['front',paths[1]]]);
    const partial=await importMacTable(native,frames);
    const table=await readTable();table.items[0].x=9;await saveTable(table);
    frames.set('back',paths[0]);await importMacTable(native,frames,partial);
    const full=await readTable();
    return {paper:full.paper,portrait:full.portrait,items:await Promise.all(full.items.map(async f=>[
      paths.indexOf(f.path),f.x,f.y,f.angle,!!f.signature,(await readFilm(f.path)).type]))};
  },paths);
  assert.deepEqual(restoredTable,{paper:'A6',portrait:true,items:[[0,-6,-7,0,true,'image/png'],[1,9,4,90,true,'image/png']]});
  console.log('A partial Mac light table retained paper size, rotation, stacking order and a local move while its other original was relinked.');
  const batch=await page.evaluate(async()=>{
    const {importFiles,host,batchDevelop,countBatchDevelop,getBatchDevelop,stopBatchDevelop,platform}=await import('/tests/libraryHarness.js');
    const [first,second]=await importFiles([new File(['first'],'one.jpg'),new File(['second'],'two.jpg')]);
    const targets=[first,second],client=host();
    let sid=0,fail=true,interrupted=false,renderStarted,endRender;
    client.open=async()=>({session:String(++sid),width:1,height:1});
    client.close=client.setParams=async()=>{};
    const picture={width:1,height:1,data:new Uint8Array([25,20,16,255])};
    client.render=async(session)=>{
      if(session==='2'&&fail)throw Error('offline');
      return picture;
    };
    const counts=await countBatchDevelop(targets,new AbortController().signal);
    await batchDevelop(targets);
    const initial=getBatchDevelop();
    fail=false;await batchDevelop(initial.failures.map(f=>f.path));
    const retry=getBatchDevelop();
    const [third,fourth]=await importFiles([new File(['third'],'three.jpg'),new File(['fourth'],'four.jpg')]);
    const before=await Promise.all([third,fourth].map(p=>platform().sidecarLoad(p)));
    const started=new Promise(resolve=>{renderStarted=resolve;});
    client.render=async(_sid,_tier,{progressId})=>{renderStarted(progressId);await new Promise(resolve=>{endRender=resolve;});return picture;};
    client.cancel=async(_sid,progressId)=>{interrupted=!!progressId;endRender();};
    const task=batchDevelop([third,fourth]);
    await started;stopBatchDevelop();await task;
    return {counts,first:[initial.developed,initial.skipped,initial.failures.map(f=>f.path===second)],retry:[retry.total,retry.developed],
      interrupt:[interrupted,getBatchDevelop().completed,JSON.stringify(before)===JSON.stringify(await Promise.all([third,fourth].map(p=>platform().sidecarLoad(p))))]};
  });
  assert.deepEqual(batch,{counts:{ready:2,skipped:0,failed:0,reasons:{missing:0,composite:0,edited:0,open:0,developed:0}},first:[1,0,[true]],retry:[1,1],interrupt:[true,0,true]});
  console.log('Default develop counted scope, retried the failed photograph alone and cancelled an active render before saving.');
  await page.route('**/src/main.tsx*',route=>route.fulfill({contentType:'application/javascript',body:'export {};'}));
  await page.goto('/');
  await page.evaluate(async()=>{
    const {host,mountLibrary}=await import('/tests/libraryHarness.js');
    host().state=async()=>({phase:'starting'});
    host().thumbnail=async()=>({width:1,height:1,data:new Uint8Array([45,47,49,255])});
    await mountLibrary();
  });
  const cell=path=>page.locator('.library-photo').filter({has:page.locator('strong',{hasText:path})});
  const original=cell('two-looks.jpg'),other=cell('one.jpg');
  await original.first().click();
  await original.nth(1).click({modifiers:['ControlOrMeta']});
  await other.first().click({modifiers:['ControlOrMeta']});
  assert.equal(await page.locator('.library-photo[aria-pressed="true"]').count(),3);
  await page.keyboard.press('F2');
  await page.waitForFunction(()=>document.querySelectorAll('.library-photo[aria-pressed="true"]').length===2);
  assert.equal(await original.count(),3);assert.equal(await other.count(),2);
  await page.getByRole('button',{name:'Clone variant',exact:true}).click();
  await page.waitForFunction(()=>[...document.querySelectorAll('.library-photo strong')].filter(el=>el.textContent.includes('two-looks.jpg')).length===4);
  assert.equal(await other.count(),3);
  console.log('The library made one new variant per selected photograph using F2, then cloned the new selection using the visible action.');
} finally {
  await browser.close();
  await rm(root, { recursive: true, force: true });
}
