import type {Point} from '@shared/geometry';

interface Repair {id:string;radius:number;found?:boolean;shift?:{dx:number;dy:number}}
export interface RepairLayer {
  id:string;name:string;version?:number;on?:boolean;madeOn?:{lensCorrection:boolean};
  dust?: {sensitivity:number;found:number;capped:boolean;finder:number};
  scratches?: {sensitivity:number;found:number;capped:boolean;finder:number};
  spots:(Repair & {centre:Point})[];
  lines:(Repair & {points:string})[];
}
export function repairLayers(value:unknown):RepairLayer[] | undefined {
  if (!Array.isArray(value) || !value.length) return;
  // A later shelf is retained in the source record until a build understands it.
  if (!value.every(l=>l && (l.version ?? 1)===1 && typeof l.id==='string' &&
      Array.isArray(l.spots ?? []) && Array.isArray(l.lines ?? []))) return;
  return value.map(l=>({...l,spots:l.spots ?? [],lines:l.lines ?? []}));
}
function unpack(encoded:string):Point[]{
  const raw=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0)),view=new DataView(raw.buffer),points:Point[]=[];
  for(let i=0;i+3<raw.length;i+=4)points.push({x:view.getUint16(i,true)/65535,y:view.getUint16(i+2,true)/65535});
  return points;
}
export function repairWire(layers?:RepairLayer[]) {
  return layers?.filter(l=>l.on!==false).flatMap(l=>[
    ...l.spots.map(r=>({radius:r.radius,shift:r.shift,points:[r.centre]})),
    ...l.lines.map(r=>({radius:r.radius,shift:r.shift,points:unpack(r.points)})),
  ]);
}

export function retainedPatches(layer:RepairLayer, patches:unknown) {
  const retained=[...layer.spots,...layer.lines];
  const shifts=new Map<string,{dx:number;dy:number}>();
  if(Array.isArray(patches))for(const p of patches){
    const fix=retained[p?.index];
    if(fix && Number.isFinite(p.dx) && Number.isFinite(p.dy))shifts.set(fix.id,{dx:p.dx,dy:p.dy});
  }
  return <T extends Repair>(fix:T):T=>!fix.shift && shifts.has(fix.id)?{...fix,shift:shifts.get(fix.id)}:fix;
}

// Four screen points of picking tolerance around the ring or band, as in RepairStage.hit.
export function repairHit(layer:RepairLayer, point:Point, width:number, height:number):string|undefined {
  const px=point.x*width, py=point.y*height, long=Math.max(width,height);
  for(let i=layer.spots.length-1;i>=0;i--){
    const spot=layer.spots[i]!;
    if(Math.hypot(px-spot.centre.x*width,py-spot.centre.y*height)<=spot.radius*long+4)return spot.id;
  }
  for(let i=layer.lines.length-1;i>=0;i--){
    const line=layer.lines[i]!, trail=unpack(line.points);
    for(let j=1;j<trail.length;j++){
      const a=trail[j-1]!,b=trail[j]!,x=a.x*width,y=a.y*height;
      const dx=b.x*width-x,dy=b.y*height-y,length=dx*dx+dy*dy;
      const t=length?Math.max(0,Math.min(1,((px-x)*dx+(py-y)*dy)/length)):0;
      if(Math.hypot(px-x-t*dx,py-y-t*dy)<=line.radius*long+4)return line.id;
    }
  }
}

export function scratchPoints(points:Point[]) {
  if(points.length<=64)return points;
  return Array.from({length:64},(_,index)=>points[Math.round(index*(points.length-1)/63)]!);
}
