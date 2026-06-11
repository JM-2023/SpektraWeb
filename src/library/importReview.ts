import {existingImportDuplicates,supported,type ImportPhoto} from '../platform/library';

export const reviewEvent='spektra-review-import';
export interface ReviewRequest {
  candidates:ImportPhoto[];
  duplicates:Set<string>;
  finish:(selected:ImportPhoto[])=>void;
}
export const candidatePath=(photo:ImportPhoto)=>'file' in photo?photo.relativePath:photo.webkitRelativePath||photo.name;
export async function reviewQuickImport(files:ImportPhoto[]) {
  const candidates=files.filter(photo=>supported(('file' in photo?photo.file:photo).name));
  const duplicates=await existingImportDuplicates(candidates.map(photo=>({file:'file' in photo?photo.file:photo,relativePath:candidatePath(photo)})));
  if(!duplicates.size)return candidates;
  return new Promise<ImportPhoto[]>(finish=>{
    const popup=new CustomEvent<ReviewRequest>(reviewEvent,{cancelable:true,detail:{candidates,duplicates,finish}});
    if(window.dispatchEvent(popup))finish(candidates.filter(p=>!duplicates.has(candidatePath(p))));
  });
}
