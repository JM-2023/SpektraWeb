import type { FilmParams } from '@shared/params';
import { printExposure } from '@shared/params';

export type Side = 'first' | 'second';
export type PrintTarget = Side | 'film';
export type Trim = Pick<FilmParams, 'printBrightnessStops' | 'yFilterShift' | 'mFilterShift' | 'preflashExposure'>;
export interface PairPrint {
  secondPath: string;
  first?: Trim;
  second?: Trim;
  firstScope?: 'film' | 'frame';
  secondScope?: 'film' | 'frame';
}
const sides: Side[] = ['first', 'second'];
const neutral: Trim = { printBrightnessStops: 0, yFilterShift: 0, mFilterShift: 0, preflashExposure: 0 };
const limits: Record<keyof Trim, [number, number]> = {
  printBrightnessStops: [-3, 3], yFilterShift: [-1, 1], mFilterShift: [-1, 1], preflashExposure: [0, .2],
};
function held(key: keyof Trim, value: number) {
  return Math.max(limits[key][0], Math.min(limits[key][1], value));
}
function trimOf(p: Trim): Trim {
  const { printBrightnessStops, yFilterShift, mFilterShift, preflashExposure } = p;
  return { printBrightnessStops, yFilterShift, mFilterShift, preflashExposure };
}
export function decodePairPrint(v: unknown): PairPrint | undefined {
  if (!v || typeof v !== 'object' || !('secondPath' in v) || typeof v.secondPath !== 'string') return;
  const data = v as Record<string, unknown>;
  const out: PairPrint = { secondPath: v.secondPath };
  for (const side of sides) {
    const scope = side === 'first' ? 'firstScope' : 'secondScope';
    if (data[scope] === 'frame') out[scope] = 'frame';
    const trim = data[side] as Partial<Trim> | null;
    if (!trim || typeof trim !== 'object') continue;
    const next = { ...neutral };
    for (const key of Object.keys(next) as (keyof Trim)[]) {
      const value = trim[key];
      if (typeof value === 'number' && Number.isFinite(value)) next[key] = held(key, value);
    }
    out[side] = next;
  }
  return out;
}
export function pairFor(p: FilmParams, secondPath: string): PairPrint {
  return p.pairPrint?.secondPath === secondPath ? p.pairPrint : { secondPath };
}
/** Keep both prints at their previous trims while the rebate moves with the exposure slider. */
export function exposeFilmWithFrame(p:FilmParams,secondPath:string,delta:number):FilmParams {
  if(!delta)return p;
  const pair={...pairFor(p,secondPath)};
  for(const side of sides)pair[side]??=trimOf(p);
  return {...p,pairPrint:pair,printBrightnessStops:held('printBrightnessStops',p.printBrightnessStops+delta)};
}
export function changeTrim(p: FilmParams, secondPath: string, target: PrintTarget, key: keyof Trim, raw: number): FilmParams {
  const next = held(key, raw);
  const pair = { ...pairFor(p, secondPath) };
  if (target === 'film') {
    const delta = next - p[key];
    if (!secondPath || !delta) return { ...p, [key]: next };
    for (const side of sides) {
      const own = pair[side];
      if (own) pair[side] = { ...own, [key]: held(key, own[key] + delta) };
    }
    return { ...p, [key]: next, pairPrint: pair };
  }
  const delta = next - (pair[target] ?? p)[key];
  if (!delta) return p;
  for (const side of sides) pair[side] ??= trimOf(p);
  pair[target] = { ...pair[target]!, [key]: next };
  const linkFilm = pair[target === 'first' ? 'firstScope' : 'secondScope'] !== 'frame';
  return { ...p, [key]: linkFilm ? held(key, p[key] + delta) : p[key], pairPrint: pair };
}
export function resetTrim(p: FilmParams, secondPath: string, target: PrintTarget): FilmParams {
  if (target === 'film') return { ...p, ...neutral, pairPrint: undefined };
  const pair = { ...pairFor(p, secondPath) };
  for (const side of sides) pair[side] ??= trimOf(p);
  pair[target] = { ...neutral };
  return { ...p, pairPrint: pair };
}
export function pairPrintWire(p: FilmParams, secondPath: string): string {
  if (p.scanFilm || p.digitalIntermediate || !p.pairPrint || p.pairPrint.secondPath !== secondPath) return '';
  const rows = (t: Trim) => ({
    print_exposure: printExposure(t.printBrightnessStops), y_filter_shift: t.yFilterShift,
    m_filter_shift: t.mFilterShift, preflash_exposure: p.printEffects ? t.preflashExposure : 0,
  });
  const film = JSON.stringify(rows(p));
  const layers: Partial<Record<Side, ReturnType<typeof rows>>> = {};
  for (const side of sides) {
    const own = p.pairPrint[side];
    if (own && JSON.stringify(rows(own)) !== film) layers[side] = rows(own);
  }
  return Object.keys(layers).length ? JSON.stringify(layers) : '';
}
