// FoundMaskFiles saves an immutable 8-bit coverage plane and its detector provenance.
export interface FoundPicture { width: number; height: number; bytes: Uint8Array }
let opening: Promise<IDBDatabase> | undefined;
function database() {
  return opening ??= new Promise<IDBDatabase>((resolve,reject) => {
    const r = indexedDB.open('SpektraWeb.masks',1);
    r.onupgradeneeded = () => r.result.createObjectStore('pictures');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => { opening = undefined; reject(r.error); };
  });
}

export async function parseMaskAsset(file: File) {
  const data = new Uint8Array(await file.arrayBuffer());
  const invalid = () => Error('Invalid mask asset: ' + file.name);
  if (data.length < 13 || new TextDecoder().decode(data.subarray(0,8)) !== 'SPKMASK1') throw invalid();
  const last = 12 + new DataView(data.buffer).getUint32(8,true);
  if (last >= data.length) throw invalid();
  const header = JSON.parse(new TextDecoder().decode(data.subarray(12,last)));
  const {width,height} = header.mask;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
      width * height > 4096 * 4096 || header.version !== 1 || file.name !== header.asset + '.spkmask') throw invalid();
  // Apple's compression framework stores the raw DEFLATE stream. Accept a zlib
  // envelope as well, so other writers can use the standard browser compressor.
  let bytes: Uint8Array | undefined;
  for (const format of ['deflate-raw','deflate'] as const) {
    try {
      const stream = new Blob([data.subarray(last)]).stream().pipeThrough(new DecompressionStream(format));
      const dest = new Uint8Array(width * height), reader = stream.getReader();
      let at = 0;
      for (;;) {
        const {done,value} = await reader.read();
        if (done) break;
        if (at + value.length > dest.length) { await reader.cancel(); throw invalid(); }
        dest.set(value,at); at += value.length;
      }
      if (at === dest.length) { bytes = dest; break; }
    } catch { /* Try the other envelope. */ }
  }
  if (!bytes) throw invalid();
  const keys = Object.keys(header.mask).sort();
  const sorted = JSON.stringify({...header.mask,invert:false},keys).replaceAll('/', '\\/');
  const prefix = new TextEncoder().encode('spkmask v1|' + sorted + '|' + width + 'x' + height + '|');
  const payload = new Uint8Array(prefix.length + bytes.length); payload.set(prefix); payload.set(bytes,prefix.length);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',payload));
  const asset = Array.from(digest.subarray(0,16),b=>b.toString(16).padStart(2,'0')).join('');
  if (header.asset !== asset) throw invalid();
  return {asset, picture:{width,height,bytes}};
}

export async function storeMaskAsset(file: File) {
  const {asset,picture} = await parseMaskAsset(file);
  const db = await database();
  await new Promise<void>((resolve,reject) => {
    const tx = db.transaction('pictures','readwrite');
    tx.objectStore('pictures').put(picture,asset);
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error);
  });
}
export async function loadMaskAsset(asset: string): Promise<FoundPicture> {
  const db = await database();
  return new Promise((resolve,reject) => {
    const r = db.transaction('pictures').objectStore('pictures').get(asset);
    r.onsuccess = () => r.result ? resolve(r.result) : reject(Error('Missing mask asset: '+asset+'.spkmask'));
    r.onerror = () => reject(r.error);
  });
}
