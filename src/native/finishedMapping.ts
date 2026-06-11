import {sourcePoint,type Geometry,type Point,type Size} from '@shared/geometry';
import type {Sidecar} from '@shared/sidecar';
import {filmGates} from './film';
import type {FinishedContext} from './localLayers';

type Matrix=[number,number,number,number,number,number,number,number,number];
export interface GateMapping {size:Size;center:Point;tilt:number;canvas:Size}

/** The inverse of the actual native keystone resampling, in normalized original coordinates. */
export function perspectiveMap(size:Size,vertical:number,horizontal:number):Matrix|undefined {
  if (!vertical && !horizontal) return;
  const {width:w,height:h}=size,f=Math.max(w,h),rad=Math.PI/180;
  const sa=Math.sin(vertical*rad),ca=Math.cos(vertical*rad),sb=Math.sin(horizontal*rad),cb=Math.cos(horizontal*rad);
  const offsetX=sb/(ca*cb),offsetY=-sa/ca;
  function project(x:number,y:number,fill:number) {
    const u=(x-.5)*w*fill/f+offsetX,v=(y-.5)*h*fill/f+offsetY;
    const ry=ca*v+sa,rz=ca-sa*v,z=sb*u+cb*rz;
    return [z*.5+f/w*(cb*u-sb*rz),z*.5+f/h*ry,z] as const;
  }
  function fits(fill:number) {
    for(const x of [0,1]) for(const y of [0,1]){
      const [px,py,z]=project(x,y,fill);
      if (z<1e-9 || px/z< -1e-6/w || px/z>1+1e-6/w || py/z< -1e-6/h || py/z>1+1e-6/h) return false;
    }
    return true;
  }
  let fill=1;
  if (!fits(fill)) {
    let lo=0,hi=1;
    for(let i=0;i<48;i++){const mid=(hi+lo)/2;if(fits(mid))lo=mid;else hi=mid;}
    fill=Math.max(.001,lo);
  }
  const o=project(0,0,fill),right=project(1,0,fill),down=project(0,1,fill);
  return [right[0]-o[0],down[0]-o[0],o[0],right[1]-o[1],down[1]-o[1],o[1],right[2]-o[2],down[2]-o[2],o[2]];
}

export function applyPerspective(m:Matrix|undefined,p:Point):Point {
  if (!m) return p;
  const z=m[6]*p.x+m[7]*p.y+m[8];
  return {x:(m[0]*p.x+m[1]*p.y+m[2])/z,y:(m[3]*p.x+m[4]*p.y+m[5])/z};
}

/** Match the native resolved_gate, including the saved crop's centre and clearance after straightening. */
export function gateFraming(edit:Sidecar,source:Size):Geometry {
  const edge=edit.params.filmEdge, photo=edit.geometry;
  const gate=filmGates[edge.format];
  if (!gate) return photo;
  const g=(edge.turn+photo.quarterTurns)%2 ? gate[1]/gate[0] : gate[0]/gate[1];
  const {width:w,height:h}=source, kept=edge.framing;
  let cw=Math.min(w,h*g),ch=cw/g,cx=w/2,cy=h/2;
  if (kept && Math.abs((kept.crop.width*w)/(kept.crop.height*h)/g-1)<.01) {
    cw=kept.crop.width*w;ch=kept.crop.height*h;
    cx=kept.crop.x*w+cw/2;cy=kept.crop.y*h+ch/2;
    if (kept.angle!==photo.angle && kept.intendedSize) {
      cw=kept.intendedSize.width*w;ch=kept.intendedSize.height*h;
    }
  }
  const rad=photo.angle*Math.PI/180,co=Math.abs(Math.cos(rad)),si=Math.abs(Math.sin(rad));
  const scale=Math.min(1,2*Math.min(cx,w-cx)/(cw*co+ch*si),2*Math.min(cy,h-cy)/(cw*si+ch*co));
  cw*=scale;ch*=scale;
  return {...photo,crop:{x:(cx-cw/2)/w,y:(cy-ch/2)/h,width:cw/w,height:ch/h}};
}

/** Coordinates of one developed scan in the mask plane of the original. Film rebate has no source. */
export function finishedSampler(ctx:FinishedContext) {
  const {gate,geometry,source}=ctx;
  const m=perspectiveMap(source,geometry.vertical??0,geometry.horizontal??0);
  const co=Math.cos(gate?.tilt??0),si=Math.sin(gate?.tilt??0);
  return (uv:Point):Point|undefined=>{
    let p=uv;
    if (gate) {
      const dx=uv.x*gate.canvas.width-gate.center.x,dy=uv.y*gate.canvas.height-gate.center.y;
      p={x:.5+(co*dx+si*dy)/gate.size.width,y:.5+(-si*dx+co*dy)/gate.size.height};
      if (p.x<0 || p.x>1 || p.y<0 || p.y>1) return;
    }
    return applyPerspective(m,sourcePoint(geometry,p,source));
  };
}
