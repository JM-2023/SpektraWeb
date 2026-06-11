import {useEffect,useRef,type PointerEvent} from 'react';
import {create} from 'zustand';
import {outputPoint,sourcePoint,straightened,type Geometry,type Point,type Size} from '@shared/geometry';
import {clamp} from '@shared/math';
import {tz} from '../i18n';
import {beginGesture,setGeometry,setTool,useSession} from '../state/session';
import {applyPerspective,perspectiveMap} from '../native/finishedMapping';
import {guideLines,initialGuides,forwardPerspective,solveCropGuides,type GuideMode} from './cropGuides';
import type {Layout} from './Canvas';

type Draft={path:string|null;mode:GuideMode|null;points:Point[];moved:boolean};
const empty:Draft={path:null,mode:null,points:[],moved:false};
const useGuides=create<Draft>(()=>empty);

export function CropGuideControls({geometry,size,disabled}:{geometry:Geometry;size:Size;disabled:boolean}) {
  const path=useSession(s=>s.selection),tool=useSession(s=>s.tool),draft=useGuides();
  useEffect(()=>{
    if(disabled||tool!=='crop'||draft.path!==path)useGuides.setState(empty);
  },[disabled,tool,path,draft.path]);
  useEffect(()=>()=>useGuides.setState(empty),[]);
  const labels:Record<GuideMode,string>={horizontals:tz('Horizontal lines','横向平行线'),verticals:tz('Vertical lines','竖向平行线'),rectangle:tz('Rectangle','矩形')};
  function choose(mode:GuideMode) {
    if(!path||disabled)return;
    if(mode===draft.mode){useGuides.setState(empty);return;}
    setTool('crop');useGuides.setState({path,mode,points:initialGuides(mode,geometry,size),moved:false});
  }
  function apply(){
    if(!draft.mode || !path || draft.path!==path || disabled)return;
    const solved=solveCropGuides(draft.mode,draft.points,geometry,size);if(!solved)return;
    const tenth=(v:number)=>Math.sign(v)*Math.round(Math.abs(v)*10)/10;
    beginGesture();
    setGeometry(g=>straightened({...g,vertical:tenth(solved.vertical),horizontal:tenth(solved.horizontal)},tenth(solved.angle),size));
    useGuides.setState({moved:false});
  }
  return <fieldset disabled={disabled} className="crop-guide-controls"><legend>{tz('Perspective guides','透视参考线')}</legend>
    {(Object.keys(labels) as GuideMode[]).map(mode=><button key={mode} className="btn" aria-pressed={draft.mode===mode}
      onClick={()=>choose(mode)}>{labels[mode]}</button>)}
    {draft.mode&&<button className="btn" disabled={!draft.moved} onClick={apply}>{tz('Apply guides','应用参考线')}</button>}
  </fieldset>;
}

export function CropGuideOverlay({layout,geometry,dpr,path}:{layout:Layout;geometry:Geometry;dpr:number;path:string}) {
  const draft=useGuides(),el=useRef<SVGSVGElement>(null);
  const drag=useRef<{index:number;id:number;dx:number;dy:number}|null>(null);
  if(draft.path!==path||!draft.mode)return null;
  const matrix=perspectiveMap(layout.native,geometry.vertical??0,geometry.horizontal??0);
  const forward=forwardPerspective(matrix);
  const shown=draft.points.map(pt=>{
    const uv=outputPoint(layout.display,applyPerspective(forward,pt),layout.native);
    return {x:(layout.offset.x+uv.x*layout.outSize.width)/dpr,y:(layout.offset.y+uv.y*layout.outSize.height)/dpr};
  });
  const correct=(x:number,y:number,index:number)=>{
    const uv={x:(x*dpr-layout.offset.x)/layout.outSize.width,y:(y*dpr-layout.offset.y)/layout.outSize.height};
    const src=applyPerspective(matrix,sourcePoint(layout.display,uv,layout.native));
    const point={x:clamp(src.x,0,1),y:clamp(src.y,0,1)};
    useGuides.setState(s=>({points:s.points.map((p,i)=>i===index?point:p),moved:true}));
  };
  const move=(e:PointerEvent)=>{
    const d=drag.current;if(!d||e.pointerId!==d.id||!el.current)return;
    const b=el.current.getBoundingClientRect();
    correct(e.clientX-b.left+d.dx,e.clientY-b.top+d.dy,d.index);
  };
  return <svg ref={el} className="crop-overlay" width="100%" height="100%" aria-label={tz('Perspective guides','透视参考线')}
    onPointerMove={move} onPointerUp={e=>{if(e.pointerId===drag.current?.id)drag.current=null;}} onPointerCancel={()=>{drag.current=null;}}
    onLostPointerCapture={()=>{drag.current=null;}}>
    {guideLines[draft.mode].map(([i,j])=><line key={i+':'+j} x1={shown[i]!.x} y1={shown[i]!.y} x2={shown[j]!.x} y2={shown[j]!.y}
      stroke="var(--selection-frame)" strokeWidth={1.5}/>)}
    {shown.map((pt,i)=><g key={i}>
      <circle cx={pt.x} cy={pt.y} r={6} stroke="#222" fill="white" strokeWidth={1.5}/>
      <circle data-guide-point={i} role="button" tabIndex={0} aria-label={tz('Guide point','参考点')+' '+(i+1)} cx={pt.x} cy={pt.y} r={13}
        pointerEvents="all" fill="transparent" style={{cursor:'crosshair'}} onPointerDown={e=>{
          if(!el.current||e.button!==0||!e.isPrimary||drag.current)return;
          e.stopPropagation();e.preventDefault();const b=el.current.getBoundingClientRect();
          drag.current={index:i,id:e.pointerId,dx:pt.x-e.clientX+b.left,dy:pt.y-e.clientY+b.top};
          el.current.setPointerCapture(e.pointerId);
        }} onKeyDown={e=>{
          const delta:Record<string,Point>={ArrowLeft:{x:-1,y:0},ArrowRight:{x:1,y:0},ArrowDown:{x:0,y:1},ArrowUp:{x:0,y:-1}};
          const d=delta[e.key];if(!d)return;e.preventDefault();e.stopPropagation();
          const step=e.shiftKey?10:1;correct(pt.x+d.x*step,pt.y+d.y*step,i);
        }}/>
    </g>)}
  </svg>;
}
