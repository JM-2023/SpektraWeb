import {importMacRecipes} from './recipes';
import { decodeAdjustments, type Adjustments } from '@shared/adjustments';
import { EDIT_GROUPS, GROUP_PATHS, applyClip, type ClipboardGroup, type EditGroup, type SettingsClip } from '@shared/clipboard';
import type {FilmParams} from '@shared/params';
import {decodeSidecar,newSidecar,type Sidecar} from '@shared/sidecar';
import {importManagedTables,listTables} from '../lut/library';
import {platform} from '../platform';

export type DevelopPreset = { id:string; title:string; params:FilmParams; clip?:SettingsClip };
export const COMBINATION_DECODE = ['filmExposure','decodeTemperature','decodeTint','decodeCurve'] as const;
export const COMBINATION_GROUPS = ['filmAndPaper',...COMBINATION_DECODE,'format','filmEdgeAndDateBack','hdr',
  'enlarger','couplers','preflash','light','curve','colour','lens'] as const;
export function makeCombination(source:Sidecar, picked:ClipboardGroup[], sourceAspect?:number): SettingsClip {
  const groups = COMBINATION_GROUPS.filter(g => picked.includes(g));
  const clean = applyClip({settings:source,groups,sourceName:'',sourceAspect},newSidecar());
  const settings = {...clean,params:{...clean.params,filmEdge:{...clean.params.filmEdge,cameraSeed:0,framing:null}}};
  return {settings,groups,sourceName:'',sourceAspect};
}
export type PrintPreset = { id:string; title:string; groups:EditGroup[]; adjustments:Adjustments; created:number; favourite?:number; lastUsed?:number };

// Swift's String.prefix counts characters, including a composed accent or family emoji as one.
export function printPresetTitle(input:string) {
  const title=input.trim();
  if(title.length<=80)return title;
  if(typeof Intl.Segmenter==='undefined')return Array.from(title).slice(0,80).join('');
  let count=0;
  for(const {index} of new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(title)){
    if(count++===80)return title.slice(0,index);
  }
  return title;
}
export function samePresetTitle(a:string,b:string) {
  return a.localeCompare(b,undefined,{sensitivity:'accent'})===0;
}

// Like EditPreset.held, start with the defaults, including the layer's own switch.
export function printPresetAdjustments(groups:EditGroup[],adjustments:Adjustments) {
  const base=newSidecar();
  return applyClip({settings:{...base,adjustments},groups,sourceName:''},base).adjustments;
}
export function updatePrintPreset(preset:PrintPreset,current:Adjustments) {
  return {...preset,adjustments:printPresetAdjustments(preset.groups,current)};
}

// Swift JSONEncoder stores dates as seconds since 2001-01-01 UTC.
const distantPast=-63114076800;
export const presetNow=()=>Date.now()/1000-978307200;
function date(v:unknown) {return typeof v==='number' && Number.isFinite(v)?v:undefined;}
export function storedPresetDates(p:{created?:unknown;favourite?:unknown;lastUsed?:unknown}) {
  return {created:date(p.created)??distantPast,favourite:p.favourite===true?distantPast:date(p.favourite),lastUsed:date(p.lastUsed)};
}
export function orderEditPresets(list:PrintPreset[]) {
  const title=(a:string,b:string)=>a<b?-1:a>b?1:0;
  return [...list].sort((a,b)=>{
    if(a.favourite!==undefined && b.favourite!==undefined)return a.favourite-b.favourite || title(a.title,b.title);
    if(a.favourite!==undefined || b.favourite!==undefined)return a.favourite!==undefined?-1:1;
    if(a.lastUsed!==undefined && b.lastUsed!==undefined)return b.lastUsed-a.lastUsed || b.created-a.created;
    if(a.lastUsed!==undefined || b.lastUsed!==undefined)return a.lastUsed!==undefined?-1:1;
    return b.created-a.created || title(a.title,b.title);
  });
}
type Preset=DevelopPreset|PrintPreset;
const changes=new EventTarget();
export const onPresetsImported=(fn:()=>void)=>{changes.addEventListener('change',fn);return ()=>changes.removeEventListener('change',fn);};
const uuid=/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function object(v:unknown):v is Record<string,unknown> {return !!v && typeof v==='object' && !Array.isArray(v);}

export function nativePresets(kind:'edit'|'look',raw:unknown) {
  const presets:Preset[]=[], result={presets,skipped:0};
  if (!object(raw) || raw.version!==1 || !Array.isArray(raw.presets)) {result.skipped++;return result;}
  for(const row of raw.presets) {
    if(!object(row) || typeof row.id!=='string' || !uuid.test(row.id) || typeof row.name!=='string' || !row.name.trim()) {result.skipped++;continue;}
    const base={id:row.id.toLowerCase(),title:row.name};
    if(kind==='edit') {
      if(typeof row.version!=='number' || !Number.isInteger(row.version) || row.version>1 ||
          ['created','favourite','lastUsed'].some(k=>row[k]!=null && date(row[k])===undefined) ||
          !object(row.adjustments) || !Array.isArray(row.groups) || !row.groups.length ||
          row.groups.some(g=>!EDIT_GROUPS.includes(g))) {result.skipped++;continue;}
      const groups=EDIT_GROUPS.filter(g=>(row.groups as string[]).includes(g));
      presets.push({...base,groups,adjustments:printPresetAdjustments(groups,decodeAdjustments(row.adjustments)),...storedPresetDates(row)});
    } else {
      const clip=row.clip;
      if(!object(clip) || !object(clip.settings) || !object(clip.settings.params) ||
          typeof clip.settings.schemaVersion!=='number' || clip.settings.schemaVersion>newSidecar().schemaVersion ||
          !Array.isArray(clip.groups) || !clip.groups.length ||
          clip.groups.some(g=>typeof g!=='string' || g!=='decode' && !Object.hasOwn(GROUP_PATHS,g))) {result.skipped++;continue;}
      const settings=decodeSidecar(clip.settings);
      const groups:ClipboardGroup[]=[...new Set<ClipboardGroup>(clip.groups.flatMap(g=>g==='decode' ? ['decodeTemperature','decodeTint','decodeCurve'] : [g]))];
      presets.push({...base,params:settings.params,clip:{settings,groups,sourceName:typeof clip.sourceName==='string' ? clip.sourceName : row.name,
        ...(typeof clip.sourceAspect==='number' && clip.sourceAspect>0?{sourceAspect:clip.sourceAspect}:{})}});
    }
  }
  return result;
}

export function mergePresets(existing:unknown,incoming:Preset[]) {
  const rows=Array.isArray(existing)?[...existing]:[], fresh:Preset[]=[];
  const indices=new Map<string,number>();
  rows.forEach((p,i)=>{if(typeof p?.id==='string')indices.set(p.id.toLowerCase(),i);});
  for(const p of incoming){
    const id=p.id.toLowerCase(),i=indices.get(id);
    if(i===undefined){indices.set(id,rows.length);rows.push(p);fresh.push(p);continue;}
    // Recover dates discarded by older imports while retaining local edits and an explicit unstar.
    const old=rows[i];
    if('adjustments' in p && (typeof old.favourite==='boolean' || old.created===undefined)) {
      rows[i]={...old,created:old.created??p.created,lastUsed:old.lastUsed??p.lastUsed,
        favourite:old.favourite===false?undefined:typeof old.favourite==='number'?old.favourite:p.favourite??storedPresetDates(old).favourite};
    }
  }
  return {rows,fresh};
}

export function presetLUT(preset:Preset) {
  if('adjustments' in preset)return preset.groups.includes('lut') ? preset.adjustments.lut : undefined;
  return preset.clip?.groups.includes('lut') ? preset.clip.settings.adjustments.lut : undefined;
}

export async function importPresetFolder(files:File[]) {
  const main=files.find(f=>f.name.toLowerCase()==='library.json');
  if(!main)return;
  const root=main.webkitRelativePath.slice(0,-main.name.length);
  const recipes=await importMacRecipes(files,root);
  const stats={edit:0,look:0,...recipes,missing:[] as string[]};
  await importManagedTables(files,root);
  const sources=files.filter(f=>(!f.webkitRelativePath || f.webkitRelativePath===root+f.name) &&
    ['edit-presets.json','look-presets.json'].includes(f.name));
  if(!sources.length)return recipes.exports || recipes.prints || recipes.skipped ? stats : undefined;
  const tables=new Set((await listTables()).map(t=>t.id)), missing=new Set<string>();
  for(const file of sources) {
    const kind=file.name==='edit-presets.json'?'edit':'look', area=kind==='edit'?'Edit':'Develop';
    const data=await file.text().then(text=>{try{return JSON.parse(text);}catch{return null;}});
    const {presets,skipped}=nativePresets(kind,data);
    stats.skipped+=skipped;
    const previous=await platform().storeRead(area,'presets.json');
    const {rows,fresh}=mergePresets(previous,presets);
    if(fresh.length || Array.isArray(previous) && rows.some((row,i)=>row!==previous[i]))
      await platform().storeWrite(area,'presets.json',rows);
    for(const p of presets) {const lut=presetLUT(p);if(lut && !tables.has(lut.id))missing.add(lut.name || lut.id);}
    stats[kind]+=fresh.length;
  }
  stats.missing=[...missing];
  changes.dispatchEvent(new Event('change'));
  return stats;
}
