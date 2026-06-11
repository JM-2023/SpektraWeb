import * as Dialog from '@radix-ui/react-dialog';
import { useRef, useState } from 'react';
import { tz } from '../i18n';
import { acceptedFiles,existingImportDuplicates,importFiles, supported, type ImportPhoto } from '../platform/library';
import { selectRoll } from '../platform/browser';
import { openPaths } from '../state/session';

type Folder = FileSystemDirectoryHandle & { values(): AsyncIterable<FileSystemDirectoryHandle|FileSystemFileHandle> };
type Candidate = {file:File; relativePath:string; reference?:FileSystemFileHandle};
const picker=()=>(window as Window & {showDirectoryPicker?:(opts:{mode:'read';id:string})=>Promise<Folder>}).showDirectoryPicker;

async function list(folder:Folder) {
  const all:Candidate[]=[];
  async function walk(dir:Folder,prefix:string) {
    for await(const handle of dir.values()){
      const path=prefix+'/'+handle.name;
      if(handle.kind==='directory')await walk(handle as Folder,path);
      else if(supported(handle.name))all.push({relativePath:path,file:await handle.getFile(),reference:handle});
    }
  }
  await walk(folder,folder.name);
  return all.sort((a,b)=>a.relativePath.localeCompare(b.relativePath,undefined,{numeric:true}));
}

export function FolderImport({onImported,mode='folder'}:{onImported:()=>void;mode?:'folder'|'files'}) {
  const [open,setOpen]=useState(false),[files,setFiles]=useState<Candidate[]>([]);
  const [excluded,setExcluded]=useState(new Set<string>()),[nested,setNested]=useState(true),[reference,setReference]=useState(true);
  const [duplicates,setDuplicates]=useState(new Set<string>()),[excludeDuplicates,setExcludeDuplicates]=useState(true);
  const [page,setPage]=useState(0),[busy,setBusy]=useState(''),[error,setError]=useState('');
  const fileInput=useRef<HTMLInputElement>(null);
  const shown=nested?files:files.filter(f=>f.relativePath.split('/').length<=2);
  const picked=shown.filter(f=>!excluded.has(f.relativePath) && !(excludeDuplicates&&duplicates.has(f.relativePath)));
  const mayReference=files.length>0 && files.every(f=>!!f.reference);
  async function selection(next:Candidate[]){
    setBusy(tz('Checking duplicates…','正在检查重复项…'));
    try{setDuplicates(await existingImportDuplicates(next));setFiles(next);setPage(0);setExcluded(new Set());setError(next.length?'':tz('No supported photographs were found.','文件夹中没有支持的照片。'));}catch(e){setError(String(e));}finally{setBusy('');}}
  async function choose(){
    setError('');const show=picker();if(mode==='files'||!show){fileInput.current?.click();return;}
    try{const directory=await show.call(window,{mode:'read',id:'spektra-originals'});setBusy(tz('Reading folder…','正在读取文件夹…'));await selection(await list(directory));}
    catch(e){if((e as Error).name!=='AbortError')setError(String(e));}
    finally{setBusy('');}
  }
  async function submit(){
    const paths:string[]=[];
    try{
      for(const [i,f] of picked.entries()){
        setBusy((i+1)+' / '+picked.length);
        const item:ImportPhoto={...f,reference:mayReference && reference?f.reference:undefined};
        paths.push(...await importFiles([item]));
      }
      const roll=selectRoll([...new Set(paths)]);await openPaths(roll);onImported();setOpen(false);setFiles([]);setDuplicates(new Set());
    }catch(e){setError(String(e));onImported();}
    finally{setBusy('');}
  }
  return <Dialog.Root open={open} onOpenChange={next=>{if(!busy){setOpen(next);setError('');}}}>
    <Dialog.Trigger asChild><button className="work-button">{mode==='files'?tz('Import','导入'):tz('Import folder…','导入文件夹…')}</button></Dialog.Trigger>
    <Dialog.Portal><Dialog.Overlay className="dialog-overlay"/><Dialog.Content className="dialog catalog-dialog">
      <Dialog.Title>{tz('Import photographs','导入照片')}</Dialog.Title><Dialog.Description>{tz('Select the originals to add to the library.','选择要加入图库的原片。')}</Dialog.Description>
      <input hidden type="file" accept={acceptedFiles} multiple ref={el=>{fileInput.current=el;if(mode==='folder')el?.setAttribute('webkitdirectory','');}} onChange={e=>{
        void selection(Array.from(e.target.files??[]).filter(f=>supported(f.name)).map(file=>({file,relativePath:file.webkitRelativePath||file.name})));e.target.value='';
      }}/>
      <button className="btn" disabled={!!busy} onClick={()=>void choose()}>{mode==='folder'?tz('Choose folder…','选择文件夹…'):tz('Choose files…','选择文件…')}</button>
      {files.length>0 && <div className="catalog-body">
        {mode==='folder' && <label><input type="checkbox" checked={nested} onChange={e=>{setNested(e.target.checked);setPage(0);}}/>{tz('Include subfolders','包括子文件夹')}</label>}
        <label><input type="checkbox" checked={excludeDuplicates} onChange={e=>setExcludeDuplicates(e.target.checked)}/>{tz('Exclude duplicates','排除重复项')} · {shown.filter(f=>duplicates.has(f.relativePath)).length}</label>
        {mayReference && <label>{tz('Originals','原片')} <select value={reference?'reference':'copy'} onChange={e=>setReference(e.target.value==='reference')}>
          <option value="reference">{tz('Reference files in place','引用原位置文件')}</option><option value="copy">{tz('Copy into browser library','拷贝到浏览器图库')}</option></select></label>}
        <div className="catalog-actions"><button className="btn" onClick={()=>setExcluded(new Set())}>{tz('Select all','全选')}</button><button className="btn" onClick={()=>setExcluded(new Set(files.map(f=>f.relativePath)))}>{tz('Clear selection','清除选择')}</button></div>
        <div className="catalog-files">{shown.slice(page*30,page*30+30).map(f=><label key={f.relativePath}><input type="checkbox" disabled={excludeDuplicates&&duplicates.has(f.relativePath)} checked={!excluded.has(f.relativePath)&&!(excludeDuplicates&&duplicates.has(f.relativePath))} onChange={e=>{
          const next=new Set(excluded);if(e.target.checked)next.delete(f.relativePath);else next.add(f.relativePath);setExcluded(next);
        }}/>{f.relativePath}</label>)}</div>
        {shown.length>30 && <div className="catalog-actions"><button className="btn" disabled={!page} onClick={()=>setPage(page-1)}>←</button><span>{page+1} / {Math.ceil(shown.length/30)}</span><button className="btn" disabled={(page+1)*30>=shown.length} onClick={()=>setPage(page+1)}>→</button></div>}
      </div>}
      {error && <p role="alert">{error}</p>}<div className="dialog-actions">{busy && <span role="status">{busy}</span>}<Dialog.Close asChild><button className="btn" disabled={!!busy}>{tz('Close','关闭')}</button></Dialog.Close>
        <button className="btn primary" disabled={!picked.length || !!busy} onClick={()=>void submit()}>{tz('Import','导入')} {picked.length||''}</button></div>
    </Dialog.Content></Dialog.Portal>
  </Dialog.Root>;
}
