import {describe,expect,it} from 'vitest';
import {decodeSidecar,encodeSidecar,newSidecar} from '@shared/sidecar';
import {centered,decodeExtras} from '../native/options';
import {openComposition,pairedEdit} from './compositions';
import {mayChange,removeExposure,replaceExposure,setFrameDate,swapExposures} from './pieceEdit';
import {applySourceChange,collectSourceChanges,mirrorSources,type SourceChange} from './sourceLinks';
import {heldPairReadings,rememberPairReadings} from '../native/pairMeter';

describe('double exposure source selection',()=>{
  const photo='/imports/one.tif';
  const other='/imports/two.tif',third='/imports/three.tif',wide={width:1200,height:800};
  it('starts with fresh exposure, print crop and gate while keeping the two source cuts',()=>{
    const a=newSidecar(),b=newSidecar();
    a.params={...a.params,exposureCompensationEV:3,autoExposure:false,
      filmEdge:{...a.params.filmEdge,active:true,format:'120_6x6'}};
    a.solvedEV=1.2;a.printCrop={...a.printCrop,quarterTurns:1};
    b.geometry={...b.geometry,quarterTurns:2};
    const d=pairedEdit(a,b,other,'double',false,photo,[wide,wide],true);
    expect(d.params).toMatchObject({autoExposure:true,exposureCompensationEV:0,filmEdge:{active:true,framing:null}});
    expect(d.solvedEV).toBeNull();
    expect(d.printCrop.quarterTurns).toBe(0);
    expect(d.geometry.crop.width).toBeCloseTo(2/3);
    expect(d.decode.exposurePair).toMatchObject({first:photo,second:other,firstEV:-1,secondEV:-1,origin:photo,secondCut:b.geometry});
    const pair=pairedEdit(a,b,other,'pair',false,photo,[wide,wide]);
    expect(pair.params).toMatchObject({filmFrame:'Custom',filmSide:'long',sideLengthMM:24,filmFormatMM:37,exposureCompensationEV:0,filmEdge:{active:false,format:'135_half'}});
    expect(pair.decode.exposurePair?.firstMeter).toBe('');
    expect(a.solvedEV).toBe(1.2);
  });

  it('moves cuts, meters, placements and origin, retaining each position’s own stops',()=>{
    const a=newSidecar(),b=newSidecar();
    b.decode={...b.decode,temperature:7100,whiteBalance:'Custom'};
    let edit=pairedEdit(a,b,other,'double',false,photo,[wide,wide],true);
    Object.assign(edit.decode.exposurePair!,{firstEV:-2,secondEV:.5,secondPlacement:{...centered,x:.75,flipped:true}});
    edit=rememberPairReadings(edit,edit,{first_reading_ev:1.4,second_reading_ev:-.8});
    const swapped=swapExposures(edit,wide,wide);
    const p=swapped.decode.exposurePair!;
    expect(p).toMatchObject({first:other,second:photo,firstEV:-2,secondEV:.5,firstPlacement:{x:.75,flipped:true}});
    expect(swapped.decode.temperature).toBe(7100);
    expect(heldPairReadings(swapped)).toEqual({first_reading_ev:-.8,second_reading_ev:1.4});
    expect(mayChange(p,'second')).toBe(false);
    expect(removeExposure(swapped,'second')).toBe(swapped);
    expect(swapExposures(edit,wide,{width:800,height:1200}).decode.exposurePair!.firstPlacement).toEqual(centered);
    const restored=decodeSidecar(encodeSidecar(swapped));
    expect(heldPairReadings(restored)).toEqual(heldPairReadings(swapped));
    expect(rememberPairReadings(edit,restored,{first_reading_ev:5})).toBe(restored);
  });

  it('keeps the first frame’s settings when replacing the second and clears only its own trims',()=>{
    const edit=pairedEdit(newSidecar(),newSidecar(),other,'pair',false,photo);
    const trim={printBrightnessStops:1,yFilterShift:.1,mFilterShift:.1,preflashExposure:0};
    edit.params.autoExposure=false;
    edit.params.pairPrint={secondPath:other,first:trim,second:trim};
    Object.assign(edit.decode.exposurePair!,{firstEV:2,firstDated:false,firstPlacement:{...centered,x:1},secondEV:1,spacing:1.6,swap:true});
    const next=replaceExposure(edit,'second',third,newSidecar(),wide);
    expect(next.decode.exposurePair).toMatchObject({first:photo,second:third,firstEV:2,firstDated:false,
      firstPlacement:{x:1},secondEV:0,spacing:1.6,swap:true});
    expect(next.params.pairPrint).toMatchObject({secondPath:third,first:trim});
    expect(next.params.autoExposure).toBe(false);
    expect(next.params.pairPrint?.second).toBeUndefined();
    expect(edit.params.pairPrint.second).toEqual(trim);
  });

  it('distinguishes an eye preview from a saved empty layer and refuses to empty both',()=>{
    const edit=pairedEdit(newSidecar(),newSidecar(),other,'double',false,photo);
    const p=edit.decode.exposurePair!;
    expect(decodeExtras(p,edit.geometry,true,8,'first').double).toMatchObject({whole_ev:8,first_ev:0,second_placement:{hidden:true}});
    expect(p.empty).toBeUndefined();
    const one=decodeSidecar(encodeSidecar(removeExposure(edit,'first')));
    expect(one.decode.exposurePair).toMatchObject({empty:'first',first:other,second:other});
    expect(decodeExtras(one.decode.exposurePair).double).toMatchObject({second_ev:-1,first_placement:{hidden:true}});
    expect(removeExposure(one,'second')).toBe(one);
    expect(replaceExposure(one,'second',third,newSidecar()).decode.exposurePair)
      .toMatchObject({empty:'first',first:third,second:third});
    const filled=replaceExposure(one,'first',third,newSidecar());
    expect(filled.decode.exposurePair?.empty).toBeUndefined();
    expect(filled.decode.exposurePair?.first).toBe(third);
  });

  it('writes only changed source settings and never sends a pending edit to a replacement',()=>{
    const a=newSidecar(true),b=newSidecar(true),pending=new Map<string,SourceChange>();
    const edit=pairedEdit(a,b,other,'double',false,photo);
    const changed=structuredClone(edit);
    changed.decode.exposurePair!.secondDecode!.lensDistortion=40;
    collectSourceChanges(edit,changed,pending);
    collectSourceChanges(changed,swapExposures(changed,wide,wide),pending);
    collectSourceChanges(changed,replaceExposure(changed,'second',third,newSidecar()),pending);
    expect([...pending.keys()]).toEqual([other]);
    const original=applySourceChange(b,pending.get(other)!);
    expect(original.decode.lensDistortion).toBe(40);
    expect(original.params).toBe(b.params);
    expect(b.decode.lensDistortion).toBeUndefined();
    const loaded=mirrorSources(edit,photo,{edit:a},{edit:original});
    expect(loaded.decode.exposurePair!.secondDecode!.lensDistortion).toBe(40);
  });

  it('keeps one source edit for a photograph used twice, without sharing placements',()=>{
    const a=newSidecar(true),pending=new Map<string,SourceChange>();
    const before=pairedEdit(a,a,photo,'double',false,photo);
    const next=collectSourceChanges(before,{...before,decode:{...before.decode,temperature:6300}},pending);
    expect(next.decode.exposurePair?.secondDecode?.temperature).toBe(6300);
    expect(next.decode.exposurePair?.secondPlacement?.flipped).toBe(true);
    expect(pending.size).toBe(1);
    expect(pending.get(photo)?.decode?.exposurePair).toBeUndefined();
  });

  it('turns on only the requested date and turns the back off with the last date',()=>{
    const edit=pairedEdit(newSidecar(),newSidecar(),other,'pair',false,photo);
    edit.params.dateBack={...edit.params.dateBack,face:'perfs',active:false};
    const dated=setFrameDate(edit,'second',true);
    expect(dated.params.dateBack).toMatchObject({active:true,placement:'frame',face:'lcd'});
    expect(decodeSidecar(encodeSidecar(dated)).decode.exposurePair?.firstDated).toBe(false);
    expect(setFrameDate(dated,'second',false).params.dateBack.active).toBe(false);
  });
  it('mirrors only the top of a new self double and leaves the source untouched',()=>{
    const source=newSidecar(false),before=structuredClone(source);
    const edit=pairedEdit(source,source,photo,'double',true,photo);
    const saved=decodeSidecar(encodeSidecar(edit)).decode.exposurePair;
    expect(saved).toMatchObject({mode:'double',second:photo,doubleVersion:2,secondPlacement:{...centered,flipped:true}});
    expect(saved?.firstPlacement?.flipped).toBeFalsy();
    expect(decodeExtras(saved).double).toMatchObject({second:photo,second_placement:{flipped:true}});
    expect(source).toEqual(before);
  });

  it('keeps distinct variants and replacement exposures unmirrored',()=>{
    const source=newSidecar(false),variant='/imports/variants/2/one.tif';
    const edit=pairedEdit(source,source,variant,'double',true,photo);
    expect(edit.decode.exposurePair?.secondPlacement?.flipped).toBeFalsy();
    const replaced=pairedEdit(edit,source,photo,'double',true);
    expect(replaced.decode.exposurePair?.secondPlacement?.flipped).toBeFalsy();
  });

  it('still refuses the identical source in the half frame picker',async()=>{
    await expect(openComposition(photo,photo,'pair')).rejects.toThrow(/two single photographs/);
  });
});
