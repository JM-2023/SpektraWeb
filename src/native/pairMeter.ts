import {GEOMETRY_DEFAULT} from '@shared/geometry';
import type {OpenResult} from '@shared/protocol';
import type {DecodeSettings,Sidecar} from '@shared/sidecar';

export const pairSides=['first','second'] as const;
type Side=(typeof pairSides)[number];
function inputs(edit:Sidecar,side:Side) {
  const p=edit.decode.exposurePair!;
  return side==='first'
    ? {decode:edit.decode,cut:edit.geometry,method:p.firstMeter}
    : {decode:p.secondDecode,cut:p.secondCut??GEOMETRY_DEFAULT,method:p.secondMeter};
}

// Same inputs as HalfFramePair.meterKey and DoubleExposure.meterKey. Placement, hole order, spacing and exposure trims
// can all change while the initially measured gate keeps its reading.
export function pairMeterKey(edit:Sidecar,side:Side) {
  const p=edit.decode.exposurePair!;
  const {decode:d,cut,method}=inputs(edit,side);
  // Keep existing half-frame keys readable. A switch to a double changes the metered window.
  return JSON.stringify([...(p.mode==='double'?['double']:[]),side==='second'?p.second:null,method,d?.whiteBalance,d?.temperature,d?.tint,d?.tintAsShot,
    d?.rawExposureTreatment,d?.rawMode,d?.lensCorrection,d?.lensProfile?.key,d?.lensDistortion,d?.lensLightFalloff,
    d?.lensHideDistortedAreas,d?.lensChromaticAberration,side==='second'?p.secondTemperature:null,
    side==='second'&&p.secondTemperature?p.secondTint:null,cut.crop.x,cut.crop.y,cut.crop.width,cut.crop.height,cut.quarterTurns]);
}

export function heldPairReadings(edit:Sidecar) {
  const p=edit.decode.exposurePair;
  const values:Record<string,number>={};
  if(p && (p.mode==='pair'||p.doubleVersion===2) && edit.params.autoExposure)for(const side of pairSides){
    const reading=p.meterReadings?.[side];
    if(!reading || side===p.empty || !inputs(edit,side).method)continue;
    const key=pairMeterKey(edit,side);
    const match=reading.key===key ? reading : reading.previous?.find(r=>r.key===key);
    if(match)values[side+'_reading_ev']=match.ev;
  }
  return values;
}

export function rememberPairReadings(requested:Sidecar,current:Sidecar,reply:OpenResult['pair']):Sidecar {
  const p=current.decode.exposurePair;
  if(!reply || !p || requested.decode.exposurePair?.mode!==p.mode || !requested.params.autoExposure ||
     requested.decode.exposurePair.first!==p.first || requested.decode.exposurePair.second!==p.second ||
     (p.mode==='double' && (p.doubleVersion!==2 || requested.decode.exposurePair.doubleVersion!==2)))return current;
  let readings=p.meterReadings;
  for(const side of pairSides) {
    const ev=reply[side==='first'?'first_reading_ev':'second_reading_ev'];
    if(side===p.empty || !inputs(requested,side).method || typeof ev!=='number' || !Number.isFinite(ev) || Math.abs(ev)>64)continue;
    const key=pairMeterKey(requested,side);
    const last=readings?.[side];
    if(key!==pairMeterKey(current,side) || last?.key===key || last?.previous?.some(r=>r.key===key))continue;
    // DoubleExposure.keep clears the history for this exposure on the ninth distinct reading.
    const previous=p.mode==='double' && last && (last.previous?.length??0)<7
      ? [{key:last.key,ev:last.ev},...last.previous??[]] : undefined;
    readings={...readings,[side]:{key,ev,...(previous?{previous}:{})}};
  }
  return readings===p.meterReadings ? current : {...current,decode:{...current.decode,exposurePair:{...p,meterReadings:readings}}};
}

/** Validate a desktop reading against the original frame UUID or source path before translating its key. */
export function macPairReading(hole:Record<string,unknown>,edit:Sidecar,side:Side,method:string) {
  const double=edit.decode.exposurePair?.mode==='double';
  const history=double && hole.meterReadings && typeof hole.meterReadings==='object'
    ? hole.meterReadings as Record<string,unknown> : undefined;
  const {decode,cut}=inputs(edit,side);
  if(!decode)return;
  const d:DecodeSettings=decode;
  const id=typeof hole.frame==='string'?hole.frame.toUpperCase():hole.path;
  const wb=d.whiteBalance+(d.tintAsShot===undefined?'':d.tintAsShot?'|tint=as-shot':'|tint=custom');
  const exposure=d.rawExposureTreatment && d.rawExposureTreatment!=='legacy.1'?'|raw='+d.rawExposureTreatment:'';
  const lens=String(d.lensCorrection)+(d.lensProfile?'|lp='+d.lensProfile.key:'')+
    ((d.lensDistortion??100)!==100?'|ld='+d.lensDistortion:'')+((d.lensLightFalloff??0)!==0?'|lv='+d.lensLightFalloff:'')+
    (d.lensHideDistortedAreas===false?'|lh=0':'')+(d.lensChromaticAberration===false?'|lc=0':'');
  const decimal=(x:number)=>Number.isInteger(x)?x.toFixed(1):String(x);
  const rect=[cut.crop.x,cut.crop.y,cut.crop.width,cut.crop.height].map(decimal).concat(String(cut.quarterTurns)).join(',');
  const ext=double?undefined:String(hole.path).split('.').pop()?.toLowerCase();
  for(const backend of ['','|decoder=libraw.1']) {
    const embedded=d.lensCorrection && ext && ['arw','sr2','srf'].includes(ext)?'|lens=sony-embedded.1':
      d.lensCorrection && ext==='orf' && backend?'|lens=olympus-embedded.1':'';
    const key=[id,wb+exposure+backend,decimal(d.temperature),decimal(d.tint),lens+embedded,method,rect].join('|');
    const ev=double ? history?.[key] : hole.meteredFor===key ? hole.meteredEV : undefined;
    if(typeof ev==='number' && Number.isFinite(ev) && Math.abs(ev)<=64)
      return {key:pairMeterKey(edit,side),ev};
  }
}
