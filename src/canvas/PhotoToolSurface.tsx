import {useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject} from 'react';
import {createPortal} from 'react-dom';
import {tz} from '../i18n';
import {useSession} from '../state/session';

/** Use the same source-coordinate drawing surface at either size, retaining its mask pixels and pointer targets. */
export function PhotoToolSurface({aspect,stageRef,children,showOnCanvas=false}:{aspect:number;showOnCanvas?:boolean;stageRef?:RefObject<HTMLDivElement|null>;children:ReactNode}) {
  const photo=useSession(s=>s.selection);
  const [full,setFull]=useState(false);
  const [surface]=useState(()=>document.createElement('div'));
  const preview=useRef<HTMLDivElement>(null),stage=useRef<HTMLDivElement>(null);
  const canvas=document.querySelector<HTMLElement>('.canvas-wrap');
  useLayoutEffect(()=>{
    const place=full ? stage.current : preview.current;
    if(!place)return;
    surface.className='mask-editor';
    surface.style.aspectRatio=String(aspect);
    surface.style.width=full ? 'min(100cqw, calc(100cqh * '+aspect+'))' : 'min(100%, '+240*aspect+'px)';
    if(stageRef)stageRef.current=surface;
    place.appendChild(surface);
    return ()=>{surface.remove();if(stageRef)stageRef.current=null;};
  },[full,aspect,surface,stageRef]);
  useEffect(()=>{setFull(false);},[photo]);
  useEffect(()=>{
    if(showOnCanvas){window.dispatchEvent(new CustomEvent('spektra-photo-tool',{detail:surface}));setFull(true);}
  },[showOnCanvas,surface]);
  useEffect(()=>{
    const opened=(event:Event)=>{if((event as CustomEvent).detail!==surface)setFull(false);};
    const key=(event:KeyboardEvent)=>{if(full && event.key==='Escape'){event.preventDefault();setFull(false);}};
    window.addEventListener('spektra-photo-tool',opened);window.addEventListener('keydown',key);
    return ()=>{window.removeEventListener('spektra-photo-tool',opened);window.removeEventListener('keydown',key);};
  },[full,surface]);
  const title=tz('Edit on canvas','在画布上编辑');
  return <><div ref={preview}/>{createPortal(children,surface)}
    <button type="button" className="btn" aria-pressed={full} onClick={()=>{
      if(!full)window.dispatchEvent(new CustomEvent('spektra-photo-tool',{detail:surface}));
      setFull(!full);
    }}>{title}</button>
    {full && canvas && createPortal(<div className="photo-tool-stage" data-testid="photo-tool-stage" ref={stage}>
      <button type="button" className="btn photo-tool-close" onClick={()=>setFull(false)}>{tz('Done','完成')}</button>
    </div>,canvas)}
  </>;
}
