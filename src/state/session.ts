import {loadPairDates} from '../native/pairFacts';
// session.ts — the one session (the Mac's `Model/Session.swift`, reduced to
// what this port carries): the library, the open frame and its edits, the
// engine session behind it, undo, the clipboard and the view.
//
// Three kinds of edit, three costs (ARCHITECTURE.md §7.1):
//   params      → a `set_params` delta and a render (reprint if print-only)
//   adjustments → Layer 2 in the canvas shader, no host call
//   geometry    → native crop before metering; the canvas draws the crop gesture
//
// Pixels do not live in this store: `frames.ts` holds them, and the store
// carries a version number the canvas watches.

import { appendStep, moveToStep, splitHistory, type UndoEntry } from './editHistory';
import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';
import type { HelloResult, HostState, FileMetadata, OpenResult, Tier } from '@shared/protocol';
import {
  type FeatureGate,
  type FilmParams,
  type FilmSide,
  ALL_FEATURES,
  FILM_FRAME_CUSTOM,

  featureGate,
  filmFormatMM,
  filmFrameNamed,
  frameEDR,
  jsonEqual,
  clamp,
} from '@shared/params';
import { type Adjustments, ADJUSTMENTS_DEFAULT, isNeutral } from '@shared/adjustments';
import { type Geometry, GEOMETRY_DEFAULT, isIdentity, outputSize } from '@shared/geometry';
import { initialCameraCrop } from '../native/cameraCrop';
import { type DecodeSettings, type Sidecar, decodeSidecar, encodeSidecar, newSidecar } from '@shared/sidecar';
import { isRawPath, shownDecode } from '@shared/whiteBalance';
import { type ClipboardGroup, type SettingsClip, rememberedGroups, applyClip, clipChanges, shownAspect } from '@shared/clipboard';
import { EMPTY_CATALOG, type StockCatalog, isSlideStock, loadCatalog } from '@shared/stocks';
import { HostCallError, host } from '../host/client';
import { type FileEntry, baseName, dirName, platform } from '../platform';
import { rememberPhotoMetadata } from '../platform/library';
import { settingsStore } from './settings';
import { frameImages, makeThumbFromPrint } from './frames';
import { thumbs } from './thumbs';
import {applySourceChange,collectSourceChanges,type SourceChange} from '../library/sourceLinks';
import {cachedRender,saveRender} from '../settings/renderCache';
import { onMarksChanged } from '../native/watermarkLibrary';
import { activeMarks } from '../native/watermarks';
import { finishedContext, sceneInput } from '../native/localLayers';
import { forgetScene, installScene } from '../native/sceneTransport';
import { frameDecode, frameWire } from '../native/frame';
import {rememberPairReadings} from '../native/pairMeter';
import { fields as nativeFields } from '../native/options';
import type { WireParams } from '@shared/protocol';
import { tz } from '../i18n';

export type Tool = 'select' | 'hand' | 'crop';

export interface ViewState {
  /** Fit the output to the canvas; when false, `zoom` is native px → device px. */
  fit: boolean;
  zoom: number;
  /** Pan: the output point (0…1) at the canvas centre. */
  cx: number;
  cy: number;
}

export interface SessionState {
  // host
  hostState: HostState;
  hello: HelloResult | null;
  gate: FeatureGate;
  unsupported: string[];
  catalog: StockCatalog;
  // library
  folder: string | null;
  frames: FileEntry[];
  selection: string | null;
  picked: string[];
  savedGeometry: Record<string, Geometry>;
  thumbVersion: number;
  // the open frame
  sidecar: Sidecar;
  engineSession: string | null;
  nativeSize: { width: number; height: number } | null;
  metadata: FileMetadata | null;
  /** The open frame's kind as the host decoded it (`raw`, `tiff`, …); null until it lands. */
  frameKind: string | null;
  /** A decode-setting change (white balance) is being re-decoded. */
  redecoding: boolean;
  imageVersion: number;
  badge: Tier | null;
  developing: boolean;
  status: string;
  lastError: string | null;
  // view
  tool: Tool;
  view: ViewState;
  fitZoom: number;
  /** The canvas in device px (the navigator draws the visible part from it). */
  canvasPx: { width: number; height: number };
  showingOriginal: boolean;
  comparing: boolean;
  comparePosition: number;
  // edits
  undo: UndoEntry[];
  redo: UndoEntry[];
  earlier: boolean;
  clipboard: SettingsClip | null;
  clipboardGroups: ClipboardGroup[];
  // pages
  exportOpen: boolean;
  settingsOpen: boolean;
  aboutOpen: boolean;
  batchExporting: boolean;
}

const INITIAL: SessionState = {
  hostState: { phase: 'starting' },
  hello: null,
  gate: ALL_FEATURES,
  unsupported: [],
  catalog: EMPTY_CATALOG,
  folder: null,
  frames: [],
  selection: null,
  picked: [],
  savedGeometry: {},
  thumbVersion: 0,
  sidecar: newSidecar(),
  engineSession: null,
  nativeSize: null,
  metadata: null,
  frameKind: null,
  redecoding: false,
  imageVersion: 0,
  badge: null,
  developing: false,
  status: '',
  lastError: null,
  tool: 'select',
  fitZoom: 1,
  canvasPx: { width: 1, height: 1 },
  view: { fit: true, zoom: 1, cx: 0.5, cy: 0.5 },
  showingOriginal: false,
  comparing: false,
  comparePosition: 0.5,
  undo: [],
  redo: [],
  earlier: false,
  clipboard: null,
  clipboardGroups: rememberedGroups(),
  exportOpen: false,
  settingsOpen: false,
  aboutOpen: false,
  batchExporting: false,
};

export const sessionStore = createStore<SessionState>(() => INITIAL);
export const useSession = <T>(sel: (s: SessionState) => T): T => useStore(sessionStore, sel);
const get = () => sessionStore.getState();
const set = (p: Partial<SessionState>) => sessionStore.setState(p);

// ------------------------------------------------------------ the scheduler
//
// "Sent vs wanted" (`RenderScheduler.swift`): one render in flight; edits
// made while it runs only move what is wanted, and the loop catches up with
// the newest state when it lands. The original-resolution render starts
// 400 ms after the last edit and is dropped if anything moved meanwhile.

let sentParams: WireParams | null = null;
let wantedGen = 0;
let renderedGen = -1;

/** A cached preview or a print preceding a pending decode has no matching live curve. */
export function currentDevelopedPrint() {
  return renderedGen === wantedGen && frameImages.print?.geometryBaked ? frameImages.print : null;
}
let inFlight = false;
let fullTimer: ReturnType<typeof setTimeout> | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let lastUndoAt = -Infinity;
let lastUndoKey = '';
let gesture: {path:string; recorded:boolean; end:()=>void} | undefined;
let openGen = 0;
const FULL_DELAY_MS = 400;

function noteError(op: string, e: unknown) {
  const msg = e instanceof HostCallError ? `${e.message} (${e.code})` : e instanceof Error ? e.message : String(e);
  platform().log('error', `${op}: ${msg}`);
  set({ lastError: `${op}: ${msg}`, status: tz("{operation} failed: {message}","{operation} 失败：{message}",{operation:op,message:msg}) });
}

function previewEdge() {
  return settingsStore.getState().previewLongEdge;
}

export function frameFacts(s: SessionState) {
  return { metadata: s.metadata, stockName: s.catalog.stock(s.sidecar.params.filmStock)?.name,
    modified: s.frames.find(frame => frame.path === (s.sidecar.decode.exposurePair?.first??s.selection))?.mtime_ms };
}

function sourceCropOpen(s: SessionState) {
  return s.tool === 'crop' && settingsStore.getState().parametersTab === 'preDev';
}

export function developedSize(s: SessionState) {
  if (!s.nativeSize) return null;
  if (!s.sidecar.filmOff && s.sidecar.params.filmEdge.active && frameImages.print) {
    return { width: frameImages.print.width, height: frameImages.print.height };
  }
  // New double exposures and half-frame pairs already include each picture's
  // own crop in the dimensions returned by open/redecode.
  const pair=s.sidecar.decode.exposurePair;
  return pair?.mode==='pair' || pair?.doubleVersion===2 ? s.nativeSize : outputSize(s.sidecar.geometry, s.nativeSize);
}

function wireParams(): WireParams {
  const s = get();
  return frameWire(s.sidecar, s.gate, previewEdge(), sourceCropOpen(s), frameFacts(s));
}

/**
 * As Shot keeps the camera's pair in the sidecar too, once a decode reported
 * it (the Mac does the same when the decode lands). Derived: no undo step.
 */
function noteAsShot() {
  const s = get();
  const shot = s.metadata?.as_shot;
  const d = s.sidecar.decode;
  if (!shot || s.sidecar.decode.exposurePair) return;
  const next = shownDecode(d, { temperature: shot.temperature_k, tint: shot.tint });
  if (d.temperature === next.temperature && d.tint === next.tint) return;
  set({ sidecar: { ...s.sidecar, decode: next } });
  scheduleSave();
}

/** A placement is fitted to this frame's own metered scene after its first render. */
function placementRequest(s: Sidecar) {
  const p = s.params, l = p.sceneLatitude;
  const pair = s.decode.exposurePair;
  const span = 18 / (36 + (p.filmEdge.active ? 1 : pair?.spacing ?? 1));
  const right = pair?.swap ? !p.placementIsRight : p.placementIsRight;
  const start = right ? 1-span : 0, end = right ? 1 : span;
  const region = pair?.mode === 'pair' ? (pair.turned ? [0,start,1,end] : [start,0,end,1]) : undefined;
  return {highlight_pull_back:l.highlightPullBack,shadow_pull_back:l.shadowPullBack,rolloff:l.rolloff,max_lift:l.maxLift,
    norm:l.norm,shadow_percentile:l.shadowPercentile,highlight_percentile:l.highlightPercentile,...(region ? {region} : {})};
}

function nextPlacement(s: Sidecar, high: number, low: number): Sidecar {
  const sceneLatitude = {...s.params.sceneLatitude, highlightPullBack:high, shadowPullBack:low, active:false,
    highlightRoom:0, shadowRoom:0};
  return {...s, placementNeedsFit: high > 0 || low > 0, params:{...s.params,sceneLatitude}};
}

export function changePlacement(high: number, low: number) {
  updateEdit(e=>nextPlacement(e,high,low), tz('Scene placement','场景放置'));
}

export async function autoPlace() {
  const s = get(), sid=s.engineSession;
  if (!sid) return;
  try {
    const result = await host().sceneLatitude(sid,{...placementRequest(s.sidecar),highlight_pull_back:0,shadow_pull_back:0});
    const values=result.suggested as {valid:boolean;highlight_pull_back:number;shadow_pull_back:number};
    if (get().sidecar===s.sidecar && values?.valid) changePlacement(values.highlight_pull_back,values.shadow_pull_back);
  } catch (e) {noteError(tz('Scene placement','场景放置'),e);}
}

async function fitPlacement(sid: string, edit: Sidecar) {
  const reply = await host().sceneLatitude(sid,placementRequest(edit));
  const fit = reply.fit as {valid:boolean;params_delta?:Record<string,unknown>;issues?:{message?:string}[]};
  const d = fit?.params_delta, s = get();
  if (!s.sidecar.placementNeedsFit || s.engineSession !== sid || !jsonEqual(placementRequest(s.sidecar),placementRequest(edit))) return;
  const prior=s.sidecar.params.sceneLatitude;
  const updated = fit?.valid && d ? {...prior, active: d.scene_latitude_active === true,
    highlightKnee:Number(d.scene_latitude_highlight_knee), highlightRoom:Number(d.scene_latitude_highlight_room),
    shadowKnee:Number(d.scene_latitude_shadow_knee), shadowRoom:Number(d.scene_latitude_shadow_room)} :
    {...prior,active:false,highlightRoom:0,shadowRoom:0,highlightPullBack:0,shadowPullBack:0};
  set({sidecar:{...s.sidecar,placementNeedsFit:false,params:{...s.sidecar.params,sceneLatitude:updated}}});
  if (!fit?.valid) noteError(tz('Scene placement','场景放置'),new Error(fit?.issues?.[0]?.message || tz('This placement does not fit this frame.','此设置超出这张照片的范围。')));
  scheduleSave();
}

function previewSignature(s:SessionState,params:WireParams) {
  // External mask and watermark assets can be replaced under the same ID.
  if(!s.selection || s.sidecar.watermarks?.length || sceneInput(s.sidecar).length || s.sidecar.placementNeedsFit || s.redecoding || s.sidecar.decode.lensCorrection)return '';
  return JSON.stringify([2,s.hello?.build_info,s.hello?.host_version,s.nativeSize,frameFacts(s).modified,params,frameDecode(s.sidecar,isRawFrame())]);
}

export async function requestPrint(): Promise<void> {
  wantedGen++;
  if (fullTimer) clearTimeout(fullTimer);
  if (inFlight) return;
  const sid = get().engineSession;
  if (!sid) return;
  inFlight = true;
  try {
    for (;;) {
      const gen = wantedGen;
      const s = get();
      if (s.engineSession !== sid) return;
      if (s.sidecar.decode.exposurePair?.mode==='pair' && s.sidecar.params.dateBack.active) {
        await loadPairDates(s.sidecar);
        if (s.engineSession!==get().engineSession) return;
        if (gen!==wantedGen) continue;
      }
      const want = wireParams();
      if (s.nativeSize) {
        const stamp = await installScene(sid,sceneInput(s.sidecar),s.nativeSize);
        if (stamp || sentParams?.scene_layers) want.scene_layers = stamp;
      }
      if (sentParams?.pair_print_layers && !want.pair_print_layers) want.pair_print_layers = '';
      const delta: WireParams = {};
      for (const key of new Set([...Object.keys(sentParams ?? {}), ...Object.keys(want)])) {
        if (key === 'product_defaults') continue;
        const value = want[key] ?? nativeFields.get(key)?.default;
        if (value !== undefined && value !== sentParams?.[key]) delta[key] = value;
      }
      const changed = Object.keys(delta);
      if (changed.length) await host().setParams(sid, delta);
      sentParams = want;
      const reprint = changed.length > 0 && changed.every(key => key === 'pair_print_layers' || nativeFields.get(key)?.layer === 'print');
      const signature=previewSignature(s,want);
      if(s.selection && !frameImages.print && signature){
        // Show a matching previously developed picture while the new session warms.
        // The native render still runs, including its own metering and grain.
        void (async()=>{
          const first=s.view.fit ? 'preview' : 'full';
          const preview=await cachedRender(s.selection!,first,signature) ?? await cachedRender(s.selection!,first==='full'?'preview':'full',signature);
          if(preview && gen===wantedGen && get().engineSession===sid && !frameImages.print){frameImages.print=preview;set({imageVersion:get().imageVersion+1,badge:'preview'});}
        })();
      }
      const r = await host().render(sid, 'live', { reprint });
      if (get().engineSession !== sid) return;
      if (gen !== wantedGen) continue;
      if (s.sidecar.placementNeedsFit && s.gate.sceneLatitude && !s.sidecar.filmOff) {
        await fitPlacement(sid,s.sidecar);
        if (get().engineSession !== sid) return;
        if (!get().sidecar.placementNeedsFit || gen !== wantedGen) continue;
      }
      r.geometryBaked = !sourceCropOpen(s);
      frameImages.print = r;
      renderedGen = gen;
      set({ imageVersion: get().imageVersion + 1, badge: 'preview', status: '' });
      if (gen === wantedGen) break;
    }
  } catch (e) {
    noteError(tz('Render', '渲染'), e);
  } finally {
    inFlight = false;
    if (get().engineSession && get().engineSession !== sid) void requestPrint();
  }
  scheduleFull();
}

function scheduleFull() {
  if (fullTimer) clearTimeout(fullTimer);
  // An export run renders the frame itself, at the file's own resolution.
  if (get().batchExporting) return;
  const gen = wantedGen;
  fullTimer = setTimeout(() => void renderFull(gen), FULL_DELAY_MS);
}

async function renderFull(gen: number) {
  const s = get();
  const sid = s.engineSession;
  if (!sid || inFlight || gen !== wantedGen) return;
  const native = s.nativeSize;
  if(s.selection && sentParams && frameImages.print?.tier==='live')void saveRender(s.selection,'preview',previewSignature(s,sentParams),frameImages.print,settingsStore.getState().previewBudgetGB*2**30);
  // A frame no larger than the preview edge is already at its own size.
  if (native && Math.max(native.width, native.height) <= previewEdge()) {
    set({ badge: 'full' });
    await refreshThumb();
    return;
  }
  inFlight = true;
  try {
    const t0 = performance.now();
    const r = await host().render(sid, 'full');
    // Dropped when the generation, selection or session moved (ARCHITECTURE §7.3).
    if (gen !== wantedGen || get().engineSession !== sid) return;
    r.geometryBaked = !sourceCropOpen(s);
    frameImages.print = r;
    renderedGen = gen;
    if(s.selection && sentParams)void saveRender(s.selection,'full',previewSignature(s,sentParams),r,settingsStore.getState().fullBudgetGB*2**30);
    platform().log('info', `session: full render ${r.width}x${r.height} landed in ${Math.round(performance.now() - t0)} ms`);
    set({ imageVersion: get().imageVersion + 1, badge: 'full' });
    await refreshThumb();
  } catch (e) {
    noteError(tz('Full render', '全尺寸渲染'), e);
  } finally {
    inFlight = false;
    if (gen !== wantedGen) void requestPrint();
  }
}

async function refreshThumb() {
  const s = get();
  if (!s.selection || !frameImages.print || s.tool === 'crop') return;
  // The canvas publishes the thumbnail after the finished adjustments, crop and marks.
  // An asynchronous native thumbnail must not overwrite that finished image.
  const edit = s.sidecar;
  if (!isIdentity(edit.printCrop) || activeMarks(edit, 'full').length || finishedContext(edit, s.nativeSize) ||
      (edit.adjustments.enabled && (edit.adjustments.lut?.on || !isNeutral(edit.adjustments)))) return;
  const print = frameImages.print;
  const url = await makeThumbFromPrint(print);
  if (!url) return;
  const current = get();
  if (current.selection !== s.selection || current.sidecar !== edit || frameImages.print !== print || current.tool === 'crop') {
    URL.revokeObjectURL(url);
    return;
  }
  thumbs.setPrint(s.selection, url, print.geometryBaked && !isIdentity(edit.geometry), edit);
  set({ thumbVersion: current.thumbVersion + 1 });
}

// -------------------------------------------------------------- persistence

function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void flushSave(), 500);
}

const pendingSources=new Map<string,SourceChange>();
let saving=Promise.resolve();
function linkedEdit(s:SessionState,next:Sidecar) {
  return s.selection?.includes('/compositions/') ? collectSourceChanges(s.sidecar,next,pendingSources) : next;
}
async function saveFrame(s:Pick<SessionState,'sidecar'|'nativeSize'|'undo'|'redo'|'earlier'>,path:string,changes:Map<string,SourceChange>){
  for(const [source,change] of changes){
    const {edit,history}=splitHistory(await platform().sidecarLoad(source,true));
    const photo=edit?decodeSidecar(edit):newFrameSidecar(source);
    const next=applySourceChange(photo,change);
    if(next===photo)continue;
    await platform().sidecarSave(source,{...encodeSidecar(next),webEditHistory:appendStep(history,photo,change.cut?tz('Crop','裁切'):tz('Decode','解码'))});
    thumbs.invalidate(source);
    set({savedGeometry:{...get().savedGeometry,[source]:next.geometry}});
  }
  await platform().sidecarSave(path,{...encodeSidecar(s.sidecar,s.nativeSize),
    webEditHistory:{undo:s.undo,redo:s.redo,earlier:s.earlier}});
  const dirty=new Set([path,...changes.keys()]);
  for(const row of get().frames){
    const p=row.composition;
    if(p && row.path!==path && (dirty.has(p.first)||(p.second && dirty.has(p.second))))thumbs.invalidate(row.path);
  }
  set({savedGeometry:{...get().savedGeometry,[path]:s.sidecar.geometry}});
}

export async function flushSave(): Promise<void> {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  } else return saving;
  const s = get();
  const path=s.selection;
  if (!path) return saving;
  const changes=new Map(pendingSources);
  pendingSources.clear();
  saving=saving.then(()=>saveFrame(s,path,changes)).catch(e=>noteError(tz('Saving settings','保存设置'),e));
  return saving;
}

function pushUndo(label = tz('Edit','编辑'), key = '') {
  const now = performance.now();
  const s = get();
  if (!s.selection || s.batchExporting) return;
  if (gesture && gesture.path === s.selection) {
    if (gesture.recorded) return;
    gesture.recorded = true;
    set(appendStep(s, s.sidecar, label));
    return;
  }
  const combine = key && lastUndoKey === key && !s.redo.length && now - lastUndoAt < 500;
  lastUndoAt = now;
  lastUndoKey = key;
  if (!combine) set(appendStep(s, s.sidecar, label));
}

function recordChange<T extends object>(before: T, after: T, group: string, label: string) {
  const changed = Object.keys(after).filter(k => !jsonEqual(before[k as keyof T], after[k as keyof T]));
  const key = group + '.' + changed.join('.');
  pushUndo(changed.length === 1 ? label + ' · ' + changed[0] : label, key);
}

/** The single door for a Layer 1 edit. */
export function setParams(fn: (p: FilmParams) => FilmParams) {
  const s = get();
  if (s.batchExporting) return;
  const next = fn(s.sidecar.params);
  if (jsonEqual(next, s.sidecar.params)) return;
  const prefs = settingsStore.getState();
  if (next.filmStock !== s.sidecar.params.filmStock || next.printStock !== s.sidecar.params.printStock) {
    prefs.set('lastFilm', next.filmStock);
    prefs.set('lastPaper', next.printStock);
  }
  recordChange(s.sidecar.params, next, 'params', tz('Develop','冲洗'));
  const pair=s.sidecar.decode.exposurePair;
  const resetDates=pair?.mode==='pair' && !s.sidecar.params.dateBack.active && next.dateBack.active &&
    pair.firstDated===false && pair.secondDated===false;
  const decode=resetDates?{...s.sidecar.decode,exposurePair:{...pair,firstDated:true,secondDated:true}}:s.sidecar.decode;
  set({ sidecar: { ...get().sidecar,decode, params: next, state: get().sidecar.state === 'processed' ? 'stale' : get().sidecar.state } });
  scheduleSave();
  if (!jsonEqual(frameDecode(get().sidecar, isRawFrame()), frameDecode(s.sidecar, isRawFrame()))) scheduleRedecode();
  else void requestPrint();
}

/** A Layer 2 edit: one draw. */
export function setAdjustments(fn: (a: Adjustments) => Adjustments) {
  const s = get();
  const next = fn(s.sidecar.adjustments);
  if (jsonEqual(next, s.sidecar.adjustments)) return;
  if (s.batchExporting) return;
  recordChange(s.sidecar.adjustments, next, 'adjust', tz('Print adjustment','成片调整'));
  set({ sidecar: { ...s.sidecar, adjustments: next } });
  scheduleSave();
}

/** Preview the gesture immediately; commit the cut to the engine when the tool closes. */
export function setGeometry(fn: (g: Geometry) => Geometry, _opts: { coalesce?: boolean } = {}) {
  const s = get();
  if (settingsStore.getState().parametersTab === 'postDev') {
    if (s.batchExporting) return;
    const { vertical, horizontal, ...printCrop } = fn(s.sidecar.printCrop);
    if (jsonEqual(printCrop, s.sidecar.printCrop)) return;
    pushUndo(tz('Print crop','成片裁剪'), 'printCrop');
    set({ sidecar: { ...s.sidecar, printCrop } });
    scheduleSave();
    return;
  }
  const next = fn(s.sidecar.geometry);
  if (jsonEqual(next, s.sidecar.geometry)) return;
  if (s.batchExporting) return;
  pushUndo(tz('Crop','裁切'), 'geometry');
  set({ sidecar: linkedEdit(s,{ ...s.sidecar, geometry: next }), savedGeometry: s.selection ? { ...s.savedGeometry, [s.selection]: next } : s.savedGeometry });
  scheduleSave();
  if (settingsStore.getState().recalculateEffectsAfterCrop) recomputeFilmFormat();
  if (!jsonEqual(frameDecode(get().sidecar, isRawFrame()), frameDecode(s.sidecar, isRawFrame()))) scheduleRedecode();
  else if (s.tool !== 'crop') void requestPrint();
}

/**
 * A decode edit (camera white balance): the host decodes the file again
 * (`redecode`, R2) and the frame re-renders with the same params. Debounced:
 * a decode is the slow part of an open, so a drag decodes once it settles.
 */
export function setDecode(fn: (d: DecodeSettings) => DecodeSettings) {
  const s = get();
  if (s.batchExporting) return;
  const next = fn(s.sidecar.decode);
  if (jsonEqual(next, s.sidecar.decode)) return;
  recordChange(s.sidecar.decode, next, 'decode', tz('Decode','解码'));
  set({ sidecar: linkedEdit(s,{ ...get().sidecar, decode: next, state: get().sidecar.state === 'processed' ? 'stale' : get().sidecar.state }) });
  scheduleSave();
  if (jsonEqual(frameDecode(get().sidecar, isRawFrame()), frameDecode(s.sidecar, isRawFrame()))) void requestPrint();
  else scheduleRedecode();
}

/** Whether this host can re-decode (it lists `redecode` in `hello.methods`). */
export function hostRedecodes(methods: readonly string[] | undefined): boolean {
  return !!methods?.includes('redecode');
}

let decodeTimer: ReturnType<typeof setTimeout> | null = null;
/** The wire decode the engine session was last decoded with. */
let sentDecode: string | null = null;
const REDECODE_DELAY_MS = 350;

function scheduleRedecode() {
  if (decodeTimer) clearTimeout(decodeTimer);
  // Whatever full render was coming would show the old decode.
  if (fullTimer) clearTimeout(fullTimer);
  wantedGen++;
  decodeTimer = setTimeout(() => void redecodeNow(), REDECODE_DELAY_MS);
}

function keepPairMeter(edit:Sidecar,reply:OpenResult) {
  const current=get().sidecar,next=rememberPairReadings(edit,current,reply.pair);
  if(next!==current){set({sidecar:next});scheduleSave();}
}
async function redecodeNow() {
  decodeTimer = null;
  const s = get();
  const sid = s.engineSession;
  if (!sid || !s.selection) return;
  const wire = frameDecode(s.sidecar, isRawFrame());
  const key = JSON.stringify(wire);
  if (key === sentDecode || !hostRedecodes(s.hello?.methods)) {
    void requestPrint();
    return;
  }
  set({ redecoding: true, status: tz('Decoding the original…', '正在重新解码原片…') });
  try {
    const r = await host().redecode(sid, wire ?? {});
    if (get().engineSession !== sid) return;
    keepPairMeter(s.sidecar,r);
    forgetScene(sid);
    sentDecode = key;
    set({ nativeSize: { width: r.width, height: r.height }, metadata: r.metadata ?? get().metadata, status: '' });
    noteAsShot();
    void requestPrint();
  } catch (e) {
    noteError(tz('White balance', '白平衡'), e);
  } finally {
    set({ redecoding: false });
  }
}

function isRawFrame(): boolean {
  const s = get();
  if (s.frameKind) return s.frameKind === 'raw';
  return !!s.selection && isRawPath(s.sidecar.decode.exposurePair?.first??s.selection);
}

export function beginGesture(pointer:boolean|number=false) {
  gesture?.end();
  const path = get().selection;
  if (!path) return;
  lastUndoKey = '';
  const stop = (event?:Event) => {
    if(typeof pointer==='number' && event && 'pointerId' in event && event.pointerId!==pointer)return;
    if (gesture?.end === stop) gesture = undefined;
    if (typeof window !== 'undefined') {
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
      window.removeEventListener('blur', stop);
    }
  };
  gesture = { path, recorded:false, end:stop };
  if (pointer!==false && typeof window !== 'undefined') {
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
    window.addEventListener('blur', stop);
  } else queueMicrotask(stop);
}

/** Commit a compound edit in one history step and schedule only the work it actually changes. */
function applyEdit(next: Sidecar) {
  const s = get();
  next=linkedEdit(s,next);
  const pair=next.decode.exposurePair;
  const previous=s.sidecar.decode.exposurePair;
  const changePhoto=pair?.first!==previous?.first;
  const frames=pair?.first && (changePhoto||pair.second!==previous?.second) ? s.frames.map(row=>
    row.path===s.selection && row.composition ? {...row,composition:{...row.composition,first:pair.first!,second:pair.second}}:row) : s.frames;
  const decodeMoved = !jsonEqual(frameDecode(next, isRawFrame()), frameDecode(s.sidecar, isRawFrame()));
  const shootMoved = !jsonEqual(frameWire(next, s.gate), frameWire(s.sidecar, s.gate));
  const sceneMoved = !jsonEqual(sceneInput(next),sceneInput(s.sidecar));
  const lookMoved = changePhoto || shootMoved || decodeMoved || sceneMoved;
  const state = lookMoved && next.state === 'processed' ? 'stale' : next.state;
  set({ frames,sidecar: { ...next, state },
    savedGeometry: s.selection ? { ...s.savedGeometry, [s.selection]: next.geometry } : s.savedGeometry });
  scheduleSave();
  if(changePhoto && s.selection)void reopenSource(s.selection,pair?.first??s.selection);
  else if (decodeMoved) scheduleRedecode();
  else if (shootMoved || sceneMoved || next.placementNeedsFit) void requestPrint();
}

export function updateEdit(change: (sidecar: Sidecar) => Sidecar, label = tz('Edit','编辑')) {
  const s = get();
  if (!s.selection || s.batchExporting) return;
  const next = change(s.sidecar);
  if (jsonEqual(next, s.sidecar)) return;
  pushUndo(label);
  applyEdit(next);
}

export function goToStep(index: number) {
  const s = get();
  if (!s.selection || s.batchExporting || !Number.isInteger(index) || index < 0 ||
      index > s.undo.length + s.redo.length || index === s.undo.length) return;
  const { undo, redo, edit } = moveToStep(s, s.sidecar, index);
  set({ undo, redo });
  gesture?.end();
  lastUndoKey = '';
  // Clear optional fields absent from the earlier snapshot (film bypass, layers and future additions).
  const { raw, schemaVersion, decoder, state, solvedEV } = s.sidecar;
  applyEdit({ raw, schemaVersion, decoder, state, solvedEV, ...edit });
}

export function undo() { goToStep(get().undo.length - 1); }
export function redo() { goToStep(get().undo.length + 1); }

export function clearHistory() {
  if (!get().selection || get().batchExporting) return;
  set({ undo: [], redo: [], earlier: false });
  lastUndoKey = '';
  scheduleSave();
}

// ------------------------------------------------------------ film format

function aspectOf(): number {
  const n = get().nativeSize;
  if (!n) return 1.5;
  const g = get().sidecar.geometry;
  if (settingsStore.getState().recalculateEffectsAfterCrop) {
    const o = outputSize(g, n);
    return Math.max(o.width, o.height) / Math.min(o.width, o.height);
  }
  return Math.max(n.width, n.height) / Math.max(1, Math.min(n.width, n.height));
}

function cropScale(): number {
  if (!settingsStore.getState().recalculateEffectsAfterCrop) return 1;
  const c = get().sidecar.geometry.crop;
  return 1 / Math.max(Math.max(c.width, c.height), 1e-3);
}

function derived(side: FilmSide, mm: number, frame = get().sidecar.params.filmFrame) {
  return filmFormatMM(side, mm, aspectOf(), cropScale(), frame);
}

export function recomputeFilmFormat() {
  const p = get().sidecar.params;
  const pair=get().sidecar.decode.exposurePair;
  const mm = pair?.mode==='pair'?36+(p.filmEdge.active?1:pair.spacing??1):derived(p.filmSide, p.sideLengthMM);
  // Derived, not an edit: no undo step (the Mac writes it before the open).
  if (Math.abs(mm - p.filmFormatMM) > 0.001) {
    set({ sidecar: { ...get().sidecar, params: { ...get().sidecar.params, filmFormatMM: mm } } });
    scheduleSave();
    void requestPrint();
  }
}

export function setFilmFrame(id: string) {
  setParams((p) => {
    const f = filmFrameNamed(id);
    const side = id === FILM_FRAME_CUSTOM.id ? p.sideLengthMM : p.filmSide === 'short' ? f.short : f.long;
    return { ...p, filmFrame: f.id, sideLengthMM: side, filmFormatMM: derived(p.filmSide, side, f.id) };
  });
}
export function setFilmSide(side: FilmSide) {
  setParams((p) => {
    const mm = p.filmFrame !== FILM_FRAME_CUSTOM.id ? (side === 'short' ? filmFrameNamed(p.filmFrame).short : filmFrameNamed(p.filmFrame).long) : p.sideLengthMM;
    return { ...p, filmSide: side, sideLengthMM: mm, filmFormatMM: derived(side, mm) };
  });
}
export function setSideLengthMM(mm: number) {
  setParams((p) => {
    const v = clamp(mm, 1, 500);
    return { ...p, filmFrame: FILM_FRAME_CUSTOM.id, sideLengthMM: v, filmFormatMM: derived(p.filmSide, v, FILM_FRAME_CUSTOM.id) };
  });
}

// ------------------------------------------------------------------ library

export async function openFolder(dir: string) {
  if (get().batchExporting) return;
  try {
    const files = await platform().listImages(dir);
    await setLibrary(dir, files);
    settingsStore.getState().set('lastFolder', dir);
    if (files[0]) await select(files[0].path);
  } catch (e) {
    noteError(tz('Opening the folder', '打开文件夹'), e);
  }
}

/** One door for dropped, argv and dialog paths (`Session.dropped(files:)`). */
export async function openPaths(paths: string[]) {
  if (get().batchExporting || !paths.length) return;
  try {
    const entries = await platform().expandPaths(paths);
    if (!entries.length) {
      set({ status: tz('Nothing there SpektraLab can open.', '没有 SpektraLab 能打开的文件。') });
      return;
    }
    // One file is "edit this": its folder comes along around it.
    if (entries.length === 1 && paths.length === 1 && paths[0] === entries[0]!.path) {
      const dir = dirName(entries[0]!.path);
      const all = await platform().listImages(dir).catch(() => entries);
      await setLibrary(dir, all.length ? all : entries);
      await select(entries[0]!.path);
      return;
    }
    const known = new Set(get().frames.map((f) => f.path));
    if (entries.every((e) => known.has(e.path))) {
      await select(entries[0]!.path);
      return;
    }
    const folder = paths.length === 1 ? paths[0]! : dirName(entries[0]!.path);
    await setLibrary(folder, entries);
    await select(entries[0]!.path);
  } catch (e) {
    noteError(tz('Opening', '打开'), e);
  }
}

export async function reloadLibraryAfterRemoval(files: FileEntry[], preferredPath?:string) {
  const current = get().selection;
  const selected = files.find(f => f.path === preferredPath) ?? files.find(f => f.path === current) ?? files[0];
  if (current && !files.some(f => f.path === current)) {
    ++openGen;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
  }
  await setLibrary(get().folder ?? '/imports/library', files);
  if (selected) await select(selected.path);
}

async function setLibrary(folder: string, files: FileEntry[]) {
  await flushSave();
  await closeEngineSession();
  thumbs.reset();
  frameImages.print = null;
  frameImages.original = null;
  set({ folder, frames: files, selection: null, sidecar: newSidecar(), undo: [], redo: [], earlier: false, nativeSize: null, metadata: null, frameKind: null, picked: [], savedGeometry: {}, thumbVersion: get().thumbVersion + 1, imageVersion: get().imageVersion + 1, badge: null });
  void platform().setTitle(`SpektraLab — ${baseName(folder)}`);
  // The thumbnails' crop masks come from each frame's saved geometry.
  void Promise.all(
    files.map(async (f) => {
      const raw = await platform().sidecarLoad(f.path).catch(() => null);
      return raw ? ([f.path, decodeSidecar(raw).geometry] as const) : null;
    }),
  ).then((rows) => {
    const g: Record<string, Geometry> = {};
    for (const r of rows) if (r) g[r[0]] = r[1];
    set({ savedGeometry: { ...g, ...get().savedGeometry } });
  });
}

async function closeEngineSession() {
  const sid = get().engineSession;
  set({ engineSession: null });
  sentParams = null;
  sentDecode = null;
  wantedGen++;
  if (fullTimer) clearTimeout(fullTimer);
  if (decodeTimer) clearTimeout(decodeTimer);
  decodeTimer = null;
  if (sid) { forgetScene(sid); await host().close(sid).catch(() => {}); }
}

/** A plain click: picks exactly this frame and opens it (`Session.click`). */
export function click(path: string, additive = false) {
  const s = get();
  if (s.batchExporting) return;
  if (!additive) {
    set({ picked: [path] });
    void select(path);
    return;
  }
  togglePick(path);
}

export function togglePick(path: string) {
  const s = get();
  if (s.batchExporting) return;
  if (!s.picked.includes(path)) set({ picked: [...s.picked, path] });
  else if (path !== s.selection) set({ picked: s.picked.filter((p) => p !== path) });
}

export function selectAllFrames() {
  const s = get();
  if (s.batchExporting || !s.frames.length) return;
  set({ picked: s.frames.map((f) => f.path) });
  if (!s.selection) void select(s.frames[0]!.path);
}

export function selectRelative(delta: number) {
  const s = get();
  if (s.batchExporting || !s.selection) return;
  const i = s.frames.findIndex((f) => f.path === s.selection);
  const j = clamp(i + delta, 0, s.frames.length - 1);
  if (i >= 0 && j !== i) click(s.frames[j]!.path);
}

/**
 * Put a frame on the canvas. **Not guarded by `batchExporting`**: it is the
 * export run's own door (AGENTS.md trap 34). Everything a person does goes
 * through `click`/`openPaths`, which are.
 */
export function newFrameSidecar(path: string): Sidecar {
  const prefs = settingsStore.getState(), catalog = get().catalog;
  const fresh = newSidecar(isRawPath(path));
  const film = prefs.newFrameFilm || prefs.lastFilm;
  const paper = prefs.newFramePaper || prefs.lastPaper;
  const seed = () => Math.floor(Math.random() * 2147483647) + 1;
  const cameraSeed = prefs.cameraSeed >= 1 && prefs.cameraSeed <= 999 ? prefs.cameraSeed : 1 + Math.floor(Math.random() * 999);
  if (cameraSeed !== prefs.cameraSeed) prefs.set('cameraSeed', cameraSeed);
  const frameSeed = seed();
  const filmStock = catalog.stock(film)?.stage === 'filming' ? film : fresh.params.filmStock;
  const printStock = catalog.stock(paper)?.stage === 'printing' && catalog.canPrint(filmStock,paper) ? paper : catalog.ownPaper(filmStock) ?? fresh.params.printStock;
  return { ...fresh, ...(isRawPath(path) && prefs.defaultRawMode==='headroom' ? {decode:{...fresh.decode,rawMode:'headroom' as const}} : {}),
    raw: { frameSeed }, params: { ...fresh.params, filmStock, printStock, scanFilm: catalog.isPositive(filmStock),
    filmEdge: { ...fresh.params.filmEdge, frameSeed, cameraSeed, seeded: true } } };
}
export async function select(path: string): Promise<void> {
  if (path === get().selection && get().engineSession) return;
  if (get().hostState.phase !== 'ready') await host().state();
  const gen = ++openGen;
  await flushSave();
  await closeEngineSession();
  frameImages.print = null;
  frameImages.original = null;
  const { edit: raw, history } = splitHistory(await platform().sidecarLoad(path, true));
  if (gen !== openGen) return;
  lastUndoKey = '';
  const sidecar = raw ? decodeSidecar(raw) : newFrameSidecar(path);
  set({
    selection: path,
    picked: get().picked.includes(path) ? get().picked : [path],
    sidecar,
    nativeSize: null,
    metadata: null,
    frameKind: null,
    badge: null,
    lastError: null,
    ...history,
    imageVersion: get().imageVersion + 1,
    view: { fit: true, zoom: 1, cx: 0.5, cy: 0.5 },
    showingOriginal: false,
    status: tz("Opening {file}…","正在打开 {file}…",{file:baseName(path)}),
  });
  void loadOriginal(sidecar.decode.exposurePair?.first??path, gen);
  await develop(path, gen);
}

async function reopenSource(path:string,source:string) {
  const gen=++openGen;
  frameImages.original=null;
  frameImages.print=null;
  set({nativeSize:null,metadata:null,frameKind:null,showingOriginal:false,imageVersion:get().imageVersion+1});
  await closeEngineSession();
  if(gen!==openGen || get().selection!==path)return;
  void loadOriginal(source,gen);
  await develop(path,gen);
}

async function loadOriginal(path: string, gen: number) {
  try {
    const img = await host().thumbnail(path, 2048);
    if (gen !== openGen) return;
    frameImages.original = img;
    set({ imageVersion: get().imageVersion + 1 });
  } catch {
    /* no original to compare against; the print still shows */
  }
}

async function develop(path: string, gen: number) {
  if (get().hostState.phase !== 'ready') {
    set({ status: tz('Waiting for the engine…', '正在等待引擎…') });
    return;
  }
  set({ developing: true });
  try {
    const t0 = performance.now();
    const originalEdit = get().sidecar;
    path=originalEdit.decode.exposurePair?.first??path;
    const initialEdit = await initialCameraCrop(path, originalEdit);
    if (gen !== openGen) return;
    if (initialEdit !== originalEdit && get().sidecar === originalEdit) {
      set({sidecar:initialEdit});
      scheduleSave();
    }
    const initialParams = wireParams();
    const requested=get().sidecar;
    const decode = frameDecode(requested, isRawPath(path));
    let r;
    try {
      r = await host().open(path, initialParams, decode);
    } catch (e) {
      // A host without R2 refuses the decode key: open with the camera's own.
      if (!(decode && !get().sidecar.params.filmEdge.active && !get().sidecar.decode.exposurePair && !get().sidecar.decode.lensCorrection && !get().sidecar.decode.rawMode && e instanceof HostCallError && e.code === 'unsupported')) throw e;
      r = await host().open(path, initialParams);
    }
    if (gen !== openGen) {
      void host().close(r.session).catch(() => {});
      return;
    }
    sentParams = initialParams;
    keepPairMeter(requested,r);
    sentDecode = JSON.stringify(decode);
    set({ engineSession: r.session, nativeSize: { width: r.width, height: r.height }, metadata: r.metadata, frameKind: r.kind ?? (isRawPath(path) ? 'raw' : null) });
    if (r.metadata && !initialEdit.decode.exposurePair) void rememberPhotoMetadata(path,{...r.metadata,width:r.width,height:r.height}).catch(() => {});
    noteAsShot();
    platform().log(
      'info',
      `session: open path (ms): decode ${r.timings_ms?.decode ?? '?'} · open ${r.timings_ms?.open ?? '?'} · TOTAL ${Math.round(performance.now() - t0)} · core=${get().hello?.capabilities?.backend?.render_core ?? '?'}`,
    );
    recomputeFilmFormat();
    await requestPrint();
    if (gen !== openGen) return;
    const sc = get().sidecar;
    if (sc.state === 'unprocessed') {
      set({ sidecar: { ...sc, state: 'processed' } });
      scheduleSave();
    }
  } catch (e) {
    noteError(tz("Opening {file}","打开 {file}",{file:baseName(path)}), e);
  } finally {
    if (gen === openGen) set({ developing: false });
  }
}

/** Process: auto-exposure and the enlarger's filter pack for this paper. */
export async function solveNow() {
  const s = get();
  if (!s.engineSession || s.developing) return;
  set({ developing: true, status: tz('Solving…', '正在配光…') });
  try {
    await host().solve(s.engineSession, 'both');
    // The pack is the engine's now; the user's shifts return to neutral.
    sentParams = null;
    setParams((p) => ({ ...p, yFilterShift: 0, mFilterShift: 0 }));
    void requestPrint();
    set({ status: tz('Solved.', '配光完成。') });
  } catch (e) {
    noteError(tz('Process', '配光'), e);
  } finally {
    set({ developing: false });
  }
}

export function resetParams() {
  setParams((p) => ({
    ...p,
    exposureCompensationEV: 0,
    autoExposure: true,
    autoExposureMethod: 'balanced',
    printBrightnessStops: 0,
    yFilterShift: 0,
    mFilterShift: 0,
    preflashExposure: 0,
  }));
}
export function resetAdjustments() {
  setAdjustments(() => ({ ...ADJUSTMENTS_DEFAULT }));
}
export function resetCrop() {
  setGeometry(() => GEOMETRY_DEFAULT);
}

// ---------------------------------------------------------------- clipboard

export function copySettings() {
  const s = get();
  if (!s.selection || !s.clipboardGroups.length) return;
  try { localStorage.setItem('spk.clipboard.groups',JSON.stringify(s.clipboardGroups)); } catch { /* storage unavailable */ }
  set({
    clipboard: { groups: s.clipboardGroups, settings: s.sidecar, sourceName: baseName(s.selection),sourceAspect:shownAspect(s.nativeSize,s.sidecar) },
    status: tz("Copied {groups} groups from {file}.","已从 {file} 拷贝 {groups} 组设置。",{groups:s.clipboardGroups.length,file:baseName(s.selection)}),
  });
}

async function withMarkLibrary(clip:SettingsClip):Promise<SettingsClip> {
  if(!clip.groups.includes('watermark'))return clip;
  const {markList}=await import('../native/watermarkLibrary');
  return {...clip,availableMarks:(await markList()).map(m=>m.id)};
}

async function pasteCurrent(clip: SettingsClip) {
  const s=get();
  if(!s.selection || s.batchExporting)return false;
  const aspect=shownAspect(s.nativeSize,s.sidecar);
  if(!clipChanges(clip,s.sidecar,aspect))return false;
  updateEdit(current=>{
    const next=applyClip(clip,current,aspect);
    return next.state==='unprocessed'?{...next,state:'stale'}:next;
  },tz('Paste settings','粘贴设置'));
  // Library mode has no mounted editor canvas to publish a finished thumbnail.
  await flushSave();
  thumbs.invalidate(s.selection);
  return true;
}

async function pasteFrame(clip: SettingsClip, path: string): Promise<boolean> {
  if(get().selection===path)return pasteCurrent(clip);
  const { edit: raw, history } = splitHistory(await platform().sidecarLoad(path, true));
  const target = raw ? decodeSidecar(raw) : newFrameSidecar(path);
  const aspect=clip.groups.includes('filmEdgeAndDateBack') ? shownAspect(await host().probe(target.decode.exposurePair?.first??path).catch(()=>null),target) : undefined;
  if(get().selection===path)return pasteCurrent(clip);
  if (!clipChanges(clip, target,aspect)) return false;
  const changes=new Map<string,SourceChange>();
  const pasted=applyClip(clip,target,aspect);
  const next=path.includes('/compositions/')?collectSourceChanges(target,pasted,changes):pasted;
  await saveFrame({sidecar:{...next,state:'stale'},nativeSize:null,
    ...appendStep(history,target,tz('Paste settings','粘贴设置'))},path,changes);
  thumbs.invalidate(path);
  return true;
}

export async function pasteSettings(paths?:readonly string[]) {
  const s = get();
  const targets = paths ?? (s.picked.length ? s.picked : s.selection ? [s.selection] : []);
  if (!s.clipboard || !targets.length || s.batchExporting) return;
  const clip=await withMarkLibrary(s.clipboard);
  let written = 0;
  for (const p of new Set(targets)) if (await pasteFrame(clip,p)) written++;
  set({
    status:
      written === 0
        ? tz('Nothing to paste — the frames already have these settings.', '无需粘贴——这些照片已经是这些设置。')
        : tz("Pasted {groups} groups onto {written} frames.","已将 {groups} 组设置粘贴到 {written} 张照片。",{groups:clip.groups.length,written}),
  });
}

export async function syncSettings() {
  const s = get();
  if (s.batchExporting || !s.selection) return;
  const clip = await withMarkLibrary({ groups:s.clipboardGroups,settings:s.sidecar,sourceName:baseName(s.selection),sourceAspect:shownAspect(s.nativeSize,s.sidecar) });
  let written = 0;
  for (const p of s.picked) if (p !== s.selection && (await pasteFrame(clip, p))) written++;
  set({ status: tz("Synced to {written} frames.","已同步到 {written} 张照片。",{written}) });
}

// --------------------------------------------------------------------- view

export const ZOOM_STEPS = [0.0625, 0.125, 0.25, 0.333, 0.5, 0.667, 1, 2, 3, 4, 8, 16];

export function setView(v: Partial<ViewState>) {
  set({ view: { ...get().view, ...v } });
}
export function zoomToFit() {
  setView({ fit: true, cx: 0.5, cy: 0.5 });
}
export function zoomTo(zoom: number) {
  setView({ fit: false, zoom });
}
/** `fitZoom` is the zoom the fit currently implies (the canvas knows it). */
export function zoomStep(dir: 1 | -1, fitZoom: number) {
  const cur = get().view.fit ? fitZoom : get().view.zoom;
  const next = dir > 0 ? ZOOM_STEPS.find((z) => z > cur * 1.001) : [...ZOOM_STEPS].reverse().find((z) => z < cur * 0.999);
  if (next) setView({ fit: false, zoom: next });
}
export let currentFitZoom = 1;
export function noteCanvasPx(width: number, height: number) {
  const c = get().canvasPx;
  if (c.width !== width || c.height !== height) set({ canvasPx: { width, height } });
}
export function noteFitZoom(z: number) {
  currentFitZoom = z;
  if (Math.abs(get().fitZoom - z) > 1e-4) set({ fitZoom: z });
}

export function setTool(tool: Tool) {
  const changedCrop = (get().tool === 'crop') !== (tool === 'crop');
  set({ tool });
  if (changedCrop && settingsStore.getState().parametersTab === 'preDev' && !isIdentity(get().sidecar.geometry)) void requestPrint();
}
export function setOriginal(on: boolean) {
  set({ showingOriginal: on });
}
export function toggleCompare() {
  set({ comparing: !get().comparing });
}
export function setComparePosition(p: number) {
  const v = clamp(p, 0, 1);
  if (v !== get().comparePosition) set({ comparePosition: v });
}

export function setPages(p: Partial<Pick<SessionState, 'exportOpen' | 'settingsOpen' | 'aboutOpen' | 'batchExporting' | 'clipboardGroups'>>) {
  set(p);
}
export function setStatus(status: string) {
  set({ status });
}

// --------------------------------------------------------------------- boot

let lastReadyHello: unknown = null;

function takeHostState(st: HostState) {
  // The host answers but its engine could not start (no Vulkan device): the
  // files still list and thumbnail, nothing develops. Shown as a failure with
  // the host's own words.
  if (st.phase === 'ready' && st.hello.backend?.available === false) {
    set({
      hello: st.hello,
      hostState: { phase: 'failed', reason: st.hello.backend.error || tz('The engine has no GPU device to render on.', '引擎没有可用于渲染的 GPU 设备。'), detail: st.hello.build_info },
    });
    return;
  }
  set({ hostState: st });
  if (st.phase === 'ready') {
    const unsupported = (st.hello.capabilities?.backend?.unsupported_features as string[] | undefined) ?? [];
    set({
      hello: st.hello,
      unsupported,
      gate: featureGate(unsupported, settingsStore.getState().diBlueCompensation),
    });
    // A new host (first start or a restart): re-open the frame from its sidecar.
    if (lastReadyHello !== st.hello) {
      lastReadyHello = st.hello;
      const sel = get().selection;
      if (sel && !get().engineSession) {
        const gen = ++openGen;
        void develop(sel, gen);
      } else if (sel) {
        set({ engineSession: null });
        sentParams = null;
        const gen = ++openGen;
        void develop(sel, gen);
      }
    }
  } else if (st.phase === 'restarting' || st.phase === 'failed') {
    set({ engineSession: null, status: st.phase === 'failed' ? st.reason : tz('Restarting the engine…', '正在重启引擎…') });
    sentParams = null;
  }
}

export async function boot() {
  onMarksChanged(()=>{if(get().engineSession && activeMarks(get().sidecar,'base').length){sentDecode=null;scheduleRedecode();}});
  host().onState(takeHostState);
  set({ catalog: await loadCatalog() });
  platform().onOpenPaths((paths) => void openPaths(paths));
  platform().onDrop((paths) => void openPaths(paths));
  const launch = await platform().takeLaunchPaths();
  if (launch.length) await openPaths(launch);
  window.addEventListener('beforeunload', () => void flushSave());
  window.addEventListener('pagehide', () => void flushSave());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flushSave();
  });
}

/** For tests and the export run. */
export function _internals() {
  return { get, set };
}

// A print's HDR choice changes its gain curve only. Re-developing it would
// generate a different grain pattern. Slide scans and paper EDR change the base.
settingsStore.subscribe((next, previous) => {
  if (next.edrByDefault === previous.edrByDefault && next.hdrByDefault === previous.hdrByDefault) return;
  const {sidecar,engineSession} = get();
  if (!engineSession || sidecar.filmOff) return;
  const {params,hdr} = sidecar;
  const scanChanged = hdr == null && next.hdrByDefault !== previous.hdrByDefault && isSlideStock(params.filmStock);
  const paperChanged = !params.scanFilm && !params.digitalIntermediate &&
    frameEDR(params,hdr,next.edrByDefault) !== frameEDR(params,hdr,previous.edrByDefault);
  if (scanChanged || paperChanged) void requestPrint();
});
