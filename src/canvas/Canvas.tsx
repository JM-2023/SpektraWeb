import {hdrPreview, useHDRScreen} from '../native/HdrPreview';
import {resolveFinishedContext} from '../native/finishedGeometry';
import {drawnAdjustments} from '../native/drawnAdjustments';
// Canvas.tsx — the picture: WebGL2 draw, fit / 100 % / zoom / pan, the crop
// tool's overlay, the before/after split, the histogram and the tier badge.
//
// Gestures (Capture One's, as the Mac app has them): wheel zooms about the
// pointer; drag pans with the Hand tool (H), with the middle button, or with
// the Select tool while zoomed in; Space held shows the original. Zoom is in
// *native* pixels per device pixel, so "100 %" is the frame's own pixels
// whatever tier is on the canvas (§7.3: zoom selects no tier).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type Geometry,
  type Point,
  GEOMETRY_DEFAULT,
  centre,
  handleAt,
  moved,
  outputPoint,
  outputSize,
  resized,
  sourcePoint,
  type CropHandle,
  handlePosition,
  CROP_HANDLES,
  isCorner,
  rotated,
} from '@shared/geometry';
import { ADJUSTMENTS_DEFAULT, SRGB_MID_GREY } from '@shared/adjustments';
import {onMarksChanged} from '../native/watermarkLibrary';
import {activeMarks,watermarkOverlay} from '../native/watermarks';
import { finishedContext } from '../native/localLayers';
import { finishPixels } from '../export/processPixels';
import type {RenderReply} from '../host/client';
import { clamp } from '@shared/params';
import { loadLUT } from '../lut/library';
import { GLRenderer, type DrawState } from './glRenderer';
import { useSettings } from '../state/settings';
import { thumbs } from '../state/thumbs';
import { frameImages, rgbaToURL } from '../state/frames';
import {
  beginGesture,
  currentDevelopedPrint,
  developedSize,
  noteFitZoom,
  noteCanvasPx,
  sessionStore,
  setComparePosition,
  setGeometry,
  setOriginal,
  setView,
  useSession,
} from '../state/session';
import {publishHDRHistogram} from './output';
import {loadGamut} from './gamut';
import { publishOutput,useExportGamut } from './output';
import {WatermarkCanvasOverlay} from './WatermarkCanvasOverlay';
import {CropGuideOverlay} from './CropGuideControls';
import {useWatermarkSelection} from '../state/watermarkSelection';
import { useI18n } from '../i18n';

const SURROUND = 0x5f / 255;

export interface Layout {
  viewport: { width: number; height: number };
  offset: { x: number; y: number };
  outSize: { width: number; height: number };
  out: { width: number; height: number };
  zoom: number;
  fitZoom: number;
  display: Geometry;
  native: { width: number; height: number };
}

export function displayGeometry(g: Geometry, cropping: boolean): Geometry {
  return cropping ? { ...GEOMETRY_DEFAULT, quarterTurns: g.quarterTurns, flipH: g.flipH, flipV: g.flipV } : g;
}

export function computeLayout(
  viewport: { width: number; height: number },
  native: { width: number; height: number },
  g: Geometry,
  cropping: boolean,
  view: { fit: boolean; zoom: number; cx: number; cy: number },
  margin: number,
): Layout {
  const display = displayGeometry(g, cropping);
  const out = outputSize(display, native);
  const fitZoom = Math.min((viewport.width - 2 * margin) / out.width, (viewport.height - 2 * margin) / out.height);
  const zoom = view.fit || cropping ? fitZoom : view.zoom;
  const outSize = { width: out.width * zoom, height: out.height * zoom };
  const cx = view.fit || cropping ? 0.5 : view.cx;
  const cy = view.fit || cropping ? 0.5 : view.cy;
  let ox = viewport.width / 2 - cx * outSize.width;
  let oy = viewport.height / 2 - cy * outSize.height;
  // Smaller than the canvas: centred on that axis.
  if (outSize.width <= viewport.width) ox = (viewport.width - outSize.width) / 2;
  if (outSize.height <= viewport.height) oy = (viewport.height - outSize.height) / 2;
  return { viewport, offset: { x: ox, y: oy }, outSize, out, zoom, fitZoom, display, native };
}

export function Canvas({proofOnly = false}: {proofOnly?: boolean} = {}) {
  const { tz } = useI18n();
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const gl = useRef<GLRenderer | null>(null);
  const [gpuVersion, setGPUVersion] = useState(0);
  const [size, setSize] = useState({ width: 0, height: 0, dpr: 1 });
  const [glError, setGlError] = useState<string | null>(null);
  const uploaded = useRef({ print: null as unknown, original: null as unknown });

  const imageVersion = useSession((s) => s.imageVersion);
  const editedGeometry = useSession((s) => s.sidecar.geometry);
  const printCrop = useSession(s => s.sidecar.printCrop);
  const tab = useSettings(s => s.parametersTab);
  const filmEdge = useSession(s => !s.sidecar.filmOff && s.sidecar.params.filmEdge.active);
  const pair = useSession(s => s.sidecar.decode.exposurePair?.mode === 'pair');
  const edit = useSession(s=>s.sidecar);
  const defaultHDR=useSettings(s=>s.hdrByDefault);
  const adjustmentSettings=useMemo(()=>drawnAdjustments(edit.adjustments,edit,defaultHDR),[edit.adjustments,edit.hdr,edit.filmOff,defaultHDR]);
  const [lutVersion,setLutVersion] = useState(0);
  useEffect(() => {
    if (!adjustmentSettings.lut?.on) return;
    let active = true;
    void loadLUT(adjustmentSettings.lut).then(table => {
      if (active && table) setLutVersion(v => v + 1);
    }).catch(e => { if (active) setGlError(String(e)); });
    return () => { active = false; };
  }, [adjustmentSettings.lut?.id, adjustmentSettings.lut?.on]);
  const nativeSize = useSession((s) => s.nativeSize);
  const view = useSession((s) => s.view);
  const tool = useSession((s) => s.tool);
  const comparing = useSession((s) => s.comparing);
  const comparePosition = useSession((s) => s.comparePosition);
  const showingOriginal = useSession((s) => s.showingOriginal);
  const badge = useSession((s) => s.badge);
  const selection = useSession((s) => s.selection);
  const batch = useSession((s) => s.batchExporting);
  const exportOpen = useSession((s) => s.exportOpen);
  const canvasGamut=useSettings(s=>s.canvasGamut), recipeGamut=useExportGamut();
  const gamut=exportOpen?recipeGamut:canvasGamut;
  const [readyGamut,setReadyGamut]=useState<{space:typeof gamut;version:number}|null>(null);
  useEffect(()=>{
    const renderer=gl.current;if(!renderer)return;
    let live=true;
    void loadGamut(gamut).then(data=>{
      if(live){renderer.setGamut(data);setReadyGamut({space:gamut,version:gpuVersion});}
    }).catch(e=>{if(live)setGlError(String(e));});
    return ()=>{live=false;};
  },[gamut,gpuVersion]);
  const cropping = tool === 'crop' && !exportOpen;
  const sourceCrop = cropping && tab === 'preDev';
  const geometry = sourceCrop ? editedGeometry : printCrop;
  const originalCut = !sourceCrop && !filmEdge && !pair ? editedGeometry : GEOMETRY_DEFAULT;

  const rawPrint = frameImages.print;
  const finishedSession=useSession(s=>s.engineSession);
  const finishedPath=useSession(s=>s.selection);
  const context = useMemo(()=>finishedContext(edit,nativeSize),
    [edit.localLayers,edit.geometry,edit.params.filmEdge,edit.filmOff,edit.adjustments.enabled,nativeSize]);
  const [finished,setFinished] = useState<{source:RenderReply;image:RenderReply} | null>(null);
  useEffect(()=>{
    let live=true;
    if (!context || !rawPrint) { setFinished(null); return; }
    const bytes = rawPrint.data.slice();
    const size = {width:rawPrint.width,height:rawPrint.height};
    void resolveFinishedContext(edit,nativeSize,finishedSession,finishedPath,!rawPrint.geometryBaked)
      .then(local=>finishPixels(new Uint16Array(bytes.buffer),size,GEOMETRY_DEFAULT,adjustmentSettings,size,SRGB_MID_GREY,undefined,local))
      .then(words=>{if(live)setFinished({source:rawPrint,image:{...rawPrint,data:new Uint8Array(words.buffer)}});})
      .catch(e=>{if(live)setGlError(String(e));});
    return ()=>{live=false;};
  },[rawPrint,context,finishedSession,finishedPath,adjustmentSettings,lutVersion]);
  const useFinished = !!context && !!finished && finished.source === rawPrint;
  const shownPrint = useFinished ? finished.image : rawPrint;
  const adjustments = useFinished ? ADJUSTMENTS_DEFAULT : adjustmentSettings;

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    function initialise() {
      try {
        gl.current = new GLRenderer(element!);
        uploaded.current = { print: null, original: null };
        setGlError(null);
        setGPUVersion(v => v + 1);
      } catch (e) {
        setGlError((e as Error).message);
      }
    }
    function lost(event: Event) {
      event.preventDefault();
      gl.current = null;
      setGPUVersion(v => v + 1);
    }
    initialise();
    element.addEventListener('webglcontextlost', lost);
    element.addEventListener('webglcontextrestored', initialise);
    return () => {
      element.removeEventListener('webglcontextlost', lost);
      element.removeEventListener('webglcontextrestored', initialise);
      gl.current?.dispose();
      gl.current = null;
      publishOutput(null);
    };
  }, []);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      setSize({ width: r.width, height: r.height, dpr: window.devicePixelRatio || 1 });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const native = (sourceCrop ? nativeSize : developedSize(sessionStore.getState())) ?? frameImages.print;
  const layout =
    native && size.width > 0
      ? computeLayout(
          { width: Math.round(size.width * size.dpr), height: Math.round(size.height * size.dpr) },
          native,
          geometry,
          cropping,
          view,
          cropping ? 24 * size.dpr : 0,
        )
      : null;
  useEffect(() => {
    if (layout) {
      noteFitZoom(layout.fitZoom);
      noteCanvasPx(layout.viewport.width, layout.viewport.height);
    }
  });

  const [markVersion,setMarkVersion] = useState(0);
  const [markDraw,setMarkDraw] = useState(0);
  useEffect(()=>onMarksChanged(()=>setMarkVersion(v=>v+1)),[]);
  const marks = useMemo(()=>activeMarks(edit,'full'),[edit.watermarks,edit.filmOff,edit.decode.exposurePair]);
  const markSize = native && outputSize(printCrop,native);
  useEffect(()=>{
    let live=true;
    const r=gl.current;
    if(!r)return;
    if (marks.length && markSize && !sourceCrop) {
      const scale=Math.min(1,r.maxTexture/Math.max(markSize.width,markSize.height),
        Math.max(1400,Math.ceil(Math.max(size.width,size.height)*size.dpr))/Math.max(markSize.width,markSize.height));
      void watermarkOverlay(marks,Math.max(1,Math.round(markSize.width*scale)),Math.max(1,Math.round(markSize.height*scale)),'display-p3')
        .then(img=>{if(live){r.setMark(img);setMarkDraw(v=>v+1);}})
        .catch(e=>{if(live)setGlError(String(e));});
    } else {
      r.setMark(null);
      setMarkDraw(v=>v+1);
    }
    return ()=>{live=false;};
  },[gpuVersion,marks,markVersion,markSize?.width,markSize?.height,size,sourceCrop]);

  // The frame's textures, uploaded once per image. Both the draw and the
  // output (navigator, histogram) need them; the output must not depend on the
  // draw having run first, which it has not while the canvas is unmeasured --
  // a histogram computed from no image then never came back.
  const ensureUploaded = (r: GLRenderer) => {
    if (uploaded.current.print !== shownPrint) {
      r.setImage(shownPrint);
      uploaded.current.print = shownPrint;
    }
    if (uploaded.current.original !== frameImages.original) {
      r.setOriginal(frameImages.original);
      uploaded.current.original = frameImages.original;
    }
  };

  // Draw.
  useEffect(() => {
    const r = gl.current;
    const c = canvas.current;
    if (!r || !c || size.width === 0) return;
    const vw = Math.round(size.width * size.dpr);
    const vh = Math.round(size.height * size.dpr);
    if (c.width !== vw || c.height !== vh) {
      c.width = vw;
      c.height = vh;
    }
    ensureUploaded(r);
    if (!layout) {
      const g = r.gl;
      g.viewport(0, 0, vw, vh);
      g.clearColor(SURROUND, SURROUND, SURROUND, 1);
      g.clear(g.COLOR_BUFFER_BIT);
      return;
    }
    const state: DrawState = {
      viewport: layout.viewport,
      offset: layout.offset,
      outSize: layout.outSize,
      display: layout.display,
      originalCut, originalSize: nativeSize ?? undefined,
      editingCrop: cropping ? geometry : null,
      sourceSize: layout.native,
      adjustments,
      compare: showingOriginal ? 2 : comparing ? 1 : 0,
      split: comparePosition,
      surround: SURROUND,
    };
    r.draw(state);
  }, [gpuVersion, readyGamut, lutVersion, imageVersion, shownPrint, markDraw, layout?.zoom, layout?.offset.x, layout?.offset.y, size, geometry, adjustments, cropping, comparing, comparePosition, showingOriginal, layout]);

  // The output, small: navigator and histogram (the canvas's frame, trap 33).
  useEffect(() => {
    const r = gl.current;
    if (!r || !native || !frameImages.print || (exportOpen && (readyGamut?.space!==gamut || readyGamut.version!==gpuVersion))) {
      publishOutput(null);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      const out = outputSize(geometry, native);
      // Small for the navigator and the histogram; larger while the export
      // page shows it as the proof.
      const edge = Math.max(out.width, out.height);
      const k = exportOpen ? 1400 / edge : Math.min(1, 640 / edge);
      const w = Math.max(1, Math.round(out.width * k));
      const h = Math.max(1, Math.round(out.height * k));
      const state: DrawState = {
        viewport: { width: w, height: h },
        offset: { x: 0, y: 0 },
        outSize: { width: w, height: h },
        display: geometry,
        originalCut, originalSize: nativeSize ?? undefined,
        editingCrop: null,
        sourceSize: native,
        adjustments,
        compare: 0,
        split: 0.5,
        surround: SURROUND,
      };
      ensureUploaded(r);
      const px = r.renderOutput(state, w, h, false, exportOpen);
      const p3 = r.renderOutput(state, w, h, true, exportOpen) ?? undefined;
      publishOutput(px && selection ? { path: selection, gamut:exportOpen ? gamut:undefined, width: w, height: h, data: px, p3, photoSize: out } : null);
      if (px && selection && !cropping && !exportOpen) {
        void rgbaToURL({ width:w, height:h, data:px, colorSpace:"sRGB" }).then(url => {
          if (!url) return;
          if (live) thumbs.setPrint(selection,url,true,edit);
          else URL.revokeObjectURL(url);
        });
      }
      // `renderOutput` leaves the default framebuffer bound but the canvas
      // must be redrawn with its own viewport.
      if (layout)
        r.draw({
          viewport: layout.viewport,
          offset: layout.offset,
          outSize: layout.outSize,
          display: layout.display,
          originalCut, originalSize: nativeSize ?? undefined,
      editingCrop: cropping ? geometry : null,
          sourceSize: layout.native,
          adjustments,
          compare: showingOriginal ? 2 : comparing ? 1 : 0,
          split: comparePosition,
          surround: SURROUND,
        });
    }, 60);
    return () => { live = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gpuVersion, readyGamut, lutVersion, imageVersion, shownPrint, markDraw, geometry, adjustments, native?.width, native?.height, exportOpen, cropping, selection, originalCut]);

  // ---- pointer
  const drag = useRef<
    | null
    | { kind: 'pan'; x: number; y: number; cx: number; cy: number }
    | { kind: 'crop'; handle: CropHandle; start: Point; g: Geometry }
    | { kind: 'split' }
  >(null);

  const toSource = useCallback(
    (clientX: number, clientY: number): Point | null => {
      if (!layout || !wrap.current) return null;
      const rect = wrap.current.getBoundingClientRect();
      const px = (clientX - rect.left) * size.dpr;
      const py = (clientY - rect.top) * size.dpr;
      const ouv = { x: (px - layout.offset.x) / layout.outSize.width, y: (py - layout.offset.y) / layout.outSize.height };
      return sourcePoint(layout.display, ouv, layout.native);
    },
    [layout, size.dpr],
  );

  const onPointerDown = (e: React.PointerEvent) => {
    if (!layout || batch) return;
    if (tool==='select' && e.isPrimary && e.button===0 && tab==='postDev' && !comparing && !showingOriginal) {
      const picked=useWatermarkSelection.getState();
      if(picked.handles && picked.path===selection)useWatermarkSelection.setState({handles:false});
    }
    (e.target as Element).setPointerCapture?.(e.pointerId);
    if (cropping && e.button === 0) {
      const s = toSource(e.clientX, e.clientY);
      if (!s) return;
      const tol = (12 * size.dpr) / layout.zoom;
      const h = handleAt(geometry, s, layout.native, tol);
      if (h) {
        beginGesture(true);
        drag.current = { kind: 'crop', handle: h, start: s, g: geometry };
      }
      return;
    }
    const zoomedIn = layout.outSize.width > layout.viewport.width + 1 || layout.outSize.height > layout.viewport.height + 1;
    if (e.button === 1 || tool === 'hand' || (tool === 'select' && zoomedIn)) {
      const s = sessionStore.getState().view;
      const cx = s.fit ? 0.5 : s.cx;
      const cy = s.fit ? 0.5 : s.cy;
      if (s.fit) setView({ fit: false, zoom: layout.zoom, cx, cy });
      drag.current = { kind: 'pan', x: e.clientX, y: e.clientY, cx, cy };
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || !layout) return;
    if (d.kind === 'pan') {
      const dx = ((e.clientX - d.x) * size.dpr) / layout.outSize.width;
      const dy = ((e.clientY - d.y) * size.dpr) / layout.outSize.height;
      setView({ cx: clamp(d.cx - dx, 0, 1), cy: clamp(d.cy - dy, 0, 1) });
    } else if (d.kind === 'crop') {
      const s = toSource(e.clientX, e.clientY);
      if (!s) return;
      if (d.handle === 'body') {
        setGeometry(() => moved(d.g, { x: s.x - d.start.x, y: s.y - d.start.y }, layout.native), { coalesce: true });
      } else {
        setGeometry(() => resized(d.g, d.handle, s, layout.native), { coalesce: true });
      }
    } else if (d.kind === 'split' && wrap.current) {
      const rect = wrap.current.getBoundingClientRect();
      const px = (e.clientX - rect.left) * size.dpr;
      setComparePosition((px - layout.offset.x) / layout.outSize.width);
    }
  };

  const onPointerUp = () => {
    drag.current = null;
  };

  const onWheel = (e: React.WheelEvent) => {
    if (!layout || cropping || !wrap.current) return;
    const rect = wrap.current.getBoundingClientRect();
    const px = (e.clientX - rect.left) * size.dpr;
    const py = (e.clientY - rect.top) * size.dpr;
    const ou = { x: (px - layout.offset.x) / layout.outSize.width, y: (py - layout.offset.y) / layout.outSize.height };
    const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
    const zoom = clamp(layout.zoom * factor, Math.min(layout.fitZoom, 0.05), 16);
    const outW = layout.out.width * zoom;
    const outH = layout.out.height * zoom;
    // Keep the output point under the pointer where it is.
    const cx = clamp(ou.x - (px - layout.viewport.width / 2) / outW, 0, 1);
    const cy = clamp(ou.y - (py - layout.viewport.height / 2) / outH, 0, 1);
    if (zoom <= layout.fitZoom * 1.0001 && factor < 1) setView({ fit: true, cx: 0.5, cy: 0.5 });
    else setView({ fit: false, zoom, cx, cy });
  };

  // Space held: the original (one draw).
  useEffect(() => {
      if (proofOnly) return;
    const down = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !e.repeat && !isTyping(e.target)) {
        e.preventDefault();
        setOriginal(true);
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') setOriginal(false);
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, [proofOnly]);

  const cursor = cropping ? 'crosshair' : tool === 'hand' ? 'grab' : 'default';
  const css = (v: number) => v / size.dpr;

  const hdrEnabled=(edit.hdr??defaultHDR) && !edit.filmOff && !showingOriginal && !cropping && !batch &&
    !exportOpen && !proofOnly && !!selection && !!finishedSession;
  const hdrScreen=useHDRScreen(hdrEnabled);
  const visibleEdge=layout?Math.max(layout.outSize.width,layout.outSize.height):0;
  const hdrEdge=hdrScreen ? Math.min(Math.max(native?.width??1,native?.height??1),
    2**Math.ceil(Math.log2(Math.max(640,visibleEdge)))) : 640;
  // Retain the last decoded rendition during a new grade or zoom, never across frames or cuts.
  const hdrFrame=hdrEnabled ? JSON.stringify([selection,finishedSession,editedGeometry,printCrop,
    filmEdge,edit.params.filmEdge.format,edit.params.filmEdge.turn,edit.params.filmEdge.framing,
    edit.decode.exposurePair]) : null;
  const [rendition,setRendition]=useState<{frame:string;result:Awaited<ReturnType<typeof hdrPreview>>}>();
  const [hdrError,setHdrError]=useState('');
  useEffect(()=>{
    if (rendition) return ()=>URL.revokeObjectURL(rendition.result.url);
  },[rendition]);
  useEffect(()=>{
    setHdrError('');
    setRendition(last=>last?.frame===hdrFrame ? last : undefined);
    if(!hdrFrame || badge!=='full')return;
    const controller=new AbortController();
    const {signal}=controller;
    const timer=setTimeout(async ()=>{
      // A new negative may be developing while the previous badge still reads "full".
      // The replacement print will trigger this effect again once it is ready.
      if(!currentDevelopedPrint())return;
      let pending: string | undefined;
      try {
        const result=await hdrPreview(hdrEdge,signal);
        pending=result.url;
        signal.throwIfAborted();
        if(hdrScreen && !result.why) {
          const image=new Image();
          image.src=result.url;
          await image.decode();
          signal.throwIfAborted();
        }
        setRendition({frame:hdrFrame,result});
        pending=undefined;
      } catch(error) {
        if(!signal.aborted) {
          setRendition(undefined);
          setHdrError(String(error));
        }
      } finally {
        if(pending)URL.revokeObjectURL(pending);
      }
    },150);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[hdrFrame,badge,edit,rawPrint,hdrEdge,hdrScreen,markVersion]);
  const hdr=rendition?.frame===hdrFrame ? rendition.result : undefined;
  useEffect(()=>{
    if(proofOnly)return;
    publishHDRHistogram(hdr?.histogram);
    return ()=>publishHDRHistogram(undefined);
  },[hdr?.histogram,proofOnly]);
  if (proofOnly) return <canvas hidden ref={canvas}/>;

  return (
    <div
      ref={wrap}
      className="canvas-wrap"
      style={{ cursor }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onWheel={onWheel}
      data-testid="canvas"
    >
      <canvas ref={canvas} className="canvas-gl" />
      {layout && hdr && hdrScreen && !Boolean(hdr.why) && <img src={hdr.url} alt="" draggable={false}
        style={{position:'absolute',pointerEvents:'none',left:css(layout.offset.x),top:css(layout.offset.y),
        width:css(layout.outSize.width),height:css(layout.outSize.height),
        clipPath:comparing?'inset(0 0 0 '+comparePosition*100+'%)':undefined}}/>}
      {layout && selection && tab==='postDev' && tool==='select' && !comparing && !showingOriginal &&
        !batch && !exportOpen && !edit.decode.exposurePair && !!edit.watermarks?.length &&
        <WatermarkCanvasOverlay key={selection} path={selection} layout={layout} dpr={size.dpr}/>}
      {glError && <div className="canvas-message">{tz('This display cannot draw the picture (WebGL2): ', '此显示无法绘制画面（WebGL2）：') + glError}</div>}
      {!selection && !glError && <div className="canvas-message">{tz('Open a folder or drop photographs here (Ctrl+O).', '打开文件夹或把照片拖到这里（Ctrl+O）。')}</div>}
      {layout && cropping && <CropOverlay layout={layout} geometry={geometry} dpr={size.dpr} />}
      {layout && sourceCrop && selection && !filmEdge && <CropGuideOverlay path={selection} layout={layout} geometry={geometry} dpr={size.dpr}/>}
      {layout && comparing && !cropping && (
        <div
          className="compare-line"
          style={{ left: css(layout.offset.x + layout.outSize.width * comparePosition), top: Math.max(0, css(layout.offset.y)), height: Math.min(size.height, css(layout.outSize.height)) }}
          onPointerDown={(e) => {
            e.stopPropagation();
            (e.target as Element).setPointerCapture?.(e.pointerId);
            drag.current = { kind: 'split' };
          }}
        >
          <span className="compare-label left">{tz('Before', '之前')}</span>
          <span className="compare-label right">{tz('After', '之后')}</span>
          <span className="compare-handle" />
        </div>
      )}
      <div className="canvas-corner">
        {hdrError && <span role="status">{hdrError}</span>}
        {badge && selection && (
          <span className={'tier-badge ' + badge} data-testid="tier-badge" title={badge === 'full' ? tz('The frame at its own resolution', '照片自身分辨率') : tz('Preview resolution — the frame’s own is on its way', '预览分辨率——全尺寸正在渲染')}>
            {badge === 'full' ? tz('Full resolution','全分辨率') : tz('Preview','预览')}
          </span>
        )}
      </div>
    </div>
  );
}

export function isTyping(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === 'TEXTAREA') return true;
  if (el.tagName === 'INPUT') {
    const type = (el as HTMLInputElement).type;
    return !['checkbox', 'radio', 'button', 'range', 'submit'].includes(type);
  }
  return false;
}

function CropOverlay({ layout, geometry, dpr }: { layout: Layout; geometry: Geometry; dpr: number }) {
  const toView = (s: Point) => {
    const o = outputPoint(layout.display, s, layout.native);
    return { x: (layout.offset.x + o.x * layout.outSize.width) / dpr, y: (layout.offset.y + o.y * layout.outSize.height) / dpr };
  };
  const g = geometry;
  const at = (fx: number, fy: number) => toView(rotated(g, { x: g.crop.x + g.crop.width * fx, y: g.crop.y + g.crop.height * fy }, layout.native));
  const corners = [at(0, 0), at(1, 0), at(1, 1), at(0, 1)];
  const lines: [Point, Point][] = [];
  for (const t of [1 / 3, 2 / 3]) {
    lines.push([at(t, 0), at(t, 1)], [at(0, t), at(1, t)]);
  }
  void centre;
  return (
    <svg className="crop-overlay" width="100%" height="100%">
      <polygon points={corners.map((p) => `${p.x},${p.y}`).join(' ')} fill="none" stroke="var(--selection-frame)" strokeWidth={1} />
      {lines.map(([a, b], i) => (
        <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="var(--selection-frame)" strokeOpacity={0.35} strokeWidth={0.5} />
      ))}
      {CROP_HANDLES.map((h) => {
        const pos = handlePosition(h);
        const p = at(pos.x, pos.y);
        const horiz = pos.y !== 0.5 && !isCorner(h);
        const w = isCorner(h) ? 11 : horiz ? 22 : 4;
        const hh = isCorner(h) ? 11 : horiz ? 4 : 22;
        return <rect key={h} x={p.x - w / 2} y={p.y - hh / 2} width={w} height={hh} fill="var(--selection-frame)" />;
      })}
    </svg>
  );
}
