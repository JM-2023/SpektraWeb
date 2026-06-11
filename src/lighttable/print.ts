import {resolveFinishedContext} from '../native/finishedGeometry';
import {drawnAdjustments} from '../native/drawnAdjustments';
import { host } from '../host/client';
import { newFrameSidecar, sessionStore } from '../state/session';
import { finishPixels } from '../export/processPixels';
import { activeMarks } from '../native/watermarks';
import { outputSize } from '@shared/geometry';
import { withNativeFrame } from '../native/frame';
import {hostFilmTurns} from '../native/film';
import {exposureStops} from '../native/options';
import { SRGB_MID_GREY } from '@shared/adjustments';
import { loadLUT } from '../lut/library';
import { platform, type FileEntry } from '../platform';
import {library,originalPath,photoMetadata} from '../platform/library';
import type {CatalogueNotes} from '../library/catalog';
import type {Table,FilmDates} from './model';
import { decodeSidecar } from '@shared/sidecar';
import { settingsStore } from '../state/settings';
import { tz } from '../i18n';

type PrintEntry=Pick<FileEntry,'path'|'mtime_ms'>;

export async function filmDates(table:Table) {
  const [entries,source,facts]=await Promise.all([library(true),platform().storeRead('Library','notes.json'),photoMetadata()]);
  const notes=source as CatalogueNotes|null;
  const byPath=new Map(entries.map(entry=>[entry.path,entry]));
  const dates=new Map<string,FilmDates>();
  for(const film of table.items){
    const entry=byPath.get(film.path);
    if(!entry)continue;
    const info=notes?.photos[film.path]?.info;
    const stamp=film.captured ?? facts[originalPath(film.path)]?.datetime_original ?? info?.datetime_original;
    const exif=Date.parse(stamp?.replace(/^(\d{4}):(\d{2}):(\d{2})/,'$1-$2-$3').replace(' ','T')??'');
    const imported=info?.imported!=null?info.imported*1000:entry.importedAt??entry.mtime_ms;
    const captured=info?.captured!=null?info.captured*1000:Number.isFinite(exif)?exif:entry.mtime_ms;
    dates.set(film.path,{captured,imported});
  }
  return dates;
}
async function tableSource(entry?:PrintEntry) {
  const state=sessionStore.getState();
  const path=entry?.path??state.selection;
  if(!path) throw Error(tz('Choose a photograph.','请选择照片。'));
  const current=path===state.selection;
  const raw=current?null:await platform().sidecarLoad(path);
  const edit=current?state.sidecar:raw?decodeSidecar(raw):newFrameSidecar(path);
  const adjustments=drawnAdjustments(edit.adjustments,edit);
  const lut=adjustments.enabled ? await loadLUT(adjustments.lut) : undefined;
  const prefs=settingsStore.getState();
  const {raw:_,...fields}=edit;
  const pair=edit.decode.exposurePair;
  const modernDouble=pair?.mode==='double' && pair.doubleVersion===2;
  // Only these previously cached prints measured the first source instead of the combined frame.
  const input=JSON.stringify([fields,edit.raw.frameSeed,entry?.mtime_ms??state.frames.find(f=>f.path===path)?.mtime_ms,
    lut?.id,prefs.edrByDefault,prefs.hdrByDefault,...(modernDouble?['double-frame-mm-v2']:[])]);
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(input));
  const signature=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
  return {path,edit,adjustments,signature,modernDouble};
}
export async function tablePrintSignature(entry:PrintEntry){return (await tableSource(entry)).signature;}
export async function tablePrint(entry?:PrintEntry,previewEdge?:number,alone?:'first'|'second',signal?:AbortSignal) {
  const state=sessionStore.getState();
  const {path,edit:stored,adjustments,signature}=await tableSource(entry);
  const pair=stored.decode.exposurePair;
  const edit=alone && pair?.mode==='double' && pair.doubleVersion!==2 ? {...stored,decode:{...stored.decode,
    exposurePair:{...pair,...exposureStops(pair),doubleVersion:2 as const}}} : stored;
  const modernDouble=edit.decode.exposurePair?.mode==='double' && edit.decode.exposurePair.doubleVersion===2;
  signal?.throwIfAborted();
  const sourcePath=edit.decode.exposurePair?.first??path;
  const probe=await host().probe(sourcePath);
  const native=probe;
  const facts={metadata:probe.metadata,modified:state.frames.find(f=>f.path===sourcePath)?.mtime_ms??entry?.mtime_ms,stockName:state.catalog.stock(edit.params.filmStock)?.name};
  return withNativeFrame(path, edit, state.gate, async session => {
    const params=edit.params;
    if(previewEdge)await host().setParams(session,{preview_long_edge:Math.min(8192,Math.max(800,previewEdge))});
    const {result,payload}=await host().transport.request('render',{session,tier:previewEdge?'live':'full',format:'rgba16',display:'display-p3'},{timeoutMs:1_800_000,signal});
    signal?.throwIfAborted();
    const info=result.image as {width:number;height:number;row_bytes:number};
    if(info.row_bytes!==info.width*8 || payload.byteLength!==info.row_bytes*info.height) throw new Error(tz('Unexpected render dimensions.','渲染尺寸异常。'));
    const source=new Uint16Array(payload.buffer.slice(payload.byteOffset,payload.byteOffset+payload.byteLength));
    const display=outputSize(edit.printCrop, info);
    const uncut=modernDouble?info:native;
    let scaleMM=params.filmFormatMM / Math.max(uncut.width,uncut.height);
    if(!edit.filmOff && params.filmEdge.active) {
      const {result:layout}=await host().transport.request('overscan_geometry',{session});
      if(!layout.valid || !Number.isFinite(layout.mm_per_px) || Number(layout.mm_per_px)<=0) throw new Error(tz('The engine could not measure this film edge.','引擎未能测量这张片边。'));
      const edge=params.filmEdge;
      const turned=(!edit.decode.exposurePair || modernDouble) && hostFilmTurns(edge.format,edge.turn)%2;
      scaleMM=Number(layout.mm_per_px)*Number(turned?layout.canvas_h:layout.canvas_w)/info.width;
    } else if(edit.decode.exposurePair?.mode==='pair') {
      // A 135 half-frame pair spans two 18 mm gates and the 1 mm gap.
      scaleMM=(36+(edit.decode.exposurePair.spacing ?? 1))/Math.max(info.width,info.height);
    }
    const k=Math.min(1,(previewEdge??8224)/Math.max(display.width,display.height));
    const out={width:Math.max(1,Math.round(display.width*k)),height:Math.max(1,Math.round(display.height*k))};
    const pixels=await finishPixels(source,info,edit.printCrop,adjustments,out,SRGB_MID_GREY,undefined,await resolveFinishedContext(edit,native,session,path),activeMarks(edit,'full'));
    const canvas=document.createElement('canvas');canvas.width=out.width;canvas.height=out.height;
    const ctx=canvas.getContext('2d', {colorSpace: 'display-p3'});
    if(!ctx) throw new Error(tz('The browser cannot create the contact print.','浏览器无法生成印样。'));
    const data=new ImageData(out.width,out.height,{colorSpace:'display-p3'});
    for(let i=0;i<pixels.length;i++) data.data[i]=Math.round(pixels[i]!/257);
    ctx.putImageData(data,0,0);
    const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error(tz('Could not encode the print.','印样编码失败。'))),'image/png'));
    return {blob,path,signature,captured:probe.metadata?.datetime_original,width:display.width*scaleMM,height:display.height*scaleMM};
  }, facts,alone?previewEdge:undefined,signal,alone);
}
