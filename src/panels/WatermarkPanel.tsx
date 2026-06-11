import {useEffect,useRef,useState} from 'react';
import {PillMenu,Section,ScrubSlider,ToggleRow} from '../controls/controls';
import {tz} from '../i18n';
import {deleteMark,markList,onMarksChanged,renameMark,saveMark,type MarkInfo} from '../native/watermarkLibrary';
import type {WatermarkPlacement} from '../native/watermarks';
import {currentWatermarkCanvases,switchMarkStage} from '../native/watermarkGeometry';
import {developedSize,sessionStore,setTool,updateEdit,useSession} from '../state/session';
import {outputSize} from '@shared/geometry';
import {leaveWatermarks,pickWatermark,useWatermarkSelection} from '../state/watermarkSelection';
import {useSettings} from '../state/settings';

export function WatermarkPanel() {
  const marks=useSession(s=>s.sidecar.watermarks), pair=useSession(s=>!!s.sidecar.decode.exposurePair);
  const [library,setLibrary]=useState<MarkInfo[]>([]), [asset,setAsset]=useState('');
  const path=useSession(s=>s.selection), pick=useWatermarkSelection();
  const collapsed=useSettings(s=>s.rightCollapsed||s.collapsedSections.watermarks);
  const selected=pick.path===path ? pick.id : null;
  const editing=pick.path===path && pick.editing;
  const setSelected=(id:string)=>{if(path){setTool('select');pickWatermark(path,id);}};
  useEffect(()=>()=>leaveWatermarks(path),[path]);
  useEffect(()=>{if(collapsed || pair || !marks?.length)leaveWatermarks(path);},[collapsed,pair,path,marks?.length]);
  const [error,setError]=useState(''), file=useRef<HTMLInputElement>(null);
  useEffect(()=>{
    let alive=true;
    const refresh=()=>void markList().then(rows=>{if(alive)setLibrary(rows);}).catch(e=>{if(alive)setError(String(e));});
    refresh();const unsub=onMarksChanged(refresh);return()=>{alive=false;unsub();};
  },[]);
  const list=marks??[], p=list.find(m=>m.id===selected)??list.at(-1), fileInfo=library.find(m=>m.id===asset)??library[0];
  const info=p && library.find(i=>i.id===p.mark.toLowerCase());
  function set(next:WatermarkPlacement[]) {updateEdit(e=>({...e,watermarks:next}),tz('Watermark','水印'));}
  function change(fields:Partial<WatermarkPlacement>){if(p)set(list.map(v=>v.id===p.id?{...v,...fields}:v));}
  const stageRequest=useRef(0);
  async function switchStage(stage:WatermarkPlacement['stage']) {
    const stamp=++stageRequest.current;
    if (!p || p.stage===stage) return;
    const s=sessionStore.getState(), edit=s.sidecar;
    const canvas=edit.filmOff ? null : await currentWatermarkCanvases(s);
    const live=sessionStore.getState();
    if (stamp!==stageRequest.current || live.selection!==s.selection || live.sidecar!==edit) return;
    change(switchMarkStage(p,stage,canvas,info ? info.w/info.h : 1));
  }
  function move(step:number) {
    if(!p)return;
    const next=[...list], index=list.indexOf(p), to=index+step;
    if(to<0 || to>=list.length)return;
    [next[index],next[to]]=[next[to]!,next[index]!];set(next);
  }
  function add() {
    if(!fileInfo || list.length>=4)return;
    const s=sessionStore.getState(), page=developedSize(s)??{width:1,height:1};
    const size=outputSize(s.sidecar.printCrop,page), short=Math.min(size.width,size.height), id=crypto.randomUUID();
    set([...list,{id,mark:fileInfo.id,stage:'full',anchor:'br',size:.3,dx:size.width/2/short,dy:size.height/2/short,rotation:0,opacity:1}]);
    setSelected(id);
  }
  return <Section id="watermarks" title={tz('Watermarks','水印')}>
    <input ref={file} hidden type="file" accept="image/png" multiple onChange={async e=>{
      const files=Array.from(e.target.files??[]);e.target.value='';setError('');
      try{for(const f of files)setAsset((await saveMark(f)).id);}catch(err){setError(String(err));}
    }}/>
    <div className="row"><button className="btn" onClick={()=>file.current?.click()}>{tz('Import PNG…','导入 PNG…')}</button>
      {fileInfo && <PillMenu value={fileInfo.id} options={library.map(i=>({value:i.id,label:i.name}))} onChange={setAsset}/>}</div>
    {fileInfo && <div className="row">
      <button className="btn" disabled={pair || list.length>=4} onClick={add}>{tz('Place watermark','添加水印')}</button>
      <button className="btn" onClick={()=>{const name=window.prompt(tz('Rename watermark','重命名水印素材'),fileInfo.name)?.trim();if(name)void renameMark(fileInfo,name).catch(e=>setError(String(e)));}}>{tz('Rename','改名')}</button>
      <button className="btn" onClick={()=>{if(window.confirm(tz('Delete this PNG from the watermark library? Photos using it will stop showing it.','从水印库中删除此 PNG 吗？使用它的照片将停止显示该水印。'))) void deleteMark(fileInfo.id).catch(e=>setError(String(e)));}}>{tz('Delete PNG','删除素材')}</button>
    </div>}
    {pair && <p>{tz('Watermarks are available on single photographs.','可在单张照片上添加水印。')}</p>}
    {p && !pair && <>
      <PillMenu value={p.id} label={tz('Placement','水印图层')} options={[...list].reverse().map(v=>({value:v.id,label:library.find(i=>i.id===v.mark.toLowerCase())?.name??tz('Missing PNG','缺少 PNG')}))} onChange={setSelected}/>
      <button className="btn" aria-pressed={editing} disabled={!editing&&(!info||p.on===false||p.opacity<=0)}
        onClick={()=>editing?leaveWatermarks(path):setSelected(p.id)}>{editing?tz('Finish positioning','结束定位'):tz('Position on canvas','在画布上定位')}</button>
      <ToggleRow label={tz('Visible','显示水印')} on={p.on!==false} onChange={v=>change({on:v})}/>
      <PillMenu label={tz('Stage','阶段')} value={p.stage} options={[{value:'full',label:tz('Finished','成片')},{value:'base',label:tz('Base','底片')}]} onChange={stage=>void switchStage(stage)}/>
      <PillMenu label={tz('Anchor','锚点')} value={p.anchor} options={(['tl','tr','bl','br'] as const).map((a,i)=>({value:a,label:[tz('Top left','左上'),tz('Top right','右上'),tz('Bottom left','左下'),tz('Bottom right','右下')][i]!}))} onChange={anchor=>change({anchor})}/>
      <ScrubSlider label={tz('Horizontal inset','水平距离')} value={p.dx} range={[0,Math.max(3,p.dx)]} snap={.01} onChange={dx=>change({dx})}/>
      <ScrubSlider label={tz('Vertical inset','垂直距离')} value={p.dy} range={[0,Math.max(3,p.dy)]} snap={.01} onChange={dy=>change({dy})}/>
      <ScrubSlider label={tz('Width','宽度')} value={p.size} range={[.02,Math.max(2,p.size)]} snap={.01} onChange={size=>change({size})}/>
      <ScrubSlider label={tz('Rotation','旋转')} value={p.rotation*180/Math.PI} range={[-180,180]} snap={1} onChange={v=>change({rotation:v*Math.PI/180})}/>
      <ScrubSlider label={tz('Opacity','不透明度')} value={p.opacity} range={[0,1]} snap={.01} onChange={opacity=>change({opacity})}/>
      <div className="row"><label><input type="checkbox" checked={!!p.fill} onChange={e=>change({fill:e.target.checked?'#FFFFFF':undefined})}/>{tz('Solid fill','纯色填充')}</label>
        {p.fill && <input type="color" value={p.fill} aria-label={tz('Fill colour','填充颜色')} onChange={e=>change({fill:e.target.value.toUpperCase()})}/>}</div>
      <div className="row"><button className="btn" disabled={p===list.at(-1)} onClick={()=>move(1)}>{tz('Raise','上移')}</button>
        <button className="btn" disabled={p===list[0]} onClick={()=>move(-1)}>{tz('Lower','下移')}</button>
        <button className="btn" onClick={()=>set(list.filter(v=>v.id!==p.id))}>{tz('Remove placement','移除水印')}</button></div>
      {!info && <p role="status">{tz('Import this watermark’s original library PNG to restore it.','导入原水印库的 PNG 以恢复此图层。')}</p>}
    </>}{error&&<p role="alert">{error}</p>}
  </Section>;
}
