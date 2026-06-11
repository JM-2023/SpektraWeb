import {outputPoint, outputSize, type Geometry, type Point, type Size} from '@shared/geometry';
import {host} from '../host/client';
import {developedSize, type SessionState} from '../state/session';
import {hostFilmTurns} from './film';
import {markFrame, type WatermarkPlacement} from './watermarks';

type Stage = WatermarkPlacement['stage'];
export type Affine = {a:number;b:number;c:number;d:number;tx:number;ty:number};
export type WatermarkCanvases = {base:Size;full:Size;baseToFull:Affine};
export interface WatermarkGate {size:Size;center:Point;tilt:number}
const identity:Affine = {a:1,b:0,c:0,d:1,tx:0,ty:0};

function apply(t:Affine,p:Point):Point {
  return {x:t.a*p.x+t.c*p.y+t.tx,y:t.b*p.x+t.d*p.y+t.ty};
}

function inverse(t:Affine):Affine {
  const det=t.a*t.d-t.b*t.c;
  return {a:t.d/det,b:-t.b/det,c:-t.c/det,d:t.a/det,tx:(t.c*t.ty-t.d*t.tx)/det,ty:(t.b*t.tx-t.a*t.ty)/det};
}

function normalized(angle:number) {
  const turn=2*Math.PI;
  const r=Number.isFinite(angle) ? angle%turn : 0;
  return r<=-Math.PI ? r+turn : r>Math.PI ? r-turn : r;
}

/** The base is the already composed photographic gate. Both stages use y-down coordinates. */
export function watermarkCanvases(finished:Size, printCrop:Geometry, gate?:WatermarkGate):WatermarkCanvases {
  const base=gate?.size??finished;
  const full=outputSize(printCrop,finished);
  const cos=Math.cos(gate?.tilt??0),sin=Math.sin(gate?.tilt??0);
  function map(x:number,y:number) {
    const fx=gate ? gate.center.x+(x-base.width/2)*cos-(y-base.height/2)*sin : x;
    const fy=gate ? gate.center.y+(x-base.width/2)*sin+(y-base.height/2)*cos : y;
    const uv=outputPoint(printCrop,{x:fx/finished.width,y:fy/finished.height},finished);
    return {x:uv.x*full.width,y:uv.y*full.height};
  }
  const origin=map(0,0),right=map(base.width,0),down=map(0,base.height);
  const baseToFull={a:(right.x-origin.x)/base.width,b:(right.y-origin.y)/base.width,
    c:(down.x-origin.x)/base.height,d:(down.y-origin.y)/base.height,tx:origin.x,ty:origin.y};
  return {base,full,baseToFull};
}

/** Read the gate corners from the actual overscan layout, including scanner tilt and host rotation. */
export function watermarkGate(layout:Record<string,unknown>,turns:number) {
  const width=Number(layout.canvas_w),height=Number(layout.canvas_h);
  const corners=Array.isArray(layout.gates) ? layout.gates[0] : undefined;
  if (!layout.valid || !(width>0 && height>0) || !Array.isArray(corners) || corners.length!==8 || !corners.every(Number.isFinite)) return null;
  const pts:Point[]=[];
  for (let i=0;i<8;i+=2) {
    const x=corners[i]*width,y=corners[i+1]*height;
    switch(turns) {
      case 1:pts.push({x:height-y,y:x});break;
      case 2:pts.push({x:width-x,y:height-y});break;
      case 3:pts.push({x:y,y:width-x});break;
      default:pts.push({x,y});
    }
  }
  const [a,b,c]=pts as [Point,Point,Point,Point];
  const along=Math.hypot(b.x-a.x,b.y-a.y),across=Math.hypot(c.x-b.x,c.y-b.y);
  if (!(along>0 && across>0)) return null;
  const angle=Math.atan2(b.y-a.y,b.x-a.x), quarter=Math.round(angle/(Math.PI/2));
  const size=quarter%2 ? {width:across,height:along} : {width:along,height:across};
  const center={x:(a.x+c.x)/2,y:(a.y+c.y)/2};
  const finished=turns%2 ? {width:height,height:width} : {width,height};
  return {finished,gate:{size,center,tilt:angle-quarter*Math.PI/2}};
}

let cachedGate:{session:string;stamp:number;result:Promise<Record<string,unknown>>}|null=null;
export async function currentWatermarkCanvases(s:SessionState):Promise<WatermarkCanvases|null> {
  if (s.sidecar.decode.exposurePair || !s.nativeSize) return null;
  const crop=s.sidecar.printCrop,edge=s.sidecar.params.filmEdge;
  if (!s.sidecar.filmOff && edge.active && s.engineSession) {
    const session=s.engineSession;
    if (!cachedGate || cachedGate.session!==session || cachedGate.stamp!==s.imageVersion) {
      const result=host().transport.request('overscan_geometry',{session}).then(r=>r.result);
      cachedGate={session,stamp:s.imageVersion,result};
    }
    const pending=cachedGate;
    let layout;
    try {layout=watermarkGate(await pending.result,hostFilmTurns(edge.format,edge.turn));}
    catch {layout=null;}
    if (!layout) {
      if (cachedGate===pending) cachedGate=null;
      return null;
    }
    return watermarkCanvases(layout.finished,crop,layout.gate);
  }
  const size=developedSize(s);
  return size ? watermarkCanvases(size,crop) : null;
}

export function markStageToFull(c:WatermarkCanvases,stage:Stage,point:Point):Point {
  return stage==='base' ? apply(c.baseToFull,point) : point;
}

export function fullToMarkStage(c:WatermarkCanvases,stage:Stage,point:Point):Point {
  return stage==='base' ? apply(inverse(c.baseToFull),point) : point;
}

function through(p:WatermarkPlacement,from:Size,t:Affine,aspect:number) {
  const frame=markFrame(p,from.width,from.height,aspect>0&&Number.isFinite(aspect)?aspect:1);
  const scale=Math.sqrt(Math.abs(t.a*t.d-t.b*t.c));
  return {...apply(t,frame),width:frame.width*scale,height:frame.height*scale,
    rotation:normalized(p.rotation+Math.atan2(t.b,t.a))};
}

export function markFrameOnFull(c:WatermarkCanvases,p:WatermarkPlacement,aspect:number) {
  return through(p,c[p.stage],p.stage==='base'?c.baseToFull:identity,aspect);
}

/** The anchor is retained while dragging. On release use the nearest corner, retaining the old side on a centre line. */
export function placeMarkCenter(p:WatermarkPlacement,point:Point,canvas:Size,reanchor=false):WatermarkPlacement {
  let right=p.anchor.endsWith('r'),bottom=p.anchor.startsWith('b');
  if (reanchor) {
    if (point.x!==canvas.width/2) right=point.x>canvas.width/2;
    if (point.y!==canvas.height/2) bottom=point.y>canvas.height/2;
  }
  const short=Math.min(canvas.width,canvas.height);
  return {...p,anchor:bottom?(right?'br':'bl'):(right?'tr':'tl'),
    dx:(right?canvas.width-point.x:point.x)/short,dy:(bottom?canvas.height-point.y:point.y)/short};
}

export function switchMarkStage(p:WatermarkPlacement,stage:Stage,c:WatermarkCanvases|null,aspect:number):WatermarkPlacement {
  if (p.stage===stage) return p;
  if (!c) return {...p,stage};
  const dest=c[stage],short=Math.min(dest.width,dest.height);
  const frame=through(p,c[p.stage],stage==='full'?c.baseToFull:inverse(c.baseToFull),aspect);
  const q={...p,stage,size:frame.width/short,rotation:frame.rotation,opacity:Math.max(0,Math.min(1,p.opacity))};
  const held=markFrame(q,dest.width,dest.height,aspect>0&&Number.isFinite(aspect)?aspect:1);
  const center={x:Math.max(0,Math.min(dest.width,frame.x)),y:Math.max(0,Math.min(dest.height,frame.y))};
  return placeMarkCenter({...q,size:held.width/short},center,dest,true);
}
