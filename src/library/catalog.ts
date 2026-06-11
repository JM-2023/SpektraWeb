import {macPairReading,pairSides} from '../native/pairMeter';
import { decodeSidecar, encodeSidecar } from '@shared/sidecar';
import { platform } from '../platform';
import { api, uploadBlob } from '../host/workspace';
import { cataloguePrimary,createComposition,createVariant, importFiles, library, originalPath,setLibraryTrash,type LocalEntry } from '../platform/library';
import type {FileMetadata} from '@shared/protocol';
import {splitHistory,snapshot as editSnapshot, type EditHistory} from '../state/editHistory';
import {jsonEqual} from '@shared/params';
import {type MacTable, importMacTable} from './macTable';
import {supported} from '../platform/library';

export const labels = ['red','orange','yellow','green','blue','pink','purple'] as const;
export type Color = typeof labels[number] | 'amber';
type CatalogInfo=FileMetadata & {width?:number;height?:number;captured?:number;imported?:number;added?:number;path?:string};
export interface PhotoNote {rating?:number; color?:Color; keywords?:string[]; favourite?:boolean;info?:CatalogInfo}
export interface CatalogueNotes {photos:Record<string,PhotoNote>; albums:{id:string;parent?:string;name:string;photos:string[]}[]}
interface ExternalVariant {id:string; frameId?:string; favourite?:boolean; position:number; rating:number|null; color:number|null; keywords?:string[]; edit?:unknown; geometry?:unknown}
export interface ExternalImage {id:string; path:string; name:string; favourite?:boolean; rating:number|null; color:number|null; variants:ExternalVariant[];trashed?:boolean;info?:CatalogInfo}
interface ExternalComposite {
  id:string;fileName:string;edit?:unknown;
  double?:{exposures?:unknown[];origin?:string|null};
  pair?:{left?:unknown;right?:unknown;turned?:boolean;spacingMM?:number;onStrip?:boolean};
  isFavourite?:boolean;rating?:number|null;color?:number|null;trashed?:boolean;
}
interface MacStep {seq:number; time:number; label:{key:string;args?:string[];value?:string;valueKey?:string;more?:number};revision:{edit:unknown;pair?:ExternalComposite['pair'];double?:ExternalComposite['double'];sourceDecodes?:Record<string,unknown>}}
interface MacHistory {cursor:number;earlier:boolean;steps:MacStep[]}
export interface Manifest {history?:Record<string,MacHistory>;table?:MacTable;composites?:ExternalComposite[];kind:'spektralab'|'capture-one'; name:string; images:ExternalImage[]; albums:{id:string;parent?:string;name:string;images:string[]}[]; warnings:string[]}
export interface Snapshot {id:string;manifest:Manifest;links:Record<string,string[]>;tableImported?:string[];readerVersion?:number}
export interface Candidate {id:string; name:string; relative:string; path?:string; file?:File}
export const normal = (s:string) => s.replace(/\\/g,'/').normalize('NFC').toLocaleLowerCase();
export const candidatesFrom = (entries:LocalEntry[]):Candidate[] => entries.filter(e=>originalPath(e.path)===e.path)
  .map(e=>({id:e.path,name:e.name,relative:e.relativePath ?? e.name,path:e.path}));
export const choicesFor = (image:ExternalImage, options:Candidate[]) => options.filter(c=>normal(c.name)===normal(image.name));
const reversedParts = (s:string) => normal(s).split('/').filter(Boolean).reverse();

/** A matching tail can span different drive roots. Refuse equal best scores
 * and lone filenames shared by multiple catalog records until the user locates them. */
export function suggest(image:ExternalImage, candidates:Candidate[], duplicateName:boolean) {
  const parts = reversedParts(image.path);
  let best=0, hits:Candidate[]=[];
  for (const c of choicesFor(image,candidates)) {
    const tail = reversedParts(c.relative);
    let n=0;
    while (n<parts.length && n<tail.length && parts[n]===tail[n]) n++;
    if (n>best) {best=n; hits=[c];}
    else if(n===best) hits.push(c);
  }
  return hits.length===1 && (best>1 || (best===1 && !duplicateName)) ? hits[0] : undefined;
}

async function digest(bytes:BufferSource) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  return Array.from(hash,v=>v.toString(16).padStart(2,'0')).join('');
}
let ready:Promise<IDBDatabase> | undefined;
async function db() {
  return ready ??= new Promise((resolve,reject)=>{
    const q=indexedDB.open('SpektraWeb.catalogues',1);
    q.onupgradeneeded=()=>q.result.createObjectStore('snapshots',{keyPath:'id'});
    q.onsuccess=()=>resolve(q.result); q.onerror=()=>{ready=undefined;reject(q.error)};
  });
}
export async function snapshots():Promise<Snapshot[]> {
  const conn=await db();
  return new Promise((resolve,reject)=>{
    const q=conn.transaction('snapshots').objectStore('snapshots').getAll();
    q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);
  });
}
export async function saveSnapshot(value:Snapshot) {
  const conn=await db();
  await new Promise<void>((resolve,reject)=>{
    const tx=conn.transaction('snapshots','readwrite');tx.objectStore('snapshots').put(value);
    tx.oncomplete=()=>resolve();tx.onerror=tx.onabort=()=>reject(tx.error);
  });
}

// macOS keeps layers, repair strokes and watermark placements beside the
// frames. Join the shelves by frame UUID before grouping source variants.
export async function joinLayerShelf(database: Blob, shelf: File): Promise<{ source: Blob; warnings: string[] }> {
  const key=shelf.name.toLowerCase().replace(/\.json$/, '');
  const library=JSON.parse(await database.text());
  if (!Array.isArray(library?.frames)) throw Error('The selected library.json has no frame list.');
  let entries:unknown;
  try { entries=JSON.parse(await shelf.text())?.frames; } catch { /* Preserve embedded edits. */ }
  if (!entries || typeof entries!=='object' || Array.isArray(entries)) {
    return {source:database,warnings:['Could not read '+shelf.name+'. Embedded edits were retained.']};
  }
  const byId=new Map(Object.entries(entries).map(([id,v])=>[id.toLowerCase(),v]));
  let unread=0;
  for(const frame of library.frames) {
    const value=byId.get(String(frame.id).toLowerCase());
    if(value===undefined)continue;
    const items=key==='layers'?record(value).items:value;
    if(!Array.isArray(items)){unread++;continue;}
    if(items.length)frame.edit={...record(frame.edit),[key]:value};
  }
  return {source:new Blob([JSON.stringify(library)],{type:'application/json'}),
    warnings:unread?[`${unread} records in ${shelf.name} could not be read. Their embedded edits were retained.`]:[]};
}

/** The helper owns catalog metadata. The app keeps its developed frame and layer shelves by frame UUID. */
export function mergeMacCatalogue(app:Manifest,db:Manifest):Manifest {
  const images:ExternalImage[]=[],used=new Set<ExternalImage>(),albumIds=new Map<string,string>();
  const comps=(app.composites??[]).map(c=>({...c}));
  const recipes=new Map(comps.map(c=>[normal(c.fileName)+(c.pair?'.spektrapair':'.spektradouble'),c]));
  const byName=new Map<string,ExternalImage[]>(),byVariant=new Map<string,ExternalImage>();
  const databaseNames=new Map<string,number>();
  for(const im of db.images){const key=normal(im.name);databaseNames.set(key,(databaseNames.get(key)??0)+1);}
  for(const im of app.images){
    const key=normal(im.name);byName.set(key,[...(byName.get(key)??[]),im]);
    for(const v of im.variants)byVariant.set(v.id.toLowerCase(),im);
  }
  for(const row of db.images){
    const name=normal(row.name),comp=recipes.get(name);
    if(comp){comp.rating=row.rating;comp.color=row.color;comp.trashed=row.trashed;albumIds.set(row.id,comp.id);continue;}
    const options=(byName.get(name)??[]).filter(im=>!used.has(im));
    const exact=options.filter(im=>normal(im.path)===normal(row.path));
    const ambiguous=(byName.get(name)?.length??0)>1 || (databaseNames.get(name)??0)>1;
    const tail=suggest(row,options.map(im=>({id:im.id,name:im.name,relative:im.path})),ambiguous);
    const appImage=row.variants.map(v=>byVariant.get(v.id.toLowerCase())).find(im=>im&&!used.has(im))
      ?? (exact.length===1?exact[0]:undefined) ?? options.find(im=>im.id===tail?.id);
    if(!appImage){images.push(row);continue;}
    used.add(appImage);albumIds.set(row.id,appImage.id);
    const matched=new Set<ExternalVariant>();
    const variants=row.variants.map((v,i)=>{
      const side=appImage.variants.find(av=>av.id.toLowerCase()===v.id.toLowerCase())
        ?? (i===0?appImage.variants.find(av=>av.frameId===av.id):undefined);
      if(!side)return v;
      matched.add(side);return {...v,edit:side.edit??v.edit,frameId:side.frameId??side.id,favourite:side.favourite};
    });
    images.push({...row,id:appImage.id,info:{...appImage.info,...row.info},favourite:appImage.favourite,variants:[...variants,...appImage.variants.filter(v=>!matched.has(v))]});
  }
  return {...db,images:[...images,...app.images.filter(im=>!used.has(im))],composites:comps,
    albums:db.albums.map(a=>({...a,images:a.images.map(id=>albumIds.get(id)??id)})),warnings:[...app.warnings,...db.warnings]};
}

export function sessionPhotos(files:File[],database:File) {
  if(!/\.cosessiondb$/i.test(database.name)||!database.webkitRelativePath)return [];
  const root=database.webkitRelativePath.slice(0,-database.name.length);
  return files.filter(f=>supported(f.name)&&f.webkitRelativePath.startsWith(root)&&
    !f.webkitRelativePath.slice(root.length).split('/').slice(0,-1).some(part=>part.toLowerCase()==='captureone'));
}

export function includeSessionPhotos(manifest:Manifest,files:File[],database:File){
  const root=database.webkitRelativePath.slice(0,-database.name.length);
  const dirs=new Map<string,{id:string;parent?:string;name:string;images:string[]}>();
  const groups=new Map<string,Candidate[]>();
  for(const f of files){
    const relative=f.webkitRelativePath.slice(root.length);
    const c={id:relative,relative,name:f.name};
    const key=normal(f.name),list=groups.get(key)??[];list.push(c);groups.set(key,list);
  }
  const names=new Map<string,number>();
  for(const image of manifest.images){const k=normal(image.name);names.set(k,(names.get(k)??0)+1);}
  const existing=new Map<string,ExternalImage>();
  for(const image of manifest.images){
    const k=normal(image.name),match=suggest(image,groups.get(k)??[],(names.get(k)??0)>1);
    if(match)existing.set(match.id,image);
  }
  for(const group of groups.values())for(const f of group){
    let image=existing.get(f.relative);
    if(!image){
      image={id:'file/'+f.relative,path:f.relative,name:f.name,rating:null,color:null,variants:[]};
      manifest.images.push(image);
    }
    const parts=f.relative.split('/').slice(0,-1);
    let prefix='',parent:string|undefined;
    for(const name of parts) {
      prefix+=name+'/';
      const dir=dirs.get(prefix)??{id:'directory/'+prefix,parent,name,images:[]};
      dir.images.push(image.id);dirs.set(prefix,dir);parent=dir.id;
    }
  }
  manifest.albums.push(...dirs.values());
}

export async function readCatalogue(files:File[]): Promise<Snapshot> {
  const databases=files.filter(f=>f.name.toLowerCase()==='library.json' || /\.(spkdb|spksession|cocatalogdb|cosessiondb)$/i.test(f.name));
  const app=databases.find(f=>f.name.toLowerCase()==='library.json');
  const companion=app && databases.length===2 ? databases.find(f=>/\.(spkdb|spksession)$/i.test(f.name)) : undefined;
  if(databases.length!==1 && !companion) throw Error('Choose one catalog database, optionally alongside its Mac library.json.');
  const database=app??databases[0]!;
  const siblings=files.filter(f=>!f.webkitRelativePath || f.webkitRelativePath.slice(0,-f.name.length)===database.webkitRelativePath.slice(0,-database.name.length));
  const sql=companion??database;
  const wal=files.find(f=>f.name===sql.name+'-wal' && (!sql.webkitRelativePath || f.webkitRelativePath===sql.webkitRelativePath+'-wal'));
  const named=(names:string[])=>names.flatMap(name=>{
    const matches=siblings.filter(f=>f.name.toLowerCase()===name);
    if(matches.length>1)throw Error('Choose only one '+name+' alongside library.json.');
    return matches;
  });
  const shelves=named(['layers.json','repairs.json','watermarks.json']);
  const extras=named(['doubles.json','variants.json']);
  const table=app?named(['lighttable.json'])[0]:undefined;
  const appFolder=database.webkitRelativePath.slice(0,-database.name.length);
  const history=app && files.find(f=>f.name.toLowerCase()==='history.sqlite'&&
    (!f.webkitRelativePath || normal(f.webkitRelativePath)===normal(appFolder+'EditHistory/history.sqlite')));
  const historyWal=history && files.find(f=>f.name===history.name+'-wal'&&
    (!history.webkitRelativePath || f.webkitRelativePath===history.webkitRelativePath+'-wal'));
  const originals=sessionPhotos(files,database);
  if((extras.length || shelves.length) && database.name.toLowerCase()!=='library.json')throw Error('Select the Mac library shelves alongside library.json.');
  let id=await digest(await database.arrayBuffer());
  // Preserve the identity of snapshots created with only WAL and layer data.
  const old=!companion && !extras.length && shelves.every(s=>s.name.toLowerCase()==='layers.json');
  for(const file of [...(companion?[companion]:[]),...(wal?[wal]:[]),...shelves,...extras]){
    const prefix=old?(file===wal?'':'layers-'):file.name+'-';
    id+='-'+prefix+await digest(await file.arrayBuffer());
  }
  for(const f of [history,historyWal,table])if(f)id+='-'+f.name+'-'+await digest(await f.arrayBuffer());
  if(originals.length)id+='-session-'+await digest(new TextEncoder().encode(JSON.stringify(
    originals.map(f=>[f.webkitRelativePath,f.size,f.lastModified]).sort((a,b)=>String(a[0]).localeCompare(String(b[0]))))));
  const saved=(await snapshots()).find(s=>s.id===id);
  if(saved?.readerVersion===2)return saved;
  let source:Blob=database;
  if(extras.length) {
    const main=JSON.parse(await database.text());
    if(!Array.isArray(main.frames))throw Error('The selected library.json has no frame list.');
    const seen=new Set(main.frames.map((f:{id:string})=>String(f.id).toLowerCase()));
    for(const file of extras){
      const parts=JSON.parse(await file.text());if(!Array.isArray(parts.frames))throw Error('Invalid '+file.name);
      for(const frame of parts.frames){const key=String(frame?.id??'').toLowerCase();if(key&&!seen.has(key)){main.frames.push(frame);seen.add(key);}}
    }
    source=new Blob([JSON.stringify(main)],{type:'application/json'});
  }
  const warnings:string[]=[];
  for(const shelf of shelves){const joined=await joinLayerShelf(source,shelf);source=joined.source;warnings.push(...joined.warnings);}
  async function request(name:string,source:Blob,log?:Blob) {
    const response=await api('catalog',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
      name,database:await uploadBlob(source),includeTrash:true,...(log?{wal:await uploadBlob(log)}:{}),
    })});
    return response.json();
  }
  async function read(name:string,source:Blob,log?:Blob) {
    const manifest=await request(name,source,log) as Manifest;
    if(!Array.isArray(manifest.images)||!Array.isArray(manifest.albums))throw Error('Unrecognised catalog response.');
    return manifest;
  }
  let manifest:Manifest;
  try{manifest=await read(database.name,source,companion?undefined:wal);}
  catch(e){
    if(!originals.length)throw e;
    manifest={kind:'capture-one',name:database.name,images:[],albums:[],warnings:[String(e)]};
  }
  if(companion)manifest=mergeMacCatalogue(manifest,await read(companion.name,companion,wal));
  if(originals.length){
    includeSessionPhotos(manifest,originals,database);
    manifest.warnings=manifest.warnings.filter(w=>!w.startsWith('Only photographs indexed'));
  }
  if(history)try{manifest.history=(await request(history.name,history,historyWal)).history;}
    catch(error){warnings.push('Could not read the edit history. '+String(error));}
  if(table)try{manifest.table=JSON.parse(await table.text()) as MacTable;}
    catch(error){warnings.push('Could not read lighttable.json. '+String(error));}
  manifest.warnings.push(...warnings);
  return {id,manifest,links:saved?.links??{},readerVersion:2,tableImported:saved?.tableImported};
}
function record(value:unknown):Record<string,unknown> {
  return value && typeof value==='object' && !Array.isArray(value) ? value as Record<string,unknown> : {};
}

// Older FrameEdit files omit fields which the native reader restores to their defaults.
// Keep the full source record in the manifest even when a field has no web control.
function nativeEdit(value:unknown) {
  const edit=record(value), params=record(edit.params);
  if (![1,2,3,4,5].includes(Number(edit.schemaVersion)) || !Object.keys(params).length) return;
  const filmEdge=record(edit.filmEdge);
  const combined={...params,
    ...(edit.filmEdge ? {filmEdge:{...filmEdge,view:filmEdge.mode ?? filmEdge.view,frameSeed:edit.frameSeed ?? filmEdge.frameSeed}} : {}),
    ...(edit.dateBack ? {dateBack:edit.dateBack} : {}),
  };
  return encodeSidecar(decodeSidecar({...edit,params:combined}));
}
export function compositionEdit(comp:Pick<ExternalComposite,'edit'|'pair'|'double'>&{sourceDecodes?:Record<string,unknown>},sourceById:Map<string,string>){
  const pair=comp.pair,slots=pair?[pair.left,pair.right]:comp.double?.exposures;
  if(!Array.isArray(slots) || !slots.length || slots.length>2)return;
  // DoubleExposure pads a short array with a null top. Only an empty slot can borrow
  // the remaining photograph for the decoder. An unresolved frame still needs linking.
  const empty=pair?undefined:slots[0]===null?'first':slots.length===1 || slots[1]===null?'second':undefined;
  const decodes=new Map(Object.entries(comp.sourceDecodes??{}).map(([id,value])=>[id.toLowerCase(),value]));
  const read=(value:unknown):Record<string,unknown>|undefined=>{
    const part=record(value);
    if(typeof part.frame!=='string' || !part.frame)return;
    const decode=decodes.get(part.frame.toLowerCase());
    return decode?{...part,decode}:part;
  };
  const first=read(slots[empty==='first'?1:0]),second=read(slots[empty==='second'?0:1]);
  if(!first || !second)return;
  const firstPath=sourceById.get(String(first.frame).toLowerCase()),secondPath=sourceById.get(String(second.frame).toLowerCase());
  const originId=pair?undefined:comp.double?.origin;
  const origin=originId==null?undefined:sourceById.get(String(originId).toLowerCase());
  if(!firstPath || !secondPath || (originId!=null && !origin))return;
  const main=decodeSidecar(nativeEdit(comp.edit));
  const placement=(part:Record<string,unknown>)=>{
    const pos=record(part.placement);
    return pair?pos:{...record(pos.base),flipped:pos.flipped===true};
  };
  const meter=(part:Record<string,unknown>)=>part.autoExposure===false?'':String(part.meterMethod??(pair?main.params.autoExposureMethod:null)??'legacy').replace(/^legacy$/,'center_weighted').replace(/^mean$/,'average');
  const trim=(part:Record<string,unknown>)=>{if(!part.print)return undefined;const t=record(part.print);return {...t,printBrightnessStops:t.brightnessStops??0};};
  const sidecar=decodeSidecar({...encodeSidecar(main),
    // Mac stores the strip switch on the pair, separately from the look's film edge.
    ...(pair?{filmEdge:{...main.params.filmEdge,active:pair.onStrip===true,format:'135_half',turn:0,framing:null}}:{}),
    decode:{...main.decode,...record(first.decode),
    exposurePair:{mode:pair?'pair':'double',doubleVersion:pair?undefined:2,first:firstPath,second:secondPath,
      turned:pair?.turned,spacing:pair?.spacingMM,firstEV:first.exposureEV??(pair?0:-1),secondEV:second.exposureEV??(pair?0:-1),
      ...(pair?{firstDated:first.dated!==false,secondDated:second.dated!==false,
        exposureScope:{first:first.exposureScope,second:second.exposureScope}}:{origin,empty}),
      firstMeter:meter(first),secondMeter:meter(second),firstPlacement:placement(first),secondPlacement:placement(second),
      secondDecode:record(second.decode),secondCut:second.geometry??second.cut}},
    geometry:first.geometry??first.cut??main.geometry,params:{...main.params,
      ...(pair?{pairPrint:{secondPath,first:trim(first),second:trim(second),firstScope:first.printScope,secondScope:second.printScope}}:{})}});
  if(sidecar.decode.exposurePair){
    const readings=sidecar.decode.exposurePair.meterReadings??{};
    for(const side of pairSides){
      if(side===empty)continue;
      const hole=side==='first'?first:second;
      const reading=macPairReading(hole,sidecar,side,String(hole.meterMethod??(pair?main.params.autoExposureMethod:null)??'legacy'));
      if(reading)readings[side]=reading;
    }
    if(Object.keys(readings).length)sidecar.decode.exposurePair.meterReadings=readings;
  }
  return {firstPath,secondPath,sidecar};
}

function metadata({rating,color,keywords}:{rating:number|null;color:number|null;keywords?:string[]}):PhotoNote {
  return { ...(keywords?.length?{keywords}:{}), ...(rating!=null?{rating}:{}), ...(color && labels[color-1]?{color:labels[color-1]}:{}) };
}

/** Each native step stores its resulting revision. Web undo entries store the
 * preceding revision and carry the label of the change being undone. */
export function withHistory(current:Record<string,unknown>,history?:MacHistory,sources=new Map<string,string>()){
  if(!history?.steps.length)return current;
  const at=history.steps.findIndex(row=>row.seq===history.cursor);
  if(at<0 || history.steps.length>257)throw Error('The edit history cursor is invalid.');
  const edits=history.steps.map(({revision})=>{
    const edit=revision.pair||revision.double?compositionEdit(revision,sources)?.sidecar:undefined;
    if(edit)return editSnapshot(edit);
    if(revision.pair||revision.double)throw Error('Locate all originals used in this composition’s history.');
    const record=nativeEdit(revision.edit);
    if(!record)throw Error('An edit history step was written by an unsupported version.');
    return editSnapshot(decodeSidecar(record));
  });
  const timeline:EditHistory={undo:[],redo:[],earlier:history.earlier};
  for(let i=1;i<history.steps.length;i++){
    const step=history.steps[i]!,label=step.label;
    let arg=0;
    const title=(label?.key??'Adjustment').replace(/%@|%lld|%d/g,()=>label.args?.[arg++]??'');
    const text=[title,label.value??label.valueKey,label.more?'+'+label.more:''].filter(Boolean).join(' ');
    const entry={label:text,time:Math.round(step.time*1000),edit:edits[i<=at?i-1:i]!};
    if(i<=at)timeline.undo.push(entry);else timeline.redo.unshift(entry);
  }
  return {...current,webEditHistory:timeline};
}

export async function applyCatalogue(snapshot:Snapshot, chosen:Map<string,Candidate>, notes:CatalogueNotes,
  onProgress:(ready:number,total:number)=>void) {
  const links={...snapshot.links}, photos={...notes.photos};
  const imports=new Map<string,string>();
  const historyErrors=new Set<string>();
  function attach(edit:Record<string,unknown>,history:MacHistory|undefined,sources?:Map<string,string>){
    try{return withHistory(edit,history,sources);}
    catch(e){historyErrors.add(String(e));return edit;}
  }
  let done=0;
  for(const im of snapshot.manifest.images)im.variants.forEach((v,i)=>{
    const path=links[im.id]?.[i];
    if(path && v.keywords?.length && photos[path]?.keywords===undefined)photos[path]={...photos[path],keywords:v.keywords};
  });
  const pending=snapshot.manifest.images.filter(image=>!links[image.id]?.length && chosen.has(image.id));
  for (const image of pending) {
    const candidate=chosen.get(image.id)!;
    let base=candidate.path ?? imports.get(candidate.id);
    if(!base && candidate.file) {
      [base]=await importFiles([{file:candidate.file,relativePath:candidate.relative}]);
      if(base) imports.set(candidate.id,base);
    }
    if(!base) throw Error('The original could not be imported: '+image.name);
    // Source catalog entries have their own identities. Their ratings and
    // adjustments cannot overwrite an existing browser variant of that photo.
    const variants:ExternalVariant[]=image.variants.length ? image.variants : [{id:'original',position:1,rating:image.rating,color:image.color}];
    const paths=[];
    for(const [index,v] of variants.entries()) {
      const key=await digest(new TextEncoder().encode(JSON.stringify([snapshot.id,image.id,v.id])));
      const stored=index===0?await platform().sidecarLoad(base):null;
      const claim=index===0?await cataloguePrimary(base,key,stored):undefined;
      const path=claim?.primary?base:(await createVariant(base,key)).path;
      const sidecar=snapshot.manifest.kind==='spektralab' && nativeEdit(v.edit);
      if (sidecar && (claim?.primary?claim.pristine:!await platform().sidecarLoad(path))) await platform().sidecarSave(path,attach(sidecar,snapshot.manifest.history?.[(v.frameId??v.id).toLowerCase()]));
      paths.push(path); photos[path]={...metadata(v),info:{...image.info,path:image.path},...((v.favourite??image.favourite)?{favourite:true}:{}),...photos[path]};
    }
    links[image.id]=paths;
    if(image.trashed)await setLibraryTrash(paths,true);
    onProgress(++done,pending.length);
  }
  const sourceById=new Map<string,string>();
  for(const image of snapshot.manifest.images) image.variants.forEach((v,i)=>{
    const path=links[image.id]?.[i];if(path)sourceById.set((v.frameId??v.id).toLowerCase(),path);
  });
  let missing=0;
  for(const comp of snapshot.manifest.composites??[]) {
    if(links[comp.id]?.length)continue;
    const made=compositionEdit(comp,sourceById);
    if(!made){missing++;continue;}
    const {firstPath,secondPath,sidecar}=made;
    const key=await digest(new TextEncoder().encode(JSON.stringify([snapshot.id,'composite',comp.id])));
    const frame=await createComposition(firstPath,secondPath,comp.pair?'pair':'double',key,attach(encodeSidecar(sidecar),snapshot.manifest.history?.[comp.id.toLowerCase()],sourceById),comp.fileName);
    links[comp.id]=[frame.path];
    if(comp.trashed)await setLibraryTrash([frame.path],true);
    photos[frame.path]={...metadata({rating:comp.rating??null,color:comp.color??null}),...photos[frame.path],...(comp.isFavourite?{favourite:true}:{})};
  }
  for(const comp of snapshot.manifest.composites??[]){
    const path=links[comp.id]?.[0];if(path)sourceById.set(comp.id.toLowerCase(),path);
  }
  // Catalogs opened before history migration already own these frames. Attach
  // the native timeline only when its cursor still describes the local edit.
  for(const [id,history] of Object.entries(snapshot.manifest.history??{})){
    const path=sourceById.get(id.toLowerCase()),cursor=history.steps.find(s=>s.seq===history.cursor);
    if(!path||!cursor)continue;
    const local=splitHistory(await platform().sidecarLoad(path,true));
    if(!local.edit||local.history.undo.length||local.history.redo.length||local.history.earlier)continue;
    const r=cursor.revision;
    const native=r.pair||r.double?compositionEdit(r,sourceById)?.sidecar:decodeSidecar(nativeEdit(r.edit));
    if(native&&jsonEqual(editSnapshot(decodeSidecar(local.edit)),editSnapshot(native))){
      const current=record(local.edit),next=attach(current,history,sourceById);
      if(next!==current)await platform().sidecarSave(path,next);
    }
  }
  let tableImported=snapshot.tableImported,tableError='';
  if(snapshot.manifest.table){
    try{tableImported=await importMacTable(snapshot.manifest.table,sourceById,tableImported);}
    catch(error){tableError=String(error);}
  }
  const root='import-'+snapshot.id;
  const members=(ids:string[])=>ids.flatMap(id=>links[id] ?? []);
  const albums=[{id:root,name:snapshot.manifest.name,photos:members([...snapshot.manifest.images.map(i=>i.id),...(snapshot.manifest.composites??[]).map(c=>c.id)])},
    ...snapshot.manifest.albums.map(a=>({id:root+'/'+a.id,parent:a.parent?root+'/'+a.parent:root,name:a.name,photos:members(a.images)}))];
  const updated:Snapshot={...snapshot,links,tableImported};
  return {snapshot:updated,missingComposites:missing,errors:[...historyErrors,tableError].filter(Boolean),notes:{photos,albums:[...notes.albums.filter(a=>a.id!==root && !a.id.startsWith(root+'/')),...albums]},frames:await library()};
}

export async function unlinkRemoved(paths:Set<string>) {
  for(const snapshot of await snapshots()) {
    const links:Record<string,string[]>={}; let changed=false;
    for(const [id,group] of Object.entries(snapshot.links)) {
      // Variant links follow the source's order. After a removal, resolve the
      // whole image again using its stable variant keys to preserve that order.
      if(group.some(path=>paths.has(path)))changed=true;
      else links[id]=group;
    }
    if(changed)await saveSnapshot({...snapshot,links});
  }
}

// Updating an imported catalog retains its stable browser identities and any
// ratings, colour labels and edits the photographer subsequently changed here.
export function prepareUpdate(previous:Snapshot, incoming:Snapshot, notes:CatalogueNotes) {
  if(previous.manifest.kind!==incoming.manifest.kind)throw Error('Choose a database from the same source application.');
  const oldImages=new Map(previous.manifest.images.map(i=>[i.id,i]));
  if(oldImages.size && incoming.manifest.images.length && !incoming.manifest.images.some(i=>oldImages.has(i.id)))
    throw Error('These catalogs do not share any photograph identifiers.');
  const photos={...notes.photos}, candidates=new Map<string,Candidate>();
  for(const image of incoming.manifest.images) {
    const old=oldImages.get(image.id),paths=previous.links[image.id];
    if(!old || !paths?.length)continue;
    const base=originalPath(paths[0]!);
    candidates.set(image.id,{id:base,name:image.name,relative:image.path,path:base});
    for(const v of image.variants) {
      const index=old.variants.findIndex(x=>x.id===v.id),path=paths[index];
      if(!path)continue;
      const before=metadata(old.variants[index]!),after=metadata(v),local={...photos[path]};
      if(local.rating===before.rating)local.rating=after.rating;
      if(local.color===before.color)local.color=after.color;
      if(JSON.stringify(local.keywords??[])===JSON.stringify(before.keywords??[]))local.keywords=after.keywords;
      photos[path]=local;
    }
  }
  return {snapshot:{...previous,readerVersion:incoming.readerVersion,manifest:incoming.manifest,links:{}},candidates,notes:{...notes,photos}};
}

/** Accept older flat albums and preserve children of missing parents. Ignore
 * malformed cycles without hiding their rows or recursing indefinitely. */
export function albumOutline(albums:CatalogueNotes['albums']){
  const ids=new Set(albums.map(a=>a.id));
  const children=new Map<string,typeof albums>();
  for(const album of albums){
    const parent=album.parent&&ids.has(album.parent)?album.parent:'';
    const list=children.get(parent)??[];list.push(album);children.set(parent,list);
  }
  const rows:{album:typeof albums[number];depth:number;photos:Set<string>}[]=[];
  const seen=new Set<string>();
  function visit(album:typeof albums[number],depth:number):Set<string>{
    if(seen.has(album.id))return new Set();
    seen.add(album.id);
    const photos=new Set(album.photos);
    rows.push({album,depth,photos});
    for(const child of children.get(album.id)??[])for(const p of visit(child,depth+1))photos.add(p);
    return photos;
  }
  for(const root of children.get('')??[])visit(root,0);
  for(const album of albums)if(!seen.has(album.id))visit(album,0);
  return rows;
}
