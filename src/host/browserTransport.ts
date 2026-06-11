import {lensFiles,resolveLCP} from '../native/lcp';
import type {ProbeResult} from '@shared/protocol';
import { originalPath } from '../platform/library';
import { registerFields } from '../native/options';
import type { SchemaField } from '@shared/protocol';
import { decodeFrame } from '@shared/framing';
import type { HelloResult, HostState, ResponseHeader } from '@shared/protocol';
import { HostCallError, type RequestOptions, type Transport } from './transport';
import { api, downloadFile, ensureOriginal, forgetWorkspace, onExpired, uploadBlob } from './workspace';

import {isShareOutput} from '../platform/shareFiles';

const writes = new Set(['write_image', 'export_image', 'export_cube', 'export_di']);
const asyncMethods = new Set(['open', 'redecode', 'thumbnail', 'solve', 'scene_latitude', 'neutral_pick', 'find_repairs', 'hdr_preview', 'render', 'preview_stock_lut', ...writes]);
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export function browserTransport(): Transport {
  let state: HostState = { phase: 'starting' };
  let connecting: Promise<HostState> | undefined;
  const listeners = new Set<(state: HostState) => void>();
  const events = new Set<(event: Record<string, unknown>) => void>();
  let seq = 0;
  const sessionPaths=new Map<string,string>();
  const probeCache=new Map<string,ProbeResult>();
  function publish(next: HostState) { state = next; for (const listener of listeners) listener(next); }
  onExpired(() => {
    connecting = undefined;
    sessionPaths.clear();probeCache.clear();
    publish({ phase: 'failed', reason: 'The render workspace expired. Reconnect to restore your photograph and edits.' });
  });
  async function rpc(method: string, params: Record<string, unknown>, options: RequestOptions = {}) {
    if (['open', 'thumbnail', 'probe'].includes(method)) {
      const path = originalPath(String(params.path));
      params = { ...params, path };
      await ensureOriginal(path);
    }
    if (typeof params.source_path === 'string') params = { ...params, source_path: originalPath(params.source_path) };
    if (params.decode && typeof params.decode === 'object' && 'base_marks' in params.decode) {
      const {prepareBaseMarks} = await import('../native/baseWatermarks');
      params={...params,decode:await prepareBaseMarks(params.decode as Record<string,unknown>)};
    }
    const decode = params.decode as { pair?: { second: string }; double?: { second: string } } | undefined;
    for (const key of ['pair','double'] as const) {
      const part = decode?.[key];
      if (!part?.second) continue;
      const second = originalPath(part.second);
      params = {...params, decode: {...(params.decode as typeof decode), [key]: {...part, second}}};
      await ensureOriginal(second);
    }
    if(params.decode && typeof params.decode==='object'){
      const path=typeof params.path==='string' ? params.path : sessionPaths.get(String(params.session));
      const files=await lensFiles();
      if(files.length && path){
        async function lensDecode(source:string,d:Record<string,unknown>){
          if(!d.lens_correction)return d;
          const cached=probeCache.get(source);
          const probe=cached?.metadata?.lens_metadata_read ? cached : (await rpc('probe',{path:source,lens_metadata:true})).result as unknown as ProbeResult;
          const lcp=resolveLCP(files,probe,(d.lens as object)??{});
          return lcp ? {...d,lcp,lens_correction:false} : d;
        }
        let d=await lensDecode(path,params.decode as Record<string,unknown>);
        for(const mode of ['pair','double']){
          const pair=d[mode] as {second:string;second_decode?:Record<string,unknown>}|undefined;
          if(pair?.second_decode)d={...d,[mode]:{...pair,second_decode:await lensDecode(pair.second,pair.second_decode)}};
        }
        params={...params,decode:d};
      }
    }
    const timeout=AbortSignal.timeout(options.timeoutMs??180_000);
    const signal=options.signal ? AbortSignal.any([options.signal,timeout]) : timeout;
    signal.throwIfAborted();
    const writing=writes.has(method) && !!options.signal;
    const destination=String(params.path);
    async function stage(action:string, token?:string){
      return (await api('export-stage',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({action,stage:token,target:destination,overwrite:params.overwrite})})).json();
    }
    let pending:string|undefined;
    const progress=options.signal && method==='render' ? crypto.randomUUID() : undefined;
    const cancel=()=>{if(progress)void rpc('cancel',{session:params.session,progress_id:progress}).catch(()=>{});};
    if(progress){params={...params,progress_id:progress};signal.addEventListener('abort',cancel,{once:true});}
    try{
      if(writing){
        pending=String((await stage('begin')).stage);
        params={...params,path:pending};
        signal.throwIfAborted();
      }
      const query = new URLSearchParams();
      if (asyncMethods.has(method)) query.set('async', '1');
      if (options.payload?.byteLength) {
        const bytes = options.payload;
        const blob = new Blob([bytes as Uint8Array<ArrayBuffer>]);
        query.set('blob', await uploadBlob(blob,signal));
      }

      let response = await api('host/' + method + '?' + query, { method: 'POST', body: JSON.stringify(params), headers: { 'Content-Type': 'application/json' }, signal });
      if (response.status === 202) {
        const job = await response.json();
        let delay = 75;
        do {
          await pause(delay);
          delay = Math.min(700, delay * 1.5);
          response = await api('job?' + new URLSearchParams({ id: job.id }), { signal });
          if (events.size && response.status === 202) {
            const progress = await (await api('events?after=' + seq, { signal })).json();
            for (const event of progress.events) if (event.seq > seq) {
              seq = event.seq;
              for (const cb of events) cb(event);
            }
          }
        } while (response.status === 202);
      }
      const frame = decodeFrame(new Uint8Array(await response.arrayBuffer()));
      const header = frame.header as ResponseHeader;
      if (!header.ok) throw new HostCallError(method, header.error.code, header.error.message);
      if(method==='probe')probeCache.set(String(params.path),header.result as unknown as ProbeResult);
      if(method==='open')sessionPaths.set(String(header.result.session),String(params.path));
      if(method==='close')sessionPaths.delete(String(params.session));
      if(writes.has(method)){
        signal.throwIfAborted();
        if(!isShareOutput(destination))await downloadFile(destination,params.overwrite===true,String(header.result.path),signal);
        else signal.throwIfAborted();
        if(pending){await stage('commit',pending);pending=undefined;}
        header.result.path=destination;
      }
      return { result: header.result, payload: frame.payload };
    }finally{
      signal.removeEventListener('abort',cancel);
      if(pending)await stage('discard',pending).catch(()=>{});
    }
  }
  function connect() {
    if (state.phase === 'ready') return Promise.resolve(state);
    return connecting ??= (async () => {
      try {
        let hello;
        try { hello = await rpc('hello', {}); }
        catch (error) {
          // A resumed browser tab can carry a token for an expired container.
          if (!(error instanceof HostCallError && error.code === 'workspace_expired')) throw error;
          hello = await rpc('hello', {});
        }
        const {settingsStore}=await import('../state/settings');
        const budget=settingsStore.getState().workingBudgetGB;
        if(budget!==2)await api('storage',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({limit_gb:budget})}).catch(()=>{});
        const schema = await rpc('params_schema', {});
        registerFields(schema.result.fields as SchemaField[]);
        publish({ phase: 'ready', hello: hello.result as unknown as HelloResult });
      } catch (error) { publish({ phase: 'failed', reason: (error as Error).message }); }
      return state;
    })().finally(() => { connecting = undefined; });
  }
  return {
    kind: 'browser', request: rpc, state: connect,
    onState(cb) { listeners.add(cb); return () => listeners.delete(cb); },
    onEvent(cb) { events.add(cb); return () => events.delete(cb); },
    async restart() {
      publish({ phase: 'restarting', reason: 'Reconnecting', attempt: 1 });
      await api('session', { method: 'DELETE' }).catch(() => {});
      forgetWorkspace(); connecting = undefined; seq = 0;
      await connect();
    },
    async diagnostics() { return state; },
  };
}
