import { useEffect, useRef, useState } from 'react';
import { tz } from '../i18n';
import { host } from '../host/client';
import { frameWire, frameDecode } from '../native/frame';
import { rgbaToURL } from '../state/frames';
import { frameFacts, sessionStore } from '../state/session';
import { isRawPath } from '@shared/whiteBalance';
import type { StockRow } from './StockList';
import { platform } from '../platform';

const favourites = 'favourite-stocks.json';
// URLs belong to the cache. No more than one card request at a time per open grid.
const cache = new Map<string,string>();
function remember(key: string, url: string) {
  const prior = cache.get(key);
  if (prior) URL.revokeObjectURL(prior);
  cache.delete(key); cache.set(key,url);
  while (cache.size > 256) {
    const [old,value] = cache.entries().next().value!;
    cache.delete(old); URL.revokeObjectURL(value);
  }
}

interface Props {
  rows: StockRow[]; film: boolean; selected: string;
  close: () => void; pick: (id:string) => void;
}

export function StockPreviews({rows,film,selected,close,pick}: Props) {
  const dialog = useRef<HTMLDialogElement>(null), grid = useRef<HTMLDivElement>(null);
  const [source] = useState(() => sessionStore.getState());
  const [urls,setURLs] = useState<Record<string,string>>({});
  const [errors,setErrors] = useState<Record<string,string>>({});
  const [stars,setStars] = useState<string[]>([]), [filtered,setFiltered] = useState(false);
  const [loaded,setLoaded] = useState(false), [saving,setSaving] = useState(false), [error,setError] = useState('');
  const [retry,setRetry] = useState(0);
  useEffect(() => {
    dialog.current?.showModal();
    let active=true;
    platform().storeRead('Develop',favourites).then(value=>{
      if (active) { setStars(Array.isArray(value)?value.filter(v=>typeof v==='string'):[]); setLoaded(true); }
    }).catch(e=>{if(active)setError(String(e));});
    return ()=>{active=false;};
  },[]);
  async function star(id:string) {
    const next=stars.includes(id)?stars.filter(x=>x!==id):[...stars,id];
    setSaving(true);
    try { await platform().storeWrite('Develop',favourites,next); setStars(next); }
    catch(e){setError(String(e));} finally {setSaving(false);}
  }
  useEffect(()=>{
    const root=grid.current, path=source.sidecar.decode.exposurePair?.first??source.selection;
    if(!root || !path) return;
    const todo=new Set<string>(), attempted=new Set<string>();
    let disposed=false, running=false, sid:string|undefined;
    const client=host(), sidecar=source.sidecar;
    const decode=frameDecode(sidecar,isRawPath(path));
    const facts=frameFacts(source);
    async function drain(){
      if (running || disposed) return;
      running=true;
      try {
        while(!disposed && todo.size){
          const id=todo.values().next().value!;
          todo.delete(id); if(attempted.has(id))continue;
          attempted.add(id);
          const params=film ? source.catalog.loadFilm(sidecar.params,id) : {...sidecar.params,
            ...(id==='__positive'?{scanFilm:true,digitalIntermediate:false}:id==='__digital'?{scanFilm:false,digitalIntermediate:true}:
              {printStock:id,scanFilm:false,digitalIntermediate:false})};
          const wire=frameWire({...sidecar,params},source.gate,800,false,{...facts,stockName:source.catalog.stock(params.filmStock)?.name});
          const key=JSON.stringify([path,decode,wire]);
          let url=cache.get(key);
          try {
            if(!url){
              if (!sid) sid=(await client.open(path!,wire,decode)).session;
              else await client.setParams(sid,wire);
              if(disposed)break;
              const rendered=await client.render(sid,'live');
              const made=await rgbaToURL(rendered,360);
              if(!made)throw Error(tz('Could not display this preview.','无法显示预览。'));
              url=made; remember(key,url);
            }
            if(!disposed)setURLs(prev=>({...prev,[id]:url!}));
          }catch(e){if(!disposed)setErrors(prev=>({...prev,[id]:String(e)}));}
        }
      }finally{
        running=false;
        if(disposed && sid) { const id=sid; sid=undefined; await client.close(id).catch(()=>{}); }
      }
    }
    const observer=new IntersectionObserver(entries=>{
      for (const e of entries) {
        const id=(e.target as HTMLElement).dataset.stockPreview!;
        if (e.isIntersecting)todo.add(id); else todo.delete(id);
      }
      void drain();
    },{root});
    root.querySelectorAll('[data-stock-preview]').forEach(el=>observer.observe(el));
    return ()=>{
      disposed=true; observer.disconnect(); todo.clear();
      if(!running && sid) void client.close(sid).catch(()=>{});
    };
  },[source,film,filtered,stars,retry]);
  return <dialog className="stock-previews" ref={dialog} onCancel={e=>{e.preventDefault();close();}} aria-label={film?tz('Film previews','胶片预览'):tz('Paper previews','相纸预览')}>
    <header><h3>{film?tz('Film previews','胶片预览'):tz('Paper previews','相纸预览')}</h3>
      <label><input type="checkbox" checked={filtered} onChange={e=>setFiltered(e.target.checked)}/>{tz('Favourites','收藏')}</label>
      <button className="btn" onClick={close}>{tz('Close','关闭')}</button></header>
    <div className="stock-preview-grid" ref={grid}>{rows.filter(r=>!r.header&&(!filtered||stars.includes(r.id))).map(r=>
      <article key={r.id} data-stock-preview={r.disabled?undefined:r.id} className={selected===r.id?'chosen':''}>
        <button className="stock-preview-pick" disabled={r.disabled} onClick={()=>{pick(r.id);close();}} title={r.reason??r.name}>
          <span className="stock-preview-image">{urls[r.id]?<img src={urls[r.id]} alt=""/>:errors[r.id]?tz('Preview unavailable','预览不可用'):r.disabled?'—':'…'}</span>
          <span>{r.name}</span></button>
        <button className="stock-star" disabled={!loaded||saving} aria-pressed={stars.includes(r.id)}
          aria-label={tz('Favourite','收藏')+' '+r.name} onClick={()=>void star(r.id)}>{stars.includes(r.id)?'★':'☆'}</button>
        {errors[r.id]&&<button className="btn" title={errors[r.id]} onClick={()=>{setErrors({});setRetry(v=>v+1);}}>{tz('Retry','重试')}</button>}
      </article>)}</div>{error&&<p role="alert">{error}</p>}
  </dialog>;
}
