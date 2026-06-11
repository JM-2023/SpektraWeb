import { memo, useMemo } from 'react';
import type { CurveChannel } from '@shared/curves';
import { histogramDisplay, whitePosition, type Histogram } from './histogram';

const channels = ['red', 'green', 'blue'] as const;
const colors = {red: 'var(--hist-r)', green: 'var(--hist-g)', blue: 'var(--hist-b)'};

function path(row: Float32Array, width: number, height: number, closed = false) {
  const dx = width / (row.length - 1);
  let d = closed ? 'M0 ' + height + ' L' : 'M';
  for (let i = 0; i < row.length; i++) {
    const y = height - row[i]! * (height - 2);
    d += (i ? ' L' : '') + (i * dx).toFixed(2) + ' ' + y.toFixed(2);
  }
  return closed ? d + ' L' + width + ' ' + height + ' Z' : d;
}

interface PlotProps {
  h: Histogram;
  width: number;
  height: number;
  stops?: number;
}

/** The output panel and the Edit curve use the same display transform. */
export const HistogramRows = memo(function HistogramRows(
  {h, width, height, stops = 0, channel}: PlotProps & {channel?: CurveChannel},
) {
  const rows = useMemo(() => histogramDisplay(h, stops), [h, stops]);
  const single = channel && channel !== 'rgb' && channel !== 'luma' ? channel : undefined;
  return <g pointerEvents="none" strokeLinejoin="round">
    {single
      ? <path d={path(rows[single], width, height, true)} fill={colors[single]} fillOpacity={0.22}/>
      : <path d={path(rows.luma, width, height, true)} fill="var(--dim)" fillOpacity={channel ? 0.4 : 0.55}/>}
    {channel !== 'luma' && channels.map(c => (!single || single === c) &&
      <path key={c} d={path(rows[c], width, height)} fill="none" stroke={colors[c]}
        strokeOpacity={channel ? 0.8 : 0.9} strokeWidth={channel ? 1 : 1.1}/>)}
  </g>;
});

export function HistogramPlot({h, width, height, stops = 0}: PlotProps) {
  const white = whitePosition(stops) * width;
  const marks: number[] = [];
  for (let i = 1; i < stops - 0.01; i++) marks.push(white + i * (width - white) / stops);
  return <svg className="histogram" viewBox={'0 0 ' + width + ' ' + height} preserveAspectRatio="none" data-testid="histogram">
    {white < width && <rect x={white} width={width - white} height={height} fill="black" opacity={0.16}/>}
    <g stroke="var(--rule)" strokeWidth={0.5}>
      {marks.map(x => <line key={x} x1={x} x2={x} y2={height} opacity={0.8}/>)}
      {[1, 2, 3].map(i => <line key={i} x1={white * i / 4} x2={white * i / 4} y2={height}/>)}
      {[1, 2].map(i => <line key={i} y1={height * i / 3} y2={height * i / 3} x2={width}/>)}
    </g>
    <HistogramRows h={h} width={width} height={height} stops={stops}/>
    {white < width && <line x1={white} x2={white} y2={height} stroke="var(--text)" strokeWidth={0.75} opacity={0.55}/>}
  </svg>;
}
