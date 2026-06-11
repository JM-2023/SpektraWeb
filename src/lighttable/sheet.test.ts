import {expect,it,vi} from 'vitest';
import {contactLine,rulers} from './sheet';

it('draws a millimetre scale with 5 mm and centimetre ticks and centred centimetre numbers',()=>{
  const ctx={save:vi.fn(),restore:vi.fn(),fillRect:vi.fn(),beginPath:vi.fn(),rect:vi.fn(),fill:vi.fn(),
    measureText:()=>({actualBoundingBoxAscent:75,actualBoundingBoxDescent:0}),fillText:vi.fn()};
  rulers(ctx as unknown as CanvasRenderingContext2D,148,105,true);
  expect(ctx.rect).toHaveBeenCalledWith(.925,0,.15,1.8);
  expect(ctx.rect).toHaveBeenCalledWith(4.925,0,.15,2.8);
  expect(ctx.rect).toHaveBeenCalledWith(9.9,0,.2,4.2);
  expect(ctx.rect).toHaveBeenCalledWith(0,9.9,4.2,.2);
  expect(ctx.fillText).toHaveBeenCalledTimes(14+10);
  expect(ctx.fillText.mock.calls[0]?.slice(0,2)).toEqual(['1',10]);
  expect(ctx.fillText.mock.calls[14]?.slice(0,2)).toEqual(['1',6.45]);
});

it('draws a 10% contact line with a 0.35 mm exponential falloff on all sides and around corners',()=>{
  const stops=new Map<number,string>();
  const gradient=()=>({addColorStop:(offset:number,color:string)=>stops.set(offset,color)});
  const ctx={createLinearGradient:vi.fn(gradient),createRadialGradient:vi.fn(gradient),fillRect:vi.fn()};
  contactLine(ctx as unknown as CanvasRenderingContext2D,36,24);
  expect(ctx.createLinearGradient).toHaveBeenCalledTimes(4);
  expect(ctx.createRadialGradient).toHaveBeenCalledTimes(4);
  expect(stops.get(0)).toBe('rgb(11% 8.5% 6% / 0.1)');
  expect(stops.get(.125)).toBe('rgb(11% 8.5% 6% / '+(.1/Math.E)+')');
});
