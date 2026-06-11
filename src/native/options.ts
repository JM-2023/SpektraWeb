import { decodeGeometry, isIdentity, type Geometry } from '@shared/geometry';
import { decodeSidecar, type DecodeSettings } from '@shared/sidecar';
import { sourceDecodeWire, isRawPath } from '@shared/whiteBalance';
import type { SchemaField, WireParams } from '@shared/protocol';

export const fields = new Map<string, SchemaField>();
export function registerFields(list: SchemaField[]) {
  fields.clear();
  for (const field of list) fields.set(field.name, field);
}
export interface Placement { scale: number; x: number; y: number; quarterTurns: number; flipped?: boolean }
export const centered: Placement = {scale: 1, x: 0, y: 0, quarterTurns: 0};
function validPlacement(v: unknown): Placement {
  const input = v && typeof v === 'object' ? v as Partial<Placement> : {};
  const held = (k: keyof Omit<Placement, 'flipped'>, min: number, max: number) => {
    const n = input[k];
    return typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : centered[k];
  };
  return { scale:held('scale',1,4), x:held('x',-1,1), y:held('y',-1,1),
    ...(input.flipped === true ? {flipped:true} : {}), quarterTurns: ((Math.round(held('quarterTurns',-4,4)) % 4) + 4) % 4 };
}
type Size = {width:number; height:number};
export function orientPlacement(input: Placement | undefined, size: Size, turned: boolean): Placement {
  const p = input ?? centered;
  const q = p.quarterTurns;
  const wide = q % 2 === 0 ? size.width > size.height : size.width < size.height;
  if (size.width === size.height || wide === turned) return p;
  return {...p, quarterTurns: q % 2 === 0 ? q+1 : q-1, x:0, y:0};
}
export interface ExposurePair {
  /** The library row is stable even when its bottom photograph is exchanged. */
  first?: string;
  origin?: string;
  empty?: 'first'|'second';
  firstDated?: boolean;
  secondDated?: boolean;
  exposureScope?: { first?: 'frame'|'film'; second?: 'frame'|'film' };
  meterReadings?: {first?: PairReading;second?: PairReading};
  turned?: boolean;
  doubleVersion?: 2;
  secondDecode?: DecodeSettings;
  secondCut?: Geometry;
  firstPlacement?: Placement;
  secondPlacement?: Placement;
  mode: 'pair' | 'double';
  second: string;
  swap?: boolean;
  balance?: number;
  firstEV?: number;
  secondEV?: number;
  firstMeter?: string;
  secondMeter?: string;
  secondTemperature?: number;
  secondTint?: number;
  spacing?: number;
}
type Reading = {key:string; ev:number};
export interface PairReading extends Reading { previous?: Reading[] }
export function exposurePair(value: unknown): ExposurePair | undefined {
  if (!value || typeof value !== 'object') return;
  const p = value as Partial<ExposurePair>;
  if (typeof p.second !== 'string' || !p.second.startsWith('/imports/') || (p.mode !== 'pair' && p.mode !== 'double')) return;
  const bounded = (v: unknown, lo: number, hi: number, fallback: number) => typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
  const meter = (name: unknown) => typeof name === 'string' && ['balanced','center','protect_highlights','protect_shadows','center_weighted','average','median'].includes(name) ? name : '';
  const secondDecode = p.secondDecode && typeof p.secondDecode === 'object'
    ? decodeSidecar({decode: {...p.secondDecode, exposurePair: undefined}}).decode : undefined;
  const meterReadings:NonNullable<ExposurePair['meterReadings']>={};
  const validReading=(r?:Reading):r is Reading=>!!r && typeof r.key==='string' && Number.isFinite(r.ev) && Math.abs(r.ev)<=64;
  for(const side of ['first','second'] as const) {
    const held=p.meterReadings?.[side];
    if(!validReading(held))continue;
    const previous=p.mode==='double' && Array.isArray(held.previous)
      ? held.previous.slice(0,7).filter(validReading).map(({key,ev})=>({key,ev})) : [];
    meterReadings[side]={key:held.key,ev:held.ev,...(previous.length?{previous}:{})};
  }
  return { turned: p.turned === true, doubleVersion: p.doubleVersion === 2 ? 2 : undefined, secondDecode,
    ...(typeof p.first==='string' && p.first.startsWith('/imports/') && !p.first.includes('/compositions/') ? {first:p.first} : {}),
    ...(p.mode==='double' && typeof p.origin==='string' ? {origin:p.origin} : {}),
    ...(p.mode==='double' && (p.empty==='first'||p.empty==='second') ? {empty:p.empty} : {}),
    ...(p.mode==='pair' && p.firstDated===false ? {firstDated:false} : {}),
    ...(p.mode==='pair' && p.secondDated===false ? {secondDated:false} : {}),
    ...(p.mode==='pair' && p.exposureScope ? {exposureScope:{first:p.exposureScope.first==='film'?'film':'frame',second:p.exposureScope.second==='film'?'film':'frame'}} : {}),
    ...(Object.keys(meterReadings).length ? {meterReadings} : {}),
    ...(p.secondCut && typeof p.secondCut === 'object' ? {secondCut: decodeGeometry(p.secondCut)} : {}),
    firstPlacement: validPlacement(p.firstPlacement), secondPlacement: validPlacement(p.secondPlacement),
    firstEV: bounded(p.firstEV, -5, 5, p.doubleVersion === 2 ? -1 : 0), secondEV: bounded(p.secondEV, -5, 5, p.doubleVersion === 2 ? -1 : 0),
    firstMeter: meter(p.firstMeter), secondMeter: meter(p.secondMeter), spacing: bounded(p.spacing, 0.5, 2, 1),
    secondTemperature: p.secondTemperature ? bounded(p.secondTemperature, 2000, 50000, 5500) : undefined,
    secondTint: bounded(p.secondTint,-150,150,0), mode: p.mode, second: p.second, swap: p.swap === true, balance: Math.max(0.1, Math.min(0.9, Number(p.balance) || 0.5)) };
}
export function exposureStops(p: ExposurePair) {
  if (p.mode === 'double' && p.doubleVersion !== 2) {
    return {firstEV: Math.log2(1 - (p.balance ?? .5)), secondEV: Math.log2(p.balance ?? .5)};
  }
  const fallback = p.mode === 'double' ? -1 : 0;
  return {firstEV: p.firstEV ?? fallback, secondEV: p.secondEV ?? fallback};
}
export function shareOf(p: ExposurePair) {
  const {firstEV, secondEV} = exposureStops(p), top = 2 ** secondEV;
  return top / (2 ** firstEV + top);
}
export function balanceOf(p: ExposurePair, share: number): ExposurePair {
  const {firstEV, secondEV} = exposureStops(p);
  const gain = 2 ** firstEV + 2 ** secondEV, fraction = Math.min(.9, Math.max(.1, share));
  const stops = (gain: number) => Math.max(-5, Math.min(5, Math.log2(gain)));
  return {...p, doubleVersion: 2, firstEV: stops(gain * (1-fraction)), secondEV: stops(gain * fraction), balance: fraction};
}
export function decodeExtras(p?: ExposurePair, firstCut?: Geometry, meterOn = true, wholeEV = 0, alone?:'first'|'second'): Record<string, object> {
  if (!p) return {};
  if (p.mode === 'double' && p.doubleVersion !== 2) return {double: {second:p.second,balance:p.balance ?? .5}};
  const wirePlacement = (side:'first'|'second',value: Placement = centered) => ({
    ...(p.mode==='double' && (p.empty===side || (alone && alone!==side)) ? {hidden:true} : {}),
    scale:value.scale, x:value.x, y:value.y, quarter_turns:value.quarterTurns, ...(value.flipped ? {flipped:true} : {}),
  });
  const {firstEV, secondEV} = exposureStops(p);
  const common = {
    second: p.second, first_placement: wirePlacement('first',p.firstPlacement), second_placement: wirePlacement('second',p.secondPlacement),
    first_ev:alone?0:firstEV, second_ev:alone?0:secondEV, first_meter:meterOn ? p.firstMeter ?? '' : '', second_meter:meterOn ? p.secondMeter ?? '' : '',
    ...(wholeEV ? {whole_ev:wholeEV} : {}),
    ...(firstCut && !isIdentity(firstCut) ? {first_cut:firstCut} : {}),
    ...(p.secondCut && (!isIdentity(p.secondCut) || p.secondCut.vertical || p.secondCut.horizontal) ? {second_cut:p.secondCut} : {}),
    ...(p.secondDecode ? {second_decode:sourceDecodeWire(p.secondDecode, isRawPath(p.second))} : {}),
    ...(p.secondTemperature ? {second_wb:{temperature_k:p.secondTemperature, tint:p.secondTint ?? 0}} : {}),
  };
  return p.mode === 'pair' ? {pair:{...common,turned:!!p.turned,swap:!!p.swap,spacing_mm:p.spacing ?? 1}}
    : {double:{...common,balance:Math.min(.9,Math.max(.1,shareOf(p)))}};
}
export function extraWire(input: unknown): WireParams {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  return Object.fromEntries(Object.entries(input).filter(([key, value]) => /^[a-z][a-z0-9_]*$/.test(key) &&
    (typeof value === 'boolean' || typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value)))));
}
