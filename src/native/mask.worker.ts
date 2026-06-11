import { bakeLocal } from './localLayers';
import type { Size } from '@shared/geometry';
import { maskPlane, type SceneMask } from './sceneMasks';
self.onmessage = async ({data}: MessageEvent<{ masks: SceneMask[]; size: Size; aspect: number }>) => {
  const n = data.size.width * data.size.height;
  const planes = new Uint16Array(n * data.masks.length);
  try {
    for (const [i,mask] of data.masks.entries()) {
      if (mask.local) planes.set(await bakeLocal(mask.local,data.size,data.aspect),i*n);
      else maskPlane(mask,data.size,planes.subarray(i*n,(i+1)*n),data.aspect);
    }
  } catch(error) { self.postMessage({error:String(error)}); return; }
  self.postMessage(planes, {transfer: [planes.buffer]});
};
