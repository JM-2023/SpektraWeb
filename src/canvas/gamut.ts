import parameters from './gamutParameters.json';
import type {ExportSpace} from '../export/recipes';

export const canvasGamuts = {prophoto:'ProPhoto RGB','display-p3':'Display P3','adobe-rgb':'Adobe RGB',sRGB:'sRGB'} as const;
type ProofSpace = keyof typeof parameters;
export interface GamutData {space:ProofSpace; table:Float32Array; setup:typeof parameters.sRGB}
const loading = new Map<ProofSpace,Promise<GamutData>>();

export async function loadGamut(space:ExportSpace):Promise<GamutData|null> {
  if(space!=='sRGB' && space!=='adobe-rgb')return null;
  const existing=loading.get(space);
  if(existing)return existing;
  const setup=parameters[space];
  const pending=fetch('/assets/proof/'+(space==='sRGB'?'srgb':'adobe')+'.f32').then(async response=>{
    if(!response.ok)throw Error('Could not load the '+canvasGamuts[space]+' proof.');
    const table=new Float32Array(await response.arrayBuffer());
    if(table.length!==setup.cmax_cols*setup.cmax_rows)throw Error('Invalid gamut table.');
    return {space,setup,table};
  });
  loading.set(space,pending);
  try{return await pending;}catch(error){loading.delete(space);throw error;}
}
