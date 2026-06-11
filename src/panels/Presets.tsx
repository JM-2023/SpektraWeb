import { useEffect, useState } from 'react';
import { PillMenu, Section } from '../controls/controls';
import { decodeFilmParams } from '@shared/params';
import { EDIT_GROUPS, applyClip, shownAspect, type ClipboardGroup, type EditGroup } from '@shared/clipboard';
import { decodeAdjustments } from '@shared/adjustments';
import { platform } from '../platform';
import { tz } from '../i18n';
import { setParams, updateEdit, useSession, sessionStore } from '../state/session';

import {COMBINATION_DECODE,COMBINATION_GROUPS,makeCombination,onPresetsImported,orderEditPresets,
  presetLUT,presetNow,printPresetAdjustments,printPresetTitle,samePresetTitle,storedPresetDates,updatePrintPreset,
  type DevelopPreset,type PrintPreset} from '../library/presets';
import {listTables,onTablesChanged} from '../lut/library';
import {markList} from '../native/watermarkLibrary';

function usePresetTitles() {
  const [available,setAvailable]=useState<Set<string>>();
  useEffect(()=>{
    let alive=true;
    const refresh=()=>void listTables().then(items=>{if(alive)setAvailable(new Set(items.map(i=>i.id)));}).catch(()=>{});
    refresh();const stop=onTablesChanged(refresh);return ()=>{alive=false;stop();};
  },[]);
  return (preset:DevelopPreset|PrintPreset)=>{
    const lut=presetLUT(preset);
    return lut && available && !available.has(lut.id) ? preset.title+' · '+tz('Missing LUT','缺少 LUT')+' '+lut.name : preset.title;
  };
}
export function PresetSection({groupLabel}:{groupLabel:(g:ClipboardGroup)=>string}) {
  const [items,setItems]=useState<DevelopPreset[]>([]), [id,setId]=useState('');
  const [creating,setCreating]=useState(false), [name,setName]=useState('');
  const [picked,setPicked]=useState<ClipboardGroup[]>([]);
  const [removed,setRemoved]=useState<{preset:DevelopPreset;index:number}>();
  const [error,setError]=useState(''), [ready,setReady]=useState(false), [busy,setBusy]=useState(false);
  const selection=useSession(s=>s.selection), titleFor=usePresetTitles();
  const chosen=items.find(p=>p?.id===id);
  useEffect(()=>{
    let alive=true;
    const reload=()=>void platform().storeRead('Develop','presets.json').then(value=>{
      if(!alive)return;
      if(Array.isArray(value))setItems(value);
      setReady(true);
    }).catch(e=>{if(alive)setError(String(e));});
    reload();const stop=onPresetsImported(reload);return ()=>{alive=false;stop();};
  },[]);
  const visible=items.filter(p=>p && typeof p.id==='string' && typeof p.title==='string' && p.params && typeof p.params==='object');
  async function store(next:DevelopPreset[], selected:string) {
    setBusy(true);
    try{await platform().storeWrite('Develop','presets.json',next);setItems(next);setId(selected);setError('');return true;}
    catch(e){setError(String(e));return false;}
    finally{setBusy(false);}
  }
  async function choose(p:DevelopPreset) {
    setId(p.id);
    // Early browser presets saved a complete set of film parameters.
    if(!p.clip){setParams(()=>decodeFilmParams(p.params));return;}
    try{
      const clip=p.clip.groups.includes('watermark') ? {...p.clip,availableMarks:(await markList()).map(m=>m.id)} : p.clip;
      const current=sessionStore.getState();
      if(current.selection===selection)updateEdit(s=>applyClip(clip,s,shownAspect(current.nativeSize,s)),p.title);
    }catch(e){setError(String(e));}
  }
  function checkedTitle(input:string, except?:string) {
    const title=Array.from(input.trim()).slice(0,80).join('');
    if(items.some(p=>p?.id!==except && typeof p?.title==='string' && p.title.localeCompare(title,undefined,{sensitivity:'accent'})===0)){
      setError(tz('A combination with this name already exists','已有同名编辑组合'));return '';
    }
    return title;
  }
  async function save(){
    const title=checkedTitle(name), s=sessionStore.getState();
    if(!title || !picked.length || !s.selection)return;
    const clip=makeCombination(s.sidecar,picked,shownAspect(s.nativeSize,s.sidecar));
    const entry={id:crypto.randomUUID(),title,params:clip.settings.params,clip};
    if(await store([...items,entry],entry.id))setCreating(false);
  }
  function toggle(groups:readonly ClipboardGroup[], checked:boolean){
    setPicked(p=>checked ? [...new Set([...p,...groups])] : p.filter(g=>!groups.includes(g)));
  }
  const row=(g:ClipboardGroup)=><label className="row" key={g}><input type="checkbox" checked={picked.includes(g)}
    onChange={e=>toggle([g],e.target.checked)}/>{groupLabel(g)}</label>;
  const decodeCount=COMBINATION_DECODE.filter(g=>picked.includes(g)).length;
  return <Section id="presets" title={tz('Edit combinations','编辑组合')}>
    <fieldset className="control-fields" disabled={!ready || busy || !selection}>
      <PillMenu fill value={id} disabled={!visible.length} options={[{value:'',label:tz('Choose preset','选择预设'),disabled:true},
        ...visible.map(p=>({value:p.id,label:titleFor(p)}))]} onChange={id=>{const p=visible.find(p=>p.id===id);if(p)void choose(p);}}/>
      {creating ? <div>
        <label className="row">{tz('Name','名称')}<input autoFocus maxLength={80} value={name} onChange={e=>setName(e.target.value)}/></label>
        {row('filmAndPaper')}
        <label className="row"><input type="checkbox" checked={decodeCount===COMBINATION_DECODE.length}
          ref={el=>{if(el)el.indeterminate=decodeCount>0 && decodeCount<COMBINATION_DECODE.length;}}
          onChange={e=>toggle(COMBINATION_DECODE,e.target.checked)}/>{tz('Decode','解码')}</label>
        <div style={{paddingLeft:14}}>{COMBINATION_DECODE.map(row)}</div>
        {row('format')}{row('filmEdgeAndDateBack')}{row('hdr')}
        <details><summary>{tz('Darkroom','暗房')}</summary>{row('enlarger')}{row('couplers')}{row('preflash')}</details>
        {row('light')}{row('curve')}{row('colour')}{row('lens')}
        <button className="btn" disabled={!name.trim() || !picked.length} onClick={()=>void save()}>{tz('Save preset','存为预设')}</button>
        <button className="btn" onClick={()=>setCreating(false)}>{tz('Cancel','取消')}</button>
      </div> : <div className="row" style={{flexWrap:'wrap'}}>
        <button className="btn" onClick={()=>{setName('');setPicked(COMBINATION_GROUPS.filter(g=>g!=='filmEdgeAndDateBack' && g!=='hdr'));setCreating(true);}}>{tz('Save as new','另存为新预设')}</button>
        {chosen && <>
          <button className="btn" onClick={()=>{const title=checkedTitle(window.prompt(tz('Rename preset','重命名预设'),chosen.title) ?? '',chosen.id);
            if(title)void store(items.map(p=>p===chosen?{...p,title}:p),id);}}>{tz('Rename','改名')}</button>
          <button className="btn" onClick={async()=>{const index=items.indexOf(chosen);
            if(await store(items.filter(p=>p!==chosen),''))setRemoved({preset:chosen,index});}}>{tz('Delete','删除')}</button></>}
        {removed && <button className="btn" onClick={async()=>{
          if(!checkedTitle(removed.preset.title) || items.some(p=>p?.id===removed.preset.id))return;
          const next=items.slice();next.splice(removed.index,0,removed.preset);
          if(await store(next,removed.preset.id))setRemoved(undefined);
        }}>{tz('Undo deletion','撤销删除')}</button>}
      </div>}
    </fieldset>{error && <p role="alert">{error}</p>}
  </Section>;
}


const groupName = (group: EditGroup) => ({
  light: tz('Light','光线'), curve: tz('Curve','曲线'), colour: tz('Colour','颜色'), lut: 'LUT',
})[group];

type HeldPreset = {index:number; row:unknown; title?:string};

export function PrintPresets() {
  const edit = useSession(s => s.sidecar);
  const [items, setItems] = useState<PrintPreset[]>([]);
  const [held,setHeld]=useState<HeldPreset[]>([]);
  const [selected, setSelected] = useState('');
  const [groups, setGroups] = useState<EditGroup[]>([...EDIT_GROUPS]);
  const [ready, setReady] = useState(false), [busy, setBusy] = useState(false);
  const [error, setError] = useState(''), [removed, setRemoved] = useState<{preset:PrintPreset;index:number}>();
  const titleFor=usePresetTitles();
  const chosen = items.find(p => p.id === selected);
  useEffect(() => {
    let mounted = true;
    const reload=()=>void platform().storeRead('Edit','presets.json').then(value => {
      if (!mounted) return;
      // Preserve rows written by a newer version, including their reserved names.
      const unsupported:HeldPreset[]=[];
      if (Array.isArray(value)) setItems(value.flatMap((p,index) => {
        if (!p || typeof p.id!=='string' || typeof p.title!=='string' || !Array.isArray(p.groups) ||
            !p.groups.length || p.groups.some((group:EditGroup)=>!EDIT_GROUPS.includes(group))) {
          unsupported.push({index,row:p,title:typeof p?.title==='string'?p.title:undefined});
          return [];
        }
        const groups=EDIT_GROUPS.filter(g=>p.groups.includes(g));
        return [{...p,...storedPresetDates(p),groups,adjustments:printPresetAdjustments(groups,decodeAdjustments(p.adjustments))}];
      }));
      setHeld(unsupported);
      setReady(true);
    }).catch(e => { if (mounted) setError(String(e)); });
    reload();const stop=onPresetsImported(reload);return () => {mounted=false;stop();};
  }, []);
  async function store(next: PrintPreset[], id = selected) {
    setBusy(true);
    const rows:unknown[]=[...next];
    for(const item of held)rows.splice(item.index,0,item.row);
    try { await platform().storeWrite('Edit','presets.json',rows); setItems(next); setSelected(id); setError(''); return true; }
    catch (e) { setError(String(e)); return false; }
    finally { setBusy(false); }
  }
  function choose(id: string) {
    const p = items.find(p => p.id === id);
    if (!p) return;
    setSelected(id); setGroups(p.groups);
    updateEdit(s => applyClip({sourceName:p.title, groups:p.groups, settings:{...s, adjustments:p.adjustments}},s),
      tz('Preset','预设') + ' · ' + p.title);
    void store(items.map(row=>row.id===id?{...row,lastUsed:presetNow()}:row),id);
  }
  function checkTitle(input:string|null,except?:string,canReplace=false) {
    if(input===null)return;
    const title=printPresetTitle(input);
    if(!title)return;
    const taken=items.find(p=>p.id!==except && samePresetTitle(p.title,title));
    if((taken && !canReplace) || held.some(p=>p.title && samePresetTitle(p.title,title))){
      setError(tz('A preset with this name already exists','已有同名成片预设'));
      return;
    }
    return {title,taken};
  }
  function save() {
    if(!groups.length)return;
    const checked=checkTitle(window.prompt(tz('Name this edit preset','为这组成片调整命名')),undefined,true);
    if(!checked)return;
    const {title,taken}=checked;
    if(taken && !window.confirm(tz('Replace “{name}” with the selected groups and current settings?',
      '用所选分组和当前调整替换“{name}”？',{name:taken.title})))return;
    const fields={title,groups,adjustments:printPresetAdjustments(groups,edit.adjustments)};
    if(taken){
      void store(items.map(p=>p===taken?{...p,...fields}:p),taken.id);
    }else{
      const entry={...fields,id:crypto.randomUUID(),created:presetNow()};
      void store([...items,entry],entry.id);
    }
  }
  async function restore() {
    if(!removed || !checkTitle(removed.preset.title))return;
    const next=items.slice();
    next.splice(removed.index,0,removed.preset);
    if(await store(next,removed.preset.id)){setGroups(removed.preset.groups);setRemoved(undefined);}
  }
  function replace(p: PrintPreset) { void store(items.map(old => old.id === p.id ? p : old)); }
  const sorted=orderEditPresets(items);
  return <Section id="edit-presets" title={tz('Edit presets','成片预设')}>
    <fieldset className="control-fields" disabled={!ready || busy}>
      <PillMenu fill value={selected} options={[{value:'',label:tz('Choose preset','选择预设'),disabled:true},
        ...sorted.map(p=>({value:p.id,label:(p.favourite!==undefined?'★ ':'')+titleFor(p)}))]} onChange={choose}/>
      <div className="row" style={{flexWrap:'wrap'}}>{EDIT_GROUPS.map(g=><label key={g}><input type="checkbox" checked={groups.includes(g)}
        onChange={e=>setGroups(e.target.checked ? [...groups,g] : groups.filter(x=>x!==g))}/>{groupName(g)}</label>)}</div>
      <div className="row" style={{flexWrap:'wrap'}}>
        <button className="btn" disabled={!groups.length} onClick={save}>{tz('Save as new','另存为新预设')}</button>
        {chosen && <>
          <button className="btn" style={{whiteSpace:'normal'}} onClick={()=>replace(updatePrintPreset(chosen,edit.adjustments))}>
            {tz('Update only {groups}','仅更新{groups}',{groups:chosen.groups.map(groupName).join(' · ')})}
          </button>
          <button className="btn" aria-pressed={chosen.favourite!==undefined} onClick={()=>replace({...chosen,favourite:chosen.favourite===undefined?presetNow():undefined})}>{tz('Favourite','收藏')}</button>
          <button className="btn" onClick={()=>{
            const checked=checkTitle(window.prompt(tz('Rename preset','重命名预设'),chosen.title),chosen.id);
            if(checked)replace({...chosen,title:checked.title});
          }}>{tz('Rename','改名')}</button>
          <button className="btn" onClick={async()=>{
            if(await store(items.filter(p=>p.id!==chosen.id),''))setRemoved({preset:chosen,index:items.indexOf(chosen)});
          }}>{tz('Delete','删除')}</button>
        </>}
        {removed && !items.some(p=>p.id===removed.preset.id) && <button className="btn" onClick={()=>void restore()}>{tz('Undo deletion','撤销删除')}</button>}
      </div>
    </fieldset>{error && <p role="alert">{error}</p>}
  </Section>;
}
