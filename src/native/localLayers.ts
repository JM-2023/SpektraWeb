import {unit,coverage} from './maskDisplay';
import { gaussian } from './gaussian';
// Swift's LocalLayers and MaskBaker. Coordinates live on the oriented source,
// distances in fractions of its long edge. Arithmetic follows RFC-052.
import { type Geometry, type Point, type Size } from '@shared/geometry';
import type { Sidecar } from '@shared/sidecar';
import type { SceneMask } from './sceneMasks';
import { loadMaskAsset, type FoundPicture } from './maskAssets';

export const controls = ['exposure','contrast','brightness','highlights','shadows','blackPoint','whitePoint','saturation','vibrance','temperature','tint'] as const;
export type LocalControl = typeof controls[number];
export type Deltas = Partial<Record<LocalControl,number>>;
export interface Stroke { radius:number; hardness:number; flow:number; erase?:boolean; points:string }
export interface MaskPart {
  id:string; kind:'linear'|'radial'|'brush'|'found'; join?:'add'|'subtract'|'intersect'; on?:boolean;
  linear?:{a:Point;b:Point};
  radial?:{centre:Point;rx:number;ry:number;angle:number;feather:number};
  brush?:{strokes:Stroke[]}; found?:{invert?:boolean}; asset?:string;
}
export interface LocalLayer {
  id:string; name?:string; stage:'scene'|'finished'; on?:boolean; opacity?:number; invert?:boolean; feather?:number;
  parts:MaskPart[]; scene?:Deltas; finished?:Deltas; madeOn?:{lensCorrection:boolean}; webComposite?:boolean;
}
export function supportedLayer(value:unknown): value is LocalLayer {
  const v=value as LocalLayer | undefined;
  return !!v && typeof v.id === 'string' && ['scene','finished'].includes(v.stage) && Array.isArray(v.parts) &&
    v.parts.every(p => p && typeof p.id === 'string' && ['linear','radial','brush','found'].includes(p.kind));
}
export function sceneInput(edit:Sidecar): SceneMask[] {
  const complex = (edit.localLayers ?? []).filter(l=>l.stage === 'scene').map(l => ({
    id:l.id, name:l.name ?? '', kind:'linear' as const, a:{x:0,y:0}, b:{x:0,y:0},
    enabled:l.on !== false, opacity:coverage(l), feather:0, invert:false,
    exposure:l.scene?.exposure ?? 0, temperature:l.scene?.temperature ?? 0, tint:l.scene?.tint ?? 0, local:l,
  }));
  return [...(edit.params.sceneMasks ?? []), ...complex].slice(0,8);
}
export interface FinishedContext { layers:LocalLayer[]; source:Size; geometry:Geometry; gate?:import('./finishedMapping').GateMapping }
export function finishedContext(edit:Sidecar, source:Size | null | undefined): FinishedContext | undefined {
  const layers=edit.localLayers?.filter(l=>l.stage === 'finished' && l.on !== false && coverage(l)>0 && controls.some(k=>!!l.finished?.[k])).slice(0,8);
  if (source && layers?.length && edit.adjustments.enabled) return {layers,source,geometry:edit.geometry};
}
export function packedStroke(points:Point[]):string {
  const raw=new Uint8Array(points.length*4), view=new DataView(raw.buffer);
  points.forEach((p,i)=>{view.setUint16(i*4,Math.round(clamp(p.x)*65535),true);view.setUint16(i*4+2,Math.round(clamp(p.y)*65535),true);});
  return btoa(Array.from(raw,b=>String.fromCharCode(b)).join(''));
}
const clamp=unit;
function smooth(v:number) { const t=clamp(v);return t*t*(3-2*t); }
export function bilinear(plane:ArrayLike<number>,w:number,h:number,x:number,y:number) {
  const px=Math.min(w-1,Math.max(0,x*w-.5)), py=Math.min(h-1,Math.max(0,y*h-.5));
  const ix=Math.floor(px), iy=Math.floor(py), nx=Math.min(ix+1,w-1), ny=Math.min(iy+1,h-1);
  const tx=px-ix, ty=py-iy;
  return (plane[iy*w+ix]!*(1-tx)+plane[iy*w+nx]!*tx)*(1-ty)+(plane[ny*w+ix]!*(1-tx)+plane[ny*w+nx]!*tx)*ty;
}

function paint(strokes:Stroke[], size:Size,aspect:number) {
  const {width:w,height:h}=size, mask=new Float32Array(w*h);
  const ax=Math.min(1,aspect),ay=Math.min(1,1/aspect);
  for(const stroke of strokes){
    const data=Uint8Array.from(atob(stroke.points), c=>c.charCodeAt(0));
    const points=new DataView(data.buffer), radius=stroke.radius;
    if (data.length<4 || !(radius>0)) continue;
    const hard=clamp(stroke.hardness ?? 1), alpha=1-(1-clamp(stroke.flow ?? 1))**(1/20);
    function dab(cx:number,cy:number) {
      const x0=Math.max(0,Math.floor((cx-radius)/ax*w)),x1=Math.min(w-1,Math.ceil((cx+radius)/ax*w));
      const y0=Math.max(0,Math.floor((cy-radius)/ay*h)),y1=Math.min(h-1,Math.ceil((cy+radius)/ay*h));
      for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){
        const d=Math.hypot((x+.5)/w*ax-cx,(y+.5)/h*ay-cy)/radius;
        if (d>=1) continue;
        const a=alpha*(hard>=1 ? 1 : 1-smooth((d-hard)/(1-hard))), i=y*w+x;
        mask[i]=mask[i]!*(1-a)+(stroke.erase ? 0 : a);
      }
    }
    let x=points.getUint16(0,true)/65535*ax,y=points.getUint16(2,true)/65535*ay;
    dab(x,y);
    const step=Math.max(.1*radius,1e-6);
    let carried=0;
    for(let i=4;i+3<data.length;i+=4){
      const nx=points.getUint16(i,true)/65535*ax,ny=points.getUint16(i+2,true)/65535*ay,dx=nx-x,dy=ny-y;
      const length=Math.hypot(dx,dy);
      if(length){
        let t=step-carried;
        for(;t<=length;t+=step)dab(x+dx*t/length,y+dy*t/length);
        carried=length-(t-step);
      }
      x=nx;y=ny;
    }
  }
  return mask;
}

function samplePart(part:MaskPart,aspect:number,picture?:FoundPicture) {
  const ax=Math.min(1,aspect),ay=Math.min(1,1/aspect);
  if(part.kind==='linear' && part.linear) {
    const {a,b}=part.linear,dx=(b.x-a.x)*ax,dy=(b.y-a.y)*ay,len=dx*dx+dy*dy;
    return (x:number,y:number)=>len ? 1-smooth(((x-a.x)*ax*dx+(y-a.y)*ay*dy)/len) : 0;
  }
  if(part.kind==='radial' && part.radial){
    const {centre,rx,ry,angle}=part.radial,feather=unit(part.radial.feather ?? .5),rad=(angle ?? 0)*Math.PI/180,c=Math.cos(rad),s=Math.sin(rad);
    return (x:number,y:number)=>{
      const dx=(x-centre.x)*ax,dy=(y-centre.y)*ay,d=Math.hypot((dx*c+dy*s)/Math.max(rx,1e-9),(-dx*s+dy*c)/Math.max(ry,1e-9));
      return feather>0 ? 1-smooth((d-1+feather)/feather) : Number(d<1);
    };
  }
  if(part.kind==='found' && picture)return (x:number,y:number)=>{
    const v=bilinear(picture.bytes,picture.width,picture.height,x,y)/255;
    return part.found?.invert ? 1-v : v;
  };
  return ()=>0;
}

export async function bakeLocal(layer:LocalLayer,size:Size,aspect:number) {
  const {width:w,height:h}=size, m=new Float32Array(w*h);
  for(const part of layer.parts.filter(p=>p.on!==false)){
    const brush=part.kind==='brush' ? paint(part.brush?.strokes ?? [],size,aspect) : null;
    const found=part.kind==='found' ? await loadMaskAsset(part.asset ?? '') : undefined;
    const sample=samplePart(part,aspect,found);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const i=y*w+x,a=m[i]!,b=brush ? brush[i]! : sample((x+.5)/w,(y+.5)/h);
      m[i]=part.join==='subtract' ? a*(1-b) : part.join==='intersect' ? a*b : a+b-a*b;
    }
  }
  if((layer.feather ?? 0)>0)gaussian(m,size,layer.feather!*Math.max(w,h));
  return Uint16Array.from(m,v=>Math.round((layer.invert ? 1-clamp(v) : clamp(v))*65535));
}

export interface FinishedPlanes extends FinishedContext { size:Size; planes:Uint16Array[] }
export async function prepareFinished(context:FinishedContext):Promise<FinishedPlanes> {
  const {source,layers}=context, scale=Math.min(1,4096/Math.max(source.width,source.height));
  const size={width:Math.max(1,Math.round(source.width*scale)),height:Math.max(1,Math.round(source.height*scale))};
  const planes:Uint16Array[]=[];
  for(const layer of layers)planes.push(await bakeLocal(layer,size,source.width/source.height));
  return {...context,size,planes};
}
