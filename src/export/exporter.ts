import {resolveFinishedContext} from '../native/finishedGeometry';
import {finishedContext} from '../native/localLayers';
import {drawnAdjustments} from '../native/drawnAdjustments';
import { settingsStore } from '../state/settings';
import { activeMarks, watermarkPatch } from '../native/watermarks';
import type { Sidecar } from '@shared/sidecar';
import { imagePlan, sheetPlan } from './printLayout';
import { runPixelJob } from './processPixels';
import type {FinishArgs} from './pixelJob';
export { filePixels } from './pixels';
import { loadLUT } from '../lut/library';
import { type Adjustments, PROPHOTO_MID_GREY, SRGB_MID_GREY, isNeutral } from '@shared/adjustments';
import { type Geometry, isIdentity, outputSize } from '@shared/geometry';
import type { FilmParams } from '@shared/params';
import type { StockCatalog } from '@shared/stocks';
import { host } from '../host/client';
import { baseName, joinPath, platform } from '../platform';
import { type ExportRecipe, extensionOf, hostFormat, resolveTarget, stem, stockToken } from './recipes';

export interface FrameToExport {
  path: string;
  session: string;
  params: FilmParams;
  adjustments: Adjustments;
  geometry: Geometry;
  native: { width: number; height: number };
  edit?:Sidecar;
  planned?:ReturnType<typeof imagePlan>;
  sheetPlan?:ReturnType<typeof sheetPlan>;
  batchDate?: Date;
  variantIndex?: number;
  displayName?: string;
}

export type ExportOutcome =
  | { kind: 'written'; path: string; width: number; height: number; carriesEdits: boolean; hdr?: string; hdrWhy?: string; missingLUT?:string }
  | { kind: 'stopped' }
  | { kind: 'skipped'; path: string }
  | { kind: 'failed'; message: string };

export function hostWrites(methods: readonly string[] | undefined): boolean {
  return !!methods?.includes('write_image');
}

export async function targetFor(r: ExportRecipe, f: FrameToExport, catalog: StockCatalog) {
  const dir0 = r.folder.kind === 'fixed' && r.folder.path.startsWith('/exports/') ? r.folder.path : '/exports';
  const dir = r.subfolder.trim() ? joinPath(dir0, r.subfolder.trim()) : dir0;
  const name = baseName(f.displayName ?? f.path).replace(/\.[^.]+$/, '');
  const base = stem(r, {
    originalName: name,
    filmStock: stockToken(catalog.stock(f.params.filmStock)?.name ?? f.params.filmStock),
    printStock: f.params.scanFilm || catalog.isPositive(f.params.filmStock) ? '' : f.params.digitalIntermediate ? 'Digital_Intermediate' : stockToken(catalog.stock(f.params.printStock)?.name ?? f.params.printStock),
    date: f.batchDate ?? new Date(), variantIndex: f.variantIndex,
  });
  return { dir, base };
}

export function outputFor(r: ExportRecipe, g: Geometry, native: { width: number; height: number }) {
  const o = outputSize(g, native);
  return r.sheet ? sheetPlan(r.sheet, o, r.ppi).size : imagePlan(r, o, settingsStore.getState().previewLongEdge).size;
}

export async function exportFrame(r: ExportRecipe, f: FrameToExport, catalog: StockCatalog, methods: readonly string[] | undefined, reserved = new Set<string>(),signal?:AbortSignal): Promise<ExportOutcome> {
  try {
    signal?.throwIfAborted();
    const { dir, base } = await targetFor(r, f, catalog);
    await platform().ensureDir(dir);
    let name = base;
    for (let n = 2; reserved.has(joinPath(dir, name + '.' + extensionOf(r))); n++) name = base + '-' + n;
    const target = await resolveTarget(dir, name, extensionOf(r), r.existing, (p) => reserved.has(p) ? Promise.resolve(true) : platform().pathExists(p), joinPath);
    if (!target) return { kind: 'skipped', path: joinPath(dir, `${base}.${extensionOf(r)}`) };
    reserved.add(target.path);
    if (r.format === 'di') {
      const res = await host().exportDi(f.session, f.params.printStock, target.path, target.overwrite,signal);
      return { kind: 'written', path: res.path, width: res.width, height: res.height, carriesEdits: false };
    }
    let adjustments=drawnAdjustments(f.adjustments,f.edit);
    let missingLUT:string|undefined;
    if(adjustments.enabled && adjustments.lut?.on && adjustments.lut.intensity>0 && !await loadLUT(adjustments.lut)){
      missingLUT=adjustments.lut.name;
      adjustments={...adjustments,lut:undefined};
    }
    const hasLayers=f.edit && !!finishedContext(f.edit,f.native);
    const marks=f.edit ? activeMarks(f.edit,'full') : [];
    const edited = !!marks.length || !!hasLayers || !isIdentity(f.geometry) || (adjustments.enabled && !isNeutral(adjustments));
    if (hostWrites(methods)) {
      const grade = !!hasLayers || adjustments.enabled && !isNeutral(adjustments);
      const display = grade ? 'display-p3' : r.colorSpace === 'sRGB' ? 'srgb' : r.colorSpace;
      const rr = await host().transport.request(
        'render',
        { session: f.session, tier: 'full', format: 'rgba16', display, file_transform:true },
        { timeoutMs: 1_800_000,signal },
      );
      const info = rr.result.image as { width: number; height: number; row_bytes: number };
      if (info.row_bytes !== info.width * 8 || rr.payload.byteLength !== info.row_bytes * info.height) throw new Error('Invalid full resolution image.');
      const bytes = rr.payload.byteOffset % 2 ? rr.payload.slice() : rr.payload;
      const src = new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
      const layers=f.edit && hasLayers ? await resolveFinishedContext(f.edit,f.native,f.session,f.path) : undefined;
      const cropped = outputSize(f.geometry, info);
      const sheet = f.sheetPlan ?? (r.sheet ? sheetPlan(r.sheet, cropped, r.ppi) : undefined);
      const plan = f.planned ?? imagePlan(r, cropped, settingsStore.getState().previewLongEdge);
      const out = sheet?.size ?? plan.size;
      const midGrey = !grade && r.colorSpace === 'prophoto' ? PROPHOTO_MID_GREY : SRGB_MID_GREY;
      const args:FinishArgs=[src,info,f.geometry,adjustments,out,midGrey,sheet,layers,undefined];
      let px:Uint16Array|Float32Array=src;
      if (grade) px=await runPixelJob([...args,'rgbf32'],signal);
      else if (sheet || edited || out.width!==info.width || out.height!==info.height) px=await runPixelJob(args,signal);
      signal?.throwIfAborted();
      const picture={x:0,y:0,...out};
      const markPatch=marks.length ? await watermarkPatch(marks,sheet?.placed??picture,sheet?.visible??picture) : undefined;
      const wantsGain=(f.edit?.hdr ?? settingsStore.getState().hdrByDefault) && !f.edit?.filmOff && !sheet && (r.format==='jpeg' || r.format==='heif');
      const w = await host().transport.request(
        'write_image',
        {
          path: target.path,
          format: hostFormat(r),
          quality: r.format === 'jpeg' || r.format === 'heif' ? r.quality : undefined,
          color_space: r.colorSpace,
          ...(grade ? {source_format:'rgbf32', source_color_space:'display-p3'} : {}),
          width: out.width,
          height: out.height,
          overwrite: target.overwrite,
          source_path: f.edit?.decode.exposurePair?.first ?? f.path,
          ...(markPatch ? {watermark_patch:markPatch} : {}),
          ...(wantsGain ? {hdr_session:f.session, hdr_headroom:f.edit?.hdrHeadroom ?? 4, hdr_slide:f.edit?.decode.exposurePair?.mode!=='pair' && catalog.isPositive(f.params.filmStock) && !grade, hdr_crop:f.geometry} : {}),
          export_metadata: true, resolution_ppi: sheet ? (r.ppi ?? 300) : plan.resolution,
        },
        { payload: new Uint8Array(px.buffer, px.byteOffset, px.byteLength), timeoutMs: 600_000,signal },
      );
      return { kind: 'written', path: String(w.result.path), width: out.width, height: out.height, carriesEdits: true,missingLUT,
        ...(wantsGain ? { hdr:String(w.result.hdr ?? 'SDR'), hdrWhy:w.result.hdr_why ? String(w.result.hdr_why) : undefined } : {}) };
    }
    if (r.format === 'heif') throw new Error('HEIF requires the native image writer.');
    const res = await host().exportImage({
      session: f.session,
      path: target.path,
      format: hostFormat(r) as 'jpeg' | 'png' | 'tiff8' | 'tiff16',
      quality: r.format === 'jpeg' ? r.quality : undefined,
      color_space: r.colorSpace,
      long_edge: r.longEdge || undefined,
      overwrite: target.overwrite,
    },signal);
    return { kind: 'written', path: res.path, width: res.width, height: res.height, missingLUT,carriesEdits: !edited };
  } catch (e) {
    if(signal?.aborted)return {kind:'stopped'};
    return { kind: 'failed', message: (e as Error).message };
  }
}

export async function exportCube(printStock: string, suggested: string): Promise<string | null> {
  const p = await platform().pickSave('Export .cube', suggested, 'cube');
  if (!p) return null;
  const r = await host().exportCube(printStock, p);
  return r.path;
}
