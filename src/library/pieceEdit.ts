import {GEOMETRY_DEFAULT, outputSize, type Size} from '@shared/geometry';
import {SCENE_LATITUDE_DEFAULT} from '@shared/params';
import {DECODE_DEFAULT, type Sidecar} from '@shared/sidecar';
import {gateFraming} from '../native/finishedMapping';
import {centered, exposureStops, orientPlacement, type ExposurePair, type PairReading} from '../native/options';
import type {Side} from '../native/pairPrint';
import {pairMeterKey} from '../native/pairMeter';

export function pictureGeometry(edit:Sidecar,size?:Size) {
  const edge=edit.params.filmEdge;
  if(edit.filmOff || !edge.active)return edit.geometry;
  return size ? gateFraming(edit,size) : edge.framing ?? edit.geometry;
}

export function sourceDecode(edit:Sidecar) {
  const {exposurePair:_,...decode}=edit.decode;
  return decode;
}

export function secondDecode(p:ExposurePair) {
  const d=p.secondDecode??DECODE_DEFAULT;
  return p.secondTemperature ? {...d,whiteBalance:'Custom',temperature:p.secondTemperature,
    tint:p.secondTint??0,tintAsShot:false} : d;
}

export function startingMeter(photo:Sidecar,mode:ExposurePair['mode']) {
  return mode==='double'||photo.params.autoExposure ? photo.params.autoExposureMethod??'center_weighted' : '';
}

export function mayChange(p:ExposurePair,side:Side) {
  return !p.origin || p.empty===side || (side==='first'?p.first:p.second)!==p.origin ||
    (!p.empty && p.first===p.second);
}

function modern(p:ExposurePair):ExposurePair {
  return p.mode==='double' && p.doubleVersion!==2 ? {...p,...exposureStops(p),doubleVersion:2} : p;
}

export function replaceExposure(edit:Sidecar,side:Side,path:string,photo:Sidecar,size?:Size):Sidecar {
  const p=edit.decode.exposurePair;
  if(!p || !mayChange(p,side) || photo.decode.exposurePair)return edit;
  const first=side==='first';
  if(p.mode==='pair' && path===(first?p.second:p.first))return edit;
  const cut=pictureGeometry(photo,size);
  const q:ExposurePair={...modern(p),empty:undefined,[side]:path,
    [side+'Meter']:startingMeter(photo,p.mode),[side+'EV']:p.mode==='double'?-1:0,
    [side+'Placement']:p.mode==='pair' && size ? orientPlacement(centered,outputSize(cut,size),!!p.turned) : centered,
    [side+'Dated']:true,
    meterReadings:{...p.meterReadings,[side]:undefined},
    exposureScope:p.exposureScope && {...p.exposureScope,[side]:'frame'}};
  if(!first)Object.assign(q,{secondDecode:sourceDecode(photo),secondCut:cut,secondTemperature:undefined,secondTint:undefined});
  const params={...edit.params};
  if(p.mode==='pair'){
    if(params.pairPrint)params.pairPrint={...params.pairPrint,secondPath:q.second,[side]:undefined,[side+'Scope']:undefined};
    const active=first!==!!params.placementIsRight;
    params[active?'sceneLatitude':'sceneLatitudeOther']=SCENE_LATITUDE_DEFAULT;
  }
  const replaced={...edit,params,geometry:first?cut:edit.geometry,
    decode:{...(first?sourceDecode(photo):edit.decode),exposurePair:q}};
  // Replacing the only remaining photo leaves the other side empty.
  return p.empty && p.empty!==side?removeExposure(replaced,p.empty):replaced;
}

// Both decoder inputs must name live photographs. Mirror the remaining photograph
// into the unused input without keeping a dependency on the removed photograph.
export function removeExposure(edit:Sidecar,side:Side):Sidecar {
  const p=edit.decode.exposurePair;
  if(p?.mode!=='double'||!p.first||p.empty||!mayChange(p,side))return edit;
  const bottom=side==='first',decode=bottom?secondDecode(p):sourceDecode(edit);
  const geometry=bottom?p.secondCut??GEOMETRY_DEFAULT:edit.geometry;
  const path=bottom?p.second:p.first;
  const q:ExposurePair={...modern(p),empty:side,first:path,second:path,secondCut:geometry,secondDecode:decode,
    secondTemperature:undefined,secondTint:undefined,[side+'Placement']:centered,[side+'Meter']:'',
    meterReadings:{...p.meterReadings,[side]:undefined}};
  return {...edit,geometry,decode:{...decode,exposurePair:q}};
}

// A reading belongs to the photograph. Only the path marker in a double's key
// changes when the photograph moves from the main input to the auxiliary one.
function movedReading(r:PairReading|undefined,from:Sidecar,to:Sidecar,side:Side) {
  if(!r)return;
  const old=side==='first'?'second':'first';
  const rekey=(key:string)=>{
    if(key===pairMeterKey(from,old))return pairMeterKey(to,side);
    try{
      const a:unknown=JSON.parse(key);
      if(Array.isArray(a)&&a[0]==='double'){
        a[1]=side==='first'?null:to.decode.exposurePair!.second;
        return JSON.stringify(a);
      }
    }catch{/* Unrecognized keys cannot match the current meter. */}
    return key;
  };
  return {...r,key:rekey(r.key),previous:r.previous?.map(v=>({...v,key:rekey(v.key)}))};
}

export function swapExposures(edit:Sidecar,first:Size,second:Size):Sidecar {
  const p=edit.decode.exposurePair;
  if(p?.mode!=='double'||!p.first||p.empty)return edit;
  const cut=p.secondCut??GEOMETRY_DEFAULT;
  const a=outputSize(edit.geometry,first),b=outputSize(cut,second);
  const same=Math.abs((a.width/a.height)/(b.width/b.height)-1)<1e-3;
  const q:ExposurePair={...modern(p),first:p.second,second:p.first,
    firstMeter:p.secondMeter,secondMeter:p.firstMeter,firstPlacement:same?p.secondPlacement:centered,
    secondPlacement:p.firstPlacement,secondDecode:sourceDecode(edit),secondCut:edit.geometry,
    secondTemperature:undefined,secondTint:undefined};
  const next={...edit,geometry:cut,decode:{...secondDecode(p),exposurePair:q}};
  if(p.meterReadings)q.meterReadings={first:movedReading(p.meterReadings.second,edit,next,'first'),
    second:movedReading(p.meterReadings.first,edit,next,'second')};
  return next;
}

export function setFrameDate(edit:Sidecar,side:Side,on:boolean):Sidecar {
  const p=edit.decode.exposurePair;
  if(p?.mode!=='pair')return edit;
  const q={...p,[side+'Dated']:on};
  const dateBack={...edit.params.dateBack};
  if(on && !dateBack.active){
    dateBack.active=true;
    dateBack.placement='frame';
    if(dateBack.face==='perfs'||(dateBack.face==='data'&&!edit.params.filmEdge.active))dateBack.face='lcd';
    if(side==='first')q.secondDated=false;else q.firstDated=false;
  }
  if(q.firstDated===false&&q.secondDated===false)dateBack.active=false;
  return {...edit,decode:{...edit.decode,exposurePair:q},params:{...edit.params,dateBack}};
}
