import {copySceneLayerRecord,moveMaskStage,stageCount} from '@shared/sidecarLayers';
import {maskView,unit,duplicateName} from './maskDisplay';
import { PhotoToolSurface } from '../canvas/PhotoToolSurface';
import { useEffect, useRef, useState } from 'react';
import { Section, ScrubSlider, ToggleRow, signed } from '../controls/controls';
import { tz } from '../i18n';
import { frameImages, rgbaToURL } from '../state/frames';
import { beginGesture, setParams, updateEdit, useSession } from '../state/session';
import { type SceneMask, maskEndpoint, maskPlane, moveMaskPoint } from './sceneMasks';

const clamp01 = (v:number) => Math.max(0,Math.min(1,v));
const maskTitle = (kind:SceneMask['kind']) => kind==='linear' ? tz('Linear gradient','线性渐变') : tz('Radial gradient','径向渐变');

function ShapeEditor({mask,source,ratio,commit}:{mask:SceneMask;source:string;ratio:number;commit:(a:Partial<SceneMask>)=>void}) {
  const stage=useRef<HTMLDivElement>(null), overlay=useRef<HTMLCanvasElement>(null);
  const [draft,setDraft]=useState<SceneMask|null>(null);
  const [show,setShow]=useState(true),[alone,setAlone]=useState(false);
  const drag=useRef<{key:'a'|'b';value:SceneMask}|null>(null);
  const current=draft??mask;
  const handles={a:current.a,b:maskEndpoint(current,ratio)};
  useEffect(()=>{
    const canvas=overlay.current;if(!canvas || !show)return;
    const width=Math.max(1,Math.round(256*Math.min(1,ratio))),height=Math.max(1,Math.round(width/ratio));
    canvas.width=width;canvas.height=height;
    const ctx=canvas.getContext('2d');if(!ctx)return;
    const data=ctx.createImageData(width,height);
    const plane=new Uint16Array(width*height);
    maskPlane(current,{width,height},plane,ratio);
    maskView(plane,alone,data.data);
    ctx.putImageData(data,0,0);
  },[current,ratio,show,alone]);
  function move(e:React.PointerEvent) {
    const editing=drag.current;if(!editing || !stage.current)return;
    const rect=stage.current.getBoundingClientRect();
    const point={x:clamp01((e.clientX-rect.left)/rect.width),y:clamp01((e.clientY-rect.top)/rect.height)};
    editing.value={...mask,...moveMaskPoint(mask,editing.key,point,ratio)};
    setDraft(editing.value);
  }
  function finish(cancel=false) {
    const editing=drag.current;drag.current=null;setDraft(null);
    if(editing && !cancel)commit({a:editing.value.a,b:editing.value.b,radialAspect:editing.value.radialAspect});
  }
  return <><PhotoToolSurface aspect={ratio} stageRef={stage} showOnCanvas={alone}>
    <img src={source} alt={tz('Original photograph','原片')} draggable={false}/>
    {show && <canvas ref={overlay} aria-hidden="true"/>}
    <svg preserveAspectRatio="none" viewBox="0 0 100 100" aria-hidden="true"><line x1={current.a.x*100} y1={current.a.y*100} x2={handles.b.x*100} y2={handles.b.y*100} stroke="white" strokeWidth="1" vectorEffect="non-scaling-stroke" strokeDasharray="3 3"/></svg>
    {(['a','b'] as const).map(key=><button key={key} className="mask-handle" data-point={key} style={{left:handles[key].x*100+'%',top:handles[key].y*100+'%'}}
      aria-label={key==='a'?tz('Mask start point','蒙版起点'):tz('Mask end point','蒙版终点')}
      onPointerDown={e=>{if(e.button!==0)return;beginGesture(true);drag.current={key,value:mask};e.currentTarget.setPointerCapture(e.pointerId);}}
      onPointerMove={move} onPointerUp={()=>finish()} onPointerCancel={()=>finish(true)}
      onKeyDown={e=>{
        const shift=e.shiftKey ? .05 : .01;
        const delta:Record<string,[number,number]>={ArrowLeft:[-shift,0],ArrowRight:[shift,0],ArrowUp:[0,-shift],ArrowDown:[0,shift]};
        if(!delta[e.key])return;e.preventDefault();e.stopPropagation();beginGesture();
        const [x,y]=delta[e.key]!;commit(moveMaskPoint(mask,key,{x:clamp01(handles[key].x+x),y:clamp01(handles[key].y+y)},ratio));
      }}>{key.toUpperCase()}</button>)}
  </PhotoToolSurface><label className="mask-preview"><input type="checkbox" checked={show} onChange={e=>{setShow(e.target.checked);setAlone(false);}}/>{tz('Show coverage','显示蒙版范围')}</label><button className="btn" aria-pressed={alone} onClick={()=>{setShow(true);setAlone(!alone);}}>{tz('Show Mask Alone','单独显示蒙版')}</button></>;
}

const noMasks: SceneMask[]=[];
export function SceneMasks() {
  const masks=useSession(s=>s.sidecar.params.sceneMasks??noMasks);
  const finished=useSession(s=>stageCount(s.sidecar,'finished'));
  const otherNames=useSession(s=>s.sidecar.localLayers);
  const other=useSession(s=>s.sidecar.localLayers?.filter(l=>l.stage==='scene').length ?? 0);
  const sid=useSession(s=>s.selection);
  useSession(s=>s.imageVersion);
  const original=frameImages.original;
  const nativeSize=useSession(s=>s.nativeSize);
  const sourceSize=nativeSize??original;
  const aspect=sourceSize && sourceSize.width/sourceSize.height;
  const [source,setSource]=useState(''),[selected,setSelected]=useState('');
  const [failure,setFailure]=useState('');
  const current=masks.find(m=>m.id===selected)??masks.at(-1);
  useEffect(()=>{
    let alive=true,url:string|null=null;setSource('');setFailure('');
    if(original)void rgbaToURL(original,500).then(value=>{
      url=value;
      if(alive && url)setSource(url);
      else if(alive)setFailure(tz('Could not load the original preview.','无法读取原片缩览。'));
      else if(url)URL.revokeObjectURL(url);
    });
    return()=>{alive=false;if(url)URL.revokeObjectURL(url);};
  },[original,sid]);
  function add(kind:SceneMask['kind']){
    const m:SceneMask={id:crypto.randomUUID(),name:maskTitle(kind)+' '+(masks.length+1),kind,
      a:kind==='radial'?{x:.5,y:.5}:{x:.5,y:.28},b:kind==='radial'?{x:.76,y:.75}:{x:.5,y:.72},
      ...(kind==='radial' && aspect ? {radialAspect:aspect} : {}),
      feather:.5,opacity:1,invert:false,enabled:true,exposure:0,temperature:0,tint:0};
    setParams(p=>{const old=p.sceneMasks??[];return old.length+other>=8?p:{...p,sceneMasks:[...old,m]};});setSelected(m.id);
  }
  function patch(values:Partial<SceneMask>){
    if(current)setParams(p=>({...p,sceneMasks:(p.sceneMasks??[]).map(m=>m.id===current.id?{...m,...values}:m)}));
  }
  return <Section id="scene-masks" title={tz('Scene masks','场景蒙版')} trailing={masks.length ? masks.length+' / 8' : undefined}>
    <div className="mask-actions"><button className="btn" disabled={masks.length+other>=8} onClick={()=>add('linear')}>+ {maskTitle('linear')}</button>
      <button className="btn" disabled={masks.length+other>=8} onClick={()=>add('radial')}>+ {maskTitle('radial')}</button></div>
    {current && <>
      <div className="mask-switch"><select aria-label={tz('Scene mask layer','场景蒙版图层')} value={current.id} onChange={e=>setSelected(e.target.value)}>{masks.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</select>
        <button className="btn" disabled={masks.length+other>=8} onClick={()=>{
          const clone={...structuredClone(current),id:crypto.randomUUID(),name:duplicateName(current.name,[...masks,...(otherNames??[])].map(l=>l.name))};
          updateEdit(s=>({...s,raw:copySceneLayerRecord(s.raw,current,clone),params:{...s.params,
            sceneMasks:s.params.sceneMasks?.flatMap(m=>m.id===current.id?[m,clone]:[m])}}),tz('Duplicate Layer','复制图层'));
          setSelected(clone.id);
        }}>{tz('Duplicate Layer','复制图层')}</button>
        <button className="btn" onClick={()=>setParams(p=>({...p,sceneMasks:(p.sceneMasks??[]).filter(m=>m.id!==current.id)}))}>{tz('Remove','移除')}</button></div>
      <button className="btn" title={tz('Moving this mask resets its adjustments','移动后会重置此蒙版的调整')} disabled={finished>=8} onClick={()=>updateEdit(s=>moveMaskStage(s,current.id,'finished',aspect ?? undefined),tz('Move mask','移动蒙版'))}>
        {tz('Move to finished','移至成片')}</button>
      <label className="mask-name">{tz('Name','名称')}<input key={current.id} aria-label={tz('Layer name','图层名称')} defaultValue={current.name}
        onBlur={e=>{const v=e.target.value.trim();if(v)patch({name:v});else e.target.value=current.name;}} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur();}}/></label>
      {source && aspect ? <ShapeEditor key={current.id} source={source} ratio={aspect} mask={current} commit={patch}/> :
        <p className="caption">{failure||tz('Loading original preview…','正在读取原片缩览…')}</p>}
      <ToggleRow label={tz('Enable layer','启用图层')} on={current.enabled} onChange={enabled=>patch({enabled})}/>
      <ToggleRow label={tz('Invert mask','反相蒙版')} on={current.invert} onChange={invert=>patch({invert})}/>
      <ScrubSlider label={tz('Opacity','不透明度')} value={unit(current.opacity)*100} range={[0,100]} zero={100} snap={1} format={v=>Math.round(v)+' %'} onChange={v=>patch({opacity:v/100})}/>
      {current.kind==='radial' && <ScrubSlider label={tz('Feather','羽化')} value={unit(current.feather)*100} range={[0,100]} zero={50} snap={1} format={v=>Math.round(v)+' %'} onChange={v=>patch({feather:v/100})}/>}
      {current.kind==='radial' && <ScrubSlider label={tz('Rotation','旋转')} value={current.angle??0} range={[-180,180]} snap={1} format={v=>Math.round(v)+'°'} onChange={angle=>patch({angle})}/>}
      <ScrubSlider label={tz('Exposure','曝光')} value={current.exposure} range={[-4,4]} snap={.05} format={v=>signed(2)(v)+' EV'} onChange={exposure=>patch({exposure})} testId="mask-exposure"/>
      <ScrubSlider label={tz('Temperature','色温')} value={current.temperature} range={[-100,100]} snap={1} format={signed(0)} onChange={temperature=>patch({temperature})}/>
      <ScrubSlider label={tz('Tint','色调')} value={current.tint} range={[-100,100]} snap={1} format={signed(0)} onChange={tint=>patch({tint})}/>
    </>}
  </Section>;
}
