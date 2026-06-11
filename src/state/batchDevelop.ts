import { decodeSidecar, encodeSidecar, type Sidecar } from '@shared/sidecar';
import { filmFormatMM, jsonEqual } from '@shared/params';
import { cameraAxes, isRawPath } from '@shared/whiteBalance';
import { host } from '../host/client';
import { frameDecode, frameWire } from '../native/frame';
import { initialCameraCrop } from '../native/cameraCrop';
import { activeEntry } from '../platform/library';
import { platform } from '../platform';
import { splitHistory } from './editHistory';
import { rgbaToURL } from './frames';
import { flushSave, newFrameSidecar, sessionStore } from './session';
import { thumbs } from './thumbs';
import {readThumb,thumbnailSignature} from './thumbnailStore';

/** Preserve all human edits. Compare the actual serialised settings, including older unmodelled keys. */
export function batchUnedited(edit: Sidecar, born: Sidecar) {
  const axes = cameraAxes(edit.decode);
  const edge = edit.params.filmEdge, initial = born.params.filmEdge;
  const comparable: Sidecar = {...edit, decoder:born.decoder, schemaVersion:born.schemaVersion,
    state:born.state, solvedEV:born.solvedEV, placementNeedsFit:false,
    decode:{...edit.decode, ...(axes.temp ? {temperature:born.decode.temperature}:{}), ...(axes.tint ? {tint:born.decode.tint}:{})},
    params:{...edit.params, filmFormatMM:born.params.filmFormatMM,filmEdge:{...edge,frameSeed:initial.frameSeed,cameraSeed:initial.cameraSeed,seeded:initial.seeded}}};
  const serial = (s: Sidecar) => {
    const {frameSeed, source, rawExposureFacts, cameraCropRead, cameraCropReadVersion, ...settings} = encodeSidecar(s);
    return JSON.parse(JSON.stringify(settings));
  };
  return !edit.decode.exposurePair && jsonEqual(serial(comparable),serial(born));
}

interface BatchResult {running:boolean;stopping:boolean;total:number;completed:number;developed:number;skipped:number;failures:{path:string;reason:string}[]}
const initial:BatchResult={running:false,stopping:false,total:0,completed:0,developed:0,skipped:0,failures:[]};
let result=initial, currentRender:{sid:string;progressId:string}|undefined;
const listeners=new Set<()=>void>();
export const getBatchDevelop=()=>result;
export const batchDevelopActive=()=>result.running;
export function subscribeBatchDevelop(listener:()=>void){listeners.add(listener);return ()=>{listeners.delete(listener);};}
function publish(delta:Partial<BatchResult>){result={...result,...delta};for(const listener of listeners)listener();}
export function stopBatchDevelop(){
  if(!result.running)return;
  publish({stopping:true});
  if(currentRender)void host().cancel(currentRender.sid,currentRender.progressId).catch(()=>{});
}

async function usableEdit(path:string){
  if(!await activeEntry(path))return {skip:'missing'} as const;
  const record=await platform().sidecarLoad(path,true),{edit:raw,history}=splitHistory(record);
  const state=sessionStore.getState(),open=state.selection===path,timeline=open?state:history;
  if(path.includes('/compositions/'))return {skip:'composite'} as const;
  if(timeline.undo.length||timeline.redo.length||timeline.earlier)return {skip:'edited'} as const;
  if(open && (state.developing||state.redecoding))return {skip:'open'} as const;
  const stored=open?state.sidecar:raw?decodeSidecar(raw):undefined;
  const born=await initialCameraCrop(path,newFrameSidecar(path)),edit=stored?await initialCameraCrop(path,stored):born;
  if(!batchUnedited(edit,born))return {skip:'edited'} as const;
  if(edit.state==='processed'){
    if(thumbs.hasPrint(path))return {skip:'developed'} as const;
    const cached=await readThumb(path,thumbnailSignature(edit)).catch(()=>undefined);
    if(cached){URL.revokeObjectURL(cached.url);return {skip:'developed'} as const;}
  }
  return {record,history,open,stored,edit};
}

export async function countBatchDevelop(paths:string[],signal:AbortSignal){
  let ready=0,skipped=0,failed=0;
  const reasons={missing:0,composite:0,edited:0,open:0,developed:0};
  for(const path of new Set(paths)){
    signal.throwIfAborted();
    try{
      const item=await usableEdit(path);
      if('skip' in item && item.skip){skipped++;reasons[item.skip]++;}else ready++;
    }catch{failed++;}
  }
  return {ready,skipped,failed,reasons};
}

export async function batchDevelop(paths:string[]){
  if(result.running||sessionStore.getState().batchExporting)return;
  const targets=[...new Set(paths)];
  publish({...initial,total:targets.length,running:true});
  const client=host(),api=platform();
  try{
    await flushSave();
    for(const path of targets){
      if(result.stopping)break;
      let sid:string|undefined,url:string|null= null;
      try{
        const item=await usableEdit(path);
        if('skip' in item){publish({skipped:result.skipped+1});continue;}
        const {record,history,stored,edit,open}=item;
        if(result.stopping)break;
        const state=sessionStore.getState();
        const active=await client.open(path,frameWire(edit,state.gate),frameDecode(edit,isRawPath(path)));
        sid=active.session;
        if(result.stopping)break;
        const p=edit.params,aspect=Math.max(active.width,active.height)/Math.min(active.width,active.height);
        const params={...p,filmFormatMM:filmFormatMM(p.filmSide,p.sideLengthMM,aspect,1,p.filmFrame)};
        await client.setParams(sid,frameWire({...edit,params},state.gate,undefined,false,{metadata:active.metadata}));
        if(result.stopping)break;
        currentRender={sid,progressId:crypto.randomUUID()};
        const image=await client.render(sid,'full',{progressId:currentRender.progressId});
        currentRender=undefined;
        if(result.stopping)break;
        url=await rgbaToURL(image);
        if(!url)throw Error('Cannot store the developed preview');
        const present=await activeEntry(path), latest=await api.sidecarLoad(path,true);
        const current=sessionStore.getState();
        if(result.stopping)break;
        if(!jsonEqual(latest,record)||open!==(current.selection===path)||open&&current.sidecar!==stored||!present){
          publish({skipped:result.skipped+1});continue;
        }
        const developedEdit={...edit,params,state:'processed' as const};
        await api.sidecarSave(path,{...encodeSidecar(developedEdit,open?current.nativeSize:active),
          webEditHistory:open?{undo:current.undo,redo:current.redo,earlier:current.earlier}:history});
        if(open && sessionStore.getState().sidecar===stored)sessionStore.setState({sidecar:developedEdit});
        thumbs.setPrint(path,url,true,developedEdit);url=null;
        publish({developed:result.developed+1});
      }catch(error){
        if(!result.stopping)publish({failures:[...result.failures,{path,reason:String(error)}]});
      }finally{
        if(url)URL.revokeObjectURL(url);
        currentRender=undefined;
        if(sid)await client.close(sid).catch(()=>{});
        publish({completed:result.developed+result.skipped+result.failures.length});
      }
    }
  }finally{publish({running:false});}
}
