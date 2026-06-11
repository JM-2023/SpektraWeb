import {expect,it} from 'vitest';
import {macExportRecipe,macPaper} from './recipes';
import {imagePlan,sheetPlan} from '../export/printLayout';
import {stem} from '../export/recipes';
const id='D13D13D1-0000-4000-8000-000000000101';
it('restores native enum payloads, destinations, naming and the preview suffix',()=>{
  const r=macExportRecipe({id,title:'Fixture',format:'TIFF',colour:'ProPhoto',size:{longEdge:{_0:4097}},destination:'Share',quality:96})!;
  expect(r).toMatchObject({name:'Fixture',format:'tiff',bitDepth:16,colorSpace:'prophoto',sizeMode:'long',longEdge:4097,macDestination:'Share',destination:'share'});
  expect(imagePlan(r,{width:8194,height:4098},1024).size).toEqual({width:4097,height:2049});
  const small=macExportRecipe({id,format:'JPEG',colour:'Adobe RGB',size:{preview:{}},naming:{order:['originalName','filmStock'],tokens:['originalName','filmStock'],separator:'_'}})!;
  expect(stem(small,{originalName:'IMG',filmStock:'400',printStock:'',date:new Date(),variantIndex:2})).toBe('IMG_400-2_preview');
  const physical=macExportRecipe({id,size:{print:{_0:{unit:'in',width_mm:152.4}}},ppi:320})!;
  expect(physical).toMatchObject({sizeMode:'print',printUnit:'in',printWidthMM:152.4,printHeightMM:0,ppi:320});
});
it('restores native paper names, individual margins, PPI and 3 by 3 placement',()=>{
  const result=macPaper({paper:'8x10in',unit:'in',orientation:'landscape',margins_linked:false,margins_mm:{top:2,left:6,bottom:4,right:8},
    border_mm:1,placement:'fill',position:{column:2,row:0},ppi:120})!;
  expect(result).toMatchObject({ppi:120,layout:{paper:'8×10 in',position:2,linked:false,border:1,placement:'fill',margins:{top:2,left:6,bottom:4,right:8}}});
  expect(sheetPlan(result.layout,{width:300,height:200},result.ppi).size).toEqual({width:1200,height:960});
});
