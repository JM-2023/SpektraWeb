// ExportPage.tsx — the export page (`Export/ExportPage.swift`, drawn to
// `reference_layout/Export_Page`): recipes on the left, the frame in the
// middle, the batch (the picked frames) on the right.
//
// Each photograph exports from a separate edit snapshot.

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { PillMenu, ScrubSlider, Section } from '../controls/controls';
import { t, tz } from '../i18n';
import { platform, baseName } from '../platform';
import { batchDevelopActive,subscribeBatchDevelop } from '../state/batchDevelop';
import { sessionStore, setPages, useSession } from '../state/session';
import { exportPhoto,planPhoto } from './exportPhoto';
import {useSettings} from '../state/settings';
import { Thumb } from '../windows/Filmstrip';
import { authorizeDestination, outputFolderName } from '../platform/outputFolder';
import { GEOMETRY_DEFAULT, type Size } from '@shared/geometry';
import { host } from '../host/client';
import { setExportGamut,useOutput } from '../canvas/output';
import { type ExportRecipe, DEFAULT_RECIPES, decodeRecipes, extensionOf } from './recipes';
import { exportCube, hostWrites, targetFor, type ExportOutcome } from './exporter';

import {closeShareDirectory,exportedFile,shareDirectory} from '../platform/shareFiles';
import {ShareFilesAction} from '../platform/ShareFilesAction';
import {RecipeDestination} from './RecipeDestination';
import { PrintSettings } from './PrintSettings';
import { largestEdges, modeOfSize, sheetPlan, type EdgeLimits } from './printLayout';
import { proofImage } from './proof';

async function loadRecipes(): Promise<ExportRecipe[]> {
  try {
    return decodeRecipes(await platform().storeRead('Export', 'recipes.json'));
  } catch {
    return DEFAULT_RECIPES;
  }
}


export function ExportPage() {
  const open = useSession((s) => s.exportOpen);
  const picked = useSession((s) => s.picked);
  const selection = useSession((s) => s.selection);
  const developingBatch=useSyncExternalStore(subscribeBatchDevelop,batchDevelopActive);
  const batch = useSession((s) => s.batchExporting);
  const catalog = useSession((s) => s.catalog);
  const hello = useSession((s) => s.hello);
  const params = useSession((s) => s.sidecar.params);
  const geometry = useSession((s) => s.sidecar.geometry);
  const adjustments = useSession((s) => s.sidecar.adjustments);
  const native = useSession((s) => s.nativeSize);
  const sidecar=useSession(s=>s.sidecar);
  const previewEdge=useSettings(s=>s.previewLongEdge);
  const libraryFrames = useSession(s => s.frames);
  const selectedFrame = libraryFrames.find(f => f.path === selection);
  const frameTitle = (path: string) => {
    const frame = libraryFrames.find(f => f.path === path);
    return (frame?.name ?? baseName(path)) + (frame?.variantIndex ? ' · v' + frame.variantIndex : '');
  };
  const saved = useSession((s) => s.savedGeometry);
  const output = useOutput();
  const [recipes, setRecipes] = useState<ExportRecipe[]>(DEFAULT_RECIPES);
  const [current, setCurrent] = useState(0);
  const [log, setLog] = useState<{ name: string; outcome: ExportOutcome }[]>([]);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [shareBatch,setShareBatch]=useState<File[]>([]);
  useEffect(()=>{setShareBatch([]);},[open,current]);
  const [sample, setSample] = useState('');
  const stop = useRef<AbortController|null>(null);
  const proof = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (open) void loadRecipes().then(setRecipes);
  }, [open]);

  const r = recipes[Math.min(current, recipes.length - 1)] ?? DEFAULT_RECIPES[0]!;
  const sizingPath=picked.length ? picked.includes(selection ?? '') ? selection : picked[0] : selection;
  const [measurement,setMeasurement]=useState<{key:object;recipe:string;path:string;result?:Awaited<ReturnType<typeof planPhoto>>;error?:string}>();
  const sizeKey=JSON.stringify([r.format,r.sizeMode,r.longEdge,r.shortEdge,r.megapixels,r.tagResolution,r.ppi,r.printWidthMM,r.printHeightMM,r.sheet,previewEdge,picked.length>1]);
  const measured=measurement?.path===sizingPath && measurement?.key===sidecar && measurement.recipe===sizeKey ? measurement : undefined;
  const measuredSheet=measured?.result?.sheet;
  const edgeMode=!r.sheet && r.format!=='di' && (modeOfSize(r)==='long'||modeOfSize(r)==='short');
  const full=measurement && measurement.path===sizingPath && measurement.key===sidecar ? measurement.result?.fullSize : undefined;
  const [batchEdges,setBatchEdges]=useState<{picked:string[];key:object;path:string;limits:EdgeLimits}>();
  const limits=!sizingPath || measured?.error ? largestEdges([]) :
    picked.length<=1 ? (full ? largestEdges([full]) : undefined) :
    batchEdges?.picked===picked && batchEdges.key===sidecar && batchEdges.path===sizingPath ? batchEdges.limits : undefined;
  useEffect(()=>{
    if(!open || !sizingPath)return;
    const controller=new AbortController();
    const timer=setTimeout(()=>void planPhoto(sizingPath,r,controller.signal,picked.length>1)
      .then(result=>{if(!controller.signal.aborted)setMeasurement({path:sizingPath,key:sidecar,recipe:sizeKey,result});})
      .catch(e=>{if(!controller.signal.aborted)setMeasurement({path:sizingPath,key:sidecar,recipe:sizeKey,error:String(e.message ?? e)});}),100);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[open,sizingPath,sidecar,hello,sizeKey]);
  useEffect(()=>{
    if(!open){if(batchEdges)setBatchEdges(undefined);return;}
    if(!edgeMode || !sizingPath || !full || picked.length<=1 || limits || batch || developingBatch)return;
    const controller=new AbortController(),{signal}=controller;
    // SizePage.largest measures the first 24 finished pictures. Probe originals
    // after that, one at a time so selecting a large batch never floods the host.
    async function measureBatch(path:string,currentSize:Size){
      const sizes:Size[]=[];
      const entries=new Map(libraryFrames.map(f=>[f.path,f] as const));
      for(const [i,file] of picked.entries()){
        if(signal.aborted)return;
        if(i<24){
          if(file===path){sizes.push(currentSize);continue;}
          try{
            const plan=await planPhoto(file,DEFAULT_RECIPES[0]!,signal,true);
            sizes.push(plan.planned.size);
            continue;
          }catch{if(signal.aborted)return;}
        }
        const source=entries.get(file)?.composition?.first??file;
        try{sizes.push(await host().probe(source));}
        catch{ /* An unavailable frame still reports its own error at export. */ }
      }
      if(!signal.aborted)setBatchEdges({picked,key:sidecar,path,limits:largestEdges(sizes)});
    }
    void measureBatch(sizingPath,full);
    return ()=>controller.abort();
  },[open,edgeMode,picked,sizingPath,sidecar,full?.width,full?.height,libraryFrames,limits,batchEdges,batch,developingBatch]);
  const save = (next: ExportRecipe[]) => {
    setRecipes(next);
    void platform().storeWrite('Export', 'recipes.json', next).catch(() => {});
  };
  useEffect(()=>{if(open)setExportGamut(r.colorSpace);},[open,r.colorSpace]);
  const edit = (patch: Partial<ExportRecipe>) => save(recipes.map((x, i) => (i === current ? { ...x, ...patch } : x)));

  useEffect(() => {
    if (!selection) return;
    void targetFor(r, { path: selection, session: '', params, adjustments, geometry, native: native ?? { width: 1, height: 1 }, variantIndex:selectedFrame?.variantIndex, displayName:selectedFrame?.name }, catalog).then((x) => setSample(`${x.base}.${extensionOf(r)}`));
  }, [r, selection, params, catalog, adjustments, geometry, native, selectedFrame]);

  useEffect(() => {
    const c = proof.current;
    if (!c) return;
    if (!output || output.path !== selection || output.gamut!==r.colorSpace) {
      c.width = 0;
      c.height = 0;
      return;
    }
    const img=proofImage(output);
    const tile=document.createElement('canvas');
    tile.width=output.width;tile.height=output.height;
    tile.getContext('2d',{colorSpace:img.colorSpace})?.putImageData(img,0,0);
    if (!r.sheet) {
      c.width=tile.width;c.height=tile.height;
      c.getContext('2d',{colorSpace:'display-p3'})?.drawImage(tile,0,0);
      return;
    }
    try {
      const sheet=(measured?.path===output.path && measuredSheet) || sheetPlan(r.sheet,output.photoSize,r.ppi);
      const scale=Math.min(1,1400/Math.max(sheet.size.width,sheet.size.height));
      c.width=Math.max(1,Math.round(sheet.size.width*scale));c.height=Math.max(1,Math.round(sheet.size.height*scale));
      const ctx=c.getContext('2d',{colorSpace:'display-p3'});if(!ctx)return;
      ctx.scale(c.width/sheet.size.width,c.height/sheet.size.height);
      ctx.fillStyle='white';ctx.fillRect(0,0,sheet.size.width,sheet.size.height);
      const {placed,visible}=sheet;ctx.beginPath();ctx.rect(visible.x,visible.y,visible.width,visible.height);ctx.clip();
      ctx.drawImage(tile,placed.x,placed.y,placed.width,placed.height);
    } catch { c.width=0;c.height=0; }
  }, [output, open, selection, r.colorSpace, r.ppi, r.sheet,measured?.path,measuredSheet]);

  if (!open) return null;
  const frames = picked.length ? picked : selection ? [selection] : [];
  const writesEdits = hostWrites(hello?.methods as string[] | undefined);
  const size=measuredSheet?.size ?? measured?.result?.planned.size;
  const ppi=measuredSheet ? r.ppi??300 : measured?.result?.planned.resolution;
  const emptyPrint=!r.sheet && r.format!=='di' && modeOfSize(r)==='print' && r.printWidthMM===0 && r.printHeightMM===0;
  const sizingError=emptyPrint ? tz('Enter a print width or height.','请输入打印宽度或高度。') : measured?.error ?? '';
  const capped=measured?.result?.planned.capped && !measuredSheet;

  const run = async () => {
    if(batchDevelopActive()||stop.current)return;
    const sharing=r.destination==='share' || (r.destination==null&&r.macDestination==='Share');
    const shareFolder=sharing?shareDirectory():undefined;
    const activeRecipe:ExportRecipe=shareFolder?{...r,folder:{kind:'fixed',path:shareFolder},subfolder:'',existing:'addSuffix'}:r;
    setShareBatch([]);
    if (!sharing && r.folder.kind === 'fixed') {
      try { await authorizeDestination(r.folder.path); }
      catch (error) { setLog([{ name: r.name, outcome: { kind: 'failed', message: (error as Error).message } }]); return; }
    }
    const controller=new AbortController();
    const {signal}=controller;
    stop.current=controller;
    setLog([]);
    setProgress({ done: 0, total: frames.length });
    sessionStore.setState({ batchExporting: true });
    const batchDate=new Date(), reserved=new Set<string>();
    try {
      for (let i = 0; i < frames.length; i++) {
        if (signal.aborted) break;
        const path = frames[i]!;
        const outcome:ExportOutcome=await exportPhoto(path,activeRecipe,batchDate,frames.length,reserved,signal,path===measured?.path?measured.result:undefined)
          .catch((e:Error)=>signal.aborted?{kind:'stopped' as const}:{kind:'failed' as const,message:e.message});
        if(outcome.kind==='stopped')break;
        if(outcome.kind==='written' && sharing){
          try{const file=await exportedFile(outcome.path,signal);setShareBatch(batch=>[...batch,file]);}
          catch(e){if(signal.aborted)break;setLog(lines=>[...lines,{name:frameTitle(path),outcome:{kind:'failed',message:(e as Error).message}}]);setProgress({done:i+1,total:frames.length});continue;}
        }
        if (outcome.kind==='written' && r.sheet) await platform().storeWrite('Print','last.json',{layout:r.sheet,ppi:r.ppi??300});
        platform().log(outcome.kind === 'failed' ? 'error' : 'info', `export ${frameTitle(path)}: ${JSON.stringify(outcome)}`);
        setLog((l) => [...l, { name: frameTitle(path), outcome }]);
        setProgress({ done: i + 1, total: frames.length });
      }
    } finally {
      stop.current=null;
      if(shareFolder)closeShareDirectory(shareFolder);
      sessionStore.setState({ batchExporting: false });
    }
  };

  return (
    <div className="export-page" data-testid="export-page">
      <div className="topbar">
        <span style={{ fontWeight: 700, fontSize: 'var(--fs-rail-title)' }}>{t('helpExport')}</span>
        <span className="bar-status">
          {progress ? tz("{done} of {total} processed","已处理 {done} / {total}",{done:progress.done,total:progress.total}) : ''}
        </span>
        <span className="pill-menu" style={{ marginRight: 12 }}>
          {frames.length === 1 ? tz('1 image','1 张') : tz('{count} images','{count} 张',{count:frames.length})}
        </span>
        {!batch && <ShareFilesAction files={shareBatch}/>}
        {batch ? (
          <button className="btn" onClick={() => stop.current?.abort()}>
            {tz('Stop', '停止')}
          </button>
        ) : (
          <>
            <button className="btn" onClick={() => setPages({ exportOpen: false })} style={{ marginRight: 8 }}>
              {tz('Close', '关闭')}
            </button>
            <button className="btn primary" disabled={developingBatch || !frames.length || !!sizingError} onClick={() => void run()} data-testid="export-run">
              {tz('Export', '导出')}
            </button>
          </>
        )}
      </div>
      <div className="export-body">
        <aside className="rail left" style={{ pointerEvents: batch ? 'none' : undefined }}>
          <div className="rail-scroll">
            <Section
              id="exp-recipes"
              title={tz('Export Formula', '导出方案')}
              menu={[
                { label: tz('Restore the built-in recipes', '恢复内置方案'), onSelect: () => save(DEFAULT_RECIPES) },
                {
                  label: tz('Export the print as a .cube LUT…', '将相纸导出为 .cube LUT…'),
                  onSelect: () => void exportCube(params.printStock, `${params.printStock}.cube`).catch((e) => platform().message('SpektraLab', String(e), 'error')),
                },
              ]}
            >
              <div className="recipe-list">
                {recipes.map((x, i) => (
                  <div key={x.id} className={'stock-row' + (i === current ? ' selected' : '')} onClick={() => setCurrent(i)}>
                    <span className="name">{x.name}</span>
                  </div>
                ))}
              </div>
              <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                <button className="icon-btn" title={tz('Add a recipe', '添加方案')} onClick={() => save([...recipes, { ...r, id: 'r' + Date.now(), name: r.name + ' ' + tz('copy', '副本') }])}>
                  +
                </button>
                <button className="icon-btn" title={tz('Remove this recipe', '删除方案')} disabled={recipes.length <= 1} onClick={() => { save(recipes.filter((_, i) => i !== current)); setCurrent(0); }}>
                  −
                </button>
              </div>
              <div className="row">
                <span className="row-label">{tz('Name', '名称')}</span>
                <input className="unit-field" style={{ flex: 1, textAlign: 'left', padding: '0 6px' }} value={r.name} onChange={(e) => edit({ name: e.target.value })} />
              </div>
            </Section>
            <RecipeDestination recipe={r} edit={edit} sample={sample} onError={message=>setLog([{name:r.name,outcome:{kind:'failed',message}}])}/>
            <Section id="exp-format" title={tz('Format and Size', '格式与尺寸')}>
              <div className="row">
                <span className="row-label">{tz('Format', '格式')}</span>
                <PillMenu
                  value={r.format}
                  options={[
                    { value: 'jpeg', label: 'JPEG' },
                    { value: 'heif', label: 'HEIF', disabled:!!r.sheet },
                    { value: 'png', label: 'PNG', disabled:!!r.sheet },
                    { value: 'tiff', label: 'TIFF' },
                    { value: 'di', label: 'Digital Intermediate', disabled: !!r.sheet || !sessionStore.getState().gate.digitalIntermediate },
                  ]}
                  onChange={(v) => edit({ format: v, bitDepth: v === 'tiff' || v === 'di' ? 16 : 8 })}
                />
                <PillMenu
                  value={r.bitDepth}
                  disabled={r.format !== 'tiff'}
                  reason={tz('JPEG and PNG are 8-bit on this host.', '此处 JPEG 与 PNG 为 8 位。')}
                  options={[
                    { value: 8, label: '8 bit' },
                    { value: 16, label: '16 bit' },
                  ]}
                  onChange={(v) => edit({ bitDepth: v })}
                />
              </div>
              <PillMenu
                label={tz('Color Space', '色彩空间')}
                value={r.colorSpace}
                fill
                disabled={r.format === 'di'}
                options={[
                  { value: 'sRGB', label: 'sRGB' },
                  { value: 'display-p3', label: 'Display P3' },
                  { value: 'prophoto', label: 'ProPhoto RGB' },
                  { value: 'adobe-rgb', label: 'Adobe RGB (1998)' },
                ]}
                onChange={(v) => edit({ colorSpace: v })}
              />
              <ScrubSlider label={tz('Quality', '质量')} value={r.quality} range={[1, 100]} zero={95} snap={5} format={(v) => v.toFixed(0)} disabled={r.format !== 'jpeg' && r.format !== 'heif'} onChange={(v) => edit({ quality: Math.round(v) })} />
              <PrintSettings recipe={r} edit={edit} limits={limits}/>
              <div className="caption num">{sizingError || (size && r.format!=='di' && <>
                {size.width} × {size.height}{ppi && ` · ${ppi} PPI`}
                {measuredSheet?.effectivePPI && ` · ${tz('Photo resolution','照片分辨率')} ${measuredSheet.effectivePPI} PPI`}
                {capped && ' · '+tz('Size limited by the renderer','已按渲染器上限缩小')}
              </>)}</div>
            </Section>
            <Section id="exp-summary" title={tz('Summary', '摘要')}>
              <div className="caption">
                {r.format === 'di' ? tz('The TIFF stores the normalized negative density for the selected print LUT.', 'TIFF 保存当前相纸 LUT 对应的归一化底片密度。') : writesEdits
                  ? tz('The file is the canvas’s frame: crop, rotation and Post-Dev included.', '文件即画布上的画面：包含裁剪、旋转与显影后调整。')
                  : tz('This engine writes the print only: the crop, rotation and Post-Dev grade are not in the file.', '此引擎只写入相纸画面：裁剪、旋转与显影后调整不会写入文件。')}
              </div>
              {log.map((l, i) => (
                <div key={i} className="caption mono" style={{ color: l.outcome.kind === 'failed' ? 'var(--hist-r)' : undefined }}>
                  {l.name}: {l.outcome.kind === 'written' ? `→ ${l.outcome.path} · ${l.outcome.width} × ${l.outcome.height}${l.outcome.hdr ? ' · '+l.outcome.hdr : ''}${l.outcome.hdrWhy ? ' ('+l.outcome.hdrWhy+')' : ''}` : l.outcome.kind === 'skipped' ? tz("skipped ({path} exists)","已跳过（{path} 已存在）",{path:l.outcome.path}) : l.outcome.kind==='failed'?l.outcome.message:tz('Stop','停止')}
                  {l.outcome.kind==='written' && l.outcome.missingLUT && ' · '+tz('Missing LUT','缺少 LUT')+' · '+l.outcome.missingLUT}
                </div>
              ))}
              {!shareBatch.length && log.some((l) => l.outcome.kind === 'written') && (
                <button
                  className="btn"
                  onClick={() => {
                    const w = log.find((l) => l.outcome.kind === 'written');
                    if (w && w.outcome.kind === 'written') void platform().reveal(w.outcome.path);
                  }}
                >
                  {tz('Show in folder', '在文件夹中显示')}
                </button>
              )}
            </Section>
          </div>
        </aside>
        <main className="export-proof">
          <canvas ref={proof} data-testid="export-proof" />
        </main>
        <aside className="export-strip">
          {frames.map((p) => (
            <div key={p} className={'export-cell' + (p === selection ? ' open' : '')}>
              {/* The whole photograph, turned, the crop under a mask — as the filmstrip (§7.7). */}
              <Thumb path={p} geometry={p === selection ? geometry : (saved[p] ?? GEOMETRY_DEFAULT)} height={120} />
              <span>{frameTitle(p)}</span>
            </div>
          ))}
        </aside>
      </div>
    </div>
  );
}
