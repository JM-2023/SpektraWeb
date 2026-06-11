import {describe,expect,it} from 'vitest';
import {GEOMETRY_DEFAULT} from '@shared/geometry';
import {newSidecar} from '@shared/sidecar';
import {sessionStore} from '../state/session';
import {markFrame, type WatermarkPlacement} from './watermarks';
import {currentWatermarkCanvases,fullToMarkStage,markFrameOnFull,markStageToFull,placeMarkCenter,switchMarkStage,watermarkCanvases,watermarkGate} from './watermarkGeometry';

const mark:WatermarkPlacement={id:'layer',mark:'logo',stage:'base',anchor:'br',dx:.25,dy:.25,size:.3,opacity:.7,rotation:.12};
const finished={width:1000,height:600};
const crop={...GEOMETRY_DEFAULT,crop:{x:.25,y:.25,width:.5,height:.5},quarterTurns:1};
function near(point:{x:number;y:number},x:number,y:number) {
  expect(point.x).toBeCloseTo(x,8);expect(point.y).toBeCloseTo(y,8);
}

describe('watermark canvas geometry',()=>{
  it('uses the photograph after the source crop as the base, before the finished crop', async()=>{
    const sidecar=newSidecar();
    sidecar.geometry={...GEOMETRY_DEFAULT,crop:{x:.1,y:.2,width:.7,height:.5},quarterTurns:1};
    sidecar.printCrop={...GEOMETRY_DEFAULT,crop:{x:0,y:0,width:.5,height:1}};
    const state={...sessionStore.getState(),sidecar,nativeSize:finished};
    const c=await currentWatermarkCanvases(state);
    expect(c?.base).toEqual({width:300,height:700});
    expect(c?.full).toEqual({width:150,height:700});
  });
  it('preserves the visible centre, width and heading through a cropped quarter-turn',()=>{
    const c=watermarkCanvases(finished,crop);
    const p=placeMarkCenter(mark,{x:600,y:325},c.base);
    near(markStageToFull(c,'base',{x:600,y:325}),125,350);
    near(fullToMarkStage(c,'base',{x:125,y:350}),600,325);
    const onPrint=switchMarkStage(p,'full',c,2), frame=markFrame(onPrint,c.full.width,c.full.height,2);
    near(frame,125,350);expect(frame.width).toBeCloseTo(180);
    expect(onPrint.anchor).toBe('bl');expect(onPrint.rotation).toBeCloseTo(.12+Math.PI/2);
    const back=switchMarkStage(onPrint,'base',c,2);
    near(markFrame(back,1000,600,2),600,325);expect(back.rotation).toBeCloseTo(.12);
  });
  it('places a gate in its measured film box after all four film directions, including a small scanner tilt',()=>{
    const angle=.04, cos=Math.cos(angle),sin=Math.sin(angle), width=100,height=60;
    const corners=[[-30,-20],[30,-20],[30,20],[-30,20]].flatMap(([x,y])=>[(50+x!*cos-y!*sin)/width,(30+x!*sin+y!*cos)/height]);
    for (const turn of [0,1,2,3]) {
      const hit=watermarkGate({valid:true,canvas_w:width,canvas_h:height,gates:[corners]},turn)!;
      expect(hit.gate.tilt).toBeCloseTo(angle);expect(hit.gate.size.width).toBeCloseTo(turn%2 ? 40 : 60);
      const c=watermarkCanvases(hit.finished,GEOMETRY_DEFAULT,hit.gate);
      const p=placeMarkCenter(mark,{x:c.base.width/2,y:c.base.height/2},c.base);
      const frame=markFrameOnFull(c,p,2);
      near(frame,hit.finished.width/2,hit.finished.height/2);
      expect(frame.rotation).toBeCloseTo(mark.rotation+angle);
      const test={x:4,y:7};near(fullToMarkStage(c,'base',markStageToFull(c,'base',test)),4,7);
    }
  });
  it('clamps the centre against a smaller canvas and keeps the numbers when the film is off',()=>{
    const c=watermarkCanvases(finished,GEOMETRY_DEFAULT,{size:{width:60,height:40},center:{x:50,y:30},tilt:0});
    const p=placeMarkCenter({...mark,stage:'full'},{x:900,y:500},finished);
    const base=switchMarkStage(p,'base',c,2);
    near(markFrame(base,60,40,2),60,40);
    expect(base.anchor).toBe('br');expect(switchMarkStage(p,'base',null,2)).toEqual({...p,stage:'base'});
  });
  it('carries a pointer through arbitrary straighten and flipped print coordinates',()=>{
    const c=watermarkCanvases(finished,{...crop,angle:12,flipH:true,flipV:true});
    const src={x:475.5,y:302.25},screen=markStageToFull(c,'base',src);
    near(fullToMarkStage(c,'base',screen),src.x,src.y);
    expect(markStageToFull(c,'full',screen)).toEqual(screen);
  });
});
