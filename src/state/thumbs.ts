// thumbs.ts — the filmstrip's pictures: the host's `thumbnail` (the embedded
// preview) until the frame has been printed in this session, then the print.
// Uncropped on purpose (ARCHITECTURE §7.7): each surface applies geometry.

import {decodeSidecar,type Sidecar} from '@shared/sidecar';
import {platform} from '../platform';
import {readThumb,saveThumb,forgetThumbs,thumbnailSignature} from './thumbnailStore';
import { host } from '../host/client';
import { rgbaToURL } from './frames';

interface Entry {
  url: string;
  print: boolean;
  geometryBaked?: boolean;
}

const MAX_CONCURRENT = 2;

class ThumbCache {
  private map = new Map<string, Entry>();
  private queue: {path:string; token:symbol}[] = [];
  private pending = new Map<string,symbol>();
  private running = 0;
  private listeners = new Set<() => void>();
  private failed = new Set<string>();

  get(path: string): string | null {
    const e = this.map.get(path);
    if (e) return e.url;
    if (!this.pending.has(path) && !this.failed.has(path)) {
      const token=Symbol();
      this.pending.set(path,token);
      this.queue.push({path,token});
      this.pump();
    }
    return null;
  }

  hasPrint(path: string) { return !!this.map.get(path)?.print; }

  alreadyCropped(path: string) { return !!this.map.get(path)?.geometryBaked; }

  /** Discard just this variant, including work that began before its settings changed. */
  invalidate(path:string) {
    const old=this.map.get(path);
    if(old)URL.revokeObjectURL(old.url);
    this.map.delete(path);
    this.pending.delete(path);
    this.failed.delete(path);
    this.emit();
  }

  setPrint(path: string, url: string, geometryBaked = false, edit?:Sidecar) {
    const old = this.map.get(path);
    if (old) URL.revokeObjectURL(old.url);
    this.map.set(path, { url, print: true, geometryBaked });
    if(edit && typeof indexedDB!=='undefined'){
      void saveThumb(path,url,thumbnailSignature(edit),geometryBaked,()=>this.map.get(path)?.url===url).catch(()=>{});
    }
    this.emit();
  }

  async clearSaved(){
    this.reset();
    await forgetThumbs();
  }

  reset() {
    for (const e of this.map.values()) URL.revokeObjectURL(e.url);
    this.map.clear();
    this.queue = [];
    this.pending.clear();
    this.failed.clear();
    this.emit();
  }

  onChange(cb: () => void) {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit() {
    for (const l of this.listeners) l();
  }

  private pump() {
    while (this.running < MAX_CONCURRENT && this.queue.length) {
      const {path,token} = this.queue.shift()!;
      const current=()=>this.pending.get(path)===token;
      if(!current())continue;
      this.running++;
      void (async () => {
        try {
          const saved=await platform().sidecarLoad(path),edit=decodeSidecar(saved);
          const signature=thumbnailSignature(edit);
          const cached=await readThumb(path,signature).catch(()=>undefined);
          const developed=!!saved && edit.state!=='unprocessed';
          let url:string|null,geometryBaked=false;
          if(cached){url=cached.url;geometryBaked=cached.geometryBaked;}
          else if(path.includes('/compositions/')||developed){
            const [{tablePrint},{library}]=await Promise.all([import('../lighttable/print'),import('../platform/library')]);
            const entry=(await library(true)).find(e=>e.path===path);
            if(!entry)throw Error('The photograph is no longer in the library.');
            url=URL.createObjectURL((await tablePrint(entry,320)).blob);geometryBaked=true;
          }else url=await rgbaToURL(await host().thumbnail(path,320));
          if(!current() || this.map.get(path)?.print){
            if(url)URL.revokeObjectURL(url);
            return;
          }
          if(url){
            this.map.set(path,{url,print:!!cached||developed||path.includes('/compositions/'),geometryBaked});
            if(!cached&&geometryBaked)void saveThumb(path,url,signature,true,()=>this.map.get(path)?.url===url).catch(()=>{});
          }
          else this.failed.add(path);
        } catch {
          if(current())this.failed.add(path);
        } finally {
          if(current())this.pending.delete(path);
          this.running--;
          this.emit();
          this.pump();
        }
      })();
    }
  }
}

export const thumbs = new ThumbCache();
