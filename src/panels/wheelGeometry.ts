import type {ColorZone} from '@shared/adjustments';
import type {Point} from '@shared/geometry';

const clamp = (v:number, min=0, max=1) => Math.max(min,Math.min(v,max));
const wrap = (a:number) => {const m=a%360;return m<0 ? m+360 : m;};
const signed = (a:number) => wrap(a+180)-180;
const rad = Math.PI/180;
const round = (v:number, factor:number) => Math.round(v*factor)/factor;
export function hueAngle(hue:number) {
  const h=wrap(hue);
  return h<=120 ? .75*h : h<=180 ? 90+(h-120)*1.5 : h;
}
function angleHue(angle:number) {
  const a=wrap(angle);
  return a<=90 ? a/.75 : a<=180 ? 120+(a-90)/1.5 : a;
}
export const wheelPoint = (angle:number,r:number):Point => ({x:r*Math.cos(angle*rad),y:r*Math.sin(angle*rad)});
export const puck = (zone:ColorZone) => wheelPoint(hueAngle(zone.hue),Math.sqrt(clamp(zone.saturation)));
export const radius=(p:Point) => Math.hypot(p.x,p.y);
export const angle=(p:Point) => wrap(Math.atan2(p.y,p.x)/rad);
export type WheelPart = 'disc'|'hue'|'strength'|'lightness';
export function wheelPart(p:Point,zone:ColorZone,ring:number,arc:number):WheelPart|undefined {
  const r=radius(p),a=angle(p),delta=signed(a-hueAngle(zone.hue))*rad;
  if(zone.saturation>0 && r>=ring-10 && r<=ring+8 && Math.cos(delta)>0 && Math.abs(r*Math.sin(delta))<=4)return 'hue';
  if(r>=arc-11 && r<=arc+18) {
    if(Math.abs(a-180)<=62)return 'strength';
    if(Math.abs(signed(a))<=62)return 'lightness';
  }
  return r<=ring+7 ? 'disc' : undefined;
}
export function wheelValue(zone:ColorZone,part:WheelPart,point:Point,ring:number,anchor?:{point:Point;zone:ColorZone;fine:boolean}):ColorZone {
  const a=angle(point), k=anchor?.fine ? .25 : 1;
  if(part==='disc') {
    const p=anchor ? puck(anchor.zone) : {x:0,y:0};
    p.x+=(point.x-(anchor?.point.x ?? 0))*k/ring;
    p.y+=(point.y-(anchor?.point.y ?? 0))*k/ring;
    const reach=clamp(radius(p));
    return reach<=.05 ? {...zone,saturation:0} : {...zone,hue:round(angleHue(angle(p)),10),saturation:round(reach**2,10000)};
  }
  const prev=anchor ? angle(anchor.point) : 0;
  if(part==='hue')return anchor ? {...zone,hue:wrap(round(angleHue(hueAngle(anchor.zone.hue)+k*signed(a-prev)),10))} : zone;
  if(part==='strength'){
    const reach=anchor ? Math.sqrt(clamp(anchor.zone.saturation))+k*(prev-a)/100 : (230-a)/100;
    return {...zone,saturation:round(clamp(reach)**2,10000)};
  }
  const light=anchor ? anchor.zone.luminance+k*(signed(a)-signed(prev))/50 : signed(a)/50;
  return {...zone,luminance:round(clamp(light,-1,1),100)};
}
