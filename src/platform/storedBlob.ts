// WebKit accepts ArrayBuffer but rejects Blob/File records in ephemeral
// sessions. Keep native blobs on browsers that support them and retain v1 keys.
const blockSize = 4 * 1024 * 1024;
let blobSupport: Promise<boolean> | undefined;
const synchronousErrors = new WeakMap<IDBTransaction, unknown>();
const blockKeys = (key: string) => IDBKeyRange.bound([key, 0], [key, Number.MAX_SAFE_INTEGER]);

interface BlockIndex { format: 'blocks-1'; size: number; type: string; count: number; }

function unsupported(error: unknown) {
  return error instanceof DOMException && (error.name === 'DataCloneError' ||
    (error.name === 'UnknownError' && /blob|file data/i.test(error.message)));
}

// Probe with a single pending request. On affected WebKit builds, a failing
// Blob write can stall other requests already enqueued in a larger transaction.
function supportsBlobs(db: IDBDatabase, name: string): Promise<boolean> {
  if (blobSupport) return blobSupport;
  // The reserved one-element key also replaces a probe left by a closed page.
  const key = ['blob-probe'];
  // Keep the probe until its write has committed. Deleting it in that same
  // transaction lets persistent WebKit attach its one-byte file to the next Blob.
  blobSupport = writeTransaction(db, [name], tx => {
    tx.objectStore(name).put(new Blob(['x']), key);
  }).then(async () => {
    await writeTransaction(db, [name], tx => { tx.objectStore(name).delete(key); });
    return true;
  }).catch(error => {
    if (unsupported(error)) return false;
    blobSupport = undefined;
    throw error;
  });
  return blobSupport;
}

export async function withBlobFallback(db: IDBDatabase, name: string, blob: Blob | undefined,
  commit: (bytes?: ArrayBuffer) => Promise<void>, bytes?: ArrayBuffer) {
  if (!blob || await supportsBlobs(db, name)) return commit();
  await commit(bytes ?? await blob.arrayBuffer());
}

export function writeTransaction(db: IDBDatabase, names: string[], work: (tx: IDBTransaction) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(names, 'readwrite');
    let requestError: DOMException | null = null;
    tx.oncomplete = () => resolve();
    tx.onerror = event => {
      requestError ??= (event.target as IDBRequest).error;
      // Reject on the request error as well. A WebKit failed Blob transaction
      // may omit its abort event even though the request has already failed.
      reject(requestError ?? Error('A storage request failed.'));
    };
    tx.onabort = () => reject(synchronousErrors.get(tx) ?? requestError ?? tx.error ?? Error('The storage transaction was interrupted.'));
    try { work(tx); }
    catch (error) { synchronousErrors.set(tx, error); tx.abort(); }
  });
}

export function deleteBlob(store: IDBObjectStore, key: string) {
  store.delete(blockKeys(key));
  store.delete(key);
}

export function putBlob(store: IDBObjectStore, key: string, blob: Blob, bytes?: ArrayBuffer) {
  // Clear blocks left by a previous version of a film on the light table.
  store.delete(blockKeys(key));
  if (!bytes) {
    try { store.put(blob, key); }
    catch (error) { synchronousErrors.set(store.transaction, error); store.transaction.abort(); }
    return;
  }
  const count = Math.ceil(bytes.byteLength / blockSize);
  const index: BlockIndex = { format: 'blocks-1', size: bytes.byteLength, type: blob.type, count };
  store.put(index, key);
  // Enqueue the next block in the preceding IndexedDB callback to keep the
  // transaction alive without constructing a second copy of the entire RAW.
  function putBlock(i: number) {
    if (i >= count) return;
    const begin = i * blockSize;
    const q = store.put(bytes!.slice(begin, begin + blockSize), [key, i]);
    q.onsuccess = () => putBlock(i + 1);
  }
  putBlock(0);
}

export function readBlob(db: IDBDatabase, name: string, key: string): Promise<Blob | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(name);
    const store = tx.objectStore(name);
    tx.onabort = () => reject(tx.error ?? Error('Unable to read the saved photograph.'));
    const q = store.get(key);
    q.onsuccess = () => {
      const result = q.result as Blob | BlockIndex | undefined;
      if (!result || result instanceof Blob) { resolve(result); return; }
      if (result.format !== 'blocks-1') { reject(Error('Unrecognised stored image format.')); return; }
      const parts: Blob[] = [];
      const cursor = store.openCursor(blockKeys(key));
      cursor.onsuccess = () => {
        const next = cursor.result;
        if (!next) {
          const blob = new Blob(parts, { type: result.type });
          if (blob.size !== result.size || parts.length !== result.count) reject(Error('The saved photograph is incomplete.'));
          else resolve(blob);
          return;
        }
        if (!(next.value instanceof ArrayBuffer) || (next.key as IDBValidKey[])[1] !== parts.length) {
          reject(Error('The saved photograph has an invalid block.')); return;
        }
        parts.push(new Blob([next.value]));
        next.continue();
      };
    };
  });
}
