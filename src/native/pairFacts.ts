import type {Sidecar} from '@shared/sidecar';
import {host} from '../host/client';
import {library} from '../platform/library';
import type {FrameFacts} from './film';

const loaded=new Map<string,FrameFacts>();
const pending=new Map<string,Promise<void>>();
export const secondFrameFacts=(path:string)=>loaded.get(path);

/** Both holes use the date back attached to the pair, but each photograph supplies its own EXIF. */
export async function loadPairDates(edit:Sidecar) {
  const pair=edit.decode.exposurePair;
  if (pair?.mode!=='pair' || !edit.params.dateBack.active || loaded.has(pair.second)) return;
  const path=pair.second;
  let task=pending.get(path);
  if (!task) {
    task=Promise.all([host().probe(path),library()]).then(([probe,rows])=>{
      loaded.set(path,{metadata:probe.metadata,modified:rows.find(f=>f.path===path)?.mtime_ms});
    }).finally(()=>pending.delete(path));
    pending.set(path,task);
  }
  await task;
}
