import { useEffect, useState } from 'react';
import { histogramOf, whitePosition, type Histogram } from '../canvas/histogram';
import { HistogramPlot } from '../canvas/HistogramPlot';
import { useOutput,useHDRHistogram } from '../canvas/output';
import { Disclosure } from '../controls/icons';
import { useSession } from '../state/session';
import { useSettings } from '../state/settings';
import type { FileMetadata } from '@shared/protocol';
import { tz } from '../i18n';
import type { Sample } from '../windows/Samples';

function exposureText(meta: FileMetadata | null) {
  if (!meta) return '';
  const parts = [];
  const t = meta.shutter_s;
  if (t && t > 0) parts.push(t < 1 ? '1/' + Math.round(1/t) + ' s' : Math.round(t*10)/10 + ' s');
  if (meta.aperture && meta.aperture > 0) parts.push('f/' + Math.round(meta.aperture*10)/10);
  if (meta.iso && meta.iso > 0) parts.push('ISO ' + Math.trunc(meta.iso));
  return parts.join(' · ');
}

/** Both the sample original and the live print are measured from real pixels. */
export function OutputHistogram({ sample }: {sample?: Sample}) {
  const collapsed = useSettings(s => !!s.collapsedSections.histogram);
  const toggle = useSettings(s => s.toggleSection);
  const exposure = useSession(s => exposureText(s.metadata));
  const out = useOutput(),published=useHDRHistogram();
  const hdr=sample?undefined:published;
  const [value,setValue] = useState<Histogram|null>(null);
  useEffect(()=>{
    if(collapsed)return;
    let active=true;
    setValue(null);
    async function update() {
      if(hdr)return;
      let bytes: Uint8Array;
      if(sample) {
        const img = new Image();img.src='/assets/'+sample.file;await img.decode();
        if(!active) return;
        const canvas=document.createElement('canvas');
        const scale=240/Math.max(img.naturalWidth,img.naturalHeight);
        canvas.width=Math.max(1,Math.round(img.naturalWidth*scale));canvas.height=Math.max(1,Math.round(img.naturalHeight*scale));
        const ctx=canvas.getContext('2d');if(!ctx) return;
        ctx.drawImage(img,0,0,canvas.width,canvas.height);
        bytes=new Uint8Array(ctx.getImageData(0,0,canvas.width,canvas.height).data.buffer);
      } else if(out) bytes = out.p3 ?? out.data;
      else return;
      const next=await histogramOf(bytes);if(active)setValue(next);
    }
    void update().catch(()=>{if(active)setValue(null);});
    return ()=>{active=false;};
  },[sample,out,hdr,collapsed]);
  const shown=hdr??value;
  return <section className="output-histogram">
    <button type="button" className="hist-heading" aria-expanded={!collapsed} onClick={()=>toggle('histogram')}>
      <Disclosure size={10} aria-hidden/>
      <strong>{tz('Histogram', '直方图')}</strong>
      <small aria-hidden><i className="channel-red"/>R<i className="channel-green"/>G<i className="channel-blue"/>B</small>
    </button>
    {!collapsed && <>
    <div className="hist-plot">
      {shown ? <HistogramPlot h={shown} stops={hdr?.stops} width={250} height={64}/>
        : <span>{tz('Waiting for frame', '等待读取照片')}</span>}
    </div>
    {hdr && hdr.stops > 0.05
      ? <div className="hist-scale hdr-scale" style={{gridTemplateColumns: (whitePosition(hdr.stops) * 100) + '% 1fr'}}>
          <small>SDR</small><small title={Number((2 ** hdr.stops).toFixed(2)) + '×'}>HDR</small>
        </div>
      : <div className="hist-scale"><small>0</small><small>128</small><small>255</small></div>}
    {!sample && exposure && <div className="hist-exposure">{exposure}</div>}
    </>}
  </section>;
}
