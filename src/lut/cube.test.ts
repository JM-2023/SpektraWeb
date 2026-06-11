import { expect, it } from 'vitest';
import { applyLUT, contentId, parseCube, type Encoding, type RGB } from './cube';

const rows=['0 0 0','1 0 0','0 1 0','1 1 0','0 0 1','1 0 1','0 1 1','1 1 1'];
const fixture=(lines:string[])=>new TextEncoder().encode(lines.join('\r\n')).buffer;

it('round-trips the native identity table in all three encodings',async()=>{
  const table=parseCube(fixture(['LUT_3D_SIZE 2',...rows]));
  expect(await contentId(table)).toBe('c3e5a0f8ec6368f70073572323625e0e');
  for(const encoding of ['srgb','displayP3','rec709'] as Encoding[]) {
    const rgb:RGB=[-.15,.72,1.27];
    const output=applyLUT(rgb,{...table,id:'test',name:'identity',encoding},100);
    rgb.forEach((v,i)=>expect(output[i]).toBeCloseTo(v,5));
  }
});
it('honours non-unit domains, output mixing, and the out-of-domain residual',()=>{
  const table = parseCube(fixture(['DOMAIN_MIN 0.1 0.1 0.1','DOMAIN_MAX 0.9 0.9 0.9','LUT_3D_SIZE 2',...rows.map(()=>'.5 .5 .5')]));
  const output = applyLUT([0,.3,1],{...table,id:'test',name:'flat',encoding:'displayP3'},50);
  [.2,.4,.8].forEach((v,i)=>expect(output[i]).toBeCloseTo(v,5));
});
it('rejects malformed tables before use',()=>{
  for(const lines of [['LUT_3D_SIZE 100'],['LUT_1D_SIZE 2'],['LUT_3D_SIZE 2',...rows,'0 0 0'],['LUT_3D_SIZE 2',...rows.slice(1)],['LUT_3D_SIZE 2',...rows.slice(1),'0 0 Inf'],['DOMAIN_MAX 0 1 1','LUT_3D_SIZE 2',...rows]]) {
    expect(()=>parseCube(fixture(lines))).toThrow();
  }
});
