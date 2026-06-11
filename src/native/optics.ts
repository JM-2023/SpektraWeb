import type { FilmParams } from '@shared/params';
import type { WireParams } from '@shared/protocol';
import { clamp } from '@shared/math';

const kinds = ['off','auto','band','wash','spot'];
const filters = ['black_pro_mist','pro_mist','glimmerglass','cinebloom'];
const leakKeys = ['leak_kind','leak_edge','leak_seed','leak_amount'];
const diffusionKeys = ['diffusion_filter_active','diffusion_filter_family','diffusion_filter_strength'];
export const macOpticsFields = new Set([...leakKeys,...diffusionKeys]);
const value = (input: unknown, fallback: number, limit: number) =>
  typeof input === 'number' && Number.isFinite(input) ? clamp(input,0,limit) : fallback;

/** Map the Mac FrameEdit leak and diffusion models onto the engine's public parameters. */
export function readOptics(edit: Record<string,unknown>, options?: WireParams): WireParams | undefined {
  const out = {...options};
  if (edit.leak && typeof edit.leak === 'object') {
    const leak = edit.leak as Record<string,unknown>;
    const oldBurn = leak.kind === 'edge';
    out.leak_kind = kinds.includes(String(leak.kind)) ? String(leak.kind) : 'off';
    out.leak_amount = oldBurn ? 1 : value(leak.amount,1,4);
    out.leak_seed = Math.round(value(leak.seed,0,2147483647));
    out.leak_edge = value(leak.edge,oldBurn ? value(leak.amount,1,4) : 0,4);
  }
  if (edit.lens && typeof edit.lens === 'object') {
    const lens = edit.lens as Record<string,unknown>;
    out.diffusion_filter_active = filters.includes(String(lens.filter));
    if (out.diffusion_filter_active) out.diffusion_filter_family = String(lens.filter);
    out.diffusion_filter_strength = value(lens.strength,.5,2);
  }
  return Object.keys(out).length ? out : undefined;
}

export function writeOptics(edit: Record<string,unknown>, params: FilmParams) {
  const opts = params.nativeOptions ?? {};
  if (leakKeys.some(key=>key in opts) || 'leak' in edit) {
    edit.leak = { ...(edit.leak as object), kind:opts.leak_kind ?? 'off', amount:opts.leak_amount ?? 1,
      seed:opts.leak_seed ?? 0, edge:opts.leak_edge ?? 0 };
  }
  if (diffusionKeys.some(key=>key in opts) || 'lens' in edit) {
    const lens:Record<string,unknown> = {...edit.lens as Record<string,unknown>, strength:opts.diffusion_filter_strength ?? .5};
    if (opts.diffusion_filter_active) lens.filter = opts.diffusion_filter_family ?? 'black_pro_mist';
    else delete lens.filter;
    edit.lens = lens;
  }
}

export function leakWire(params: FilmParams, batch = false): WireParams {
  const options = params.nativeOptions;
  if (!options || ((!options.leak_kind || options.leak_kind === 'off') && !options.leak_edge)) return {};
  const edge = params.filmEdge;
  return { leak_rate:batch ? .25 : 1, leak_front:-1, ...(!edge.active ? {
    overscan_format:'135', overscan_camera_seed:edge.cameraSeed, overscan_frame_seed:edge.frameSeed,
    overscan_frame_number:edge.frameNumber,
  } : {}) };
}
