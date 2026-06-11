// An export recipe can point to a directory the user has granted this browser.
// Only the opaque identifier travels to the render server.
type GrantedDirectory = FileSystemDirectoryHandle & {
  queryPermission(opts: { mode: 'readwrite' }): Promise<PermissionState>;
  requestPermission(opts: { mode: 'readwrite' }): Promise<PermissionState>;
};
interface Destination { id: string; handle: GrantedDirectory; }
const localPrefix = '/exports/folders/';
const active = new Map<string, GrantedDirectory>();
let dbPromise: Promise<IDBDatabase> | undefined;
const picker = () => (window as Window & { showDirectoryPicker?: (o: object) => Promise<GrantedDirectory> }).showDirectoryPicker;
export function canChooseOutputFolder() { return !!picker(); }

function database(): Promise<IDBDatabase> {
  return dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('SpektraWeb.destinations', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('directories', { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { dbPromise = undefined; reject(req.error); };
  });
}

export async function chooseOutputFolder() {
  const choose = picker();
  if (!choose) return null;
  let handle: GrantedDirectory;
  try { handle = await choose.call(window, { id: 'spektra-exports', mode: 'readwrite' }); }
  catch (e) { if ((e as DOMException).name === 'AbortError') return null; throw e; }
  const db = await database();
  const directories = await new Promise<Destination[]>((resolve, reject) => {
    const req = db.transaction('directories').objectStore('directories').getAll();
    req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
  });
  let id = '';
  for (const entry of directories) if (await handle.isSameEntry(entry.handle)) { id = entry.id; break; }
  if (!id) {
    id = crypto.randomUUID();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('directories','readwrite');
      tx.objectStore('directories').put({ id, handle });
      tx.oncomplete = () => resolve(); tx.onabort = tx.onerror = () => reject(tx.error);
    });
  }
  active.set(id, handle);
  return localPrefix + id + '/' + encodeURIComponent(handle.name);
}

async function lookup(id: string): Promise<GrantedDirectory> {
  let handle = active.get(id);
  if (handle) return handle;
  const db = await database();
  handle = await new Promise<GrantedDirectory | undefined>((resolve, reject) => {
    const req = db.transaction('directories').objectStore('directories').get(id);
    req.onsuccess = () => resolve(req.result?.handle); req.onerror = () => reject(req.error);
  });
  if (!handle) throw new Error('Please select the export folder again.');
  return handle;
}

function parts(path: string) {
  if (!path.startsWith(localPrefix)) return null;
  const [id, name, ...rest] = path.slice(localPrefix.length).split('/');
  if (!id || !name || [id, name, ...rest].some(p => !p || p === '.' || p === '..')) throw new Error('Invalid export destination.');
  return { id, name, rest };
}
export function outputFolderName(path: string) {
  const target = parts(path);
  return target ? decodeURIComponent(target.name) : null;
}

/** Called by the export button while it still has the user's activation. */
export async function authorizeDestination(path: string) {
  const dest = parts(path);
  if (!dest) return;
  const handle = await lookup(dest.id);
  const mode = { mode: 'readwrite' as const };
  if (await handle.queryPermission(mode) !== 'granted' && await handle.requestPermission(mode) !== 'granted') {
    throw new Error('The browser needs write access to the selected export folder.');
  }
  active.set(dest.id, handle);
}

async function targetFile(path: string, create: boolean) {
  const dest = parts(path);
  if (!dest) return null;
  let dir: FileSystemDirectoryHandle = await lookup(dest.id);
  const name = dest.rest.pop();
  if (!name) throw new Error('The export filename is missing.');
  for (const folder of dest.rest) dir = await dir.getDirectoryHandle(folder, { create });
  return {dir,name,file:await dir.getFileHandle(name, {create})};
}
export async function destinationExists(path: string) {
  try { return !!await targetFile(path, false); }
  catch (e) { if ((e as DOMException).name === 'NotFoundError') return false; throw e; }
}
export async function writeDestination(path: string, body: ReadableStream<Uint8Array>, overwrite: boolean,signal?:AbortSignal) {
  if (!parts(path)) return false;
  const existed=await destinationExists(path);
  if (!overwrite && existed) throw new Error('Another file already uses the selected export name.');
  signal?.throwIfAborted();
  const target=(await targetFile(path,true))!;
  try{
    const writable=await target.file.createWritable();
    await body.pipeTo(writable,{signal});
  }catch(error){
    if(!existed && (await target.file.getFile()).size===0)await target.dir.removeEntry(target.name);
    throw error;
  }
  return true;
}
