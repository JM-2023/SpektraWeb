import {decodeSidecar,encodeSidecar,type Sidecar} from '@shared/sidecar';
import {snapshot} from './editHistory';

export const thumbnailSignature=(edit:Sidecar)=>JSON.stringify(snapshot(decodeSidecar(encodeSidecar(edit))));
interface SavedThumb {signature:string;geometryBaked:boolean;mime:string;bytes:ArrayBuffer}
let opening:Promise<IDBDatabase>|undefined;
function database(){
  return opening??=new Promise((resolve,reject)=>{
    const request=indexedDB.open('SpektraWeb.thumbnails',1);
    request.onupgradeneeded=()=>request.result.createObjectStore('prints');
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>{opening=undefined;reject(request.error);};
  });
}
export async function readThumb(path:string,signature:string){
  const db=await database();
  return new Promise<{url:string;geometryBaked:boolean}|undefined>((resolve,reject)=>{
    const q=db.transaction('prints').objectStore('prints').get(path);
    q.onsuccess=()=>{
      const saved=q.result as SavedThumb|undefined;
      if(saved?.signature!==signature){resolve(undefined);return;}
      resolve({url:URL.createObjectURL(new Blob([saved.bytes],{type:saved.mime})),geometryBaked:saved.geometryBaked});
    };
    q.onerror=()=>reject(q.error);
  });
}
async function change(work:(store:IDBObjectStore)=>void){
  const db=await database();
  await new Promise<void>((resolve,reject)=>{
    const tx=db.transaction('prints','readwrite');work(tx.objectStore('prints'));
    tx.oncomplete=()=>resolve();tx.onerror=tx.onabort=()=>reject(tx.error);
  });
}
export async function saveThumb(path:string,url:string,signature:string,geometryBaked:boolean,current:()=>boolean){
  const blob=await fetch(url).then(response=>response.blob());
  const bytes=await blob.arrayBuffer();
  await change(store=>{if(current())store.put({signature,geometryBaked,mime:blob.type,bytes},path);});
}
export const forgetThumbs=(paths?:Set<string>)=>change(store=>{
  if(paths)for(const path of paths)store.delete(path);
  else store.clear();
});
