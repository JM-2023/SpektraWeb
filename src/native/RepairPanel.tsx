import { PhotoToolSurface } from '../canvas/PhotoToolSurface';
import {useState,useEffect,useRef} from 'react';
import {frameImages,rgbaToURL} from '../state/frames';
import {updateEdit,useSession,sessionStore} from '../state/session';
import {ScrubSlider,Section,ToggleRow} from '../controls/controls';
import {tz} from '../i18n';
import {packedStroke} from './localLayers';
import {repairHit,repairWire,retainedPatches,scratchPoints,type RepairLayer} from './repairs';
import {host} from '../host/client';
import {sourceDecodeWire,isRawPath} from '@shared/whiteBalance';
import type {Point} from '@shared/geometry';

export function RepairPanel(){
  const edit=useSession(s=>s.sidecar), original=useSession(s=>{void s.imageVersion;return frameImages.original;});
  const [url,setURL]=useState(''),[id,select]=useState(''),[mode,setMode]=useState<'spot'|'line'>('spot');
  const [radii,setRadii]=useState({spot:.4,line:.15});
  const [selectedFix,setSelectedFix]=useState<string>();
  const [placing,setPlacing]=useState(false);
  const radius=radii[mode];
  const native=useSession(s=>s.nativeSize), source=native ?? original;
  const longEdge=source ? Math.max(source.width,source.height) : 1;
  const [outlines,setOutlines]=useState(true), [trailView,setTrailView]=useState<Point[]>([]);
  const [minimum,maximum]=mode==='spot' ? [.1,3] as const : [.04,1] as const;
  const [patchPoint,setPatchPoint]=useState<Point|null>(null), [choosing,setChoosing]=useState(false);
  const points=useRef<Point[]|null>(null);
  const path=useSession(s=>s.selection), sid=useSession(s=>s.engineSession), available=useSession(s=>s.hello?.methods?.includes('find_repairs'));
  const [sensitivity,setSensitivity]=useState({spot:50,line:50}),[finding,setFinding]=useState(false),[message,setMessage]=useState('');
  useEffect(()=>{setMessage('');setPatchPoint(null);setChoosing(false);setSelectedFix(undefined);},[path]);

  useEffect(()=>{
    let live=true,url:string|null=null;setURL('');
    if(original)void rgbaToURL(original,1600).then(v=>{url=v;if(live)setURL(v??'');else if(v)URL.revokeObjectURL(v);});
    return()=>{live=false;if(url)URL.revokeObjectURL(url);};
  },[original]);
  const layers=edit.repairs ?? [],layer=layers.find(l=>l.id===id) ?? layers.at(-1);
  if(edit.decode.exposurePair)return null;
  function add(){
    const l:RepairLayer={version:1,id:crypto.randomUUID(),name:tz('Repair','修复')+' '+(layers.length+1),on:true,
      madeOn:{lensCorrection:edit.decode.lensCorrection},spots:[],lines:[]};
    updateEdit(e=>({...e,repairs:[...(e.repairs ?? []),l]}),tz('Add repair layer','添加修复图层'));select(l.id);
  }
  function patch(v:Partial<RepairLayer>){if(layer)updateEdit(e=>({...e,repairs:e.repairs?.map(l=>l.id===layer.id ? {...l,...v}:l)}),tz('Repair','修复'));}
  async function find(){
    if(!layer||!path||!sid||finding)return;
    const kind=mode==='spot'?'dust':'scratches',level=sensitivity[mode];
    const decode=sourceDecodeWire(edit.decode,isRawPath(path));
    const keep={...layer,on:true,spots:layer.spots.filter(r=>mode!=='spot'||!r.found),lines:layer.lines.filter(r=>mode!=='line'||!r.found)};
    setFinding(true);setMessage('');
    try {
      const {result}=await host().transport.request('find_repairs',{session:sid,kind,sensitivity:level,decode,occupied:repairWire([keep])},{timeoutMs:600_000});
      const now=sessionStore.getState();
      if(now.selection!==path || now.engineSession!==sid || JSON.stringify(sourceDecodeWire(now.sidecar.decode,isRawPath(path)))!==JSON.stringify(decode))return;
      if(!now.sidecar.repairs?.some(l=>l.id===layer.id))return;
      const items=result.items as {radius:number;points:Point[];shift?:{dx:number;dy:number}}[];
      const stamp={sensitivity:level,found:items.length,capped:Number(result.capped)>0,finder:1};
      const withShift=retainedPatches(keep,result.patches);
      const fixes=items.map(r=>({...r,id:crypto.randomUUID(),found:true}));
      updateEdit(e=>({...e,repairs:e.repairs?.map(l=>l.id!==layer.id?l:mode==='spot'?
        {...l,dust:stamp,lines:l.lines.map(withShift),spots:[...l.spots.filter(r=>!r.found).map(withShift),...fixes.map(({points,...r})=>({...r,centre:points[0]!}))]}:
        {...l,scratches:stamp,spots:l.spots.map(withShift),lines:[...l.lines.filter(r=>!r.found).map(withShift),...fixes.map(({points,...r})=>({...r,points:packedStroke(points)}))]})}),tz('Find repairs','自动查找修复'));
      setMessage(tz('Found ','已找到 ')+items.length+(stamp.capped?tz(' (strongest candidates kept)','（已保留最明显的结果）'):''));
    }catch(e){if(sessionStore.getState().selection===path)setMessage(String(e));}finally{setFinding(false);}
  }
  function at(e:React.PointerEvent):Point{
    const b=e.currentTarget.getBoundingClientRect(),limit=(v:number)=>Math.min(1,Math.max(0,v));
    return {x:limit((e.clientX-b.left)/b.width),y:limit((e.clientY-b.top)/b.height)};
  }
  async function finish(e:React.PointerEvent<SVGSVGElement>){
    const trail=points.current;points.current=null;setTrailView([]);
    if(!layer || !trail?.length || !original || !path || !sid || placing || finding)return;
    const end=at(e),box=e.currentTarget.getBoundingClientRect(),first=trail[0]!;
    const moved=Math.hypot((end.x-first.x)*box.width,(end.y-first.y)*box.height)>4;
    if(!moved){
      const hit=repairHit(layer,end,box.width,box.height);setSelectedFix(hit);
      if(hit || mode!=='spot')return;
    }else if(mode!=='line')return;
    if(layer.spots.length+layer.lines.length>=1000)return;
    const centre=moved ? first : end,long=Math.max(original.width,original.height);
    const vertices=mode==='spot' ? [centre] : scratchPoints([...trail,end]);
    const length=radius/100;
    let shift=patchPoint ? {dx:(patchPoint.x-centre.x)*original.width/long,dy:(patchPoint.y-centre.y)*original.height/long} : undefined;
    const decode=sourceDecodeWire(edit.decode,isRawPath(path));
    let patches:unknown;
    if(!shift && available){
      setPlacing(true);
      try{
        const reply=await host().transport.request('find_repairs',{
          session:sid,kind:mode==='spot'?'dust':'scratches',decode,occupied:repairWire([{...layer,on:true}]),
          stroke:{points:vertices,radius:length},
        },{timeoutMs:600_000});
        if(reply.result.placed===true && Array.isArray(reply.result.items)){
          shift=reply.result.items[0]?.shift;patches=reply.result.patches;
        }
      }catch(error){if(sessionStore.getState().selection===path)setMessage(String(error));}
      finally{setPlacing(false);}
    }
    const now=sessionStore.getState();
    if(now.selection!==path || now.engineSession!==sid || JSON.stringify(sourceDecodeWire(now.sidecar.decode,isRawPath(path)))!==JSON.stringify(decode))return;
    const withShift=retainedPatches(layer,patches);
    const fix={id:crypto.randomUUID(),radius:length,shift};
    updateEdit(s=>({...s,repairs:s.repairs?.map(l=>l.id!==layer.id || l.spots.length+l.lines.length>=1000 ? l : mode==='spot'
      ? {...l,spots:[...l.spots.map(withShift),{...fix,centre}],lines:l.lines.map(withShift)} :
        {...l,spots:l.spots.map(withShift),lines:[...l.lines.map(withShift),{...fix,points:packedStroke(vertices)}]})}),tz('Repair','修复'));
    setSelectedFix(fix.id);
  }
  const canDelete=!!layer && [...layer.spots,...layer.lines].some(f=>f.id===selectedFix);
  function deleteFix(){
    if(!layer || !canDelete)return;
    patch({spots:layer.spots.filter(f=>f.id!==selectedFix),lines:layer.lines.filter(f=>f.id!==selectedFix)});
    setSelectedFix(undefined);
  }
  return <Section id="repair" title={tz('Dust and scratch repair','除尘与划痕修复')}>
    <button className="btn" onClick={add}>{tz('Add repair layer','添加修复图层')}</button>
    {layer && <><div className="row"><select value={layer.id} aria-label={tz('Repair layer','修复图层')} onChange={e=>select(e.target.value)}>
      {layers.map(l=><option key={l.id} value={l.id}>{l.name}</option>)}</select>
      <button className="btn" onClick={()=>updateEdit(e=>({...e,repairs:e.repairs?.filter(l=>l.id!==layer.id)}),tz('Remove repair layer','删除修复图层'))}>{tz('Remove','移除')}</button></div>
      <ToggleRow label={tz('Enable layer','启用图层')} on={layer.on!==false} onChange={on=>patch({on})}/>
      <div className="row"><select aria-label={tz('Repair tool','修复工具')} value={mode} onChange={e=>setMode(e.target.value as typeof mode)}>
        <option value="spot">{tz('Dust spot','尘点')}</option><option value="line">{tz('Scratch','划痕')}</option></select>
        <button className="btn" onClick={()=>setChoosing(!choosing)}>{choosing?tz('Tap source','请点选来源'):tz('Pick source patch','选取取样点')}</button>
        {patchPoint && <button className="btn" onClick={()=>setPatchPoint(null)}>{tz('Clear source','清除取样点')}</button>}</div>
      {available && <><ScrubSlider label={tz('Find sensitivity','查找灵敏度')} range={[0,100]} value={sensitivity[mode]}
        onChange={v=>setSensitivity(p=>({...p,[mode]:Math.round(v)}))}/>
        <button className="btn" disabled={!sid||finding||placing} onClick={()=>void find()}>{finding?tz('Finding…','正在查找…'):mode==='spot'?tz('Find dust','自动查找尘点'):tz('Find scratches','自动查找划痕')}</button>
        {message && <span role="status">{message}</span>}</>}
      <ScrubSlider label={tz('Size','大小')} range={[Math.log(minimum),Math.log(maximum)]} zero={Math.log(mode==='spot'?.4:.15)}
        value={Math.log(radius)} snap={.01} format={v=>Math.round(Math.exp(v)*longEdge/100)+' px'}
        parse={text=>{const px=parseFloat(text);return Number.isFinite(px) ? Math.log(Math.max(minimum,px*100/longEdge)) : null;}}
        onChange={v=>setRadii(old=>({...old,[mode]:Math.exp(v)}))}/>
      <ToggleRow label={tz('Show outlines','显示轮廓')} on={outlines} onChange={setOutlines}/>
      <button className="btn" disabled={!canDelete} onClick={deleteFix}>{tz('Delete repair','删除修复')}</button>
      {url && original && <PhotoToolSurface aspect={original.width/original.height}>
        <img src={url} alt={tz('Repair source photograph','修复原片')} draggable={false}/>
        <svg viewBox={'0 0 '+original.width+' '+original.height} tabIndex={0} onKeyDown={e=>{if(canDelete && (e.key==='Delete'||e.key==='Backspace')){e.preventDefault();e.stopPropagation();deleteFix();}}}
          style={{pointerEvents:'auto',touchAction:'none',cursor:placing?'wait':'crosshair'}}
          onPointerDown={e=>{if(e.button!==0||placing||finding)return;e.currentTarget.focus();const p=at(e);if(choosing){setPatchPoint(p);setChoosing(false);return;}
            points.current=[p];e.currentTarget.setPointerCapture(e.pointerId);}}
          onPointerMove={e=>{
            if(!points.current || mode!=='line')return;
            const p=at(e),b=e.currentTarget.getBoundingClientRect(),last=points.current.at(-1)!;
            if(Math.hypot((p.x-last.x)*b.width,(p.y-last.y)*b.height)>=4){points.current.push(p);setTrailView([...points.current]);}
          }} onPointerUp={e=>void finish(e)} onPointerCancel={()=>{points.current=null;setTrailView([]);}}>
          {outlines && repairWire([{...layer,on:true}])?.map((r,i)=>{
            const spot=layer.spots[i],fix=spot ?? layer.lines[i-layer.spots.length];
            const stroke=selectedFix===fix?.id ? 'var(--accent)' : '#fff';
            const size=Math.max(original.width,original.height)*r.radius;
            return spot ? <circle key={fix?.id} cx={spot.centre.x*original.width} cy={spot.centre.y*original.height}
              r={size} fill="none" stroke={stroke} strokeWidth={1.8} vectorEffect="non-scaling-stroke"/> :
              <polyline key={fix?.id} points={r.points.map(p=>p.x*original.width+','+p.y*original.height).join(' ')}
                fill="none" stroke={stroke} strokeOpacity=".65" strokeLinecap="round" strokeLinejoin="round" strokeWidth={2*size}/>;
          })}
          {trailView.length>1 && <polyline points={trailView.map(p=>p.x*original.width+','+p.y*original.height).join(' ')}
            fill="none" stroke="var(--accent)" strokeWidth={2} vectorEffect="non-scaling-stroke"/>}
        </svg></PhotoToolSurface>}
    </>}
  </Section>;
}
