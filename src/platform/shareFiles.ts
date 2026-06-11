import {api,saveBlob} from '../host/workspace';

const sharePrefix='/exports/.share-';
const activeDirectories=new Set<string>();
export function shareDirectory(){
  const dir=sharePrefix+crypto.randomUUID();
  activeDirectories.add(dir);return dir;
}
export const closeShareDirectory=(dir:string)=>activeDirectories.delete(dir);
export const isShareOutput=(path:string)=>activeDirectories.has(path.slice(0,path.lastIndexOf('/')));

const imageTypes:Record<string,string>={jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',tif:'image/tiff',tiff:'image/tiff',heic:'image/heic',heif:'image/heif'};
export async function exportedFile(path:string,signal?:AbortSignal) {
  const name=path.slice(path.lastIndexOf('/')+1),ext=name.split('.').pop()?.toLowerCase()??'';
  const response=await api('download?'+new URLSearchParams({path}),{signal});
  return new File([await response.blob()],name,{type:imageTypes[ext]??'application/octet-stream'});
}
export function canShareFiles(files:File[]) {
  try{return files.length>0 && typeof navigator.share==='function' && navigator.canShare?.({files})===true;}
  catch{return false;}
}
/** Called directly from a button so the system receives a fresh user activation. */
export async function shareFiles(files:File[]) {
  if(canShareFiles(files)){
    try{await navigator.share({files});return 'shared' as const;}
    catch(e){if((e as Error).name==='AbortError')return 'cancelled' as const;throw e;}
  }
  downloadFiles(files);return 'downloaded' as const;
}
export function downloadFiles(files:File[]) {for(const file of files)saveBlob(file,file.name);}
