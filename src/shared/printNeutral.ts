import type { RgbaImage } from '../host/client';

/** Layer 2 applies its temperature and tint gains to the encoded print before other edits. */
export function printNeutral(image: RgbaImage, nx: number, ny: number) {
  if (!(nx >= 0 && nx <= 1 && ny >= 0 && ny <= 1)) return null;
  const {width, height, data} = image;
  const cx = Math.min(width - 1, Math.floor(nx * width)), cy = Math.min(height - 1, Math.floor(ny * height));
  const bytes = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const sum = [0, 0, 0];
  let count = 0;
  for (let y = Math.max(0, cy - 3); y <= Math.min(height - 1, cy + 3); y++) {
    for (let x = Math.max(0, cx - 3); x <= Math.min(width - 1, cx + 3); x++) {
      const index = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) sum[c]! += image.depth === 16 ? bytes.getUint16((index + c) * 2, true) / 65535 : data[index+c]! / 255;
      count++;
    }
  }
  const [r, g, b] = sum.map(v => v / count) as [number, number, number];
  if (!(r > .0001 && g > .0001 && b > .0001)) return null;
  const a = (b - r) / (b + r);
  const limit = (n: number) => Math.max(-100, Math.min(100, n));
  return {temperature: limit(100 * a / .18), tint: limit(100 * (1 - r * (1 + a) / g) / .12)};
}
