import planes64 from '../../tests/fixtures/mac-scene-planes.b64?raw';
import { describe, expect, it } from 'vitest';
import { maskEndpoint, maskPlane, moveMaskPoint, type SceneMask } from '../native/sceneMasks';
import { decodeSidecar, encodeSidecar } from './sidecar';
import nativeLayers from '../../tests/fixtures/mac-scene-layers.json';

// LocalLayers.swift's JSONEncoder wrote the Sky and Gel examples from
// app/SpektraLab/tools/scene_layer_selftest.swift. The accompanying little-endian
// UInt16 values are MaskBaker.swift's Metal results for each source, in layer order.
const mac = () => decodeSidecar({layers:nativeLayers});
describe('Mac scene layers', () => {
  it('recreates the native mask planes on landscape and portrait photographs', () => {
    const edit = mac();
    const reference = new DataView(Uint8Array.from(atob(planes64.trim()), c => c.charCodeAt(0)).buffer);
    const layers = edit.params.sceneMasks!;
    expect(layers.map(l => l.name)).toEqual(['Sky','Gel']);
    expect(layers[1]).toMatchObject({exposure:0.4, temperature:60, tint:-30, opacity:0.8, angle:20});
    let i=0, maxError=0;
    for (const size of [{width:24,height:16},{width:16,height:24}]) {
      for (const layer of layers) {
        const plane = new Uint16Array(size.width*size.height);
        maskPlane(layer,size,plane);
        for (const value of plane) maxError = Math.max(maxError, Math.abs(value-reference.getUint16(i++*2,true)));
      }
    }
    expect(i*2).toBe(reference.byteLength);
    expect(maxError).toBeLessThanOrEqual(1);
    expect(encodeSidecar(edit).layers).toEqual(nativeLayers);
  });

  it('keeps radial angles and radii while editing through the handle on a non-square source', () => {
    const edit = mac();
    const [sky,gel] = edit.params.sceneMasks! as [SceneMask,SceneMask];
    const nextPoint={x:0.7,y:0.8};
    const resized={...gel,...moveMaskPoint(gel,'b',nextPoint,1.5),name:'Warm light'};
    const end=maskEndpoint(resized,1.5);
    expect(end.x).toBeCloseTo(nextPoint.x,12);
    expect(end.y).toBeCloseTo(nextPoint.y,12);
    edit.params={...edit.params,sceneMasks:[sky,resized]};
    const next=encodeSidecar(edit);
    const layer=(next.layers as typeof nativeLayers).items[1]!;
    expect(layer.name).toBe('Warm light');
    expect(layer.parts[0]!.id).toBe(nativeLayers.items[1]!.parts[0]!.id);
    expect(layer.parts[0]).toMatchObject({radial:{angle:20}});
    const reloaded=decodeSidecar(next).params.sceneMasks![1]!;
    const after=maskEndpoint(reloaded,1.5);
    expect(after.x).toBeCloseTo(end.x,12);
    expect(after.y).toBeCloseTo(end.y,12);
  });

  it('persists web radial masks with native units as soon as the source dimensions are known', () => {
    const mask:SceneMask={...mac().params.sceneMasks![1]!,radialAspect:undefined,angle:0,
      a:{x:0.4,y:0.5},b:{x:0.65,y:0.75}};
    const edit=decodeSidecar({params:{sceneMasks:[mask]}});
    expect(decodeSidecar(encodeSidecar(edit)).params.sceneMasks).toEqual([mask]);
    const out=encodeSidecar(edit,{width:120,height:80});
    const native=(out.layers as typeof nativeLayers).items[0]!;
    expect(native.parts[0]!.id).not.toBe(native.id);
    expect(native.parts[0]).toMatchObject({radial:{rx:expect.closeTo(0.25,12),ry:expect.closeTo(1/6,12)}});
    expect(out.params).not.toHaveProperty('sceneMasks');
    const radial=decodeSidecar(out).params.sceneMasks![0]!;
    expect(maskEndpoint(radial,1.5).y).toBeCloseTo(0.75,12);
  });

  it('preserves unsupported layers and their order when a supported layer is removed or changed', () => {
    const [sky,gel]=nativeLayers.items;
    const brush={...sky!,id:'52220258-c2d3-47a8-a1b9-26f008860bd7',parts:[{kind:'brush',brush:{strokes:[]}}]};
    const finished={...sky!,id:'ef3ddab7-e615-479a-b26b-f252c6567344',stage:'finished'};
    const combined={...gel!,id:'9cf68af6-2d40-4641-9a16-28ed2e941495',parts:[...gel!.parts,...sky!.parts]};
    const blurred={...gel!,id:'d38b2c0a-fb67-437f-9c72-7d3b17950362',feather:0.02};
    const group={...nativeLayers,items:[sky,brush,finished,gel,combined,blurred]};
    const edit=decodeSidecar({layers:group});
    expect(edit.params.sceneMasks).toHaveLength(2);
    edit.params={...edit.params,sceneMasks:[{...edit.params.sceneMasks![1]!,enabled:false}]};
    const saved=(encodeSidecar(edit).layers as typeof group).items;
    expect(saved).toEqual([brush,finished,{...gel,on:false},combined,blurred]);
    const future=decodeSidecar({layers:{version:7,extras:['original']}});
    expect(encodeSidecar(future).layers).toEqual({version:7,extras:['original']});
  });
});

it('duplicates a native mask next to its source and retains mask provenance through save and reopen',async()=>{
  const {copySceneLayerRecord}=await import('./sidecarLayers');
  const edit=decodeSidecar({layers:structuredClone(nativeLayers)}),source=edit.params.sceneMasks![0]!;
  const previous=(edit.raw.layers as typeof nativeLayers).items[0]!;
  Object.assign(previous,{madeOn:{lensCorrection:true,lensWord:'Fixture'},futureKey:22});
  const clone={...source,id:crypto.randomUUID(),name:'Sky 2'};
  const raw=copySceneLayerRecord(edit.raw,source,clone);
  const output=encodeSidecar({...edit,raw,params:{...edit.params,sceneMasks:[source,clone,edit.params.sceneMasks![1]!]}}).layers as typeof nativeLayers;
  expect(output.items.map(l=>l.name)).toEqual(['Sky','Sky 2','Gel']);
  expect(output.items[1]).toMatchObject({madeOn:{lensCorrection:true,lensWord:'Fixture'},futureKey:22});
  expect(output.items[1]!.parts[0]!.id).not.toEqual(output.items[0]!.parts[0]!.id);
  expect(decodeSidecar({layers:output}).params.sceneMasks?.map(m=>m.id)).toEqual([source.id,clone.id,edit.params.sceneMasks![1]!.id]);
});
