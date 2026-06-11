import * as Dialog from '@radix-ui/react-dialog';
import {useEffect,useState,useSyncExternalStore} from 'react';
import {tz} from '../i18n';
import {batchDevelop,countBatchDevelop,getBatchDevelop,stopBatchDevelop,subscribeBatchDevelop} from '../state/batchDevelop';
import {useSession} from '../state/session';

interface Props {selected:string[];collection?:{name:string;paths:string[]};catalog:{name:string;paths:string[]}}
export function BatchDevelopControls({selected,collection,catalog}:Props){
  const [open,setOpen]=useState(false),[scope,setScope]=useState<'selection'|'collection'|'catalog'>('selection');
  const [counts,setCounts]=useState<Awaited<ReturnType<typeof countBatchDevelop>>>(),[error,setError]=useState('');
  const result=useSyncExternalStore(subscribeBatchDevelop,getBatchDevelop);
  const exporting=useSession(s=>s.batchExporting);
  const paths=scope==='selection'?selected:scope==='collection'?collection?.paths??[]:catalog.paths;
  const key=JSON.stringify(paths);
  useEffect(()=>{
    if(!open)return;
    const controller=new AbortController();setCounts(undefined);setError('');
    void countBatchDevelop(JSON.parse(key),controller.signal).then(value=>{
      if(!controller.signal.aborted)setCounts(value);
    }).catch(e=>{if(!controller.signal.aborted)setError(String(e));});
    return ()=>controller.abort();
  },[open,key]);
  function run(p:string[]){setOpen(false);void batchDevelop(p).catch(e=>setError(String(e)));}
  return <div className="catalog-actions">
    <Dialog.Root open={open} onOpenChange={value=>{if(value)setScope(selected.length?'selection':collection?'collection':'catalog');setOpen(value);}}>
      <Dialog.Trigger asChild><button className="btn" disabled={result.running || exporting || !catalog.paths.length}>{tz('Develop with defaults','使用默认设置冲洗')}</button></Dialog.Trigger>
      <Dialog.Portal><Dialog.Overlay className="dialog-overlay"/><Dialog.Content className="dialog">
        <Dialog.Title>{tz('Develop with defaults','使用默认设置冲洗')}</Dialog.Title>
        <Dialog.Description>{tz('Choose photographs to develop. Existing edits are kept.','选择要冲洗的照片，保留已有编辑。')}</Dialog.Description>
        <select aria-label={tz('Scope','范围')} value={scope} onChange={e=>setScope(e.target.value as typeof scope)}>
          {!!selected.length&&<option value="selection">{tz('Selected photographs','选中的照片')} · {selected.length}</option>}
          {collection&&<option value="collection">{collection.name} · {collection.paths.length}</option>}
          <option value="catalog">{catalog.name} · {catalog.paths.length}</option>
        </select>
        <p role="status">{counts?tz('{ready} to develop · {skip} skipped · {fail} unreadable','待冲洗 {ready} · 跳过 {skip} · 无法读取 {fail}',{ready:counts.ready,skip:counts.skipped,fail:counts.failed}):tz('Counting…','正在统计…')}</p>
        {counts&&counts.skipped>0&&<ul>{([
          ['edited',tz('Edited photographs','已编辑的照片')],['developed',tz('Already developed','已经冲洗')],
          ['composite',tz('Compositions','组合照片')],['open',tz('Developing now','正在冲洗')],
          ['missing',tz('Missing photographs','缺少的照片')],
        ] as const).filter(([reason])=>counts.reasons[reason]>0).map(([reason,title])=><li key={reason}>{title} · {counts.reasons[reason]}</li>)}</ul>}
        <div className="dialog-actions"><Dialog.Close asChild><button className="btn">{tz('Cancel','取消')}</button></Dialog.Close>
          <button className="btn primary" disabled={!counts||(!counts.ready&&!counts.failed)||exporting} onClick={()=>run(paths)}>{tz('Develop','冲洗')}</button></div>
      </Dialog.Content></Dialog.Portal>
    </Dialog.Root>
    {result.total>0&&<span role="status">{tz("{n}/{total} · {done} developed · {skip} skipped · {fail} failed","已处理 {n}/{total} · 已冲洗 {done} · 跳过 {skip} · 失败 {fail}",{n:result.completed,total:result.total,done:result.developed,skip:result.skipped,fail:result.failures.length})}</span>}
    {!result.running&&result.stopping&&<span role="status">{tz('Stopped · {n} remaining','已停止 · 剩余 {n}',{n:result.total-result.completed})}</span>}
    {result.running&&<button className="btn" disabled={result.stopping} onClick={stopBatchDevelop}>{tz('Stop','停止')}</button>}
    {!result.running&&result.failures.length>0&&<details><summary>{tz('Review failed photographs','查看失败照片')}</summary>
      <ul>{result.failures.map(f=><li key={f.path}>{f.path.split('/').at(-1)} · {f.reason}</li>)}</ul>
      <button className="btn" disabled={exporting} onClick={()=>run(result.failures.map(f=>f.path))}>{tz('Try again','重试')}</button></details>}
    {error&&<span role="alert">{error}</span>}
  </div>;
}
