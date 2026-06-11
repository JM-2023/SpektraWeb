import type {Point,Size} from '@shared/geometry';
import {markFrame,type WatermarkPlacement} from '../native/watermarks';
import {placeMarkCenter} from '../native/watermarkGeometry';

export type MarkPart='body'|'rotate'|0|1|2|3;
export type Guide=[Point,Point];
type Frame=ReturnType<typeof markFrame>;

export function markCorners(f:Frame,rotation:number):Point[] {
  const cos=Math.cos(rotation),sin=Math.sin(rotation);
  return [[-1,-1],[1,-1],[1,1],[-1,1]].map(([sx,sy])=>{
    const x=sx!*f.width/2,y=sy!*f.height/2;
    return {x:f.x+x*cos-y*sin,y:f.y+x*sin+y*cos};
  });
}

function halfBounds(f:Frame,rotation:number) {
  const cos=Math.abs(Math.cos(rotation)),sin=Math.abs(Math.sin(rotation));
  return {x:(cos*f.width+sin*f.height)/2,y:(sin*f.width+cos*f.height)/2};
}

function kept(p:WatermarkPlacement,canvas:Size,aspect:number,reanchor=false) {
  const f=markFrame(p,canvas.width,canvas.height,aspect),half=halfBounds(f,p.rotation);
  const hold=(c:number,h:number,length:number)=>2*h>length?length/2:Math.max(h,Math.min(length-h,c));
  return placeMarkCenter({...p,size:f.width/Math.min(canvas.width,canvas.height)},
    {x:hold(f.x,half.x,canvas.width),y:hold(f.y,half.y,canvas.height)},canvas,reanchor);
}

export function settleMark(p:WatermarkPlacement,canvas:Size,aspect:number) {
  return kept(p,canvas,aspect,true);
}

function turn(angle:number,shift:boolean) {
  const step=shift ? Math.PI/12 : Math.PI/2;
  const nearest=Math.round(angle/step)*step;
  if(shift || Math.abs(angle-nearest)<=Math.PI/60)angle=nearest;
  const wrapped=Math.atan2(Math.sin(angle),Math.cos(angle));
  return wrapped<=-Math.PI ? Math.PI : wrapped;
}

// Stage coordinates are measured in source pixels. The snapping distance comes from eight screen points.
export function dragMark(p:WatermarkPlacement,part:MarkPart,canvas:Size,aspect:number,
  start:Point,point:Point,tolerance:number,shift:boolean):{placement:WatermarkPlacement;guides:Guide[]} {
  const f=markFrame(p,canvas.width,canvas.height,aspect), guides:Guide[]=[];
  if(part==='rotate') {
    const angle=p.rotation+Math.atan2(point.y-f.y,point.x-f.x)-Math.atan2(start.y-f.y,start.x-f.x);
    return {placement:{...p,rotation:turn(angle,shift)},guides};
  }
  const short=Math.min(canvas.width,canvas.height);
  if(part!=='body') {
    const corners=markCorners(f,p.rotation),fixed=corners[(part+2)%4]!,corner=corners[part]!;
    const dx=corner.x-fixed.x,dy=corner.y-fixed.y;
    const factor=((point.x-fixed.x)*dx+(point.y-fixed.y)*dy)/(dx*dx+dy*dy);
    const next={...p,size:factor*f.width/short};
    const width=markFrame(next,canvas.width,canvas.height,aspect).width;
    const reach=width/f.width/2;
    return {placement:kept(placeMarkCenter(next,{x:fixed.x+dx*reach,y:fixed.y+dy*reach},canvas),canvas,aspect),guides};
  }
  const rotation=turn(p.rotation,false),half=halfBounds(f,rotation),margin=.04*short;
  const moved=placeMarkCenter({...p,rotation},{x:f.x+point.x-start.x,y:f.y+point.y-start.y},canvas);
  const center=markFrame(moved,canvas.width,canvas.height,aspect);
  function snap(value:number,edge:number,length:number,vertical:boolean) {
    const candidates=[[length/2,length/2],[margin+edge,margin],[length-margin-edge,length-margin]];
    let closest=tolerance,chosen=value,line:number|undefined;
    for(const [target,guide] of candidates) {
      const distance=Math.abs(value-target!);
      if(distance<closest || (distance===closest && line===undefined)){closest=distance;chosen=target!;line=guide;}
    }
    if(line!==undefined)guides.push(vertical?[{x:line,y:0},{x:line,y:canvas.height}]:[{x:0,y:line},{x:canvas.width,y:line}]);
    return chosen;
  }
  const pointSnapped={x:snap(center.x,half.x,canvas.width,true),y:snap(center.y,half.y,canvas.height,false)};
  return {placement:kept(placeMarkCenter(moved,pointSnapped,canvas),canvas,aspect),guides};
}
