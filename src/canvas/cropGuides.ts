import {MAX_ANGLE,rotated,type Geometry,type Point,type Size} from '@shared/geometry';
import {clamp} from '@shared/math';
import {applyPerspective,perspectiveMap} from '../native/finishedMapping';

export type GuideMode='horizontals'|'verticals'|'rectangle';
type Matrix=NonNullable<ReturnType<typeof perspectiveMap>>;
type Triple=[number,number,number];
export const guideLines:Record<GuideMode,[number,number,boolean][]>={
  horizontals:[[0,1,true],[2,3,true]],verticals:[[0,1,false],[2,3,false]],
  rectangle:[[0,1,true],[3,2,true],[0,3,false],[1,2,false]],
};
export function initialGuides(mode:GuideMode,g:Geometry,size:Size):Point[] {
  const pairs:Record<GuideMode,[number,number][]>={
    horizontals:[[.2,1/3],[.8,1/3],[.2,2/3],[.8,2/3]],
    verticals:[[1/3,.2],[1/3,.8],[2/3,.2],[2/3,.8]],
    rectangle:[[.2,.2],[.8,.2],[.8,.8],[.2,.8]],
  };
  const m=perspectiveMap(size,g.vertical??0,g.horizontal??0);
  return pairs[mode].map(([u,v])=>{
    const point=rotated(g,{x:g.crop.x+g.crop.width*u,y:g.crop.y+g.crop.height*v},size);
    const source=applyPerspective(m,point);
    return {x:clamp(source.x,0,1),y:clamp(source.y,0,1)};
  });
}

/** In projective coordinates the adjugate is the inverse up to a scalar, which cancels on projection. */
export function forwardPerspective(m:Matrix|undefined):Matrix|undefined {
  if(!m)return;
  const [a,b,c,d,e,f,g,h,i]=m;
  return [e*i-f*h,c*h-b*i,b*f-c*e,f*g-d*i,a*i-c*g,c*d-a*f,d*h-e*g,b*g-a*h,a*e-b*d];
}

function solve3(rows:number[][],rhs:number[]):Triple|undefined {
  const [a,b,c,d,e,f,g,h,i]=rows.flat() as Matrix;
  const det=a*(e*i-f*h)-b*(d*i-f*g)+c*(d*h-e*g);
  if(Math.abs(det)<=1e-18)return;
  const [x,y,z]=rhs as Triple;
  return [((e*i-f*h)*x+(c*h-b*i)*y+(b*f-c*e)*z)/det,
    ((f*g-d*i)*x+(a*i-c*g)*y+(c*d-a*f)*z)/det,((d*h-e*g)*x+(b*g-a*h)*y+(a*e-b*d)*z)/det];
}

/** Same bounded least-squares fit as CropGuides.solve. The two-line modes hold one perspective dial. */
export function solveCropGuides(mode:GuideMode,points:Point[],g:Geometry,size:Size) {
  if(points.length!==4)return;
  const lines=guideLines[mode],w=Math.max(1,size.width),h=Math.max(1,size.height);
  for(const [a,b] of lines)if(Math.hypot((points[a]!.x-points[b]!.x)*w,(points[a]!.y-points[b]!.y)*h)<4)return;
  const free=[mode!=='horizontals',mode!=='verticals',true];
  function residual([v,horiz,angle]:Triple) {
    const map=forwardPerspective(perspectiveMap(size,clamp(v,-30,30),clamp(horiz,-30,30)));
    const radians=-angle*Math.PI/180,cos=Math.cos(radians),sin=Math.sin(radians);
    const projected=points.map(pt=>{
      const q=applyPerspective(map,pt);
      return {x:q.x*w*cos-q.y*h*sin,y:q.x*w*sin+q.y*h*cos};
    });
    return lines.map(([i,j,level])=>{
      const a=projected[i]!,b=projected[j]!,dx=b.x-a.x,dy=b.y-a.y;
      const r=level?Math.atan2(dy,dx):Math.atan2(dx,dy);
      return r>Math.PI/2?r-Math.PI:r<=-Math.PI/2?r+Math.PI:r;
    });
  }
  const limit=(x:Triple):Triple=>[clamp(x[0],-30,30),clamp(x[1],-30,30),clamp(x[2],-MAX_ANGLE,MAX_ANGLE)];
  const cost=(r:number[])=>r.reduce((sum,v)=>sum+v*v,0);
  let x=limit([g.vertical??0,g.horizontal??0,g.angle]),lambda=.001;
  for(let n=0;n<60;n++){
    const r=residual(x);
    const jac=free.map((enabled,i)=>{
      if(!enabled)return r.map(()=>0);
      const up:Triple=[...x],down:Triple=[...x];up[i]=up[i]!+.01;down[i]=down[i]!-.01;
      const plus=residual(up),minus=residual(down);
      return plus.map((v,j)=>(v-minus[j]!)/.02);
    });
    const dot=(a:number[],b:number[])=>a.reduce((sum,v,i)=>sum+v*b[i]!,0);
    const a=jac.map((p,i)=>jac.map((q,j)=>i===j?(free[i]?dot(p,q)*(1+lambda)+1e-12:1):dot(p,q)));
    const step=solve3(a,jac.map(row=>-dot(row,r)));if(!step)break;
    const next=limit([x[0]+step[0],x[1]+step[1],x[2]+step[2]]);
    if(cost(residual(next))<cost(r)){
      x=next;lambda=Math.max(lambda/10,1e-9);
      if(step.reduce((s,v)=>s+Math.abs(v),0)<1e-5)break;
    }else {lambda*=10;if(lambda>1e8)break;}
  }
  return {vertical:x[0],horizontal:x[1],angle:x[2]};
}
