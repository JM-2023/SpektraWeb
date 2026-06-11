import { useEffect, useRef, useState } from 'react';
import { host, type RgbaImage } from '../host/client';
import { frameImages, rgbaToURL } from '../state/frames';
import { printNeutral } from '@shared/printNeutral';
import { sessionStore, updateEdit, useSession } from '../state/session';
import { tz } from '../i18n';

export function NeutralPicker({raw = false, disabled = false}: {raw?:boolean; disabled?:boolean}) {
  const [open, setOpen] = useState(false);
  const sid = useSession(s => s.engineSession);
  const path = useSession(s => s.selection);
  const supported = useSession(s => !raw || !!s.hello?.methods?.includes('neutral_pick'));
  const available = useSession(s => raw ? s.frameKind === 'raw' && !s.sidecar.decode.exposurePair : !!s.imageVersion && !!frameImages.print);
  return <>
    <button type="button" className="btn" disabled={disabled || !available || !supported || !sid} onClick={()=>setOpen(true)}>
      {tz('Pick neutral grey…', '吸取中性灰…')}
    </button>
    {open && sid && path && <PickDialog key={sid} raw={raw} sid={sid} path={path} close={()=>setOpen(false)}/>}
  </>;
}

function PickDialog({raw, sid, path, close}: {raw:boolean; sid:string; path:string; close:()=>void}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(()=>{ dialog.current?.showModal(); }, []);
  const [source, setSource] = useState<{url:string; image:RgbaImage} | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [point, setPoint] = useState({x:.5, y:.5});
  useEffect(() => {
    let dead = false, url: string | null = null;
    async function load() {
      const image = raw ? await host().neutralPreview(sid) : frameImages.print;
      if (!image || dead) return;
      url = await rgbaToURL(image, 1600);
      if (!url) throw new Error(tz('Cannot display the sampling preview.', '无法显示取样预览。'));
      if (dead) URL.revokeObjectURL(url);
      else setSource({url, image});
    }
    void load().catch(e=>{if (!dead) setError(String(e.message || e));});
    return () => {dead = true; if (url) URL.revokeObjectURL(url); if (raw) void host().releaseNeutral(sid).catch(()=>{});};
  }, [raw, sid]);
  async function pick(x:number, y:number) {
    if (!source || busy) return;
    setPoint({x,y}); setBusy(true); setError('');
    try {
      const balance = raw ? await host().neutralPick(sid,x,y) : printNeutral(source.image,x,y);
      if (!balance) throw new Error(tz('Choose a brighter neutral patch.', '请选择更明亮的中性灰区域。'));
      const s = sessionStore.getState();
      if (s.selection !== path || s.engineSession !== sid) return;
      updateEdit(e => raw ? {...e, decode:{...e.decode, whiteBalance:'Custom', tintAsShot:false, ...balance}} :
        {...e, adjustments:{...e.adjustments,...balance}}, tz('Pick neutral grey','吸取中性灰'));
      close();
    } catch (e) {setError(e instanceof Error ? e.message : String(e));}
    finally {setBusy(false);}
  }
  const title = raw ? tz('Sample the RAW original','在 RAW 原片上取样') : tz('Sample the developed print','在冲洗后的成片上取样');
  return <dialog ref={dialog} className="neutral-dialog" aria-label={title} onCancel={e=>{e.preventDefault();if(!busy)close();}}>
      <div className="dlg-head"><strong>{title}</strong><button autoFocus className="btn" disabled={busy} onClick={close}>{tz('Close','关闭')}</button></div>
      {source ? <button type="button" className="neutral-image" disabled={busy}
        aria-label={tz('Select a neutral point. Use the arrow keys then Enter to sample.','选择中性灰点。可用方向键移动，按回车取样。')}
        onClick={e=>{const r=e.currentTarget.getBoundingClientRect(); if(e.detail) void pick((e.clientX-r.left)/r.width,(e.clientY-r.top)/r.height); else void pick(point.x,point.y);}}
        onKeyDown={e=>{
          const dx=e.key==='ArrowRight'?1:e.key==='ArrowLeft'?-1:0, dy=e.key==='ArrowDown'?1:e.key==='ArrowUp'?-1:0;
          if(dx || dy){e.preventDefault();e.stopPropagation();setPoint(p=>({x:Math.max(0,Math.min(1,p.x+.01*dx)),y:Math.max(0,Math.min(1,p.y+.01*dy))}));}
        }}>
        <img alt={title} src={source.url}/><span className="neutral-cross" style={{left:point.x*100+'%',top:point.y*100+'%'}}/>
      </button> : !error && <p>{tz('Preparing sampling preview…','正在准备取样预览…')}</p>}
      {error && <p role="alert">{error}</p>}
  </dialog>;
}
