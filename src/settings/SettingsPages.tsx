import {useEffect,useState,useRef} from 'react';
import {PillMenu} from '../controls/controls';
import {tz} from '../i18n';
import {settingsStore,useSettings} from '../state/settings';
import {library,original,type LocalEntry,keepOriginalCopy} from '../platform/library';
import {documentsUnder} from '../platform/documents';
import {platform} from '../platform';
import {api} from '../host/workspace';
import {renderUsage,trimRenders} from './renderCache';
import {FolderImport} from '../library/FolderImport';
import {clearHistory,flushSave,sessionStore} from '../state/session';
import {splitHistory} from '../state/editHistory';
import {thumbs} from '../state/thumbs';
import {deleteMark,markList,onMarksChanged,renameMark,saveMark,type MarkInfo} from '../native/watermarkLibrary';
import {listTables} from '../lut/library';
import {DEFAULT_RECIPES,decodeRecipes,stem,extensionOf,type ExportRecipe} from '../export/recipes';
import {RecipeDestination} from '../export/RecipeDestination';
import {PrintSettings} from '../export/PrintSettings';
import supporters from './supporters.json';

export function AppearanceSettings() {
  const st=useSettings(s=>s);
  const [systemDark,setDark]=useState(()=>window.matchMedia('(prefers-color-scheme:dark)').matches);
  useEffect(()=>{const m=window.matchMedia('(prefers-color-scheme:dark)'),change=()=>setDark(m.matches);m.addEventListener('change',change);return()=>m.removeEventListener('change',change);},[]);
  const dark=st.theme==='dark' || st.theme==='system' && systemDark;
  const key=dark?'darkBackground':'lightBackground';
  return <div className="settings-group"><PillMenu label={tz('Mode','模式')} value={st.theme} options={[
    {value:'system',label:tz('System','跟随系统')},{value:'dark',label:tz('Dark','深色')},{value:'light',label:tz('Light','浅色')}]} onChange={v=>st.set('theme',v)}/>
    <label className="row">{tz('Background','背景')}<input type="color" value={st[key] || (dark?'#101215':'#e3e6e9')} onChange={e=>st.set(key,e.target.value)}/></label>
    <button className="btn" disabled={!st[key]} onClick={()=>st.set(key,'')}>{tz('Reset background','还原背景颜色')}</button></div>;
}

export function GeneralLinks({showAbout}:{showAbout:()=>void}) {
  return <div className="settings-group"><h3>{tz('Agents','智能体')}</h3>
    <p>{tz('SpektraLab for Mac provides a local command line and MCP server. Browser libraries are stored in this browser and have no local agent connection.','Mac 版 SpektraLab 提供本机命令行和 MCP 服务。网页图库存储在当前浏览器中，没有本机智能体连接。')}</p>
    <div className="row"><button className="btn" onClick={showAbout}>{tz('About SpektraWeb','关于 SpektraWeb')}</button>
      <button className="btn" onClick={()=>settingsStore.getState().set('settingsPage','supporters')}>{tz('Supporters','支持者')}</button></div></div>;
}
export function SupporterSettings() {
  return <div className="settings-group"><h3>{tz('Supporters','支持者')}</h3>
    <p>{tz('SpektraLab for the Mac is free and open source. Thank you to everyone who supports its development.','Mac 版 SpektraLab 免费开源。感谢支持它开发的每一个人。')}</p>
    <ul>{supporters.map((s,i)=><li key={i}>{s.name}</li>)}</ul>
    <button className="btn" onClick={()=>settingsStore.getState().set('settingsPage','general')}>{tz('Back','返回')}</button></div>;
}

export function LibrarySettings({openLibrary}:{openLibrary:()=>void}) {
  const [rows,setRows]=useState<LocalEntry[]>([]),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const refresh=()=>library().then(setRows).catch(e=>setError(String(e)));
  useEffect(()=>{void refresh();},[]);
  const groups=new Map<string,LocalEntry[]>();
  for(const r of rows.filter(r=>!r.composition && (!r.variantIndex || r.variantIndex===1))){const name=r.relativePath?.split('/')[0] || tz('Copied-in originals','已复制的原片');groups.set(name,[...(groups.get(name)??[]),r]);}
  async function keep(entries:LocalEntry[]) {
    setBusy(true);
    try {for(const entry of entries.filter(e=>e.reference)){const blob=await original(entry.path);if(blob)await keepOriginalCopy(entry.path,blob);}await refresh();}
    catch(e){setError(String(e));}finally{setBusy(false);}
  }
  return <div className="settings-group"><h3>{tz('Sources','来源')}</h3><FolderImport onImported={()=>void refresh()}/>
    <button className="btn" onClick={openLibrary}>{tz('Open library','打开图库')}</button>
    {[...groups].map(([name,entries])=><div className="row" key={name}><span>{name} · {entries.length}</span>
      {entries.some(e=>e.reference) && <button className="btn" disabled={busy} onClick={()=>void keep(entries)}>{tz('Keep a local copy','保留本地副本')}</button>}</div>)}
    {error && <p role="alert">{error}</p>}</div>;
}

export function RecipeSettings() {
  const [recipes,setRecipes]=useState<ExportRecipe[]>([]),[selected,setSelected]=useState(''),[error,setError]=useState('');
  useEffect(()=>{void platform().storeRead('Export','recipes.json').then(data=>setRecipes(decodeRecipes(data))).catch(e=>setError(String(e)));},[]);
  const r=recipes.find(v=>v.id===selected)??recipes[0];
  const save=(next:ExportRecipe[])=>{setRecipes(next);void platform().storeWrite('Export','recipes.json',next).catch(e=>setError(String(e)));};
  if(!r)return <p role="status">{error}</p>;
  const edit=(patch:Partial<ExportRecipe>)=>save(recipes.map(v=>v.id===r.id?{...v,...patch}:v));
  return <div className="settings-group"><PillMenu label={tz('Recipe','方案')} value={r.id} options={recipes.map(v=>({value:v.id,label:v.name}))} onChange={setSelected}/>
    <div className="row"><button className="btn" onClick={()=>{const name=prompt(tz('Name','名称'))?.trim();if(name){const n={...DEFAULT_RECIPES[0]!,name,id:crypto.randomUUID()};save([...recipes,n]);setSelected(n.id);}}}>{tz('New Recipe','新建方案')}</button>
    <button className="btn" disabled={recipes.length<2} onClick={()=>{if(confirm(tz('Delete this recipe?','删除此方案吗？')))save(recipes.filter(v=>v.id!==r.id));}}>{tz('Delete Recipe','删除方案')}</button></div>
    <label className="row">{tz('Name','名称')}<input value={r.name} onChange={e=>edit({name:e.target.value})}/></label>
    <PillMenu label={tz('Format','格式')} value={r.format} options={(['jpeg','heif','tiff','png','di'] as const).map(v=>({value:v,label:v.toUpperCase()}))} onChange={v=>edit({format:v})}/>
    {r.format==='tiff' && <PillMenu label={tz('Bit depth','位深度')} value={r.bitDepth} options={[8,16].map(v=>({value:v as 8|16,label:String(v)}))} onChange={v=>edit({bitDepth:v})}/>}
    {(r.format==='jpeg'||r.format==='heif') && <label className="row">{tz('Quality','质量')}<input type="range" min="1" max="100" value={r.quality} onChange={e=>edit({quality:+e.target.value})}/>{r.quality}</label>}
    <PillMenu label={tz('Colour space','色彩空间')} value={r.colorSpace} options={(['sRGB','display-p3','adobe-rgb','prophoto'] as const).map(v=>({value:v,label:v}))} onChange={v=>edit({colorSpace:v})}/>
    <PrintSettings recipe={r} edit={edit}/>
    <RecipeDestination recipe={r} edit={edit} onError={setError} sample={stem(r,{originalName:'DSC0001',filmStock:'Portra 400',printStock:'Endura',date:new Date()})+'.'+extensionOf(r)}/>{error && <p role="alert">{error}</p>}</div>;
}

export function WatermarkSettings() {
  const [rows,setRows]=useState<MarkInfo[]>([]),[error,setError]=useState('');const input=useRef<HTMLInputElement>(null);
  useEffect(()=>{let active=true;const read=()=>void markList().then(v=>{if(active)setRows(v);}).catch(e=>setError(String(e)));read();const stop=onMarksChanged(read);return()=>{active=false;stop();};},[]);
  return <div className="settings-group"><input hidden ref={input} type="file" multiple accept="image/png" onChange={async e=>{const files=Array.from(e.target.files??[]);e.target.value='';try{for(const f of files)await saveMark(f);}catch(err){setError(String(err));}}}/>
    <button className="btn" onClick={()=>input.current?.click()}>{tz('Import PNG…','导入 PNG…')}</button>
    {rows.map(r=><div className="row" key={r.id}><span>{r.name} · {r.w} × {r.h}</span>
      <button className="btn" onClick={()=>{const n=prompt(tz('Rename watermark','重命名水印素材'),r.name)?.trim();if(n)void renameMark(r,n).catch(e=>setError(String(e)));}}>{tz('Rename','改名')}</button>
      <button className="btn" onClick={()=>{if(confirm(tz('Delete this PNG from the watermark library? Photos using it will stop showing it.','从水印库中删除此 PNG 吗？使用它的照片将停止显示该水印。')))void deleteMark(r.id).catch(e=>setError(String(e)));}}>{tz('Delete','删除')}</button></div>)}
    {error && <p role="alert">{error}</p>}</div>;
}

export function StorageSettings() {
  const st=useSettings(s=>s);
  const [remote,setRemote]=useState<{bytes:number;limit:number;workspace_limit:number}>();
  const [usage,setUsage]=useState<{originals:number;used?:number;quota?:number;history:number;luts:number;marks:number;preview:number;full:number}>(),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  async function refresh(){
    const [files,docs,space,tables,marks,renders]=await Promise.all([library(true),documentsUnder('spk.sidecar:'),navigator.storage?.estimate?.()??{},listTables(),markList(),renderUsage()]);
    const histories=Object.values(docs).map(r=>splitHistory(r).history).filter(h=>h.undo.length||h.redo.length||h.earlier);
    setUsage({...renders,originals:files.filter(r=>!r.reference && !r.composition && (!r.variantIndex || r.variantIndex===1)).reduce((a,r)=>a+r.size,0),used:space.usage,quota:space.quota,
      history:histories.reduce((n,h)=>n+new Blob([JSON.stringify(h)]).size,0),luts:tables.reduce((n,t)=>n+40+12*t.size**3,0),marks:marks.length});
  }
  useEffect(()=>{void refresh().catch(e=>setError(String(e)));},[]);
  useEffect(()=>{let active=true;void api('storage').then(r=>r.json()).then(v=>{if(active)setRemote(v);}).catch(()=>{});return()=>{active=false;};},[]);
  async function working(limit:number,clear=false){
    const r=await api('storage',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({limit_gb:limit,clear})});
    setRemote(await r.json());
  }
  async function budget(key:'workingBudgetGB'|'previewBudgetGB'|'fullBudgetGB',v:number) {
    setBusy(true);
    try{
      if(key==='workingBudgetGB')await working(v);
      else await trimRenders(key==='previewBudgetGB'?'preview':'full',v*2**30);
      st.set(key,v);await refresh();setError('');
    }catch(e){setError(String(e));}finally{setBusy(false);}
  }
  async function clean(kind:'working'|'preview'|'full') {
    setBusy(true);
    try {if(kind==='working')await working(st.workingBudgetGB,true);else await trimRenders(kind,0);await refresh();setError('');}
    catch(e){setError(String(e));}finally{setBusy(false);}
  }
  async function clearAll(){
    if(!window.confirm(tz('Clear the edit history of every photograph and keep all current edits?','清除所有照片的编辑历史并保留当前调整吗？')))return;
    setBusy(true);
    try{await flushSave();const rows=await documentsUnder('spk.sidecar:');
      for(const [path,value] of Object.entries(rows))if(value && typeof value==='object' && 'webEditHistory' in value){
        if(sessionStore.getState().selection===path){clearHistory();await flushSave();}else await platform().sidecarSave(path,splitHistory(value).edit);
      }
      await refresh();
    }catch(e){setError(String(e));}finally{setBusy(false);}
  }
  const bytes=(n?:number)=>n===undefined?'—':n>=2**30?(n/2**30).toFixed(1)+' GiB':(n/2**20).toFixed(2)+' MiB';
  return <div className="settings-group">{usage && <><p>{tz('Browser storage','浏览器存储')} · {bytes(usage.used)} / {bytes(usage.quota)}</p>
    <p>{tz('Copied-in originals','已复制的原片')} · {bytes(usage.originals)}</p><p>LUT · {bytes(usage.luts)}</p>
    <p>{tz('Watermarks','水印')} · {usage.marks}</p><p>{tz('Edit history','编辑历史')} · {bytes(usage.history)}</p></>}
    {([['workingBudgetGB','working',tz('Working copies','工作副本'),remote?.bytes,[2,5,10,20,50]],
       ['previewBudgetGB','preview',tz('Preview copies','预览副本'),usage?.preview,[5,10,20,50]],
       ['fullBudgetGB','full',tz('Full-size renders','全尺寸渲染'),usage?.full,[2,4,8,16,32,64]]] as const).map(([key,kind,label,used,choices])=>
      <div key={key} className="settings-group"><PillMenu label={label+' · '+bytes(used)} value={st[key]} disabled={busy || kind==='working'&&!remote}
        options={choices.map(v=>({value:v,label:v+' GiB'}))} onChange={v=>void budget(key,v)}/>
        <button className="btn" disabled={busy || !used} onClick={()=>void clean(kind)}>{tz('Clear cached copies','清除缓存副本')}</button></div>)}
    {remote && <p>{tz('The render service keeps working copies for open photographs. Its workspace limit is {limit}.','渲染服务会保留已打开照片的工作副本，工作区上限为 {limit}。',{limit:bytes(remote.workspace_limit)})}</p>}
    <button className="btn" disabled={busy || !usage?.history} onClick={()=>void clearAll()}>{tz('Clear all edit history…','清除全部编辑历史…')}</button>
    <button className="btn" onClick={()=>{void thumbs.clearSaved().catch(e=>setError(String(e)));}}>{tz('Clear thumbnail cache','清空缩略图缓存')}</button>
    {error && <p role="alert">{error}</p>}</div>;
}
