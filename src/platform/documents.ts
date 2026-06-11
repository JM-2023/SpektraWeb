// Edited frames, presets and catalogue notes can exceed the Web Storage quota.
// Keep a synchronous recovery copy while the IndexedDB transaction is pending.
let connecting: Promise<IDBDatabase> | undefined;
function database() {
  return connecting ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('SpektraWeb.documents', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('documents');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => { connecting = undefined; reject(request.error); };
  });
}

function recovery(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}

export async function saveDocument(key: string, value: unknown) {
  const serialized = JSON.stringify(value);
  let journaled = false;
  try {
    localStorage.setItem(key, serialized);
    journaled = true;
  } catch { /* A single large edit may exceed the synchronous storage quota. */ }
  const old = journaled ? serialized : recovery(key);
  const db = await database();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('documents', 'readwrite');
    tx.objectStore('documents').put(value, key);
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error ?? Error('Unable to save this edit.'));
  });
  if (old !== null && recovery(key) === old) {
    try { localStorage.removeItem(key); } catch { /* The transaction completed. */ }
  }
}

export async function loadDocument(key: string): Promise<unknown> {
  // This also restores sidecars and presets written by earlier versions.
  const legacy = recovery(key);
  if (legacy !== null) {
    try { return JSON.parse(legacy); } catch { /* Fall back to the committed copy. */ }
  }
  const db = await database();
  return new Promise((resolve, reject) => {
    const q = db.transaction('documents').objectStore('documents').get(key);
    q.onsuccess = () => resolve(q.result ?? null);
    q.onerror = () => reject(q.error);
  });
}

export async function documentsUnder(prefix: string): Promise<Record<string, unknown>> {
  const db = await database();
  const values: Record<string, unknown> = {};
  await new Promise<void>((resolve, reject) => {
    const q = db.transaction('documents').objectStore('documents').openCursor(IDBKeyRange.bound(prefix, prefix + '\uffff'));
    q.onsuccess = () => {
      const cursor = q.result;
      if (!cursor) { resolve(); return; }
      values[String(cursor.key).slice(prefix.length)] = cursor.value;
      cursor.continue();
    };
    q.onerror = () => reject(q.error);
  });
  for (const k of Object.keys(localStorage)) {
    if (k.startsWith(prefix)) values[k.slice(prefix.length)] = await loadDocument(k);
  }
  return values;
}

export async function deleteDocuments(keys:string[]) {
  const db=await database();
  await new Promise<void>((resolve,reject)=>{
    const tx=db.transaction('documents','readwrite');
    for(const key of keys)tx.objectStore('documents').delete(key);
    tx.oncomplete=()=>{ for(const key of keys)localStorage.removeItem(key); resolve(); };
    tx.onabort=()=>reject(tx.error);
  });
}
