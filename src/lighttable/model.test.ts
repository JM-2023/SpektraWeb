import {expect,it} from 'vitest';
import {arrange,freshTable,tidy} from './model';

it('lays out by capture then import date regardless of the stacking order',()=>{
  const items=['last','second','first'].map(path=>({path,x:0,y:0,width:36,height:24,angle:0}));
  const dates=new Map([
    ['first',{captured:12,imported:21}],['second',{captured:12,imported:22}],['last',{captured:14,imported:20}],
  ]);
  const result=tidy({...freshTable,items},dates);
  expect(result.items.map(f=>f.path)).toEqual(['first','second','last']);
  expect(result.items[0]!.x).toBeLessThan(result.items[1]!.x);
  expect(items[0]!.path).toBe('last');
});

// Coordinates produced by LightTableModel.swift with these sizes, angles and seed.
const oracle = {
 "random": [
  [
   1,
   -77.4391545,
   82.5,
   0
  ],
  [
   4,
   -31.40216479,
   5.09278276,
   0
  ],
  [
   3,
   25.00451828,
   21.48818786,
   0
  ],
  [
   2,
   58.39747885,
   -49.20365302,
   0
  ],
  [
   0,
   30.23305935,
   66.99741663,
   0
  ]
 ],
 "scatter": [
  [
   1,
   127.7368847,
   -22.88183531,
   -5.40273171
  ],
  [
   4,
   -66.47188192,
   30.95499585,
   88.97533999
  ],
  [
   3,
   -53.72032914,
   -47.22792978,
   97.39394407
  ],
  [
   2,
   -20.01993216,
   72.90949765,
   84.6906049
  ],
  [
   0,
   38.33463541,
   39.57934285,
   6.62666023
  ]
 ]
};
for(const mode of ['random','scatter'] as const)it(mode+' matches the native seeded arrangement',()=>{
  const items=Array.from({length:5},(_,i)=>({path:String(i),x:0,y:0,width:36+i*3,height:24+i,angle:i*.4*180/Math.PI}));
  const arranged=arrange({...freshTable,items},mode,117n).items;
  expect(arranged.map(f=>Number(f.path))).toEqual(oracle[mode].map(row=>row[0]));
  arranged.forEach((f,i)=>[f.x,f.y,f.angle].forEach((v,j)=>expect(v).toBeCloseTo(oracle[mode][i]![j+1]!,6)));
});
