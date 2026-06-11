import {expect,it} from 'vitest';
import {decodeSidecar,encodeSidecar,newSidecar} from '@shared/sidecar';
import {moveMaskStage,stageCount} from '@shared/sidecarLayers';
import {repairHit,scratchPoints} from './repairs';
import {packedStroke} from './localLayers';
import {applyClip} from '@shared/clipboard';
import {offeredFilmFrames} from '@shared/params';
import type {Stock} from '@shared/stocks';
import {makeCombination} from '../library/presets';
import {hueAngle,puck,wheelPart,wheelPoint,wheelValue} from '../panels/wheelGeometry';
import {imprintWire,selectFilmGate,stockOffersGate,tapDateFace} from './film';
import layers from '../../tests/fixtures/mac-scene-layers.json';

it('preserves the mask plane and its source identifiers through both stage changes and storage',()=>{
  const edit=decodeSidecar({layers});
  const id=layers.items[1]!.id;
  const before=edit.params.sceneMasks!.find(layer=>layer.id===id)!;
  expect(before.kind).toBe('radial');
  const finish=moveMaskStage(edit,id,'finished',1.5);
  const saved=encodeSidecar(finish).layers as typeof layers;
  const result=saved.items.filter(layer=>layer.id===id);
  expect(result).toHaveLength(1);
  expect(result[0]).toMatchObject({parts:layers.items[1]!.parts,madeOn:layers.items[1]!.madeOn,stage:'finished',finished:{}});
  expect(result[0]).not.toHaveProperty('scene');
  const next=decodeSidecar({...encodeSidecar(finish)});
  const full={...next,localLayers:[...next.localLayers!,...Array.from({length:8},(_,i)=>({id:String(i),parts:[],stage:'scene' as const}))]};
  expect(moveMaskStage(full,id,'scene')).toBe(full);
  const back=moveMaskStage(next,id,'scene');
  expect(stageCount(back,'scene')).toBe(stageCount(edit,'scene'));
  expect(decodeSidecar(encodeSidecar(back)).localLayers?.find(l=>l.id===id)).toMatchObject({stage:'scene',scene:{},parts:layers.items[1]!.parts});
});

it('uses the Mac wheel ring, square strength, centre rest, handles and relative fine drag',()=>{
  const z={hue:225,saturation:0,luminance:-.3};
  const green=wheelValue(z,'disc',{x:0,y:40},100);
  expect(green).toEqual({hue:120,saturation:.16,luminance:-.3});
  expect(hueAngle(120)).toBe(90);
  expect(puck(green).y).toBe(.4);
  expect(wheelValue(green,'disc',{x:1,y:1},100)).toEqual({...green,saturation:0});
  expect(wheelPart({x:0,y:54},green,54,70)).toBe('hue');
  expect(wheelPart({x:-70,y:0},green,54,70)).toBe('strength');
  expect(wheelPart({x:70,y:0},green,54,70)).toBe('lightness');
  expect(wheelValue(green,'disc',{x:0,y:80},100,{point:{x:0,y:40},zone:green,fine:true}).saturation).toBe(.25);
  expect(wheelValue(green,'strength',wheelPoint(180,70),54).saturation).toBe(.25);
  expect(wheelValue(green,'lightness',wheelPoint(-25,70),54).luminance).toBe(-.5);
  expect(wheelValue({...green,hue:359},'hue',wheelPoint(2,54),54,{point:wheelPoint(359,54),zone:{...green,hue:359},fine:false}).hue).toBe(2.7);
});

it('changes the printable date face with the gate and preserves the independent data line',()=>{
  const base=newSidecar().params;
  const p={...base,filmEdge:{...base.filmEdge,active:true},dateBack:{...base.dateBack,active:true,face:'lcd'}};
  const next=selectFilmGate(p,'120_645',1.5);
  expect(next.dateBack.face).toBe('data');
  expect(imprintWire(next,{metadata:{aperture:4}})).toMatchObject({date_imprint_active:true,date_imprint_text:'F4'});
  const date=tapDateFace(next.dateBack,'dots');
  expect(date).toMatchObject({face:'dots',withData:true});
  expect(tapDateFace(date,'dots')).toMatchObject({face:'data',withData:false});
  expect(tapDateFace(date,'perfs')).toMatchObject({face:'perfs',withData:false});
  const film=(id:string,use='still')=>({id,use}) as Stock;
  expect(stockOffersGate(film('fujifilm_c200'),'120_645')).toBe(false);
  expect(stockOffersGate(film('fujifilm_c200'),'65_15perf')).toBe(true);
  expect(stockOffersGate(film('kodak_vision3_250d','cine'),'120_645')).toBe(true);
  expect(stockOffersGate(film('verita_200d','cine'),'120_645')).toBe(false);
  expect(offeredFilmFrames('fujifilm_c200','65mm 120').some(f=>f.id==='65mm 120')).toBe(true);
});

it('writes combinations with only selected transferable fields and applies them to another frame',()=>{
  const edit=decodeSidecar({layers,frameSeed:321,decode:{lensCorrection:true},filmEdge:{cameraSeed:33},
    params:{yFilterShift:11},adjustments:{exposure:1.5,saturation:.3}});
  const clip=makeCombination(edit,['light','enlarger','filmEdgeAndDateBack','repair','lensCorrection','lut'],1.5);
  expect(clip.groups).toEqual(['filmEdgeAndDateBack','enlarger','light']);
  expect(clip.settings.params.sceneMasks).toBeUndefined();
  expect(clip.settings.decode.lensCorrection).toBe(false);
  expect(clip.settings.params.filmEdge.cameraSeed).toBe(0);
  expect(clip.settings.params.filmEdge.frameSeed).toBe(newSidecar().params.filmEdge.frameSeed);
  const target=decodeSidecar({frameSeed:99,filmEdge:{cameraSeed:8},adjustments:{saturation:.8}});
  const applied=applyClip(clip,target,2);
  expect(applied.adjustments).toMatchObject({exposure:1.5,saturation:.8});
  expect(applied.params).toMatchObject({yFilterShift:11,filmEdge:{cameraSeed:8,frameSeed:99}});
});

it('selects existing dust and scratches with a four-pixel margin and samples at most 64 hand points',()=>{
  const trail=Array.from({length:172},(_,i)=>({x:i/171,y:.5}));
  const short=scratchPoints(trail);
  expect(short).toHaveLength(64);expect(short[0]).toBe(trail[0]);expect(short.at(-1)).toBe(trail.at(-1));
  const layer={id:'s',name:'Repair',spots:[{id:'dust',centre:{x:.5,y:.5},radius:.004}],lines:[{id:'scratch',radius:.0015,points:packedStroke(short)}]};
  expect(repairHit(layer,{x:.506,y:.5},1000,800)).toBe('dust');
  expect(repairHit(layer,{x:.25,y:.506},1000,800)).toBe('scratch');
  expect(repairHit(layer,{x:.25,y:.512},1000,800)).toBeUndefined();
});
