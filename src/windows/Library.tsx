import { useEffect, useRef,useMemo,useState, useSyncExternalStore } from 'react';
import { useI18n } from '../i18n';
import { isEditable } from './keys';
import { platform, type FileEntry } from '../platform';
import { FolderImport } from '../library/FolderImport';
import { LibraryImport } from '../library/LibraryImport';
import { host } from '../host/client';
import { deleteDocuments, documentsUnder } from '../platform/documents';
import { albumOutline, labels, unlinkRemoved, type PhotoNote, type CatalogueNotes } from '../library/catalog';
import { createVariant, deleteVariants, library, originalPath, photoMetadata, rememberPhotoMetadata, removeLibraryEntries,setLibraryTrash,trashTargets, variantPath,type LocalEntry,type PhotoMetadata } from '../platform/library';
import { selectRoll } from '../platform/browser';
import { click, flushSave, newFrameSidecar, openPaths, pasteSettings, reloadLibraryAfterRemoval, sessionStore, useSession } from '../state/session';
import { encodeSidecar } from '@shared/sidecar';
import { GEOMETRY_DEFAULT } from '@shared/geometry';
import { Thumb, subscribeThumbs, thumbVersion } from './Filmstrip';
import {BatchDevelopControls} from '../library/BatchDevelopControls';
import { WorkIcon } from './WorkbenchIcons';
import { samples, type Sample } from './Samples';
import {openComposition,sourceEdit} from '../library/compositions';
import {ratingChange} from '../library/ratings';

const empty: CatalogueNotes = { photos: {}, albums: [] };
const imageKey=(entry:FileEntry)=>entry.composition?entry.path:originalPath(entry.path);
const imageCount=(entries:FileEntry[])=>new Set(entries.map(imageKey)).size;

export function Library({ onDevelop, onSample }: { onDevelop: () => void; onSample: (sample: Sample) => void }) {
  const { tz } = useI18n();
  const roll = useSession(s => s.frames), selection = useSession(s => s.selection), picked = useSession(s => s.picked);
  const geo = useSession(s => s.sidecar.geometry), saved = useSession(s => s.savedGeometry);
  useSyncExternalStore(subscribeThumbs,thumbVersion);
  const [notes,setNotes] = useState<CatalogueNotes>(empty);
  const [refresh,setRefresh] = useState(0);
  const [making,setMaking] = useState(false);
  const [loaded,setLoaded] = useState(false), [error,setError] = useState('');
  const [album,setAlbum] = useState(''), [query,setQuery] = useState(''), [min,setMin] = useState(0);
  const inTrash=album==='trash';
  const [trashPicked,setTrashPicked]=useState<string[]>([]);
  const [gridPicked,setGridPicked]=useState<string[]|null>(null),gridRef=useRef<string[]|null>(null);
  function pickGrid(paths:string[]|null){gridRef.current=paths;setGridPicked(paths);}
  const [showInfo,setShowInfo]=useState(false);
  const [cell,setCell]=useState(()=>{const saved=Number(localStorage.getItem('spk.library.cell'));return saved>=64 && saved<=256?saved:112;});
  useEffect(()=>{localStorage.setItem('spk.library.cell',String(cell));},[cell]);
  useEffect(()=>{
    const resize=(e:KeyboardEvent)=>{
      if(!(e.metaKey||e.ctrlKey)||e.altKey||isEditable(e.target)||document.querySelector('[role="dialog"],.export-page'))return;
      if(!['+','=','-'].includes(e.key))return;
      e.preventDefault();e.stopImmediatePropagation();
      setCell(old=>Math.min(256,Math.max(64,Math.round(old*(e.key==='-'?1/1.25:1.25)))));
    };
    window.addEventListener('keydown',resize,true);return ()=>window.removeEventListener('keydown',resize,true);
  },[]);
  const [sort,setSort]=useState(()=>localStorage.getItem('spk.library.sort')??'captured');
  const [descending,setDescending]=useState(()=>localStorage.getItem('spk.library.descending')==='true');
  useEffect(()=>{localStorage.setItem('spk.library.sort',sort);localStorage.setItem('spk.library.descending',String(descending));},[sort,descending]);
  useEffect(()=>{
    const update=(event:Event)=>setNotes((event as CustomEvent<CatalogueNotes>).detail);
    window.addEventListener(ratingChange,update);return()=>window.removeEventListener(ratingChange,update);
  },[]);
  useEffect(() => {
    let active = true;
    void platform().storeRead('Library','notes.json').then(value => {
      if (!active) return;
      const record = value as CatalogueNotes | null;
      if (record?.photos && Array.isArray(record.albums)) setNotes(record);
      setLoaded(true);
    }).catch(e => {if (active) setError(String(e));});
    return () => {active = false;};
  }, []);
  function commit(next: CatalogueNotes) {
    setNotes(next); void platform().storeWrite('Library','notes.json',next).catch(e => setError(String(e)));
  }
  const [catalogue, setCatalogue] = useState<FileEntry[]|null>(null);
  useEffect(() => {
    let active = true;
    void library(true).then(entries => {
      if (active) setCatalogue(entries);
    }).catch(e => { if (active) setError(String(e)); });
    return () => { active = false; };
  }, [roll,refresh]);
  const all=catalogue??roll,frames=all.filter(e=>!e.trashedAt),trash=all.filter(e=>e.trashedAt);
  const outline=useMemo(()=>albumOutline(notes.albums),[notes.albums]);
  const albumRow=outline.find(row=>row.album.id===album), albumInfo=albumRow?.album;
  const [tag,setTag]=useState(''),[camera,setCamera]=useState(''),[lens,setLens]=useState(''),[month,setMonth]=useState('');
  const [format,setFormat]=useState(''),[keyword,setKeyword]=useState(''),[fav,setFav]=useState(false);
  const [facts,setFacts]=useState<Record<string,PhotoMetadata>>({}),[scanning,setScanning]=useState('');
  useEffect(()=>{let alive=true;void photoMetadata().then(v=>{if(alive)setFacts(v);}).catch(e=>setError(String(e)));return()=>{alive=false;};},[selection,refresh]);
  const firstSources=new Map(all.flatMap(e=>e.composition?[[e.path,e.composition.first] as const]:[]));
  const details=(path:string)=>{
    const source=firstSources.get(path)??path;
    const meta=notes.photos[source]?.info??notes.photos[path]?.info,actual=facts[originalPath(source)];
    if(!meta&&!actual)return;
    const datetime_original=actual?.datetime_original??(meta?.captured!=null&&Number.isFinite(meta.captured)&&Math.abs(meta.captured)<8.64e12?
      new Date(meta.captured*1000).toISOString().slice(0,19).replace('T',' '):undefined);
    return {...meta,...actual,datetime_original};
  };
  const fileType=(name:string)=>name.split('.').at(-1)?.toUpperCase()??'';
  const visible=inTrash?trash:frames;
  const primary=new Map<string,FileEntry>(),familySize=new Map<string,number>(),keywordHits=new Set<string>();
  for(const f of visible){
    const id=imageKey(f),note=notes.photos[f.path];
    familySize.set(id,(familySize.get(id)??0)+1);
    if(!primary.has(id)||(f.variantIndex??1)===1)primary.set(id,f);
    if(keyword&&note?.keywords?.includes(keyword)&&(note.rating??0)>=min&&(!tag||note.color===tag))keywordHits.add(id);
  }
  const filtered = visible.filter(f=>{
    const note=notes.photos[f.path],data=details(f.path);
    return (!albumRow||albumRow.photos.has(f.path)) && f.name.toLocaleLowerCase().includes(query.toLocaleLowerCase())
      && (note?.rating??0)>=min && (!tag||note?.color===tag) && (!camera||data?.model===camera)
      && (!lens||data?.lens===lens) && (!month||data?.datetime_original?.startsWith(month))
      && (!format||fileType(f.name)===format) && (!keyword||keywordHits.has(imageKey(f))) && (!fav||!!note?.favourite);
  }).sort((a,b)=>{
    const byName=a.name.localeCompare(b.name,undefined,{numeric:true});
    const value=(f:FileEntry)=>{
      const info=details(f.path);
      if(sort==='rating')return -(notes.photos[f.path]?.rating??0);
      if(sort==='added')return info?.added?info.added*1000:f.importedAt??f.mtime_ms;
      if(sort==='imported')return info?.imported?info.imported*1000:f.importedAt??f.mtime_ms;
      const local=info?.datetime_original?.replace(/^(\d{4}):(\d{2}):(\d{2})/,'$1-$2-$3').replace(' ','T');
      return info?.captured!=null?info.captured*1000:local?Date.parse(local):f.mtime_ms;
    };
    const familyA=imageKey(a),familyB=imageKey(b);
    if(familyA===familyB)return (a.variantIndex??1)-(b.variantIndex??1);
    const diff=sort==='name'?byName:value(primary.get(familyA)!)-value(primary.get(familyB)!);
    return (descending?-1:1)*(diff||byName||familyA.localeCompare(familyB));
  });
  function facet(title:string,value:string,choose:(v:string)=>void,values:(string|undefined)[],display?:(value:string)=>string) {
    return <select aria-label={title} value={value} onChange={e=>choose(e.target.value)}><option value="">{title}</option>
      {[...new Set(values.filter((s):s is string=>!!s))].sort().map(s=><option key={s} value={s}>{display?.(s) ?? s}</option>)}</select>;
  }
  async function indexFiles() {
    setError('');
    const list=[...new Set(frames.map(f=>originalPath(f.composition?.first??f.path)))].filter(path=>!facts[path]);
    try {for(let i=0;i<list.length;i++){setScanning((i+1)+' / '+list.length);
      const path=list[i]!,probe=await host().probe(path),data={...probe.metadata,width:probe.width,height:probe.height};
      await rememberPhotoMetadata(path,data);setFacts(old=>({...old,[path]:data}));}}
    catch(e){setError(String(e));}finally{setScanning('');}
  }
  const visiblePaths=new Set(filtered.map(f=>f.path));
  const selectedPaths = (inTrash?trashPicked:gridPicked??(picked.length?picked:selection?[selection]:[])).filter(path=>visiblePaths.has(path));
  let sourceRoot=albumRow?.album;
  const seenParents=new Set<string>();
  while(sourceRoot?.parent&&!seenParents.has(sourceRoot.id)){
    seenParents.add(sourceRoot.id);sourceRoot=notes.albums.find(a=>a.id===sourceRoot?.parent);
  }
  const sourceScope=sourceRoot?.id.startsWith('import-')?outline.find(row=>row.album===sourceRoot):undefined;
  const catalogScope={name:sourceScope?.album.name??tz('All photographs','全部照片'),paths:frames.filter(f=>!sourceScope||sourceScope.photos.has(f.path)).map(f=>f.path)};
  const anchor=useRef<string|undefined>(undefined);
  async function choose(path: string, additive: boolean, range:boolean) {
    if(range&&anchor.current&&visiblePaths.has(anchor.current)){
      const ordered=filtered.map(f=>f.path),a=ordered.indexOf(anchor.current),b=ordered.indexOf(path);
      const span=ordered.slice(Math.min(a,b),Math.max(a,b)+1);
      const next=additive?[...new Set([...selectedPaths,...span])]:span;
      if(inTrash)setTrashPicked(next);else{pickGrid(next);sessionStore.setState({picked:next});}
      return;
    }
    anchor.current=path;
    if(inTrash){setTrashPicked(old=>!additive?[path]:old.includes(path)?old.filter(p=>p!==path):[...old,path]);return;}
    const next=!additive?[path]:selectedPaths.includes(path)?selectedPaths.filter(p=>p!==path):[...selectedPaths,path];
    pickGrid(next);
    if(additive){sessionStore.setState({picked:next});return;}
    if (roll.length === filtered.length && filtered.every((f, i) => f.path === roll[i]?.path)) {
      click(path);
      return;
    }
    selectRoll(filtered.map(f => f.path));
    await openPaths([path]);
    if(sessionStore.getState().selection===path && gridRef.current)sessionStore.setState({picked:gridRef.current});
  }
  function mark(note: PhotoNote) {
    const photos = { ...notes.photos };
    for (const path of selectedPaths) photos[path] = { ...photos[path], ...note };
    commit({ ...notes, photos });
  }
  async function removePicked(restore=false) {
    if(!selectedPaths.length || making)return;
    const targets=trashTargets(all,selectedPaths);
    if(inTrash && !restore && !window.confirm(tz('Permanently remove these photographs, variants and their local edits?','永久移除这些照片、变体和它们的本地编辑？')+' ('+targets.size+')'))return;
    setMaking(true);setError('');
    try {
      await flushSave();
      if(!inTrash||restore){
        await setLibraryTrash(selectedPaths,!restore);
        const next=await library(true),active=next.filter(e=>!e.trashedAt);selectRoll(active.map(e=>e.path));setCatalogue(next);
        setTrashPicked([]);pickGrid(null);await reloadLibraryAfterRemoval(active);return;
      }
      if(all.some(f=>targets.has(f.path)&&!f.trashedAt))throw Error(tz('Move all variants of this original to Trash first.','请先将这张原片的所有变体移到废纸篓。'));
      const documents=await documentsUnder('spk.sidecar:');
      if(all.some(f=>f.composition&&!targets.has(f.path)&&(targets.has(f.composition.first)||targets.has(originalPath(f.composition.first)))))
        throw Error(tz('A composition still uses this original. Remove the composition first.','仍有组合使用这张原片，请先移除该组合。'));
      for (const [path,raw] of Object.entries(documents)) {
        const second=(raw as {decode?:{exposurePair?:{second?:string}}}|null)?.decode?.exposurePair?.second;
        if(second && !targets.has(path) && (targets.has(second) || targets.has(originalPath(second)))) throw Error(tz('Another half frame or double exposure uses this photograph. Remove it from that composition first.','其他半格或双曝仍在使用这张照片，请先解除该组合。'));
      }
      const removed=new Set(await removeLibraryEntries([...targets]));
      const next=await library(true),active=next.filter(e=>!e.trashedAt);selectRoll(active.map(f=>f.path));setCatalogue(next);setTrashPicked([]);
      await reloadLibraryAfterRemoval(active);
      await unlinkRemoved(removed);
      await deleteDocuments([...removed].flatMap(p=>['spk.sidecar:'+p,...(p===originalPath(p)?['spk.metadata:'+p]:[])]));
      const photos={...notes.photos};for(const path of removed)delete photos[path];
      commit({photos,albums:notes.albums.map(a=>({...a,photos:a.photos.filter(p=>!removed.has(p))}))});
    }catch(e){setError(String(e));}finally{setMaking(false);}
  }
  function newAlbum() {
    const name = window.prompt(tz('Album name','相册名称'))?.trim();
    if (!name) return;
    const id=crypto.randomUUID();
    commit({ ...notes, albums: [...notes.albums,{ id, name, photos: selectedPaths }] }); setAlbum(id);
  }
  function editAlbum(deleting:boolean) {
    if(!albumInfo)return;
    if(deleting){
      if(!window.confirm(tz('Delete album “{name}”? Its photographs stay in the library.','删除相册“{name}”？其中的照片将保留在图库中。',{name:albumInfo.name})))return;
      commit({...notes,albums:notes.albums.filter(a=>a.id!==albumInfo.id).map(a=>a.parent===albumInfo.id?{...a,parent:albumInfo.parent}:a)});setAlbum('');
    }else{
      const name=window.prompt(tz('Album name','相册名称'),albumInfo.name)?.trim();
      if(name)commit({...notes,albums:notes.albums.map(a=>a.id===albumInfo.id?{...a,name}:a)});
    }
  }
  const variantsSelected=new Set(selectedPaths),firstSelected=selectedPaths[0];
  const deleteAllowed=firstSelected && selectedPaths.every(p=>frames.some(e=>e.path===p&&!e.composition)&&
    frames.some(e=>!e.composition && originalPath(e.path)===originalPath(p)&&!variantsSelected.has(e.path)));
  async function removeVariants(){
    if(!deleteAllowed || making || !window.confirm(tz('Delete {count} selected variants and their edits?','删除所选的 {count} 个变体及其编辑记录？',{count:selectedPaths.length})))return;
    setMaking(true);
    try{
      await flushSave();
      const reason=await deleteVariants(selectedPaths);
      if(reason==='last')throw Error(tz('At least one variant of each photograph must remain.','每张照片需保留至少一个变体。'));
      if(reason==='used')throw Error(tz('A composition still uses this variant.','仍有组合作品使用此变体。'));
      if(reason)throw Error(tz('Selection changed. Choose the variants again.','选择已更改，请重新选择变体。'));
      const after=await library(true),active=after.filter(e=>!e.trashedAt);
      const leaving=selection&&variantsSelected.has(selection)?selection:firstSelected!;
      const oldFamily=frames.filter(e=>!e.composition&&originalPath(e.path)===originalPath(leaving)).sort((a,b)=>(a.variantIndex??1)-(b.variantIndex??1));
      const at=oldFamily.findIndex(e=>e.path===leaving);
      const next=oldFamily.slice(at+1).find(e=>!variantsSelected.has(e.path))??oldFamily.slice(0,at).reverse().find(e=>!variantsSelected.has(e.path));
      setCatalogue(after);selectRoll(active.map(e=>e.path));pickGrid(next?[next.path]:null);
      await reloadLibraryAfterRemoval(active,next?.path);
      await unlinkRemoved(variantsSelected);
      await deleteDocuments(selectedPaths.map(p=>'spk.sidecar:'+p));
      const photos={...notes.photos};for(const p of selectedPaths)delete photos[p];
      const retained=new Map<string,string>();
      for(const path of selectedPaths){
        const sibling=active.find(e=>!e.composition&&originalPath(e.path)===originalPath(path));
        if(sibling)retained.set(path,sibling.path);
      }
      commit({...notes,photos,albums:notes.albums.map(a=>({...a,photos:[...new Set(a.photos.map(p=>retained.get(p)??p))]}))});
    }catch(e){setError(String(e));}finally{setMaking(false);}
  }
  async function makeVariant(clone:boolean) {
    if(!selectedPaths.length || making)return;
    const targets=new Map<string,string>();
    for(const path of selectedPaths){
      const base=originalPath(path);
      if(path===selection||!targets.has(base))targets.set(base,path);
    }
    setMaking(true);
    const created=new Map<string,string>();
    try{
      for(const path of targets.values()){
        const key=crypto.randomUUID(),destination=variantPath(path,key);
        const edit=clone?{...await sourceEdit(path),state:'stale' as const}:newFrameSidecar(destination);
        await platform().sidecarSave(destination,encodeSidecar(edit));
        try{created.set(path,(await createVariant(path,key)).path);}
        catch(e){await deleteDocuments(['spk.sidecar:'+destination]);throw e;}
      }
    }catch(e){setError(String(e));}
    try{
      if(!created.size)return;
      const next=await library(),photos={...notes.photos};
      for(const [source,path] of created)photos[path]={info:photos[source]?.info};
      const albums=notes.albums.map(a=>({...a,photos:[...new Set([...a.photos,...a.photos.flatMap(p=>created.get(p)??[])])]}));
      commit({...notes,photos,albums});setCatalogue(next);
      const added=[...created.values()],focus=created.get(selection??'')??added[0]!;
      selectRoll(next.map(e=>e.path));await openPaths([focus]);pickGrid(added);sessionStore.setState({picked:added});
    }catch(e){setError(String(e));}finally{setMaking(false);}
  }
  useEffect(()=>{
    const keys=(event:KeyboardEvent)=>{
      if(event.defaultPrevented||event.isComposing||isEditable(event.target))return;
      const key=event.key.toLowerCase(),command=(event.metaKey||event.ctrlKey)&&!event.altKey;
      const blocked=document.querySelector('dialog[open], [role="dialog"], [role="menu"], .export-page');
      if(command && key==='v'){
        // The grid owns paste even when its selection is empty or the open frame is hidden.
        if(!event.repeat && !blocked && !inTrash && !making && selectedPaths.length){
          void pasteSettings(selectedPaths).catch(e=>setError(String(e)));
        }
      }else if(command && (key==='a'||(key==='i'&&!event.shiftKey))){
        if(!event.repeat && !blocked){
          const visible=filtered.map(f=>f.path);
          const next=key==='i'?visible.filter(path=>!variantsSelected.has(path)):event.shiftKey?[]:visible;
          anchor.current=undefined;
          if(inTrash)setTrashPicked(next);else{pickGrid(next);sessionStore.setState({picked:next});}
        }
      }else if(!event.repeat&&!blocked&&(event.key==='F2'||event.key==='F3')&&!event.metaKey&&!event.ctrlKey&&!event.altKey&&!event.shiftKey
          && !inTrash&&!making&&selectedPaths.length&&selectedPaths.every(p=>!all.find(f=>f.path===p)?.composition)){
        void makeVariant(event.key==='F3');
      }else return;
      event.preventDefault();event.stopImmediatePropagation();
    };
    window.addEventListener('keydown',keys,true);
    return ()=>window.removeEventListener('keydown',keys,true);
  });
  const liveSize=useSession(s=>s.nativeSize),liveMetadata=useSession(s=>s.metadata);
  const selected=selectedPaths.length===1?all.find(e=>e.path===selectedPaths[0]):undefined;
  const info=selected?{...details(selected.path),...(selected.path===selection?liveMetadata:{})}:undefined;
  const dims=selected?.path===selection?liveSize:null;
  const rows:[string,unknown][]=[
    [tz('Filename','文件名'),selected?.name],[tz('Source path','来源路径'),info?.path||(selected as LocalEntry|undefined)?.relativePath||selected?.name],
    [tz('Variant','变体'),selected?.variantIndex?selected.variantIndex+' / '+familySize.get(imageKey(selected)):undefined],
    [tz('Dimensions','尺寸'),dims?`${dims.width} × ${dims.height}`:info?.width&&info.height?`${info.width} × ${info.height}`:null],
    [tz('File size','文件大小'),selected&&!selected.composition?selected.size.toLocaleString()+' B':null],
    [tz('Camera','相机'),[info?.make,info?.model].filter(Boolean).join(' ')],[tz('Lens','镜头'),info?.lens],
    [tz('Capture time','拍摄时间'),info?.datetime_original],
    [tz('Aperture','光圈'),info?.aperture?'ƒ/'+info.aperture:null],['ISO',info?.iso],
    [tz('Shutter speed','快门速度'),info?.shutter_s?info.shutter_s<1?'1/'+Math.round(1/info.shutter_s)+' s':info.shutter_s+' s':null],
    [tz('Focal length','焦距'),info?.focal_mm?info.focal_mm+' mm':null],
    [tz('Rating','星级'),selected?String(notes.photos[selected.path]?.rating??0)+' / 5':null],
    [tz('Keywords','关键词'),selected?notes.photos[selected.path]?.keywords?.join(', '):null],
  ];
  async function combine(mode:'pair'|'double',second=selectedPaths[1]) {
    if(!selectedPaths.length || !second || making)return;
    const originalPick=gridRef.current;
    setMaking(true);setError('');
    try{const row=await openComposition(selectedPaths[0]!,second,mode,selectedPaths.length===1);
      if(albumInfo)commit({...notes,albums:notes.albums.map(a=>a.id===albumInfo.id?{...a,photos:[...a.photos,row.path]}:a)});
      if(gridRef.current===originalPick)pickGrid([row.path]);
      setRefresh(v=>v+1);
    }catch(e){setError(String(e));}finally{setMaking(false);}
  }
  const colorNames = [tz('Red','红'),tz('Orange','橙'),tz('Yellow','黄'),tz('Green','绿'),tz('Blue','蓝'),tz('Pink','粉'),tz('Purple','紫')];
  return <main className="library-page" data-library-trash={inTrash}>
    <aside className="library-sidebar"><h2>{tz('Collections','照片集')}</h2>
      <button className={'collection'+(!album?' on':'')} onClick={() => setAlbum('')}><WorkIcon name="photos"/>{tz('All photographs','全部照片')}<small>{imageCount(frames)}</small></button>
      <button className={'collection'+(inTrash?' on':'')} onClick={()=>{setAlbum('trash');setTrashPicked([]);}}>{tz('Trash','废纸篓')}<small>{imageCount(trash)}</small></button>
      <div className="library-section-title"><h3>{tz('Albums','相册')}</h3><button className="icon-btn" disabled={!loaded} onClick={newAlbum} title={tz('Create an album from the selection','从所选照片创建相册')}><WorkIcon name="plus"/></button></div>
      {outline.map(({album:a,depth,photos}) => <button key={a.id} style={{paddingInlineStart:10+Math.min(depth,10)*12}} className={'collection'+(album===a.id?' on':'')} onClick={() => setAlbum(a.id)}><WorkIcon name="folder"/>{a.name}<small>{imageCount(frames.filter(f=>photos.has(f.path)))}</small></button>)}
      {albumInfo && <div className="catalog-actions"><button className="btn" onClick={()=>editAlbum(false)}>{tz('Rename album','重命名相册')}</button><button className="btn" onClick={()=>editAlbum(true)}>{tz('Delete album','删除相册')}</button></div>}
      {notes.albums.length>0 && selectedPaths.length>0 && <label className="album-add">{tz('Add selection to','将选中照片加入')}<select id="album-target" value="" onChange={e => commit({...notes,albums:notes.albums.map(a=>a.id===e.target.value?{...a,photos:[...new Set([...a.photos,...selectedPaths])]}:a)})}><option value="">{tz('Choose album','选择相册')}</option>{notes.albums.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>}
      <FolderImport onImported={()=>setRefresh(v=>v+1)}/>
      {loaded && <LibraryImport notes={notes} commit={async next=>{
        await platform().storeWrite('Library','notes.json',next);setNotes(next);
      }} onComplete={id=>{setRefresh(n=>n+1);setAlbum(id);}}/>}
    </aside>
    <section className="library-main"><div className="library-heading"><div><h1>{inTrash?tz('Trash','废纸篓'):albumInfo?.name ?? tz('All photographs','全部照片')}</h1><span>{tz('Current library','当前图库')} · {imageCount(filtered)} {tz('photographs','张照片')}</span></div><FolderImport mode="files" onImported={()=>setRefresh(n=>n+1)}/></div>
    {all.length===0 && !inTrash ? <><h2>{tz('Sample photographs','样片')}</h2><div className="sample-library">{samples.map(s => <button key={s.id} onClick={() => onSample(s)}><img src={'/assets/'+s.file} alt=""/><strong>{tz(s.en,s.zh)}</strong><small>{s.width} × {s.height} · JPEG</small></button>)}</div></> : <>
      <div className="library-controls"><label><WorkIcon name="search"/><input id="library-search" value={query} onChange={e=>setQuery(e.target.value)} placeholder={tz('Search filenames','搜索文件名')}/></label>
        <label>{tz('Thumbnail size','缩览大小')}<input type="range" min="64" max="256" value={cell} onChange={e=>setCell(Number(e.target.value))}/></label>
        <select aria-label={tz('Sort','排序')} value={sort} onChange={e=>setSort(e.target.value)}>
          <option value="captured">{tz('Capture date','拍摄日期')}</option><option value="name">{tz('Filename','文件名')}</option>
          <option value="rating">{tz('Rating','星级')}</option><option value="imported">{tz('Import date','导入日期')}</option><option value="added">{tz('Date added','添加日期')}</option>
        </select><button className="btn" aria-pressed={descending} onClick={()=>setDescending(!descending)}>{tz('Reverse order','反向排序')}</button>
        <select id="minimum-rating" aria-label={tz('Filter by rating','按星级筛选')} value={min} onChange={e=>setMin(Number(e.target.value))}><option value="0">{tz('All ratings','全部星级')}</option>{[1,2,3,4,5].map(n=><option key={n} value={n}>{n} ★ {tz('and up','及以上')}</option>)}</select>
        {facet(tz('Colour label','色标'),tag,setTag,labels.slice(),color=>colorNames[labels.findIndex(label=>label===color)]??color)}
        {facet(tz('File type','文件类型'),format,setFormat,frames.map(f=>fileType(f.name)))}
        {facet(tz('Camera','相机'),camera,setCamera,frames.map(f=>details(f.path)?.model))}
        {facet(tz('Lens','镜头'),lens,setLens,frames.map(f=>details(f.path)?.lens))}
        {facet(tz('Capture month','拍摄年月'),month,setMonth,frames.map(f=>details(f.path)?.datetime_original?.slice(0,7)))}
        {facet(tz('Keywords','关键词'),keyword,setKeyword,Object.values(notes.photos).flatMap(n=>n.keywords??[]))}
        <label><input type="checkbox" checked={fav} onChange={e=>setFav(e.target.checked)}/>{tz('Favourites','收藏')}</label>
        {frames.some(f=>!details(f.path)) && <button className="btn" disabled={!!scanning} onClick={()=>void indexFiles()}>{scanning||tz('Read camera metadata','读取拍摄信息')}</button>}</div>
      <div className="library-grid" style={{gridTemplateColumns:'repeat(auto-fill,minmax(min(100%, '+cell+'px),1fr))'}}>{filtered.map(f=> <button key={f.path} className={'library-photo'+(selectedPaths.includes(f.path)?' picked':'')} aria-pressed={selectedPaths.includes(f.path)} data-path={f.path} onClick={e=>void choose(f.path,e.ctrlKey||e.metaKey,e.shiftKey)} onDoubleClick={inTrash?undefined:onDevelop}>
        <div className="library-picture"><Thumb path={f.path} geometry={selection===f.path?geo:saved[f.path]??GEOMETRY_DEFAULT} height={cell}/></div>
        <strong>{f.name}{f.variantIndex && <sup>{f.variantIndex} / {familySize.get(imageKey(f))}</sup>}</strong><span>{notes.photos[f.path]?.color && <i className={'tag-color '+notes.photos[f.path]!.color}/>}<small>{'★'.repeat(notes.photos[f.path]?.rating??0)}</small></span>
      </button>)}</div>{filtered.length===0 && <p>{inTrash && !trash.length?tz('Trash is empty.','废纸篓为空。'):tz('No photographs match these filters.','没有符合筛选条件的照片。')}</p>}
      {!inTrash && <BatchDevelopControls selected={selectedPaths} collection={albumRow?{name:albumRow.album.name,paths:frames.filter(f=>albumRow.photos.has(f.path)).map(f=>f.path)}:undefined}
        catalog={catalogScope}/>}
      {selected && <><button className="btn" aria-expanded={showInfo} onClick={()=>setShowInfo(!showInfo)}>{tz('Photo information','照片信息')}</button>
        {showInfo&&<dl className="library-info">{rows.filter(([,value])=>value!=null&&value!=='').map(([label,value])=><div key={label}><dt>{label}</dt><dd>{String(value)}</dd></div>)}</dl>}</>}
      {inTrash && selectedPaths.length>0 && <div className="rating-tools"><button className="btn" disabled={making} onClick={()=>void removePicked(true)}>{tz('Restore','恢复')}</button>
        <button className="btn" disabled={making} onClick={()=>void removePicked()}>{tz('Delete permanently','永久删除')}</button></div>}
      {!inTrash && selectedPaths.length>0 && <div className="rating-tools"><span>{selectedPaths.length} {tz('selected','张已选')}</span>
        {selected && !selected.composition && <select className="btn" disabled={making} value=""
          aria-label={tz('Make double exposure','创建双重曝光')} onChange={e=>void combine('double',e.target.value)}>
          <option disabled value="">{tz('Make double exposure','创建双重曝光')}</option>
          {filtered.filter(f=>!f.composition).map(f=><option key={f.path} value={f.path}>
            {f.name}{f.variantIndex?' · v'+f.variantIndex:''}{f.path===selected.path?' · '+tz('Same photograph','同一张照片'):''}
          </option>)}
        </select>}
        {selectedPaths.length===2 && selectedPaths.every(path=>!all.find(e=>e.path===path)?.composition) && <>
          <button className="btn" disabled={making} onClick={()=>void combine('pair')}>{tz('Make half-frame pair','创建半格拼接')}</button>
          <button className="btn" disabled={making} onClick={()=>void combine('double')}>{tz('Make double exposure','创建双重曝光')}</button></>}
        {selectedPaths.length>0 && <button className="btn" disabled={!deleteAllowed||making} onClick={()=>void removeVariants()}>{tz('Delete variant','删除变体')}</button>}
        {selectedPaths.length>0 && selectedPaths.every(path=>!frames.find(f=>f.path===path)?.composition) && <span className="variant-actions">
          <button className="btn" disabled={making} onClick={()=>void makeVariant(false)}>{tz('New variant','新建变体')}</button>
          <button className="btn" disabled={making} onClick={()=>void makeVariant(true)}>{tz('Clone variant','复制变体')}</button>
        </span>}
        <button className="btn" disabled={making} onClick={()=>void removePicked()}>{tz('Move to Trash','移到废纸篓')}</button>
        <button className="btn" onClick={()=>mark({favourite:!selectedPaths.every(p=>notes.photos[p]?.favourite)})}>{tz('Toggle favourite','切换收藏')}</button>
        <button className="btn" onClick={()=>{const s=window.prompt(tz('Keywords, separated by commas','关键词，以逗号分隔'),selectedPaths.length===1?notes.photos[selectedPaths[0]!]?.keywords?.join(', ')??'':'');if(s!==null)mark({keywords:[...new Set(s.split(/[,，]/).map(v=>v.trim()).filter(Boolean))]});}}>{tz('Edit keywords','编辑关键词')}</button>
        <fieldset disabled={!loaded}><legend>{tz('Rating','星级')}</legend>{[0,1,2,3,4,5].map(n=><button key={n} title={tz('Rate','设为')+' '+n} onClick={()=>mark({rating:n})} className={n>0 && n<=(selection ? notes.photos[selection]?.rating??0 : 0) ? 'on':''}>{n?'★':'×'}</button>)}</fieldset>
        <fieldset disabled={!loaded}><legend>{tz('Color label','色标')}</legend>{labels.map((v,i)=><button key={v} className={'tag-color '+v} title={colorNames[i]} aria-label={colorNames[i]} onClick={()=>mark({color:v})}/>)}<button aria-label={tz('Clear label','清除色标')} onClick={()=>mark({color:undefined})}>×</button></fieldset><button className="work-button" onClick={onDevelop}>{tz('Develop','冲洗')} <WorkIcon name="arrow"/></button>
      </div>}</>}{error && <p role="alert">{error}</p>}
    </section>
  </main>;
}
