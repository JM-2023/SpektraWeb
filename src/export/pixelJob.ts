import { type FinishedContext, prepareFinished } from '../native/localLayers';
import { watermarkOverlay, type WatermarkPlacement } from '../native/watermarks';
import { filePixels, type FilePixelArgs } from './pixels';

type PixelArgs = FilePixelArgs;
export type FinishArgs = [PixelArgs[0],PixelArgs[1],PixelArgs[2],PixelArgs[3],PixelArgs[4],PixelArgs[5],PixelArgs[6]?,FinishedContext?,WatermarkPlacement[]?];
export type FloatFinishArgs = [...FinishArgs,'rgbf32'];
export async function processFrame([source,size,crop,adjustments,output,grey,sheet,local,marks,format]:FinishArgs | FloatFinishArgs) {
  const planes=local && await prepareFinished(local);
  if (format==='rgbf32') return filePixels(source,size,crop,adjustments,output,grey,sheet,planes,format);
  const pixels=filePixels(source,size,crop,adjustments,output,grey,sheet,planes);
  if(marks?.length){
    const overlay=await watermarkOverlay(marks,output.width,output.height,'display-p3');
    for(let i=0;i<pixels.length;i+=4){
      const alpha=overlay.data[i+3]!/255;
      if(alpha)for(let c=0;c<3;c++)pixels[i+c]=Math.round(pixels[i+c]!*(1-alpha)+257*overlay.data[i+c]!*alpha);
    }
  }
  return pixels;
}
