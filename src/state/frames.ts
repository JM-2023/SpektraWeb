// frames.ts — the pixels on the canvas, outside the reactive store (a 45 MP
// frame is 180 MB; the store carries a version number instead).

import type { RenderReply, RgbaImage } from '../host/client';

export const frameImages: {
  /** The engine's print at the tier it was rendered (Display P3, RGBA16). */
  print: RenderReply | null;
  /** The decode as the camera's embedded preview shows it (Original, Before). */
  original: RgbaImage | null;
} = { print: null, original: null };

export const THUMB_EDGE = 320;

/** rgba8 → a small JPEG object URL (for an <img>). */
export async function rgbaToURL(img: RgbaImage, longEdge = THUMB_EDGE): Promise<string | null> {
  try {
    const s = Math.min(1, longEdge / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * s));
    const h = Math.max(1, Math.round(img.height * s));
    let src: ImageData;
    if (img.depth === 16) {
      const input = new DataView(img.data.buffer, img.data.byteOffset, img.data.byteLength);
      const thumb = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) {
        const row = Math.min(img.height - 1, Math.floor((y + .5) * img.height / h)) * img.width;
        for (let x = 0; x < w; x++) {
          const at = 8 * (row + Math.min(img.width - 1, Math.floor((x + .5) * img.width / w)));
          for (let c = 0; c < 4; c++) thumb[4 * (y * w + x) + c] = input.getUint16(at + 2 * c, true) / 257;
        }
      }
      src = new ImageData(thumb, w, h, { colorSpace: 'display-p3' });
    } else {
      src = new ImageData(new Uint8ClampedArray(img.data.buffer as ArrayBuffer, img.data.byteOffset, img.width * img.height * 4), img.width, img.height);
    }
    const bmp = await createImageBitmap(src, { resizeWidth: w, resizeHeight: h, resizeQuality: 'medium' });
    const canvas = new OffscreenCanvas(w, h);
    canvas.getContext('2d')!.drawImage(bmp, 0, 0);
    bmp.close();
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
    return URL.createObjectURL(blob);
  } catch {
    return null;
  }
}

export const makeThumbFromPrint = (img: RgbaImage) => rgbaToURL(img);
