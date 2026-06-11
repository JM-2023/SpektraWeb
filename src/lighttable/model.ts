// Physical layout from SpektraLab's LightTableModel.swift. Coordinates are in
// millimetres about the centre of the paper; positive y points upwards.
export const paperSizes = { A4: [297, 210], A5: [210, 148], A6: [148, 105] } as const;
export type Paper = keyof typeof paperSizes;
export interface Film { signature?: string; captured?:string; path: string; width: number; height: number; x: number; y: number; angle: number }
export interface Table { paper: Paper; portrait: boolean; items: Film[] }
export const freshTable: Table = { paper:'A4', portrait:false, items:[] };
export function dimensions(table:Table) {
  const [width,height] = paperSizes[table.paper];
  return table.portrait ? {width:height,height:width} : {width,height};
}
export function extent(f:Film) {
  const a=f.angle*Math.PI/180, c=Math.abs(Math.cos(a)),s=Math.abs(Math.sin(a));
  return {width:f.width*c+f.height*s,height:f.height*c+f.width*s};
}
const clamp=(v:number,lo:number,hi:number)=>Math.min(Math.max(v,lo),hi);
export function keptOn(f:Film,t:Table):Film {
  const p=dimensions(t),e=extent(f), x=Math.max(0,(p.width-e.width)/2),y=Math.max(0,(p.height-e.height)/2);
  return {...f,x:clamp(f.x,-x,x),y:clamp(f.y,-y,y)};
}
function freeSpot(f:Film,t:Table):Film {
  const p=dimensions(t),w=f.width,h=f.height;
  const x0=-p.width/2+10+w/2,x1=p.width/2-3-w/2;
  const y0=-p.height/2+3+h/2,y1=p.height/2-10-h/2;
  const boxes=t.items.filter(a=>a.path!==f.path).map(a=>({...extent(a),x:a.x,y:a.y}));
  const free=(x:number,y:number)=>boxes.every(b=>Math.abs(x-b.x)>=(b.width+w)/2+3 || Math.abs(y-b.y)>=(b.height+h)/2+3);
  const sx=clamp(f.x,Math.min(x0,x1),Math.max(x0,x1)),sy=clamp(f.y,Math.min(y0,y1),Math.max(y0,y1));
  if(free(sx,sy)) return keptOn({...f,x:sx,y:sy},t);
  let nearest=Infinity,best={...f,x:sx,y:sy};
  for(let y=y0;y<=y1;y+=2.5) for(let x=x0;x<=x1;x+=2.5) {
    const d=(x-f.x)**2+(y-f.y)**2;
    if(d<nearest && free(x,y)) {nearest=d;best={...f,x,y};}
  }
  if(nearest!==Infinity) return best;
  return keptOn({...f,x:sx,y:sy},t);
}
function leastCovered(f:Film,t:Table) {
  const p=dimensions(t),w=f.width,h=f.height;
  const boxes=t.items.map(a=>({...extent(a),x:a.x,y:a.y}));
  let least=Infinity,nearest=Infinity,best=keptOn(f,t);
  const rx=Math.max(0,(p.width-w)/2),ry=Math.max(0,(p.height-h)/2);
  for(let y=-ry;y<=ry;y+=5) for(let x=-rx;x<=rx;x+=5) {
    const overlap=boxes.reduce((sum,b)=> {
      const dx=Math.max(0,Math.min(x+w/2,b.x+b.width/2)-Math.max(x-w/2,b.x-b.width/2));
      const dy=Math.max(0,Math.min(y+h/2,b.y+b.height/2)-Math.max(y-h/2,b.y-b.height/2));
      return sum+(dx*dy)**2;
    },0);
    const d=(x-f.x)**2+(y-f.y)**2;
    if(overlap<least-1e-6 || (Math.abs(overlap-least)<=1e-6 && d<nearest)) {least=overlap;nearest=d;best={...f,x,y};}
  }
  return best;
}
function overlap(a: Film, b: Film) {
  const x=extent(a),y=extent(b);
  const w=Math.min(a.x+x.width/2,b.x+y.width/2)-Math.max(a.x-x.width/2,b.x-y.width/2);
  const h=Math.min(a.y+x.height/2,b.y+y.height/2)-Math.max(a.y-x.height/2,b.y-y.height/2);
  return Math.max(0,w)*Math.max(0,h);
}
export function place(f:Film,t:Table):Film {
  const candidate=freeSpot(f,t);
  return t.items.some(o=>o.path!==f.path && overlap(candidate,o)>0) ? leastCovered(f,{...t,items:t.items.filter(o=>o.path!==f.path)}) : candidate;
}

// The Mac model uses SplitMix64 so the same seed lays the same pile.
function seeded(seed:bigint) {
  let state=seed;
  function next(){
    state=BigInt.asUintN(64,state+0x9e3779b97f4a7c15n);
    let z=BigInt.asUintN(64,(state^(state>>30n))*0xbf58476d1ce4e5b9n);
    z=BigInt.asUintN(64,(z^(z>>27n))*0x94d049bb133111ebn);
    return z^(z>>31n);
  }
  return {next,unit:()=>Number(next()>>11n)/(2**53)};
}

export function arrange(t:Table,mode:'random'|'scatter',seed:bigint):Table {
  const rng=seeded(seed),{width,height}=dimensions(t);
  const roomy=t.items.reduce((sum,f)=>sum+(f.width+3)*(f.height+3),0)<=.6*width*height;
  let best=t.items,lowest=Infinity,leastCrowded=Infinity;
  for(let attempt=0;attempt<(mode==='random' && roomy?12:1);attempt++){
    const shuffled=[...t.items],laid:Film[]=[];
    for(let i=shuffled.length-1;i>0;i--){
      const j=Number(rng.next()%BigInt(i+1));[shuffled[i],shuffled[j]]=[shuffled[j]!,shuffled[i]!];
    }
    let crowded=0,score=0;
    for(const film of shuffled){
      const angle=mode==='random'?0:Math.round(film.angle/90)*90+(2*rng.unit()-1)*9;
      const f={...film,angle};
      const e=extent(f),rx=Math.max(0,(width-e.width)/2),ry=Math.max(0,(height-e.height)/2);
      const candidate=()=>({...f,x:(2*rng.unit()-1)*rx,y:(2*rng.unit()-1)*ry});
      const cost=(c:Film)=>laid.reduce((s,other)=>s+overlap(c,other)**2,0);
      let at=candidate();
      if(mode==='random'){
        const partial={...t,items:laid};
        const first=freeSpot(at,partial);
        if(!laid.every(other=>Math.abs(first.x-other.x)>=(first.width+other.width)/2+3-1e-9 ||
          Math.abs(first.y-other.y)>=(first.height+other.height)/2+3-1e-9)) crowded++;
        at=laid.some(other=>overlap(first,other)>0)?leastCovered(at,partial):first;
      }else{
        let least=cost(at);
        for(let i=1;i<8;i++){const next=candidate(),value=cost(next);if(value<least){at=next;least=value;}}
      }
      const placed=keptOn(at,t);score+=cost(placed);laid.push(placed);
    }
    if(crowded<leastCrowded || (crowded===leastCrowded && score<lowest)){best=laid;leastCrowded=crowded;lowest=score;}
    if(!crowded)break;
  }
  return {...t,items:best};
}
export function settle(angle:number) {const q=Math.round(angle/90)*90;return Math.abs(q-angle)<4?q:angle;}
export interface FilmDates {captured:number; imported:number}
export function tidy(t:Table,dates?:ReadonlyMap<string,FilmDates>):Table {
  const p=dimensions(t),across=p.width-13,down=p.height-13;
  const films=t.items.map(f=>({...f,angle:Math.round(f.angle/90)*90}));
  if(dates)films.sort((a,b)=>{
    const first=dates.get(a.path),second=dates.get(b.path);
    if(!first || !second)return Number(!!second)-Number(!!first);
    return first.captured-second.captured || first.imported-second.imported;
  });
  type Row = { films: Film[]; width:number; height:number };
  function pack(share:number) {
    const rows: Row[]=[];
    for(const f of films) {
      const e=extent(f),row=rows.at(-1);
      if(row) {
        const prev=extent(row.films.at(-1)!);
        const reach=row.width-prev.width+share*(prev.width+6)+e.width;
        if(reach<=across+1e-9) {row.films.push(f);row.width=reach;row.height=Math.max(row.height,e.height);continue;}
      }
      rows.push({films:[f],width:e.width,height:e.height});
    }
    return rows;
  }
  function fit(rows:Row[]) {
    const steps=rows.slice(0,-1).reduce((v,r)=>v+r.height+6,0);
    return steps?Math.min(1,Math.max(0,down-rows.at(-1)!.height)/steps):1;
  }
  let h=1,score=fit(pack(1));
  if(score<1) for(let i=19;i>=4;i--) {
    const trial=i/20, next=Math.min(trial,fit(pack(trial)));
    if(next>score+1e-9){score=next;h=trial;}
  }
  const rows=pack(h),v=fit(rows);
  const total=rows.slice(0,-1).reduce((s,r)=>s+v*(r.height+6),0)+(rows.at(-1)?.height??0);
  let y=-3.5+total/2;
  const items:Film[]=[];
  for(const row of rows) {
    let x=3.5-row.width/2;
    for(const f of row.films) {
      const e=extent(f);
      items.push(keptOn({...f,x:x+e.width/2,y:y-(v<1||h<1?e.height:row.height)/2},t));
      x+=h*(e.width+6);
    }
    y-=v*(row.height+6);
  }
  return {...t,items};
}
