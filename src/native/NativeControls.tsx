import {useLensFiles,ImportedLensProfiles} from './ImportedLensProfiles';
import './native.css';
import { useEffect, useRef, useState } from 'react';
import type {DecodeSettings} from '@shared/sidecar';
import type {FileMetadata} from '@shared/protocol';
import {ExposureButton} from './ExposurePreview';
import { fitted, moved, outputSize, straightened, type Size, type Geometry } from '@shared/geometry';
import { filmGates } from './film';
import { useI18n } from '../i18n';
import { setDecode, setParams, updateEdit, useSession, sessionStore } from '../state/session';
import { importFiles, acceptedFiles } from '../platform/library';
import { isRawPath } from '@shared/whiteBalance';
import { host } from '../host/client';
import { balanceOf, centered, exposureStops, orientPlacement, shareOf, type ExposurePair, type Placement } from './options';
import {openComposition,sourceEdit,sourceSize} from '../library/compositions';
import {mayChange,removeExposure,replaceExposure,secondDecode,setFrameDate,swapExposures} from '../library/pieceEdit';
import type {Side} from './pairPrint';
import {exposeFilmWithFrame} from './pairPrint';

function DiffusionFilter() {
  const {tz} = useI18n();
  const opts = useSession(s=>s.sidecar.params.nativeOptions);
  const set = (change:Record<string,string|number|boolean>) => setParams(p=>({...p,nativeOptions:{...p.nativeOptions,...change}}));
  return <><label>{tz('Diffusion filter','柔光滤镜')}<select value={opts?.diffusion_filter_active ? String(opts.diffusion_filter_family ?? 'black_pro_mist') : ''}
    onChange={e=>set({diffusion_filter_active:!!e.target.value,...(e.target.value ? {diffusion_filter_family:e.target.value} : {})})}>
    <option value="">{tz('Off','关闭')}</option>
    <option value="black_pro_mist">{tz('Black Mist','黑柔')}</option><option value="pro_mist">{tz('White Mist','白柔')}</option>
    <option value="glimmerglass">{tz('Glimmer','闪柔')}</option><option value="cinebloom">{tz('Bloom','晕柔')}</option>
  </select></label>
  {opts?.diffusion_filter_active && <label>{tz('Strength','强度')}<select value={Number(opts.diffusion_filter_strength ?? .5)} onChange={e=>set({diffusion_filter_strength:Number(e.target.value)})}>
    {[.125,.25,.5,1,2].map(v=><option key={v} value={v}>{v<1 ? '1/'+1/v : v}</option>)}
  </select></label>}</>;
}

function PairLatitude() {
  const {tz} = useI18n();
  const right = useSession(s => s.sidecar.params.placementIsRight);
  return <label>{tz('Edit scene placement for', '调整场景宽容度的画面')}<select value={right ? 'right' : 'left'}
    onChange={e => setParams(p => ({...p, placementIsRight:e.target.value === 'right',
      sceneLatitude:p.sceneLatitudeOther, sceneLatitudeOther:p.sceneLatitude}))}>
    <option value="left">{tz('First position', '第一格位置')}</option><option value="right">{tz('Second position', '第二格位置')}</option>
  </select></label>;
}

type Lens = {maker:string; model:string; distortion:boolean; vignetting:boolean; tca:boolean};
function LensCorrection({other}:{other?:ExposurePair}) {
  const {tz} = useI18n();
  const main=useSession(s=>s.sidecar.decode),facts=useSession(s=>s.metadata);
  const decode=other?secondDecode(other):main;
  const [otherFacts,setFacts]=useState<FileMetadata|null>(null);
  const metadata=other?otherFacts:facts;
  const setLens=(fn:(d:DecodeSettings)=>DecodeSettings)=>setDecode(d=>{
    const pair=d.exposurePair;
    if(!other)return fn(d);
    if(!pair||other.second!==pair.second)return d;
    return {...d,exposurePair:{...pair,secondDecode:fn(secondDecode(pair)),secondTemperature:undefined,secondTint:undefined}};
  });
  const files=useLensFiles();
  const [systemLenses,setLenses] = useState<Lens[]>([]);
  const imported=files.flatMap(f=>f.variants).map(v=>({maker:v.maker, model:v.name, distortion:v.entries.some(e=>!!e.geometry.k.length),
    vignetting:v.entries.some(e=>!!e.falloff),tca:v.entries.some(e=>!!(e.red||e.blue))}));
  const lenses=[...new Map([...systemLenses,...imported].map(l=>[l.maker+'/'+l.model,l])).values()];
  const [opened,setOpened] = useState(false);
  const [error,setError] = useState('');
  useEffect(()=>{
    setFacts(null);
    if(!other?.second||!opened)return;
    let current=true;
    host().probe(other.second).then(v=>{if(current)setFacts(v.metadata??null);}).catch(()=>{});
    return ()=>{current=false;};
  },[other?.second,opened]);
  const make = metadata?.make ?? '', model = metadata?.model ?? '';
  useEffect(() => {
    if (!opened || !decode.lensCorrection) return;
    let current = true;
    setLenses([]); setError('');
    host().transport.request('lenses',{make,model}).then(reply => {
      if (current) setLenses((reply.result as {lenses:Lens[]}).lenses);
    }).catch(err => {if (current) setError(err.message);});
    return () => { current = false; };
  },[opened,decode.lensCorrection,make,model]);
  const key = (lens:Lens) => lens.maker + '/' + lens.model;
  const selected = lenses.find(l => key(l) === decode.lensProfile?.key);
  return <details onToggle={e => setOpened(e.currentTarget.open)}><summary>{tz('Lens correction','镜头校正')}</summary>
    <div className="native-body"><label><input type="checkbox" checked={decode.lensCorrection} onChange={e => setLens(d => ({...d,lensCorrection:e.target.checked}))}/>{tz('Correct lens','启用镜头校正')}</label>
      {decode.lensCorrection && <>
        <label>{tz('Profile','配置文件')}<select value={decode.lensProfile?.key ?? ''} onChange={e => {
          const lens = lenses.find(item => key(item) === e.target.value);
          setLens(d => ({...d,lensProfile:lens ? {key:key(lens),name:lens.model,maker:lens.maker} : undefined}));
        }}>
          <option value="">{tz('Automatic','自动')}{metadata?.lens ? ' · '+metadata.lens : ''}</option>
          {decode.lensProfile && !selected && <option value={decode.lensProfile.key}>{decode.lensProfile.name}</option>}
          {lenses.map(l => <option key={key(l)} value={key(l)}>{l.maker} · {l.model}</option>)}
        </select></label>
        {(['lensDistortion','lensLightFalloff'] as const).map((k,i) => <label key={k}>{i ? tz('Light falloff','光衰减') : tz('Distortion','畸变')} {decode[k] ?? (i ? 0 : 100)}%
          <input type="range" min="0" max="100" value={decode[k] ?? (i ? 0 : 100)} disabled={selected && !(i ? selected.vignetting : selected.distortion)}
            onChange={e => setLens(d => ({...d,[k]:Number(e.target.value)}))}/></label>)}
        <label><input type="checkbox" checked={decode.lensHideDistortedAreas ?? true} onChange={e => setLens(d => ({...d,lensHideDistortedAreas:e.target.checked}))}/>{tz('Hide distorted areas','隐藏畸变区域')}</label>
        <label><input type="checkbox" checked={decode.lensChromaticAberration ?? true} disabled={selected && !selected.tca} onChange={e => setLens(d => ({...d,lensChromaticAberration:e.target.checked}))}/>{tz('Chromatic aberration','色差')}</label>
        <ImportedLensProfiles/>
        {error && <p role="alert">{error}</p>}
      </>}
    </div></details>;
}

function GatePlacement({path}: {path:string}) {
  const {tz} = useI18n();
  const edge = useSession(s => s.sidecar.params.filmEdge);
  const photo = useSession(s => s.sidecar.geometry);
  const [source,setSource] = useState<Size|null>(null);
  useEffect(() => {
    let current = true;
    host().probe(path).then(info => {if (current) setSource(info);}).catch(() => {});
    return () => {current = false;};
  },[path]);
  const gate = filmGates[edge.format];
  if (!source || !gate) return null;
  const ratio = (edge.turn + photo.quarterTurns) % 2 ? gate[1] / gate[0] : gate[0] / gate[1];
  const aspect = source.width/source.height, width = Math.min(1,ratio/aspect), height = Math.min(1,aspect/ratio);
  const shape = {x:(1-width)/2,y:(1-height)/2,width,height};
  const base = straightened({...photo,angle:0,crop:shape,intendedSize:null},photo.angle,source);
  const kept = edge.framing;
  const crop = kept && Math.abs(kept.crop.width*aspect/kept.crop.height/ratio-1)<.01
    ? straightened({...photo,crop:kept.crop,angle:kept.angle,intendedSize:kept.intendedSize},photo.angle,source) : base;
  const zoom = base.crop.width/crop.crop.width;
  const set = (framing:Geometry|null) => setParams(p => ({...p,filmEdge:{...p.filmEdge,framing}}));
  const position = (axis:'x'|'y',dim:'width'|'height') => crop.crop[dim] < .999999 ? crop.crop[axis]/(1-crop.crop[dim]) : .5;
  return <details><summary>{tz('Gate framing','片门构图')}</summary><div className="native-body">
    <label>{tz('Film direction','胶片方向')}<select value={edge.turn} onChange={e => setParams(p=>({...p,filmEdge:{...p.filmEdge,turn:Number(e.target.value),framing:edge.turn%2===Number(e.target.value)%2 ? edge.framing : null}}))}>
      <option value={0}>{tz('Across','横向走片')}</option><option value={1}>{tz('Down','向下走片')}</option>
      <option value={2}>{tz('Back across','反向横向走片')}</option><option value={3}>{tz('Up','向上走片')}</option></select></label>
    <label>{tz('Enlargement','放大')} {zoom.toFixed(2)}×<input type="range" min="1" max={Math.max(4,zoom)} step=".01" value={zoom} onChange={e => {
      const width=base.crop.width/Number(e.target.value),height=base.crop.height/Number(e.target.value);
      const x=crop.crop.x+(crop.crop.width-width)/2,y=crop.crop.y+(crop.crop.height-height)/2;
      const next = moved({...crop,crop:{x,y,width,height},intendedSize:{width,height}}, {x:0,y:0},source);
      set(fitted(next,source));
    }}/></label>
    {(['x','y'] as const).map((axis,i) => {const dim = i ? 'height' : 'width';
      return <label key={axis}>{i ? tz('Vertical position','垂直位置') : tz('Horizontal position','水平位置')}
        <input type="range" min="0" max="1" step=".01" value={position(axis,dim)} disabled={crop.crop[dim]>=.999999}
          onChange={e => set(moved(crop,{x:0,y:0,[axis]:Number(e.target.value)*(1-crop.crop[dim])-crop.crop[axis]},source))}/></label>;
    })}
    <button className="btn" disabled={!edge.framing} onClick={()=>set(null)}>{tz('Reset framing','重置片门构图')}</button>
  </div></details>;
}

export function NativeControls() {
  const { tz } = useI18n();
  const scene = useSession(s => s.sidecar.decode);
  const filmOff = useSession(s => !!s.sidecar.filmOff);
  const kind = useSession(s => s.frameKind);
  const ready = useSession(s => !!s.engineSession);
  const frames = useSession(s => s.frames);
  const selection = useSession(s => s.selection);
  const composition=frames.find(e=>e.path===selection)?.composition;
  const [error, setError] = useState('');
  const chooseVersion = useRef(0);
  const [mode, setMode] = useState<'pair' | 'double'>('pair');
  const pair = scene.exposurePair;
  const onStrip = useSession(s => s.sidecar.params.filmEdge.active);
  const activeMode = pair?.mode ?? mode;
  const firstPath=pair?.first??composition?.first??selection;
  const backActive=useSession(s=>s.sidecar.params.dateBack.active);
  const secondSettings=pair?secondDecode(pair):undefined;
  function apply(p: ExposurePair | undefined) { setDecode(d => ({ ...d, exposurePair: p })); }
  function current(version:number){
    const state=sessionStore.getState(),p=state.sidecar.decode.exposurePair;
    return version===chooseVersion.current && state.selection===selection && p?.first===pair?.first &&
      p?.second===pair?.second && p?.empty===pair?.empty;
  }
  async function choose(side:Side,path:string) {
    const version=++chooseVersion.current;
    if(!path){if(!composition)apply(undefined);return;}
    try{
      if(!selection || sessionStore.getState().selection!==selection)return;
      if(!pair){await openComposition(selection,path,activeMode,true);setError('');return;}
      if(!mayChange(pair,side))return;
      const photo=await sourceEdit(path);
      if(photo.decode.exposurePair)throw Error(tz('Choose two single photographs.','请选择两张独立照片。'));
      const size=await sourceSize(path,photo);
      if(!current(version))return;
      updateEdit(edit=>replaceExposure(edit,side,path,photo,size),tz('Replace photograph','替换照片'));
      setError('');
    }catch(e){if(current(version))setError((e as Error).message);}
  }
  async function swap(){
    if(!pair?.first || pair.empty)return;
    const version=++chooseVersion.current;
    try{
      const [a,b]=await Promise.all([host().probe(pair.first),host().probe(pair.second)]);
      if(!current(version))return;
      updateEdit(edit=>swapExposures(edit,a,b),tz('Swap top and bottom','交换上下层'));
      setError('');
    }catch(e){if(current(version))setError((e as Error).message);}
  }
  function picker(side:Side){
    const bottom=side==='first',empty=pair?.empty===side,locked=pair&&!mayChange(pair,side);
    const other=bottom?pair?.second:firstPath,value=empty?'':bottom?firstPath:pair?.second;
    const candidates=new Set([...frames.filter(f=>!f.composition).map(f=>f.path),value,other]);
    return <div className="native-body">
      <label htmlFor={'spk-pair-'+side}>{bottom?tz('First photograph','第一张照片'):tz('Second photograph','第二张照片')}</label>
      <select id={'spk-pair-'+side} disabled={locked} value={value??''} onChange={e=>void choose(side,e.target.value)}>
        {empty?<option value="">{tz('Empty layer','空白图层')}</option>:!composition&&<option value="">{tz('Single exposure','单次曝光')}</option>}
        {Array.from(candidates).map(path=>path && (activeMode==='double'||path!==other) &&
          <option value={path} key={path}>{path.split('/').pop()}{path===other && !pair?.empty?' · '+tz('Same photograph','同一张照片'):''}</option>)}
      </select>
      {!locked && <label className="native-file">{bottom?tz('Choose a first file…','从设备选择第一张…'):tz('Choose a second file…','从设备选择第二张…')}
        <input type="file" accept={acceptedFiles} onChange={async e=>{
          const file=e.target.files?.[0];if(!file)return;
          e.target.value='';
          const version=++chooseVersion.current;
          try{const [path]=await importFiles([file]);if(path&&current(version))await choose(side,path);}
          catch(err){if(current(version))setError(String(err));}
        }}/></label>}
    </div>;
  }
  function changePair(change: Partial<ExposurePair>) {
    if (!pair) return;
    apply({...pair, ...(pair.mode === 'double' && pair.doubleVersion !== 2 ? {...exposureStops(pair),doubleVersion:2} : {}), ...change});
  }
  async function orient(turned: boolean) {
    if (!selection || !pair) return;
    const version=++chooseVersion.current;
    try {
      const [first, second] = await Promise.all([host().probe(firstPath??selection), host().probe(pair.second)]);
      if (!current(version)) return;
      const firstCut=sessionStore.getState().sidecar.geometry;
      setDecode(d => {
        const active = d.exposurePair;
        if (active?.mode !== 'pair' || active.second !== pair.second) return d;
        return { ...d, exposurePair: { ...active, turned,
          firstPlacement: orientPlacement(active.firstPlacement, outputSize(firstCut,first), turned),
          secondPlacement: orientPlacement(active.secondPlacement, active.secondCut?outputSize(active.secondCut,second):second, turned) } };
      });
    } catch (e) { setError((e as Error).message); }
  }
  function place(side: 'first'|'second', patch: Partial<Placement>) {
    if (!pair) return;
    const key = side === 'first' ? 'firstPlacement' : 'secondPlacement';
    changePair({[key]:{...(pair[key] ?? centered), ...patch}});
  }
  if (!selection || !ready) return null;
  return <div className="native-options">
    {!filmOff && <details><summary>{tz('Second exposure', '第二次曝光')}</summary>
      <div className="native-body">
        <label htmlFor="spk-pair-mode">{tz('Exposure mode', '曝光方式')}</label>
        <select id="spk-pair-mode" value={activeMode} disabled={!!composition} onChange={e => {
          const next = e.target.value as 'pair' | 'double'; setMode(next); if (pair) apply({...pair, mode: next, doubleVersion:next === 'double' ? 2 : undefined, firstEV:next === 'double' ? -1 : 0, secondEV:next === 'double' ? -1 : 0});
        }}><option value="pair">{tz('Half frame pair · 135', '135 半格拼接')}</option><option value="double">{tz('Double exposure','双重曝光')}</option></select>
        {pair?.first && picker('first')}
        {picker('second')}
        {pair?.mode==='double' && !pair.empty && <>
          {pair.first && <button className="btn" onClick={()=>void swap()}>{tz('Swap top and bottom','交换上下层')}</button>}
          <label>{tz('Second exposure weight','第二次曝光占比')} {Math.round(shareOf(pair)*100)}%
            <input type="range" min=".1" max=".9" step=".01" value={shareOf(pair)} onChange={e=>apply(balanceOf(pair,+e.target.value))}/></label>
        </>}
        {pair && <>
          {pair.mode === 'pair' && <label>{tz('Pair orientation','半格方向')}<select value={pair.turned?'turned':'level'} onChange={e=>void orient(e.target.value==='turned')}>
            <option value="level">{tz('Side by side','左右排列')}</option><option value="turned">{tz('Top and bottom','上下排列')}</option>
          </select></label>}
          {(['first','second'] as const).map((side,i)=>pair.empty===side?null:<fieldset key={side}><legend>{i ? tz('Second frame','第二格') : tz('First frame','第一格')}</legend>
            {pair.mode==='double' && pair.first && !pair.empty && <div className="exposure-actions">
              <ExposureButton key={selection} side={side}/>
              <button className="btn" disabled={!mayChange(pair,side)} onClick={()=>{
                ++chooseVersion.current;
                updateEdit(edit=>removeExposure(edit,side),tz('Remove exposure','移除这次曝光'));
              }}>{tz('Remove exposure','移除这次曝光')}</button>
            </div>}
            {pair.mode==='pair' && <label><input type="checkbox" checked={backActive && (i?pair.secondDated:pair.firstDated)!==false}
              onChange={e=>updateEdit(edit=>setFrameDate(edit,side,e.target.checked),tz('Print date on this frame','在这一格印上日期'))}/>
              {tz('Print date on this frame','在这一格印上日期')}</label>}
            <label>{tz('Film exposure','胶片曝光')} {exposureStops(pair)[side + 'EV' as 'firstEV'|'secondEV']} EV
              <input type="range" min="-5" max="5" step="0.1" value={exposureStops(pair)[side + 'EV' as 'firstEV'|'secondEV']} onChange={e => {
                const value=Number(e.target.value), key=side==='first'?'firstEV':'secondEV';
                if(pair.mode!=='pair' || pair.exposureScope?.[side]!=='film'){changePair({[key]:value});return;}
                updateEdit(edit=>({...edit,params:exposeFilmWithFrame(edit.params,pair.second,value-(pair[key]??0)),
                  decode:{...edit.decode,exposurePair:{...pair,[key]:value}}}),tz('Film exposure','胶片曝光'));
              }}/></label>
            {pair.mode==='pair' && <label>{tz('Exposure scope','曝光作用范围')}<select aria-label={tz('Exposure scope','曝光作用范围')} value={pair.exposureScope?.[side]??'frame'} onChange={e=>
              changePair({exposureScope:{...pair.exposureScope,[side]:e.target.value==='film'?'film':'frame'}})}>
              <option value="frame">{tz('Frame','画格')}</option><option value="film">{tz('+ Film','加上胶片')}</option>
            </select></label>}
            <label>{tz('Meter','测光')}<select aria-label={tz('Meter','测光')} value={pair[side+'Meter' as 'firstMeter'|'secondMeter'] || ''} onChange={e => {
              const method=e.target.value;
              updateEdit(edit=>({...edit,params:{...edit.params,autoExposure:!!(method || (side==='first'?pair.secondMeter:pair.firstMeter))},
                decode:{...edit.decode,exposurePair:{...pair,[side+'Meter']:method}}}),tz('Frame metering','画面测光'));
            }}>
              <option value="">{tz('Manual','手动')}</option><option value="center_weighted">{tz('Center weighted','中央加权')}</option><option value="balanced">{tz('Balanced','均衡')}</option><option value="center">{tz('Center','中央')}</option>
              <option value="protect_highlights">{tz('Protect highlights','保护高光')}</option><option value="protect_shadows">{tz('Protect shadows','保护阴影')}</option><option value="average">{tz('Average','平均')}</option><option value="median">{tz('Median','中位数')}</option>
            </select></label>
            <details><summary>{tz('Frame placement','格内构图')}</summary>
              <div className="native-body">{(['scale','x','y'] as const).map(key=>{
                const placement = (side==='first'?pair.firstPlacement:pair.secondPlacement) ?? centered;
                return <label key={key}>{key==='scale'?tz('Scale','缩放'):key==='x'?tz('Horizontal offset','水平位移'):tz('Vertical offset','垂直位移')}
                  {' '}{key==='scale'?placement.scale.toFixed(2)+'×':Math.round(placement[key]*100)+'%'}
                  <input type="range" min={key==='scale'?1:-1} max={key==='scale'?4:1} step=".01"
                    value={placement[key]} onChange={e=>place(side,{[key]:Number(e.target.value)})}/></label>;
              })}
                <label>{tz('Rotation','旋转')}<select value={(side==='first'?pair.firstPlacement:pair.secondPlacement)?.quarterTurns ?? 0}
                  onChange={e=>place(side,{quarterTurns:Number(e.target.value)})}>{[0,1,2,3].map(n=><option value={n} key={n}>{90*n}°</option>)}</select></label>
                {pair.mode === 'double' && <label><input type="checkbox" checked={!!(side === 'first' ? pair.firstPlacement : pair.secondPlacement)?.flipped}
                  onChange={e => place(side,{flipped:e.target.checked})}/>{tz('Flip horizontally','水平翻转')}</label>}
                <button className="btn" onClick={()=>place(side,{...centered,flipped:false})}>{tz('Reset placement','重置格内构图')}</button>
              </div>
            </details>
          </fieldset>)}
          {isRawPath(pair.second) && !pair.empty && secondSettings && <>
            <label><input type="checkbox" checked={secondSettings.whiteBalance==='Custom'} onChange={e=>changePair({
              secondDecode:{...secondSettings,whiteBalance:e.target.checked?'Custom':'As Shot',tintAsShot:undefined},
              secondTemperature:undefined,secondTint:undefined})}/>{tz('Custom white balance for second frame','第二格自定义白平衡')}</label>
            {secondSettings.whiteBalance==='Custom' && <>
              <label>{tz('Temperature','色温')} {secondSettings.temperature} K<input type="range" min="2000" max="10000" step="50" value={secondSettings.temperature}
                onChange={e=>changePair({secondDecode:{...secondSettings,temperature:Number(e.target.value)},secondTemperature:undefined,secondTint:undefined})}/></label>
              <label>{tz('Tint','色调')} {secondSettings.tint}<input type="range" min="-150" max="150" step="1" value={secondSettings.tint}
                onChange={e=>changePair({secondDecode:{...secondSettings,tint:Number(e.target.value),tintAsShot:false},secondTemperature:undefined,secondTint:undefined})}/></label>
            </>}
            <LensCorrection other={pair}/>
          </>}
          {pair.mode === 'pair' && <label>{tz('Frame spacing','格距')} {pair.spacing ?? 1} mm<input type="range" min=".5" max="2" step=".05" value={pair.spacing ?? 1} disabled={onStrip} onChange={e=>apply({...pair,spacing:Number(e.target.value)})}/></label>}
        </>}
        {pair?.mode === 'pair' && <PairLatitude/>}
        {pair?.mode === 'pair' && <label><input type="checkbox"  checked={!!pair.swap} onChange={e => apply({ ...pair, swap: e.target.checked })}/>{tz('Swap frames','交换两格位置')}</label>}
        {error && <p role="alert">{error}</p>}
      </div></details>}
    <details><summary>{tz('Native controls', '引擎参数')}</summary><div className="native-body">
      {kind === 'raw' && <LensCorrection/>}
      {onStrip && !pair && <GatePlacement key={selection} path={selection}/>}
      {!filmOff && <DiffusionFilter/>}
    </div></details>
  </div>;
}
