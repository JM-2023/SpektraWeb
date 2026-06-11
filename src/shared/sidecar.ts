// Browser sidecars use the native edit envelope. Imported Mac FrameEdit records
// can include LocalLayers from the library's adjacent layers.json. Keep the
// source record so unmodelled fields and layer types survive an edit.

import { repairLayers, type RepairLayer } from '../native/repairs';
import { macOpticsFields, readOptics, writeOptics } from '../native/optics';
import { readWatermarks, type WatermarkPlacement } from '../native/watermarks';
import { supportedLayer, type LocalLayer } from '../native/localLayers';
import { exposurePair, type ExposurePair } from '../native/options';
import { type Adjustments, ADJUSTMENTS_DEFAULT, decodeAdjustments, encodeAdjustments } from './adjustments';
import { insertFreshLayers, readSidecarMasks, writeSidecarMasks } from './sidecarLayers';
import { type Geometry, type Size, GEOMETRY_DEFAULT, decodeGeometry, encodeGeometry, isIdentity } from './geometry';
import { type FilmParams, FILM_PARAMS_DEFAULT, decodeFilmParams } from './params';

export type FrameState = 'unprocessed' | 'processed' | 'stale';

export interface DecodeSettings {
  exposurePair?: ExposurePair;
  tintAsShot?: boolean;
  rawExposureTreatment?: 'legacy.1' | 'source-reference.1' | 'source-reference.2';
  rawMode?: 'compatible16' | 'headroom';
  whiteBalance: string;
  temperature: number;
  tint: number;
  lensCorrection: boolean;
  lensProfile?: {key:string; name:string; maker?:string};
  lensDistortion?: number;
  lensLightFalloff?: number;
  lensHideDistortedAreas?: boolean;
  lensChromaticAberration?: boolean;
}
export const DECODE_DEFAULT: DecodeSettings = {
  whiteBalance: 'As Shot',
  temperature: 5500,
  tint: 0,
  lensCorrection: false,
};

export interface Sidecar {
  schemaVersion: number;
  decoder: string;
  decode: DecodeSettings;
  params: FilmParams;
  adjustments: Adjustments;
  geometry: Geometry;
  printCrop: Geometry;
  localLayers?: LocalLayer[];
  watermarks?: WatermarkPlacement[];
  repairs?: RepairLayer[];
  hdr?: boolean;
  hdrHeadroom?: number;
  filmOff?: { filmEdgeActive: boolean; dateBackActive: boolean };
  solvedEV?: number | null;
  placementNeedsFit: boolean;
  state: FrameState;
  /** Everything as read, for the keys the port carries but does not model. */
  raw: Record<string, unknown>;
}

export function newSidecar(raw = false): Sidecar {
  return {
    schemaVersion: 5,
    decoder: 'libraw',
    decode: raw ? { ...DECODE_DEFAULT, lensCorrection: true, rawExposureTreatment: 'source-reference.2' } : { ...DECODE_DEFAULT },
    params: FILM_PARAMS_DEFAULT,
    adjustments: ADJUSTMENTS_DEFAULT,
    geometry: GEOMETRY_DEFAULT,
    printCrop: GEOMETRY_DEFAULT,
    solvedEV: null,
    placementNeedsFit: false,
    state: 'unprocessed',
    raw: {},
  };
}

/** Swift encodes a payload-less enum case as `{"processed": {}}`. */
function decodeState(v: unknown): FrameState {
  if (typeof v === 'string' && ['unprocessed', 'processed', 'stale'].includes(v)) return v as FrameState;
  if (v && typeof v === 'object') {
    const k = Object.keys(v)[0];
    if (k === 'processed' || k === 'stale' || k === 'unprocessed') return k;
  }
  return 'unprocessed';
}

export function decodeSidecar(raw: unknown): Sidecar {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const d = o.decode && typeof o.decode === 'object' ? (o.decode as Record<string, unknown>) : {};
  let geometry = GEOMETRY_DEFAULT;
  if (o.geometry) geometry = decodeGeometry(o.geometry);
  else if (o.crop) geometry = decodeGeometry({ crop: o.crop });
  const p = o.params && typeof o.params === 'object' ? o.params as Record<string,unknown> : {};
  const nativeEdge = (o.filmEdge ?? {}) as Record<string,unknown>;
  const nativeDate = (o.dateBack ?? {}) as Record<string,unknown>;
  let params = decodeFilmParams({ ...p,
    filmEdge: { ...(p.filmEdge as object), ...nativeEdge,
      ...(typeof nativeEdge.mode === 'string' ? {view:nativeEdge.mode} : {}),
      ...(typeof o.frameSeed === 'number' ? {frameSeed:o.frameSeed} : {}) },
    dateBack: { ...(p.dateBack as object), ...nativeDate,
      ...(typeof nativeDate.style === 'string' ? {face:nativeDate.style} : {}),
      ...(typeof nativeDate.alsoData === 'boolean' ? {withData:nativeDate.alsoData} : {}) },
  });
  const off = o.filmOff && typeof o.filmOff === 'object' ? o.filmOff as Record<string, unknown> : null;
  const optics = readOptics(o,params.nativeOptions);
  if (optics) params = {...params,nativeOptions:optics};
  const {vertical, horizontal, ...printCrop} = decodeGeometry(o.printCrop);
  const sceneMasks = readSidecarMasks(o.layers, params.sceneMasks);
  const shelf = o.layers as {version?:number;items?:unknown[]} | undefined;
  const localLayers = shelf && (shelf.version ?? 1) === 1 && Array.isArray(shelf.items)
    ? shelf.items.filter(supportedLayer).filter(l=>!sceneMasks?.some(m=>m.id === l.id)) : [];
  if (sceneMasks !== params.sceneMasks) params = { ...params, sceneMasks };
  return {
    schemaVersion: Math.max(5, typeof o.schemaVersion === 'number' ? o.schemaVersion : 0),
    decoder: typeof o.decoder === 'string' ? o.decoder : 'coreimage',
    decode: {
      whiteBalance: typeof d.whiteBalance === 'string' ? d.whiteBalance : DECODE_DEFAULT.whiteBalance,
      temperature: typeof d.temperature === 'number' ? d.temperature : DECODE_DEFAULT.temperature,
      tint: typeof d.tint === 'number' ? d.tint : DECODE_DEFAULT.tint,
      lensCorrection: d.lensCorrection === true,
      ...(d.lensProfile && typeof d.lensProfile === 'object' && typeof (d.lensProfile as {key?:unknown}).key === 'string' &&
        typeof (d.lensProfile as {name?:unknown}).name === 'string' ? { lensProfile: d.lensProfile as DecodeSettings['lensProfile'] } : {}),
      ...Object.fromEntries(['lensDistortion','lensLightFalloff'].filter(k => typeof d[k] === 'number').map(k => [k,d[k]])),
      ...Object.fromEntries(['lensHideDistortedAreas','lensChromaticAberration'].filter(k => typeof d[k] === 'boolean').map(k => [k,d[k]])),
      ...(typeof d.tintAsShot === 'boolean' ? {tintAsShot: d.tintAsShot} : {}),
      ...(d.rawExposureTreatment === 'legacy.1' || d.rawExposureTreatment === 'source-reference.1' || d.rawExposureTreatment === 'source-reference.2' ? {rawExposureTreatment: d.rawExposureTreatment} : {}),
      ...(exposurePair(d.exposurePair) ? { exposurePair: exposurePair(d.exposurePair) } : {}),
      ...(d.rawMode === 'headroom' || d.rawMode === 'compatible16' ? { rawMode: d.rawMode } : {}),
    },
    params,
    adjustments: o.adjustments ? decodeAdjustments(o.adjustments) : ADJUSTMENTS_DEFAULT,
    geometry, printCrop,
    ...(Array.isArray(o.watermarks) && o.watermarks.length ? {watermarks:readWatermarks(o.watermarks)} : {}),
    ...(typeof o.hdr === 'boolean' ? {hdr:o.hdr} : {}),
    ...(typeof o.hdrPeak === 'number' ? {hdrHeadroom:2 ** Math.min(4,Math.max(.5,o.hdrPeak))} : {}),
    ...(repairLayers(o.repairs) ? {repairs:repairLayers(o.repairs)} : {}),
    ...(localLayers.length ? {localLayers} : {}),
    ...(off ? { filmOff: { filmEdgeActive: off.filmEdgeActive === true, dateBackActive: off.dateBackActive === true } } : {}),
    solvedEV: typeof o.solvedEV === 'number' ? o.solvedEV : null,
    placementNeedsFit: o.placementNeedsFit === true,
    state: decodeState(o.state),
    raw: o,
  };
}

export function encodeSidecar(s: Sidecar, source?: Size | null): Record<string, unknown> {
  const out: Record<string, unknown> = { ...s.raw };
  if (s.watermarks?.length) out.watermarks=s.watermarks; else delete out.watermarks;
  delete out.crop; // legacy key, superseded by geometry
  out.schemaVersion = s.schemaVersion;
  out.decoder = s.decoder;
  if (s.hdr !== undefined) out.hdr = s.hdr;
  else delete out.hdr;
  if (s.hdrHeadroom !== undefined) out.hdrPeak = Math.log2(s.hdrHeadroom);
  else delete out.hdrPeak;
  const originalDecode = (s.raw.decode ?? {}) as Record<string,unknown>;
  const extra = Object.fromEntries(Object.entries(originalDecode).filter(([key]) =>
    !['whiteBalance','temperature','tint','lensCorrection','lensProfile','lensLightFalloff','lensDistortion','lensHideDistortedAreas','lensChromaticAberration','exposurePair','rawMode','rawExposureTreatment','tintAsShot'].includes(key)));
  out.decode = { ...extra, ...s.decode };
  writeOptics(out,s.params);
  if (s.repairs?.length) out.repairs = s.repairs;
  else if (repairLayers(s.raw.repairs)) delete out.repairs;
  if (s.filmOff) out.filmOff = s.filmOff;
  else delete out.filmOff;
  if (s.printCrop && !isIdentity(s.printCrop)) out.printCrop = encodeGeometry(s.printCrop);
  else delete out.printCrop;
  const { layers, legacy } = writeSidecarMasks(s.raw.layers, s.params.sceneMasks, s.decode.lensCorrection, source ? source.width/source.height : undefined);
  const original = s.raw.layers as {version?:number;items?:unknown[]} | undefined;
  const simple = readSidecarMasks(original,undefined);
  const knownVersion = (original?.version ?? 1) === 1;
  const knownItems = knownVersion && Array.isArray(original?.items) ? original.items : [];
  const owned = new Set(knownItems.filter(supportedLayer).filter(l=>!simple?.some(m=>m.id===l.id)).map(l=>l.id));
  if (knownVersion && (owned.size || s.localLayers?.length)) {
    const group = layers as {items?:unknown[]} | undefined;
    const pending = new Map(s.localLayers?.map(l=>[l.id,l]));
    const items = (group?.items ?? []).flatMap(item=>{
      if (!supportedLayer(item) || !owned.has(item.id)) return [item];
      const layer=pending.get(item.id);pending.delete(item.id);return layer ? [layer] : [];
    });
    insertFreshLayers(items,pending,(s.localLayers??[]).map(l=>l.id));
    if (items.length) out.layers = {...group,version:1,items};
    else delete out.layers;
  } else if (layers !== undefined) out.layers = layers;
  else delete out.layers;
  const { sceneMasks, nativeOptions, effects, ...params } = s.params;
  const { highlightBoost, antihalationRemoved, grainSoftnessUM, ...filmEffects } = effects;
  // Lens and leak settings have already been written in their Mac representation.
  const otherOptions = Object.fromEntries(Object.entries(nativeOptions ?? {}).filter(([key])=>!macOpticsFields.has(key)));
  const {edrOff: oldEDR, sceneMasks: oldMasks, nativeOptions: oldOptions, pairPrint: oldPairPrint, ...previousParams} =
    (s.raw.params ?? {}) as Record<string,unknown>;
  out.params = { ...previousParams, ...params, antihalationRemoved,
    effects:{...filmEffects,...(grainSoftnessUM ? {grainSoftnessUM} : {}),...(highlightBoost ? {highlightBoost} : {})},
    ...(Object.keys(otherOptions).length ? {nativeOptions:otherOptions} : {}), ...(legacy ? {sceneMasks: legacy} : {}) };
  const edge = { ...s.params.filmEdge, framing: s.params.filmEdge.framing ? encodeGeometry(s.params.filmEdge.framing) : undefined };
  (out.params as Record<string,unknown>).filmEdge = edge;
  out.filmEdge = { ...(s.raw.filmEdge as object), ...edge, mode:edge.view };
  out.frameSeed = edge.frameSeed;
  out.dateBack = { ...(s.raw.dateBack as object), ...s.params.dateBack, style: s.params.dateBack.face,
    alsoData: s.params.dateBack.withData, placement: s.params.dateBack.placement === 'between' ? 'rebate' : s.params.dateBack.placement };
  out.adjustments = encodeAdjustments(s.adjustments);
  out.geometry = encodeGeometry(s.geometry);
  if (s.solvedEV != null) out.solvedEV = s.solvedEV;
  else delete out.solvedEV;
  out.placementNeedsFit = s.placementNeedsFit;
  out.state = { [s.state]: {} };
  // `source` is written by the core from the file itself.
  return out;
}

export function appliesFilm(edit: Sidecar, enabled: boolean): Sidecar {
  if (enabled === !edit.filmOff) return edit;
  const { filmEdge, dateBack } = edit.params;
  const params = { ...edit.params, filmEdge: { ...filmEdge, active: enabled && !!edit.filmOff?.filmEdgeActive },
    dateBack: { ...dateBack, active: enabled && !!edit.filmOff?.dateBackActive } };
  const { filmOff, ...rest } = edit;
  return enabled ? { ...rest, params } : { ...rest, params, filmOff: { filmEdgeActive: filmEdge.active, dateBackActive: dateBack.active } };
}
