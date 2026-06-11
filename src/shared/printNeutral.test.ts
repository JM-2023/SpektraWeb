import {expect,it} from 'vitest';
import {printNeutral} from './printNeutral';

it('solves neutral grey on encoded RGBA16 print values',()=>{
  const bytes=new Uint16Array([32768,33000,33900,65535]);
  const picked=printNeutral({width:1,height:1,data:new Uint8Array(bytes.buffer),depth:16,colorSpace:'display-p3'},1,0)!;
  const red=32768*(1+.18*picked.temperature/100);
  expect(33900*(1-.18*picked.temperature/100)).toBeCloseTo(red);
  expect(33000*(1-.12*picked.tint/100)).toBeCloseTo(red);
  expect(printNeutral({width:1,height:1,data:new Uint8Array(4),colorSpace:'sRGB'},0,0)).toBeNull();
});
