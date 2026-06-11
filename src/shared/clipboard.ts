// clipboard.ts — RFC-027's settings clipboard (`Model/SettingsClipboard.swift`):
// what Copy Settings takes and what Paste Settings writes, in groups ticked
// at copy time. Pure: Sidecar in, Sidecar out.
//
// A paste writes *settings, not solved numbers*: the target meters its own
// exposure and fits its own Scene Placement (`placementNeedsFit`).

import type { Sidecar } from './sidecar';
import {filmGates} from '../native/film';
import type {Size} from './geometry';
import { cameraAxes } from './whiteBalance';
import { jsonEqual, SCENE_LATITUDE_DEFAULT, withSceneCurve } from './params';

export const EDIT_GROUPS = ['light', 'curve', 'colour', 'lut'] as const;
export type EditGroup = (typeof EDIT_GROUPS)[number];

export const CLIPBOARD_GROUPS = [
  'filmAndPaper','filmExposure','format','filmEdgeAndDateBack','hdr','watermark','repair','enlarger',
  'decodeTemperature','decodeTint','decodeCurve','couplers','preflash','lensCorrection', ...EDIT_GROUPS,'lens',
] as const;
export type ClipboardGroup = (typeof CLIPBOARD_GROUPS)[number] | 'exposure' | 'whiteBalance' | 'filmEffects' | 'printEffects' | 'scenePlacement';
const noDefault = new Set<ClipboardGroup>(['filmEdgeAndDateBack','lensCorrection','hdr','watermark','repair']);
export function rememberedGroups():ClipboardGroup[] {
  try {
    const saved=JSON.parse(localStorage.getItem('spk.clipboard.groups') || 'null');
    if (Array.isArray(saved)) { const groups=CLIPBOARD_GROUPS.filter(g=>saved.includes(g));if(groups.length)return groups; }
  } catch { /* Storage can be unavailable. */ }
  return CLIPBOARD_GROUPS.filter(g=>!noDefault.has(g));
}

export const GROUP_PATHS: Record<ClipboardGroup, string[]> = {
  filmAndPaper: ['params.filmStock', 'params.printStock', 'params.scanFilm', 'params.digitalIntermediate'],
  filmExposure:['params.autoExposure','params.autoExposureMethod','params.exposureCompensationEV'],
  format:['params.filmFrame','params.filmSide','params.filmFormatMM','params.sideLengthMM','params.effects.grain','params.effects.grainSoftnessUM','params.effects.halation','params.effects.antihalationRemoved'],
  decodeTemperature:[],decodeTint:[],lens:[],repair:[],watermark:[],
  enlarger:['params.printBrightnessStops','params.yFilterShift','params.mFilterShift'],
  couplers:['params.effects.couplers','params.effects.couplersActive'],
  preflash:['params.preflashExposure'],
  hdr:['params.extendedDynamicRange','params.edrOff','hdr','hdrHeadroom'],
  exposure: ['params.autoExposure', 'params.autoExposureMethod', 'params.exposureCompensationEV', 'params.printBrightnessStops'],
  whiteBalance: ['decode.whiteBalance', 'decode.temperature', 'decode.tint', 'decode.tintAsShot', 'params.yFilterShift', 'params.mFilterShift'],
  filmEffects: [
    'params.filmFormatMM',
    'params.filmFrame',
    'params.filmSide',
    'params.sideLengthMM',
    'params.grainActive',
    'params.halationActive',
    'params.glareActive',
    'params.effects',
  ],
  printEffects: ['params.printEffects', 'params.preflashExposure'],
  scenePlacement: [],
  decodeCurve: ['params.sceneCurve'],
  filmEdgeAndDateBack: ['params.filmEdge.active','params.filmEdge.format','params.filmEdge.view','params.filmEdge.gate',
    'params.filmEdge.holes','params.filmEdge.fog','params.filmEdge.leaks','params.dateBack'],
  lensCorrection: ['decode.lensCorrection','decode.lensProfile','decode.lensDistortion','decode.lensLightFalloff',
    'decode.lensHideDistortedAreas','decode.lensChromaticAberration'],
  light: ['exposure','contrast','brightness','highlights','shadows','blackPoint','whitePoint','vignette'].map(k => 'adjustments.' + k),
  curve: ['adjustments.curves'],
  colour: ['temperature','tint','saturation','colorBalance','vibrance','hsl','channelMixer'].map(k => 'adjustments.' + k),
  lut: ['adjustments.lut'],
};

export interface SettingsClip {
  groups: ClipboardGroup[];
  settings: Sidecar;
  sourceName: string;
  availableMarks?: string[];
  sourceAspect?: number;
}

export function shownAspect(size:Size | null, edit:Sidecar) {
  if (!size?.width || !size.height) return undefined;
  return edit.geometry.quarterTurns % 2 ? size.height/size.width : size.width/size.height;
}

type Obj = Record<string, unknown>;

function getPath(o: Obj, path: string): unknown {
  return path.split('.').reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Obj)[k] : undefined), o);
}
function setPath(o: Obj, path: string, value: unknown): Obj {
  const [head, ...rest] = path.split('.');
  if (!rest.length) {
    if (value !== undefined) return { ...o, [head!]: value };
    const copy = { ...o }; delete copy[head!]; return copy;
  }
  return { ...o, [head!]: setPath(((o[head!] as Obj) ?? {}) as Obj, rest.join('.'), value) };
}

/** The clip applied to a target sidecar. */
export function applyClip(clip: SettingsClip, target: Sidecar, aspect?:number): Sidecar {
  let out = target as unknown as Obj;
  const src = clip.settings as unknown as Obj;
  for (const g of clip.groups) {
    for (const path of GROUP_PATHS[g]) {
      if (path === 'placementNeedsFit') continue;
      out = setPath(out, path, structuredClone(getPath(src, path)));
    }
    if(g==='filmEdgeAndDateBack') {
      const edge=clip.settings.params.filmEdge, old=target.params.filmEdge, gate=filmGates[edge.format];
      const defaultTurn=(ratio:number)=>!gate || gate[0]===gate[1] || ((gate[0]>gate[1])===(ratio>=1)) ? 0 : 1;
      let turn=edge.turn;
      if(aspect)turn=(defaultTurn(aspect)+(clip.sourceAspect ? edge.turn-defaultTurn(clip.sourceAspect) : edge.turn>=2 ? 2 : 0)+4)%4;
      out=setPath(out,'params.filmEdge',{...edge,turn,framing:edge.format===old.format && turn===old.turn ? old.framing : null,
        cameraSeed:old.cameraSeed || edge.cameraSeed,frameSeed:old.frameSeed,seeded:old.seeded});
    }
    if(g==='filmExposure' && (target.params.autoExposure!==clip.settings.params.autoExposure ||
        target.params.autoExposureMethod!==clip.settings.params.autoExposureMethod))out=setPath(out,'solvedEV',null);
    if (g==='decodeTemperature' || g==='decodeTint' || g==='whiteBalance'){
      const source=clip.settings.decode, old=target.decode;
      const from=cameraAxes(source), to=cameraAxes(old);
      let d={...(out as unknown as Sidecar).decode};
      if(g!=='decodeTint'){
        d.whiteBalance=source.whiteBalance;d.temperature=from.temp ? old.temperature : source.temperature;
      }
      if(g!=='decodeTemperature'){
        d.tint=from.tint ? old.tint : source.tint;d.tintAsShot=from.tint;
      } else d.tintAsShot=clip.groups.includes('decodeTint') ? from.tint : to.tint;
      if((d.whiteBalance==='As Shot')===d.tintAsShot && source.tintAsShot===undefined)delete d.tintAsShot;
      out={...out,decode:d};
    }
    if(g==='lens' || g==='format'){
      const p=(out as unknown as Sidecar).params, from=clip.settings.params.nativeOptions??{};
      const opt={...p.nativeOptions};
      const fields=g==='lens' ? /^(lens_|diffusion_filter_|camera_filter$)/ : /^leak_/;
      for(const k of new Set([...Object.keys(from),...Object.keys(opt)])){
        if(!fields.test(k))continue;
        if(from[k]===undefined)delete opt[k];else opt[k]=from[k]!;
      }
      if(Object.keys(opt).length)out={...out,params:{...p,nativeOptions:opt}};
      else if(p.nativeOptions){const {nativeOptions,...rest}=p;out={...out,params:rest};}
    }
    if(g==='watermark'){
      const marks=(clip.settings.watermarks??[]).filter(m=>!clip.availableMarks || clip.availableMarks.includes(m.mark.toLowerCase())).slice(0,4);
      const places=(a:typeof marks)=>a.map(({id,...fields})=>fields);
      if(!jsonEqual(places(marks),places(target.watermarks??[])))out=setPath(out,'watermarks',marks.length ? marks.map(m=>({...m,id:crypto.randomUUID()})):undefined);
    }
    if(g==='repair'){
      const source=clip.settings.repairs??[], dest=target.repairs??[];
      const identify=(layers:typeof source,make:()=>string)=>layers.map(l=>({...l,id:make(),spots:l.spots.map(s=>({...s,id:make()})),lines:l.lines.map(s=>({...s,id:make()}))}));
      if(!jsonEqual(identify(source,()=>''),identify(dest,()=>'')))out=setPath(out,'repairs',source.length?identify(source,()=>crypto.randomUUID()):undefined);
    }
    if (g === 'decodeCurve') {
      const p = (out as unknown as Sidecar).params;
      out = { ...out, params: withSceneCurve(p, p.sceneCurve, clip.settings.params.nativeOptions?.scene_curve) };
    }
    if (g === 'scenePlacement') {
      // The pull-backs travel; the fitted curve is the source photograph's own
      // and is re-fitted on the target.
      const {highlightPullBack,shadowPullBack,highlightPercentile,shadowPercentile,rolloff,maxLift,norm}=clip.settings.params.sceneLatitude;
      out=setPath(out,'params.sceneLatitude',{...SCENE_LATITUDE_DEFAULT,
        highlightPullBack,shadowPullBack,highlightPercentile,shadowPercentile,rolloff,maxLift,norm});
      out=setPath(out,'placementNeedsFit',highlightPullBack>0 || shadowPullBack>0);
    }
  }
  return out as unknown as Sidecar;
}

export function clipChanges(clip: SettingsClip, target: Sidecar, aspect?:number): boolean {
  const next = applyClip(clip, target,aspect);
  return !jsonEqual(next,target);
}
