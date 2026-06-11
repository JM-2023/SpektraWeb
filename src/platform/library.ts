// A local original keeps its identity when the remote container sleeps.
// The file bytes are stored separately so listing a roll never reads its RAWs.
import type { FileMetadata } from '@shared/protocol';
import { documentsUnder, saveDocument } from './documents';
import type { FileEntry } from './index';
import { deleteBlob, putBlob, readBlob, withBlobFallback, writeTransaction } from './storedBlob';

const extensions = '3fr ari arw bay cr2 cr3 crw dcr dng erf fff iiq k25 kdc mef mos mrw nef nrw orf pef raf raw rw2 rwl sr2 srf srw x3f tif tiff jpg jpeg png webp avif heic heif hif'.split(' ');
export const acceptedFiles = extensions.map(ext => '.' + ext).join(',');
let connecting: Promise<IDBDatabase> | undefined;
function database() {
  return connecting ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('SpektraWeb.library', 1);
    request.onupgradeneeded = () => {
      const entries = request.result.createObjectStore('entries', { keyPath: 'path' });
      entries.createIndex('source', 'source', { unique: true });
      request.result.createObjectStore('originals');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => { connecting = undefined; reject(request.error); };
  });
}

type ReadableHandle = FileSystemFileHandle & {
  queryPermission?:(opts:{mode:'read'})=>Promise<PermissionState>;
  requestPermission?:(opts:{mode:'read'})=>Promise<PermissionState>;
};
export interface LocalEntry extends FileEntry { source: string; sourceOnly?:boolean; relativePath?: string; reference?:ReadableHandle; catalogKey?:string; initialEditDigest?:string }
const variantPathPattern = /^(\/imports\/[a-f0-9]{64})\/(?:variants|compositions)\/[a-zA-Z0-9_-]+\/([^/]+)$/;
export const originalPath = (path: string) => path.replace(variantPathPattern, '$1/$2');

export function variantPath(path: string, key: string) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(key)) throw Error('Invalid variant identifier.');
  const base = originalPath(path), end = base.lastIndexOf('/');
  return base.slice(0,end) + '/variants/' + key + base.slice(end);
}
async function query<T>(store: 'entries' | 'originals', value?: string, index?: string): Promise<T> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const objectStore = db.transaction(store).objectStore(store);
    const source = index ? objectStore.index(index) : objectStore;
    const read = value === undefined ? source.getAll() : source.get(value);
    read.onsuccess = () => resolve(read.result as T);
    read.onerror = () => reject(read.error);
  });
}

export async function library(includeTrash=false) {
  const all=await query<LocalEntry[]>('entries');
  const entries=all.filter(e=>!e.sourceOnly && (includeTrash || !e.trashedAt));
  const families=new Map<string,LocalEntry[]>();
  for(const entry of entries){
    if(entry.composition)continue;
    const base=originalPath(entry.path),family=families.get(base)??[];
    family.push(entry);families.set(base,family);
  }
  for(const family of families.values()){
    family.sort((a,b)=>(a.variantIndex??1)-(b.variantIndex??1)||a.path.localeCompare(b.path));
    family.forEach((entry,i)=>{entry.variantIndex=family.length>1?i+1:undefined;});
  }
  return entries;
}

export async function activeEntry(path:string){
  const entry=await query<LocalEntry|undefined>('entries',path);
  return entry&&!entry.sourceOnly&&!entry.trashedAt?entry:undefined;
}

async function editDigest(value:unknown) {
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('');
}
export async function original(path: string) {
  const base=originalPath(path);
  const copy=await readBlob(await database(),'originals',base);
  if(copy)return copy;
  const entry=await query<LocalEntry|undefined>('entries',base), ref=entry?.reference;
  if(!ref || !entry)return undefined;
  if(ref.queryPermission && await ref.queryPermission({mode:'read'})!=='granted') {
    if(await ref.requestPermission?.({mode:'read'})!=='granted')throw Error('Select the original folder again to restore read access.');
  }
  const file=await ref.getFile();
  if(file.size!==entry.size || file.lastModified!==entry.mtime_ms) {
    if(await contentPath(file)!==base)throw Error('The referenced photograph has changed. Import the changed original to create a separate frame.');
  }
  return file;
}
/** Replace a granted reference with an owned copy atomically. Variants continue sharing the original. */
export async function keepOriginalCopy(path:string,blob:Blob) {
  const base=originalPath(path),db=await database();
  await withBlobFallback(db,'originals',blob,bytes=>writeTransaction(db,['entries','originals'],tx=>{
    const entries=tx.objectStore('entries'), request=entries.get(base);
    request.onsuccess=()=>{
      const entry=request.result as LocalEntry|undefined;
      if(!entry?.reference)return;
      const {reference,...copied}=entry;
      putBlob(tx.objectStore('originals'),base,blob,bytes);entries.put(copied);
    };
  }));
}
export type ImportPhoto = File | { file: File; relativePath: string; reference?:ReadableHandle };
export const supported = (name: string) => extensions.includes(name.split('.').pop()?.toLowerCase() ?? '');

/** Snapshot the drop synchronously, while the browser still grants access to its items. */
export async function droppedPhotos(data: DataTransfer): Promise<ImportPhoto[]> {
  const fallback = Array.from(data.files);
  const items = Array.from(data.items).filter(item => item.kind === 'file').map(item => ({
    entry: item.webkitGetAsEntry?.(), file: item.getAsFile(),
  }));
  if (!items.some(item => item.entry)) return fallback;
  const photos: ImportPhoto[] = [];
  async function visit(entry: FileSystemEntry) {
    if (entry.isFile && supported(entry.name)) {
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
      photos.push({ file, relativePath: entry.fullPath.replace(/^\//, '') });
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch.length) break;
        for (const child of batch) await visit(child);
      }
    }
  }
  for (const { entry, file } of items) {
    if (entry) await visit(entry);
    else if (file) photos.push(file);
  }
  return photos;
}

async function contentPath(file:File, cached?:ArrayBuffer) {
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',cached ?? await file.arrayBuffer()));
  const hash=Array.from(digest,n=>n.toString(16).padStart(2,'0')).join('');
  return '/imports/'+hash+'/'+file.name.replace(/[\\/\u0000-\u001f]/g,'_');
}
/** IndexedDB may return a Blob whose reported length exceeds its actual backing file. */
async function storedOriginalMatches(db:IDBDatabase,path:string,content:ArrayBuffer):Promise<boolean> {
  try {
    const stored=await readBlob(db,'originals',path);
    if (!stored || stored.size!==content.byteLength) return false;
    const source=new Uint8Array(content);
    const step=4*1024*1024;
    // Bound the extra memory for large RAWs, and verify the actual bytes even when sizes agree.
    for (let offset=0;offset<source.length;offset+=step) {
      const end=Math.min(source.length,offset+step);
      const part=new Uint8Array(await stored.slice(offset,end).arrayBuffer());
      if (part.length!==end-offset) return false;
      for (let i=0;i<part.length;++i) if (part[i]!==source[offset+i]) return false;
    }
    return true;
  } catch {
    // A broken block index or an unreadable backing file can be restored by this selected original.
    return false;
  }
}

export async function importFiles(files: ImportPhoto[]): Promise<string[]> {
  const paths: string[] = [];
  for (const photo of files) {
    let inserted=false;
    const file = 'file' in photo ? photo.file : photo;
    const relativePath = 'file' in photo ? photo.relativePath : file.webkitRelativePath;
    if (!supported(file.name)) continue;
    // Include a content digest: different cameras can reuse both filenames and timestamps.
    const content = await file.arrayBuffer();
    const path=await contentPath(file,content);
    const name=path.split('/').at(-1)!;
    const reference='reference' in photo ? photo.reference : undefined;
    const db = await database();
    const previous=await query<LocalEntry|undefined>('entries',path);
    let initialEdit:unknown,initialEditDigest:string|undefined;
    if(!previous) {
      const {newFrameSidecar}=await import('../state/session');
      const {encodeSidecar}=await import('../shared/sidecar');
      initialEdit=encodeSidecar(newFrameSidecar(path));initialEditDigest=await editDigest(initialEdit);
    }
    const wasCopied=!!previous && !previous.reference;
    const matches=wasCopied && await storedOriginalMatches(db,path,content);
    const copy=!reference || wasCopied ? new Blob([content],{type:file.type}) : undefined;
    await withBlobFallback(db, 'originals', copy, bytes => writeTransaction(db, ['entries', 'originals'], tx => {
      const entries = tx.objectStore('entries');
      const request = entries.get(path);
      request.onsuccess = () => {
        const existing = request.result as LocalEntry | undefined;
        if (!existing) {
          inserted=true;
          const entry: LocalEntry = { path, source: path, name, size: file.size, mtime_ms: file.lastModified, importedAt:Date.now(),
            relativePath: relativePath || undefined, reference,initialEditDigest };
          entries.add(entry);
          if(!reference && copy)putBlob(tx.objectStore('originals'), path, copy, bytes);
        } else if(existing.reference) {
          entries.put({...existing,reference,mtime_ms:file.lastModified,relativePath:relativePath||existing.relativePath});
          if(!reference && copy)putBlob(tx.objectStore('originals'),path,copy,bytes);
        } else {
          if(!matches && copy)putBlob(tx.objectStore('originals'),path,copy,bytes);
          if (!existing.relativePath?.includes('/') && relativePath?.includes('/')) entries.put({...existing,relativePath});
        }
      };
    }), content);
    if (inserted)await saveDocument('spk.sidecar:'+path,initialEdit);
    if(previous?.sourceOnly){
      const sibling=(await library()).find(e=>!e.composition && originalPath(e.path)===path);
      if(sibling)paths.push(sibling.path);
    }else paths.push(path);
  }
  return [...new Set(paths)];
}

/** A second library identity for the same immutable original. The transaction
 * allocates its ordinal across tabs without copying the photo's bytes. */
export async function createVariant(source: string, key: string, name?:string): Promise<LocalEntry> {
  const base = originalPath(source), path = variantPath(source,key);
  const db = await database();
  return new Promise((resolve,reject) => {
    const tx = db.transaction('entries','readwrite');
    const entries = tx.objectStore('entries');
    const dir = base.slice(0,base.lastIndexOf('/')+1);
    const request = entries.getAll(IDBKeyRange.bound(dir, dir+'\uffff'));
    let made: LocalEntry | undefined;
    request.onsuccess = () => {
      const family = (request.result as LocalEntry[]).filter(e => !e.composition && originalPath(e.path) === base);
      made = family.find(e => e.path === path);
      if (made) return;
      const entry = family.find(e => e.path === base);
      if (!entry) { tx.abort(); return; }
      const variantIndex = Math.max(1, ...family.map(e => e.variantIndex ?? 1)) + 1;
      made = { ...entry, sourceOnly:undefined, reference:undefined, path, source: path, variantIndex, catalogKey:undefined,initialEditDigest:undefined,
        importedAt:Date.now(),trashedAt:undefined,...(name?{name}: {}) };
      entries.add(made);
    };
    tx.oncomplete = () => resolve(made!);
    tx.onabort = tx.onerror = () => reject(tx.error ?? Error('Unable to create the variant.'));
  });
}

/** Claim the unedited original once. An existing photographer's edit stays on its own row. */
export async function cataloguePrimary(path:string,key:string,stored:unknown) {
  const base=originalPath(path),db=await database(),digest=stored?await editDigest(stored):undefined;
  let primary=false,pristine=false;
  await writeTransaction(db,['entries'],tx=>{
    const entries=tx.objectStore('entries'),request=entries.get(base);
    request.onsuccess=()=>{
      const e=request.result as LocalEntry|undefined;if(!e||e.trashedAt||e.sourceOnly)return;
      pristine=!stored || (!!digest && e.initialEditDigest===digest);
      if(e.catalogKey===key){primary=true;return;}
      if(e.catalogKey || !pristine)return;
      entries.put({...e,catalogKey:key});primary=true;
    };
  });
  return {primary,pristine};
}

export async function createComposition(first:string,second:string,mode:'pair'|'double',key:string,edit:unknown,name?:string) {
  const base=originalPath(first),path=variantPath(base,key).replace('/variants/','/compositions/');
  const db=await database();
  const existing=await query<LocalEntry|undefined>('entries',path);
  if(existing)return existing;
  await saveDocument('spk.sidecar:'+path,edit);
  let row:LocalEntry|undefined;
  await writeTransaction(db,['entries'],tx=>{
    const entries=tx.objectStore('entries'),read=entries.getAll();
    read.onsuccess=()=>{
      const all=read.result as LocalEntry[],source=all.find(e=>e.path===first),other=all.find(e=>e.path===second);
      row=all.find(e=>e.path===path);if(row)return;
      if(!source || source.composition || !other || other.composition){tx.abort();return;}
      const title=mode==='pair'?'Half-Frame Pair':'Double Exposure';
      let n=1;const names=new Set(all.map(e=>e.name));
      while(names.has(title+' '+n))n++;
      row={path,source:path,name:name||title+' '+n,size:source.size,mtime_ms:source.mtime_ms,
        importedAt:Date.now(),composition:{mode,first,second}};
      entries.add(row);
    };
  });
  return row!;
}

export function trashTargets(rows:FileEntry[],paths:string[]){
  const selected=new Set(paths);
  const sources=new Set(rows.filter(e=>selected.has(e.path)&&!e.composition).map(e=>originalPath(e.path)));
  return new Set(rows.filter(e=>selected.has(e.path)||(!e.composition&&sources.has(originalPath(e.path)))).map(e=>e.path));
}
export async function setLibraryTrash(paths:string[],trash:boolean) {
  const now=Date.now(),db=await database();
  await writeTransaction(db,['entries'],tx=>{
    const entries=tx.objectStore('entries'),read=entries.getAll();
    read.onsuccess=()=>{
      const rows=read.result as LocalEntry[],selected=trashTargets(rows,paths);
      for(const e of rows)if(selected.has(e.path))
        entries.put({...e,trashedAt:trash?(e.trashedAt??now):undefined});
    };
  });
}

export async function rememberCompositionSources(path:string,value:unknown) {
  if(!path.includes('/compositions/'))return;
  const pair=(value as {decode?:{exposurePair?:{first?:string;second?:string}}}|null)?.decode?.exposurePair;
  const second=pair?.second;
  if(!second)return;
  const db=await database();
  await writeTransaction(db,['entries'],tx=>{
    const entries=tx.objectStore('entries'),read=entries.get(path);
    read.onsuccess=()=>{
      const row=read.result as LocalEntry|undefined;
      if(!row?.composition){tx.abort();return;}
      const first=pair?.first??row.composition.first;
      if(row.composition.second===second && row.composition.first===first)return;
      const main=entries.get(first),other=entries.get(second);
      other.onsuccess=()=>{
        if(!main.result || main.result.composition || !other.result || other.result.composition){tx.abort();return;}
        entries.put({...row,size:main.result.size,mtime_ms:main.result.mtime_ms,composition:{...row.composition,first,second}});
      };
    };
  });
}

export type PhotoMetadata=FileMetadata & {width?:number;height?:number};
export const photoMetadata = async () => await documentsUnder('spk.metadata:') as Record<string,PhotoMetadata>;
export const rememberPhotoMetadata = (path:string, metadata:PhotoMetadata) =>
  saveDocument('spk.metadata:'+originalPath(path),metadata);

/** A deleted first variant can still own the immutable bytes or the granted file handle. */
export async function deleteVariants(paths:string[]) {
  const db=await database(),selected=new Set(paths);
  let reason:'last'|'used'|'missing'|undefined;
  await writeTransaction(db,['entries'],tx=>{
    const store=tx.objectStore('entries'),read=store.getAll();
    read.onsuccess=()=>{
      const all=read.result as LocalEntry[],rows=all.filter(e=>selected.has(e.path)&&!e.sourceOnly&&!e.trashedAt&&!e.composition);
      if(rows.length!==selected.size || !rows.length){reason='missing';return;}
      const surviving=new Set(all.filter(e=>!e.sourceOnly&&!e.trashedAt&&!e.composition&&!selected.has(e.path)).map(e=>originalPath(e.path)));
      if(rows.some(e=>!surviving.has(originalPath(e.path)))){reason='last';return;}
      if(all.some(e=>e.composition && (selected.has(e.composition.first)||selected.has(e.composition.second??'')))){reason='used';return;}
      for(const e of rows){
        if(e.path===originalPath(e.path))store.put({...e,sourceOnly:true,catalogKey:undefined,initialEditDigest:undefined});
        else store.delete(e.path);
      }
    };
  });
  if(!reason){const {forgetRenders}=await import('../settings/renderCache');await forgetRenders(selected);await (await import('../state/thumbnailStore')).forgetThumbs(selected);}
  return reason;
}

export async function existingImportDuplicates(files:{file:File;relativePath:string}[]) {
  const rows=(await query<LocalEntry[]>('entries')).filter(e=>e.path===originalPath(e.path));
  const paths=new Set(rows.map(e=>e.relativePath?.normalize('NFC')).filter(p=>p?.includes('/')));
  const nameSize=(name:string,size:number)=>name.normalize('NFC')+'\0'+size;
  const known=new Set(rows.map(e=>nameSize(e.name,e.size)));
  return new Set(files.filter(f=>paths.has(f.relativePath.normalize('NFC'))||known.has(nameSize(f.file.name,f.file.size))).map(f=>f.relativePath));
}

export async function removeLibraryEntries(paths: string[]) {
  const db=await database();
  const removed=new Set(paths);
  await writeTransaction(db,['entries','originals'],tx=>{
    const entries=tx.objectStore('entries');
    const all=entries.getAll();
    all.onsuccess=()=>{
      const rows=all.result as LocalEntry[];
      for(const path of trashTargets(rows,paths))removed.add(path);
      if(rows.some(e=>removed.has(e.path)&&!e.sourceOnly&&!e.trashedAt)){tx.abort();return;}
      for(const anchor of rows.filter(e=>e.sourceOnly)){
        const stays=rows.some(e=>!e.sourceOnly&&!e.composition&&originalPath(e.path)===anchor.path&&!removed.has(e.path));
        if(!stays)removed.add(anchor.path);
      }
      // Recheck both originals in the same transaction as removal: a composition may
      // have been added in a different tab after the gallery's confirmation.
      for(const e of rows) {
        if(e.composition && !removed.has(e.path) && [e.composition.first,e.composition.second].some(p=>p && (removed.has(p)||removed.has(originalPath(p))))) {
          tx.abort();return;
        }
      }
      for(const entry of rows) {
        const base=originalPath(entry.path);
        if(!removed.has(entry.path) && (entry.composition || !removed.has(base)))continue;
        entries.delete(entry.path);
        removed.add(entry.path);
        if(entry.path===base)deleteBlob(tx.objectStore('originals'),base);
      }
    };
  });
  const {forgetRenders}=await import('../settings/renderCache');
  await forgetRenders(removed);await (await import('../state/thumbnailStore')).forgetThumbs(removed);
  return [...removed];
}
