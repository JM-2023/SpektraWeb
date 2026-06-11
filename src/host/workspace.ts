import { HostCallError } from './transport';
import { destinationExists, writeDestination } from '../platform/outputFolder';
import { original } from '../platform/library';

const segmentSize = 8 * 1024 * 1024;
let tokenRequest: Promise<string> | undefined;
const uploads = new Map<string, Promise<void>>();
const expired = new Set<() => void>();
function savedToken() {
  try { return sessionStorage.getItem('spk.render.workspace'); } catch { return null; }
}
function remember(token: string | null) {
  try {
    if (token) sessionStorage.setItem('spk.render.workspace', token);
    else sessionStorage.removeItem('spk.render.workspace');
  } catch { /* This tab can still use the workspace. */ }
}
export function onExpired(cb: () => void) { expired.add(cb); return () => expired.delete(cb); }
export function forgetWorkspace() { tokenRequest = undefined; uploads.clear(); remember(null); }

async function checked(response: Response): Promise<Response> {
  if (response.ok) return response;
  const message = await response.json().catch(() => null);
  throw new HostCallError('http', message?.error?.code ?? 'http_' + response.status,
    message?.error?.message ?? ('Render service returned HTTP ' + response.status + '.'));
}

async function createWorkspace() {
  const saved = savedToken();
  if (saved) return saved;
  const response = await checked(await fetch('/api/session', { method: 'POST', cache: 'no-store' }));
  const data = await response.json();
  if (typeof data.token !== 'string') throw new Error('The render service returned an invalid workspace.');
  remember(data.token);
  return data.token as string;
}

export async function api(path: string, init: RequestInit = {}) {
  const connection = tokenRequest ??= createWorkspace().catch(error => { tokenRequest = undefined; throw error; });
  const token = await connection;
  const headers = new Headers(init.headers);
  headers.set('Authorization', 'Bearer ' + token);
  const response = await fetch('/api/' + path, { ...init, headers, cache: 'no-store' });
  if (response.status === 401 && connection === tokenRequest) {
    forgetWorkspace();
    for (const cb of expired) cb();
  }
  return checked(response);
}

export async function uploadBlob(blob: Blob,signal?:AbortSignal): Promise<string> {
  let id = '';
  try{
    for (let offset = 0; offset < blob.size; offset += segmentSize) {
      const query = new URLSearchParams({ offset: String(offset) });
      if (id) query.set('id', id);
      const end = Math.min(offset + segmentSize, blob.size);
      const response = await api('blob?' + query, { method: 'POST', signal, body: blob.slice(offset, end) });
      const acknowledged = await response.json();
      if (!acknowledged.id || acknowledged.offset !== end) throw new Error('The server did not acknowledge the upload segment.');
      id = acknowledged.id;
    }
  }catch(error){
    if(id)await api('drop-blob?'+new URLSearchParams({id}),{method:'POST'}).catch(()=>{});
    throw error;
  }
  return id;
}

export async function pathExists(path: string) {
  if (await destinationExists(path)) return true;
  return (await (await api('exists?' + new URLSearchParams({ path }))).json()).exists === true;
}

async function uploadOriginal(path: string) {
  if (await pathExists(path)) return;
  const file = await original(path);
  if (!file) throw new Error('Import the original photograph into this browser again.');
  const query = new URLSearchParams({ path, name: path.split('/').pop()! });
  let body: Blob | undefined = file;
  if (file.size > segmentSize) {
    query.set('blob', await uploadBlob(file));
    body = undefined;
  }
  await api('files?' + query, { method: 'POST', body });
}
export function ensureOriginal(path: string) {
  let pending = uploads.get(path);
  if (!pending) {
    pending = uploadOriginal(path).catch(error => { uploads.delete(path); throw error; });
    uploads.set(path, pending);
  }
  return pending;
}
export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
export async function downloadFile(path: string, overwrite = false,sourcePath=path,signal?:AbortSignal) {
  const response = await api('download?' + new URLSearchParams({ path:sourcePath }),{signal});
  if (response.body && await writeDestination(path, response.body, overwrite,signal)) return;
  const blob=await response.blob();
  signal?.throwIfAborted();
  saveBlob(blob, path.split('/').pop() ?? 'SpektraWeb');
}
