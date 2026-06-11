import {GEOMETRY_DEFAULT,type Size} from '@shared/geometry';
import type {Sidecar} from '@shared/sidecar';
import {host} from '../host/client';
import {hostFilmTurns} from './film';
import {gateFraming} from './finishedMapping';
import {finishedContext} from './localLayers';
import {watermarkGate} from './watermarkGeometry';

export async function resolveFinishedContext(edit:Sidecar,source:Size|null|undefined,session:string|null,path:string|null,uncut=false){
  const ctx=finishedContext(edit,source);
  if (!ctx) return;
  const edge=edit.params.filmEdge;
  if (!edit.filmOff && edge.active && !edit.decode.exposurePair && session && path) {
    const [probe,response]=await Promise.all([host().probe(path),host().transport.request('overscan_geometry',{session})]);
    const layout=watermarkGate(response.result,hostFilmTurns(edge.format,edge.turn));
    if (!layout) throw Error('The film gate could not be measured.');
    ctx.source={width:probe.width,height:probe.height};
    ctx.gate={...layout.gate,canvas:layout.finished};
    ctx.geometry=gateFraming(edit,ctx.source);
  } else if (uncut) {
    ctx.geometry={...GEOMETRY_DEFAULT,vertical:edit.geometry.vertical,horizontal:edit.geometry.horizontal};
  }
  return ctx;
}

