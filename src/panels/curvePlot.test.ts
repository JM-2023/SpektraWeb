import { describe, expect, it } from 'vitest';
import { CURVES_IDENTITY, CURVE_IDENTITY, movePoint, type Curve, type CurveSet } from '@shared/curves';
import { hdrWords, pressCurve, sceneRow, type CurveHistogram } from './curvePlot';

describe('curve point selection', () => {
  const size = {width: 300, height: 200};
  it('dismisses the selection away from the curve and past an end', () => {
    expect(pressCurve(CURVE_IDENTITY, {x: 0.5, y: 0.9}, size)).toBeNull();
    const limited: Curve = {points: [[0.3, 0.1], [0.7, 0.9]]};
    expect(pressCurve(limited, {x: 0.1, y: 0.1}, size)).toBeNull();
  });
  it('adds a knot on the curve and retains the grab offset when dragging it', () => {
    const press = pressCurve(CURVE_IDENTITY, {x: 0.5, y: 0.6}, size)!;
    expect(press.curve.points[press.index]).toEqual([0.5, 0.5]);
    const moved = movePoint(press.curve, press.index, 0.55 + press.offset.x, 0.7 + press.offset.y);
    expect(moved.points[1]).toEqual([0.55, 0.6]);
  });
  it('takes a point inside a 22 px circular target on a non-square plot', () => {
    const curve: Curve = {points: [[0, 0], [0.5, 0.5], [1, 1]]};
    const press = pressCurve(curve, {x: 0.56, y: 0.55}, size)!;
    expect(press.curve).toBe(curve);
    expect(press.offset.x).toBeCloseTo(-0.06);
    expect(press.offset.y).toBeCloseTo(-0.05);
  });
});

describe('decode scene estimate', () => {
  const histogram: CurveHistogram = {
    lo_ev: -2, hi_ev: 2, fractions: [1, 0, 0, 0], placed_fractions: [0, 1, 0, 0],
    curved_fractions: [0, 0, 1, 0], fractions_r: [0, 0, 1, 0],
  };
  const lift: Curve = {points: [[0, 1 / 32], [31 / 32, 1]]};
  const curves: CurveSet = {...CURVES_IDENTITY, rgb: lift};
  it('carries placed scene bins while dragging, then uses the engine measurement', () => {
    expect(sceneRow(histogram, curves, 'rgb', 0, false)).toEqual([0, 0.5, 0.5, 0]);
    expect(sceneRow(histogram, curves, 'rgb', 0, true)).toEqual(histogram.curved_fractions);
    expect(sceneRow(histogram, CURVES_IDENTITY, 'luma', 0, false)).toEqual(histogram.placed_fractions);
  });
  it('applies luma, RGB and the selected colour in order and keeps overflow in the end bin', () => {
    const set = {...curves, luma: lift, red: lift};
    expect(sceneRow(histogram, set, 'red', 0, false)).toEqual([0, 0, 0, 1]);
    expect(sceneRow(histogram, set, 'blue', 0, false)).toBeUndefined();
    expect(sceneRow(histogram, set, 'luma', 0, false)).toEqual([0, 0, 1, 0]);
  });
  it('shifts the reply to the film axis before applying the curve', () => {
    const set: CurveSet = {...CURVES_IDENTITY, rgb: {points: [[0, 0.5], [1, 0.5]]}};
    expect(sceneRow(histogram, set, 'rgb', 1, false)).toEqual([0, 1, 0, 0]);
    expect(sceneRow(histogram, set, 'rgb', 0, false)).toEqual([0, 0, 1, 0]);
  });
});

it('labels the actual share past SDR white using the Mac precision thresholds', () => {
  const bins = new Uint32Array(320);
  expect(hdrWords(bins)).toBe('HDR');
  for (const [count, label] of [[0, '0.0%'], [1, '<0.1%'], [40, '0.4%'], [1200, '12%']] as const) {
    bins[255] = 10000 - count;
    bins[256] = count;
    expect(hdrWords(bins)).toBe('HDR ' + label);
  }
});
