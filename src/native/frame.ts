import {frameEDR} from '@shared/params';
import { clamp, fullDelta, stripOnlyFormat, type FeatureGate } from '@shared/params';
import { GEOMETRY_DEFAULT, MAX_ANGLE } from '@shared/geometry';
import type { Sidecar } from '@shared/sidecar';
import type { OpenResult, WireParams } from '@shared/protocol';
import { decodeWire, isRawPath } from '@shared/whiteBalance';
import { filmGates, hostFilmTurns, imprintWire, type FrameFacts } from './film';
import { settingsStore } from '../state/settings';
import { heldToFilm, isSlideStock } from '@shared/stocks';
import { pairPrintWire } from './pairPrint';
import { decodeExtras } from './options';
import {repairWire} from './repairs';
import { leakWire } from './optics';
import { initialCameraCrop } from './cameraCrop';
import { activeMarks } from './watermarks';
import {heldPairReadings} from './pairMeter';
import { sceneInput } from '../native/localLayers';
import { forgetScene, installScene } from './sceneTransport';
import { host } from '../host/client';
import {loadPairDates,secondFrameFacts} from './pairFacts';

/** The native engine meters the cropped negative. A crop gesture previews the uncut frame. */
export function frameWire(edit: Sidecar, gate: FeatureGate, previewEdge?: number, uncut = false, facts: FrameFacts = {}): WireParams {
  const piece = edit.decode.exposurePair;
  const pair = piece?.mode === 'pair';
  const modernDouble = edit.decode.exposurePair?.mode === 'double' && edit.decode.exposurePair.doubleVersion === 2;
  const framed = !edit.filmOff && edit.params.filmEdge.active;
  const g = uncut || pair || modernDouble || framed ? GEOMETRY_DEFAULT : edit.geometry;
  // The editor tracks the photograph being adjusted. The engine always
  // receives the physical first hole on the main rows and the second on B.
  const params=pair ? {...edit.params,placementIsRight:piece.swap ? !edit.params.placementIsRight : edit.params.placementIsRight,
    dateBack:{...edit.params.dateBack,placement:'frame'},
    filmEdge:{...edit.params.filmEdge,format:'135_half',turn:0,framing:null}} : edit.params;
  const imprint=imprintWire(params,facts,pair);
  if (pair && params.dateBack.active) {
    const second=secondFrameFacts(piece.second);
    const other=second ? imprintWire(params,second,true) : params.dateBack.customText ? imprint : undefined;
    const a=piece.firstDated!==false && imprint.date_imprint_active ? String(imprint.date_imprint_text??'') : '';
    const b=piece.secondDated!==false && other?.date_imprint_active ? String(other.date_imprint_text??'') : '';
    imprint.date_imprint_text=piece.swap ? b : a;
    imprint.date_imprint_text_b=piece.swap ? a : b;
    imprint.date_imprint_active=!!(a||b);
    if(piece.swap)imprint.overscan_f_number=params.filmEdge.fNumber || second?.metadata?.aperture || 0;
  }
  const other = params.placementIsRight ? params.sceneLatitude : params.sceneLatitudeOther;
  return {
    ...fullDelta({...params,extendedDynamicRange: !edit.filmOff && frameEDR(params,edit.hdr,settingsStore.getState().edrByDefault)}, gate),
    ...(edit.params.effects.grainSoftnessUM ? { grain_softness_um: clamp(edit.params.effects.grainSoftnessUM, 0, 16) } : {}),
    ...imprint,
    ...leakWire(edit.params,facts.batch),
    scan_hdr_stretch:false,grain_seed:0,
    ...edit.params.nativeOptions,
    ...(gate.overscan && framed && stripOnlyFormat(params.filmEdge.format) ? {overscan_mode:'strip'} : {}),
    ...((edit.hdr ?? settingsStore.getState().hdrByDefault) && !edit.filmOff && isSlideStock(edit.params.filmStock)
      ? {scan_hdr_stretch:true,grain_seed:Math.max(1,Math.abs(Number(edit.raw.frameSeed) || edit.params.filmEdge.frameSeed || 1)%2147483647)} : {}),
    ...(edit.filmOff && !edit.decode.exposurePair ? { film_bypass: true, overscan_active: false, date_imprint_active: false,
      digital_intermediate: false, auto_exposure: false } : {}),
    ...(modernDouble ? {auto_exposure:false,exposure_compensation_ev:0} : {}),
    product_defaults: true,
    geometry_crop_x: clamp(g.crop.x, 0, 1), geometry_crop_y: clamp(g.crop.y, 0, 1),
    geometry_crop_w: clamp(g.crop.width, 0.0001, 1), geometry_crop_h: clamp(g.crop.height, 0.0001, 1),
    geometry_rotation_deg: clamp(g.angle, -MAX_ANGLE, MAX_ANGLE),
    geometry_quarter_turns: ((g.quarterTurns % 4) + 4) % 4,
    geometry_flip_h: g.flipH, geometry_flip_v: g.flipV,
    ...(previewEdge ? { preview_long_edge: previewEdge } : {}),
    overscan_pair: pair && (framed || imprint.date_imprint_active===true),
    ...(pair ? { pair_print_layers: pairPrintWire(heldToFilm(edit.params), edit.decode.exposurePair!.second), film_format_mm: 36 + (edit.params.filmEdge.active ? 1 : edit.decode.exposurePair?.spacing ?? 1), auto_exposure: false, exposure_compensation_ev: 0,
      scene_latitude_split: 0.5, scene_latitude_b_active: other.active && !(edit.params.digitalIntermediate && !edit.params.scanFilm),
      scene_latitude_b_highlight_knee:other.highlightKnee, scene_latitude_b_highlight_room:other.highlightRoom,
      scene_latitude_b_shadow_knee:other.shadowKnee, scene_latitude_b_shadow_room:other.shadowRoom, overscan_format: '135_half' } : {}),
  };
}

export function frameDecode(edit: Sidecar, raw: boolean, alone?:'first'|'second') {
  const pair = edit.decode.exposurePair;
  const settings = edit.params.filmEdge.active && pair?.mode === 'pair' ? { ...edit.decode, exposurePair: { ...pair, spacing: 1 } } : edit.decode;
  let decode: object | null = decodeWire(settings, raw);
  const marks=activeMarks(edit,'base');
  if(marks.length){
    const p=edit.params;
    decode={...decode,base_marks:{items:marks,geometry:p.filmEdge.active ? GEOMETRY_DEFAULT : edit.geometry,
      turns:!edit.filmOff && p.filmEdge.active && (!pair || pair.doubleVersion===2) ? hostFilmTurns(p.filmEdge.format,p.filmEdge.turn) : 0,
      exposure:p.exposureCompensationEV, auto:p.autoExposure, method:p.autoExposureMethod||'center_weighted',
      di:p.digitalIntermediate&&!p.scanFilm}};
  }
  const repairs = !pair && repairWire(edit.repairs);
  if (repairs && repairs.length) decode = {...decode,repairs};
  if (pair) {
    const composition=decodeExtras(settings.exposurePair, edit.geometry, edit.params.autoExposure, edit.params.exposureCompensationEV,alone);
    composition[pair.mode]={...composition[pair.mode],...heldPairReadings(edit)};
    decode={...decode,...composition};
  }
  const framing = edit.params.filmEdge.framing;
  const perspective = edit.geometry;
  if (perspective && (perspective.vertical || perspective.horizontal)) decode = {
    ...decode, perspective: { vertical: perspective.vertical ?? 0, horizontal: perspective.horizontal ?? 0 },
  };
  const dimensions = !edit.filmOff && edit.params.filmEdge.active && pair?.mode !== 'pair' && filmGates[edit.params.filmEdge.format];
  if (dimensions) {
    const aspect = Math.max(...dimensions) / Math.min(...dimensions);
    if (pair && pair.doubleVersion!==2) return {...decode,cut:{aspect}};
    const ratio = edit.params.filmEdge.turn % 2 === 0 ? dimensions[0]/dimensions[1] : dimensions[1]/dimensions[0];
    const gate = {gate_ratio:ratio,host_turns:hostFilmTurns(edit.params.filmEdge.format,edit.params.filmEdge.turn)};
    if (pair) return {...decode,cut:gate};
    const { quarterTurns, flipH, flipV, angle } = edit.geometry;
    return {...decode,cut:{...gate,photo:{quarterTurns,flipH,flipV,angle},...(framing ? {geometry:framing} : {})}};
  }
  return decode;
}

/** Export and contact sheets take an independent, full resolution snapshot. */
export async function withNativeFrame<T>(path: string, edit: Sidecar, gate: FeatureGate, run: (session: string, opened:OpenResult) => Promise<T>, facts: FrameFacts = {}, exportEdge?:number, signal?:AbortSignal, alone?:'first'|'second') {
  const engine = host();
  path = edit.decode.exposurePair?.first ?? path;
  edit = await initialCameraCrop(path,edit);
  await loadPairDates(edit);
  signal?.throwIfAborted();
  const decode=frameDecode(edit,isRawPath(path),alone);
  const opened = await engine.open(path,frameWire(edit,gate,undefined,false,facts),exportEdge?{...decode,export_long_edge:exportEdge}:decode);
  try {
    signal?.throwIfAborted();
    const stamp = await installScene(opened.session, sceneInput(edit), opened);
    if (stamp) await engine.setParams(opened.session, { scene_layers: stamp });
    return await run(opened.session,opened);
  } finally { forgetScene(opened.session); await engine.close(opened.session).catch(() => {}); }
}
