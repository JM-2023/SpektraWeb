import type { Size } from '@shared/geometry';
import { host } from '../host/client';
import { sceneLogGain, type SceneMask } from './sceneMasks';

const installed = new Map<string, { key: string; stamp: string }>();
export function forgetScene(session: string) { installed.delete(session); }
export async function installScene(session: string, input: SceneMask[] | undefined, source: Size): Promise<string> {
  const masks = (input ?? []).filter(m => m.enabled && m.opacity > 0 && (m.exposure || m.temperature || m.tint));
  const previous = installed.get(session);
  if (!masks.length) {
    if (previous) {
      await host().transport.request('scene_layers', {session, stamp: '', layers: []});
      installed.delete(session);
    }
    return '';
  }
  const scale = Math.min(1,4096/Math.max(source.width,source.height));
  const size = {width: Math.max(1,Math.round(source.width*scale)), height: Math.max(1,Math.round(source.height*scale))};
  const aspect=source.width/source.height;
  const key = JSON.stringify([size,aspect,masks]);
  if (key === previous?.key) return previous.stamp;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  const stamp = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,'0')).join('');
  const worker = new Worker(new URL('./mask.worker.ts', import.meta.url), {type: 'module'});
  try {
    const planes = await new Promise<Uint16Array<ArrayBuffer>>((resolve, reject) => {
      worker.onmessage = e => e.data.error ? reject(Error(e.data.error)) : resolve(e.data);
      worker.onerror = e => reject(new Error(e.message));
      worker.postMessage({masks,size,aspect});
    });
    const layers = masks.map(m => ({...size, log_gain: sceneLogGain(m), coverage: Math.min(1,m.opacity)}));
    await host().transport.request('scene_layers', {session, stamp, layers}, {payload: new Uint8Array(planes.buffer)});
    installed.set(session,{key,stamp});
    return stamp;
  } finally { worker.terminate(); }
}
