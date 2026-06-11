import {documentsUnder,saveDocument,deleteDocuments} from '../platform/documents';
import type {ProbeResult} from '@shared/protocol';

type Geometry={fx?:number;cx?:number;cy?:number;scale:number;k:number[]};
interface Entry {focal?:number;aperture?:number;distance?:number;geometry:Geometry;red?:Geometry;blue?:Geometry;falloff?:{fx?:number;alpha:number[];points:number[][]}}
interface Variant {name:string;maker:string;model:string;cameraMake:string;bodyNames?:string[];aliases:string[];raw:boolean;sensor:number;width:number;height:number;entries:Entry[]}
export interface LensFile {file:string;variants:Variant[]}
const folder='spk.lcp:';
const changes=new EventTarget();
let cached:Promise<LensFile[]>|undefined;
export const lensFiles=()=>cached??=documentsUnder(folder).then(r=>Object.values(r) as LensFile[]).catch(e=>{cached=undefined;throw e;});
export const lensKey=(p:Variant)=>p.maker+'/'+p.name;
export const watchLensFiles=(f:()=>void)=>{changes.addEventListener('change',f);return ()=>changes.removeEventListener('change',f);};
function changed(){cached=undefined;changes.dispatchEvent(new Event('change'));}
export async function removeLensFile(file:string){await deleteDocuments([folder+file]);changed();}

function descendants(e:Element,key:string){return [...e.getElementsByTagNameNS('*',key)];}
function wrappers(e:Element):Element[] {
  return [e,...Array.from(e.children).filter(c=>['Description','Seq','Alt','Bag'].includes(c.localName)).flatMap(wrappers)];
}
function property(e:Element,key:string):string {
  for(const node of wrappers(e)){
    for(const attr of Array.from(node.attributes))if(attr.localName===key)return attr.value.trim();
    for(const child of Array.from(node.children))if(child.localName===key)return child.textContent?.trim()??'';
  }
  return '';
}
function numeric(e:Element,key:string) {
  const raw=property(e,key);
  if(!raw)return;
  if(/^\+?inf(inity)?$/i.test(raw))return 10000;
  const value=Number(raw);
  return Number.isFinite(value) ? value : undefined;
}
function coeff(e:Element,prefix:string) {
  return [1,2,3].map(i=>numeric(e,prefix+i)).filter((v):v is number=>v!==undefined);
}
function geometry(e:Element):Geometry{return {fx:numeric(e,'FocalLengthX'),cx:numeric(e,'ImageXCenter'),cy:numeric(e,'ImageYCenter'),scale:numeric(e,'ScaleFactor')??1,k:coeff(e,'RadialDistortParam')};}
export function readLCP(xml:string,file:string):LensFile {
  const doc=new DOMParser().parseFromString(xml,'application/xml');
  if(doc.doctype || doc.getElementsByTagName('parsererror').length)throw Error('Invalid lens profile XML');
  const groups=new Map<string,Variant>();
  for(const model of Array.from(doc.getElementsByTagNameNS('*','PerspectiveModel'))){
    let owner=model.parentElement;
    while(owner?.parentElement && !property(owner,'Lens') && !property(owner,'LensPrettyName') && !property(owner,'ProfileName'))owner=owner.parentElement;
    if(!owner)continue;
    const name=property(owner,'LensPrettyName')||property(owner,'Lens')||property(owner,'ProfileName');if(!name)continue;
    const known=['Canon','Nikon','Sony','Sigma','Tamron','Zeiss','Leica','Olympus','Panasonic','Fujifilm','Pentax','Samyang','Hasselblad','DJI','Apple'];
    const maker=known.find(m=>name.toLowerCase().startsWith(m.toLowerCase()))||property(owner,'Make').split(' ')[0]||name.split(' ')[0]!;
    const facts={name,maker,model:property(owner,'Model'),bodyNames:[property(owner,'UniqueCameraModel'),property(owner,'CameraPrettyName')],cameraMake:property(owner,'Make'),raw:property(owner,'CameraRawProfile').toLowerCase()!=='false',
      aliases:[property(owner,'Lens'),...descendants(owner,'AlternateLensNames').flatMap(n=>descendants(n,'li').map(i=>i.textContent??''))],
      sensor:numeric(owner,'SensorFormatFactor')??0,width:numeric(owner,'ImageWidth')??0,height:numeric(owner,'ImageLength')??0};
    const id=JSON.stringify(facts),variant=groups.get(id)??{...facts,entries:[] as Entry[]};
    const red=descendants(model,'ChromaticRedGreenModel')[0],blue=descendants(model,'ChromaticBlueGreenModel')[0];
    const v=descendants(model,'VignetteModel')[0]??descendants(owner,'VignetteModel')[0];
    const nodes=v && descendants(v,'VignetteModelPiecewiseParam')[0];
    const points=nodes?descendants(nodes,'li').map(p=>(p.textContent??'').split(',').map(Number)).filter(p=>p.length===2&&p.every(Number.isFinite)):[];
    variant.entries.push({focal:numeric(owner,'FocalLength'),distance:numeric(owner,'FocusDistance'),aperture:numeric(owner,'ApertureValue'),
      geometry:geometry(model),red:red&&geometry(red),blue:blue&&geometry(blue),falloff:v&&{fx:numeric(v,'FocalLengthX'),alpha:coeff(v,'VignetteModelParam'),points}});
    groups.set(id,variant);
  }
  if(!groups.size)throw Error('No rectilinear lens model in '+file);
  return {file,variants:[...groups.values()]};
}
export async function importLensFile(file:File){
  if(file.size>32*1024*1024)throw Error('Lens profile exceeds 32 MiB');
  const profile=readLCP(await file.text(),file.name);
  await saveDocument(folder+file.name,profile);changed();return profile;
}
function fold(v:string){return v.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/(\d)\s*mm\b/g,'$1').replaceAll('f/','f').replace(/[^a-z0-9.-]/g,'');}
function weights(entries:Entry[], target:(number|undefined)[]):[Entry,number][] {
  let groups:[Entry[],number][]=[[entries,1]];
  const coords=[(e:Entry)=>e.focal??0,(e:Entry)=>-1/Math.max(.001,e.distance??10000),(e:Entry)=>e.aperture??0];
  coords.forEach((coord,i)=>{
    groups=groups.flatMap(([group,w])=>{
      const vals=[...new Set(group.map(coord))].sort((a,b)=>a-b),x=target[i]??vals.at(-1)!;
      const hi=vals.find(v=>v>=x)??vals.at(-1)!,lo=[...vals].reverse().find(v=>v<=x)??vals[0]!;
      const parts=hi===lo ? [[lo,1]] : [[lo,(hi-x)/(hi-lo)],[hi,(x-lo)/(hi-lo)]];
      return parts.map(([v,share])=>[group.filter(e=>coord(e)===v),w*share!] as [Entry[],number]);
    });
  });
  return groups.flatMap(([group,w])=>group.map((e):[Entry,number]=>[e,w/group.length]));
}
/** Monotone cubic interpolation with endpoint extrapolation, as in LensProfile.Radial. */
function curve(xs:number[],ys:number[]) {
  const n=xs.length;if(n<2)return ()=>ys[0]??1;
  const d=xs.slice(1).map((x,i)=>(ys[i+1]!-ys[i]!)/(x-xs[i]!));
  const m=xs.map((_,i)=>i===0?d[0]!:i===n-1?d[n-2]!:d[i-1]!*d[i]!<=0?0:(d[i-1]!+d[i]!)/2);
  d.forEach((s,i)=>{if(!s){m[i]=m[i+1]=0;}else{const a=m[i]!/s,b=m[i+1]!/s,h=Math.hypot(a,b);if(h>3){m[i]=3*a*s/h;m[i+1]=3*b*s/h;}}});
  return (x:number)=>{
    if(x<=xs[0]!)return ys[0]!+m[0]!*(x-xs[0]!);
    if(x>=xs[n-1]!)return ys[n-1]!+m[n-1]!*(x-xs[n-1]!);
    let i=0,j=n-1;while(j-i>1){const k=(i+j)>>1;if(xs[k]!<=x)i=k;else j=k;}
    const h=xs[j]!-xs[i]!,t=(x-xs[i]!)/h;
    return (1+2*t)*(1-t)**2*ys[i]!+t*(1-t)**2*h*m[i]!+t*t*(3-2*t)*ys[j]!+t*t*(t-1)*h*m[j]!;
  };
}
const polynomial=(k:number[],q:number)=>1+q*((k[0]??0)+q*((k[1]??0)+q*(k[2]??0)));
type RequestLens={maker?:string;model?:string;distortion_amount?:number;vignetting_amount?:number;chromatic_aberration?:boolean;hide_distorted?:boolean};
export function resolveLCP(files:LensFile[],probe:ProbeResult,lens:RequestLens) {
  const meta=probe.metadata,manual=lens.model,requested=fold(manual??meta?.lens??'');
  const possible=files.flatMap(p=>p.variants).filter(v=>!manual || !lens.maker || fold(v.maker)===fold(lens.maker));
  const matches=possible.filter(v=>[v.name,...v.aliases].some(n=>requested && fold(n)===requested));
  const sameBody=(v:Variant)=>!!meta?.model && [v.model,...v.bodyNames??[]].some(n=>fold(meta.model!)===fold(n));
  const sameCamera=possible.filter(sameBody);
  const crop=meta?.focal_35mm && meta.focal_mm ? meta.focal_35mm/meta.focal_mm : 0;
  const sensorFactor=crop>=.1 && crop<=10 ? crop : undefined;
  const rank=(v:Variant)=>8*Number(v.raw)+4*Number(sameBody(v))+2*Number(!!meta?.make && fold(v.cameraMake)===fold(meta.make))
    -(sensorFactor && v.sensor>0 ? Math.min(1.9,Math.abs(Math.log(sensorFactor/v.sensor))) : 0);
  const candidates=matches.length ? matches : (!manual&&!requested && new Set(sameCamera.map(lensKey)).size===1 ? sameCamera : []);
  for(const variant of candidates.sort((a,b)=>rank(b)-rank(a))) {
    const calibration=makeCalibration(variant,probe,lens,sensorFactor);
    if(calibration)return calibration;
  }
}
function makeCalibration(v:Variant,probe:ProbeResult,lens:RequestLens,sensorFactor?:number) {
  const meta=probe.metadata;
  const target=[meta?.focal_mm,meta?.focus_distance_m ? -1/Math.max(.001,meta.focus_distance_m) : undefined,meta?.aperture ? 2*Math.log2(meta.aperture):undefined];
  const lead=weights(v.entries,target).sort((a,b)=>b[1]-a[1])[0]![0].geometry;
  const cx=lead.cx??.5,cy=lead.cy??.5,w=Math.max(probe.width,probe.height),h=Math.min(probe.width,probe.height);
  const norm=2*Math.hypot(Math.max(cx,1-cx)*w,Math.max(cy,1-cy)*h)/Math.hypot(w,h);
  const sensor=sensorFactor ?? (v.sensor>0?v.sensor:1), pw=v.width||w,ph=v.height||h;
  const half=21.6333/sensor, side=43.2666/(v.sensor>0?v.sensor:sensor)*Math.max(pw,ph)/Math.hypot(pw,ph);
  function scale(e:Entry,fx=e.geometry.fx) {
    const focal=fx===undefined ? e.focal : fx*side;
    return focal && focal>0 ? norm*half/focal : NaN;
  }
  type Fn=(r:number)=>number;
  const dist=(e:Entry):Fn|undefined=>e.geometry.k.length && Number.isFinite(scale(e)) ? r=>polynomial(e.geometry.k,(scale(e)*r)**2):undefined;
  const tint=(e:Entry,g?:Geometry):Fn|undefined=>g && Number.isFinite(scale(e,g.fx)) ? r=>g.scale*polynomial(g.k,(r*scale(e,g.fx)*(dist(e)?.(r)??1))**2):undefined;
  const vignette=(e:Entry):Fn|undefined=>{
    const f=e.falloff;if(!f||!Number.isFinite(scale(e,f.fx)))return;
    const points=f.points.filter((p,i)=>i===0||p[0]!>f.points[i-1]![0]!);
    const brightness=points.length>1 ? curve(points.map(p=>p[0]!),points.map(p=>p[1]!)) : f.alpha.length ? (r:number)=>polynomial(f.alpha,r*r):undefined;
    return brightness ? r=>1/Math.max(.05,brightness(scale(e,f.fx)*r)):undefined;
  };
  function blend(get:(e:Entry)=>Fn|undefined){
    const list=v.entries.filter(e=>get(e));if(!list.length)return;
    const sources=weights(list,target).map(([e,w])=>({w,fn:get(e)!})),xs=Array.from({length:65},(_,i)=>i*1.25/64);
    return curve(xs,xs.map(x=>sources.reduce((sum,s)=>sum+s.w*s.fn(x),0)));
  }
  const distortion=blend(dist);
  const red=lens.chromatic_aberration===false ? undefined : blend(e=>tint(e,e.red));
  const blue=lens.chromatic_aberration===false ? undefined : blend(e=>tint(e,e.blue));
  const falloff=lens.vignetting_amount ? blend(vignette) : undefined;
  if(!distortion && !red && !blue && !falloff)return;
  const rows=Array.from({length:1024},(_,i)=>{
    const r=i*1.6/1023;
    return [1+(lens.distortion_amount??1)*((distortion?.(r)??1)-1),
      red?.(r)??1,blue?.(r)??1,Math.pow(Math.max(.001,falloff?.(r)??1),lens.vignetting_amount??0)];
  });
  if(rows.some(row=>!row.every(v=>Number.isFinite(v)&&Math.abs(v)<=256)))throw Error('Invalid lens calibration');
  return {cx,cy,hide:lens.hide_distorted!==false&&!!distortion,name:v.name,table:rows.flat()};
}
