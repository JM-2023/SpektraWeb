import {describe,expect,it} from 'vitest';
import {DEVELOP_PIXELS,DEFAULT_LAYOUT,finishedCut,imagePlan,largestEdges,localPrintUnit,measureText,planImage,scaledDecode,sheetPlan,typedMeasure} from './printLayout';
import {filePixels} from './pixels';
import {DEFAULT_RECIPES,stem} from './recipes';
import {ADJUSTMENTS_DEFAULT,SRGB_MID_GREY} from '@shared/adjustments';
import {GEOMETRY_DEFAULT,outputSize} from '@shared/geometry';
import {newSidecar} from '@shared/sidecar';
import {doubleFrameSize,doubleGateSize,filmDecodeEdge,inputForExport} from './exportPhoto';

describe('print recipes',()=>{
  it('starts each export size at the desktop setting and keeps explicit recipe values',()=>{
    const base=DEFAULT_RECIPES[0]!,source={width:6000,height:4000};
    expect(imagePlan({...base,sizeMode:'long'},source,1080).size).toEqual({width:2048,height:1365});
    expect(imagePlan({...base,sizeMode:'short'},source,1080).size).toEqual({width:1620,height:1080});
    expect(imagePlan({...base,sizeMode:'mp'},{width:8064,height:6048},1080).size).toEqual({width:4032,height:3024});
    expect(imagePlan({...base,sizeMode:'long',longEdge:3000},source,1080).size).toEqual({width:3000,height:2000});
  });
  it('bounds each typed edge against the largest finished picture on that side',()=>{
    expect(largestEdges([{width:4000,height:3000},{width:1550,height:5211}])).toEqual({long:5211,short:3000});
    expect(largestEdges([{width:9,height:5}])).toEqual({long:16,short:16});
    expect(largestEdges([])).toEqual({long:99999,short:99999});
  });
  it('preserves precise millimetres when units change, and reads comma decimals',()=>{
    expect(localPrintUnit('zh-CN')).toBe('cm');
    expect(localPrintUnit('en-US')).toBe('in');
    const width=210.037;
    for(const unit of ['in','cm','mm'] as const)
      expect(typedMeasure(measureText(width,unit,true),width,unit,1,10000,true)).toBe(width);
    expect(typedMeasure('25,4',width,'cm',1,10000,true)).toBe(254);
    expect(typedMeasure('invalid',width,'cm',1,10000,true)).toBe(width);
    expect(typedMeasure('',width,'cm',1,10000)).toBe(width);
  });
  it('frees an emptied print dimension, and refuses two empty measures',()=>{
    const width=typedMeasure('',254,'in',1,10000,true);
    const recipe={...DEFAULT_RECIPES[0]!,sizeMode:'print' as const,printWidthMM:width,printHeightMM:203.2,ppi:300};
    const source={width:6000,height:4000};
    expect(measureText(width,'in',true)).toBe('');
    expect(imagePlan(recipe,source,1080)).toEqual({size:{width:3600,height:2400},resolution:300});
    expect(()=>imagePlan({...recipe,printHeightMM:0},source,1080)).toThrow(/width or height/);
  });
  it('names variants independently of export order or collision policy',()=>{
    const recipe=DEFAULT_RECIPES[0]!;
    const frame={originalName:'IMG_0042',filmStock:'',printStock:'',date:new Date(2026,11,11)};
    expect(stem(recipe,{...frame,variantIndex:2})).toBe('IMG_0042-2');
    expect(stem(recipe,frame)).toBe('IMG_0042');
  });
  it('fits a physical print to either orientation and limits the resolution tag at native size',()=>{
    const recipe={...DEFAULT_RECIPES[0]!,sizeMode:'print' as const,printWidthMM:254,printHeightMM:203.2,ppi:300};
    expect(imagePlan(recipe,{width:4000,height:3000},1000)).toEqual({size:{width:3000,height:2250},resolution:300});
    expect(imagePlan(recipe,{width:600,height:800},1000)).toEqual({size:{width:600,height:800},resolution:80});
    expect(imagePlan({...recipe,printWidthMM:0,printHeightMM:254},{width:3000,height:4000},1000).size).toEqual({width:2250,height:3000});
  });
  it('uses the sensor’s nominal megapixels and a whole reduction where available',()=>{
    const recipe={...DEFAULT_RECIPES[0]!,sizeMode:'mp' as const,megapixels:12};
    for(const size of [{width:8064,height:6048},{width:4032,height:3024}])
      expect(imagePlan(recipe,size,1400).size).toEqual({width:4032,height:3024});
  });
  it('renders white paper and crops the picture inside asymmetric margins',()=>{
    const layout={...DEFAULT_LAYOUT,paper:'custom' as const,widthMM:25.4,heightMM:25.4,
      margins:{top:2.54,left:2.54,right:2.54,bottom:2.54},placement:'fill' as const};
    const plan=sheetPlan(layout,{width:4,height:2},100);
    expect(plan.size).toEqual({width:100,height:100});
    expect(plan.visible).toEqual({x:10,y:10,width:80,height:80});
    expect(plan.placed).toEqual({x:-30,y:10,width:160,height:80});
    expect(plan.effectivePPI).toBe(2);
    const pixels=filePixels(new Uint16Array(4*2*4),{width:4,height:2},GEOMETRY_DEFAULT,ADJUSTMENTS_DEFAULT,plan.size,SRGB_MID_GREY,plan);
    expect(pixels[0]).toBe(65535);expect(pixels[(10*100+10)*4]).toBe(0);
    expect(pixels[(89*100+89)*4]).toBe(0);expect(pixels[(90*100+90)*4]).toBe(65535);
  });
});

describe('the size sent to the export decode',()=>{
  const recipe=DEFAULT_RECIPES[0]!;
  it('sizes the source preview before both cuts and preserves its orientation',()=>{
    const source={width:8000,height:6000}, crop={...GEOMETRY_DEFAULT,crop:{x:0,y:0,width:.5,height:.5},quarterTurns:1};
    const full=outputSize(crop,source);
    expect(planImage({...recipe,sizeMode:'preview'},full,1920,source,full,150e6,s=>outputSize(crop,s))).toMatchObject({
      size:{width:720,height:960},decodeLongEdge:1920});
  });
  it('limits the decode even if the visible finished crop is small, while retaining nominal 120 MP',()=>{
    const source={width:20000,height:15000},small={width:4000,height:3000};
    const large=planImage({...recipe,sizeMode:'full'},small,1920,source);
    expect(large.capped).toBe(true);
    const decode=scaledDecode(source,large.decodeLongEdge!);
    expect(decode.width*decode.height).toBeLessThanOrEqual(DEVELOP_PIXELS);
    expect(large.size.width).toBeLessThan(4000);
    const nominal={width:13500,height:9000};
    expect(planImage({...recipe,sizeMode:'full'},nominal,1920)).toMatchObject({capped:false,size:nominal});
  });
  it('prices film rebate before the finished crop, and tags physical prints at their actual capped PPI',()=>{
    const source={width:10000,height:8000},canvas={width:17000,height:10000},cut={width:8500,height:5000};
    const p=planImage({...recipe,sizeMode:'print',printWidthMM:5000,printHeightMM:0,ppi:300},cut,1920,source,canvas);
    expect(p.capped).toBe(true);
    expect(p.resolution).toBe(Math.ceil(p.size.width*25.4/5000));
    expect(p.size.width).toBeLessThan(8500);
  });
  it('refits a saved aspect lock after the film shape changes and refuses paper over the Mac limit',()=>{
    const cut={...GEOMETRY_DEFAULT,aspect:'square' as const,crop:{x:.15,y:.15,width:.55,height:.55}};
    const size={width:3000,height:1500};
    const fitted=outputSize(finishedCut(cut,size),size);
    expect(Math.abs(fitted.width-fitted.height)).toBeLessThanOrEqual(1);
    expect(()=>sheetPlan({...DEFAULT_LAYOUT,paper:'custom',widthMM:950,heightMM:950},size,300)).toThrow(/pixel limit/);
  });
  it('counts the full photograph behind a narrow print filled by a panorama',()=>{
    expect(()=>sheetPlan({...DEFAULT_LAYOUT,paper:'A4',orientation:'portrait',placement:'fill'},
      {width:20000,height:200},300)).toThrow(/fill the sheet/);
  });
  it('uses both cropped half-frame holes and the actual gap, with or without film',()=>{
    const edit=newSidecar(),source={width:4000,height:3000},second={width:4800,height:1200};
    edit.geometry={...GEOMETRY_DEFAULT,crop:{x:0,y:0,width:.5,height:.5}};
    edit.params={...edit.params,filmEdge:{...edit.params.filmEdge,active:false}};
    edit.decode.exposurePair={mode:'pair',second:'/imports/b',spacing:2,
      firstPlacement:{scale:2,x:0,y:0,quarterTurns:1}};
    expect(inputForExport(edit,source,second,2000,false)).toEqual({width:950,height:600});
    edit.params.filmEdge={...edit.params.filmEdge,active:true};
    expect(inputForExport(edit,source,second,2000,true)).toEqual({width:925,height:600});
    edit.decode.exposurePair.turned=true;
    expect(inputForExport(edit,source,second,2000,true)).toEqual({width:750,height:1157});
  });
  it('uses the turned photographs at fit for doubles, with the selected gate cut after scaling',()=>{
    const edit=newSidecar(),first={width:1440,height:960},second={width:1152,height:768};
    const top={scale:2,x:0,y:0,quarterTurns:0};
    edit.decode.exposurePair={mode:'double',second:'/imports/b',doubleVersion:2,secondPlacement:top};
    expect(doubleFrameSize(edit,first,second)).toEqual(second);
    edit.params={...edit.params,filmEdge:{...edit.params.filmEdge,format:'135',turn:1,active:true}};
    expect(inputForExport(edit,first,second,1080,true)).toEqual({width:483,height:720});
    top.quarterTurns=1;
    expect(doubleFrameSize(edit,first,second)).toEqual({width:768,height:512});
    edit.decode.exposurePair.secondCut={...GEOMETRY_DEFAULT,crop:{x:.25,y:0,width:.5,height:1}};
    expect(doubleFrameSize(edit,first,second)).toEqual({width:768,height:512});
    top.quarterTurns=0;
    expect(doubleFrameSize(edit,first,second)).toEqual({width:576,height:384});
  });
  it('keeps the full frame crop for the double export plan, then checks the actual job gate',async()=>{
    const edit=newSidecar(),source={width:1152,height:768};
    edit.params={...edit.params,filmEdge:{...edit.params.filmEdge,format:'135',turn:0,active:true}};
    // Swift ExportPlan.make with a 75% crop rotated once, long edge 701.
    const plan=planImage({...recipe,sizeMode:'long',longEdge:701},{width:830,height:905},1080,source,{width:1206,height:1106});
    expect(plan.decodeLongEdge).toBe(892);
    const gate=(e:number,reference?:typeof source)=>doubleGateSize(edit,scaledDecode(source,e),reference);
    expect(gate(892,source)).toEqual({width:887,height:595});
    expect(gate(893,source)).toEqual({width:888,height:595});
    expect(gate(892)).toEqual(gate(893));
    // FilmLayout with Portra 400 and camera/frame seeds 19 and 5.
    const sizes=new Map([[887,700],[888,701]]);
    const decode=await filmDecodeEdge(plan.decodeLongEdge!,1152,701,
      async e=>sizes.get(gate(e).width)!,async e=>sizes.get(gate(e,source).width)!);
    expect(decode).toBe(893);
  });
  it('keeps an actual output within the target and advances at most four pixels',async()=>{
    expect(await filmDecodeEdge(100,120,101,async e=>e*2-99,async e=>e)).toBe(100);
    expect(await filmDecodeEdge(100,120,110,async e=>e)).toBe(104);
    expect(await filmDecodeEdge(100,102,110,async e=>e)).toBe(102);
  });
  it('uses a shared crop for modern doubles and preserves the whole-frame blend of older edits',()=>{
    const edit=newSidecar(),source={width:4001,height:3003};
    edit.geometry={...GEOMETRY_DEFAULT,crop:{x:.2,y:.2,width:.25,height:.75}};
    edit.params={...edit.params,filmEdge:{...edit.params.filmEdge,format:'120_6x6',active:true}};
    edit.decode.exposurePair={mode:'double',second:'/imports/b',doubleVersion:2};
    expect(inputForExport(edit,source,source,2000,false)).toEqual({width:888,height:2000});
    expect(inputForExport(edit,source,source,2000,true)).toEqual({width:888,height:888});
    delete edit.decode.exposurePair.doubleVersion;
    expect(inputForExport(edit,source,null,2000,true)).toEqual({width:1501,height:1501});
  });
});
