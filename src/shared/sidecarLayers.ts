// LocalLayers.swift and LayerShelf.swift use the same {version, items} model.
import { radialRadii, type SceneMask } from '../native/sceneMasks';
import type { Sidecar } from './sidecar';
import { supportedLayer, type LocalLayer } from '../native/localLayers';
import type { Point } from './geometry';

type ObjectValue = Record<string, unknown>;
const record = (v: unknown): ObjectValue =>
  v && typeof v === 'object' && !Array.isArray(v) ? v as ObjectValue : {};
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const uuid = (v: unknown): v is string => typeof v === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const point = (v: unknown): v is Point => finite(record(v).x) && finite(record(v).y);
function itemsOf(value: unknown): unknown[] | undefined {
  const group = record(value);
  return (group.version === undefined || group.version === 1) && Array.isArray(group.items) ? group.items : undefined;
}
function nativeMask(value: unknown): SceneMask | undefined {
  const layer = record(value);
  if (layer.webComposite || layer.stage !== 'scene' || !uuid(layer.id) || (layer.feather ?? 0) !== 0 ||
      !Array.isArray(layer.parts) || layer.parts.length !== 1) return;
  const part = record(layer.parts[0]), scene = record(layer.scene);
  if (!uuid(part.id) || (part.join ?? 'add') !== 'add' || (part.on ?? true) !== true) return;
  const common = {
    id: layer.id, name: typeof layer.name === 'string' ? layer.name : '',
    enabled: layer.on !== false, invert: layer.invert === true,
    opacity: finite(layer.opacity) ? layer.opacity : 1,
    exposure: finite(scene.exposure) ? scene.exposure : 0,
    temperature: finite(scene.temperature) ? scene.temperature : 0,
    tint: finite(scene.tint) ? scene.tint : 0,
  };
  if (part.kind === 'linear') {
    const l = record(part.linear);
    if (point(l.a) && point(l.b)) return { ...common, kind: 'linear', a: l.a, b: l.b, feather: 0.5 };
  }
  if (part.kind === 'radial') {
    const r = record(part.radial), a = r.centre;
    if (point(a) && finite(r.rx) && r.rx >= 0 && finite(r.ry) && r.ry >= 0 &&
        finite(r.angle) && finite(r.feather)) {
      // A square basis directly encodes the long-edge units stored by Swift.
      // The actual source aspect arrives with the decode, after loading the edit.
      return { ...common, kind: 'radial', a, b: { x: a.x+r.rx, y: a.y+r.ry },
        radialAspect: 1, angle: r.angle, feather: r.feather };
    }
  }
}

export function readSidecarMasks(layers: unknown, legacy: SceneMask[] | undefined): SceneMask[] | undefined {
  const items = itemsOf(layers);
  if (!items) return legacy;
  const ids = new Set(items.map(item => record(item).id));
  const mapped = items.flatMap(item => nativeMask(item) ?? []);
  const masks = [...mapped, ...(legacy ?? []).filter(mask => !ids.has(mask.id))].slice(0,8);
  return masks.length ? masks : undefined;
}

function writeLayer(mask: SceneMask, base: ObjectValue, lensCorrection: boolean, original?: SceneMask) {
  const oldPart = record(Array.isArray(base.parts) && base.parts[0]);
  // Editing an exposure or a name leaves the Mac's original double precision radii intact.
  const sameRadii = original?.kind === 'radial' && original.radialAspect === mask.radialAspect &&
    original.a.x === mask.a.x && original.a.y === mask.a.y &&
    original.b.x === mask.b.x && original.b.y === mask.b.y;
  const shape = mask.kind === 'linear' ? { ...record(oldPart.linear), a: mask.a, b: mask.b } :
    { ...record(oldPart.radial), centre: mask.a, ...(sameRadii ? {} : radialRadii(mask, mask.radialAspect!)),
      angle: mask.angle ?? 0, feather: mask.feather };
  // Keep part identity stable across saves of a newly drawn layer.
  const partID = oldPart.id ?? mask.id.slice(0,-1) + (parseInt(mask.id.slice(-1),16) ^ 1).toString(16);
  return { ...base, id: mask.id, name: mask.name, stage: 'scene', on: mask.enabled, opacity: mask.opacity,
    invert: mask.invert, feather: 0, madeOn: base.madeOn ?? {lensCorrection},
    scene: { ...record(base.scene), exposure: mask.exposure, temperature: mask.temperature, tint: mask.tint },
    parts: [{ ...oldPart, id: partID, kind: mask.kind, join: 'add', on: true, [mask.kind]: shape }] };
}

export function stageCount(edit: Sidecar, stage: LocalLayer['stage']) {
  return (edit.localLayers ?? []).filter(layer => layer.stage === stage).length +
    (stage === 'scene' ? edit.params.sceneMasks?.length ?? 0 : 0);
}

export function moveMaskStage(edit: Sidecar, id: string, stage: LocalLayer['stage'], aspect?: number): Sidecar {
  if (stageCount(edit,stage) >= 8) return edit;
  const local = edit.localLayers ?? [];
  const original = local.find(layer => layer.id === id);
  function moved(layer: LocalLayer): LocalLayer {
    const {scene, finished, ...shape} = layer;
    return {...shape, stage, webComposite:true, [stage]:{}};
  }
  if (original) return original.stage === stage ? edit :
    {...edit,localLayers:local.map(layer => layer.id === id ? moved(layer) : layer)};
  const simple = edit.params.sceneMasks?.find(mask => mask.id === id);
  if (stage !== 'finished' || !simple) return edit;
  const base = record(itemsOf(edit.raw.layers)?.find(item => record(item).id === id));
  const shape = simple.kind === 'radial' && simple.radialAspect === undefined ?
    {...simple,radialAspect:aspect ?? 1} : simple;
  const layer = writeLayer(shape,base,edit.decode.lensCorrection,nativeMask(base));
  if (!supportedLayer(layer)) return edit;
  const converted=moved(layer);
  const items=itemsOf(edit.raw.layers);
  const raw=items && items.some(item=>record(item).id===id) ?
    {...edit.raw,layers:{...record(edit.raw.layers),items:items.map(item=>record(item).id===id ? converted : item)}} : edit.raw;
  const index=items?.findIndex(item=>record(item).id===id) ?? -1;
  // Keep the native shelf's position even when a simple gradient changes representation.
  const after=new Set(index<0 ? [] : items!.slice(index+1).map(item=>record(item).id));
  const next=local.slice(), following=next.findIndex(item=>after.has(item.id));
  next.splice(following<0 ? next.length : following,0,converted);
  return {...edit,raw,params:{...edit.params,sceneMasks:edit.params.sceneMasks?.filter(mask => mask.id !== id)},localLayers:next};
}

/** Carry native geometry provenance and unfamiliar part fields when duplicating a simple Mac layer. */
export function copySceneLayerRecord(raw:Record<string,unknown>,source:SceneMask,copy:SceneMask) {
  const items=itemsOf(raw.layers);
  if(!items)return raw;
  const at=items.findIndex(item=>record(item).id===source.id);
  if(at<0)return raw;
  const old=record(items[at]);
  const parts=Array.isArray(old.parts)?old.parts.map(p=>({...record(p),id:crypto.randomUUID()})):[];
  const duplicated={...old,id:copy.id,name:copy.name,parts};
  return {...raw,layers:{...record(raw.layers),items:[...items.slice(0,at+1),duplicated,...items.slice(at+1)]}};
}

// Keep fresh copies next to their source without moving foreign or unsupported layers.
export function insertFreshLayers(items:unknown[], fresh:ReadonlyMap<string,unknown>, order:string[]) {
  for (let i=0;i<order.length;i++) {
    const layer=fresh.get(order[i]!);
    if (!layer) continue;
    let at=-1;
    for(let j=i-1;j>=0 && at<0;j--){
      const previous=items.findIndex(l=>record(l).id===order[j]);
      if(previous>=0)at=previous+1;
    }
    for(let j=i+1;j<order.length && at<0;j++)at=items.findIndex(l=>record(l).id===order[j]);
    items.splice(at<0 ? items.length : at,0,layer);
  }
}
export function writeSidecarMasks(layers: unknown, masks: SceneMask[] | undefined, lensCorrection: boolean, aspect?: number) {
  const old = itemsOf(layers);
  if (layers !== undefined && !old) return { layers, legacy: masks };
  if (aspect && finite(aspect) && aspect > 0) masks = masks?.map(m =>
    m.kind === 'radial' && m.radialAspect === undefined ? {...m,radialAspect:aspect} : m);
  const renderable = (m: SceneMask) => uuid(m.id) && (m.kind === 'linear' || m.radialAspect !== undefined);
  const remaining = new Map(masks?.filter(renderable).map(m => [m.id,m]));
  const legacy = masks?.filter(m => !renderable(m));
  const items: unknown[] = [];
  for (const item of old ?? []) {
    const original = nativeMask(item);
    if (!original) { items.push(item); continue; }
    const next = remaining.get(original.id);
    if (!next) continue;
    items.push(JSON.stringify(next) === JSON.stringify(original) ? item : writeLayer(next,record(item),lensCorrection,original));
    remaining.delete(original.id);
  }
  const fresh=new Map([...remaining].map(([id,m])=>[id,writeLayer(m,{},lensCorrection)]));
  insertFreshLayers(items,fresh,(masks??[]).map(m=>m.id));
  return { layers: items.length ? { version: 1, ...record(layers), items } : undefined,
    legacy: legacy?.length ? legacy : undefined };
}
