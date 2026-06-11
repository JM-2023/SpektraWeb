import {processFrame,type FinishArgs,type FloatFinishArgs} from './pixelJob';
export function finishPixels(...args: FinishArgs): Promise<Uint16Array>;
export function finishPixels(...args: FloatFinishArgs): Promise<Float32Array>;
export async function finishPixels(...args: FinishArgs | FloatFinishArgs): Promise<Uint16Array | Float32Array> {
  return runPixelJob(args);
}

export function runPixelJob(args:FinishArgs,signal?:AbortSignal):Promise<Uint16Array>;
export function runPixelJob(args:FloatFinishArgs,signal?:AbortSignal):Promise<Float32Array>;
export function runPixelJob(args:FinishArgs|FloatFinishArgs,signal?:AbortSignal):Promise<Uint16Array|Float32Array>;
export async function runPixelJob(args:FinishArgs|FloatFinishArgs,signal?:AbortSignal) {
  signal?.throwIfAborted();
  // The source is a private full-resolution export render. Transfer its buffer
  // so a large batch neither duplicates the source nor blocks the editor thread.
  if (typeof Worker === 'undefined') return processFrame(args);
  const worker = new Worker(new URL('./pixels.worker.ts', import.meta.url), {type: 'module'});
  let cancel:(()=>void)|undefined;
  try {
    return await new Promise<Uint16Array | Float32Array>((resolve,reject) => {
      cancel=()=>reject(signal?.reason);
      signal?.addEventListener('abort',cancel,{once:true});
      worker.onmessage = ({data}) => data.error ? reject(new Error(data.error)) : resolve(data.pixels);
      worker.onerror = e => reject(new Error(e.message));
      worker.postMessage(args,[args[0].buffer as ArrayBuffer]);
    });
  } finally { if(cancel)signal?.removeEventListener('abort',cancel);worker.terminate(); }
}
