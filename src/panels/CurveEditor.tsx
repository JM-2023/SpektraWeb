// Develop and Edit share the same curve gestures. Their axes and histogram sources differ.
import * as ContextMenu from '@radix-ui/react-context-menu';
import { useId, useMemo, useRef, useState } from 'react';
import { type CurveChannel, type CurveSet, channelEvaluator, movePoint, removePoint } from '@shared/curves';
import { type CurveHistogram, hdrWords, nearPoint, pressCurve, sceneRow } from './curvePlot';
import { beginGesture } from '../state/session';
import { useHDRHistogram, useOutput } from '../canvas/output';
import { computeHistogram } from '../canvas/histogram';
import { HistogramRows } from '../canvas/HistogramPlot';
import { t, tz } from '../i18n';

const S = 200;
const stroke: Record<CurveChannel, string> = {
  rgb: 'var(--text)', luma: 'var(--hist-y)', red: 'var(--hist-r)', green: 'var(--hist-g)', blue: 'var(--hist-b)',
};
function sceneHistogram(h: CurveHistogram, channel: CurveChannel, curves: CurveSet, exposure: number, exact: boolean) {
  const row = sceneRow(h, curves, channel, exposure, exact);
  if (!row?.length) return '';
  const unit = (i: number) => (h.lo_ev + (i + 0.5) / row.length * (h.hi_ev - h.lo_ev) + exposure + 8) / 16;
  const peak = Math.max(0, ...row.map((v,i) => unit(i) >= 0 && unit(i) <= 1 ? v : 0));
  if (!peak) return '';
  return 'M' + unit(0)*S + ' ' + S + row.map((v,i) => ' L' + unit(i)*S + ' ' + (S - Math.sqrt(Math.max(v,0)/peak)*S*0.92)).join('') + ' L' + unit(row.length-1)*S + ' ' + S + ' Z';
}

function HDRLine() {
  const h = useHDRHistogram();
  if (h?.crossing === undefined) return null;
  const x = Math.round(h.crossing * S) + 0.5;
  const label = hdrWords(h.y);
  const fits = S - x >= label.length * 6.1 + 8;
  return <g pointerEvents="none" data-testid="curve-hdr-line">
    <rect x={x} width={Math.max(0, S - x)} height={S} fill="var(--text)" opacity={0.05}/>
    <line x1={x} x2={x} y2={S} stroke="var(--text)" strokeOpacity={0.7}/>
    <text x={x + (fits ? 4 : -4)} y={4} dominantBaseline="hanging" textAnchor={fits ? 'start' : 'end'}
      fontFamily="var(--font-mono)" fontSize={10} fontWeight={500} fill="var(--secondary-text)">{label}</text>
  </g>;
}

export function CurveEditor({channel, curves, change, decode, parametric, histogram, medium, exposure, exact}: {
  channel: CurveChannel; curves: CurveSet; change: (fn: (c: CurveSet) => CurveSet) => void;
  decode: boolean; parametric: boolean; histogram?: CurveHistogram; medium?: { shadow_ev: number; highlight_ev: number }; exposure: number; exact: boolean;
}) {
  const curve = curves[channel];
  const evaluate = channelEvaluator(curves, channel);
  const out = useOutput();
  const clipId = useId();
  const ref = useRef<SVGSVGElement>(null);
  const drag = useRef<number | null>(null);
  const offset = useRef({x:0,y:0});
  const [menuPoint, setMenuPoint] = useState(-1);
  const [selected, select] = useState<number | null>(null);
  const [readout, setReadout] = useState('');
  const at = (e: {clientX:number;clientY:number}) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: 1 - (e.clientY - r.top) / r.height };
  };
  const set = (fn: (c: typeof curve) => typeof curve) => change(s => ({...s, [channel]: fn(s[channel])}));
  const value = (n: number) => decode ? ((Math.max(0, Math.min(1,n))*16 - 8).toFixed(1) + ' EV') : String(Math.round(Math.max(0,Math.min(1,n))*255));
  const show = (x: number, y: number) => setReadout(t('curveInput') + ' ' + value(x) + '   ' + t('curveOutput') + ' ' + value(y));
  const remove = (i: number) => { if (i > 0 && i < curve.points.length-1) {set(c => removePoint(c,i)); select(null); setReadout('');} };
  const shift = histogram?.exposure_ev ?? exposure;
  const hist = useMemo(() => decode && histogram ? sceneHistogram(histogram, channel, curves, shift, exact) : '',
    [decode, histogram, channel, curves, shift, exact]);
  const pixels = !decode && out ? out.p3 ?? out.data : undefined;
  const picture = useMemo(() => pixels && computeHistogram(pixels), [pixels]);
  const line = Array.from({length:129}, (_,i) => (i?'L':'M') + i*S/128 + ' ' + (1-evaluate(i/128))*S).join(' ');
  const left = medium ? (medium.shadow_ev+shift+8)*S/16 : 0;
  const right = medium ? (medium.highlight_ev+shift+8)*S/16 : S;
  return <div>
    <ContextMenu.Root><ContextMenu.Trigger asChild><svg ref={ref} tabIndex={0} role="group" aria-label={decode ? tz('Decode curve plot','解码曲线图') : t('sectionCurve')}
      className="plot curve-plot" viewBox={'0 0 '+S+' '+S} data-testid={decode?'decode-curve-editor':'curve-editor'}
      onPointerDown={e => {
        if(parametric || e.button!==0) return;
        const press = pressCurve(curve, at(e), e.currentTarget.getBoundingClientRect());
        if (!press) {
          drag.current = null;
          select(null);
          setReadout('');
          return;
        }
        beginGesture(true);
        if (press.curve !== curve) set(() => press.curve);
        offset.current = press.offset;
        ref.current!.focus();
        ref.current!.setPointerCapture(e.pointerId);
        show(...press.curve.points[press.index]!);
        drag.current = press.index;
        select(press.index);
      }}
      onPointerMove={e => {
        const p=at(e), i=drag.current;
        if(i===null) { if(selected==null) show(p.x,evaluate(p.x)); return; }
        const x = p.x + offset.current.x, y = p.y + offset.current.y;
        if ((x < -0.2 || x > 1.2 || y < -0.2 || y > 1.2) && i > 0 && i < curve.points.length-1) {
          remove(i); drag.current = null; return;
        }
        set(c=>movePoint(c,i,x,y)); show(x,y);
      }}
      onPointerUp={()=>{drag.current=null;}}
      onPointerCancel={()=>{drag.current=null;}}
      onContextMenuCapture={e => setMenuPoint(parametric ? -1 : nearPoint(curve, at(e), e.currentTarget.getBoundingClientRect(), 10))}
      onKeyDown={e => {
        if(parametric || selected==null) return;
        if(e.key==='Delete'||e.key==='Backspace'){e.preventDefault();e.stopPropagation();remove(selected);}
      }}
    >
      {[0.25,0.5,0.75].map(g=><g key={g} stroke="var(--plot-grid)" strokeWidth={0.5}>
        <line x1={g*S} x2={g*S} y1={0} y2={S}/><line y1={g*S} y2={g*S} x1={0} x2={S}/></g>)}
      {hist && <path d={hist} fill={stroke[channel]} fillOpacity={0.18}/>}
      {picture && <HistogramRows h={picture} width={S} height={S} channel={channel}/>}
      {!decode && <HDRLine/>}
      {decode && medium && <>
        <clipPath id={clipId}><rect x={left} width={Math.max(0,right-left)} height={S}/></clipPath>
        {hist && <path d={hist} clipPath={'url(#'+clipId+')'} fill={stroke[channel]} fillOpacity={0.32}/>}
        {[left,right].map((x,i)=><line key={i} x1={x} x2={x} y1={0} y2={S} stroke="var(--latitude-inside)" strokeWidth={0.7}/>)}
      </>}
      <line x1={0} x2={S} y1={S} y2={0} stroke="var(--plot-mid-grey)" strokeWidth={0.5}/>
      <path d={line} fill="none" stroke={stroke[channel]} strokeWidth={1.3}/>
      {!parametric && curve.points.map(([x,y],i)=><rect key={i} x={x*S-2.5} y={(1-y)*S-2.5} width={5} height={5}
        fill={selected===i?stroke[channel]:'var(--card)'} stroke={stroke[channel]} strokeWidth={1}/>)}
    </svg></ContextMenu.Trigger>
      {!parametric && menuPoint > 0 && menuPoint < curve.points.length-1 &&
        <ContextMenu.Portal><ContextMenu.Content className="menu"><ContextMenu.Item className="menu-item" onSelect={() => remove(menuPoint)}>
          {tz('Delete point','删除控制点')}</ContextMenu.Item></ContextMenu.Content></ContextMenu.Portal>}
    </ContextMenu.Root>
    {decode && <div className="curve-axis num"><span>−8 EV</span><span>0</span><span>+8 EV</span></div>}
    <div className="caption num">{readout || ' '}</div>
  </div>;
}
