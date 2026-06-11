// adjustments.ts — Layer 2: the scan-side grade (white balance on the scan,
// exposure, curves, colour balance, vignette). A port of
// `Model/Adjustments.swift`, `Model/CurveMath.swift` and the `layer2` kernel
// of `Canvas/Shaders.metal`.
//
// Layer 2 never leaves the app: the canvas runs it in a WebGL2 fragment
// shader (`src/canvas/shaders.ts`), and `applyLayer2` below is the same
// arithmetic on the CPU, for the export path and for the tests that pin the
// two together. Order is fixed:
//
//   white balance → exposure/contrast/brightness → highlights/shadows
//   → black/white point → saturation → vibrance → HSL → mixer → colour balance → curves → vignette

import { applyLUT, type LUTReference, type TableAsset } from '../lut/cube';
import { cachedLUT } from '../lut/library';
import { clamp } from './math';
import { CURVES_IDENTITY, CURVE_TABLE_SIZE, curvesIdentity, curveTables, decodeCurveSet, type CurveSet } from './curves';
export * from './curves';

export interface ColorZone {
  hue: number;
  saturation: number;
  luminance: number;
}
export interface ColorBalance {
  master: ColorZone;
  shadows: ColorZone;
  midtones: ColorZone;
  highlights: ColorZone;
}
export interface Vignette {
  amount: number;
  midpoint: number;
}
export const HSL_COLORS = ['red', 'orange', 'yellow', 'green', 'aqua', 'blue', 'purple', 'magenta'] as const;
export const MIXER_CHANNELS = ['red', 'green', 'blue'] as const;
export type HSLColor = (typeof HSL_COLORS)[number];
export type MixerChannel = (typeof MIXER_CHANNELS)[number];
export type HSLSet = Record<HSLColor, ColorZone>;
export type ChannelMixer = Record<MixerChannel, Record<MixerChannel, number>>;

export interface Adjustments {
  lut?: LUTReference;
  enabled: boolean;
  temperature: number;
  tint: number;
  exposure: number;
  contrast: number;
  brightness: number;
  saturation: number;
  highlights: number;
  shadows: number;
  blackPoint: number;
  whitePoint: number;
  vibrance: number;
  hsl: HSLSet;
  channelMixer: ChannelMixer;
  curves: CurveSet;
  colorBalance: ColorBalance;
  vignette: Vignette;
}

const ZONE: ColorZone = { hue: 0, saturation: 0, luminance: 0 };
export const ADJUSTMENTS_DEFAULT: Adjustments = {
  enabled: true,
  temperature: 0,
  tint: 0,
  exposure: 0,
  contrast: 0,
  brightness: 0,
  saturation: 0,
  highlights: 0,
  shadows: 0,
  blackPoint: 0,
  whitePoint: 0,
  vibrance: 0,
  hsl: decodeHSL({}),
  channelMixer: decodeMixer({}),
  curves: CURVES_IDENTITY,
  colorBalance: { master: ZONE, shadows: ZONE, midtones: ZONE, highlights: ZONE },
  vignette: { amount: 0, midpoint: 50 },
};

export const zoneNeutral = (z: ColorZone) => z.saturation === 0 && z.luminance === 0;

const hslActive = (bands: HSLSet) => HSL_COLORS.some(key => {
  const band = bands[key];
  return band.hue !== 0 || band.saturation !== 0 || band.luminance !== 0;
});
const mixerActive = (rows: ChannelMixer) =>
  MIXER_CHANNELS.some(output => MIXER_CHANNELS.some(input => rows[output][input] !== 0));

export function isNeutral(a: Adjustments): boolean {
  return (
    a.temperature === 0 &&
    a.tint === 0 &&
    a.exposure === 0 &&
    a.contrast === 0 &&
    a.brightness === 0 &&
    a.saturation === 0 &&
    a.vibrance === 0 &&
    !hslActive(a.hsl) &&
    !mixerActive(a.channelMixer) &&
    !cachedLUT(a.lut) &&
    a.highlights === 0 &&
    a.shadows === 0 &&
    a.blackPoint === 0 &&
    a.whitePoint === 0 &&
    curvesIdentity(a.curves) &&
    zoneNeutral(a.colorBalance.master) &&
    zoneNeutral(a.colorBalance.shadows) &&
    zoneNeutral(a.colorBalance.midtones) &&
    zoneNeutral(a.colorBalance.highlights) &&
    a.vignette.amount === 0
  );
}

// ---------------------------------------------------------------- uniforms

/** `pow(0.18, 1/1.8)` — mid-grey through ROMM γ1.8 (RFC-018 D1). */
export const PROPHOTO_MID_GREY = 0.3857;
/** The same through the sRGB curve — what the canvas's sRGB frame carries. */
export const SRGB_MID_GREY = 0.4614;

export interface Layer2Uniforms {
  lut?: TableAsset;
  lutIntensity: number;
  vibrance: number;
  bands: Float32Array | null;
  mixer: Float32Array | null;
  wbGain: [number, number, number];
  exposureGain: number;
  contrast: number;
  brightness: number;
  saturation: number;
  highlights: number;
  shadows: number;
  blackPoint: number;
  whitePoint: number;
  cbMaster: [number, number, number];
  cbShadows: [number, number, number];
  cbMidtones: [number, number, number];
  cbHighlights: [number, number, number];
  cbLum: [number, number, number, number];
  vignetteAmount: number;
  vignetteMidpoint: number;
  midGrey: number;
  curvesActive: boolean;
  enabled: boolean;
}

function zoneOffset(z: ColorZone): [number, number, number] {
  const h = (z.hue * Math.PI) / 180;
  const s = z.saturation * 0.25;
  return [Math.cos(h) * s, Math.cos(h - (2 * Math.PI) / 3) * s, Math.cos(h + (2 * Math.PI) / 3) * s];
}

/**
 * The per-frame uniform block. `midGrey` follows the encoding of the pixels
 * the grade runs on. Display P3 and sRGB both use the sRGB transfer function.
 */
export function layer2Uniforms(a: Adjustments, midGrey = SRGB_MID_GREY): Layer2Uniforms {
  const t = a.temperature / 100;
  const g = a.tint / 100;
  const cb = a.colorBalance;
  return {
    lut: cachedLUT(a.lut),
    lutIntensity: a.lut?.intensity ?? 0,
    vibrance: a.vibrance / 100,
    bands: hslActive(a.hsl) ? new Float32Array(HSL_COLORS.flatMap(key => {
      const band = a.hsl[key];
      return [band.hue * Math.PI / 600, band.saturation / 100, band.luminance / 100];
    })) : null,
    mixer: mixerActive(a.channelMixer) ? new Float32Array(MIXER_CHANNELS.flatMap(output =>
      MIXER_CHANNELS.map(input => (output === input ? 1 : 0) + a.channelMixer[output][input] / 100)
    )) : null,
    wbGain: [1 + 0.18 * t, 1 - 0.12 * g, 1 - 0.18 * t],
    exposureGain: Math.pow(2, a.exposure),
    contrast: a.contrast / 100,
    brightness: a.brightness / 100,
    saturation: 1 + a.saturation / 100,
    highlights: a.highlights / 100,
    shadows: a.shadows / 100,
    blackPoint: a.blackPoint / 100,
    whitePoint: a.whitePoint / 100,
    cbMaster: zoneOffset(cb.master),
    cbShadows: zoneOffset(cb.shadows),
    cbMidtones: zoneOffset(cb.midtones),
    cbHighlights: zoneOffset(cb.highlights),
    cbLum: [cb.master.luminance * 0.25, cb.shadows.luminance * 0.25, cb.midtones.luminance * 0.25, cb.highlights.luminance * 0.25],
    vignetteAmount: a.vignette.amount / 100,
    vignetteMidpoint: a.vignette.midpoint / 100,
    midGrey,
    curvesActive: !curvesIdentity(a.curves),
    enabled: a.enabled,
  };
}

const luma = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const sat = (v: number) => clamp(v, 0, 1);

export function tonePosition(l: number, midGrey: number): number {
  let m = sat(midGrey);
  if (m <= 0 || m >= 1) m = 0.5;
  return l <= m ? (0.5 * l) / m : 0.5 + (0.5 * (l - m)) / (1 - m);
}

/** `layer2Tone` — steps 1–6. In/out: one pixel, encoded 0…1. */
export function layer2Tone(c: [number, number, number], u: Layer2Uniforms): [number, number, number] {
  let [r, g, b] = c;
  r *= u.wbGain[0];
  g *= u.wbGain[1];
  b *= u.wbGain[2];
  if (u.exposureGain !== 1) {
    r = Math.pow(Math.pow(Math.max(r, 0), 2.2) * u.exposureGain, 1 / 2.2);
    g = Math.pow(Math.pow(Math.max(g, 0), 2.2) * u.exposureGain, 1 / 2.2);
    b = Math.pow(Math.pow(Math.max(b, 0), 2.2) * u.exposureGain, 1 / 2.2);
  }
  if (u.contrast !== 0) {
    const k = 1 + u.contrast * 1.2;
    r = (r - u.midGrey) * k + u.midGrey;
    g = (g - u.midGrey) * k + u.midGrey;
    b = (b - u.midGrey) * k + u.midGrey;
  }
  if (u.brightness !== 0) {
    const e = 1 / (1 + u.brightness * 0.8);
    r = Math.pow(Math.max(r, 0), e);
    g = Math.pow(Math.max(g, 0), e);
    b = Math.pow(Math.max(b, 0), e);
  }
  let l = tonePosition(luma(r, g, b), u.midGrey);
  if (u.shadows !== 0) {
    let w = 1 - l;
    w = w * w;
    r += u.shadows * 0.25 * w * (1 - r);
    g += u.shadows * 0.25 * w * (1 - g);
    b += u.shadows * 0.25 * w * (1 - b);
  }
  if (u.highlights !== 0) {
    const w = l * l;
    const k = u.highlights * 0.25 * w;
    if (u.highlights > 0) {
      r += k * (1 - r);
      g += k * (1 - g);
      b += k * (1 - b);
    } else {
      r += k * r;
      g += k * g;
      b += k * b;
    }
  }
  const span = Math.max(1 - u.blackPoint - u.whitePoint, 0.05);
  r = (r - u.blackPoint) / span;
  g = (g - u.blackPoint) / span;
  b = (b - u.blackPoint) / span;
  l = luma(r, g, b);
  r = l + (r - l) * u.saturation;
  g = l + (g - l) * u.saturation;
  b = l + (b - l) * u.saturation;
  if (u.vibrance !== 0) {
    const max = Math.max(r, g, b);
    const saturation = max > 1e-4 ? sat((max - Math.min(r, g, b)) / max) : 0;
    const scale = Math.max(1 + u.vibrance * (1 - saturation), 0);
    l = luma(r, g, b);
    r = l + (r - l) * scale;
    g = l + (g - l) * scale;
    b = l + (b - l) * scale;
  }
  if (u.bands) [r, g, b] = applyHSL(r, g, b, u.bands);
  if (u.mixer) {
    const rows = u.mixer;
    const dot = (i: number) => rows[i]! * r + rows[i + 1]! * g + rows[i + 2]! * b;
    [r, g, b] = [dot(0), dot(3), dot(6)];
  }
  if (u.vibrance !== 0 || u.bands || u.mixer) l = luma(r, g, b);
  const ls = sat(tonePosition(l, u.midGrey));
  const wS = (1 - ls) * (1 - ls);
  const wH = ls * ls;
  const wM = Math.max(1 - wS - wH, 0);
  const off = (i: 0 | 1 | 2) => u.cbMaster[i] + u.cbShadows[i] * wS + u.cbMidtones[i] * wM + u.cbHighlights[i] * wH;
  const lum = 1 + u.cbLum[0] + u.cbLum[1] * wS + u.cbLum[2] * wM + u.cbLum[3] * wH;
  return [(r + off(0)) * lum, (g + off(1)) * lum, (b + off(2)) * lum];
}

const HUE_CENTRES = [0, 30, 60, 120, 180, 240, 270, 300, 360];

function applyHSL(r: number, g: number, b: number, bands: Float32Array): [number, number, number] {
  const l = luma(r, g, b);
  const x = r - (g + b) / 2;
  const y = 0.8660254 * (g - b);
  const chroma = Math.hypot(x, y);
  if (chroma < 1e-6) return [r, g, b];
  const hue = (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  let i = 0;
  while (i < 7 && hue >= HUE_CENTRES[i + 1]!) i++;
  const j = (i + 1) % 8;
  const t = smoothstep(HUE_CENTRES[i]!, HUE_CENTRES[i + 1]!, hue);
  const mix = (k: number) => bands[3 * i + k]! * (1 - t) + bands[3 * j + k]! * t;
  const angle = mix(0);
  const scale = Math.max(1 + mix(1), 0);
  const lift = 1 + 0.5 * mix(2) * smoothstep(0, 0.2, chroma);
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const rx = (x * cos - y * sin) * scale;
  const q = (x * sin + y * cos) * scale / 0.8660254;
  const sum = -2 * 0.2126 * rx - (0.7152 - 0.0722) * q;
  return [(l + rx + sum / 2) * lift, (l + (sum + q) / 2) * lift, (l + (sum - q) / 2) * lift];
}

function lookup(tables: Float32Array, x: number, row: number): number {
  // Linear between table entries, clamped — the shader's linear sampler.
  const n = CURVE_TABLE_SIZE;
  const f = sat(x) * (n - 1);
  const i = Math.floor(f);
  const j = Math.min(i + 1, n - 1);
  const t = f - i;
  return tables[row * n + i]! * (1 - t) + tables[row * n + j]! * t;
}

function smoothstep(e0: number, e1: number, x: number) {
  const t = sat((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

/**
 * One pixel through the whole layer (steps 1–9), `suv` its place on the
 * *print* (the vignette is the print's, before geometry — as the canvas
 * shader and the Mac's `layer2` kernel do).
 */
export function layer2Pixel(
  rgb: [number, number, number],
  u: Layer2Uniforms,
  tables: Float32Array | null,
  sx: number,
  sy: number,
): [number, number, number] {
  if (!u.enabled) return rgb;
  let [r, g, b] = layer2Tone(rgb, u);
  if (tables) {
    r = sat(r);
    g = sat(g);
    b = sat(b);
    const ly = luma(r, g, b);
    const ly2 = lookup(tables, ly, 1);
    const k = ly > 1e-4 ? ly2 / ly : 1;
    r = sat(r * k);
    g = sat(g * k);
    b = sat(b * k);
    r = lookup(tables, r, 0);
    g = lookup(tables, g, 0);
    b = lookup(tables, b, 0);
    r = lookup(tables, r, 2);
    g = lookup(tables, g, 3);
    b = lookup(tables, b, 4);
  }
  if (u.vignetteAmount !== 0) {
    const d = Math.hypot((sx - 0.5) * 2, (sy - 0.5) * 2);
    const fall = smoothstep(u.vignetteMidpoint * 1.2, 1.5, d);
    const k = 1 + u.vignetteAmount * fall * 0.9;
    r *= k;
    g *= k;
    b *= k;
  }
  if (u.lut) [r,g,b] = applyLUT([r,g,b],u.lut,u.lutIntensity);
  // The file transform consumes the full encoded range. The display or file
  // representation sets its own limits after any target-space transform.
  return [r, g, b];
}

/** The whole layer on an RGBA float buffer (0…1), in place — a print, before geometry. */
export function applyLayer2(data: Float32Array, width: number, height: number, a: Adjustments, midGrey: number): void {
  const u = layer2Uniforms(a, midGrey);
  if (!u.enabled) return;
  const tables = u.curvesActive ? curveTables(a.curves) : null;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const [r, g, b] = layer2Pixel([data[i]!, data[i + 1]!, data[i + 2]!], u, tables, (x + 0.5) / width, (y + 0.5) / height);
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
    }
  }
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}
function num(v: unknown, d: number): number { return typeof v === 'number' && Number.isFinite(v) ? v : d; }

function decodeZone(v: unknown): ColorZone {
  const o = obj(v);
  return { hue: num(o.hue, 0), saturation: num(o.saturation, 0), luminance: num(o.luminance, 0) };
}

function decodeHSL(raw: unknown): HSLSet {
  const hsl = obj(raw);
  return Object.fromEntries(HSL_COLORS.map(key => [key, decodeZone(hsl[key])])) as HSLSet;
}

function decodeMixer(raw: unknown): ChannelMixer {
  const mixer = obj(raw);
  return Object.fromEntries(MIXER_CHANNELS.map(key => {
    const row = obj(mixer[key]);
    return [key, { red: num(row.red, 0), green: num(row.green, 0), blue: num(row.blue, 0) }];
  })) as ChannelMixer;
}

export function decodeAdjustments(raw: unknown): Adjustments {
  const o = obj(raw);
  const d = ADJUSTMENTS_DEFAULT;
  const cb = obj(o.colorBalance);
  const lut = obj(o.lut);
  const v = obj(o.vignette);
  return {
    ...(typeof lut.id === 'string' ? {lut: {
      id: lut.id, name: typeof lut.name === 'string' ? lut.name : '',
      on: typeof lut.on === 'boolean' ? lut.on : true, intensity: clamp(num(lut.intensity,100),0,100),
    }} : {}),
    enabled: typeof o.enabled === 'boolean' ? o.enabled : true,
    temperature: num(o.temperature, d.temperature),
    tint: num(o.tint, d.tint),
    exposure: num(o.exposure, d.exposure),
    contrast: num(o.contrast, d.contrast),
    brightness: num(o.brightness, d.brightness),
    saturation: num(o.saturation, d.saturation),
    vibrance: num(o.vibrance, 0),
    hsl: decodeHSL(o.hsl),
    channelMixer: decodeMixer(o.channelMixer),
    highlights: num(o.highlights, d.highlights),
    shadows: num(o.shadows, d.shadows),
    blackPoint: num(o.blackPoint, d.blackPoint),
    whitePoint: num(o.whitePoint, d.whitePoint),
    curves: decodeCurveSet(o.curves),
    colorBalance: {
      master: decodeZone(cb.master),
      shadows: decodeZone(cb.shadows),
      midtones: decodeZone(cb.midtones),
      highlights: decodeZone(cb.highlights),
    },
    vignette: { amount: num(v.amount, 0), midpoint: num(v.midpoint, 50) },
  };
}


/** Swift omits neutral additions so prior sidecars keep their content keys. */
export function encodeAdjustments(a: Adjustments) {
  const { vibrance, hsl, channelMixer, ...fields } = a;
  return { ...fields, ...(vibrance ? {vibrance} : {}),
    ...(hslActive(hsl) ? {hsl} : {}), ...(mixerActive(channelMixer) ? {channelMixer} : {}) };
}
