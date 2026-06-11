import {jsonEqual} from '@shared/params';
import type {Geometry,Size} from '@shared/geometry';
import type {DecodeSettings,Sidecar} from '@shared/sidecar';
import {pictureGeometry,secondDecode,sourceDecode} from './pieceEdit';

type Source={edit:Sidecar;size?:Size};
export type SourceChange={decode?:DecodeSettings;cut?:Geometry};

export function mirrorSources(edit:Sidecar,firstPath:string,a?:Source,b?:Source):Sidecar {
  const p=edit.decode.exposurePair;
  if(!p)return edit;
  const q={...p,first:firstPath};
  if(b && !b.edit.decode.exposurePair){
    q.secondDecode=sourceDecode(b.edit);
    q.secondCut=pictureGeometry(b.edit,b.size);
  }
  const first=a && !a.edit.decode.exposurePair?a:undefined;
  return {...edit,geometry:first?pictureGeometry(first.edit,first.size):edit.geometry,
    decode:{...(first?sourceDecode(first.edit):edit.decode),exposurePair:q}};
}

// Capture the photograph at the time of the gesture. A later swap, replacement
// or save of a different composition must never redirect a pending change.
export function collectSourceChanges(before:Sidecar,after:Sidecar,pending:Map<string,SourceChange>):Sidecar {
  const a=before.decode.exposurePair,b=after.decode.exposurePair;
  if(!a || !b || !b.first || a.first!==b.first || a.second!==b.second || a.empty!==b.empty)return after;
  const first=sourceDecode(after),second=secondDecode(b);
  const d1=!jsonEqual(sourceDecode(before),first),d2=!jsonEqual(secondDecode(a),second);
  const c1=!jsonEqual(before.geometry,after.geometry),c2=!jsonEqual(a.secondCut,b.secondCut);
  if(!d1&&!d2&&!c1&&!c2)return after;
  function add(path:string,decode?:DecodeSettings,cut?:Geometry){
    if((!decode&&!cut)||!path.startsWith('/imports/')||path.includes('/compositions/'))return;
    pending.set(path,{...pending.get(path),...(decode?{decode}:{}),...(cut?{cut}:{})});
  }
  if(b.first===b.second){
    const decode=d2?second:first,cut=c2&&b.secondCut?b.secondCut:after.geometry;
    add(b.first,d1||d2?decode:undefined,c1||c2?cut:undefined);
    return {...after,geometry:cut,decode:{...decode,exposurePair:{...b,secondCut:cut,secondDecode:decode,
      secondTemperature:undefined,secondTint:undefined}}};
  }
  add(b.first,d1?first:undefined,c1?after.geometry:undefined);
  add(b.second,d2?second:undefined,c2?b.secondCut:undefined);
  return after;
}

export function applySourceChange(photo:Sidecar,change:SourceChange):Sidecar {
  if(photo.decode.exposurePair)return photo;
  const edge=photo.params.filmEdge,cut=change.cut;
  const framed=cut && !photo.filmOff && edge.active;
  const params=framed?{...photo.params,filmEdge:{...edge,framing:cut}}:photo.params;
  const geometry=framed?{...photo.geometry,quarterTurns:cut.quarterTurns,angle:cut.angle,
    vertical:cut.vertical,horizontal:cut.horizontal}:cut??photo.geometry;
  const decode=change.decode??photo.decode;
  if(jsonEqual(decode,photo.decode)&&jsonEqual(geometry,photo.geometry)&&jsonEqual(params,photo.params))return photo;
  return {...photo,decode,params,geometry,state:'stale',solvedEV:null};
}
