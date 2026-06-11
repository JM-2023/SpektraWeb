// CubeLUT.swift and Layer2LUT.swift. Values are ordered with red changing fastest.
export type RGB = [number, number, number];
export type Encoding = 'srgb' | 'displayP3' | 'rec709';
export interface Cube { size: number; min: RGB; max: RGB; values: Float32Array }
export interface TableAsset extends Cube { id: string; name: string; encoding: Encoding }
export interface LUTReference { id: string; name: string; on: boolean; intensity: number }
export const maxFileBytes = 40 << 20;

export function parseCube(bytes: ArrayBuffer): Cube {
  if (bytes.byteLength > maxFileBytes) throw Error('The file is too large to be a LUT.');
  const text = new TextDecoder('utf-8', {fatal: true}).decode(bytes);
  if (text.includes('\0')) throw Error('Not a 3D LUT.');
  let size = 0, row = 0, min: RGB = [0,0,0], max: RGB = [1,1,1];
  let values = new Float32Array(0);
  const numbers = (words: string[], count: number) => {
    if (words.length !== count) throw Error('Expected ' + count + ' values at row ' + (row + 1) + '.');
    const values = words.map(token => {
      if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(token)) throw Error('Contains a value that is not a number.');
      const value = Math.fround(Number(token));
      if (!Number.isFinite(value)) throw Error('Contains a value that is not a number.');
      return value === 0 ? 0 : value;
    });
    return values;
  };
  for (const line of text.split(/\r\n|\r|\n/)) {
    const data = line.split('#',1)[0]!.trim();
    if (!data) continue;
    const words = data.split(/\s+/);
    const first = words[0]!;
    if (first === 'TITLE') continue;
    if (first === 'LUT_1D_SIZE' || first === 'LUT_1D_INPUT_RANGE') throw Error('Not a 3D LUT.');
    if (first === 'LUT_3D_SIZE') {
      if (size || words.length !== 2) throw Error('Not a 3D LUT.');
      const n = Number(words[1]);
      if (!Number.isInteger(n) || n < 2 || n > 65) throw Error('LUT size must be between 2 and 65.');
      size = n; values = new Float32Array(n ** 3 * 3); continue;
    }
    if (first === 'DOMAIN_MIN' || first === 'DOMAIN_MAX' || first === 'LUT_3D_INPUT_RANGE') {
      if (row) throw Error('The domain must be declared before the first row.');
      if (first === 'LUT_3D_INPUT_RANGE') {
        const [lo,hi] = numbers(words.slice(1),2);
        min = [lo!,lo!,lo!]; max = [hi!,hi!,hi!];
      } else {
        const bounds = numbers(words.slice(1),3) as RGB;
        if (first === 'DOMAIN_MIN') min = bounds; else max = bounds;
      }
      continue;
    }
    if (/^[a-z_]/i.test(first) && !/^(nan|inf|infinity)$/i.test(first) && row === 0) continue;
    if (!size) throw Error('Not a 3D LUT.');
    if (row >= size ** 3) throw Error('The table has more than ' + size ** 3 + ' rows.');
    values.set(numbers(words,3),3 * row++);
  }
  if (!size) throw Error('Not a 3D LUT.');
  if (row !== size ** 3) throw Error('The table is incomplete (' + row + ' of ' + size ** 3 + ' rows).');
  if (min.some((v,i) => !(max[i]! > v && Number.isFinite(Math.fround(max[i]! - v))))) throw Error('The table’s domain is empty.');
  return {size,min,max,values};
}

/** The first half of SHA-256 of the native SPKLUT01 representation. */
export async function contentId(table: Cube): Promise<string> {
  const buffer = new ArrayBuffer(40 + table.values.byteLength);
  const bytes = new Uint8Array(buffer), view = new DataView(buffer);
  bytes.set(new TextEncoder().encode('SPKLUT01'));
  view.setUint32(8, table.size, true);
  [...table.min,...table.max].forEach((v,i) => view.setFloat32(16 + i*4,v,true));
  for (let i=0; i<table.values.length; i++) view.setFloat32(40 + i*4,table.values[i]!,true);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',buffer));
  return Array.from(digest.slice(0,16), v => v.toString(16).padStart(2,'0')).join('');
}

const decode = (v:number, video:boolean) => {
  const a = Math.abs(v);
  return Math.sign(v) * (video ? a ** 2.4 : a <= .04045 ? a / 12.92 : ((a + .055)/1.055) ** 2.4);
};
const encode = (v:number, video:boolean) => {
  const a = Math.abs(v);
  return Math.sign(v) * (video ? a ** (1/2.4) : a <= .0031308 ? a*12.92 : 1.055*a ** (1/2.4)-.055);
};
const mix = (a:number,b:number,t:number) => a + (b-a)*t;

function converted(c: RGB, intoLUT: boolean, video: boolean): RGB {
  const r = decode(c[0],!intoLUT && video), g = decode(c[1],!intoLUT && video), b = decode(c[2],!intoLUT && video);
  const v = intoLUT
    ? [1.2249401763*r-.2249401763*g,-.0420569547*r+1.0420569547*g,-.0196375546*r-.0786360456*g+1.0982736002*b]
    : [.8224619687*r+.1775380313*g,.0331941989*r+.9668058011*g,.0170826307*r+.0723974407*g+.9105199286*b];
  return [encode(v[0]!,intoLUT && video),encode(v[1]!,intoLUT && video),encode(v[2]!,intoLUT && video)];
}

export function applyLUT(rgb: RGB, table: TableAsset, intensity: number): RGB {
  const convert = table.encoding !== 'displayP3', video = table.encoding === 'rec709';
  const encoded = convert ? converted(rgb,true,video) : rgb;
  const n = table.size, max = n-1;
  const clamped = encoded.map((v,i) => Math.max(table.min[i]!,Math.min(table.max[i]!,v)));
  const pos = clamped.map((v,i) => Math.min(max,Math.max(0,(v-table.min[i]!)*max/(table.max[i]!-table.min[i]!))));
  const ix = Math.min(max-1,Math.floor(pos[0]!)), iy = Math.min(max-1,Math.floor(pos[1]!)), iz = Math.min(max-1,Math.floor(pos[2]!));
  const fx = pos[0]!-ix, fy = pos[1]!-iy, fz = pos[2]!-iz;
  const o: RGB = [0,0,0];
  const base = 3*(ix+n*(iy+n*iz)), next = n*3, plane = n*next;
  for (let ch=0;ch<3;ch++) {
    const i = base+ch, values=table.values;
    const line = (index:number) => mix(values[index]!,values[index+3]!,fx);
    o[ch] = mix(mix(line(i),line(i+next),fy),mix(line(i+plane),line(i+plane+next),fy),fz) + (encoded[ch]!-clamped[ch]!);
  }
  const out = convert ? converted(o,false,video) : o;
  const f = intensity/100;
  return [mix(rgb[0],out[0],f),mix(rgb[1],out[1],f),mix(rgb[2],out[2],f)];
}
