import {decodeSidecar,encodeSidecar,type Sidecar} from '@shared/sidecar';
import {platform} from '../platform';
import {createComposition,library,rememberPhotoMetadata} from '../platform/library';
import {selectRoll} from '../platform/browser';
import {host} from '../host/client';
import {centered,orientPlacement,type ExposurePair} from '../native/options';
import {initialCameraCrop} from '../native/cameraCrop';
import {FILM_EDGE_DEFAULT,FILM_FRAME_CUSTOM} from '@shared/params';
import {GEOMETRY_DEFAULT,outputSize,type Size} from '@shared/geometry';
import {heldToFilm} from '@shared/stocks';
import {pictureGeometry,sourceDecode,startingMeter} from './pieceEdit';
import {tz} from '../i18n';
import {newFrameSidecar,openPaths,sessionStore} from '../state/session';

export async function sourceEdit(path:string) {
  const live=sessionStore.getState();
  if(live.selection===path)return live.sidecar;
  const value=await platform().sidecarLoad(path);
  return initialCameraCrop(path,value?decodeSidecar(value):newFrameSidecar(path));
}

export async function sourceSize(path:string,edit:Sidecar) {
  const probe=await host().probe(path);
  if(edit.params.filmEdge.active)await rememberPhotoMetadata(path,{...probe.metadata,width:probe.width,height:probe.height});
  return probe;
}

export function pairedEdit(first:Sidecar,other:Sidecar,second:string,mode:'pair'|'double',turned:boolean,firstPath?:string,
  sizes?:[Size,Size],beginsWithFirst=false):Sidecar {
  const firstMeter=startingMeter(first,mode),secondMeter=startingMeter(other,mode);
  const geometry=pictureGeometry(first,sizes?.[0]),secondCut=pictureGeometry(other,sizes?.[1]);
  const exposurePair:ExposurePair={mode,first:firstPath,second,turned,secondDecode:sourceDecode(other),firstMeter,secondMeter,
    origin:beginsWithFirst && mode==='double'?firstPath:undefined,secondCut,
    ...(mode==='double'?{doubleVersion:2,firstEV:-1,secondEV:-1}:{})};
  // DoubleKeeping.makeDouble flips only the top exposure when creating a double of one frame.
  if(mode==='double' && firstPath===second)exposurePair.secondPlacement={...centered,flipped:true};
  const params={...heldToFilm(first.params),autoExposure:!!(firstMeter||secondMeter),exposureCompensationEV:0,
    filmEdge:{...first.params.filmEdge,framing:null},pairPrint:undefined};
  if(mode==='pair'){
    const keep=beginsWithFirst && params.filmEdge.active && params.filmEdge.format==='135_half';
    Object.assign(params,{filmFrame:FILM_FRAME_CUSTOM.id,filmSide:'long',sideLengthMM:24,filmFormatMM:37,
      filmEdge:{...(keep?params.filmEdge:FILM_EDGE_DEFAULT),format:'135_half',turn:0,framing:null}});
    if(sizes){
      exposurePair.firstPlacement=orientPlacement(centered,outputSize(geometry,sizes[0]),turned);
      exposurePair.secondPlacement=orientPlacement(centered,outputSize(secondCut,sizes[1]),turned);
    }
  }
  return {...first,geometry,decode:{...sourceDecode(first),exposurePair},params,printCrop:GEOMETRY_DEFAULT,
    solvedEV:null,state:'unprocessed',watermarks:undefined,repairs:undefined,filmOff:undefined};
}

export async function openComposition(first:string,second:string,mode:'pair'|'double',beginsWithFirst=false) {
  if(mode==='pair' && first===second)throw Error(tz('Choose two single photographs.','请选择两张独立照片。'));
  const firstEdit=sourceEdit(first);
  const [a,b]=await Promise.all([firstEdit,first===second?firstEdit:sourceEdit(second)]);
  if(a.decode.exposurePair || b.decode.exposurePair)throw Error(tz('Choose two single photographs.','请选择两张独立照片。'));
  const picture=await sourceSize(first,a);
  const other=first===second?picture:await sourceSize(second,b);
  const framed=outputSize(pictureGeometry(a,picture),picture);
  const edit=pairedEdit(a,b,second,mode,framed.width>framed.height,first,[picture,other],beginsWithFirst);
  const row=await createComposition(first,second,mode,crypto.randomUUID(),encodeSidecar(edit));
  const all=await library();selectRoll(all.map(v=>v.path));await openPaths([row.path]);return row;
}
