import type { Stock } from '@shared/stocks';
import type { FilmParams } from '@shared/params';
import type { FileMetadata, WireParams } from '@shared/protocol';

export const filmGates: Record<string, [number, number]> = {
  '135': [36.25, 24.3], '135_half': [18, 24], '135_xpan': [65, 24], '135_sprocket': [72, 36],
  '120_645': [41.5, 56], '120_6x6': [56, 56], '120_6x7': [69.5, 56], '120_6x8': [76, 56],
  '120_6x9': [84, 56], '120_6x12': [112, 56], '120_6x17': [168, 56],
  '8_super': [4.01, 5.79], '16_super': [7.50, 12.35], '35_4perf': [18.67, 24.89],
  '65_5perf': [23.01, 52.63], '65_15perf': [70.41, 52.63],
};

const cine65Stocks = new Set(['kodak_vision3_50d','kodak_vision3_250d','kodak_vision3_200t','kodak_vision3_500t']);

export function stockOffersGate(stock: Stock | undefined, format: string) {
  if (!stock || !format.startsWith('120_')) return true;
  if (stock.use === 'cine') return cine65Stocks.has(stock.id);
  return stock.id !== 'fujifilm_c200' && stock.id !== 'kodak_ultramax_400';
}

export function printableDateFace(format: string, activeEdge: boolean, face: string) {
  if (dateFaceSupported(format, activeEdge, face)) return face;
  return ['lcd','dots','data','perfs'].find(f => dateFaceSupported(format, activeEdge, f)) ?? face;
}

export function tapDateFace(back:FilmParams['dateBack'], face:string):FilmParams['dateBack'] {
  if(face==='perfs')return {...back,face,withData:false};
  if(face==='data'){
    if(back.face==='data')return back;
    return back.face==='perfs' ? {...back,face} : {...back,withData:!back.withData};
  }
  if(back.face==='data')return {...back,face,withData:true};
  if(back.face===face && back.withData)return {...back,face:'data',withData:false};
  return {...back,face};
}

export function selectFilmGate(params: FilmParams, format: string, aspect: number): FilmParams {
  if (format === params.filmEdge.format || !filmGates[format]) return params;
  return {...params, filmEdge:takeFilmFormat(params,format,aspect),
    dateBack:{...params.dateBack,face:printableDateFace(format,true,params.dateBack.face)}};
}

export function hostFilmTurns(format: string, turn: number) {
  const gate = filmGates[format];
  if (!gate) return 0;
  return gate[0] === gate[1] ? turn : turn >= 2 ? 2 : 0;
}

export function takeFilmFormat(p: FilmParams, format: string, aspect: number) {
  const edge=p.filmEdge, dimensions=filmGates[format];
  if (!dimensions) return edge;
  const [w,h]=dimensions;
  const turn=(w === h || (w>h) === (aspect>=1) ? 0 : 1) + (edge.turn>=2 ? 2 : 0);
  const vision3=cine65Stocks.has(p.filmStock);
  const perforation=format.startsWith('120_') ? edge.format.startsWith('120_') ? edge.perforation : vision3 ? 'ks65' : 'none' : 'none';
  const holes=format==='135_sprocket' ? 'black' : ['8_super','16_super','35_4perf','65_5perf','65_15perf'].includes(format) ? 'white' : edge.holes;
  return {...edge, format, turn, perforation, holes, framing:null};
}

export function dateFaceSupported(format: string, activeEdge: boolean, face: string) {
  const perforated=format==='135' || format==='135_half';
  if (face==='perfs') return activeEdge && perforated;
  if (face==='data') return activeEdge && (perforated || format==='120_645');
  return perforated;
}

// The 135 and 120 markings from the native application's EdgeWords table.
const edgeWords: Record<string, [string, string]> = {
  kodak_gold_200: ["KODAK GB 200-7", "KODAK 200"],
  kodak_portra_800: ["KODAK PORTRA 800-3", "KODAK PORTRA 800"],
  kodak_portra_800_push1: ["KODAK PORTRA 800-3", "KODAK PORTRA 800"],
  kodak_portra_800_push2: ["KODAK PORTRA 800-3", "KODAK PORTRA 800"],
  kodak_ultramax_400: ["KODAK GC 400", "KODAK GC 400"],
  kodak_portra_160nc: ["KODAK 160NC", "KODAK 160NC-2"],
  kodak_portra_160vc: ["KODAK 160VC", "KODAK 160VC-2"],
  kodak_portra_400nc: ["KODAK 400NC", "KODAK 400NC-3"],
  kodak_portra_400vc: ["KODAK 400VC", "KODAK 400VC-3"],
  kodak_ektachrome_100: ["KODAK E100", "KODAK E100"],
  fujifilm_c200: ["FUJI 200", "FUJI 200"],
  fujifilm_xtra_400: ["S-400", "FUJI S-400"],
  fujifilm_pro_400h: ["PRO400H", "FUJI PRO400H"],
  fujifilm_provia_100f: ["FUJI RDPIII", "FUJI RDPIII"],
  fujifilm_velvia_100: ["RVP100", "FUJI RVP100"],
  kodak_vision3_50d: ["EASTMAN 5203", "EASTMAN 5203"],
  kodak_vision3_250d: ["EASTMAN 5207", "EASTMAN 5207"],
  kodak_vision3_200t: ["EASTMAN 5213", "EASTMAN 5213"],
  kodak_vision3_500t: ["EASTMAN 5219", "EASTMAN 5219"],
  kodak_tri_x_400: ["KODAK 400TX", "KODAK 400TX"],
  kodak_tmax_100: ["KODAK 100TMX", "KODAK 100TMX"],
  fujifilm_neopan_acros_100_ii: ["FUJI 100 ACROS II", "FUJI 100 ACROS II"],
  ilford_hp5_plus_400: ["ILFORD HP5 PLUS", "ILFORD HP5 PLUS"],
};
export interface FrameFacts { metadata?: FileMetadata | null; modified?: number; stockName?: string; batch?:boolean }

export function imprintWire(p: FilmParams, facts: FrameFacts, pair=false): WireParams {
  const edge = p.filmEdge, back = p.dateBack, meta = facts.metadata;
  const wire: WireParams = {};
  if (edge.active) {
    const format = filmGates[edge.format];
    if (format) wire.film_format_mm = Math.max(...format);
    const label = (facts.stockName || p.filmStock.replaceAll('_', ' ')).split('(')[0]!.trim().toUpperCase();
    wire.overscan_edge_text = edge.edgeText || edgeWords[p.filmStock]?.[edge.format.startsWith('120') ? 1 : 0] || label;
    wire.overscan_f_number = edge.fNumber || meta?.aperture || 0;
    wire.overscan_perforation = edge.format.startsWith('120_') && edge.perforation === 'ks65' ? 'ks65' : 'none';
    wire.overscan_falloff = 0;
  }
  if (back.active) {
    const format = pair ? '135_half' : edge.active ? edge.format : '135';
    const dataFace = back.face === 'data' || back.face === 'perfs';
    const supported = dateFaceSupported(format,edge.active,back.face);
    const placement = back.placement === 'between' ? 'rebate' : back.placement;
    wire.date_imprint_placement = placement;
    wire.date_imprint_style = dataFace ? 'data' : back.face;
    wire.date_imprint_data_placement = back.face === 'perfs' ? 'perfs' : 'gap';
    if (!edge.active) wire.overscan_format = format;
    const capture = meta?.datetime_original?.match(/^(\d{4})[:-](\d{2})[:-](\d{2})/);
    const date = new Date(facts.modified ?? 0);
    const [year, month, day] = capture ? capture.slice(1, 4).map(Number) : [date.getFullYear(), date.getMonth() + 1, date.getDate()];
    const yy = "'" + String(year! % 100).padStart(2, '0');
    const stamp = back.order === 'us' ? [month, day, yy] : [yy, month, day];
    const seconds = meta?.shutter_s;
    const shutter = seconds && seconds > 0 ? seconds < 1 ? '1/' + Math.round(1 / seconds) : String(+seconds.toFixed(2)) : '';
    const shutterField = back.face !== 'perfs' ? shutter : seconds && seconds > 0 ? seconds < 1 ? String(Math.round(1/seconds)) : String(+seconds.toFixed(1)) + '"' : '';
    const program = ['', 'M', 'P', 'Av', 'Tv'][meta?.exposure_program ?? 0];
    const meter = ({2:'{meter:center}',3:'{meter:spot}',5:'{meter:multi}'} as Record<number,string>)[meta?.metering_mode ?? 0];
    const ev = meta?.exposure_bias_ev;
    const bias = ev == null || !Number.isFinite(ev) ? '' : Math.round(ev*10) === 0 ? '±0.0' : (ev>0?'+':'-')+Math.abs(ev).toFixed(1);
    const data = [...(back.face === 'perfs' ? [program,meter] : []),shutterField, meta?.aperture ? 'F' + +meta.aperture.toFixed(1) : '',...(back.face === 'perfs' ? [bias] : [])].filter(Boolean).join(back.face === 'perfs' ? '|' : ' ');
    wire.date_imprint_text = back.customText ?? (back.text || (dataFace ? data : stamp.join(' ')));
    const dataLine = back.withData && !dataFace && dateFaceSupported(format,edge.active,'data');
    wire.date_imprint_data_text = dataLine ? data : '';
    wire.date_imprint_active = supported && (placement === 'frame' || edge.active || dataFace) && !!wire.date_imprint_text;
    wire.date_imprint_size = format === '135_half' && (back.face === 'data' || dataLine) ? Math.min(back.size, 1) : back.size;
    wire.date_imprint_ev = Math.max(-2, Math.min(8, back.brightnessEV + Math.log2(Math.max(1, Math.min(3, back.brightness ?? 1)))));
  }
  return wire;
}
