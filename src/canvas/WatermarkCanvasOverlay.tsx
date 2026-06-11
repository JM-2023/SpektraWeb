import {useEffect,useId,useRef,useState,type PointerEvent} from 'react';
import type {Point} from '@shared/geometry';
import {tz} from '../i18n';
import {markList,onMarksChanged,type MarkInfo} from '../native/watermarkLibrary';
import {currentWatermarkCanvases,fullToMarkStage,markStageToFull,type WatermarkCanvases} from '../native/watermarkGeometry';
import {markFrame,type WatermarkPlacement} from '../native/watermarks';
import {beginGesture,sessionStore,updateEdit,useSession} from '../state/session';
import {pickWatermark,useWatermarkSelection} from '../state/watermarkSelection';
import {dragMark,markCorners,settleMark,type Guide,type MarkPart} from './watermarkGestures';
import type {Layout} from './Canvas';

type Stage=WatermarkPlacement['stage'];
interface Drag {
  pointer:number; part:MarkPart; original:WatermarkPlacement; latest:WatermarkPlacement;
  start:Point; aspect:number; stage:Stage; canvases:WatermarkCanvases; moved:boolean;
}

export function WatermarkCanvasOverlay({layout,dpr,path}:{layout:Layout;dpr:number;path:string}) {
  const pick=useWatermarkSelection(),edit=useSession(s=>s.sidecar);
  const native=useSession(s=>s.nativeSize),imageVersion=useSession(s=>s.imageVersion),session=useSession(s=>s.engineSession);
  const [library,setLibrary]=useState<MarkInfo[]>([]),[canvases,setCanvases]=useState<WatermarkCanvases|null>(null);
  const [guides,setGuides]=useState<Guide[]>([]);
  const svg=useRef<SVGSVGElement>(null),drag=useRef<Drag|null>(null),clip=useId();
  useEffect(()=>{
    let live=true;
    const refresh=()=>void markList().then(list=>{if(live)setLibrary(list);}).catch(()=>{if(live)setLibrary([]);});
    refresh();const off=onMarksChanged(refresh);return()=>{live=false;off();};
  },[]);
  useEffect(()=>{
    let live=true;
    void currentWatermarkCanvases(sessionStore.getState()).then(c=>{if(live)setCanvases(c);});
    return ()=>{live=false;};
  },[session,native,edit.geometry,edit.printCrop,edit.params.filmEdge,edit.filmOff,imageVersion]);
  if(!canvases || !pick.editing || pick.path!==path)return null;
  const c=canvases, sx=layout.outSize.width/(dpr*c.full.width),sy=layout.outSize.height/(dpr*c.full.height);
  const offset={x:layout.offset.x/dpr,y:layout.offset.y/dpr};
  const screen=(pt:Point,stage:Stage)=>{
    const q=markStageToFull(c,stage,pt);
    return {x:offset.x+q.x*sx,y:offset.y+q.y*sy};
  };
  function stagePoint(e:PointerEvent,spaces:WatermarkCanvases,stage:Stage) {
    const b=svg.current!.getBoundingClientRect();
    return fullToMarkStage(spaces,stage,{
      x:((e.clientX-b.left)*dpr-layout.offset.x)*spaces.full.width/layout.outSize.width,
      y:((e.clientY-b.top)*dpr-layout.offset.y)*spaces.full.height/layout.outSize.height});
  }
  const rows=(edit.watermarks??[]).flatMap(p=>{
    const info=library.find(i=>i.id===p.mark.toLowerCase());
    if(!info || p.on===false || p.opacity<=0)return [];
    const stage=edit.filmOff?'full':p.stage,aspect=info.w/info.h;
    const f=markFrame(p,c[stage].width,c[stage].height,aspect);
    const points=markCorners(f,p.rotation).map(v=>screen(v,stage));
    return [{p,aspect,stage,points,coords:points.map(q=>q.x+','+q.y).join(' ')}];
  });
  const selected=pick.handles?rows.find(r=>r.p.id===pick.id):undefined;
  function down(e:PointerEvent,part:MarkPart,row:typeof rows[number]) {
    if(!e.isPrimary || e.button!==0 || drag.current)return;
    e.stopPropagation();e.preventDefault();
    svg.current!.setPointerCapture(e.pointerId);
    pickWatermark(path,row.p.id);
    beginGesture(e.pointerId);
    drag.current={pointer:e.pointerId,part,original:row.p,latest:row.p,aspect:row.aspect,
      stage:row.stage,canvases:c,start:stagePoint(e,c,row.stage),moved:false};
  }
  function write(p:WatermarkPlacement) {
    if(sessionStore.getState().selection!==path)return;
    updateEdit(e=>({...e,watermarks:e.watermarks?.map(mark=>mark.id===p.id?p:mark)}),tz('Watermark','水印'));
  }
  function move(e:PointerEvent) {
    const d=drag.current;
    if(!d || e.pointerId!==d.pointer)return;
    const pt=stagePoint(e,d.canvases,d.stage);
    if(!d.moved && pt.x===d.start.x && pt.y===d.start.y)return;
    const area=d.stage==='full'?1:Math.abs(d.canvases.baseToFull.a*d.canvases.baseToFull.d-d.canvases.baseToFull.b*d.canvases.baseToFull.c);
    const result=dragMark(d.original,d.part,d.canvases[d.stage],d.aspect,d.start,pt,8/Math.sqrt(sx*sy*area),e.shiftKey);
    d.moved=true;d.latest=result.placement;
    setGuides(d.stage==='full'?result.guides:[]);write(d.latest);
  }
  function up(e:PointerEvent) {
    const d=drag.current;
    if(!d || e.pointerId!==d.pointer)return;
    if(e.type==='pointerup')move(e);
    if(d.moved)write(settleMark(d.latest,d.canvases[d.stage],d.aspect));
    drag.current=null;setGuides([]);
    if(svg.current?.hasPointerCapture(e.pointerId))svg.current.releasePointerCapture(e.pointerId);
  }
  const width=layout.viewport.width/dpr,height=layout.viewport.height/dpr;
  const top=selected && {x:(selected.points[0]!.x+selected.points[1]!.x)/2,y:(selected.points[0]!.y+selected.points[1]!.y)/2};
  const bottom=selected && {x:(selected.points[2]!.x+selected.points[3]!.x)/2,y:(selected.points[2]!.y+selected.points[3]!.y)/2};
  const heightOnScreen=top&&bottom ? Math.hypot(top.x-bottom.x,top.y-bottom.y) : 1;
  const knob=top&&bottom&&{x:top.x+(top.x-bottom.x)*26/heightOnScreen,y:top.y+(top.y-bottom.y)*26/heightOnScreen};
  return <svg ref={svg} aria-label={tz('Watermark positioning','水印定位')} data-watermark-canvas=""
    style={{position:'absolute',inset:0,width:'100%',height:'100%',pointerEvents:'none'}}
    onPointerMove={move} onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up}>
    <defs><clipPath id={clip+'-photo'}><rect x={offset.x} y={offset.y} width={layout.outSize.width/dpr} height={layout.outSize.height/dpr}/></clipPath>
      {selected&&<clipPath id={clip+'-outside'}><path clipRule="evenodd" d={`M0 0 H${width} V${height} H0 Z M${selected.coords} Z`}/></clipPath>}</defs>
    <g clipPath={'url(#'+clip+'-photo)'}>
      {rows.map(row=><polygon key={row.p.id} data-watermark-body={row.p.id} points={row.coords} fill="transparent"
        pointerEvents="all" style={{cursor:'move'}} onPointerDown={e=>down(e,'body',row)}/>)}
    </g>
    {guides.map(([a,b],i)=>{
      const v=screen(a,'full'),w=screen(b,'full');
      return <line key={i} x1={v.x} y1={v.y} x2={w.x} y2={w.y} stroke="#39caff" strokeWidth={1}/>;
    })}
    {selected&&top&&knob&&<>
      <polygon points={selected.coords} fill="none" stroke="#202020" strokeWidth={3}/>
      <polygon points={selected.coords} fill="none" stroke="white" strokeWidth={1}/>
      <line x1={top.x} y1={top.y} x2={knob.x} y2={knob.y} stroke="white"/>
      <g clipPath={'url(#'+clip+'-outside)'}>
        {selected.points.map((p,i)=><circle key={i} cx={p.x} cy={p.y} r={22} fill="transparent" pointerEvents="all"
          style={{cursor:'crosshair'}} onPointerDown={e=>down(e,'rotate',selected)}/>)}
      </g>
      {selected.points.map((p,i)=><g key={i}>
        <rect x={p.x-4.5} y={p.y-4.5} width={9} height={9} fill="white" stroke="#222"/>
        <circle data-watermark-corner={i} cx={p.x} cy={p.y} r={9} fill="transparent" pointerEvents="all"
          style={{cursor:i%2?'nesw-resize':'nwse-resize'}} onPointerDown={e=>down(e,i as 0|1|2|3,selected)}/>
      </g>)}
      <circle cx={knob.x} cy={knob.y} r={4.5} fill="white" stroke="#222"/>
      <circle data-watermark-rotate="" cx={knob.x} cy={knob.y} r={9} fill="transparent" pointerEvents="all"
        style={{cursor:'crosshair'}} onPointerDown={e=>down(e,'rotate',selected)}/>
    </>}
  </svg>;
}
