import {describe,expect,it} from 'vitest';
import {newSidecar} from '@shared/sidecar';
import {ALL_FEATURES} from '@shared/params';
import schema from '../../tests/fixtures/schema-fields.json';
import {frameDecode,frameWire} from './frame';
import {decodeSidecar,encodeSidecar} from '@shared/sidecar';
import {heldPairReadings,macPairReading,rememberPairReadings} from './pairMeter';

describe('native frame routing',()=>{
  it('swaps the scene controls and the printed date onto the physical second half',()=>{
    const edit=newSidecar();
    edit.decode.exposurePair={mode:'pair',first:'/imports/a.tif',second:'/imports/b.tif',swap:true,secondDated:false};
    edit.params={...edit.params,placementIsRight:false,
      sceneLatitude:{...edit.params.sceneLatitude,highlightRoom:1.25},
      sceneLatitudeOther:{...edit.params.sceneLatitudeOther,highlightRoom:2.75},
      dateBack:{...edit.params.dateBack,active:true,customText:'DATE'}};
    expect(frameWire(edit,ALL_FEATURES)).toMatchObject({date_imprint_active:true,date_imprint_text:'',date_imprint_text_b:'DATE',
      scene_latitude_highlight_room:2.75,scene_latitude_b_highlight_room:1.25});
  });
  it('keeps the second date alone when the first date is switched off',()=>{
    const edit=newSidecar();
    edit.decode.exposurePair={mode:'pair',first:'/imports/a.tif',second:'/imports/b.tif',firstDated:false};
    edit.params={...edit.params,dateBack:{...edit.params.dateBack,active:true,customText:'DATE'}};
    expect(frameWire(edit,ALL_FEATURES)).toMatchObject({date_imprint_active:true,date_imprint_text:'',date_imprint_text_b:'DATE'});
  });
  it('holds double exposure readings through placement, saves eight per picture and rejects old decode replies',()=>{
    let frame=newSidecar();
    frame.params={...frame.params,autoExposure:true};
    frame.decode={...frame.decode,exposurePair:{mode:'double',doubleVersion:2,second:'/imports/b.tif',firstMeter:'balanced',secondMeter:'average'}};
    const original=frame, initial={first_reading_ev:1.125,second_reading_ev:-.75};
    frame=rememberPairReadings(frame,frame,initial);
    frame.decode.exposurePair!.firstPlacement={x:1,y:0,scale:3,quarterTurns:1,flipped:true};
    expect(frameDecode(frame,false)).toMatchObject({double:initial});
    const temp=frame.decode.temperature;
    for(let i=1;i<=7;++i){
      frame={...frame,decode:{...frame.decode,temperature:temp+i}};
      expect(heldPairReadings(frame)).toEqual({second_reading_ev:-.75});
      expect(rememberPairReadings(original,frame,{first_reading_ev:0})).toBe(frame);
      frame=rememberPairReadings(frame,frame,{first_reading_ev:i});
    }
    frame=decodeSidecar(encodeSidecar(frame));
    frame.decode.temperature=temp;
    expect(heldPairReadings(frame)).toEqual(initial);
    frame.decode.temperature=temp+8;
    frame=rememberPairReadings(frame,frame,{first_reading_ev:0});
    expect(heldPairReadings(frame)).toEqual({...initial,first_reading_ev:0});
    frame.decode.temperature=temp;
    expect(heldPairReadings(frame)).toEqual({second_reading_ev:-.75});
    frame.params.autoExposure=false;
    expect(heldPairReadings(frame)).toEqual({});
    const slot={frame:'ab12',meterReadings:{'AB12|As Shot|5500.0|0.0|false|balanced|0.0,0.0,1.0,1.0,0':1.125}};
    expect(macPairReading(slot,original,'first','balanced')?.ev).toBe(1.125);
    expect(macPairReading({...slot,frame:'xx'},original,'first','balanced')).toBeUndefined();
  });
  it('retains the initial gate reading across placement and rejects stale source settings',()=>{
    const frame=newSidecar();
    frame.params={...frame.params,autoExposure:true};
    frame.decode={...frame.decode,exposurePair:{mode:'pair',second:'/imports/b.tif',firstMeter:'balanced',secondMeter:'average'}};
    const measured=rememberPairReadings(frame,frame,{first_reading_ev:1.125,second_reading_ev:-.75});
    const moved=decodeSidecar(encodeSidecar(measured));
    moved.decode.exposurePair!.firstPlacement={x:-1,y:.7,scale:2,quarterTurns:3};
    expect(frameDecode(moved,false)).toMatchObject({pair:{first_reading_ev:1.125,second_reading_ev:-.75}});
    moved.decode.exposurePair!.firstMeter='center';
    expect(heldPairReadings(moved)).toEqual({second_reading_ev:-.75});
    expect(rememberPairReadings(frame,moved,{first_reading_ev:2})).toBe(moved);
    const hole={path:'/tmp/a.tif',meteredEV:1.125,meteredFor:'/tmp/a.tif|As Shot|5500.0|0.0|false|balanced|0.0,0.0,1.0,1.0,0'};
    expect(macPairReading(hole,frame,'first','balanced')?.ev).toBe(1.125);
    expect(macPairReading(hole,frame,'first','average')).toBeUndefined();
  });
  it('pins frame, optics and HDR routing against the deployed field definitions',()=>{
    const e=newSidecar(true);
    e.params={...e.params,nativeOptions:{diffusion_filter_active:true,diffusion_filter_family:'glimmerglass',diffusion_filter_strength:.25,overscan_mode:'filed'}};
    const defs=new Map(schema.map(f=>[f.name,f]));
    for(const format of ['135','135_sprocket','8_super','16_super','35_4perf','65_5perf','65_15perf']){
      e.params={...e.params,filmEdge:{...e.params.filmEdge,format,active:true,view:'filed'}};
      const w=frameWire(e,ALL_FEATURES);
      expect(w.overscan_mode).toBe(format==='135'?'filed':'strip');
      for(const [key,v] of Object.entries(w)){
        // product_defaults is an open request flag consumed before the parameter schema.
        if(key==='product_defaults'){expect(v).toBe(true);continue;}
        const f=defs.get(key);
        expect(f,key).toBeDefined();
        expect(typeof v,key).toBe(f?.type==='bool'?'boolean':f?.type==='str'?'string':'number');
        if(typeof v==='number' && f?.range){expect(v,key).toBeGreaterThanOrEqual(f.range[0]!);expect(v,key).toBeLessThanOrEqual(f.range[1]!);}
      }
    }
    expect(defs.get('film_bypass')).toMatchObject({type:'bool',layer:'shoot',default:false});
  });
  it('prints old gap placement and splits perforation metadata by field',()=>{
    const e=newSidecar();
    e.params={...e.params,filmEdge:{...e.params.filmEdge,active:true},dateBack:{...e.params.dateBack,active:true,placement:'between',face:'perfs',brightness:2}};
    const w=frameWire(e,ALL_FEATURES,undefined,false,{metadata:{shutter_s:1/125,aperture:5.6,metering_mode:2,exposure_program:4,exposure_bias_ev:0}});
    expect(w).toMatchObject({date_imprint_placement:'rebate',date_imprint_data_placement:'perfs',date_imprint_text:'Tv|{meter:center}|125|F5.6|±0.0',date_imprint_ev:6.5});
    e.params={...e.params,filmEdge:{...e.params.filmEdge,format:'120_6x6'}};
    expect(frameWire(e,ALL_FEATURES).date_imprint_active).toBe(false);
  });
  it('inserts the shot corrections into the gate before the engine develops it',()=>{
    const e=newSidecar();
    e.geometry={...e.geometry,flipH:true,angle:2,vertical:4};
    e.params={...e.params,filmEdge:{...e.params.filmEdge,active:true,format:'120_645',turn:1}};
    expect(frameDecode(e,false)).toMatchObject({perspective:{vertical:4},cut:{gate_ratio:56/41.5,photo:{flipH:true,angle:2}}});
    expect(frameWire(e,ALL_FEATURES)).toMatchObject({geometry_flip_h:false,geometry_rotation_deg:0});
  });
  it('keeps old doubles and independent RAW settings for a new double',()=>{
    const e=newSidecar();
    e.decode.exposurePair={mode:'double',second:'/imports/b.dng',balance:.2};
    expect(frameDecode(e,false)).toEqual({double:{second:'/imports/b.dng',balance:.2}});
    e.decode.exposurePair={...e.decode.exposurePair,doubleVersion:2,secondDecode:newSidecar(true).decode};
    expect(frameDecode(e,false)).toMatchObject({double:{first_ev:-1,second_ev:-1,second_decode:{raw_exposure_treatment:'source-reference.2',lens_correction:true}}});
    e.params={...e.params,filmEdge:{...e.params.filmEdge,active:true,format:'135',turn:3}};
    expect(frameDecode(e,false)).toMatchObject({cut:{gate_ratio:24.3/36.25,host_turns:2}});
    delete e.decode.exposurePair.doubleVersion;
    expect(frameDecode(e,false)).toMatchObject({cut:{aspect:36.25/24.3}});
  });
});
