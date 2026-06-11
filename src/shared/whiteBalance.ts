import { decodeExtras } from '../native/options';
// The camera axes follow FrameEdit.DecodeSettings. Each As Shot axis is resolved against the current RAW.
import type { DecodeSettings } from './sidecar';

export type WhiteBalanceMode = 'As Shot' | 'Daylight' | 'Cloudy' | 'Shade' | 'Tungsten' | 'Fluorescent' | 'Custom';
export const WB_MODES: WhiteBalanceMode[] = ['As Shot', 'Daylight', 'Cloudy', 'Shade', 'Tungsten', 'Fluorescent', 'Custom'];
export const WB_KELVIN: Partial<Record<WhiteBalanceMode, number>> = {
  Daylight: 5500,
  Cloudy: 6500,
  Shade: 7500,
  Tungsten: 3200,
  Fluorescent: 4000,
};

/** The slider ranges (the Mac's rows); the wire takes 2000–50000 K. */
export const TEMPERATURE_RANGE: [number, number] = [2000, 10000];
export const TINT_RANGE: [number, number] = [-150, 150];

export interface AsShot {
  temperature: number;
  tint: number;
}

export function modeOf(d: DecodeSettings): WhiteBalanceMode {
  return (WB_MODES as string[]).includes(d.whiteBalance) ? (d.whiteBalance as WhiteBalanceMode) : 'As Shot';
}

export interface Boxes { temp: boolean; tint: boolean }
export function cameraAxes(d: DecodeSettings): Boxes {
  const temp = modeOf(d) === 'As Shot';
  return {temp, tint: d.tintAsShot ?? temp};
}

export function shownDecode(d: DecodeSettings, asShot: AsShot | null): DecodeSettings {
  if (!asShot) return d;
  const {temp, tint} = cameraAxes(d);
  return {...d, temperature: temp ? asShot.temperature : d.temperature, tint: tint ? asShot.tint : d.tint};
}

export function boxesOf(d: DecodeSettings, asShot: AsShot | null): Boxes {
  return asShot ? cameraAxes(d) : {temp: false, tint: false};
}

function withAxes(d: DecodeSettings, mode: WhiteBalanceMode, tintAsShot: boolean): DecodeSettings {
  const value = {...d, whiteBalance: mode};
  if (mode === 'As Shot' && tintAsShot || mode === 'Custom' && !tintAsShot) delete value.tintAsShot;
  else value.tintAsShot = tintAsShot;
  return value;
}

export function applyBoxes(d: DecodeSettings, asShot: AsShot | null, change: Partial<Boxes>): DecodeSettings {
  if (!asShot) return d;
  const base = shownDecode(d, asShot), axes = {...cameraAxes(d), ...change};
  const mode = axes.temp ? 'As Shot' : modeOf(d) === 'As Shot' ? 'Custom' : modeOf(d);
  return shownDecode(withAxes(base, mode, axes.tint), asShot);
}

export function withTemperature(d: DecodeSettings, asShot: AsShot | null, kelvin: number): DecodeSettings {
  return {...withAxes(shownDecode(d, asShot), 'Custom', cameraAxes(d).tint), temperature: Math.round(kelvin)};
}

export function withTint(d: DecodeSettings, asShot: AsShot | null, tint: number): DecodeSettings {
  return {...withAxes(shownDecode(d, asShot), modeOf(d), false), tint: Math.round(tint * 10) / 10};
}

export function withPreset(d: DecodeSettings, asShot: AsShot | null, mode: WhiteBalanceMode): DecodeSettings {
  if (mode === 'As Shot') return shownDecode(withAxes(d, mode, true), asShot);
  const value = withAxes(shownDecode(d, asShot), mode, cameraAxes(d).tint);
  return {...value, temperature: WB_KELVIN[mode] ?? value.temperature};
}

const RAW_EXT = new Set(['ari', 'bay', 'fff', 'k25', 'mef', 'nef', 'nrw', 'arw', 'srf', 'sr2', 'cr2', 'cr3', 'crw', 'raf', 'dng', 'orf', 'rw2', 'pef', 'srw', 'raw', 'rwl', '3fr', 'iiq', 'erf', 'mrw', 'x3f', 'kdc', 'dcr', 'mos']);
export function isRawPath(path: string): boolean {
  return RAW_EXT.has((path.split('.').pop() ?? '').toLowerCase());
}

export interface WireDecode {
  lens_correction?: boolean;
  raw_mode?: string;
  raw_exposure_treatment?: string;
  lens?: { maker?: string; model?: string; distortion_amount: number; vignetting_amount: number; hide_distorted: boolean; chromatic_aberration: boolean };
  white_balance?: { mode: 'as_shot' } | { mode: 'custom'; temperature_k: number; tint: number; camera_temperature?: boolean; camera_tint?: boolean };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function sourceDecodeWire(d: DecodeSettings, isRaw: boolean): WireDecode {
  if (!isRaw) return {};
  const value: WireDecode = {};
  if (d.lensCorrection) {
    value.lens_correction = true;
    const profile = d.lensProfile;
    value.lens = {
      ...(profile ? {maker: profile.maker ?? profile.key.split('/')[0], model: profile.name} : {}),
      distortion_amount: clamp((d.lensDistortion ?? 100) / 100, 0, 1),
      vignetting_amount: clamp((d.lensLightFalloff ?? 0) / 100, 0, 1),
      hide_distorted: d.lensHideDistortedAreas ?? true, chromatic_aberration: d.lensChromaticAberration ?? true,
    };
  }
  if (d.rawMode) value.raw_mode = d.rawMode;
  if (d.rawExposureTreatment) value.raw_exposure_treatment = d.rawExposureTreatment;
  const axes = cameraAxes(d);
  if (axes.temp && axes.tint) value.white_balance = {mode: 'as_shot'};
  else value.white_balance = {
    mode:'custom', temperature_k:clamp(d.temperature, 2000, 50000), tint:clamp(d.tint,-150,150),
    ...(axes.temp ? {camera_temperature:true} : {}),
    ...((d.tintAsShot ?? modeOf(d) !== 'Custom') ? {camera_tint:true} : {}),
  };
  return value;
}

export function decodeWire(d: DecodeSettings, isRaw: boolean): WireDecode | null {
  const result = {...sourceDecodeWire(d, isRaw), ...decodeExtras(d.exposurePair)};
  return Object.keys(result).length ? result : null;
}
