import {coverage,duplicateName,maskView} from './maskDisplay';
import {maskPlane} from './sceneMasks';
import {describe,it,expect} from 'vitest';
import reference from '../../tests/fixtures/mac-compound-plane.b64?raw';
import fixture from '../../tests/fixtures/mac-compound-layer.json';
import {bakeLocal,finishedContext,prepareFinished,type LocalLayer} from './localLayers';
import {gaussian} from './gaussian';
import {decodeSidecar,encodeSidecar,appliesFilm,newSidecar} from '@shared/sidecar';
import {filmFormatMM,fullDelta,offeredFilmFrames} from '@shared/params';
import {filePixels} from '../export/pixels';
import {GEOMETRY_DEFAULT} from '@shared/geometry';
import {SRGB_MID_GREY} from '@shared/adjustments';

describe('desktop edit migration and physical frame sizes',()=>{
  it('keeps the same clamped Gaussian for a broad feather at the edge of the picture',()=>{
    const width=116,height=83,sigma=24,radius=72;
    const weights=Array.from({length:2*radius+1},(_,i)=>Math.exp(-.5*((i-radius)/sigma)**2));
    const total=weights.reduce((a,b)=>a+b);
    const input=Float32Array.from({length:width*height},(_,i)=>i%width<18 && Math.floor(i/width)<34 ? 1 : 0);
    gaussian(input,{width,height},sigma);
    for(let y=0;y<height;y+=3) for(let x=0;x<width;x+=3){
      const fx=weights.reduce((a,w,k)=>a+(x+k-radius<18 ? w : 0),0)/total;
      const fy=weights.reduce((a,w,k)=>a+(y+k-radius<34 ? w : 0),0)/total;
      expect(Math.abs(input[y*width+x]!-fx*fy)).toBeLessThan(1e-7);
    }
  });
  it('keeps independent RAW controls, both crop stages and the off/on state across a save',()=>{
    const e=decodeSidecar({decode:{whiteBalance:'Custom',tintAsShot:true,future:123},geometry:{quarterTurns:1},
      printCrop:{vertical:8,crop:{x:.25,y:0,width:.5,height:1}},filmEdge:{active:true},dateBack:{active:true,style:'data',alsoData:true,placement:'between'}});
    expect(e.printCrop.vertical).toBeUndefined();
    const off=decodeSidecar(encodeSidecar(appliesFilm(e,false)));
    expect(off.params.filmEdge.active).toBe(false);
    const on=appliesFilm(off,true);
    expect(on.params.dateBack).toMatchObject({active:true,face:'data',placement:'rebate',withData:true});
    expect(on.geometry.quarterTurns).toBe(1);
    expect(on.printCrop.crop.width).toBe(.5);
    expect(encodeSidecar(on)).not.toHaveProperty('filmOff');
    expect(encodeSidecar(on).decode).toMatchObject({tintAsShot:true,future:123});
    expect(newSidecar(true).decode).toMatchObject({lensCorrection:true,rawExposureTreatment:'source-reference.2'});
    expect(decodeSidecar({}).decode.rawExposureTreatment).toBeUndefined();
  });
  it('fits the picture inside fixed gates and passes the full large format range',()=>{
    expect(filmFormatMM('short',3.68,1,1,'8mm')).toBe(3.68);
    expect(filmFormatMM('short',96,1.5,1,'4x5')).toBe(120);
    expect(filmFormatMM('short',194,1.5,1,'8x10')).toBe(245);
    const p=newSidecar().params;
    expect(fullDelta({...p,filmFormatMM:245}).film_format_mm).toBe(245);
    expect(offeredFilmFrames('kodak_portra_400').map(f=>f.id)).not.toContain('65mm 120');
    expect(offeredFilmFrames('kodak_vision3_50d').map(f=>f.id)).toContain('65mm 120');
  });
});

describe('local adjustments',()=>{
  it('matches Swift Metal for a brushed, feathered mask with a subtracted radial part',async()=>{
    const edit=decodeSidecar({layers:fixture});
    expect(encodeSidecar(edit).layers).toEqual(fixture);
    const raw=Uint8Array.from(atob(reference.trim()),c=>c.charCodeAt(0));
    const expected=new DataView(raw.buffer);
    let i=0,worst=0;
    for(const size of [{width:24,height:16},{width:16,height:24}]){
      const plane=await bakeLocal(edit.localLayers![0]!,size,size.width/size.height);
      for(const v of plane)worst=Math.max(worst,Math.abs(v-expected.getUint16(i++*2,true)));
    }
    expect(i*2).toBe(raw.length);
    expect(worst).toBeLessThanOrEqual(2);
  });
  it('combines local offsets with the global exposure before applying a print crop',async()=>{
    const edit=decodeSidecar({layers:{version:1,items:[{id:'layer',stage:'finished',invert:true,parts:[],finished:{exposure:1}}]},
      adjustments:{exposure:.5},printCrop:{crop:{x:.5,y:0,width:.5,height:1}}});
    const size={width:8,height:4},out={width:4,height:4},src=new Uint16Array(8*4*4).fill(20000);
    const local=await prepareFinished(finishedContext(edit,size)!);
    const actual=filePixels(src,size,edit.printCrop,edit.adjustments,out,SRGB_MID_GREY,undefined,local);
    const expected=filePixels(src,size,GEOMETRY_DEFAULT,{...edit.adjustments,exposure:1.5},out,SRGB_MID_GREY);
    expect(actual).toEqual(expected);
  });
});

it('clamps simple and compound radial feathers and layer coverage at both limits',async()=>{
  expect(coverage({opacity:3})).toBe(1);expect(coverage({opacity:-1})).toBe(0);expect(coverage({on:false})).toBe(0);
  expect(duplicateName('Mask 4',['Mask 5','Mask 6'])).toBe('Mask 7');
  const size={width:16,height:16},a={x:.5,y:.5},b={x:.72,y:.7};
  for(const [feather,valid] of [[-2,0],[5,1]] as const) {
    const complex=(f:number):LocalLayer=>({id:'L',stage:'finished',parts:[{kind:'radial',id:'p',radial:{centre:a,rx:.22,ry:.2,angle:21,feather:f}}]});
    expect(await bakeLocal(complex(feather),size,1)).toEqual(await bakeLocal(complex(valid),size,1));
    const plane=(f:number)=>{const p=new Uint16Array(256);maskPlane({id:'L',kind:'radial',a,b,radialAspect:1,angle:21,feather:f,
      name:'Mask',enabled:true,opacity:1,invert:false,exposure:0,temperature:0,tint:0},size,p,1);return p;};
    expect(plane(feather)).toEqual(plane(valid));
  }
  const alone=new Uint8ClampedArray(12);maskView(new Uint16Array([0,32768,65535]),true,alone);
  expect([...alone]).toEqual([0,0,0,255,128,128,128,255,255,255,255,255]);
});
