import {
  channelEvaluator, curveIsIdentity, evaluateCurve, insertPoint, parametricNeutral, SCENE_SAMPLES,
  type Curve, type CurveChannel, type CurveSet,
} from '@shared/curves';

type Position = {x: number; y: number};
type Size = {width: number; height: number};

export function nearPoint(curve: Curve, point: Position, size: Size, radius: number) {
  if (size.width <= 0 || size.height <= 0) return -1;
  let found = -1, best = Infinity;
  curve.points.forEach(([x, y], i) => {
    const distance = Math.hypot((x - point.x) * size.width, (y - point.y) * size.height);
    if (distance <= radius && distance < best) {
      found = i;
      best = distance;
    }
  });
  return found;
}

/** Curve.press: grab an existing point or a nearby position on the spline. */
export function pressCurve(curve: Curve, point: Position, size: Size) {
  const radius = 22;
  const index = nearPoint(curve, point, size, radius);
  let result = {curve, index};
  if (index < 0) {
    const first = curve.points[0], last = curve.points.at(-1);
    if (!first || !last || size.height <= 0 || size.width <= 0 ||
        point.x <= first[0] + 0.01 || point.x >= last[0] - 0.01) return null;
    const y = evaluateCurve(curve, point.x);
    if (Math.abs(y - point.y) * size.height > radius) return null;
    result = insertPoint(curve, point.x, y);
  }
  const [x, y] = result.curve.points[result.index]!;
  return {...result, offset: {x: x - point.x, y: y - point.y}};
}

export interface CurveHistogram {
  lo_ev: number; hi_ev: number; exposure_ev?: number; fractions: number[]; placed_fractions?: number[];
  fractions_r?: number[]; fractions_g?: number[]; fractions_b?: number[];
  curved_fractions?: number[]; curved_fractions_r?: number[]; curved_fractions_g?: number[]; curved_fractions_b?: number[];
}

// DecodeTransfer reads the same Float32 samples as the scene-curve wire.
// Outside the film axis the end's gain continues at a constant number of stops.
function readStop(table: Float32Array, ev: number) {
  const last = table.length - 1;
  if (ev <= -8) return ev + 16 * table[0]!;
  if (ev >= 8) return ev + 16 * (table[last]! - 1);
  const u = (ev + 8) * last / 16;
  const i = Math.min(last - 1, Math.floor(u));
  return 16 * (table[i]! + (table[i + 1]! - table[i]!) * (u - i)) - 8;
}

/** Use the matching engine measurement when available, or carry the input
 * distribution through the live curve until the new measurement arrives. */
export function sceneRow(h: CurveHistogram, curves: CurveSet, channel: CurveChannel, shift: number, exact: boolean) {
  const suffix = channel === 'red' ? 'r' : channel === 'green' ? 'g' : channel === 'blue' ? 'b' : null;
  const input = suffix ? h[`fractions_${suffix}`] : h.placed_fractions ?? h.fractions;
  const measured = suffix ? h[`curved_fractions_${suffix}`] : h.curved_fractions;
  if (exact && measured?.length === h.fractions.length) return measured;
  if (!input || input.length < 2 || h.hi_ev <= h.lo_ev) return input;
  const path: CurveChannel[] = ['luma', 'rgb'];
  if (suffix) path.push(channel);
  const tables = path.filter(c => !curveIsIdentity(curves[c]) || !parametricNeutral(curves.parametric?.[c]))
    .map(c => {
      const evaluate = channelEvaluator(curves, c);
      return Float32Array.from({length: SCENE_SAMPLES}, (_, i) => evaluate(i / (SCENE_SAMPLES - 1)));
    });
  if (!tables.length) return input;
  const row = new Array<number>(input.length).fill(0);
  const width = (h.hi_ev - h.lo_ev) / input.length;
  input.forEach((share, bin) => {
    if (!share) return;
    for (let k = 0; k < 8; k++) {
      let ev = h.lo_ev + (bin + (k + 0.5) / 8) * width + shift;
      for (const table of tables) ev = readStop(table, ev);
      const target = Math.floor((ev - shift - h.lo_ev) / width);
      row[Math.max(0, Math.min(row.length - 1, target))]! += share / 8;
    }
  });
  return row;
}

export function hdrWords(luma: Uint32Array) {
  const total = luma.reduce((a, b) => a + b, 0);
  if (!total) return 'HDR';
  const share = luma.subarray(256).reduce((a, b) => a + b, 0) / total;
  if (share > 0 && share < 0.001) return 'HDR <0.1%';
  return 'HDR ' + (100 * share).toFixed(share < 0.1 ? 1 : 0) + '%';
}
