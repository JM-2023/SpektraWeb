import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useMemo, useRef, useState } from 'react';
import { tz } from '../i18n';
import { acceptedFiles, library } from '../platform/library';
import { importPresetFolder } from './presets';
import { importWatermarkFolder } from '../native/watermarkLibrary';
import { storeMaskAsset } from '../native/maskAssets';
import { saveBlob } from '../host/workspace';
import { applyCatalogue, candidatesFrom, choicesFor, normal, prepareUpdate, readCatalogue, saveSnapshot, snapshots, suggest, sessionPhotos,
  type Candidate, type CatalogueNotes, type Snapshot } from './catalog';

interface Props {
  notes: CatalogueNotes;
  commit:(notes:CatalogueNotes)=>Promise<void>;
  onComplete:(album:string)=>void;
}
export function LibraryImport({notes,commit,onComplete}:Props) {
  const [open,setOpen]=useState(false), [saved,setSaved]=useState<Snapshot[]>([]);
  const [current,setCurrent]=useState<Snapshot>(), [options,setOptions]=useState<Candidate[]>([]);
  const [manual,setManual]=useState<Record<string,string>>({}), [page,setPage]=useState(0);
  const [busy,setBusy]=useState(''), [error,setError]=useState('');
  const updating=useRef<Snapshot|null>(null);
  const [update,setUpdate]=useState<ReturnType<typeof prepareUpdate>>();
  const source=useRef<HTMLInputElement>(null), photos=useRef<HTMLInputElement>(null), folder=useRef<HTMLInputElement>(null);
  const masks=useRef<HTMLInputElement>(null), support=useRef<HTMLInputElement>(null);
  const [maskCount,setMaskCount]=useState(0),[markCount,setMarkCount]=useState(0);
  const [presets,setPresets]=useState<Awaited<ReturnType<typeof importPresetFolder>>>();
  const validMask=(f:File)=>/^[a-f0-9]{32}\.spkmask$/i.test(f.name);
  async function addAssets(files:File[]) {
    let n=0;for(const file of files.filter(validMask)){await storeMaskAsset(file);n++;}if(n)setMaskCount(n);
    const marks=files.filter(f=>/(^|\/)Watermarks\//i.test(f.webkitRelativePath)||(!f.webkitRelativePath && (f.name==='index.json' || /^[0-9a-f-]{36}\.png$/i.test(f.name))));
    if(marks.length)setMarkCount(await importWatermarkFolder(marks));
  }
  const locate=useRef<HTMLInputElement>(null), forImage=useRef('');
  useEffect(()=>{
    if (!open) return;
    void Promise.all([snapshots(),library()]).then(([list,entries])=>{setSaved(list);setOptions(candidatesFrom(entries));})
      .catch(e=>setError(String(e)));
  },[open]);
  function select(next:Snapshot) {setCurrent(next);setUpdate(undefined);setManual({});setPage(0);setError('');}
  async function openSource(files:File[]) {
    if(!files.length)return;
    setPresets(undefined);setBusy(tz('Reading catalog…','正在读取资料库…'));setError('');
    try {
      await addAssets(files);
      const next=await readCatalogue(files);
      const session=files.find(f=>/\.cosessiondb$/i.test(f.name));
      if(session)addFiles(sessionPhotos(files,session));
      setPresets(await importPresetFolder(files));
      if(updating.current){
        const prepared=prepareUpdate(updating.current,next,notes);
        select(prepared.snapshot);setUpdate(prepared);
      } else select(next);
    }
    catch(e){setError((e as Error).message);}
    finally{updating.current=null;setBusy('');}
  }
  function addFiles(files:File[], target?:string) {
    const exts=new Set(acceptedFiles.split(','));
    const next=files.filter(f=>exts.has('.'+f.name.split('.').at(-1)!.toLowerCase()))
      .map(file=>({id:crypto.randomUUID(),name:file.name,relative:file.webkitRelativePath||file.name,file}));
    if(target && next[0]) setManual(v=>({...v,[target]:next[0]!.id}));
    // Prefer a chosen folder's relative paths to a previous selection of the same file.
    const incoming=new Set(next.map(c=>normal(c.relative)));
    setOptions(v=>[...v.filter(c=>!incoming.has(normal(c.relative))),...next]);
  }
  const groups=useMemo(()=>{
    const byName=new Map<string,Candidate[]>();
    for(const v of options) { const key=normal(v.name), list=byName.get(key)??[];list.push(v);byName.set(key,list); }
    return byName;
  },[options]);
  const {chosen,remaining,unmatched}=useMemo(()=>{
    const images=current?.manifest.images ?? [], names=new Map<string,number>();
    for(const im of images)names.set(normal(im.name),(names.get(normal(im.name))??0)+1);
    const chosen=new Map<string,Candidate>();
    const remaining=images.filter(im=>!current?.links[im.id]?.length);
    for(const im of remaining) {
      const key=normal(im.name), choice=manual[im.id];
      const match=choice!==undefined ? options.find(o=>o.id===choice) : update?.candidates.get(im.id) ?? suggest(im,groups.get(key)??[],(names.get(key)??1)>1);
      if(match)chosen.set(im.id,match);
    }
    return {chosen,remaining,unmatched:remaining.filter(im=>!chosen.has(im.id))};
  },[current,options,manual,groups,update]);
  async function save() {
    if(!current)return;
    setBusy(tz('Saving catalog…','正在保存资料库…'));setError('');
    try {
      const next=await applyCatalogue(current,chosen,update?.notes??notes,(n,total)=>setBusy(tz('Linking originals','正在关联原片')+' '+n+' / '+total));
      await commit(next.notes);
      await saveSnapshot(next.snapshot);
      onComplete('import-'+next.snapshot.id);
      if(next.errors.length||next.missingComposites){
        setCurrent(next.snapshot);
        setError([...next.errors,next.missingComposites?tz('Compositions waiting for both originals: ','仍需定位两张原片的组合数：')+next.missingComposites:''].filter(Boolean).join(' · '));
      }
      else{setOpen(false);setCurrent(undefined);}
    } catch(e){setError((e as Error).message);}
    finally{setBusy('');}
  }
  return <Dialog.Root open={open} onOpenChange={next=>{if(!busy){setOpen(next);setError('');}}}>
    <Dialog.Trigger asChild><button className="work-button catalog-launch">{tz('Open a catalog…','打开资料库…')}</button></Dialog.Trigger>
    <Dialog.Portal><Dialog.Overlay className="dialog-overlay"/><Dialog.Content className="dialog catalog-dialog" aria-describedby="catalog-help">
      <Dialog.Title>{tz('Import a catalog or session','导入资料库或会话')}</Dialog.Title>
      <Dialog.Description id="catalog-help">{tz('Choose a SpektraLab or Capture One database, then locate its original photographs. For a Mac library, select its folder to include variants, compositions, local edits and their assets.', '选择 SpektraLab 或 Capture One 的数据库，再定位照片原片。导入 Mac 图库时，可选择整个文件夹以读取变体、组合、局部调整及其素材。')}</Dialog.Description>
      <input type="file" multiple hidden ref={source} aria-label={tz('Catalog files','资料库文件')} onChange={e=>{void openSource(Array.from(e.target.files??[]));e.target.value='';}}/>
      <div className="catalog-actions"><button className="work-button" disabled={!!busy} onClick={()=>{updating.current=null;source.current?.click();}}>{tz('Choose database…','选择数据库…')}</button>
        <input type="file" hidden multiple ref={el=>{support.current=el;el?.setAttribute('webkitdirectory','');}}
          onChange={e=>{void openSource(Array.from(e.target.files??[]));e.target.value='';}}/>
        <button className="btn" disabled={!!busy} onClick={()=>{updating.current=null;support.current?.click();}}>{tz('Choose library or session folder…','选择图库或会话文件夹…')}</button>
        {saved.length>0 && <select aria-label={tz('Saved snapshots','已保存的快照')} value={saved.some(s=>s.id===current?.id)?current?.id:''} onChange={e=>{const found=saved.find(s=>s.id===e.target.value);if(found)select(found);}}>
          <option value="">{tz('Open saved snapshot','打开已存快照')}</option>{saved.map(s=><option value={s.id} key={s.id}>{s.manifest.name}</option>)}</select>}</div>
      {presets && <div role="status">
        <p>{tz('Imported edit presets','新导入成片预设')} {presets.edit} · {tz('Edit combinations','编辑组合')} {presets.look}</p>
        {(presets.exports>0 || presets.prints>0) && <p>{tz('Export recipes','导出配方')} {presets.exports} · {tz('Print recipes','打印配方')} {presets.prints}</p>}
        {!!presets.missing.length && <p>{tz('Missing LUTs','缺少 LUT')} · {presets.missing.join(', ')}</p>}
        {!!presets.skipped && <p>{tz('Unsupported or unreadable preset entries','无法读取或尚不支持的预设条目')} · {presets.skipped}</p>}
      </div>}
      {current && <div className="catalog-body">{saved.some(s=>s.id===current.id) && <><button className="btn" disabled={!!busy} onClick={()=>{updating.current=current;source.current?.click();}}>{tz('Update from source database…','从源资料库更新…')}</button><button className="btn" disabled={!!busy} onClick={()=>{updating.current=current;support.current?.click();}}>{tz('Update from source folder…','从源文件夹更新…')}</button></>}<h3>{current.manifest.name}</h3>
        <p>{current.manifest.images.length} {tz('photographs','张照片')} · {current.manifest.albums.length} {tz('albums','个相册')} · {Object.keys(current.links).length} {tz('linked','张已关联')}</p>
        {current.manifest.kind==='spektralab' && <><input type="file" hidden multiple ref={el=>{masks.current=el;el?.setAttribute('webkitdirectory','');}}
          onChange={e=>{const files=Array.from(e.target.files??[]);e.target.value='';setBusy(tz('Loading masks…','正在读取蒙版…'));void addAssets(files).catch(e=>setError(String(e))).finally(()=>setBusy(''));}}/>
          <button className="btn" onClick={()=>masks.current?.click()}>{tz('Locate Masks or Watermarks folder…','定位蒙版或水印素材文件夹…')}</button>{maskCount>0 && <span>{maskCount} {tz('mask assets loaded','个蒙版已载入')}</span>}{markCount>0 && <span>{markCount} {tz('watermarks loaded','个水印已载入')}</span>}</>}
        {current.manifest.kind==='spektralab' && <p className="catalog-note">{tz('Supported SpektraLab frame adjustments are applied to linked copies. The snapshot retains the source metadata.', '关联的副本会读取支持的 SpektraLab 调整，快照保留源记录。')}</p>}
        {current.manifest.warnings?.map((w,i)=><p key={i} className="catalog-note">{w}</p>)}
        <input type="file" ref={photos} multiple hidden accept={acceptedFiles} onChange={e=>{addFiles(Array.from(e.target.files??[]));e.target.value='';}}/>
        <input type="file" ref={el=>{folder.current=el;el?.setAttribute('webkitdirectory','');}} hidden multiple
          onChange={e=>{addFiles(Array.from(e.target.files??[]));e.target.value='';}}/>
        <input type="file" hidden ref={locate} accept={acceptedFiles} onChange={e=>{addFiles(Array.from(e.target.files??[]),forImage.current);e.target.value='';}}/>
        {remaining.length>0 && <><div className="catalog-actions">
          <button className="btn" disabled={!!busy} onClick={()=>folder.current?.click()}>{tz('Locate folder…','定位原片文件夹…')}</button>
          <button className="btn" disabled={!!busy} onClick={()=>photos.current?.click()}>{tz('Locate photos…','选择原片…')}</button>
        </div><p>{chosen.size} {tz('matched','张已匹配')} · {unmatched.length} {tz('to locate','张待定位')}</p>
        <div className="catalog-files">
          {remaining.slice(page*20,page*20+20).map(im=>{
            const selected=chosen.get(im.id), listed=choicesFor(im,groups.get(normal(im.name))??[]);
            if(selected && !listed.some(c=>c.id===selected.id))listed.push(selected);
            return <div key={im.id}><span title={im.path}><b>{im.name}</b><small>{im.path}</small></span>
              <select aria-label={tz('Original for ','对应原片：')+im.name} disabled={!!busy} value={selected?.id??''}
                onChange={e=>setManual(v=>({...v,[im.id]:e.target.value}))}><option value="">{tz('Unlinked','未关联')}</option>
                {listed.map(c=><option key={c.id} value={c.id}>{c.relative}</option>)}</select>
              <button className="btn" disabled={!!busy} onClick={()=>{forImage.current=im.id;locate.current?.click();}}>{tz('Locate…','定位…')}</button>
            </div>;})}
        </div>{remaining.length>20 && <div className="catalog-actions"><button className="btn" disabled={page===0} onClick={()=>setPage(p=>p-1)}>←</button><span>{page+1} / {Math.ceil(remaining.length/20)}</span><button className="btn" disabled={(page+1)*20>=remaining.length} onClick={()=>setPage(p=>p+1)}>→</button></div>}</>}
        <button className="plain-tool" onClick={()=>saveBlob(new Blob([JSON.stringify(current.manifest,null,2)],{type:'application/json'}),current.manifest.name+'-catalog.json')}>{tz('Download catalog metadata','下载资料库元数据')}</button>
      </div>}
      <div className="dialog-actions">{busy && <span role="status">{busy}</span>}<Dialog.Close asChild><button className="btn" disabled={!!busy}>{tz('Close','关闭')}</button></Dialog.Close>
        <button className="btn primary" disabled={!current||!!busy} onClick={()=>void save()}>{tz('Save snapshot','保存快照')}</button></div>
      {error && <p role="alert">{error}</p>}
    </Dialog.Content></Dialog.Portal></Dialog.Root>;
}
