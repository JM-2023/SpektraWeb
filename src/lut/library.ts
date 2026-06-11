import { contentId, maxFileBytes, parseCube, type Cube, type RGB, type Encoding, type TableAsset, type LUTReference } from './cube';

export type LUTItem = Pick<TableAsset,'id'|'name'|'encoding'|'size'>;
const cache = new Map<string,TableAsset>();
const changes=new EventTarget();
export function onTablesChanged(cb:()=>void) {changes.addEventListener('change',cb);return ()=>changes.removeEventListener('change',cb);}
const pending = new Map<string,Promise<TableAsset | undefined>>();
let connection: Promise<IDBDatabase> | undefined;
function db() {
  return connection ??= new Promise<IDBDatabase>((resolve,reject) => {
    const opening = indexedDB.open('SpektraWeb.LUT',1);
    opening.onupgradeneeded = () => {
      opening.result.createObjectStore('registry',{keyPath:'id'});
      opening.result.createObjectStore('tables',{keyPath:'id'});
    };
    opening.onsuccess = () => resolve(opening.result);
    opening.onerror = () => { connection = undefined; reject(opening.error); };
  });
}
async function read<T>(store:string,id?:string):Promise<T> {
  const source = (await db()).transaction(store).objectStore(store);
  return new Promise((resolve,reject) => {
    const q = id ? source.get(id) : source.getAll();
    q.onsuccess=()=>resolve(q.result); q.onerror=()=>reject(q.error);
  });
}
export const listTables = () => read<LUTItem[]>('registry');
export const cachedLUT = (ref?:LUTReference) => ref?.on && ref.intensity>0 ? cache.get(ref.id) : undefined;
export async function loadLUT(ref?:LUTReference): Promise<TableAsset | undefined> {
  if (!ref?.on || !ref.intensity) return;
  const found = cache.get(ref.id); if(found) return found;
  let loading = pending.get(ref.id);
  if (!loading) {
    loading = read<TableAsset | undefined>('tables',ref.id).then(async table => {
      if (!table || await contentId(table) !== ref.id) return undefined;
      cache.set(ref.id,table); return table;
    }).finally(()=>pending.delete(ref.id));
    pending.set(ref.id,loading);
  }
  return loading;
}
export async function importLUT(file:File, encoding:Encoding) {
  if (file.size > maxFileBytes) throw Error('The file is too large to be a LUT.');
  const table=parseCube(await file.arrayBuffer()), id=await contentId(table);
  const existing = await read<LUTItem | undefined>('registry',id);
  if(existing) throw Error('Already imported as “' + existing.name + '”.');
  const item:LUTItem={id,name:file.name.replace(/\.cube$/i,'') || file.name,encoding,size:table.size};
  await saveTable(table,item);
  return item;
}

async function saveTable(table:Cube,item:LUTItem) {
  const id=item.id, asset={...table,...item};
  const connection=await db();
  await new Promise<void>((resolve,reject)=>{
    const tx=connection.transaction(['registry','tables'],'readwrite');
    tx.objectStore('registry').add(item); tx.objectStore('tables').add(asset);
    tx.oncomplete=()=>resolve(); tx.onabort=tx.onerror=()=>reject(tx.error);
  });
  cache.set(id,asset);
  changes.dispatchEvent(new Event('change'));
}


/** Native LUTStore keeps the normalized SPKLUT01 bytes named by their content hash. */
export async function readManagedTable(bytes:ArrayBuffer,item:LUTItem):Promise<Cube|undefined> {
  if (bytes.byteLength < 40 || new TextDecoder().decode(bytes.slice(0,8))!=='SPKLUT01') return;
  const v=new DataView(bytes), n=v.getUint32(8,true);
  if(n!==item.size || n<2 || n>65 || bytes.byteLength!==40+12*n**3 || v.getUint32(12,true)!==0)return;
  const rgb=(at:number):RGB=>[0,1,2].map(i=>v.getFloat32(at+4*i,true)) as RGB;
  const min=rgb(16), max=rgb(28);
  if (min.some((lo,i)=>!Number.isFinite(lo) || !Number.isFinite(max[i]) || lo>=max[i]!))return;
  const values=new Float32Array(3*n**3);
  for(let i=0;i<values.length;i++) {values[i]=v.getFloat32(40+i*4,true);if(!Number.isFinite(values[i]))return;}
  const table={size:n,min,max,values};
  return await contentId(table)===item.id ? table : undefined;
}

export async function importManagedTables(files:File[],folder:string) {
  const sub=folder+'LUTs/', children=files.filter(f=>f.webkitRelativePath===sub+f.name);
  const index=children.find(f=>f.name==='index.json');
  if(!index)return;
  const raw=await index.text().then(text=>{try{return JSON.parse(text);}catch{return null;}});
  if(raw?.version!==1 || !Array.isArray(raw.luts))return;
  const byName=new Map(children.map(f=>[f.name,f]));
  const known=new Set((await listTables()).map(t=>t.id));
  for(const row of raw.luts) {
    if(!row || typeof row.name!=='string' || !/^[a-f0-9]{32}$/.test(row.id) ||
       !['srgb','displayP3','rec709'].includes(row.encoding) || known.has(row.id))continue;
    const file=byName.get(row.id+'.spklut');
    if(!file || file.size>40+12*65**3)continue;
    const item:LUTItem={id:row.id,name:row.name,encoding:row.encoding,size:row.size};
    const table=await readManagedTable(await file.arrayBuffer(),item);
    if(table) {await saveTable(table,item);known.add(item.id);}
  }
}
