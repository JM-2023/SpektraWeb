import {platform} from '../platform';
import type {CatalogueNotes} from './catalog';

export const ratingChange='spektra-library-ratings';
let pending:Promise<void>=Promise.resolve();
export function ratePhotographs(paths:string[],rating:number) {
  const work=pending.then(async()=>{
    const stored=await platform().storeRead('Library','notes.json') as CatalogueNotes|null;
    const notes=stored??{photos:{},albums:[]},photos={...notes.photos};
    for(const path of paths)photos[path]={...photos[path],rating};
    const next={...notes,photos};
    await platform().storeWrite('Library','notes.json',next);
    window.dispatchEvent(new CustomEvent(ratingChange,{detail:next}));
  });
  pending=work.catch(()=>{});return work;
}
