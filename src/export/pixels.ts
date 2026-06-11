import {coverage} from '../native/maskDisplay';
import {finishedSampler} from '../native/finishedMapping';
import { bilinear, controls, type FinishedPlanes } from '../native/localLayers';
import { type Adjustments, curveTables, layer2Pixel, layer2Uniforms } from '@shared/adjustments';
import { type Geometry, isIdentity, sourcePoint } from '@shared/geometry';

export type FilePixelArgs = [
  src:Uint16Array, srcSize:{width:number;height:number}, geometry:Geometry, adjustments:Adjustments,
  out:{width:number;height:number}, midGrey:number, sheet?:import('./printLayout').SheetPlan, finished?:FinishedPlanes,
];

/** RGBA16 for a bounded display or an ungraded file; encoded RGB float for a graded file's target transform. */
export function filePixels(...args: FilePixelArgs): Uint16Array;
export function filePixels(...args: [...FilePixelArgs,'rgbf32']): Float32Array;
export function filePixels(...[src,srcSize,g,a,out,midGrey,sheet,finished,format]: FilePixelArgs | [...FilePixelArgs,'rgbf32']):Uint16Array | Float32Array {
  const u = layer2Uniforms(a, midGrey);
  const tables = u.curvesActive ? curveTables(a.curves) : null;
  const local = { ...u, wbGain:[...u.wbGain] as [number,number,number] };
  const mapFinished = finished && finishedSampler(finished);
  const amounts = new Float64Array(controls.length);
  const deltas = finished?.layers.map(l=>controls.map(k=>(l.finished?.[k] ?? 0)*coverage(l)));
  const { width: W, height: H } = srcSize;
  const extended = format === 'rgbf32';
  const channels = extended ? 3 : 4;
  const count = out.width * out.height * channels;
  const res = extended ? new Float32Array(count) : new Uint16Array(count);
  const k = 1 / 65535;
  const identity = isIdentity(g);
  if (sheet) res.fill(extended ? 1 : 65535);
  const drawn = sheet?.visible ?? { x: 0, y: 0, width: out.width, height: out.height };
  const placed = sheet?.placed ?? drawn;
  for (let y = drawn.y; y < drawn.y + drawn.height; y++) {
    for (let x = drawn.x; x < drawn.x + drawn.width; x++) {
      const uv = { x: (x - placed.x + 0.5) / placed.width, y: (y - placed.y + 0.5) / placed.height };
      const s = identity ? uv : sourcePoint(g, uv, srcSize);
      const fx = Math.min(Math.max(s.x * W - 0.5, 0), W - 1);
      const fy = Math.min(Math.max(s.y * H - 0.5, 0), H - 1);
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      const x1 = Math.min(x0 + 1, W - 1);
      const y1 = Math.min(y0 + 1, H - 1);
      const tx = fx - x0;
      const ty = fy - y0;
      const c: [number, number, number] = [0, 0, 0];
      for (let ch = 0; ch < 3; ch++) {
        const p00 = src[(y0 * W + x0) * 4 + ch]!;
        const p01 = src[(y0 * W + x1) * 4 + ch]!;
        const p10 = src[(y1 * W + x0) * 4 + ch]!;
        const p11 = src[(y1 * W + x1) * 4 + ch]!;
        c[ch] = ((p00 * (1 - tx) + p01 * tx) * (1 - ty) + (p10 * (1 - tx) + p11 * tx) * ty) * k;
      }
      let uniforms=u;
      if (finished && deltas && mapFinished) {
        const point=mapFinished(s);
        if (point && point.x>=0 && point.x<=1 && point.y>=0 && point.y<=1) {
          amounts.fill(0);
          for (const [i,plane] of finished.planes.entries()) {
            const k=bilinear(plane,finished.size.width,finished.size.height,point.x,point.y)/65535;
            if (k) for(let j=0;j<controls.length;j++) amounts[j]! += k*deltas[i]![j]!;
          }
          local.exposureGain=2**(a.exposure+amounts[0]!);
          local.contrast=(a.contrast+amounts[1]!)/100;
          local.brightness=(a.brightness+amounts[2]!)/100;
          local.highlights=(a.highlights+amounts[3]!)/100;
          local.shadows=(a.shadows+amounts[4]!)/100;
          local.blackPoint=(a.blackPoint+amounts[5]!)/100;
          local.whitePoint=(a.whitePoint+amounts[6]!)/100;
          local.saturation=1+(a.saturation+amounts[7]!)/100;
          local.vibrance=(a.vibrance+amounts[8]!)/100;
          const t=(a.temperature+amounts[9]!)/100;
          local.wbGain[0]=1+.18*t; local.wbGain[1]=1-.12*(a.tint+amounts[10]!)/100; local.wbGain[2]=1-.18*t;
          uniforms=local;
        }
      }
      const rgb = layer2Pixel(c, uniforms, tables, s.x, s.y);
      const o = (y * out.width + x) * channels;
      if (extended) {
        res.set(rgb,o);
      } else {
        for (let ch=0;ch<3;ch++) res[o+ch] = Math.round(Math.min(1,Math.max(0,rgb[ch]!))*65535);
        res[o+3] = 65535;
      }
    }
  }
  return res;
}

