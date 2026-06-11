import {moveMaskStage,stageCount} from '@shared/sidecarLayers';
import {maskView,unit,duplicateName} from './maskDisplay';
import { PhotoToolSurface } from '../canvas/PhotoToolSurface';
import {useEffect,useRef,useState} from 'react';
import {Section,ScrubSlider,ToggleRow} from '../controls/controls';
import {tz} from '../i18n';
import {frameImages,rgbaToURL} from '../state/frames';
import {updateEdit,useSession} from '../state/session';
import type {Point} from '@shared/geometry';
import {bakeLocal,controls,packedStroke,type LocalLayer,type MaskPart,type LocalControl} from './localLayers';

const labels:Record<LocalControl,[string,string]> = {
  exposure:['Exposure','曝光'],contrast:['Contrast','对比度'],brightness:['Brightness','亮度'],highlights:['Highlights','高光'],
  shadows:['Shadows','阴影'],blackPoint:['Black point','黑场'],whitePoint:['White point','白场'],saturation:['Saturation','饱和度'],
  vibrance:['Vibrance','自然饱和度'],temperature:['Temperature','色温'],tint:['Tint','色调'],
};
const names={brush:['Brush','画笔'],linear:['Linear','线性渐变'],radial:['Radial','径向渐变'],found:['Detected mask','识别蒙版']} as const;
function makePart(kind:'brush'|'linear'|'radial'):MaskPart {
  return {id:crypto.randomUUID(),kind,join:'add',on:true,...(kind==='brush' ? {brush:{strokes:[]}} :
    kind==='linear' ? {linear:{a:{x:.5,y:.25},b:{x:.5,y:.75}}} :
    {radial:{centre:{x:.5,y:.5},rx:.25,ry:.2,angle:0,feather:.5}})};
}
const clamp01=(v:number)=>Math.max(0,Math.min(1,v));
export function LocalLayersPanel({stage}:{stage:LocalLayer['stage']}) {
  const edit=useSession(s=>s.sidecar),native=useSession(s=>s.nativeSize);
  useSession(s=>s.imageVersion);
  const original=frameImages.original;
  const [image,setImage]=useState(''),[selected,select]=useState(''),[partId,selectPart]=useState('');
  const [radius,setRadius]=useState(.01),[hardness,setHardness]=useState(.5),[flow,setFlow]=useState(1),[erase,setErase]=useState(false);
  const [control,setControl]=useState<LocalControl>('exposure'),[error,setError]=useState('');
  const [alone,setAlone]=useState(false);
  const overlay=useRef<HTMLCanvasElement>(null),drag=useRef<Point[]|null>(null);
  const layers=(edit.localLayers ?? []).filter(l=>l.stage===stage), layer=layers.find(l=>l.id===selected) ?? layers.at(-1);
  const part=layer?.parts.find(p=>p.id===partId) ?? layer?.parts.at(-1);
  const count=stageCount(edit,stage), destination=stage==='scene' ? 'finished' : 'scene';
  const aspect=native ? native.width/native.height : 1;
  const longEdge=native ? Math.max(native.width,native.height) : 1;
  const diameter=(r:number)=>Math.max(1,Math.round(2*r*longEdge));
  useEffect(()=>{
    let live=true, url:string|null=null;
    setImage('');
    if(original)void rgbaToURL(original,1600).then(result=>{url=result;if(live)setImage(url ?? '');else if(url)URL.revokeObjectURL(url);});
    return ()=>{live=false;if(url)URL.revokeObjectURL(url);};
  },[original]);
  useEffect(()=>{
    let live=true;
    const canvas=overlay.current;
    if(!layer || !canvas)return;
    const size={width:Math.max(1,Math.round(Math.min(1,aspect)*320)),height:Math.max(1,Math.round(Math.min(1,1/aspect)*320))};
    setError('');
    void bakeLocal(layer,size,aspect).then(plane=>{
      if(!live)return;
      canvas.width=size.width;canvas.height=size.height;
      const ctx=canvas.getContext('2d');if(!ctx)return;
      const pixels=ctx.createImageData(size.width,size.height);
      maskView(plane,alone,pixels.data);
      ctx.putImageData(pixels,0,0);
    }).catch(e=>{if(live)setError(String(e));});
    return ()=>{live=false;};
  },[layer,aspect,image,alone]);
  function patch(change:Partial<LocalLayer>){
    if(layer)updateEdit(s=>({...s,localLayers:s.localLayers?.map(l=>l.id===layer.id ? {...l,...change} : l)}),tz('Edit mask','编辑蒙版'));
  }
  function partEdit(next:MaskPart){if(layer)patch({parts:layer.parts.map(p=>p.id===next.id ? next : p)});}
  function addLayer(){
    const p=makePart('brush'),l:LocalLayer={id:crypto.randomUUID(),name:tz('Mask','蒙版')+' '+(count+1),stage,webComposite:true,
      parts:[p],on:true,opacity:1,madeOn:{lensCorrection:edit.decode.lensCorrection},[stage]:{exposure:0}};
    updateEdit(s=>({...s,localLayers:[...(s.localLayers ?? []),l]}),tz('Add mask layer','添加蒙版图层'));select(l.id);selectPart(p.id);
  }
  function point(e:React.PointerEvent<HTMLCanvasElement>):Point{
    const b=e.currentTarget.getBoundingClientRect();
    return {x:clamp01((e.clientX-b.left)/b.width),y:clamp01((e.clientY-b.top)/b.height)};
  }
  function finish(e:React.PointerEvent<HTMLCanvasElement>){
    const pts=drag.current;drag.current=null;
    if(!pts || !part)return;
    const end=point(e), start=pts[0]!;pts.push(end);
    if(part.kind==='brush')partEdit({...part,brush:{strokes:[...(part.brush?.strokes ?? []),{radius,hardness,flow,erase,points:packedStroke(pts)}]}});
    if(part.kind==='linear')partEdit({...part,linear:{a:start,b:end}});
    if(part.kind==='radial')partEdit({...part,radial:{centre:start,rx:Math.abs(end.x-start.x)*Math.min(1,aspect),
      ry:Math.abs(end.y-start.y)*Math.min(1,1/aspect),angle:part.radial?.angle ?? 0,feather:part.radial?.feather ?? .5}});
  }
  return <Section id={'local-'+stage} title={stage==='scene' ? tz('Brush and composite masks','画笔与复合蒙版') : tz('Finished masks','成片蒙版')}>
    <button className="btn" disabled={count>=8} onClick={addLayer}>{tz('Add mask layer','添加蒙版图层')}</button>
    {layer && <>
      <div className="row"><select aria-label={tz('Layer','图层')} value={layer.id} onChange={e=>select(e.target.value)}>
        {layers.map(l=><option key={l.id} value={l.id}>{l.name}</option>)}</select>
        <button className="btn" onClick={()=>updateEdit(s=>({...s,localLayers:s.localLayers?.filter(l=>l.id!==layer.id)}),tz('Remove layer','删除图层'))}>{tz('Remove layer','删除图层')}</button></div>
      <label className="mask-name">{tz('Name','名称')}<input key={layer.id+'-'+layer.name} aria-label={tz('Layer name','图层名称')} defaultValue={layer.name}
        onBlur={e=>{const name=e.target.value.trim();if(name && name!==layer.name)patch({name});else e.target.value=layer.name ?? '';}}
        onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur();}}/></label>
      <button className="btn" title={tz('Moving this mask resets its adjustments','移动后会重置此蒙版的调整')} disabled={stageCount(edit,destination)>=8} onClick={()=>updateEdit(s=>moveMaskStage(s,layer.id,destination,aspect),tz('Move mask','移动蒙版'))}>
        {destination==='scene'?tz('Move to scene','移至场景'):tz('Move to finished','移至成片')}</button>
      <ToggleRow label={tz('Enable layer','启用图层')} on={layer.on!==false} onChange={on=>patch({on})}/>
      <ToggleRow label={tz('Invert mask','反相蒙版')} on={!!layer.invert} onChange={invert=>patch({invert})}/>
      <button className="btn" disabled={count>=8} onClick={()=>{
        const copy=structuredClone(layer);copy.id=crypto.randomUUID();
        copy.name=duplicateName(layer.name??tz('Mask','蒙版'),[...(edit.localLayers??[]),...(edit.params.sceneMasks??[])].map(l=>l.name));
        copy.parts=copy.parts.map(p=>({...p,id:crypto.randomUUID()}));
        updateEdit(s=>({...s,localLayers:s.localLayers?.flatMap(l=>l.id===layer.id?[l,copy]:[l])}),tz('Duplicate Layer','复制图层'));
        select(copy.id);selectPart(copy.parts.at(-1)?.id??'');
      }}>{tz('Duplicate Layer','复制图层')}</button>
      <button className="btn" aria-pressed={alone} onClick={()=>setAlone(!alone)}>{tz('Show Mask Alone','单独显示蒙版')}</button>
      <ScrubSlider label={tz('Opacity','不透明度')} range={[0,100]} value={unit(layer.opacity ?? 1)*100} onChange={v=>patch({opacity:v/100})}/>
      <ScrubSlider label={tz('Mask feather','蒙版羽化')} range={[0,50]} step={1} value={(layer.feather ?? 0)*1000} onChange={v=>patch({feather:v/1000})}/>
      <div className="row">{(['linear','radial','brush'] as const).map(k=><button key={k} className="btn" onClick={()=>{
        const p=makePart(k);patch({parts:[...layer.parts,p]});selectPart(p.id);
      }}>+ {tz(names[k][0],names[k][1])}</button>)}</div>
      {part && <><div className="row"><select aria-label={tz('Mask part','蒙版组成部分')} value={part.id} onChange={e=>selectPart(e.target.value)}>
        {layer.parts.map((p,i)=><option key={p.id} value={p.id}>{i+1} · {tz(names[p.kind][0],names[p.kind][1])}</option>)}</select>
        <select aria-label={tz('Combine masks','组合方式')} value={part.join ?? 'add'} onChange={e=>partEdit({...part,join:e.target.value as MaskPart['join']})}>
          <option value="add">{tz('Add','相加')}</option><option value="subtract">{tz('Subtract','减去')}</option><option value="intersect">{tz('Intersect','相交')}</option></select>
        <button className="btn" onClick={()=>patch({parts:layer.parts.filter(p=>p.id!==part.id)})}>{tz('Remove part','移除')}</button></div>
      {image && <PhotoToolSurface aspect={aspect} showOnCanvas={alone}>
        <img src={image} alt={tz('Original','原图')} draggable={false}/><canvas ref={overlay} style={{pointerEvents:'auto',touchAction:'none',cursor:'crosshair'}}
          onPointerDown={e=>{if(e.button!==0 || part.kind==='found')return;drag.current=[point(e)];e.currentTarget.setPointerCapture(e.pointerId);}}
          onPointerMove={e=>{if(drag.current)drag.current.push(point(e));}} onPointerUp={finish} onPointerCancel={()=>{drag.current=null;}}/>
      </PhotoToolSurface>}
      {part.radial && <ScrubSlider label={tz('Radial feather','径向羽化')} range={[0,100]} step={1} value={unit(part.radial.feather ?? .5)*100}
        onChange={v=>partEdit({...part,radial:{...part.radial!,feather:v/100}})}/>}
      {part.kind==='brush' && <>
        <ToggleRow label={tz('Erase','擦除')} on={erase} onChange={setErase}/>
        <ScrubSlider label={tz('Size','大小')} range={[1,Math.max(2,diameter(.25))]} step={1} zero={diameter(.01)}
          format={v=>String(Math.round(v))} value={diameter(radius)} onChange={px=>setRadius(Math.max(.0005,Math.min(.25,px/(2*longEdge))))}/>
        <ScrubSlider label={tz('Hardness','硬度')} range={[0,100]} step={1} zero={50} value={hardness*100} onChange={v=>setHardness(v/100)}/>
        <ScrubSlider label={tz('Flow','流量')} range={[0,100]} step={1} zero={100} value={flow*100} onChange={v=>setFlow(v/100)}/>
      </>}</>}
      <select aria-label={tz('Local adjustment','局部调整')} value={control} onChange={e=>setControl(e.target.value as LocalControl)}>
        {(stage==='scene' ? (['exposure','temperature','tint'] as const) : controls).map(k=><option key={k} value={k}>{tz(...labels[k])}</option>)}
      </select><ScrubSlider label={tz(...labels[control])} range={control==='exposure' ? (stage==='scene' ? [-4,4] : [-3,3]) : ['contrast','brightness','blackPoint','whitePoint'].includes(control) ? [-50,50] : [-100,100]} value={layer[stage]?.[control] ?? 0}
        onChange={v=>patch({[stage]:{...layer[stage],[control]:v}})}/>
      {error && <p role="alert">{error}</p>}
    </>}
  </Section>;
}
