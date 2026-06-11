import type {RenderReply} from '../host/client';

type Tier='preview'|'full';
interface Entry {key:string; path:string; tier:Tier; signature:string; time:number; length:number; image:Omit<RenderReply,'data'>}
let opening:Promise<IDBDatabase>|undefined;
function database(){
  return opening??=new Promise<IDBDatabase>((resolve,reject)=>{
    const q=indexedDB.open('SpektraWeb.renders',1);
    q.onupgradeneeded=()=>{q.result.createObjectStore('entries',{keyPath:'key'});q.result.createObjectStore('pixels');};
    q.onsuccess=()=>resolve(q.result);q.onerror=()=>{opening=undefined;reject(q.error);};
  });
}
function read<T>(q:IDBRequest<T>) {
  return new Promise<T>((resolve,reject)=>{q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);});
}
const stores=['entries','pixels'];
const key=(path:string,tier:Tier)=>tier+' '+path;

export async function cachedRender(path:string,tier:Tier,signature:string) {
  if(typeof indexedDB==='undefined' || !signature)return;
  try {
    const db=await database(),tx=db.transaction(stores),k=key(path,tier);
    return await new Promise<RenderReply|undefined>((resolve,reject)=>{
      const q=tx.objectStore('entries').get(k);q.onerror=()=>reject(q.error);
      q.onsuccess=()=>{const e=q.result as Entry|undefined;if(e?.signature!==signature){resolve(undefined);return;}
        const b=tx.objectStore('pixels').get(k);b.onerror=()=>reject(b.error);
        b.onsuccess=()=>resolve(b.result instanceof Uint8Array && b.result.byteLength===e.length ? {...e.image,data:b.result} : undefined);};
    });
  }catch{return;}
}
/** Metadata and pixels are evicted together, with no reads of other images' pixels. */
async function change(work:(entries:Entry[],tx:IDBTransaction)=>void){
  const db=await database();
  await new Promise<void>((resolve,reject)=>{
    const tx=db.transaction(stores,'readwrite'),q=tx.objectStore('entries').getAll();
    q.onsuccess=()=>work(q.result,tx);tx.oncomplete=()=>resolve();tx.onabort=tx.onerror=()=>reject(tx.error);
  });
}
function remove(tx:IDBTransaction,key:string){for(const name of stores)tx.objectStore(name).delete(key);}
function trim(entries:Entry[],tx:IDBTransaction,tier:Tier,budget:number) {
  const sorted=entries.filter(e=>e.tier===tier).sort((a,b)=>b.time-a.time);let bytes=0;
  for(const entry of sorted){bytes+=entry.length;if(bytes>budget)remove(tx,entry.key);}
}
export async function saveRender(path:string,tier:Tier,signature:string,image:RenderReply,budget:number) {
  if(typeof indexedDB==='undefined' || !signature || image.data.byteLength>budget)return;
  try {
    const {data,...info}=image, k=key(path,tier);
    await change((entries,tx)=>{
      if(entries.some(e=>e.key===k && e.signature===signature))return;
      const e:Entry={key:k,path,tier,signature,time:Date.now(),length:data.byteLength,image:info};
      tx.objectStore('entries').put(e);tx.objectStore('pixels').put(data,k);
      trim([...entries.filter(old=>old.key!==k),e],tx,tier,budget);
    });
  }catch{/* Storage pressure must never interrupt developing a photograph. */}
}
export const trimRenders=(tier:Tier,budget:number)=>change((rows,tx)=>trim(rows,tx,tier,budget));
export const forgetRenders=(paths:Set<string>)=>change((rows,tx)=>{for(const r of rows)if(paths.has(r.path))remove(tx,r.key);});
export async function renderUsage(){
  const db=await database(),rows:Entry[]=await read(db.transaction('entries').objectStore('entries').getAll());
  return rows.reduce((n,r)=>{n[r.tier]+=r.length;return n;},{preview:0,full:0});
}
