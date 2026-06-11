import {frameEDR} from '@shared/params';
import { host } from '../host/client';
import {CropGuideControls} from '../canvas/CropGuideControls';
import { settingsStore, useSettings } from '../state/settings';
// LeftRail.tsx — "Film and Print" (`Panels/LeftPanel.swift`):
// Navigator · Settings Clipboard · Film · Film Edge · Date Back · Print · Crop
// · Enlarger. Everything here runs in the engine except Crop (geometry, one
// draw).

import { useEffect, useRef, useState } from 'react';
import { changeTrim, pairFor, resetTrim, type PrintTarget, type Trim } from '../native/pairPrint';
import { dateFaceSupported, filmGates, printableDateFace, selectFilmGate, stockOffersGate, takeFilmFormat, tapDateFace } from '../native/film';
import { ScrubSlider, Section, ToggleRow, PillMenu, Checkbox, signed } from '../controls/controls';
import { FlipH, FlipV, RotateLeft, RotateRight } from '../controls/icons';
import { t, tz, useI18n } from '../i18n';
import {
  developedSize,
  updateEdit,
  copySettings,
  pasteSettings,
  setGeometry,
  setPages,
  setParams,
  syncSettings,
  useSession,
  zoomToFit,
  sessionStore,
  setView,
} from '../state/session';
import { CLIPBOARD_GROUPS, type ClipboardGroup } from '@shared/clipboard';
import {
  CROP_ASPECT_PICKER,
  type CropAspect,
  aspectCanonical,
  aspectHasOrientation,
  aspectIsPortrait,
  aspectLabel,
  aspectTransposed,
  outputSize,
  straightened,
  turned,
  withAspect,
} from '@shared/geometry';
import { RepairPanel } from '../native/RepairPanel';
import { HdrPreview } from '../native/HdrPreview';
import { appliesFilm } from '@shared/sidecar';
import { clamp, stripOnlyFormat } from '@shared/params';
import { useOutput } from '../canvas/output';
import { WorkIcon } from '../windows/WorkbenchIcons';
import { PresetSection } from './Presets';
import { StockList } from './StockList';
import { unsupportedReason } from './gate';

export function LeftRail() {
  const { t: tr } = useI18n();
  const selection = useSession(s=>s.selection);
  const defaultHDR = useSettings(s=>s.hdrByDefault);
  const defaultEDR = useSettings(s=>s.edrByDefault);
  const edr = useSession(s=>frameEDR(s.sidecar.params,s.sidecar.hdr,defaultEDR) && !s.sidecar.params.scanFilm && !s.sidecar.params.digitalIntermediate);
  const hdr = useSession(s=>s.sidecar.hdr ?? defaultHDR), headroom = useSession(s=>s.sidecar.hdrHeadroom ?? 4);
  const off = useSession(s=>!!s.sidecar.filmOff);
  const digital = useSession(s=>s.sidecar.params.digitalIntermediate && !s.sidecar.params.scanFilm);
  const hdrReason = off ? tz('Off with film emulation off','胶片模拟关闭时不可用')
    : edr ? tz('Off while EDR is on','EDR 开启时不可用')
    : digital ? tz('A Digital Intermediate is not printed','数字中间片不经过印放') : undefined;
  const hdrLabel = tz('Enable HDR','启用 HDR');
  const peakLabel = tz('HDR Peak Brightness','HDR 峰值亮度');
  const composite = useSession(s=>!!s.sidecar.decode.exposurePair);
  return (
    <aside className="rail left" data-testid="left-rail">
      <div className="rail-header"><WorkIcon name="layers" />{tr('railFilmAndPrint')}</div>
      <div className="hairline" />
      <div className="rail-scroll">
        <fieldset className="control-fields" disabled={!selection}>
        {!composite && <ToggleRow label={tz('Apply film emulation','应用胶片模拟')} on={!off}
          onChange={on=>updateEdit(edit=>appliesFilm(edit,on),on ? tz('Film on','启用胶片模拟') : tz('Film off','关闭胶片模拟'))} />}
        {!composite && <ToggleRow label={hdrLabel} on={hdr} disabled={!!hdrReason} reason={hdrReason}
          onChange={v=>{updateEdit(s=>({...s,hdr:v}),hdrLabel);settingsStore.getState().set('hdrByDefault',v);}}/>}
        {!composite && <ScrubSlider label={peakLabel} range={[.5,4]} value={Math.log2(headroom)} zero={2}
          disabled={!hdr || !!hdrReason} reason={hdrReason} detentAtRest format={v=>v.toFixed(1)+' EV'}
          onChange={v=>updateEdit(s=>({...s,hdrHeadroom:Math.abs(v-2)<1e-9 ? undefined : 2**v}),peakLabel)}/>}
        {!composite && hdr && !hdrReason && selection && <HdrPreview key={selection}/>}
        <fieldset className="control-fields" disabled={off}>
        <FilmSection />
        <LightLeak />
        <PrintSection />
        <EnlargerSection />
        <FilmEdgeSection />
        <DateBackSection />
        </fieldset>
        <PresetSection groupLabel={group=>GROUP_LABEL[group]()} />
        <CropSection />
        <RepairPanel />
        <ClipboardSection />
        <NavigatorSection />
        </fieldset>
      </div>
    </aside>
  );
}

// ---------------------------------------------------------------- Navigator

function LightLeak() {
  const opts = useSession(s=>s.sidecar.params.nativeOptions);
  const kind = String(opts?.leak_kind ?? 'off');
  const edge = Number(opts?.leak_edge ?? 0);
  const set = (key:string,value:string|number) => setParams(p=>({...p,nativeOptions:{...p.nativeOptions,[key]:value}}));
  return <Section id="lightLeak" title={tz('Light leak','漏光')}>
    <PillMenu label={tz('Type','类型')} value={kind} onChange={v=>set('leak_kind',v)}
      options={[['off','Off','关闭'],['auto','Auto','自动'],['band','Band','光带'],['wash','Wash','漫光'],['spot','Spot','光斑']]
        .map(([value,en,zh])=>({value:value!,label:tz(en!,zh!)}))} />
    {kind!=='off' && <ScrubSlider label={tz('Strength','强度')} range={[0,4]} value={Number(opts?.leak_amount ?? 1)}
      onChange={v=>set('leak_amount',v)} />}
    <ToggleRow label={tz('Edge burn','边缘漏光')} on={edge>0} onChange={v=>set('leak_edge',v ? 1 : 0)}/>
    {edge>0 && <ScrubSlider label={tz('Edge burn strength','边缘漏光强度')} range={[.01,4]} value={edge} onChange={v=>set('leak_edge',v)}/>}
    {(kind!=='off' || edge>0) && <button className="btn" onClick={()=>set('leak_seed',1+Math.floor(Math.random()*2147483647))}>{tz('Randomize leak','随机漏光位置')}</button>}
  </Section>;
}

function NavigatorSection() {
  const collapsed = useSettings(s => s.collapsedSections.navigator);
  const out = useOutput();
  const view = useSession((s) => s.view);
  const canvasPx = useSession((s) => s.canvasPx);
  const cropping = useSession((s) => s.tool === 'crop');
  const o = out?.photoSize;
  // The part of the output the canvas shows, in output uv.
  const vis =
    o && !view.fit && !cropping
      ? (() => {
          const w = Math.min(1, canvasPx.width / (o.width * view.zoom));
          const h = Math.min(1, canvasPx.height / (o.height * view.zoom));
          return { x: clamp(view.cx - w / 2, 0, 1 - w), y: clamp(view.cy - h / 2, 0, 1 - h), w, h };
        })()
      : null;
  const pan = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!o || !out) return;
    const r = e.currentTarget.getBoundingClientRect();
    // The output is letterboxed inside the well (object-fit: contain).
    const k = Math.min(r.width / out.width, r.height / out.height);
    const ox = (r.width - out.width * k) / 2;
    const oy = (r.height - out.height * k) / 2;
    const u = clamp((e.clientX - r.left - ox) / (out.width * k), 0, 1);
    const v = clamp((e.clientY - r.top - oy) / (out.height * k), 0, 1);
    const s = sessionStore.getState().view;
    setView({ fit: false, zoom: s.fit ? Math.max(1, sessionStore.getState().fitZoom * 2) : s.zoom, cx: u, cy: v });
  };
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const ctx = c.getContext('2d')!;
    if (!out) {
      ctx.clearRect(0, 0, c.width, c.height);
      return;
    }
    c.width = out.width;
    c.height = out.height;
    ctx.putImageData(new ImageData(new Uint8ClampedArray(out.data), out.width, out.height), 0, 0);
  }, [out, collapsed]);
  return (
    <Section id="navigator" title={t('sectionNavigator')}>
      <div className="navigator" data-testid="navigator" onPointerDown={pan} onPointerMove={(e) => e.buttons === 1 && pan(e)}>
        <canvas ref={ref} />
        {vis && out && <NavigatorBox vis={vis} aspect={out.width / out.height} />}
        <button className="navigator-fit" onClick={zoomToFit} title={tz('Fit (,)', '适合窗口（,）')}>
          {view.fit ? t('helpFit') : `${Math.round(view.zoom * 100)} %`}
        </button>
      </div>
    </Section>
  );
}

function NavigatorBox({ vis, aspect }: { vis: { x: number; y: number; w: number; h: number }; aspect: number }) {
  // Drawn in the well's own box: the picture's letterbox is computed by CSS
  // with a percentage-based inner frame of the same aspect.
  return (
    <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }}>
      <div style={{ position: 'relative', aspectRatio: String(aspect), maxWidth: '100%', maxHeight: '100%', width: aspect >= 203 / 183 ? '100%' : 'auto', height: aspect >= 203 / 183 ? 'auto' : '100%' }}>
        <div
          style={{
            position: 'absolute',
            left: `${vis.x * 100}%`,
            top: `${vis.y * 100}%`,
            width: `${vis.w * 100}%`,
            height: `${vis.h * 100}%`,
            border: '1px solid var(--accent)',
          }}
        />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Clipboard

const GROUP_LABEL: Record<ClipboardGroup, () => string> = {
  filmAndPaper: () => t('clipFilmAndPaper'),
  exposure: () => t('clipExposure'),
  whiteBalance: () => t('clipWhiteBalance'),
  filmEffects: () => t('clipFilmEffects'),
  printEffects: () => t('clipPrintEffects'),
  scenePlacement: () => t('clipScenePlacement'),
  decodeCurve: () => tz('Decode curve', '解码曲线'),
  filmEdgeAndDateBack: () => tz('Film Edge & Date Back','片边与日期后背'),
  lensCorrection: () => tz('Lens Correction','镜头校正'),
  filmExposure:()=>tz('Film exposure','胶片曝光'),format:()=>tz('Format','画幅'),hdr:()=>tz('High dynamic range','高动态范围'),
  watermark:()=>tz('Watermarks','水印'),repair:()=>tz('Repair','修复'),enlarger:()=>tz('Enlarger','放大机'),
  decodeTemperature:()=>tz('Decode temperature','解码色温'),decodeTint:()=>tz('Decode tint','解码色调'),
  couplers:()=>tz('Couplers','成色剂'),preflash:()=>tz('Pre-flash','预闪光'),lens:()=>tz('Lens','镜头'),
  light: () => tz('Light','光线'), curve: () => tz('Curve','曲线'),
  colour: () => tz('Colour','颜色'), lut: () => 'LUT',
};

function ClipboardSection() {
  const groups = useSession((s) => s.clipboardGroups);
  const clip = useSession((s) => s.clipboard);
  const picked = useSession((s) => s.picked);
  const selection = useSession((s) => s.selection);
  const others = picked.filter((p) => p !== selection).length;
  const toggle = (g: ClipboardGroup) =>
    setPages({ clipboardGroups: groups.includes(g) ? groups.filter((x) => x !== g) : CLIPBOARD_GROUPS.filter((x) => x === g || groups.includes(x)) });
  return (
    <Section id="clipboard" title={t('sectionClipboard')}>
      {CLIPBOARD_GROUPS.map((g) => (
        <div className="row toggle-row" key={g}>
          <span className="row-label">{GROUP_LABEL[g]()}</span>
          <Checkbox on={groups.includes(g)} onChange={() => toggle(g)} label={GROUP_LABEL[g]()} />
        </div>
      ))}
      <div className="row" style={{ gap: 8 }}>
        <button className="btn" disabled={!selection || !groups.length} onClick={copySettings} title={t('clipCopyHelp')}>
          {t('clipCopy')}
        </button>
        <button className="btn" disabled={!clip || !selection} onClick={() => void pasteSettings()}>
          {others > 0 ? t('clipPasteTo').replace('%d', String(others + 1)) : t('clipPaste')}
        </button>
        <button className="btn" disabled={!selection || others === 0 || !groups.length} onClick={() => void syncSettings()}>
          {others > 0 ? t('clipSyncTo').replace('%d', String(others)) : t('clipSync')}
        </button>
      </div>
      <div className="caption">{clip ? tz("Holds: {source} · {groups} groups","内容：{source} · {groups} 组",{source:clip.sourceName,groups:clip.groups.length}) : t('clipEmpty')}</div>
    </Section>
  );
}

// --------------------------------------------------------------------- Film

function FilmSection() {
  const catalog = useSession((s) => s.catalog);
  const film = useSession((s) => s.sidecar.params.filmStock);
  const rows = catalog.filmGroups().flatMap((g) => [
    { id: '__g' + g.title, name: g.title === 'Positive' ? t('filmGroupPositive') : t('filmGroupNegative'), header: true },
    ...g.films.map((f) => ({ ...f, shortName: f.shortName ?? f.name, cine: f.use === 'cine' })),
  ]);
  return (
    <Section
      id="film"
      title={t('sectionFilm')}
      menu={[
        {
          label: t('helpUseFilmPaper'),
          disabled: catalog.isPositive(film) || !catalog.ownPaper(film),
          onSelect: () => {
            const tp = catalog.ownPaper(film);
            if (tp) setParams((p) => ({ ...p, printStock: tp, scanFilm: false }));
          },
        },
      ]}
    >
      <StockList rows={rows} selected={film} onSelect={(id) => setParams((p) => catalog.loadFilm(p, id))} testId="film-list" />
    </Section>
  );
}

// ------------------------------------------------- Film Edge, Date Back (stubs)

function FilmEdgeSection() {
  const gate = useSession((s) => s.gate);
  const fe = useSession((s) => s.sidecar.params.filmEdge);
  const stock = useSession(s=>s.catalog.stock(s.sidecar.params.filmStock));
  const selected = useSession(s=>s.sidecar.decode.exposurePair?.first??s.selection);
  const half=useSession(s=>s.sidecar.decode.exposurePair?.mode==='pair');
  const current = useSession(s=>s.nativeSize);
  const [probe,setProbe] = useState<{path:string;aspect:number} | null>(null);
  useEffect(()=>{
    let valid=true;
    if (selected) host().probe(selected).then(p=>{if(valid && p.height) setProbe({path:selected,aspect:p.width/p.height});}).catch(()=>{});
    return ()=>{valid=false;};
  },[selected]);
  const rawAspect=(selected && probe?.path===selected ? probe.aspect : null) ?? (current ? current.width/current.height : 1);
  const photoTurns=useSession(s=>s.sidecar.geometry.quarterTurns);
  const aspect=photoTurns%2 ? 1/rawAspect : rawAspect;
  const reason = unsupportedReason('overscan', gate.overscan);
  return (
    <Section id="filmEdge" title={t('sectionFilmEdge')} unsupported={reason}>
      <ToggleRow label={t('sectionFilmEdge')} on={fe.active} onChange={(v) => setParams((p) => half ? {
        ...p,filmEdge:{...p.filmEdge,active:v,format:'135_half',turn:0,framing:null},
        dateBack:{...p.dateBack,face:printableDateFace('135_half',v,p.dateBack.face),placement:'frame'},
      } : ({ ...p, filmEdge: { ...(v && !p.filmEdge.framing ? takeFilmFormat(p,p.filmEdge.format,aspect) : p.filmEdge), active: v } }))} />
      <PillMenu
        label={t('edgeFormat')}
        value={half?'135_half':fe.format} disabled={half}
        options={Object.keys(filmGates).map((v) => ({ value: v, label: v.replace('_', ' '), disabled: !stockOffersGate(stock,v) }))}
        onChange={(v) => setParams((p) => selectFilmGate(p,v,aspect))}
      />
      <PillMenu
        label={t('edgeView')}
        value={stripOnlyFormat(fe.format) ? 'strip' : fe.view}
        disabled={stripOnlyFormat(fe.format)}
        options={[
          { value: 'strip', label: t('edgeViewStrip') },
          { value: 'filed', label: t('edgeViewFiled') },
        ]}
        onChange={(v) => setParams((p) => ({ ...p, filmEdge: { ...p.filmEdge, view: v } }))}
      />
      <PillMenu label={tz('Gate', '片门')} value={fe.gate} options={['auto','square','rounded','eared','shouldered','kicked'].map(value => ({ value, label: value }))}
        onChange={gate => setParams(p => ({ ...p, filmEdge: { ...p.filmEdge, gate } }))}/>
      {fe.format.startsWith('120_') && <PillMenu label={tz('120 film perforations','120 胶片齿孔')} value={fe.perforation}
        options={[{value:'none',label:tz('None','无')},{value:'ks65',label:tz('Keyhole','钥匙形齿孔')}]}
        onChange={perforation=>setParams(p=>({...p,filmEdge:{...p.filmEdge,perforation}}))}/>}
      <PillMenu label={tz('Perforations', '齿孔背景')} value={fe.holes} options={[{ value: 'white', label: tz('White', '白色') }, { value: 'black', label: tz('Black', '黑色') }]}
        onChange={holes => setParams(p => ({ ...p, filmEdge: { ...p.filmEdge, holes } }))}/>
      <ScrubSlider label={tz('Frame number', '格号')} value={fe.frameNumber} range={[0,99]} snap={1} onChange={frameNumber => setParams(p => ({ ...p, filmEdge: { ...p.filmEdge, frameNumber } }))}/>
      <div className="row"><span className="row-label">{tz('Camera body','相机机身')} · {fe.cameraSeed}</span>
        <button className="btn" onClick={()=>setParams(p=>({...p,filmEdge:{...p.filmEdge,
          cameraSeed:1+(Math.max(0,p.filmEdge.cameraSeed-1)+1+Math.floor(Math.random()*998))%999}}))}>{tz('Change body','更换机身')}</button></div>
      <ScrubSlider label={t('edgeFog')} value={fe.fog} range={[0, 4]} zero={1} onChange={(v) => setParams((p) => ({ ...p, filmEdge: { ...p.filmEdge, fog: v } }))} />
      <ScrubSlider label={t('edgeLeaks')} value={fe.leaks} range={[0, 4]} onChange={(v) => setParams((p) => ({ ...p, filmEdge: { ...p.filmEdge, leaks: v } }))} />
      <button className="btn" onClick={()=>updateEdit(s=>{
        const frameSeed=1+Math.floor(Math.random()*2147483647);
        return {...s,raw:{...s.raw,frameSeed},params:{...s.params,filmEdge:{...s.params.filmEdge,frameSeed,seeded:true}}};
      },tz('New frame','新片格'))}>{tz('New frame','新片格')}</button>
    </Section>
  );
}

function DateBackSection() {
  const gate = useSession((s) => s.gate);
  const d = useSession((s) => s.sidecar.params.dateBack);
  const edge = useSession(s=>s.sidecar.params.filmEdge);
  const half=useSession(s=>s.sidecar.decode.exposurePair?.mode==='pair');
  const format=half?'135_half':edge.active?edge.format:'135';
  const disabled = (face:string)=>(half && face==='perfs')||!dateFaceSupported(format,edge.active,face);
  const faces=[{id:'lcd',name:'LCD'},{id:'dots',name:t('dateFaceDots')},{id:'data',name:t('dateFaceData')},
    {id:'perfs',name:tz('Perforation data','齿孔间数据')}];
  const printsNothing=faces.every(f=>disabled(f.id));
  const reason = unsupportedReason('date_imprint', gate.dateImprint);
  const set = (patch: Partial<typeof d>) => setParams((p) => ({ ...p, dateBack: { ...p.dateBack, ...patch, ...(half?{placement:'frame'}:{}) } }));
  return (
    <Section id="dateBack" title={t('sectionDateBack')} unsupported={reason}>
      <ToggleRow label={t('dateImprint')} on={d.active && !printsNothing} disabled={printsNothing}
        onChange={active=>set({active,face:active ? printableDateFace(format,edge.active,half && d.face==='perfs'?'lcd':d.face) : d.face})}/>
      <fieldset className="control-fields" disabled={!d.active || printsNothing}>
      <div className="row" style={{flexWrap:'wrap'}} aria-label={t('dateFace')}>{faces.map(f=>
        <button className="btn" key={f.id} disabled={disabled(f.id)} aria-pressed={d.face===f.id || f.id==='data' && d.withData && d.face!=='perfs'}
          onClick={()=>set(tapDateFace(d,f.id))}>{f.name}</button>)}</div>
      <PillMenu
        label={t('dateCorner')} disabled={d.face==='data' || d.face==='perfs' || d.placement!=='frame'}
        value={d.corner}
        options={['br', 'bl', 'tr', 'tl'].map((v) => ({ value: v, label: v.toUpperCase() }))}
        onChange={(v) => set({ corner: v })}
      />
      <PillMenu label={tz('Date order','日期顺序')} value={d.order} options={[{ value:'japan', label:tz('Year · Month · Day','年 · 月 · 日') }, { value:'us', label:tz('Month · Day · Year','月 · 日 · 年') }]} onChange={order => set({ order })}/>
      <PillMenu label={tz('Placement','位置')} value={half?'frame':d.placement} disabled={half} options={[{ value:'frame', label:tz('In frame','画面内') }, { value:'rebate', label:tz('Between frames','片格之间') }]} onChange={placement => set({ placement })}/>
      <label className="row"><span className="row-label">{tz('Imprint text','印字内容')}</span><input className="unit-field" style={{width:'55%'}} value={d.customText ?? ''} placeholder={tz('Capture date','拍摄日期')} onChange={e => set({ customText: e.target.value || null })}/></label>
      <ScrubSlider label={t('dateSize')} value={d.size} range={[0.4, 3]} step={.1} zero={1} onChange={(v) => set({ size: v })} />
      <ScrubSlider label={tz('LED brightness','发光强度')} value={d.brightness} range={[1,3]} zero={1} step={.1} onChange={brightness => set({brightness})}/>
      <ScrubSlider label={t('dateBrightness')} sublabel={t('dateStops')} value={d.brightnessEV} range={[-2, 8]} zero={5.5} onChange={(v) => set({ brightnessEV: v })} />
      </fieldset>
    </Section>
  );
}

// -------------------------------------------------------------------- Print

const POSITIVE_ID = '__positive';
const DIGITAL_ID = '__digital';

function PrintSection() {
  const defaultEDR = useSettings(s=>s.edrByDefault);
  const hdr = useSession(s=>s.sidecar.hdr);
  const catalog = useSession((s) => s.catalog);
  const p = useSession((s) => s.sidecar.params);
  const gate = useSession((s) => s.gate);
  const positive = catalog.isPositive(p.filmStock);
  const positiveReason = t('reasonPositiveFilmDisablesPaper');
  const diReason = unsupportedReason('digital_intermediate', gate.digitalIntermediate);
  const rows = [
    ...catalog.paperGroups().flatMap((g) =>
      g.papers.length
        ? [
            { id: '__g' + g.title, name: g.title === 'Still' ? t('printGroupStill') : t('printGroupCine'), header: true },
            ...g.papers.map((s) => ({ ...s, cine: s.use === 'cine', disabled: positive || !catalog.canPrint(p.filmStock, s.id), reason: positive ? positiveReason : tz('Choose a paper for this film’s emulsion.', '请选择适合这款胶片乳剂的相纸。') })),
          ]
        : [],
    ),
    { id: '__gDigital', name: t('printGroupDigital'), header: true },
    { id: DIGITAL_ID, name: t('printDigitalIntermediate'), disabled: positive || !!diReason, reason: diReason ?? positiveReason },
    { id: '__gPositive', name: tz('Positive', '正片'), header: true },
    { id: POSITIVE_ID, name: t('printNone') },
  ];
  const selected = p.scanFilm || positive ? POSITIVE_ID : p.digitalIntermediate && gate.digitalIntermediate ? DIGITAL_ID : p.printStock;
  return (
    <Section id="print" title={t('sectionPrint')}>
      <StockList
        rows={rows}
        selected={selected}
        testId="paper-list"
        onSelect={(id) => {
          if (id === POSITIVE_ID) setParams((q) => ({ ...q, scanFilm: true, digitalIntermediate: false }));
          else if (id === DIGITAL_ID) setParams((q) => ({ ...q, scanFilm: false, digitalIntermediate: true }));
          else if (!positive && catalog.canPrint(p.filmStock, id)) setParams((q) => ({ ...q, printStock: id, scanFilm: false, digitalIntermediate: false }));
        }}
      />
      <ToggleRow label={t('printEffects')} on={p.printEffects} onChange={(v) => setParams((q) => ({ ...q, printEffects: v }))} />
      <ToggleRow
        label={t('printEDR')}
        sublabel={t('statusEDRScope')}
        on={frameEDR(p,hdr,defaultEDR)}
        disabled={p.scanFilm || positive || p.digitalIntermediate}
        reason={t('reasonEDRDisabledInScanFilm')}
        onChange={v=>{updateEdit(s=>({...s,params:{...s.params,extendedDynamicRange:v,edrOff:v?undefined:true}}),tz('Extended dynamic range','扩展动态范围'));settingsStore.getState().set('edrByDefault',v);}}
      />
    </Section>
  );
}

// --------------------------------------------------------------------- Crop

function CropSection() {
  const post = useSettings(s => s.parametersTab === 'postDev');
  const g = useSession(s => post ? s.sidecar.printCrop : s.sidecar.geometry);
  useSession(s => s.imageVersion);
  const state = useSession(s => s);
  const native = post ? developedSize(state) : state.nativeSize;
  const size = native ?? { width: 3000, height: 2000 };
  const out = native ? outputSize(g, native) : null;
  const portrait = aspectIsPortrait(g.aspect);
  const isRaw = useSession(s => s.frameKind === 'raw');
  return (
    <Section
      id="crop"
      title={post ? tz('Print crop','成片裁剪') : t('sectionCrop')}
      onReset={() => setGeometry(() => ({ ...g, crop: { x: 0, y: 0, width: 1, height: 1 }, angle: 0, aspect: 'free', intendedSize: null, lockedRatio: null }))}
      resetHelp={t('helpResetCrop')}
      menu={[
        { label: t('helpCropWholeFrame'), onSelect: () => setGeometry((q) => ({ ...q, crop: { x: 0, y: 0, width: 1, height: 1 }, intendedSize: null })) },
        { label: t('helpStraightenZero'), onSelect: () => setGeometry((q) => straightened(q, 0, size)) },
      ]}
    >
      <div className="row">
        <span className="row-label">{t('cropAspect')}</span>
        <PillMenu<CropAspect>
          fill
          value={aspectCanonical(g.aspect)}
          options={CROP_ASPECT_PICKER.map((a) => ({ value: a, label: a === 'free' ? t('cropAspectFree') : a === 'original' ? t('cropAspectOriginal') : aspectLabel(a) }))}
          onChange={(a) => setGeometry((q) => withAspect(q, portrait && aspectHasOrientation(a) ? aspectTransposed(a) : a, size))}
          testId="crop-aspect"
        />
        <Checkbox
          on={portrait}
          disabled={!aspectHasOrientation(g.aspect)}
          label={tz('Portrait', '竖向')}
          onChange={() => setGeometry((q) => withAspect(q, aspectTransposed(q.aspect), size))}
        />
      </div>
      <ScrubSlider
        label={t('cropStraighten')}
        sublabel={t('cropStraightenUnit')}
        value={g.angle}
        range={[-45, 45]}
        snap={0.5}
        format={(v) => signed(1)(v) + '°'}
        onChange={(v) => setGeometry((q) => straightened(q, v, size), { coalesce: true })}
        testId="straighten"
      />
      {!post && isRaw && (['vertical', 'horizontal'] as const).map(axis =>
        <ScrubSlider key={axis} label={axis === 'vertical' ? tz('Vertical perspective', '垂直透视') : tz('Horizontal perspective', '水平透视')}
          value={g[axis] ?? 0} range={[-30,30]} snap={0.5} zero={0} onChange={v => setGeometry(q => ({ ...q, [axis]: v }))} />)}
      {!post && isRaw && <CropGuideControls geometry={g} size={size} disabled={!native || (!state.sidecar.filmOff && state.sidecar.params.filmEdge.active)}/>}
      <div className="row">
        <span className="row-label">{t('cropRotate')}</span>
        <button className="icon-btn" title={tz('Rotate Left (Ctrl+Alt+[)', '向左旋转（Ctrl+Alt+[）')} onClick={() => setGeometry((q) => turned(q, -1))}>
          <RotateLeft />
        </button>
        <button className="icon-btn" title={tz('Rotate Right (Ctrl+Alt+])', '向右旋转（Ctrl+Alt+]）')} onClick={() => setGeometry((q) => turned(q, 1))} data-testid="rotate-right">
          <RotateRight />
        </button>
        <button className="icon-btn" title={tz('Flip Horizontally', '水平翻转')} onClick={() => setGeometry((q) => ({ ...q, flipH: !q.flipH }))}>
          <FlipH />
        </button>
        <button className="icon-btn" title={tz('Flip Vertically', '垂直翻转')} onClick={() => setGeometry((q) => ({ ...q, flipV: !q.flipV }))}>
          <FlipV />
        </button>
      </div>
      {out && (
        <div className="caption num" data-testid="crop-size">
          {out.width} × {out.height} · {((out.width * out.height) / 1e6).toFixed(1)} MP
        </div>
      )}
    </Section>
  );
}

// ----------------------------------------------------------------- Enlarger

function EnlargerSection() {
  const p = useSession((s) => s.sidecar.params);
  const pair = useSession(s => s.sidecar.decode.exposurePair);
  const isSlide = useSession(s => s.catalog.isPositive(s.sidecar.params.filmStock));
  const second = pair?.mode === 'pair' && !isSlide && !p.scanFilm && !p.digitalIntermediate ? pair.second : '';
  const [picked, setPicked] = useState<PrintTarget>('film');
  const target = second ? picked : 'film';
  const own = pairFor(p, second);
  const trim = target === 'film' ? p : own[target] ?? p;
  const scope = target === 'first' ? 'firstScope' : 'secondScope';
  const update = (field: keyof Trim, value: number) => setParams(q => changeTrim(q, second, target, field, value));
  return (
    <Section
      id="enlarger"
      title={t('sectionEnlarger')}
      onReset={() => setParams(q => resetTrim(q, second, target))}
      resetHelp={t('helpResetEnlarger')}
    >
      {second && <>
        <PillMenu<PrintTarget> label={tz('Print settings for', '印放对象')} value={target} onChange={setPicked}
          testId="pair-print-target" options={[
            {value:'film',label:tz('Film strip','整条底片')},
            {value:'first',label:tz('First frame','第一格')},
            {value:'second',label:tz('Second frame','第二格')},
          ]}/>
        {target !== 'film' && <ToggleRow label={tz('Also adjust the film strip','同时调整整条底片')}
          on={own[scope] !== 'frame'} onChange={on=>setParams(q=>({...q,
            pairPrint:{...pairFor(q,second),[scope]:on?'film':'frame'}}))}/>}
      </>}
      <ScrubSlider
        label={tz('Brightness', '亮度')}
        sublabel={tz('stops', '档')}
        value={trim.printBrightnessStops}
        range={[-3, 3]}
        snap={0.1}
        format={signed(1)}
        onChange={v => update('printBrightnessStops', v)}
        testId="enlarger-brightness"
      />
      <ScrubSlider
        label={tz('Yellow', '黄')}
        sublabel={tz('→ blue', '→ 蓝')}
        value={trim.yFilterShift}
        range={[-1, 1]}
        snap={0.01}
        format={signed(2)}
        gradient="linear-gradient(90deg,#b8a860,#8a8a8a,#6f7fb0)"
        onChange={v => update('yFilterShift', v)}
      />
      <ScrubSlider
        label={tz('Magenta', '品红')}
        sublabel={tz('→ green', '→ 绿')}
        value={trim.mFilterShift}
        range={[-1, 1]}
        snap={0.01}
        format={signed(2)}
        gradient="linear-gradient(90deg,#b07cae,#8a8a8a,#7ca87c)"
        onChange={v => update('mFilterShift', v)}
      />
      <ScrubSlider
        label={t('enlargerPreflash')}
        value={trim.preflashExposure / 0.2}
        range={[0, 1]}
        snap={0.01}
        disabled={!p.printEffects}
        reason={t('reasonPrintEffectsOff')}
        onChange={v => update('preflashExposure', v * 0.2)}
      />
    </Section>
  );
}

void sessionStore;
