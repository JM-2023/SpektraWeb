import { clamp } from './math';

export type CurvePoint = [number, number];
export interface Curve {
  points: CurvePoint[];
}
export type CurveChannel = 'rgb' | 'luma' | 'red' | 'green' | 'blue';
export const CURVE_CHANNELS: CurveChannel[] = ['rgb', 'luma', 'red', 'green', 'blue'];
export const regions = ['shadows', 'darks', 'lights', 'highlights'] as const;
export const splits = ['shadowSplit', 'midtoneSplit', 'highlightSplit'] as const;
export type ParametricCurve = Record<typeof regions[number] | typeof splits[number], number>;
export const PARAMETRIC_DEFAULT: ParametricCurve = {
  shadows: 0, darks: 0, lights: 0, highlights: 0, shadowSplit: 0.25, midtoneSplit: 0.5, highlightSplit: 0.75,
};
export type CurveSet = Record<CurveChannel, Curve> & { parametric?: Partial<Record<CurveChannel, ParametricCurve>> };
const finite = (v: unknown, fallback: number) => typeof v === 'number' && Number.isFinite(v) ? v : fallback;



export const CURVE_IDENTITY: Curve = {
  points: [
    [0, 0],
    [1, 1],
  ],
};
export const CURVES_IDENTITY: CurveSet = {
  rgb: CURVE_IDENTITY,
  luma: CURVE_IDENTITY,
  red: CURVE_IDENTITY,
  green: CURVE_IDENTITY,
  blue: CURVE_IDENTITY,
};

export const curveIsIdentity = (c: Curve) =>
  c.points.length === 2 && c.points[0]![0] === 0 && c.points[0]![1] === 0 && c.points[1]![0] === 1 && c.points[1]![1] === 1;
export const parametricNeutral = (p?: ParametricCurve) => !p || regions.every(k => p[k] === 0);
export const curvesIdentity = (s: CurveSet) => CURVE_CHANNELS.every(k => curveIsIdentity(s[k]) && parametricNeutral(s.parametric?.[k]));

/** Monotone cubic (Fritsch–Carlson), as CurveMath.swift `evaluate`. */
export function evaluateCurve(c: Curve, x: number): number {
  const p = c.points;
  const n = p.length;
  if (n < 2) return x;
  if (x <= p[0]![0]) return p[0]![1];
  if (x >= p[n - 1]![0]) return p[n - 1]![1];
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const dx = Math.max(p[i + 1]![0] - p[i]![0], 1e-6);
    d.push((p[i + 1]![1] - p[i]![1]) / dx);
  }
  const m: number[] = new Array(n).fill(0);
  m[0] = d[0]!;
  m[n - 1] = d[n - 2]!;
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1]! * d[i]! <= 0 ? 0 : (d[i - 1]! + d[i]!) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) continue;
    const a = m[i]! / d[i]!;
    const b = m[i + 1]! / d[i]!;
    const s = a * a + b * b;
    if (s > 9) {
      const t = 3 / Math.sqrt(s);
      m[i] = t * a * d[i]!;
      m[i + 1] = t * b * d[i]!;
    }
  }
  let i = 0;
  while (i < n - 2 && x > p[i + 1]![0]) i++;
  const h = Math.max(p[i + 1]![0] - p[i]![0], 1e-6);
  const t = (x - p[i]![0]) / h;
  const t2 = t * t;
  const t3 = t2 * t;
  const y =
    (2 * t3 - 3 * t2 + 1) * p[i]![1] +
    (t3 - 2 * t2 + t) * h * m[i]! +
    (-2 * t3 + 3 * t2) * p[i + 1]![1] +
    (t3 - t2) * h * m[i + 1]!;
  return clamp(y, 0, 1);
}

export const CURVE_TABLE_SIZE = 256;

/** Swift ParametricCurve places a knot at every region midpoint and split. */
export function parametricPoints(p: ParametricCurve): Curve {
  const bounds = [0, ...splits.map(k => p[k]), 1];
  const offsets = regions.map((k, i) => p[k] / 100 * (bounds[i + 1]! - bounds[i]!) / 2);
  const points: CurvePoint[] = [[0, 0]];
  function append(x: number, y: number) { points.push([x, Math.max(points.at(-1)![1], clamp(y, 0, 1))]); }
  for (let i = 0; i < 4; i++) {
    const mid = (bounds[i]! + bounds[i + 1]!) / 2;
    append(mid, mid + offsets[i]!);
    if (i < 3) append(bounds[i + 1]!, bounds[i + 1]! + (offsets[i]! + offsets[i + 1]!) / 2);
  }
  points.push([1, 1]);
  return { points };
}

export function channelEvaluator(set: CurveSet, ch: CurveChannel) {
  const p = set.parametric?.[ch];
  const param = p && !parametricNeutral(p) ? parametricPoints(p) : null;
  return (x: number) => evaluateCurve(set[ch], param ? evaluateCurve(param, x) : x);
}

export function curveTables(s: CurveSet, size = CURVE_TABLE_SIZE): Float32Array {
  const out = new Float32Array(size * 5);
  CURVE_CHANNELS.forEach((ch, row) => {
    const evaluate = channelEvaluator(s, ch);
    for (let i = 0; i < size; i++) out[row * size + i] = evaluate(i / (size - 1));
  });
  return out;
}

export const SCENE_SAMPLES = 129;
// String(format: "%.5f", Float) rounds exact ties to even, including 0.015625.
function swiftDecimal(value: number) {
  const scaled = value * 100000, integer = Math.floor(scaled);
  const rounded = scaled - integer === 0.5 ? integer + (integer % 2) : Math.round(scaled);
  return (rounded / 100000).toFixed(5);
}
export function sceneCurveWire(set: CurveSet = CURVES_IDENTITY): string {
  return curvesIdentity(set) ? '' : Array.from(curveTables(set, SCENE_SAMPLES), swiftDecimal).join(',');
}

/** Early browser builds exposed the engine's sample string directly. */
export function decodeSampledCurve(raw: unknown): CurveSet {
  if (typeof raw !== 'string' || !raw) return CURVES_IDENTITY;
  const cells = raw.split(',').map(Number);
  const samples = cells.length / 5;
  if (!Number.isInteger(samples) || samples < 2 || cells.some(v => !Number.isFinite(v) || v < 0 || v > 1)) return CURVES_IDENTITY;
  const result = { ...CURVES_IDENTITY };
  CURVE_CHANNELS.forEach((ch, row) => {
    const points: CurvePoint[] = Array.from({length: samples}, (_, i) => [i / (samples - 1), cells[row * samples + i]!]);
    if (points.some(([x, y]) => Math.abs(y - x) > 0.0000051)) result[ch] = { points };
  });
  return result;
}

export function insertPoint(c: Curve, x: number, y: number): { curve: Curve; index: number } {
  const q: CurvePoint = [clamp(x, 0, 1), clamp(y, 0, 1)];
  let i = c.points.findIndex((p) => p[0] > q[0]);
  if (i < 0) i = c.points.length;
  const points = [...c.points.slice(0, i), q, ...c.points.slice(i)];
  return { curve: { points }, index: i };
}

export function movePoint(c: Curve, i: number, x: number, y: number): Curve {
  if (i < 0 || i >= c.points.length) return c;
  const points = c.points.map((p) => [p[0], p[1]] as CurvePoint);
  let qx = clamp(x, 0, 1);
  const qy = clamp(y, 0, 1);
  const lo = i === 0 ? 0 : points[i - 1]![0] + 0.01;
  const hi = i === points.length - 1 ? 1 : points[i + 1]![0] - 0.01;
  qx = clamp(qx, Math.min(lo, hi), Math.max(lo, hi));
  points[i] = [qx, qy];
  return { points };
}

export function removePoint(c: Curve, i: number): Curve {
  if (c.points.length <= 2 || i <= 0 || i >= c.points.length - 1) return c;
  return { points: c.points.filter((_, j) => j !== i) };
}


function decodeCurve(v: unknown): Curve {
  const pts = (v as { points?: unknown } | null)?.points;
  if (!Array.isArray(pts) || pts.length < 2) return CURVE_IDENTITY;
  const points: CurvePoint[] = [];
  for (const p of pts) {
    // Swift encodes CGPoint as [x, y]; accept {x, y} too.
    if (Array.isArray(p) && p.length === 2) points.push([finite(p[0], 0), finite(p[1], 0)]);
    else if (p && typeof p === 'object') points.push([finite((p as Record<string, unknown>).x, 0), finite((p as Record<string, unknown>).y, 0)]);
  }
  return points.length >= 2 ? { points } : CURVE_IDENTITY;
}


export function decodeCurveSet(raw: unknown): CurveSet {
  const source = raw as Partial<CurveSet> | null;
  if (!source || typeof source !== 'object') return CURVES_IDENTITY;
  const result = { ...CURVES_IDENTITY };
  for (const channel of CURVE_CHANNELS) {
    result[channel] = decodeCurve(source[channel]);
    const p = source.parametric?.[channel];
    if (!p) continue;
    const values = { ...PARAMETRIC_DEFAULT };
    for (const key of regions) values[key] = clamp(finite(p[key], 0), -100, 100);
    values.shadowSplit = clamp(finite(p.shadowSplit, 0.25), 0.05, 0.85);
    values.midtoneSplit = clamp(finite(p.midtoneSplit, 0.5), values.shadowSplit + 0.05, 0.9);
    values.highlightSplit = clamp(finite(p.highlightSplit, 0.75), values.midtoneSplit + 0.05, 0.95);
    (result.parametric ??= {})[channel] = values;
  }
  return result;
}
