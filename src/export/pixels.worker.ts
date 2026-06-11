import { processFrame, type FinishArgs, type FloatFinishArgs } from './pixelJob';
import { loadLUT } from '../lut/library';

self.onmessage = async ({data}: MessageEvent<FinishArgs | FloatFinishArgs>) => {
  try {
    if (data[3].enabled) await loadLUT(data[3].lut);
    const pixels = await processFrame(data);
    self.postMessage({pixels},{transfer: [pixels.buffer]});
  } catch (error) { self.postMessage({error: (error as Error).message}); }
};
