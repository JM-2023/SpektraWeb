import {useEffect,useRef,useState} from 'react';
import {useI18n} from '../i18n';
import type {Side} from './pairPrint';

export function ExposureButton({side}:{side:Side}){
  const {tz}=useI18n();
  const [open,setOpen]=useState(false);
  const held=useRef(false),stop=useRef<()=>void>(()=>{});
  useEffect(()=>()=>stop.current(),[]);
  return <>
    <button className="btn" style={{touchAction:'none'}} onPointerDown={e=>{
      if(!e.isPrimary || e.button!==0)return;
      stop.current();
      held.current=false;
      const id=e.pointerId,controller=new AbortController();
      const timer=window.setTimeout(()=>{held.current=true;setOpen(true);},200);
      stop.current=()=>{controller.abort();window.clearTimeout(timer);};
      const release=(event:Event)=>{
        if('pointerId' in event && event.pointerId!==id)return;
        stop.current();
        if(held.current)setOpen(false);
      };
      for(const name of ['pointerup','pointercancel','blur'])
        window.addEventListener(name,release,{capture:name!=='blur',signal:controller.signal});
    }} onClick={e=>{if(!held.current||e.detail===0)setOpen(true);}}>
      {tz('View alone','单独查看')}
    </button>
    {open && <ExposurePreview side={side} close={()=>setOpen(false)}/>}
  </>;
}

// Preview in an isolated engine session. The edit, meter cache and export queue
// never see the visibility state of this dialog.
function ExposurePreview({side,close}:{side:Side;close:()=>void}) {
  const {tz}=useI18n(),dialog=useRef<HTMLDialogElement>(null);
  const [image,setImage]=useState(''),[error,setError]=useState('');
  useEffect(()=>{
    const cancel=new AbortController(),signal=cancel.signal;
    let url='';
    dialog.current?.showModal();
    void import('../lighttable/print').then(async ({tablePrint})=>{
      signal.throwIfAborted();
      const {blob}=await tablePrint(undefined,1440,side,signal);
      if(!signal.aborted)setImage(url=URL.createObjectURL(blob));
    }).catch(e=>{if(!signal.aborted)setError(String(e));});
    return ()=>{cancel.abort();if(url)URL.revokeObjectURL(url);};
  },[side]);
  const title=side==='first'?tz('First frame','第一格'):tz('Second frame','第二格');
  return <dialog ref={dialog} className="exposure-preview" aria-label={title} onClose={close}>
    {image?<img src={image} alt={title}/>:<p role="status">{error||tz('Developing exposure…','正在冲洗这一层…')}</p>}
    <button className="btn" onClick={()=>dialog.current?.close()}>{tz('Close','关闭')}</button>
  </dialog>;
}
