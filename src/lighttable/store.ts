import { deleteBlob, putBlob, readBlob, withBlobFallback, writeTransaction } from '../platform/storedBlob';
import { freshTable, type Table } from './model';
let dbPromise:Promise<IDBDatabase>|undefined;
function db() {
  return dbPromise??=new Promise<IDBDatabase>((resolve,reject)=>{
    const r=indexedDB.open('SpektraWeb.lightTable',1);
    r.onupgradeneeded=()=>{r.result.createObjectStore('layout');r.result.createObjectStore('films');};
    r.onsuccess=()=>resolve(r.result);
    r.onerror=()=>{dbPromise=undefined;reject(r.error);};
  });
}
async function read<T>(name:string,key:string):Promise<T|undefined> {
  const database=await db();
  return new Promise((resolve,reject)=>{const r=database.transaction(name).objectStore(name).get(key);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
}
export const readTable=async ():Promise<Table>=>(await read<Table>('layout','table'))??freshTable;
export const readFilm = async (path: string) => readBlob(await db(), 'films', path);

/** After the Undo window, only discard prints still absent from the saved layout. */
export async function discardRemovedPrints(paths:string[]) {
  const database=await db();
  await writeTransaction(database,['layout','films'],tx=>{
    const request=tx.objectStore('layout').get('table');
    request.onsuccess=()=>{
      const layout=request.result as Table|undefined;
      if(!layout)return;
      const present=new Set(layout.items.map(f=>f.path));
      for(const path of paths)if(!present.has(path))deleteBlob(tx.objectStore('films'),path);
    };
  });
}
export async function saveTable(table:Table,film?:{path:string;blob:Blob},removed?:string) {
  const database=await db();
  return withBlobFallback(database, 'films', film?.blob, bytes => writeTransaction(database, ['layout','films'], tx => {
    tx.objectStore('layout').put(table, 'table');
    const store = tx.objectStore('films');
    if (film) putBlob(store, film.path, film.blob, bytes);
    if (removed) deleteBlob(store, removed);
  }));
}
