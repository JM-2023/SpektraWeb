import {GEOMETRY_DEFAULT,outputSize,type Size} from '@shared/geometry';
import {decodeSidecar,type Sidecar} from '@shared/sidecar';
import {host} from '../host/client';
import {platform} from '../platform';
import {sessionStore,newFrameSidecar} from '../state/session';
import {settingsStore} from '../state/settings';
import {initialCameraCrop} from '../native/cameraCrop';
import {withNativeFrame} from '../native/frame';
import {gateFraming} from '../native/finishedMapping';
import {filmGates,hostFilmTurns} from '../native/film';
import {HOST_PIXELS,finishedCut,modeOfSize,planImage,scaledDecode,sheetPlan} from './printLayout';
import {exportFrame,hostWrites} from './exporter';
import type {ExportRecipe} from './recipes';

const longest=(s:Size)=>Math.max(s.width,s.height);
function turned(size:Size,turns:number):Size{return turns%2 ? {width:size.height,height:size.width} : size;}

// DoubleExposure.frameSize: both placed photographs must fill the bottom
// photograph's aspect at 1×. A zoom changes its window, never the frame size.
export function doubleFrameSize(edit:Sidecar,source:Size,second:Size):Size {
  const pair=edit.decode.exposurePair!;
  const bottom=outputSize(edit.geometry,source);
  const top=outputSize(pair.secondCut??GEOMETRY_DEFAULT,second);
  const ratio=bottom.width/bottom.height;
  function fit({width,height}:Size){
    if(width/height>ratio)return {width:height*ratio,height};
    return {width,height:width/ratio};
  }
  const a=fit(turned(bottom,pair.firstPlacement?.quarterTurns??0));
  const b=fit(turned(top,pair.secondPlacement?.quarterTurns??0));
  const common=b.width<a.width ? b : a;
  return {width:Math.max(1,Math.floor(common.width)),height:Math.max(1,Math.floor(common.height))};
}

// ExportPlan keeps the full frame's fractional crop when testing smaller
// decodes. DoubleDevelop.pieceFrame resolves the actual gate at job size.
export function doubleGateSize(edit:Sidecar,decoded:Size,reference:Size=decoded):Size {
  const edge=edit.params.filmEdge,gate=filmGates[edge.format];
  if(!gate)return decoded;
  const ratio=edge.turn%2 ? gate[1]/gate[0] : gate[0]/gate[1];
  let width=reference.width,height=width/ratio;
  if(height>reference.height){height=reference.height;width=height*ratio;}
  if(reference!==decoded){
    width=width/reference.width*decoded.width;
    height=height/reference.height*decoded.height;
  }
  width=Math.max(1,Math.round(width));
  height=Math.max(1,Math.round(height));
  if(Math.abs(width-height)<=1)width=height=Math.min(width,height);
  return turned({width,height},hostFilmTurns(edge.format,edge.turn));
}

export async function filmDecodeEdge(start:number,full:number,target:number,
  rendered:(edge:number)=>Promise<number>,projected?:(edge:number)=>Promise<number>) {
  const end=Math.min(full,start+4);
  async function advance(edge:number,measure:(n:number)=>Promise<number>){
    let side=await measure(edge);
    while(edge<end && side<target){
      side=await measure(edge+1);
      if(side>target)break;
      edge++;
    }
    return edge;
  }
  // Honour the desktop plan when the resolved gate still fits. Independently
  // rounded gate sides can change the finished dimensions at a given decode.
  if(projected){
    const candidate=await advance(start,projected);
    const actual=await rendered(candidate),initial=await rendered(start);
    if(actual<=target && actual>=initial)return advance(candidate,rendered);
  }
  return advance(start,rendered);
}

// The pair host chooses the largest 18 × 24 hole that fits both photographs
// after their own crops and rotations. Zoom and offset affect its contents.
export function inputForExport(edit:Sidecar,source:Size,second:Size|null,decodeEdge:number,framed:boolean):Size {
  const pair=edit.decode.exposurePair,edge=edit.params.filmEdge;
  const scale=Math.min(1,decodeEdge/longest(source));
  if(pair?.mode==='pair' && second){
    const first=outputSize(edit.geometry,source),other=outputSize(pair.secondCut??GEOMETRY_DEFAULT,second);
    const window=(size:Size,turns:number)=>{
      const {width,height}=turned(size,turns);
      return pair.turned ? Math.min(width,height*24/18) : Math.min(height,width*24/18);
    };
    const fit=Math.min(window(first,pair.firstPlacement?.quarterTurns??0),window(other,pair.secondPlacement?.quarterTurns??0),
      Math.max(longest(first),longest(other))*24/37);
    const across=Math.max(8,Math.floor(fit*scale)),along=Math.max(6,Math.round(across*18/24));
    const advance=Math.round(along*(18+(edge.active ? 1 : pair.spacing??1))/18);
    return turned({width:along+advance,height:across},pair.turned ? 1 : 0);
  }
  if(pair?.mode==='double' && pair.doubleVersion===2){
    if(!second)throw Error('The second photograph is unavailable.');
    const base=scaledDecode(doubleFrameSize(edit,source,second),decodeEdge);
    return framed ? doubleGateSize(edit,base) : base;
  }
  if(pair?.mode==='double'){
    // Older edits blend into the entire first image before the photo crop.
    const size=scaledDecode(source,decodeEdge);
    if(!framed)return outputSize(edit.geometry,size);
    const g=filmGates[edge.format];
    if(!g)return size;
    const aspect=Math.max(...g)/Math.min(...g),ratio=size.width>=size.height ? aspect : 1/aspect;
    return {width:Math.max(1,Math.min(size.width,Math.round(size.height*ratio))),
      height:Math.max(1,Math.min(size.height,Math.round(size.width/ratio)))};
  }
  const decoded=scaledDecode(source,decodeEdge);
  if(!framed)return outputSize(edit.geometry,decoded);
  return turned(outputSize(gateFraming(edit,decoded),decoded),hostFilmTurns(edge.format,edge.turn));
}

export async function planPhoto(path:string,recipe:ExportRecipe,signal:AbortSignal,batch=false){
  const state=sessionStore.getState(),current=state.selection===path;
  const entry=state.frames.find(f=>f.path===path);
  const raw=current?null:await platform().sidecarLoad(path);
  // A plan must not roll fresh frame/body seeds each time an unedited frame is
  // measured. Save the edit actually used with this plan and reuse it on export.
  const edit=await initialCameraCrop(path,current?state.sidecar:raw?decodeSidecar(raw):newFrameSidecar(path));
  const pair=edit.decode.exposurePair,edge=edit.params.filmEdge;
  const probe=await host().probe(pair?.first??path);
  const facts={metadata:probe.metadata,modified:state.frames.find(f=>f.path===pair?.first)?.mtime_ms??entry?.mtime_ms,stockName:state.catalog.stock(edit.params.filmStock)?.name,batch};
  const first={width:probe.width,height:probe.height};
  const modernDouble=pair?.mode==='double' && pair.doubleVersion===2;
  const second=pair && (pair.mode==='pair'||modernDouble) ? await host().probe(pair.second) : null;
  const source=modernDouble && second ? doubleFrameSize(edit,first,second) : first;
  if(recipe.format==='di')return {path,state,edit,entry,source,facts,fullSize:undefined,printCrop:GEOMETRY_DEFAULT,sheet:undefined,
    planned:{size:source,resolution:undefined,capped:false,decodeLongEdge:undefined}};
  const framed=!edit.filmOff && state.gate.overscan && edge.active;
  const hostLimit=state.hello?.capabilities?.max_pixels || HOST_PIXELS,previewEdge=settingsStore.getState().previewLongEdge;
  const sourceEdge=longest(source);
  const input=(edge:number)=>inputForExport(edit,first,second,edge,framed);
  signal.throwIfAborted();
  async function calculate(canvasAt:(frame:Size)=>Promise<Size>){
    const fullFrame=input(sourceEdge);
    const picture=await canvasAt(fullFrame);
    const evaluate=(canvas:Size)=>{
      const cut=pair?.mode==='pair' ? GEOMETRY_DEFAULT : finishedCut(edit.printCrop,canvas);
      return {size:outputSize(cut,canvas),cut,pixels:canvas.width*canvas.height};
    };
    const original=evaluate(picture);
    const key=(frame:Size)=>frame.width+'x'+frame.height;
    const measured=new Map([[key(fullFrame),original]]);
    async function measureFrame(frame:Size){
      const id=key(frame),old=measured.get(id);if(old)return old;
      const result=evaluate(await canvasAt(frame));
      measured.set(id,result);return result;
    }
    const measureAt=(edge:number)=>measureFrame(input(edge));
    async function image(r:ExportRecipe){
      const plan=planImage(r,original.size,previewEdge,source,picture,hostLimit,framed ? undefined : decoded=>evaluate(input(longest(decoded))).size);
      let decode=plan.decodeLongEdge ?? sourceEdge, current=await measureAt(decode),capped=plan.capped;
      while(current.pixels>hostLimit && decode>1){
        decode=Math.max(1,Math.min(decode-1,Math.floor(decode*Math.sqrt(hostLimit/current.pixels))));
        current=await measureAt(decode);capped=true;
      }
      // A gate rounds its margin on each edge separately, so a named pixel
      // count sometimes takes one to four extra input pixels (ExportPlan.make).
      if(framed && plan.side && !capped && decode<sourceEdge){
        const side=plan.side;
        const pixels=(result:typeof original)=>result.pixels>hostLimit ? Infinity : side(result.size);
        decode=await filmDecodeEdge(decode,sourceEdge,plan.edgeTarget,
          async e=>pixels(await measureAt(e)),
          modernDouble ? async e=>pixels(await measureFrame(doubleGateSize(edit,scaledDecode(source,e),source))) : undefined);
        current=await measureAt(decode);
      }
      return {size:current.size,cut:current.cut,resolution:plan.resolutionFor(current.size),capped,decodeLongEdge:decode<sourceEdge?decode:undefined};
    }
    const sizing=modeOfSize(recipe);
    const whole=recipe.sheet || sizing==='long' || sizing==='short' ? await image({...recipe,sizeMode:'full',tagResolution:false}) : undefined;
    const sheet=whole && recipe.sheet ? sheetPlan(recipe.sheet,whole.size,recipe.ppi,hostLimit) : undefined;
    const planned=await image(sheet ? {...recipe,sizeMode:'long',longEdge:Math.max(sheet.placed.width,sheet.placed.height),tagResolution:false} : recipe);
    return {path,state,edit,entry,source,fullSize:whole?.size??(sizing==='full'?planned.size:undefined),printCrop:planned.cut,facts,planned,sheet};
  }
  if(!framed)return calculate(async frame=>frame);
  // The geometry RPC evaluates film layout for the supplied frame dimensions
  // with this session's stock, seeds, turn and view. It needs no full render.
  return withNativeFrame(path,edit,state.gate,session=>calculate(async frame=>{
    const layout=(await host().transport.request('overscan_geometry',{session,frame_width:frame.width,frame_height:frame.height},{signal})).result;
    const width=Number(layout.canvas_w),height=Number(layout.canvas_h);
    if(!layout.valid || !(width>0 && height>0))throw Error('The engine could not measure this film edge.');
    return turned({width,height},pair && !modernDouble ? 0 : hostFilmTurns(edge.format,edge.turn));
  }),facts,96,signal);
}

export async function exportPhoto(path:string,recipe:ExportRecipe,batchDate:Date,count:number,reserved:Set<string>,signal:AbortSignal,
  measured?:Awaited<ReturnType<typeof planPhoto>>){
  const m=measured ?? await planPhoto(path,recipe,signal,count>1);
  const {state,entry,source,edit,facts,planned,sheet}=m;
  const methods=state.hello?.methods as string[]|undefined;
  const exportEdge=recipe.format!=='di' && hostWrites(methods) ? planned.decodeLongEdge : undefined;
  return withNativeFrame(path,edit,state.gate,session=>exportFrame(recipe,{
    path,session,params:edit.params,adjustments:edit.adjustments,edit,geometry:m.printCrop,native:source,
    batchDate,variantIndex:entry?.variantIndex,displayName:entry?.name,planned,sheetPlan:sheet,
  },state.catalog,methods,reserved,signal),facts,exportEdge,signal);
}
