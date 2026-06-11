import { markBytes,onMarksChanged } from './watermarkLibrary';
import { uploadBlob, onExpired } from '../host/workspace';
import type { WatermarkPlacement } from './watermarks';

const blobs=new Map<string,Promise<string|undefined>>();
onExpired(()=>blobs.clear());
onMarksChanged(()=>blobs.clear());
async function uploadMark(id:string) {
  const data=await markBytes(id);
  if(!data)return;
  const bitmap=await createImageBitmap(new Blob([data],{type:'image/png'}));
  try {
    const canvas=new OffscreenCanvas(bitmap.width,bitmap.height);
    const ctx=canvas.getContext('2d',{colorSpace:'srgb'})!;
    ctx.drawImage(bitmap,0,0);
    return uploadBlob(await canvas.convertToBlob({type:'image/png'}));
  } finally {bitmap.close();}
}

/** Expand IndexedDB asset IDs only as a render request enters its own workspace. */
export async function prepareBaseMarks(decode:Record<string,unknown>) {
  const base=decode.base_marks as {items:WatermarkPlacement[]}|undefined;
  if(!base)return decode;
  const items=[];
  for(const p of base.items){
    const id=p.mark.toLowerCase();
    let task=blobs.get(id);
    if(!task){task=uploadMark(id).catch(e=>{blobs.delete(id);throw e;});blobs.set(id,task);}
    const blob=await task;
    if(blob)items.push({...p,blob});else blobs.delete(id);
  }
  const {base_marks,...rest}=decode;
  return items.length ? {...rest,base_marks:{...base,items}} : rest;
}
