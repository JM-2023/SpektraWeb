import {DEFAULT_RECIPES,decodeRecipes,type ExportRecipe,type ExportSpace} from '../export/recipes';
import {DEFAULT_LAYOUT,papers,type PrintLayout} from '../export/printLayout';
import {platform} from '../platform';

const object=(v:unknown):Record<string,unknown> => v && typeof v==='object' && !Array.isArray(v) ? v as Record<string,unknown> : {};
const number=(v:unknown,initial:number,min:number,max:number) => typeof v==='number' && Number.isFinite(v) ? Math.min(max,Math.max(min,v)) : initial;
const colours:Record<string,ExportSpace>={'sRGB':'sRGB','Display P3':'display-p3','ProPhoto':'prophoto','Adobe RGB':'adobe-rgb'};
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function macExportRecipe(item:unknown):ExportRecipe|undefined {
  const row=object(item);
  if(typeof row.id!=='string' || !uuid.test(row.id))return;
  const fmt=String(row.format).toLowerCase(), format=['heif','tiff','png'].includes(fmt) ? fmt as 'tiff'|'heif'|'png' : 'jpeg';
  const base=DEFAULT_RECIPES.find(p=>p.id.toLowerCase()===String(row.id).toLowerCase()) ?? DEFAULT_RECIPES.find(p=>p.format===format)!;
  const size=object(row.size), space=colours[String(row.colour)] ?? 'display-p3';
  const same=base.format===format && base.colorSpace===space;
  const recipe:ExportRecipe={...base,id:row.id,name:typeof row.title==='string' && row.title.trim() ? row.title.trim() :
    same ? base.name : format.toUpperCase()+' · '+Object.keys(colours).find(k=>colours[k]===space),
    format,bitDepth:format==='tiff'?16:8,colorSpace:space,quality:number(row.quality,95,1,100),
    ppi:number(row.ppi,300,72,1200),tagResolution:row.resolution===true,sizeMode:'full',longEdge:0,
    naming:decodeRecipes([{...base,naming:row.naming}])[0]!.naming,
    destination:row.destination==='Share'?'share':'files',
    ...(row.destination==='Photos'||row.destination==='Share'?{macDestination:row.destination}: {})};
  if ('preview' in size)recipe.sizeMode='preview';
  else if('longEdge' in size){recipe.sizeMode='long';recipe.longEdge=number(object(size.longEdge)._0,3000,1,100000);}
  else if('shortEdge' in size){recipe.sizeMode='short';recipe.shortEdge=number(object(size.shortEdge)._0,2000,1,100000);}
  else if('megapixels' in size){recipe.sizeMode='mp';recipe.megapixels=number(object(size.megapixels)._0,10,.01,150);}
  else if('print' in size){
    const p=object(object(size.print)._0);
    recipe.sizeMode='print';recipe.printUnit=p.unit==='in'?'in':'cm';
    recipe.printWidthMM=number(p.width_mm,0,0,10000);recipe.printHeightMM=number(p.height_mm,0,0,10000);
  }
  return recipe;
}

export type PaperPreset={id:string;name:string;layout:PrintLayout;ppi:number};
type SheetChoice=Pick<PaperPreset,'layout'|'ppi'>;
export const defaultPapers:PaperPreset[]=(['A4','Letter','8×10 in'] as const).map((paper,i)=>({
  id:'5B1D010'+(i+1)+'-0000-4000-8000-5052494E5452', name:paper,ppi:300,
  layout:{...DEFAULT_LAYOUT,paper,unit:i?'in':'mm'},
}));
export function macPaper(value:unknown):SheetChoice|undefined {
  if(!value || typeof value!=='object')return;
  const r=object(value), margins=object(r.margins_mm),pos=object(r.position);
  const name=String(r.paper).replace(/^(\d+)x(\d+)in$/,'$1×$2 in');
  const layout:PrintLayout={...DEFAULT_LAYOUT,paper:name==='custom'||Object.hasOwn(papers,name)?name as PrintLayout['paper']:'A4',
    widthMM:number(r.custom_width_mm,210,1,10000),heightMM:number(r.custom_height_mm,297,1,10000),
    unit:r.unit==='in'||r.unit==='cm'?r.unit:'mm',orientation:r.orientation==='portrait'||r.orientation==='landscape'?r.orientation:'auto',
    placement:r.placement==='fill'?'fill':'fit',linked:r.margins_linked!==false,border:number(r.border_mm,0,0,50),
    margins:{top:number(margins.top,10,0,1000),bottom:number(margins.bottom,10,0,1000),left:number(margins.left,10,0,1000),right:number(margins.right,10,0,1000)},
    position:Math.round(number(pos.column,1,0,2))+3*Math.round(number(pos.row,1,0,2))};
  return {layout,ppi:number(r.ppi,300,72,1200)};
}
export async function paperPresets():Promise<PaperPreset[]> {
  const saved=await platform().storeRead('Print','recipes.json');
  return Array.isArray(saved) ? saved : defaultPapers;
}
export async function importMacRecipes(files:File[],root:string) {
  const own=files.filter(f=>!f.webkitRelativePath||f.webkitRelativePath===root+f.name);
  let exports=0,prints=0,skipped=0;
  for(const file of own.filter(f=>['export-recipes.json','print-recipes.json'].includes(f.name))) {
    const data:unknown=await file.text().then(text=>{try{return JSON.parse(text);}catch{return null;}});
    if(file.name==='export-recipes.json'){
      if(!Array.isArray(data)){skipped++;continue;}
      const stored=await platform().storeRead('Export','recipes.json');
      const rows=Array.isArray(stored)?decodeRecipes(stored):[];
      for(const raw of data){
        const r=macExportRecipe(raw);if(!r){skipped++;continue;}
        if(!rows.some(p=>p.id.toLowerCase()===r.id.toLowerCase())){rows.push(r);exports++;}
      }
      if(exports)await platform().storeWrite('Export','recipes.json',[...rows,...DEFAULT_RECIPES.filter(p=>!rows.some(r=>r.id.toLowerCase()===p.id.toLowerCase()))]);
    }else{
      const db=object(data);
      if(db.version!==1 || !Array.isArray(db.recipes)){skipped++;continue;}
      const stored=await platform().storeRead('Print','recipes.json');
      const rows:PaperPreset[]=Array.isArray(stored)?stored:[];
      for(const entry of db.recipes){
        const e=object(entry), sheet=macPaper(e.layout);
        if(!sheet||typeof e.id!=='string'||!uuid.test(e.id)||typeof e.name!=='string'||Number(e.layout_version??1)>1){skipped++;continue;}
        if(!rows.some(p=>p.id.toLowerCase()===String(e.id).toLowerCase())){rows.push({id:e.id,name:e.name,...sheet});prints++;}
      }
      if(prints)await platform().storeWrite('Print','recipes.json',[...rows,...defaultPapers.filter(p=>!rows.some(r=>r.id.toLowerCase()===p.id.toLowerCase()))]);
      const last=macPaper(db.last);
      if(last && !await platform().storeRead('Print','last.json'))await platform().storeWrite('Print','last.json',last);
    }
  }
  return {exports,prints,skipped};
}
