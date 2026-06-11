import {useId,useRef} from 'react';
import type {ColorZone} from '@shared/adjustments';
import type {Point} from '@shared/geometry';
import {beginGesture} from '../state/session';
import {t} from '../i18n';
import {hueAngle,puck,wheelPart,wheelPoint,wheelValue,type WheelPart} from './wheelGeometry';

const ring=54,arc=70;
function xy(degrees:number,r:number) {
  const p=wheelPoint(degrees,r);
  return p.x+','+(-p.y);
}
function band(from:number,to:number,r:number) {
  return 'M'+xy(from,r)+' A'+r+','+r+' 0 0 '+(to<from?'1':'0')+' '+xy(to,r);
}
type Anchor={part:WheelPart;point:Point;zone:ColorZone;fine:boolean};
export function ColourWheel({zone,change}:{zone:ColorZone;change?:(v:ColorZone)=>void}) {
  const id=useId(), anchor=useRef<Anchor|null>(null), latest=useRef(zone);
  const last=useRef<{part:WheelPart;when:number;point:Point} | null>(null), start=useRef<Point|null>(null);
  latest.current=zone;
  const r=change?ring:69, pos=puck(zone), hue=hueAngle(zone.hue);
  const at=(e:React.PointerEvent<SVGSVGElement>)=>{
    const b=e.currentTarget.getBoundingClientRect();
    return {x:160*((e.clientX-b.left)/b.width-.5),y:160*(.5-(e.clientY-b.top)/b.height)};
  };
  function apply(next:ColorZone){latest.current=next;change?.(next);}
  function tick(a:number,r:number,len:number){
    return <path d={'M'+xy(a,r-len)+' L'+xy(a,r+len)} stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>;
  }
  return <svg viewBox="-80 -80 160 160" style={{width:change?'100%':28,display:'block',touchAction:'none',cursor:change?'crosshair':undefined}}
    aria-hidden={!change || undefined} role={change?'slider':undefined} tabIndex={change?0:undefined}
    aria-label={change ? t('exposureSaturation') : undefined} aria-valuemin={0} aria-valuemax={100}
    aria-valuenow={Math.round(zone.saturation*100)} aria-valuetext={Math.round(zone.hue)+'° · '+Math.round(zone.saturation*100)+'%'}
    onKeyDown={e=>{if(!change || e.currentTarget.closest('fieldset:disabled') || !['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key))return;
      e.preventDefault();beginGesture();const by=e.key==='ArrowUp'||e.key==='ArrowRight'?.1:-.1;
      apply({...zone,saturation:Math.round(Math.max(0,Math.min(1,Math.sqrt(zone.saturation)+by))**2*10000)/10000});}}
    onPointerDown={e=>{
      if(!change || e.button!==0 || e.currentTarget.closest('fieldset:disabled'))return;
      const p=at(e),part=wheelPart(p,zone,ring,arc);
      if(!part)return;
      const previous=last.current;
      beginGesture(e.pointerId);last.current=null;
      if(previous && previous.part===part && performance.now()-previous.when<400 && Math.hypot(p.x-previous.point.x,p.y-previous.point.y)<6){
        apply({...zone,...(part==='disc'?{hue:0,saturation:0}:part==='hue'?{hue:0}:part==='strength'?{saturation:0}:{luminance:0})});
        return;
      }
      const next=e.altKey?zone:wheelValue(zone,part,p,ring);
      apply(next);anchor.current={part,point:p,zone:next,fine:e.altKey};start.current=p;
      e.currentTarget.setPointerCapture(e.pointerId);
    }}
    onPointerMove={e=>{
      let drag=anchor.current;
      if(!drag)return;
      const p=at(e);
      if(e.altKey!==drag.fine)anchor.current=drag={part:drag.part,point:p,zone:latest.current,fine:e.altKey};
      const next=wheelValue(latest.current,drag.part,p,ring,drag);apply(next);
      if(drag.part==='hue')anchor.current={...drag,point:p,zone:next};
      if(start.current && Math.hypot(p.x-start.current.x,p.y-start.current.y)>3)start.current=null;
    }}
    onPointerUp={e=>{if(anchor.current && start.current)last.current={part:anchor.current.part,when:performance.now(),point:at(e)};anchor.current=null;}}
    onPointerCancel={()=>{anchor.current=null;last.current=null;}}>
    <defs><linearGradient id={id+'-strength'} x2="0" y2="1"><stop stopColor={'hsl('+zone.hue+' 80% 54%)'}/><stop offset="1" stopColor="white"/></linearGradient>
      <linearGradient id={id+'-light'} x2="0" y2="1"><stop stopColor="white"/><stop offset="1" stopColor="#383838"/></linearGradient></defs>
    {Array.from({length:72},(_,i)=><path key={i} d={band(hueAngle(i*5),i===71?360:hueAngle(i*5+5),r)} fill="none"
      stroke={'hsl('+(i*5+2.5)+' 88% 56%)'} strokeWidth={change?3:8} strokeLinecap="round"/>)}
    {change && <><path d={band(230,130,arc)} fill="none" stroke={'url(#'+id+'-strength)'} strokeWidth="6" strokeLinecap="round"/>
      <path d={band(-50,50,arc)} fill="none" stroke={'url(#'+id+'-light)'} strokeWidth="6" strokeLinecap="round"/>
      {tick(230-100*Math.sqrt(zone.saturation),arc,7)}{tick(50*zone.luminance,arc,7)}
      {zone.saturation>0 && tick(hue,r,7)}</>}
    <circle r={change?5:10} stroke="currentColor" strokeWidth={change?1:4} fill="none"/>
    {zone.saturation>0 && <circle cx={r*pos.x} cy={-r*pos.y} r={change?6:9} stroke="var(--accent)" strokeWidth={change?2:5} fill="var(--bg)"/>}
  </svg>;
}
