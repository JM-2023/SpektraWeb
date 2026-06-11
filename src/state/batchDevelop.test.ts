import {expect,it} from 'vitest';
import {decodeSidecar,encodeSidecar,newSidecar} from '@shared/sidecar';
import {batchUnedited} from './batchDevelop';
it('protects edits even after history is cleared and accepts camera writebacks',()=>{
  const born=newSidecar(true), saved=decodeSidecar(encodeSidecar(born));
  expect(batchUnedited({...saved,decode:{...saved.decode,temperature:6310},state:'processed'},born)).toBe(true);
  expect(batchUnedited({...saved,params:{...saved.params,printBrightnessStops:1}},born)).toBe(false);
  expect(batchUnedited({...saved,raw:{...saved.raw,futureEdit:{kind:'new'}}},born)).toBe(false);
  const camera={...born,geometry:{...born.geometry,crop:{x:.1,y:.2,width:.8,height:.6}}};
  expect(batchUnedited({...camera,raw:{cameraCropRead:true,cameraCropReadVersion:2}},camera)).toBe(true);
  expect(batchUnedited({...camera,geometry:born.geometry,raw:{cameraCropRead:true}},camera)).toBe(false);
  expect(batchUnedited({...saved,printCrop:{...saved.printCrop,angle:1}},born)).toBe(false);
});
