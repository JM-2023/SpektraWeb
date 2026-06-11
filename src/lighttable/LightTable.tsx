import { useEffect, useRef, useState } from 'react';
import * as ContextMenu from '@radix-ui/react-context-menu';
import { tz } from '../i18n';
import { openPaths, useSession } from '../state/session';
import { library } from '../platform/library';
import { selectRoll } from '../platform/browser';
import { isEditable } from '../windows/keys';
import type { FileEntry } from '../platform';
import {ShareFilesAction} from '../platform/ShareFilesAction';
import { exportSheet } from './sheet';
import { baseName } from '../platform';
import { WorkIcon } from '../windows/WorkbenchIcons';
import { arrange, dimensions, extent, freshTable, keptOn, paperSizes, place, settle, tidy, type Film, type Paper, type Table } from './model';
import { discardRemovedPrints, readFilm, readTable, saveTable } from './store';
import { filmDates, tablePrint, tablePrintSignature } from './print';
import './lighttable.css';

import { rulers } from './sheet';
function drawScale(canvas:HTMLCanvasElement,w:number,h:number) {
  const scale=Math.max(2,Math.min(8,(canvas.clientWidth||800)/w*(window.devicePixelRatio||1)));
  canvas.width=Math.round(w*scale);canvas.height=Math.round(h*scale);
  const ctx=canvas.getContext('2d');if(ctx){ctx.scale(canvas.width/w,canvas.height/h);rulers(ctx,w,h);}
}
export function LightTable({onDevelop}:{onDevelop:()=>void}) {
  const [table,setTable]=useState<Table>(freshTable);
  const [loaded,setLoaded]=useState(false), [busy,setBusy]=useState(''),[error,setError]=useState('');
  const [active,setActive]=useState(''), [shortEdge,setShortEdge]=useState(2000),[format,setFormat]=useState<'png'|'jpeg'>('png');
  const [style,setStyle]=useState<import('./sheet').SheetStyle>('layout');
  const [shareFile,setShareFile]=useState<File|null>(null);
  const [choices,setChoices]=useState<FileEntry[]|null>(null), [checked,setChecked]=useState<string[]>([]);
  const [zoom,setZoom]=useState(1),[loupe,setLoupe]=useState(false),[pointer,setPointer]=useState<{x:number;y:number}|null>(null);
  const [clickTool,setClickTool]=useState(false);
  const [calibrate,setCalibrate]=useState(false);
  const [scale100,setScale100]=useState(()=>{const n=Number(localStorage.getItem('spk.lighttable.pxPer100mm'));return n>0?n:378;});
  const [physical,setPhysical]=useState(false);
  const [images,setImages]=useState<Record<string,string>>({});
  const imageUrls=useRef<Record<string,string>>({}), tableRef=useRef(table),pad=useRef<HTMLDivElement>(null),scaleCanvas=useRef<HTMLCanvasElement>(null);
  const mount=useRef(true), drag=useRef<{path:string;startX:number;startY:number;x:number;y:number}|null>(null);
  const selection=useSession(s=>s.selection), sid=useSession(s=>s.engineSession),badge=useSession(s=>s.badge);
  const {width,height}=dimensions(table);
  const [undoLayout,setUndoLayout]=useState<{layout:Table; selected:string; removed:string[]}>();
  const current=table.items.find(f=>f.path===active);
  function local(next:Table){tableRef.current=next;setTable(next);}
  async function persist(next:Table,film?:{path:string;blob:Blob},undoable=false){
    const previous=tableRef.current;
    local(next);
    try{
      await saveTable(next,film);
      if(tableRef.current===next){
        const removed=previous.items.filter(f=>!next.items.some(item=>item.path===f.path)).map(f=>f.path);
        setUndoLayout(undoable?{layout:previous,selected:active,removed}:undefined);
        setError('');
      }
      return true;
    }
    catch(e){if(tableRef.current===next)local(previous);setError(tz('Could not save the layout. ','无法保存布局。')+String(e));return false;}
  }
  useEffect(()=>{
    if(!undoLayout)return;
    const timer=window.setTimeout(()=>setUndoLayout(undefined),6000);
    return ()=>{
      window.clearTimeout(timer);
      const discarded=undoLayout.removed.filter(path=>!tableRef.current.items.some(f=>f.path===path));
      if(!discarded.length)return;
      for(const path of discarded){
        const url=imageUrls.current[path];
        if(url)URL.revokeObjectURL(url);
        delete imageUrls.current[path];
      }
      void discardRemovedPrints(discarded).catch(e=>{if(mount.current)setError(String(e));});
    };
  },[undoLayout]);
  async function undoTable(){
    if(undoLayout && await persist(undoLayout.layout))setActive(undoLayout.selected);
  }
  async function takeOff(path?:string){
    drag.current=null;
    const prior=tableRef.current;
    const items=path?prior.items.filter(f=>f.path!==path):[];
    if(!items.length){setLoupe(false);setPointer(null);}
    if(await persist({...prior,items},undefined,true))setActive('');
  }
  useEffect(()=>{setShareFile(null);},[table,format,style,shortEdge]);
  async function lay(mode:'tidy'|'random'|'scatter') {
    const previous=tableRef.current;
    try{
      const next=mode==='tidy'?tidy(previous,await filmDates(previous)):arrange(previous,mode,crypto.getRandomValues(new BigUint64Array(1))[0]!);
      if(mount.current && tableRef.current===previous)await persist(next,undefined,true);
    }catch(e){setError(String(e));}
  }
  const showImage=(path:string,blob:Blob)=>{
    const old=imageUrls.current[path];if(old)URL.revokeObjectURL(old);
    imageUrls.current[path]=URL.createObjectURL(blob);setImages({...imageUrls.current});
  };
  async function refreshPrints(start:Table,alive=()=>mount.current) {
    if(!start.items.length)return start;
    const entries=new Map((await library(true)).map(entry=>[entry.path,entry]));
    let table=start;
    for(const film of start.items){
      if(!alive())return table;
      const entry=entries.get(film.path);
      if(!entry){
        table={...table,items:table.items.filter(f=>f.path!==film.path)};
        await saveTable(table,undefined,film.path);
        if(alive())local(table);
        continue;
      }
      const signature=await tablePrintSignature(entry);
      if(film.signature===signature && (imageUrls.current[film.path] || await readFilm(film.path)))continue;
      const shot=await tablePrint(entry);
      if(!alive())return table;
      table={...table,items:table.items.map(f=>f.path===film.path?
        keptOn({...f,signature:shot.signature,captured:shot.captured,width:shot.width,height:shot.height},table):f)};
      await saveTable(table,shot);
      if(alive()){local(table);showImage(film.path,shot.blob);}
    }
    return table;
  }
  useEffect(()=>{
    mount.current=true;let alive=true;
    void readTable().then(async next=>{
      if(!alive)return;
      local(next);setActive(next.items.at(-1)?.path??'');
      await Promise.all(next.items.map(async f=>{const b=await readFilm(f.path);if(alive && b)showImage(f.path,b);}));
      await refreshPrints(next,()=>alive);
      if(alive)setLoaded(true);
    }).catch(e=>{if(alive){setError(String(e));setLoaded(true);}});
    return()=>{alive=false;mount.current=false;Object.values(imageUrls.current).forEach(URL.revokeObjectURL);imageUrls.current={};};
  },[]);
  useEffect(()=>{
    const canvas=scaleCanvas.current;if(!canvas)return;
    const update=()=>drawScale(canvas,width,height);
    update();const ro=new ResizeObserver(update);ro.observe(canvas);return()=>ro.disconnect();
  },[width,height]);
  async function add(entries?:FileEntry[]) {
    setBusy(tz('Reading full print…','正在读取全尺寸冲印结果…'));
    try {
      for(const [index,entry] of (entries??[undefined]).entries()){
      if(entries)setBusy(tz('Reading prints','正在读取冲印结果')+' '+(index+1)+' / '+entries.length);
      const t0=tableRef.current;if(t0.items.length>=99 && !t0.items.some(f=>f.path===(entry?.path??selection)))break;
      const shot=await tablePrint(entry);if(!mount.current)return;
      const t=tableRef.current, existing=t.items.find(f=>f.path===shot.path);
      const f={path:shot.path,signature:shot.signature,captured:shot.captured,width:shot.width,height:shot.height,x:existing?.x??0,y:existing?.y??0,angle:existing?.angle??0};
      const positioned=existing?keptOn(f,t):place(f,t);
      if(!await persist({...t,items:[...t.items.filter(a=>a.path!==f.path),positioned]},shot))return;
      showImage(f.path,shot.blob);setActive(f.path);
      }
    } catch(e){if(mount.current)setError(String(e));}
    finally{if(mount.current)setBusy('');}
  }
  function updateFilm(f:Film){const t=tableRef.current;return {...t,items:[...t.items.filter(a=>a.path!==f.path),keptOn(f,t)]};}
  function rotate(film:Film,angle:90|-90){
    void persist(updateFilm({...film,angle:film.angle+angle}));
  }
  function resize(next:Table){
    setLoupe(false);setPointer(null);
    void persist({...next,items:next.items.map(f=>keptOn(f,next))},undefined,next.items.length>0);
  }
  function pointerDown(e:React.PointerEvent,f:Film){
    if(!loaded||loupe||busy||e.button!==0)return;
    if(clickTool && drag.current){release();return;}
    if(!clickTool)e.currentTarget.setPointerCapture(e.pointerId);
    setActive(f.path);
    drag.current={path:f.path,startX:e.clientX,startY:e.clientY,x:f.x,y:f.y};local(updateFilm(f));
  }
  function pointerMove(e:React.PointerEvent){
    const rect=e.currentTarget.getBoundingClientRect();
    if(loupe){setPointer({x:(e.clientX-rect.left)/rect.width,y:(e.clientY-rect.top)/rect.height});return;}
    const d=drag.current;
    if(!d)return;
    const f=tableRef.current.items.find(item=>item.path===d.path);
    if(f)local(updateFilm({...f,x:d.x+(e.clientX-d.startX)*width/rect.width,y:d.y-(e.clientY-d.startY)*height/rect.height}));
  }
  function release(back=false){
    const d=drag.current;
    if(!d)return;
    drag.current=null;
    const f=tableRef.current.items.find(item=>item.path===d.path);
    if(f)void persist(back?updateFilm({...f,x:d.x,y:d.y}):tableRef.current);
  }
  function chooseTool(click:boolean){
    release();setClickTool(click);setLoupe(false);setPointer(null);
  }
  function toggleLoupe(){
    release();
    if(!loupe)setActive('');
    setPointer(loupe?null:{x:.5,y:.5});setLoupe(!loupe);
  }
  function actualSize(){
    if(localStorage.getItem('spk.lighttable.pxPer100mm'))setPhysical(!physical);
    else setCalibrate(true);
  }
  function magnify(film:Film){
    if(loupe || clickTool || !pad.current)return;
    setPhysical(false);
    if(zoom>1 || physical){setZoom(1);return;}
    const size=extent(film);
    setZoom(Math.min(8,Math.max(1,.85*Math.min(width/size.width,height/size.height))));
    requestAnimationFrame(()=>pad.current?.querySelector('.table-film.selected')?.scrollIntoView({block:'center',inline:'center'}));
  }
  async function develop(film:Film){
    if(selection!==film.path){
      const available=await library();
      if(!available.some(row=>row.path===film.path))return;
      selectRoll(available.map(row=>row.path));
      await openPaths([film.path]);
    }
    if(mount.current)onDevelop();
  }
  useEffect(()=>{
    const keyDown=(event:KeyboardEvent)=>{
      if(event.defaultPrevented || isEditable(event.target) || event.isComposing || !loaded || busy || choices ||
        document.querySelector('dialog[open], [role="dialog"], [role="menu"], .export-page'))return;
      const key=event.key.toLowerCase(),command=event.ctrlKey||event.metaKey;
      const step=event.shiftKey?10:1;
      const offsets:Record<string,[number,number]>={arrowup:[0,step],arrowdown:[0,-step],arrowleft:[-step,0],arrowright:[step,0]};
      const delta=offsets[key];
      if(command && !event.altKey && key==='z' && !event.shiftKey){if(!event.repeat)void undoTable();}
      else if((key==='r'&&!command&&!event.altKey)||(command&&event.altKey&&(key==='r'||key==='l'))){
        if(current && !event.repeat)rotate(current,event.shiftKey||key==='l'?90:-90);
      }else if(!event.altKey && ['+','=','-'].includes(key)){
        setPhysical(false);setZoom(z=>Math.min(8,Math.max(1,key==='-'?z/1.5:z*1.5)));
      }else if(command||event.altKey)return;
      else if(delta && current)void persist(updateFilm({...current,x:current.x+delta[0],y:current.y+delta[1]}));
      else if(key==='delete'||key==='backspace'){
        if(current && !event.repeat){drag.current=null;void takeOff(current.path);}
      }else if(key==='escape'){
        if(drag.current)release(true);
        else if(loupe)toggleLoupe();
        else setActive('');
      }else if(key==='enter' && current && !(event.target as HTMLElement)?.closest('button:not(.table-film)')){
        if(!event.repeat)void develop(current).catch(e=>setError(String(e)));
      }else if(key==='0'||key===','){setPhysical(false);setZoom(1);}
      else if(key==='1'||key==='.'){if(!event.repeat)actualSize();}
      else if(key==='p'||key==='l'){if(!event.repeat && table.items.length)toggleLoupe();}
      else if(key==='h'||key==='d'||key==='v'||key==='c')chooseTool(key==='v'||key==='c');
      else return;
      event.preventDefault();event.stopPropagation();
    };
    window.addEventListener('keydown',keyDown);
    return ()=>window.removeEventListener('keydown',keyDown);
  });
  return <main className="light-table-page">
    <aside className="table-controls" onPointerDown={()=>release()}><fieldset disabled={!loaded||!!busy} style={{display:"contents"}}><h1>{tz('Light table','看片台')}</h1>
      <div className="table-field"><label htmlFor="table-paper">{tz('Paper','台面')}</label><select id="table-paper" value={table.paper} disabled={!loaded||!!busy} onChange={e=>resize({...table,paper:e.target.value as Paper})}>{Object.keys(paperSizes).map(p=><option key={p}>{p}</option>)}</select></div>
      <div className="table-field"><label htmlFor="table-orientation">{tz('Orientation','方向')}</label><select id="table-orientation" value={table.portrait?'portrait':'landscape'} disabled={!loaded||!!busy} onChange={e=>resize({...table,portrait:e.target.value==='portrait'})}><option value="landscape">{tz('Landscape','横向')}</option><option value="portrait">{tz('Portrait','纵向')}</option></select></div>
      <h2>{tz('Photographs','照片')}</h2>
      {selection && <small className="table-source">{baseName(selection)}</small>}
      <button className="work-button" disabled={!sid||badge!=='full'||!!busy||!loaded||(!table.items.some(f=>f.path===selection)&&table.items.length>=99)} onClick={()=>void add()}><WorkIcon name="plus"/>{table.items.some(f=>f.path===selection)?tz('Update current print','更新当前冲印结果'):tz('Add current print','放入当前照片')}</button>
      {!sid && <button className="plain-tool" onClick={onDevelop}>{tz('Open the darkroom','打开冲洗工作台')} ↗</button>}
      <button className="btn" disabled={!!busy || !loaded} onClick={()=>void library().then(v=>{setChoices(v);setChecked([]);}).catch(e=>setError(String(e)))}>{tz('Add from library…','从图库放片…')}</button>
      {choices && <fieldset className="table-library"><legend>{tz('Choose photographs','选择照片')}</legend>
        {choices.map(f=><label key={f.path}><input type="checkbox" checked={checked.includes(f.path)} onChange={e=>setChecked(v=>e.target.checked?[...v,f.path]:v.filter(p=>p!==f.path))}/>{f.name}{f.variantIndex?' · v'+f.variantIndex:''}</label>)}
        <button className="btn" disabled={!checked.length} onClick={()=>{const entries=choices.filter(f=>checked.includes(f.path));setChoices(null);void add(entries);}}>{tz('Lay down','放入')} ({checked.length})</button><button className="btn" onClick={()=>setChoices(null)}>{tz('Cancel','取消')}</button></fieldset>}
      <div className="table-field"><label>{tz('View','视图')}</label><button className="btn" onClick={()=>{setPhysical(false);setZoom(Math.max(1,zoom/1.5));}}>−</button><button className="btn" onClick={()=>{setPhysical(false);setZoom(1);}}>{tz('Fit','适合')}</button><button className="btn" onClick={()=>{setPhysical(false);setZoom(Math.min(8,zoom*1.5));}}>+</button></div>
      <div className="table-field">
        <button className="btn" aria-pressed={!loupe&&!clickTool} onClick={()=>chooseTool(false)}>{tz('Drag','拖动')}</button>
        <button className="btn" aria-pressed={!loupe&&clickTool} onClick={()=>chooseTool(true)}>{tz('Click','点按')}</button>
        <button className="btn" aria-pressed={loupe} onClick={toggleLoupe}>{tz('Loupe','放大镜')}</button>
      </div>
      <div className="table-field"><button className="btn" aria-pressed={physical} onClick={actualSize}>1:1</button>
        <button className="btn" onClick={()=>setCalibrate(!calibrate)}>{tz('Calibrate','校准')}</button></div>
      {calibrate && <div><label>{tz('Measure the line on this display and enter its length in millimetres.','用直尺测量下方线段，输入实测毫米数。')}<span style={{display:'block',width:160,height:3,background:'currentColor',margin:'12px 0'}}/>
        <input type="number" step=".1" min="1" defaultValue={Math.round(16000/scale100*10)/10} onBlur={e=>{if(e.target.valueAsNumber>0){const v=16000/e.target.valueAsNumber;setScale100(v);localStorage.setItem('spk.lighttable.pxPer100mm',String(v));}}}/></label><button className="btn" onClick={()=>{localStorage.setItem('spk.lighttable.pxPer100mm',String(scale100));setPhysical(true);setCalibrate(false);}}>1:1</button></div>}
      {current && <><h2>{baseName(current.path)}</h2><small>{current.width.toFixed(1)} × {current.height.toFixed(1)} mm</small><div className="table-field"><label htmlFor="table-angle">{tz('Rotation','旋转')}</label><input id="table-angle" type="number" value={Number(current.angle.toFixed(1))} step="1" onChange={e=>{const a=e.target.valueAsNumber;if(Number.isFinite(a))void persist(updateFilm({...current,angle:a}));}} onBlur={()=>void persist(updateFilm({...current,angle:settle(current.angle)}))}/><span>°</span></div>
      <button className="btn" onClick={()=>void takeOff(active)}>{tz('Remove from table','从台面取下')}</button></>}
      {table.items.length>0 && <><button className="btn" onClick={()=>void lay('tidy')}>{tz('Tidy up','整理')}</button>
      <button className="btn" onClick={()=>void lay('random')}>{tz('Random','随机')}</button>
      <button className="btn" onClick={()=>void lay('scatter')}>{tz('Scatter films','打乱底片')}</button>
      <button className="btn" onClick={()=>void takeOff()}>{tz('Take all off','全部取下')}</button></>}
      {undoLayout && <button className="btn" onClick={()=>void undoTable()}>{undoLayout.removed.length?tz('Undo','撤销'):tz('Undo arrangement','撤销排布')}</button>}
      {table.items.length>0 && <>
      <h2>{tz('Contact sheet','导出印样')}</h2>
      <label className="table-field">{tz('Style','样式')}<select aria-label={tz('Style','样式')} value={style} onChange={e=>setStyle(e.target.value as typeof style)}><option value="layout">{tz('Layout only','仅版面')}</option><option value="table">{tz('With light table','含看片台')}</option><option value="poster">{tz('Poster','海报')}</option></select></label>
      <div className="table-field"><label htmlFor="table-edge">{tz('Short edge','短边')}</label><input id="table-edge" type="number" disabled={style==='poster'} min="1000" max="5000" step="100" value={shortEdge} onChange={e=>setShortEdge(Number(e.target.value))} onBlur={()=>setShortEdge(Math.min(5000,Math.max(1000,Math.round(shortEdge/100)*100)))}/><span>px</span></div>
      <div className="table-field"><label htmlFor="table-format">{tz('Format','格式')}</label><select id="table-format" disabled={style!=='layout'} value={style==='poster'?'jpeg':style==='table'?'png':format} onChange={e=>setFormat(e.target.value as typeof format)}><option value="png">PNG</option><option value="jpeg">JPEG</option></select></div>
      <button className="work-button export-button" disabled={!!busy} onClick={async()=>{setBusy(tz('Exporting…','正在导出…'));try{await exportSheet(await refreshPrints(tableRef.current),Math.min(5000,Math.max(1000,Math.round(shortEdge/100)*100)),format,style);}catch(e){setError(String(e));}finally{setBusy('');}}}>{tz('Export layout','导出版面')}</button>
      <button className="btn" disabled={!!busy} onClick={async()=>{
        setBusy(tz('Exporting…','正在导出…'));setShareFile(null);
        try{setShareFile(await exportSheet(await refreshPrints(tableRef.current),Math.min(5000,Math.max(1000,Math.round(shortEdge/100)*100)),format,style,false));}
        catch(e){setError(String(e));}finally{setBusy('');}
      }}>{style==='poster'?tz('Prepare poster to share','准备分享海报'):tz('Prepare contact sheet to share','准备分享印样')}</button>
      {shareFile && <ShareFilesAction files={[shareFile]}/>}</>}
      </fieldset>{busy && <p role="status">{busy}</p>}{error && <p role="alert">{error}</p>}
    </aside>
    <div className="table-stage"><div className="table-scroll">
      <div className="table-pad" ref={pad} onPointerMove={pointerMove} onPointerLeave={()=>setPointer(null)}
        onPointerDown={e=>{
          if(!loaded || busy || loupe || e.button!==0 || (e.target as HTMLElement).closest('.table-film'))return;
          if(drag.current)release();else setActive('');
        }}
        style={{width:physical?width*scale100/100:zoom>1?'calc(min(100cqw, (100cqh - 35px) * var(--table-ratio)) * '+zoom+')':undefined,maxHeight:physical||zoom>1?'none':undefined,aspectRatio:width+'/'+height,'--table-ratio':width/height} as React.CSSProperties}>
      <canvas ref={scaleCanvas} className="table-scale" aria-hidden="true"/>
      {table.items.map(f=><ContextMenu.Root key={f.path} onOpenChange={open=>{
        if(open){release();setActive(f.path);}
      }}>
      <ContextMenu.Trigger asChild disabled={!loaded||!!busy||loupe}>
      <button className={'table-film'+(f.path===active?' selected':'')}
        aria-label={baseName(f.path)} aria-pressed={f.path===active}
        style={{width:f.width/width*100+'%',height:f.height/height*100+'%',left:(50+f.x/width*100)+'%',top:(50-f.y/height*100)+'%',transform:'translate(-50%, -50%) rotate('+(-f.angle)+'deg)'}}
        onFocus={()=>{if(!loupe)setActive(f.path);}}
        onPointerDown={e=>pointerDown(e,f)} onPointerUp={()=>{if(!clickTool)release();}} onPointerCancel={()=>release(true)}
        onDoubleClick={()=>magnify(f)}>
        {images[f.path] && <img src={images[f.path]} alt={baseName(f.path)} draggable={false}/>}
      </button></ContextMenu.Trigger>
      <ContextMenu.Portal><ContextMenu.Content className="menu">
        <ContextMenu.Item className="menu-item" onSelect={()=>rotate(f,-90)}>{tz('Rotate right','向右旋转')}</ContextMenu.Item>
        <ContextMenu.Item className="menu-item" onSelect={()=>rotate(f,90)}>{tz('Rotate left','向左旋转')}</ContextMenu.Item>
        <ContextMenu.Separator className="menu-sep"/>
        <ContextMenu.Item className="menu-item" onSelect={()=>void takeOff(f.path)}>{tz('Remove from table','从台面取下')}</ContextMenu.Item>
      </ContextMenu.Content></ContextMenu.Portal>
      </ContextMenu.Root>)}
      {!table.items.length && <p className="table-empty">{tz('Place a developed photograph on the table.','将冲洗好的照片放到台面上。')}</p>}
    {loupe&&pointer&&<div className="table-loupe" style={{left:pointer.x*100+'%',top:pointer.y*100+'%'}}><div style={{width:(pad.current?.clientWidth??0)*3,height:(pad.current?.clientHeight??0)*3,left:60-pointer.x*(pad.current?.clientWidth??0)*3,top:60-pointer.y*(pad.current?.clientHeight??0)*3}}>
        {table.items.map(f=><img key={f.path} src={images[f.path]} alt="" style={{position:'absolute',width:f.width/width*100+'%',height:f.height/height*100+'%',left:(50+f.x/width*100)+'%',top:(50-f.y/height*100)+'%',transform:'translate(-50%,-50%) rotate('+(-f.angle)+'deg)'}}/>)}</div></div>}
    </div></div><div className="table-meta">{table.paper} · {width} × {height} mm · {table.items.length} / 99</div></div>
  </main>;
}
