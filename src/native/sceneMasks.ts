import {unit} from './maskDisplay';
import type { Point, Size } from '@shared/geometry';

export interface SceneMask {
  id: string;
  name: string;
  local?: import('./localLayers').LocalLayer;
  kind: 'linear' | 'radial';
  a: Point;
  b: Point;
  /** Aspect used to express radial handle offsets. Native radii use units of the source's long edge. */
  radialAspect?: number;
  angle?: number;
  feather: number;
  opacity: number;
  enabled: boolean;
  invert: boolean;
  exposure: number;
  temperature: number;
  tint: number;
}

export function validSceneMasks(value: unknown): SceneMask[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is SceneMask => v && typeof v.id === 'string' && typeof v.name === 'string' &&
    ['linear','radial'].includes(v.kind) && [v.a?.x,v.a?.y,v.b?.x,v.b?.y,v.feather,v.opacity,v.exposure,v.temperature,v.tint].every(Number.isFinite) &&
    (v.radialAspect === undefined || (Number.isFinite(v.radialAspect) && v.radialAspect > 0)) &&
    (v.angle === undefined || Number.isFinite(v.angle))).slice(0,8);
}

// One axis unit is the long edge of the oriented, uncropped source.
function axes(aspect: number): Point { return { x: Math.min(1,aspect), y: Math.min(1,1/aspect) }; }
function rotated(x: number,y: number,angle: number): Point {
  const radians=angle*Math.PI/180, c=Math.cos(radians), s=Math.sin(radians);
  return {x:x*c-y*s,y:x*s+y*c};
}
export function radialRadii(mask: SceneMask, aspect: number) {
  const basis=axes(mask.radialAspect ?? aspect);
  return {rx:Math.abs(mask.b.x-mask.a.x)*basis.x,ry:Math.abs(mask.b.y-mask.a.y)*basis.y};
}
export function maskEndpoint(mask: SceneMask,aspect: number): Point {
  if (mask.kind === 'linear') return mask.b;
  const basis=axes(mask.radialAspect ?? aspect), target=axes(aspect);
  const v=rotated((mask.b.x-mask.a.x)*basis.x,(mask.b.y-mask.a.y)*basis.y,mask.angle ?? 0);
  return {x:mask.a.x+v.x/target.x,y:mask.a.y+v.y/target.y};
}
export function moveMaskPoint(mask: SceneMask,key: 'a'|'b',point: Point,aspect: number): Partial<SceneMask> {
  if (mask.kind === 'linear') return {[key]:point};
  const endpoint=key==='b' ? point : maskEndpoint(mask,aspect);
  const a=key==='a' ? point : mask.a;
  const target=axes(aspect);
  const v=rotated((endpoint.x-a.x)*target.x,(endpoint.y-a.y)*target.y,-(mask.angle ?? 0));
  return {a,b:{x:a.x+v.x/target.x,y:a.y+v.y/target.y},radialAspect:aspect};
}

function planck(t: number) {
  return [
    (.860117757 + .000154118254*t + 1.28641212e-7*t*t) / (1 + .000842420235*t + 7.08145163e-7*t*t),
    (.317398726 + .0000422806245*t + 4.20481691e-8*t*t) / (1 - .0000289741816*t + 1.61456053e-7*t*t),
  ] as const;
}

/** SceneLayerWire.logGain, in the engine's CAT16 cone space. */
export function sceneLogGain(layer: SceneMask): number[] {
  const ev = layer.exposure * Math.LN2;
  if (!layer.temperature && !layer.tint) return [ev,ev,ev];
  // The CCT, Duv and CAT16 cone response of the engine's ProPhoto working white.
  const kelvin = 1e6 / Math.max(40, Math.min(1000, 1e6/4999.337457737916 - 1.06*layer.temperature));
  const offset = .0033424996170560994 + .00034*layer.tint;
  const low = planck(kelvin * .9999), high = planck(kelvin * 1.0001);
  const nx = low[1]-high[1], ny = high[0]-low[0];
  const k = (ny > 0 ? 1 : -1) * offset / Math.hypot(nx,ny);
  const locus = planck(kelvin);
  const u = locus[0]+nx*k, v = locus[1]+ny*k;
  const x = 1.5*u/v, z = (4-u-10*v)/(2*v);
  const white = [.9946447107,1.000930559,.8331818905];
  const gains = [white[0]!/(.401288*x+.650173-.051461*z),white[1]!/(-.250268*x+1.204414+.045854*z),
    white[2]!/(-.002079*x+.048952+.953127*z)];
  const y = .3875265432361371*gains[0]!*white[0]! + .6214474419314753*gains[1]!*white[1]! - .00897398516761252*gains[2]!*white[2]!;
  return gains.map(g => ev + Math.log(g/y));
}

function smooth(x: number) { const t=Math.max(0,Math.min(1,x)); return t*t*(3-2*t); }

/** Coordinates are normalised to the uncropped frame, with distance measured in source pixels. */
function field(layer: SceneMask, aspect: number) {
  const dx=(layer.b.x-layer.a.x)*aspect, dy=layer.b.y-layer.a.y;
  const len2=dx*dx+dy*dy;
  const basis=axes(aspect), radii=radialRadii(layer,aspect);
  const angle=(layer.angle ?? 0)*Math.PI/180,c=Math.cos(angle),s=Math.sin(angle);
  return (x: number,y: number) => {
    const sx=(x-layer.a.x)*aspect, sy=y-layer.a.y;
    let m=0;
    if (layer.kind === 'linear') m=len2>1e-18 ? 1-smooth((sx*dx+sy*dy)/len2) : 0;
    else {
      const mx=(x-layer.a.x)*basis.x, my=(y-layer.a.y)*basis.y;
      const d=Math.hypot((mx*c+my*s)/Math.max(1e-9,radii.rx),(-mx*s+my*c)/Math.max(1e-9,radii.ry));
      const feather=unit(layer.feather);
      m=feather>0 ? 1-smooth((d-1+feather)/feather) : Number(d < 1);
    }
    return layer.invert ? 1-m : m;
  };
}

export function maskPlane(layer: SceneMask, size: Size, out: Uint16Array, aspect = size.width/size.height) {
  const sample=field(layer,aspect);
  for (let y=0; y<size.height; ++y) for (let x=0; x<size.width; ++x) {
    out[y*size.width+x]=Math.round(sample((x+.5)/size.width,(y+.5)/size.height)*65535);
  }
}
