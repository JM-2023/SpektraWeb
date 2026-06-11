import {resolveFinishedContext} from '../native/finishedGeometry';
import {drawnAdjustments} from '../native/drawnAdjustments';
import { useEffect, useRef, useState } from 'react';
import { outputSize } from '@shared/geometry';
import { SRGB_MID_GREY } from '@shared/adjustments';
import { tz } from '../i18n';
import { host, type RenderReply } from '../host/client';
import { currentDevelopedPrint, frameFacts, sessionStore } from '../state/session';
import { runPixelJob } from '../export/processPixels';
import { withNativeFrame } from './frame';
import { activeMarks, watermarkPatch } from './watermarks';

const dynamicRange = '(dynamic-range: high)';
const screenIsHDR = () => window.matchMedia(dynamicRange).matches;

export function useHDRScreen(active: boolean) {
  const [high, setHigh] = useState(screenIsHDR);
  useEffect(() => {
    if (!active) return;
    const query = window.matchMedia(dynamicRange);
    const check = () => setHigh(screenIsHDR());
    check();
    query.addEventListener('change', check);
    document.addEventListener('visibilitychange', check);
    // A cross-display move without a resize may change the query without firing "change".
    const timer = window.setInterval(check, 1000);
    return () => {
      query.removeEventListener('change', check);
      document.removeEventListener('visibilitychange', check);
      window.clearInterval(timer);
    };
  }, [active]);
  return high;
}

export async function hdrPreview(longEdge=1800,signal?:AbortSignal) {
  const s = sessionStore.getState();
  if (!s.selection) throw new Error(tz('Open a photograph first.','请先打开照片。'));
  const edit = s.sidecar, crop = edit.printCrop;
  const adjustments=drawnAdjustments(edit.adjustments,edit);
  const present = async (session: string, render: RenderReply) => {
    const size=outputSize(crop,render), scale=Math.min(1,longEdge/Math.max(size.width,size.height));
    const out={width:Math.max(1,Math.round(size.width*scale)),height:Math.max(1,Math.round(size.height*scale))};
    const layers=await resolveFinishedContext(edit,s.nativeSize,session,s.selection);
    signal?.throwIfAborted();
    // The worker takes ownership of its input. Keep the editor's print attached.
    const data=new Uint16Array(render.data.slice().buffer);
    const source={width:render.width,height:render.height};
    const pixels=await runPixelJob([data,source,crop,adjustments,out,SRGB_MID_GREY,undefined,layers],signal);
    const marks=activeMarks(edit,'full'), rect={x:0,y:0,...out};
    const patch=marks.length ? await watermarkPatch(marks,rect,rect) : undefined;
    // Mac HDRLook always uses the session curve on screen, including for slide film.
    const reply=await host().transport.request('hdr_preview',{...out,hdr_session:session,hdr_headroom:edit.hdrHeadroom ?? 4,
      quality:96,color_space:'display-p3',hdr_slide:false,hdr_crop:crop,...(patch ? {watermark_patch:patch} : {})},
      {payload:new Uint8Array(pixels.buffer,pixels.byteOffset,pixels.byteLength),timeoutMs:600000,signal});
    signal?.throwIfAborted();
    const counts=reply.result.histogram as number[][]|undefined;
    const crossing = reply.result.sdr_white_crossing;
    const histogram=counts?.length===4?{r:Uint32Array.from(counts[0]!),g:Uint32Array.from(counts[1]!),
      b:Uint32Array.from(counts[2]!),y:Uint32Array.from(counts[3]!),stops:Number(reply.result.histogram_stops),
      crossing: typeof crossing === 'number' && crossing > 0 && crossing < 1 ? crossing : undefined}:undefined;
    return {histogram,url:URL.createObjectURL(new Blob([reply.payload as Uint8Array<ArrayBuffer>],{type:'image/jpeg'})),why:reply.result.hdr_why};
  };
  const print = currentDevelopedPrint();
  if (s.engineSession && print && s.badge === 'full') return present(s.engineSession, print);
  // The separate preview can also be opened while the editor is still developing.
  return withNativeFrame(s.selection,edit,s.gate,async session=>{
    await host().setParams(session,{preview_long_edge:Math.min(8192,Math.max(800,longEdge))});
    signal?.throwIfAborted();
    return present(session,await host().render(session,longEdge>4096?'full':'preview',{signal}));
  },frameFacts(s),undefined,signal);
}

/** The browser's native image path presents the actual gain-map file on HDR displays. */
export function HdrPreview() {
  const dialog=useRef<HTMLDialogElement>(null), pending=useRef<AbortController|null>(null), current=useRef('');
  const [view,setView]=useState({url:'',message:''});
  const high=useHDRScreen(!!view.url);
  useEffect(()=>()=>{pending.current?.abort();if (current.current) URL.revokeObjectURL(current.current);},[]);
  function close() {
    pending.current?.abort();
    if (current.current) URL.revokeObjectURL(current.current);
    current.current='';setView({url:'',message:''});
  }
  async function open() {
    const controller=new AbortController();
    pending.current=controller;
    setView({url:'',message:tz('Developing HDR preview…','正在冲洗 HDR 预览…')});dialog.current?.showModal();
    try {
      const result=await hdrPreview(1800,controller.signal);
      if (controller.signal.aborted) {URL.revokeObjectURL(result.url);return;}
      current.current=result.url;
      setView({url:result.url,message:result.why ? String(result.why) : ''});
    } catch(e) {if (!controller.signal.aborted) setView({url:'',message:(e as Error).message});}
  }
  return <><button type="button" className="btn" onClick={()=>void open()}>{tz('View HDR preview','查看 HDR 预览')}</button>
    <dialog className="hdr-preview" ref={dialog} onClose={close}>
      <button className="btn" type="button" autoFocus onClick={()=>dialog.current?.close()}>{tz('Close','关闭')}</button>
      {view.url && <img src={view.url} alt={tz('HDR print preview','HDR 成片预览')}/>}
      {view.message ? <p role="status">{view.message}</p> :
        view.url && !high && <p role="status">{tz('This display is showing the SDR rendition.','当前显示器显示 SDR 版本。')}</p>}
    </dialog></>;
}
