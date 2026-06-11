import {dimensions,extent,keptOn,type Film,type Paper,type Table} from '../lighttable/model';
import {readTable,saveTable} from '../lighttable/store';
import {library} from '../platform/library';

export interface MacTable {
  schemaVersion:number;
  portrait:boolean;
  paper?:string;
  places:{frame:string;on:boolean;x:number;y:number;rot:number;z:number}[];
}

export function tablePlaces(table:MacTable){
  if(![1,2].includes(table.schemaVersion)||typeof table.portrait!=='boolean'||!Array.isArray(table.places)||
      !table.places.every(p=>p&&typeof p.frame==='string'&&typeof p.on==='boolean'&&[p.x,p.y,p.rot,p.z].every(Number.isFinite))){
    throw Error('Cannot read this lighttable.json.');
  }
  return table.places.filter(p=>p.on).sort((a,b)=>a.z-b.z);
}

/** Keep local placements when a snapshot is reopened to locate more originals. */
function position(film:Film,from:Table,to:Table){
  if(from.paper===to.paper&&from.portrait===to.portrait)return keptOn(film,to);
  const size=extent(film),a=dimensions(from),b=dimensions(to);
  const axis=(value:number,from:number,to:number,edge:number)=>from-edge>1e-9?value*(to-edge)/(from-edge):0;
  return keptOn({...film,x:axis(film.x,a.width,b.width,size.width),y:axis(film.y,a.height,b.height,size.height)},to);
}

export async function importMacTable(table:MacTable,frames:Map<string,string>,done?:string[]){
  const places=tablePlaces(table);
  const imported=new Set(done),ready=places.filter(p=>frames.has(p.frame.toLowerCase())&&!imported.has(p.frame));
  if(!ready.length&&done)return done;
  const paper=table.paper?.toUpperCase()??'A4';
  if(!['A4','A5','A6'].includes(paper))throw Error('Unrecognised light table paper.');
  const original:Table={items:[],paper:paper as Paper,portrait:table.portrait};
  let layout=await readTable();
  if(!done&&!layout.items.length){
    layout=original;
    if(!ready.length)await saveTable(layout);
  }
  if(!ready.length)return [];
  const {tablePrint}=await import('../lighttable/print');
  const entries=new Map((await library()).map(e=>[e.path,e]));
  for(const p of ready){
    const path=frames.get(p.frame.toLowerCase())!,entry=entries.get(path);
    if(!entry)continue;
    if(!layout.items.some(f=>f.path===path)){
      if(layout.items.length>=99)throw Error('Cannot import more than 99 photographs onto the light table.');
      const shot=await tablePrint(entry);
      const film=position({path,signature:shot.signature,captured:shot.captured,width:shot.width,height:shot.height,x:p.x,y:p.y,angle:p.rot*180/Math.PI},original,layout);
      const later=places.filter(other=>other.z>p.z).map(other=>frames.get(other.frame.toLowerCase()));
      const items=[...layout.items],at=items.findIndex(item=>later.includes(item.path));
      items.splice(at<0?items.length:at,0,film);
      layout={...layout,items};
      await saveTable(layout,shot);
    }
    imported.add(p.frame);
  }
  return [...imported];
}
