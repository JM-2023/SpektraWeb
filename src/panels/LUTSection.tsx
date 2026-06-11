import { useEffect, useRef, useState } from 'react';
import { PillMenu, ScrubSlider, Section, ToggleRow } from '../controls/controls';
import { t, tz } from '../i18n';
import type { Encoding, LUTReference } from '../lut/cube';
import { importLUT, listTables, onTablesChanged, type LUTItem } from '../lut/library';
import {useSettings} from '../state/settings';
import { setAdjustments, useSession } from '../state/session';

export function LUTSection() {
  const reference = useSession(s => s.sidecar.adjustments.lut);
  const defaultHDR=useSettings(s=>s.hdrByDefault);
  const hdr=useSession(s=>(s.sidecar.hdr ?? defaultHDR) && !s.sidecar.filmOff);
  const [items,setItems] = useState<LUTItem[]>([]);
  const [encoding,setEncoding] = useState<Encoding>('srgb');
  const [error,setError] = useState(''), [loading,setLoading] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let alive=true;
    const refresh=()=>void listTables().then(rows=>{if(alive)setItems(rows);}).catch(e=>{if(alive)setError(String(e));});
    refresh();const stop=onTablesChanged(refresh);return ()=>{alive=false;stop();};
  }, []);
  const choose = (item?: LUTItem) => setAdjustments(a => ({
    ...a, lut: item ? {id: item.id,name:item.name,on:true,intensity:100} : undefined,
  }));
  const change = (patch:Partial<LUTReference>) => setAdjustments(a => ({
    ...a, lut: a.lut ? {...a.lut,...patch} : undefined,
  }));
  const current = items.find(i=>i.id===reference?.id);
  const options = [
    {value:'',label:tz('None','无')},
    ...(reference && !current ? [{value:reference.id,label:tz('Missing','缺失') + ' · ' + reference.name,disabled:true}] : []),
    ...items.map(i=>({value:i.id,label:i.name})),
  ];
  async function importFile(file:File) {
    setLoading(true); setError('');
    try {
      const item = await importLUT(file,encoding);
      setItems(await listTables()); choose(item);
    } catch(e) {setError((e as Error).message);}
    finally { setLoading(false); }
  }
  return <Section id="lut" title="LUT" resetHelp={t('helpReset')} onReset={()=>choose()}>
    <PillMenu label={tz('Colour table','颜色查找表')} options={options} value={reference?.id ?? ''} fill
      onChange={id=>choose(items.find(i=>i.id===id))} />
    {reference && hdr && <p role="status">{tz('The LUT is paused while HDR is on. Turn HDR off to restore it.','启用 HDR 时暂停 LUT，关闭 HDR 后恢复。')}</p>}
    {reference && <>
      <ToggleRow label={tz('Apply LUT','应用 LUT')} on={reference.on} disabled={!current} onChange={on=>change({on})}/>
      <ScrubSlider label={tz('Intensity','强度')} value={reference.intensity} range={[0,100]} zero={100} snap={1}
        format={v=>Math.round(v)+' %'} disabled={!reference.on || !current} onChange={intensity=>change({intensity})}/>
    </>}
    <PillMenu label={tz('Import encoding','导入编码')} options={[
      {value:'srgb',label:'sRGB'}, {value:'displayP3',label:'Display P3'}, {value:'rec709',label:'Rec. 709'},
    ]} value={encoding} onChange={setEncoding}/>
    <input ref={input} type="file" hidden accept=".cube" aria-label={tz('3D LUT file','3D LUT 文件')}
      onChange={e=>{const file=e.target.files?.[0]; e.target.value=''; if(file) void importFile(file);}}/>
    <button className="btn" disabled={loading} onClick={()=>input.current?.click()}>{loading ? tz('Importing…','正在导入…') : tz('Import .cube…','导入 .cube…')}</button>
    {error && <p className="lut-error" role="alert">{error}</p>}
  </Section>;
}
