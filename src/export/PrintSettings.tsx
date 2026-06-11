import {useEffect,useState} from 'react';
import {paperPresets,defaultPapers,type PaperPreset} from '../library/recipes';
import {platform} from '../platform';
import { tz } from '../i18n';
import { DEFAULT_LAYOUT, DEFAULT_SIZE, localPrintUnit, measureText, modeOfSize, papers, typedMeasure } from './printLayout';
import type { EdgeLimits, PrintLayout } from './printLayout';
import type { ExportRecipe, SizeMode } from './recipes';

export function PrintSettings({recipe:r, edit,limits}:{recipe:ExportRecipe;edit:(patch:Partial<ExportRecipe>)=>void;limits?:EdgeLimits}) {
  const l=r.sheet;
  const [presets,setPresets]=useState<PaperPreset[]>(defaultPapers);
  const [last,setLast]=useState<{layout:PrintLayout;ppi:number}>();
  const [name,setName]=useState('');
  useEffect(()=>{let live=true;void Promise.all([paperPresets(),platform().storeRead('Print','last.json')]).then(([rows,saved])=>{
    if(live){setPresets(rows);if(saved)setLast(saved as typeof last);}
  });return ()=>{live=false;};},[]);
  async function savePaper(){
    if(!l||!name.trim())return;
    const next=[...presets,{id:crypto.randomUUID(),name:name.trim(),layout:l,ppi:r.ppi??300}];
    await platform().storeWrite('Print','recipes.json',next);setPresets(next);setName('');
  }
  const sheet=(patch:Partial<PrintLayout>)=>edit({sheet:{...(l??DEFAULT_LAYOUT),...patch}});
  function number(label:string, value:number, min:number, max:number, set:(v:number)=>void, step=1,disabled=false) {
    return <label className="row"><span className="row-label">{label}</span>
      <input key={String(value)} className="unit-field" type="number" min={min} max={max} step={step} disabled={disabled}
        defaultValue={value} onBlur={e=>{const n=e.currentTarget.valueAsNumber; if(!Number.isFinite(n)){e.currentTarget.value=String(value);return;}
          const clamped=Math.max(min,Math.min(max,step===1?Math.round(n):n));e.currentTarget.value=String(clamped);if(n!==value)set(clamped);}}
        onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur();}}/></label>;
  }
  const unit=l ? l.unit??'mm' : r.printUnit??localPrintUnit();
  function measure(label:string,value:number,min:number,max:number,set:(n:number)=>void,optional=false) {
    return <label className="row"><span className="row-label">{label} ({unit})</span>
      <input key={unit+':'+value} className="unit-field" type="text" inputMode="decimal"
        defaultValue={measureText(value,unit,optional)} onBlur={e=>{
          const next=typedMeasure(e.currentTarget.value,value,unit,min,max,optional);
          e.currentTarget.value=measureText(next,unit,optional);
          if(next!==value)set(next);
        }} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur();}}/></label>;
  }
  const units=<label className="row"><span className="row-label">{tz('Units','单位')}</span><select value={unit} onChange={e=>{
    const val=e.target.value as 'mm'|'cm'|'in';if(l)sheet({unit:val});else edit({printUnit:val});
  }}><option value="mm">mm</option><option value="cm">cm</option><option value="in">in</option></select></label>;
  const sizing=modeOfSize(r);
  const orientations = {auto:tz('Auto','自动'),portrait:tz('Portrait','纵向'),landscape:tz('Landscape','横向')};
  return <>
    <label className="row"><span className="row-label">{tz('Mode','模式')}</span><select value={l?'sheet':'file'} onChange={e=>{
      if(e.target.value==='file')edit({sheet:undefined});
      else edit({sheet:last?.layout??DEFAULT_LAYOUT,ppi:last?.ppi??r.ppi,format:r.format==='png'||r.format==='tiff'?'tiff':'jpeg',bitDepth:r.format==='png'||r.format==='tiff'?16:8});
    }}><option value="file">{tz('File','文件')}</option><option value="sheet">{tz('Print layout','打印版式')}</option></select></label>
    {r.macDestination==='Photos' && <p>{tz('Original Mac destination','原 Mac 目的地')} · {r.macDestination} · {tz('Browser download','浏览器下载')}</p>}
    {l ? <>
      <label className="row">{tz('Print recipe','打印配方')}<select value="" onChange={e=>{
        const selected=presets.find(p=>p.id===e.target.value);if(selected)edit({sheet:selected.layout,ppi:selected.ppi});
      }}><option value="">{tz('Choose a recipe','选择配方')}</option>{presets.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      <div className="row"><input aria-label={tz('Recipe name','配方名称')} value={name} onChange={e=>setName(e.target.value)}/>
        <button className="btn" disabled={!name.trim()} onClick={()=>void savePaper()}>{tz('Save print recipe','保存打印配方')}</button></div>
      <label className="row"><span className="row-label">{tz('Paper','纸张')}</span><select value={l.paper} onChange={e=>sheet({paper:e.target.value as PrintLayout['paper']})}>
        {Object.keys(papers).map(p=><option key={p}>{p}</option>)}<option value="custom">{tz('Custom','自定义')}</option></select></label>
      {units}
      {l.paper==='custom' && <>{measure(tz('Width','宽度'),l.widthMM,1,10000,v=>sheet({widthMM:v}))}
        {measure(tz('Height','高度'),l.heightMM,1,10000,v=>sheet({heightMM:v}))}</>}
      <label className="row"><span className="row-label">{tz('Orientation','方向')}</span><select value={l.orientation} onChange={e=>sheet({orientation:e.target.value as PrintLayout['orientation']})}>
        {Object.entries(orientations).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
      <label className="row"><input type="checkbox" checked={l.linked??false} onChange={e=>{const m=l.margins.top;
        sheet({linked:e.target.checked,...(e.target.checked?{margins:{top:m,right:m,bottom:m,left:m}}:{})});
      }}/>{tz('Link margins','联动边距')}</label>
      {(['top','right','bottom','left'] as const).map((s,i)=><div key={s}>{measure([tz('Top margin','上边距'),tz('Right margin','右边距'),tz('Bottom margin','下边距'),tz('Left margin','左边距')][i]!,
        l.margins[s],0,1000,v=>sheet({margins:l.linked?{top:v,right:v,bottom:v,left:v}:{...l.margins,[s]:v}}))}</div>)}
      {measure(tz('Photo border','照片边框'),l.border,0,50,v=>sheet({border:v}))}
      <label className="row"><span className="row-label">{tz('Placement','放置')}</span><select value={l.placement} onChange={e=>sheet({placement:e.target.value as PrintLayout['placement']})}>
        <option value="fit">{tz('Fit','适合')}</option><option value="fill">{tz('Fill','填满')}</option></select></label>
      <label className="row"><span className="row-label">{tz('Position','位置')}</span><select value={l.position} onChange={e=>sheet({position:Number(e.target.value)})}>
        {[tz('Top left','左上'),tz('Top centre','上中'),tz('Top right','右上'),tz('Centre left','左中'),tz('Centre','居中'),tz('Centre right','右中'),tz('Bottom left','左下'),tz('Bottom centre','下中'),tz('Bottom right','右下')].map((v,i)=><option value={i} key={i}>{v}</option>)}</select></label>
    </> : r.format!=='di' && <>
      <label className="row"><span className="row-label">{tz('Image size','图像尺寸')}</span><select value={sizing} onChange={e=>edit({sizeMode:e.target.value as SizeMode})}>
        {Object.entries({full:tz('Original size','原始尺寸'),long:tz('Long edge','长边'),short:tz('Short edge','短边'),mp:tz('Megapixels','百万像素'),preview:tz('Preview size','预览尺寸'),print:tz('Print size','打印尺寸')}).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
      {sizing==='long' && number(tz('Long edge (px)','长边（px）'),Math.min(limits?.long??99999,Math.max(16,r.longEdge||DEFAULT_SIZE.long)),
        16,limits?.long??99999,v=>edit({longEdge:v}),1,!limits)}
      {sizing==='short' && number(tz('Short edge (px)','短边（px）'),Math.min(limits?.short??99999,Math.max(16,r.shortEdge??DEFAULT_SIZE.short)),
        16,limits?.short??99999,v=>edit({shortEdge:v}),1,!limits)}
      {sizing==='mp' && number(tz('Megapixels','百万像素'),r.megapixels??DEFAULT_SIZE.mp,0.01,150,v=>edit({megapixels:v}),0.01)}
      {sizing==='print' && <>{units}{measure(tz('Width','宽度'),r.printWidthMM??254,1,10000,v=>edit({printWidthMM:v}),true)}
        {measure(tz('Height','高度'),r.printHeightMM??203.2,1,10000,v=>edit({printHeightMM:v}),true)}</>}
      {sizing!=='print' && <label className="row"><input type="checkbox" checked={!!r.tagResolution} onChange={e=>edit({tagResolution:e.target.checked})}/>
        {tz('Tag print resolution','写入打印分辨率')}</label>}
    </>}
    {(l || sizing==='print' || r.tagResolution) && r.format!=='di' && number('PPI',r.ppi??300,72,1200,v=>edit({ppi:v}))}
  </>;
}
