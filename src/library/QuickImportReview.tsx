import * as Dialog from '@radix-ui/react-dialog';
import {useEffect,useRef,useState} from 'react';
import {tz} from '../i18n';
import {candidatePath,reviewEvent,type ReviewRequest} from './importReview';

export function QuickImportReview(){
  const [request,setRequest]=useState<ReviewRequest>(),[exclude,setExclude]=useState(true);
  const [page,setPage]=useState(0),pending=useRef<ReviewRequest|undefined>(undefined);
  useEffect(()=>{
    const show=(event:Event)=>{
      const {detail}=event as CustomEvent<ReviewRequest>;
      event.preventDefault();pending.current?.finish([]);pending.current=detail;
      setExclude(true);setPage(0);setRequest(detail);
    };
    window.addEventListener(reviewEvent,show);
    return ()=>{window.removeEventListener(reviewEvent,show);pending.current?.finish([]);pending.current=undefined;};
  },[]);
  if(!request)return null;
  const selected=request.candidates.filter(p=>!exclude||!request.duplicates.has(candidatePath(p)));
  const finish=(apply:boolean)=>{pending.current=undefined;request.finish(apply?selected:[]);setRequest(undefined);};
  return <Dialog.Root open onOpenChange={open=>{if(!open)finish(false);}}><Dialog.Portal>
    <Dialog.Overlay className="dialog-overlay"/><Dialog.Content className="dialog catalog-dialog">
      <Dialog.Title>{tz('Import photographs','导入照片')}</Dialog.Title><Dialog.Description>{tz('Select the originals to add to the library.','选择要加入图库的原片。')}</Dialog.Description>
      <label><input type="checkbox" checked={exclude} onChange={e=>setExclude(e.target.checked)}/>{tz('Exclude duplicates','排除重复项')} · {request.duplicates.size}</label>
      <div className="catalog-files">{request.candidates.slice(page*30,(page+1)*30).map((p,i)=><div key={i} style={{opacity:exclude&&request.duplicates.has(candidatePath(p)) ? 0.5 : 1}}>{candidatePath(p)}</div>)}</div>
      {request.candidates.length>30 && <div className="catalog-actions"><button className="btn" disabled={!page} onClick={()=>setPage(page-1)}>←</button><span>{page+1} / {Math.ceil(request.candidates.length/30)}</span><button className="btn" disabled={(page+1)*30>=request.candidates.length} onClick={()=>setPage(page+1)}>→</button></div>}
      <div className="dialog-actions"><button className="btn" onClick={()=>finish(false)}>{tz('Close','关闭')}</button>
        <button className="btn primary" disabled={!selected.length} onClick={()=>finish(true)}>{tz('Import','导入')} {selected.length||''}</button></div>
    </Dialog.Content></Dialog.Portal></Dialog.Root>;
}
