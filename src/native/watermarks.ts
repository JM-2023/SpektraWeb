import type { Sidecar } from '@shared/sidecar';
import { markBytes, markList } from './watermarkLibrary';

export interface WatermarkPlacement {
  id:string; mark:string; stage:'base'|'full'; anchor:'tl'|'tr'|'bl'|'br';
  dx:number;dy:number;size:number;rotation:number;opacity:number;on?:boolean;fill?:string;
}
export function readWatermarks(value:unknown): WatermarkPlacement[] {
  if (!Array.isArray(value))return [];
  return value.flatMap(p=>{
    if(!p || typeof p.id!=='string' || typeof p.mark!=='string' || ![p.size,p.dx,p.dy].every(Number.isFinite))return [];
    return [{id:p.id,mark:p.mark,stage:p.stage==='base'?'base':'full',anchor:['tl','tr','bl','br'].includes(p.anchor)?p.anchor:'br',
      dx:p.dx,dy:p.dy,size:p.size,rotation:Number.isFinite(p.rotation)?p.rotation:0,opacity:Number.isFinite(p.opacity)?p.opacity:1,
      ...(p.on===false?{on:false}:{}),...(/^#[\da-f]{6}$/i.test(p.fill)?{fill:p.fill.toUpperCase()}:{})} as WatermarkPlacement];
  });
}
export function activeMarks(edit:Sidecar,stage:'full'|'base') {
  return edit.decode.exposurePair ? [] : (edit.watermarks ?? []).filter(m=>m.on!==false && m.opacity>0 && (edit.filmOff?'full':m.stage)===stage);
}
export function markFrame(p:WatermarkPlacement,width:number,height:number,aspect:number) {
  const short=Math.min(width,height), long=Math.max(width,height);
  const w=Math.min(Math.max(.02,p.size),Math.max(.02,long*Math.min(1,aspect)/short))*short;
  return {x:Math.max(0,Math.min(width,p.anchor.endsWith('r') ? width-p.dx*short : p.dx*short)),
    y:Math.max(0,Math.min(height,p.anchor.startsWith('b') ? height-p.dy*short : p.dy*short)),
    width:w,height:w/aspect};
}
type Rect={x:number;y:number;width:number;height:number};
async function drawMarks(marks:WatermarkPlacement[],width:number,height:number,colorSpace:PredefinedColorSpace,area:Rect) {
  const canvas=new OffscreenCanvas(area.width,area.height), ctx=canvas.getContext('2d',{colorSpace})!;
  ctx.translate(-area.x,-area.y);
  for(const p of marks) {
    if(p.on===false || p.opacity<=0)continue;
    const data=await markBytes(p.mark);
    if(!data)continue;
    const bitmap=await createImageBitmap(new Blob([data],{type:'image/png'}));
    try {
      let picture:ImageBitmap|OffscreenCanvas=bitmap;
      if(p.fill){
        const fill=new OffscreenCanvas(bitmap.width,bitmap.height), paint=fill.getContext('2d')!;
        paint.drawImage(bitmap,0,0);paint.globalCompositeOperation='source-in';paint.fillStyle=p.fill;paint.fillRect(0,0,fill.width,fill.height);
        picture=fill;
      }
      const f=markFrame(p,width,height,bitmap.width/bitmap.height);
      ctx.save();ctx.translate(f.x,f.y);ctx.rotate(p.rotation);ctx.globalAlpha=Math.min(1,p.opacity);
      ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';ctx.drawImage(picture,-f.width/2,-f.height/2,f.width,f.height);ctx.restore();
    } finally {bitmap.close();}
  }
  return canvas;
}

export async function watermarkOverlay(marks:WatermarkPlacement[],width:number,height:number,colorSpace:PredefinedColorSpace='srgb') {
  const canvas=await drawMarks(marks,width,height,colorSpace,{x:0,y:0,width,height});
  return canvas.getContext('2d')!.getImageData(0,0,width,height,{colorSpace});
}

/** Upload only the rectangle covered by marks; sheet borders stay unmarked. */
export async function watermarkPatch(marks:WatermarkPlacement[],placed:Rect,visible:Rect) {
  const library=await markList();
  let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
  for(const p of marks){
    const info=library.find(m=>m.id===p.mark.toLowerCase());if(!info)continue;
    const f=markFrame(p,placed.width,placed.height,info.w/info.h);
    const cs=Math.abs(Math.cos(p.rotation)),sn=Math.abs(Math.sin(p.rotation));
    const dx=(cs*f.width+sn*f.height)*.5+1,dy=(sn*f.width+cs*f.height)*.5+1;
    left=Math.min(left,f.x-dx);right=Math.max(right,f.x+dx);top=Math.min(top,f.y-dy);bottom=Math.max(bottom,f.y+dy);
  }
  if(!Number.isFinite(left))return;
  const x=Math.max(visible.x,Math.floor(left)+placed.x),y=Math.max(visible.y,Math.floor(top)+placed.y);
  const width=Math.min(visible.x+visible.width,Math.ceil(right)+placed.x)-x,height=Math.min(visible.y+visible.height,Math.ceil(bottom)+placed.y)-y;
  if(width<1 || height<1)return;
  const canvas=await drawMarks(marks,placed.width,placed.height,'srgb',{x:x-placed.x,y:y-placed.y,width,height});
  const {uploadBlob}=await import('../host/workspace');
  return {x,y,width,height,blob:await uploadBlob(await canvas.convertToBlob({type:'image/png'}))};
}
