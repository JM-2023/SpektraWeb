import {describe,expect,it} from 'vitest';
import {GEOMETRY_DEFAULT} from '@shared/geometry';
import {solveCropGuides,type GuideMode} from './cropGuides';

// Source points from the original Swift Keystone.source running the three examples in crop_selftest.swift.
const fixtures:{mode:GuideMode;start:number;points:[number,number][];result:[number,number,number]}[]=[
  {mode:'horizontals',start:3,points:[[.22719620801711,.333236768152055],[.776112049123745,.358838329539135],
    [.212192453962339,.691350126660104],[.766621758468342,.743026316461791]],result:[3,-7,2.5]},
  {mode:'verticals',start:0,points:[[.285013317965722,.829536417731422],[.288200610711057,.173240961995576],
    [.743370263227670,.811151776908768],[.715910550945853,.157234219013154]],result:[9,0,-1.5]},
  {mode:'rectangle',start:0,points:[[.315955127255470,.290524019567061],[.680498829272095,.303958095923176],
    [.674073847143846,.774334192706821],[.294126092010900,.747127363140842]],result:[8,-4,2]},
];
describe('crop guides',()=>{
  for(const f of fixtures)it('reproduces Swift’s '+f.mode+' solution',()=>{
    const points=f.points.map(([x,y])=>({x,y}));
    const answer=solveCropGuides(f.mode,points,{...GEOMETRY_DEFAULT,vertical:f.start},{width:3000,height:2000})!;
    [answer.vertical,answer.horizontal,answer.angle].forEach((v,i)=>expect(v).toBeCloseTo(f.result[i]!,7));
  });
  it('declines a line shorter than four source pixels',()=>{
    expect(solveCropGuides('rectangle',Array(4).fill({x:.5,y:.5}),GEOMETRY_DEFAULT,{width:400,height:300})).toBeUndefined();
  });
});
