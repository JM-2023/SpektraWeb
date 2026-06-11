import {describe,expect,it} from 'vitest';
import {newSidecar} from '@shared/sidecar';
import {ALL_FEATURES} from '@shared/params';
import {GEOMETRY_DEFAULT,sourcePoint} from '@shared/geometry';
import {ADJUSTMENTS_DEFAULT,SRGB_MID_GREY} from '@shared/adjustments';
import {drawnAdjustments} from './drawnAdjustments';
import {frameWire} from './frame';
import {finishedSampler,gateFraming} from './finishedMapping';
import {filePixels} from '../export/pixels';
import type {FinishedPlanes} from './localLayers';

describe('rendered output parity',()=>{
  it('preserves extended P3 for a file transform and still packs a bounded SDR preview',()=>{
    const size={width:2,height:1},input=new Uint16Array([65000,6000,2200,65535,1700,63000,33050,65535]);
    const grade={...ADJUSTMENTS_DEFAULT,blackPoint:20,whitePoint:10};
    const result=filePixels(input,size,GEOMETRY_DEFAULT,grade,size,SRGB_MID_GREY,undefined,undefined,'rgbf32');
    const expected=[65000,6000,2200,1700,63000,33050].map(code=>Math.fround((code/65535-.2)/.7));
    expect(Array.from(result)).toEqual(expected);
    expect(Array.from(filePixels(input,size,GEOMETRY_DEFAULT,grade,size,SRGB_MID_GREY)))
      .toEqual([65535,0,0,65535,0,65535,28490,65535]);
  });
  it('holds a saved LUT on HDR film including its SDR rendition, and restores it on SDR or digital',()=>{
    const lut={id:'look',name:'Look',on:true,intensity:65};
    const a={...ADJUSTMENTS_DEFAULT,lut,exposure:.4},edit=newSidecar();
    expect(drawnAdjustments(a,{...edit,hdr:true},false)).toEqual({...ADJUSTMENTS_DEFAULT,exposure:.4});
    expect(drawnAdjustments(a,{...edit,hdr:undefined},true).lut).toBeUndefined();
    expect(drawnAdjustments(a,{...edit,hdr:false},true)).toBe(a);
    expect(drawnAdjustments(a,{...edit,filmOff:{filmEdgeActive:false,dateBackActive:false},hdr:true})).toBe(a);
    expect(a.lut).toBe(lut);
  });
  it('requests two native gates only when a strip or a supported date calls for them',()=>{
    const e=newSidecar();
    e.params.filmEdge={...e.params.filmEdge,format:'120_645',perforation:'ks65'};
    e.decode.exposurePair={mode:'pair',second:'/imports/other.dng',spacing:2};
    expect(frameWire(e,ALL_FEATURES)).toMatchObject({overscan_pair:false,overscan_active:false,film_format_mm:38});
    e.params.dateBack={...e.params.dateBack,active:true,customText:'02 14'};
    expect(frameWire(e,ALL_FEATURES)).toMatchObject({overscan_pair:true,date_imprint_active:true,date_imprint_text:'02 14'});
    e.params.filmEdge.active=true;
    expect(frameWire(e,ALL_FEATURES)).toMatchObject({overscan_pair:true,overscan_format:'135_half',overscan_perforation:'none',film_format_mm:37});
    e.decode.exposurePair=undefined;
    expect(frameWire(e,ALL_FEATURES).overscan_pair).toBe(false);
  });
  it('maps a kept photo gate in original source pixels and excludes the tilted film border',()=>{
    const e=newSidecar(),source={width:240,height:120};
    e.params.filmEdge={...e.params.filmEdge,format:'120_6x6',active:true};
    const geometry=gateFraming(e,source);
    expect(geometry.crop).toEqual({x:.25,y:0,width:.5,height:1});
    const gate={size:{width:40,height:40},canvas:{width:100,height:60},center:{x:51,y:30},tilt:.12};
    const sample=finishedSampler({geometry,source,gate,layers:[]});
    const x=20,y=0;
    const point=sample({x:(51+x*Math.cos(.12)-y*Math.sin(.12))/100,y:(30+x*Math.sin(.12)+y*Math.cos(.12))/60})!;
    expect(point.x).toBeCloseTo(.75);
    expect(sample({x:0,y:0})).toBeUndefined();
  });
  it('maps keystone before the source mask and leaves the film margin pixel exact',()=>{
    const source={width:120,height:80};
    const geometry={...GEOMETRY_DEFAULT,vertical:23,horizontal:-12};
    const gate={size:{width:80,height:60},canvas:{width:120,height:80},center:{x:60,y:40},tilt:.08};
    const sample=finishedSampler({geometry,source,gate,layers:[]});
    const center=sample({x:.5,y:.5})!;
    expect(center.x).toBeCloseTo(.5,9);expect(center.y).toBeCloseTo(.5,9);
    const alone=finishedSampler({geometry,source,layers:[]});
    const edge=alone({x:.05,y:.1})!;
    expect(Math.abs(edge.x-sourcePoint(geometry,{x:.05,y:.1},source).x)).toBeGreaterThan(.05);
    const plane:FinishedPlanes={geometry,source,gate,size:source,planes:[new Uint16Array(120*80).fill(65535)],
      layers:[{id:'test',stage:'finished',parts:[],finished:{exposure:1}}]};
    const input=new Uint16Array(120*80*4).fill(21000),adjust={...ADJUSTMENTS_DEFAULT,enabled:true};
    const baseline=filePixels(input,source,GEOMETRY_DEFAULT,adjust,source,SRGB_MID_GREY);
    const local=filePixels(input,source,GEOMETRY_DEFAULT,adjust,source,SRGB_MID_GREY,undefined,plane);
    expect(local[0]).toBe(baseline[0]);
    expect(local[4*(40*120+60)]).toBeGreaterThan(baseline[4*(40*120+60)]!);
  });
});
