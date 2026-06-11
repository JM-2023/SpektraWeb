import { writeTransaction } from '../platform/storedBlob';

const maxBytes = 50 * 1024 * 1024;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export interface MarkInfo {id:string; name:string; w:number; h:number; sha256:string; added:number}
let opening: Promise<IDBDatabase> | undefined;
const changed = new Set<()=>void>();
export const onMarksChanged = (cb:()=>void) => {changed.add(cb);return ()=>{changed.delete(cb);};};
const emit = () => changed.forEach(cb=>cb());
function db() {
  return opening ??= new Promise((resolve,reject)=>{
    const r=indexedDB.open('SpektraWeb.watermarks',1);
    r.onupgradeneeded=()=>{r.result.createObjectStore('marks',{keyPath:'id'});r.result.createObjectStore('png');};
    r.onsuccess=()=>resolve(r.result);r.onerror=()=>{opening=undefined;reject(r.error);};
  });
}
async function read<T>(store:string,key?:string):Promise<T> {
  const database=await db();
  return new Promise((resolve,reject)=>{
    const src=database.transaction(store).objectStore(store);
    const r=key ? src.get(key.toLowerCase()) : src.getAll();
    r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
  });
}
export const markList = () => read<MarkInfo[]>('marks').then(items=>items.sort((a,b)=>b.added-a.added));
export const markBytes = (id:string) => read<ArrayBuffer|undefined>('png',id);
export async function saveMark(file:File, imported?:{id:string;name?:string;sha256?:string;added?:number}) {
  if(file.size>maxBytes || file.size<33)throw Error('A watermark must be a PNG of at most 50 MB.');
  const bytes=await file.arrayBuffer(), view=new DataView(bytes);
  if(view.getUint32(0)!==0x89504e47 || view.getUint32(4)!==0x0d0a1a0a)throw Error('Choose a PNG watermark.');
  const w=view.getUint32(16), h=view.getUint32(20);
  if(!w || !h || Math.max(w,h)>8192)throw Error('A watermark can be up to 8192 pixels on its long edge.');
  const digest=await crypto.subtle.digest('SHA-256',bytes);
  const sha256=Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
  if(imported?.sha256 && imported.sha256.toLowerCase()!==sha256)throw Error('Watermark checksum differs: '+file.name);
  const list=await markList(), match=list.find(i=>imported ? i.id===imported.id.toLowerCase() : i.sha256===sha256);
  if(match?.sha256===sha256)return match;
  if(match)throw Error('A different PNG already uses this watermark ID.');
  const scale=Math.min(1,1024/Math.max(w,h));
  const img=await createImageBitmap(new Blob([bytes],{type:'image/png'}),{resizeWidth:Math.max(1,Math.round(w*scale)),resizeHeight:Math.max(1,Math.round(h*scale))});
  try {
    const ctx=new OffscreenCanvas(img.width,img.height).getContext('2d')!;
    ctx.drawImage(img,0,0);
    const pixels=ctx.getImageData(0,0,img.width,img.height).data;
    let transparent=false;
    for(let i=3;i<pixels.length;i+=4)if(pixels[i]!<255){transparent=true;break;}
    if(!transparent)throw Error('Choose a PNG with transparent pixels.');
  } finally {img.close();}
  const id=imported?.id.toLowerCase() ?? crypto.randomUUID();
  const entry={id,name:imported?.name || file.name.replace(/\.png$/i,''),w,h,sha256,added:typeof imported?.added==='number' ? imported.added : Date.parse(String(imported?.added)) || Date.now()};
  await writeTransaction(await db(),['marks','png'],tx=>{tx.objectStore('marks').add(entry);tx.objectStore('png').add(bytes,id);});
  emit();return entry;
}
export async function renameMark(entry:MarkInfo,name:string) {
  await writeTransaction(await db(),['marks'],tx=>tx.objectStore('marks').put({...entry,name}));emit();
}
export async function deleteMark(id:string) {
  await writeTransaction(await db(),['marks','png'],tx=>{tx.objectStore('marks').delete(id);tx.objectStore('png').delete(id);});emit();
}
export async function importWatermarkFolder(input: File[]) {
  const scoped=input.filter(f=>!f.webkitRelativePath || /(^|\/)Watermarks\/[^/]+$/i.test(f.webkitRelativePath));
  const files=scoped.length ? scoped : input.filter(f=>f.webkitRelativePath.split('/').length===2);
  const index=files.find(f=>f.name==='index.json');
  const entries: {id:string;name?:string;sha256?:string;added?:number}[] = index ? await index.text().then(text=>{
    try {const value=JSON.parse(text);return Array.isArray(value)?value:[];} catch {return [];}
  }) : [];
  let count=0;
  for(const file of files) {
    const id=file.name.replace(/\.png$/i,'');
    if(!uuid.test(id) || !/\.png$/i.test(file.name))continue;
    const entry=entries.find(i=>i?.id?.toLowerCase()===id.toLowerCase());
    await saveMark(file,{...entry,id});count++;
  }
  return count;
}
