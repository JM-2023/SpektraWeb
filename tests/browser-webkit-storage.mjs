// Against Vite. Exercise both WebKit storage modes with the same originals.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { webkit } from '@playwright/test';

const profile = await mkdtemp(join(tmpdir(), 'spektra-webkit-'));
const options = { executablePath: process.env.WEBKIT_PATH || undefined };
const baseURL = process.env.SPEKTRA_URL || 'http://127.0.0.1:5173';
try {
  for (const mode of ['temporary', 'persistent']) {
    const browser = mode === 'temporary' ? await webkit.launch(options) : undefined;
    const context = browser ? await browser.newContext() : await webkit.launchPersistentContext(profile, options);
    try {
      const page = await context.newPage();
      await page.route('**/storage-test', route => route.fulfill({contentType:'text/html', body:'<body>SpektraWeb storage</body>'}));
      await page.goto(baseURL + '/storage-test');
      const n = 8 * 1024 * 1024 + 17;
      const path = await page.evaluate(async n => {
        const { importFiles } = await import('/src/platform/library.ts');
        const { saveTable } = await import('/src/lighttable/store.ts');
        const { freshTable } = await import('/src/lighttable/model.ts');
        const bytes = Uint8Array.from({length:n}, (_,i) => i % 251);
        const photo = new File([bytes], 'large.dng', {type:'image/x-adobe-dng'});
        const [path] = await importFiles([photo, photo]);
        await saveTable({...freshTable, paper:'A5', items:[{path, width:36, height:24, x:4, y:9, angle:27}]}, {path, blob: new Blob([bytes], {type:'image/png'})});
        return path;
      },n);
      await page.reload();
      const check = await page.evaluate(async ({path,n}) => {
        const { original, library } = await import('/src/platform/library.ts');
        const { readTable, readFilm, saveTable } = await import('/src/lighttable/store.ts');
        async function recordCount(name, store) {
          const db = await new Promise(r => {const q=indexedDB.open(name);q.onsuccess=()=>r(q.result);});
          return new Promise(r => {const q=db.transaction(store).objectStore(store).count();q.onsuccess=()=>{db.close();r(q.result);};});
        }
        const photo = await original(path), film = await readFilm(path), layout = await readTable();
        const same = async blob => {
          const bytes = new Uint8Array(await blob.arrayBuffer());
          return blob.size === n && bytes.length === n && bytes.every((v,i) => v === i % 251);
        };
        const counts = [await recordCount('SpektraWeb.library','originals'), await recordCount('SpektraWeb.lightTable','films')];
        const intact = [await same(photo), await same(film)];
        await saveTable(layout, {path, blob: new Blob(['replacement'], {type:'image/png'})});
        const replaced = await (await readFilm(path)).text();
        const afterReplace = await recordCount('SpektraWeb.lightTable','films');
        await saveTable(layout, undefined, path);
        return {intact,types:[photo.type,film.type],angle:layout.items[0]?.angle,entries:(await library()).length,
          counts,replaced,afterReplace,afterRemoval:await recordCount('SpektraWeb.lightTable','films')};
      },{path,n});
      assert.deepEqual(check.intact,[true,true],mode + ' original and light table bytes after reload');
      assert.deepEqual(check.types,['image/x-adobe-dng','image/png']);
      assert.equal(check.entries,1);
      assert.equal(check.angle,27);
      // A native Blob takes one record, a segmented Blob takes an index plus three blocks.
      assert.ok(check.counts.every(v => v === (mode==='temporary'?4:1)), JSON.stringify(check));
      assert.equal(check.replaced,'replacement');
      assert.equal(check.afterReplace,mode==='temporary'?2:1);
      assert.equal(check.afterRemoval,0);
      console.log(mode, n, 'bytes intact for original and light table after reload', check.counts);

      const prepared = await page.evaluate(async ({mode,n,path}) => {
        const {createVariant,library,original}=await import('/src/platform/library.ts');
        const {loadDocument,saveDocument}=await import('/src/platform/documents.ts');
        const variant=await createVariant(path,'repair-test','My second print');
        const edit={...await loadDocument('spk.sidecar:'+path),hdr:true,hdrPeak:1.5};
        const variantEdit={...edit,hdr:false};
        const notes={photos:{[path]:{rating:5,color:'red',keywords:['keep']}},albums:[]};
        await saveDocument('spk.sidecar:'+path,edit);
        await saveDocument('spk.sidecar:'+variant.path,variantEdit);
        await saveDocument('spk.store:Library/notes.json',notes);
        const db=await new Promise(r=>{const q=indexedDB.open('SpektraWeb.library');q.onsuccess=()=>r(q.result);});
        await new Promise((resolve,reject)=>{
          const tx=db.transaction('originals','readwrite'), store=tx.objectStore('originals');
          if (mode==='temporary') store.put(new Uint8Array(4*1024*1024).buffer,[path,1]);
          else store.put(new Blob([new Uint8Array(n)],{type:'image/x-adobe-dng'}),path);
          tx.oncomplete=resolve;tx.onabort=tx.onerror=()=>reject(tx.error);
        });
        db.close();
        const broken=await original(path), bad=new Uint8Array(await broken.arrayBuffer());
        return {variant:variant.path,entries:await library(),edit,variantEdit,notes,
          corrupted:bad.length===n && bad.some((v,i)=>v!==i%251)};
      },{mode,n,path});
      assert.equal(prepared.corrupted,true,'injected same-length corruption');
      const repairedPaths=await page.evaluate(async n=>{
        const {importFiles}=await import('/src/platform/library.ts');
        const bytes=Uint8Array.from({length:n},(_,i)=>i%251);
        const recovered=new File([bytes],'large.dng',{type:'image/x-adobe-dng',lastModified:17});
        return importFiles([recovered,recovered]);
      },n);
      assert.deepEqual(repairedPaths,[path]);
      await page.reload();
      const repaired=await page.evaluate(async ({path,n,variant})=>{
        const {library,original}=await import('/src/platform/library.ts');
        const {loadDocument}=await import('/src/platform/documents.ts');
        const bytes=new Uint8Array(await (await original(variant)).arrayBuffer());
        const db=await new Promise(r=>{const q=indexedDB.open('SpektraWeb.library');q.onsuccess=()=>r(q.result);});
        const records=await new Promise(r=>{const q=db.transaction('originals').objectStore('originals').count();q.onsuccess=()=>r(q.result);});
        db.close();
        return {intact:bytes.length===n && bytes.every((v,i)=>v===i%251),entries:await library(),records,
          edit:await loadDocument('spk.sidecar:'+path),variantEdit:await loadDocument('spk.sidecar:'+variant),
          notes:await loadDocument('spk.store:Library/notes.json')};
      },{path,n,variant:prepared.variant});
      assert.equal(repaired.intact,true,'variant reopens the restored original');
      assert.equal(repaired.records,check.counts[0]);
      for(const key of ['entries','edit','variantEdit','notes']) assert.deepEqual(repaired[key],prepared[key]);
      console.log(mode,'reimport restored original bytes at the same path, preserving edits, tags and variants');
    } finally { await context.close(); await browser?.close(); }
  }
} finally { await rm(profile,{recursive:true,force:true}); }
