import type { AppPaths, FileEntry, Platform } from './index';
import {reviewQuickImport} from '../library/importReview';
import { splitHistory } from '../state/editHistory';
import { acceptedFiles, activeEntry, droppedPhotos, importFiles, library,originalPath,rememberCompositionSources,type PhotoMetadata } from './library';
import {decodeSidecar,encodeSidecar} from '@shared/sidecar';
import {mirrorSources} from '../library/sourceLinks';
import { documentsUnder, loadDocument, saveDocument } from './documents';
import { downloadFile, pathExists, saveBlob } from '../host/workspace';

const rollKey = 'spk.library.roll';
const lastKey = 'spk.library.open';
const sidecars = 'spk.sidecar:';
async function readComposition(path:string,saved:unknown) {
  const {edit,history}=splitHistory(saved);
  const value=decodeSidecar(edit),pair=value.decode.exposurePair;
  if(!pair)return saved;
  const first=pair.first??(await activeEntry(path))?.composition?.first;
  if(!first)return saved;
  // An older history step assumed a fixed bottom photo. Pin that identity
  // before the first swap can change the library entry underneath it.
  for(const step of [...history.undo,...history.redo]){
    const old=step.edit.decode.exposurePair;
    if(old && !old.first)old.first=first;
  }
  async function source(id:string){
    if(id.includes('/compositions/'))return;
    const raw=splitHistory(await loadDocument(sidecars+id)).edit;
    if(!raw)return;
    const edit=decodeSidecar(raw);
    const info=edit.params.filmEdge.active ? await loadDocument('spk.metadata:'+originalPath(id)) as PhotoMetadata|null : null;
    const size=info?.width&&info.height?{width:info.width,height:info.height}:undefined;
    return {edit,size};
  }
  const a=source(first),[left,right]=await Promise.all([a,first===pair.second?a:source(pair.second)]);
  return {...encodeSidecar(mirrorSources(value,first,left,right)),webEditHistory:history};
}
const logLines: string[] = [];
export const renderLog=()=>logLines.join('\n');
function read(key: string) {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { return null; }
}
function write(key: string, value: unknown) { localStorage.setItem(key, JSON.stringify(value)); }
function reported(error: unknown) { window.alert((error as Error).message); }

function pick(folder: boolean): Promise<File[]> {
  return new Promise(resolve => {
    const el = document.createElement('input');
    el.type = 'file'; el.multiple = true; el.accept = acceptedFiles;
    if (folder) el.setAttribute('webkitdirectory', '');
    el.onchange = () => resolve(Array.from(el.files ?? []));
    el.oncancel = () => resolve([]);
    el.click();
  });
}
function setRoll(paths: string[]) {
  if (paths.length) { write(rollKey,paths);write(lastKey,paths); }
  return paths;
}
export async function openSample(name: 'sample' | 'plain_street' | 'plain_bund' = 'sample') {
  const response = await fetch('/assets/' + name + '.jpg');
  if (!response.ok) throw new Error('The sample photograph could not be loaded.');
  return setRoll(await importFiles([new File([await response.blob()], name + '.jpg', { type: 'image/jpeg', lastModified: 0 })]));
}
export function browserPlatform(): Platform {
  const listeners = new Set<(paths: string[]) => void>();
  const logs = '/browser/render-log.txt';
  async function currentRoll(): Promise<FileEntry[]> {
    const files = await library();
    const paths: string[] = read(rollKey) ?? [];
    const byPath = new Map(files.map(entry => [entry.path, entry]));
    return paths.flatMap(path => byPath.get(path) ?? []);
  }
  function hasFile(event: DragEvent) { return event.dataTransfer?.types.includes('Files'); }
  window.addEventListener('dragover', e => { if (hasFile(e)) e.preventDefault(); });
  window.addEventListener('drop', async e => {
    if (!hasFile(e)) return;
    e.preventDefault();
    try {
      const paths = setRoll(await importFiles(await reviewQuickImport(await droppedPhotos(e.dataTransfer!))));
      if (paths.length) for (const listener of listeners) listener(paths);
    } catch (error) { reported(error); }
  });
  return {
    kind: 'browser',
    listImages: currentRoll,
    async expandPaths(paths) {
      const all = await library();
      const byPath = new Map(all.map(file => [file.path, file]));
      return paths.flatMap(path => byPath.get(path) ?? []);
    },
    async sidecarLoad(path, withHistory = false) {
      const raw = await loadDocument(sidecars + path);
      const saved=raw && path.includes('/compositions/') ? await readComposition(path,raw) : raw;
      return withHistory ? saved : splitHistory(saved).edit;
    },
    async sidecarSave(path, value) {
      if(path.includes('/compositions/'))await rememberCompositionSources(path,value);
      await saveDocument(sidecars + path, value); return sidecars + path;
    },
    sidecarPath: async path => sidecars + path,
    storeRead: (area, name) => loadDocument('spk.store:' + area + '/' + name),
    storeWrite: (area, name, value) => saveDocument('spk.store:' + area + '/' + name, value),
    takeLaunchPaths: async () => read(lastKey) ?? [],
    pathExists, ensureDir: async () => {},
    appPaths: async (): Promise<AppPaths> => ({ appData: 'IndexedDB', sidecars, logs, home: '/imports', pictures: '/exports', os: 'web', version: '2.4.3' }),
    async pickFolder(title) {
      if (/export|导出/i.test(title)) return '/exports';
      try { const paths=await importFiles(await reviewQuickImport(await pick(true))); return setRoll(paths).length ? '/imports' : null; }
      catch (error) { reported(error); return null; }
    },
    async pickFiles() {
      try { const paths=await importFiles(await reviewQuickImport(await pick(false))); return paths.length ? setRoll(paths) : paths; }
      catch (error) { reported(error); return []; }
    },
    pickSave: async (_title, path) => '/exports/' + path.split(/[\\/]/).pop(),
    async reveal(path) {
      if (path === logs) { saveBlob(new Blob([logLines.join('\n')]), 'SpektraWeb.log'); return; }
      if (path.startsWith(sidecars)) {
        const data = path === sidecars ? Object.fromEntries(Object.entries(await documentsUnder(sidecars)).map(([key,value])=>[key,splitHistory(value).edit])) : splitHistory(await loadDocument(path)).edit;
        saveBlob(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), (path.split('/').pop() ?? 'edits').replace(/:/g, '') + '.spektra.json');
        return;
      }
      await downloadFile(path);
    },
    openUrl: async url => { window.open(url, '_blank', 'noopener,noreferrer'); },
    message: async (title, message) => window.alert(title + '\n\n' + message),
    confirm: async (title, message) => window.confirm(title + '\n\n' + message),
    onOpenPaths: () => () => {},
    onDrop(cb) { listeners.add(cb); return () => listeners.delete(cb); },
    setTitle: async () => { document.title = 'SpektraWeb'; },
    log(level, message) {
      logLines.push(new Date().toISOString() + ' ' + level + ' ' + message);
      if (logLines.length > 300) logLines.shift();
      console[level](message);
    },
    async toggleFullscreen() { if (document.fullscreenElement) await document.exitFullscreen(); else await document.documentElement.requestFullscreen(); },
  };
}

export function selectRoll(paths:string[]) { write(rollKey,paths);write(lastKey,paths);return paths; }
