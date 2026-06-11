import {expect,it} from 'vitest';
import {applyClip} from '@shared/clipboard';
import {newSidecar} from '@shared/sidecar';
import {mergePresets,nativePresets,orderEditPresets,storedPresetDates,presetLUT,
  printPresetAdjustments,printPresetTitle,samePresetTitle,updatePrintPreset,type PrintPreset} from './presets';
import {contentId} from '../lut/cube';
import {readManagedTable} from '../lut/library';

it('uses the preset’s original groups on update and retains its identity and dates',()=>{
  const defaults=newSidecar().adjustments;
  const lut={id:'4a'.repeat(16),name:'Warm print',on:true,intensity:67};
  const current={...defaults,enabled:false,exposure:1.2,saturation:.4,lut};
  const saved:PrintPreset={id:'a',title:'Light',groups:['light'],adjustments:defaults,
    created:10,favourite:12,lastUsed:13};
  const updated=updatePrintPreset(saved,current);
  expect(updated).toEqual({...saved,adjustments:{...defaults,exposure:1.2}});
  expect(printPresetAdjustments(['colour','lut'],current)).toEqual({...defaults,saturation:.4,lut});
  expect(saved.adjustments.exposure).toBe(0);
});

it('trims and caps print preset titles by character and compares names without case',()=>{
  const family='👩‍👩‍👧‍👦';
  expect(printPresetTitle('   '+family.repeat(80)+'x  ')).toBe(family.repeat(80));
  expect(printPresetTitle('  ')).toBe('');
  expect(samePresetTitle(printPresetTitle('  Portra  '),'PORTRA')).toBe(true);
  expect(samePresetTitle('Été','Ete')).toBe(false);
});

it('discards unselected groups when reading a Mac edit preset',()=>{
  const row={id:'42E3C55C-25D1-4FEA-AA90-EB22843264F9',name:'One group',groups:['light'],version:1,
    adjustments:{exposure:.5,saturation:.5,enabled:false}};
  const result=nativePresets('edit',{version:1,presets:[row]});
  expect(result.presets[0]).toMatchObject({adjustments:{...newSidecar().adjustments,exposure:.5}});
});

it('reads native edit and look envelopes, preserves unknown entries and local copies, and retains missing LUT references',()=>{
  const id='42E3C55C-25D1-4FEA-AA90-EB22843264F9';
  const lut={id:'4a'.repeat(16),name:'Lab print',on:true,intensity:67};
  const edit={version:1,id,name:'Warm print',created:8019821,favourite:8020000,groups:['lut','light'],adjustments:{exposure:.375,lut}};
  const edits=nativePresets('edit',{version:1,presets:[edit,{...edit,groups:['newTool']},{...edit,version:2}]});
  expect(edits.skipped).toBe(2);
  expect(edits.presets[0]).toMatchObject({id:id.toLowerCase(),title:'Warm print',groups:['light','lut'],created:8019821,favourite:8020000});
  const legacy=nativePresets('edit',{version:1,presets:[{...edit,version:0,lastUsed:23}]}).presets[0];
  if(!legacy || !('adjustments' in legacy))throw Error('Expected a version 0 edit preset');
  expect(legacy.lastUsed).toBe(23);
  const rows=[{...legacy,title:'old',favourite:undefined,lastUsed:60},{...legacy,title:'new',favourite:undefined,lastUsed:65},
    {...legacy,title:'Z',favourite:0},{...legacy,title:'A',favourite:9}];
  expect(orderEditPresets(rows).map(p=>p.title)).toEqual(['Z','A','new','old']);
  expect(storedPresetDates({favourite:true}).favourite).toBeLessThan(0);
  expect(presetLUT(edits.presets[0]!)).toEqual(lut);
  const look={name:'Fixture look',id,clip:{sourceName:'',sourceAspect:1.625,groups:['filmAndPaper','light','decode'],
    settings:{schemaVersion:5,params:{filmStock:'kodak_portra_400'},adjustments:{exposure:.375,saturation:-.5}}}};
  const looks=nativePresets('look',{version:1,presets:[look]});
  const imported=looks.presets[0];
  if(!imported || !('clip' in imported) || !imported.clip)throw Error('Missing look preset');
  expect(imported.clip.groups).toEqual(['filmAndPaper','light','decodeTemperature','decodeTint','decodeCurve']);
  const result=applyClip(imported.clip,newSidecar());
  expect(result.adjustments.exposure).toBe(.375);
  expect(result.adjustments.saturation).toBe(newSidecar().adjustments.saturation);
  const local=[{id,title:'Locally renamed',future:true}];
  expect(mergePresets(local,looks.presets)).toEqual({rows:local,fresh:[]});
});

it('verifies the native normalized table before linking a preset by content',async()=>{
  const buf=new ArrayBuffer(40+12*8),view=new DataView(buf);
  new Uint8Array(buf).set(new TextEncoder().encode('SPKLUT01'));view.setUint32(8,2,true);
  for(let i=0;i<3;i++)view.setFloat32(28+i*4,1,true);
  const id=await contentId({size:2,min:[0,0,0],max:[1,1,1],values:new Float32Array(24)});
  const item={id,name:'Proof',size:2,encoding:'displayP3' as const};
  expect((await readManagedTable(buf,item))?.values.length).toBe(24);
  view.setFloat32(44,1,true);
  expect(await readManagedTable(buf,item)).toBeUndefined();
});
