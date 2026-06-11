// output.ts — the canvas's output, small (geometry + Layer 2 applied), for the
// surfaces that must show the canvas's frame: the navigator (and the
// histogram, which `Canvas` computes from the same pixels).

import type {Histogram} from './histogram-core';
import type {ExportSpace} from '../export/recipes';
import { useSyncExternalStore } from 'react';

export interface OutputImage {
  width: number;
  height: number;
  data: Uint8Array;
  p3?: Uint8Array;
}

type CanvasOutput = OutputImage & { path: string; gamut?:ExportSpace; photoSize: { width: number; height: number } };
let current: CanvasOutput | null = null;
const listeners = new Set<() => void>();

export function publishOutput(img: CanvasOutput | null) {
  current = img;
  for (const l of listeners) l();
}

export function useOutput(): CanvasOutput | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
  );
}

let proofSpace:ExportSpace='prophoto';
const proofListeners=new Set<()=>void>();
export function setExportGamut(value:ExportSpace) {
  if(value===proofSpace)return;
  proofSpace=value;
  for(const cb of proofListeners)cb();
}
export function useExportGamut() {
  return useSyncExternalStore(cb=>{proofListeners.add(cb);return ()=>proofListeners.delete(cb);},()=>proofSpace);
}

type HDRHistogram=Histogram & {stops:number; crossing?:number};
let hdrHistogram:HDRHistogram|undefined;
const hdrListeners=new Set<()=>void>();
export function publishHDRHistogram(value:HDRHistogram|undefined){
  if(hdrHistogram===value)return;
  hdrHistogram=value;
  for(const cb of hdrListeners)cb();
}
export function useHDRHistogram() {
  return useSyncExternalStore(cb=>{hdrListeners.add(cb);return ()=>hdrListeners.delete(cb);},()=>hdrHistogram);
}
