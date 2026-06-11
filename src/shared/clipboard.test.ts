import { describe, expect, it } from 'vitest';
import { applyClip, clipChanges } from './clipboard';
import { newSidecar } from './sidecar';

describe('settings clipboard', () => {
  it('pastes the fit inputs and resets both knees and rooms until the target is fitted',()=>{
    const source=newSidecar(),target=newSidecar();
    source.params={...source.params,sceneLatitude:{...source.params.sceneLatitude,active:true,highlightKnee:6,
      shadowKnee:-6,highlightRoom:3,shadowRoom:2,shadowPullBack:1,highlightPercentile:98,rolloff:4}};
    const out=applyClip({settings:source,sourceName:'A',groups:['scenePlacement']},target);
    expect(out.params.sceneLatitude).toEqual({...target.params.sceneLatitude,shadowPullBack:1,highlightPercentile:98,rolloff:4});
    expect(out.placementNeedsFit).toBe(true);
  });
  const src = newSidecar();
  src.params = { ...src.params, filmStock: 'kodak_gold_200', printBrightnessStops: 1, grainActive: false };
  src.geometry = { ...src.geometry, quarterTurns: 1 };
  it('writes only the ticked groups, never geometry', () => {
    const out = applyClip({ groups: ['filmAndPaper'], settings: src, sourceName: 'a' }, newSidecar());
    expect(out.params.filmStock).toBe('kodak_gold_200');
    expect(out.params.printBrightnessStops).toBe(0);
    expect(out.params.grainActive).toBe(true);
    expect(out.geometry.quarterTurns).toBe(0);
  });
  it('reports a no-op', () => {
    expect(clipChanges({ groups: ['printEffects'], settings: src, sourceName: 'a' }, newSidecar())).toBe(false);
    expect(clipChanges({ groups: ['exposure'], settings: src, sourceName: 'a' }, newSidecar())).toBe(true);
  });
});

it('copies print light, LUT and camera tint independently',()=>{
  const src=newSidecar(), dest=newSidecar();
  src.adjustments={...src.adjustments, exposure:1.25, saturation:32,
    lut:{id:'cube',name:'Soft',on:true,intensity:.6}};
  src.decode={...src.decode,tintAsShot:false,tint:22};
  const pasted=applyClip({settings:src,groups:['light','lut','whiteBalance'],sourceName:'A'},dest);
  expect(pasted.adjustments.exposure).toBe(1.25);
  expect(pasted.adjustments.lut).toEqual(src.adjustments.lut);
  expect(pasted.adjustments.saturation).toBe(0);
  expect(pasted.decode.tintAsShot).toBe(false);
});
