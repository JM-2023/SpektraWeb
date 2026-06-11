import {describe,expect,it} from 'vitest';
import {decodeSidecar,encodeSidecar,newSidecar} from '@shared/sidecar';
import {activeMarks,markFrame,readWatermarks} from './watermarks';
import {frameDecode} from './frame';

const p={id:'place',mark:'file',stage:'full' as const,anchor:'br' as const,dx:.25,dy:.1,size:.3,opacity:.75,rotation:0};
describe('watermarks',()=>{
  it('keeps the corner inset and width in fractions of the short side in portrait and landscape',()=>{
    expect(markFrame(p,200,100,2)).toEqual({x:175,y:90,width:30,height:15});
    expect(markFrame(p,100,200,2)).toEqual({x:75,y:190,width:30,height:15});
  });
  it('keeps native placements in layer order and maps base to finished when the film is off',()=>{
    const marks=[p,{...p,id:'base',stage:'base'},{...p,id:'hidden',on:false}];
    const s=decodeSidecar({watermarks:marks});
    expect(encodeSidecar(s).watermarks).toEqual(marks);
    expect(activeMarks(s,'full').map(m=>m.id)).toEqual(['place']);
    expect((frameDecode(s,false) as {base_marks:{items:{id:string}[]}})?.base_marks.items[0]?.id).toBe('base');
    const off={...s,filmOff:{dateBackActive:false,filmEdgeActive:false}};
    expect(activeMarks(off,'full').map(m=>m.id)).toEqual(['place','base']);
    expect(activeMarks(off,'base')).toEqual([]);
    expect(readWatermarks([{...p,stage:'new',anchor:'unknown',fill:'unsupported'}])).toEqual([p]);
    expect(encodeSidecar({...newSidecar(),raw:{watermarks:marks},watermarks:[]}).watermarks).toBeUndefined();
  });
});
