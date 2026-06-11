// histogram.ts — counts of the *output* (the canvas's frame: geometry and
// Layer 2 applied — AGENTS.md trap 33), off the main thread.

import { computeHistogram, type Histogram } from './histogram-core';

export { computeHistogram, type Histogram };

let worker: Worker | null = null;
let workerFailed = false;
let seq = 0;
// Each request keeps its own pixels, so a worker that dies can still be answered.
const waiting = new Map<number, { px: Uint8Array; resolve: (h: Histogram) => void }>();

/** The worker failed to load or crashed: answer everything inline from now on. */
function abandonWorker() {
  workerFailed = true;
  worker?.terminate();
  worker = null;
  for (const { px, resolve } of waiting.values()) resolve(computeHistogram(px));
  waiting.clear();
}

/** In a Web Worker when one can be started; inline otherwise. */
export function histogramOf(px: Uint8Array): Promise<Histogram> {
  if (workerFailed) return Promise.resolve(computeHistogram(px));
  try {
    if (!worker) {
      worker = new Worker(new URL('./histogram.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (e: MessageEvent<{ id: number; h: Histogram }>) => {
        waiting.get(e.data.id)?.resolve(e.data.h);
        waiting.delete(e.data.id);
      };
      worker.onerror = abandonWorker;
      worker.onmessageerror = abandonWorker;
    }
    const id = ++seq;
    return new Promise((resolve) => {
      waiting.set(id, { px, resolve });
      const copy = px.slice();
      worker!.postMessage({ id, px: copy }, [copy.buffer]);
    });
  } catch {
    abandonWorker();
    return Promise.resolve(computeHistogram(px));
  }
}

/** HDRZone.displayBins. The SDR and HDR samples use one x step on the plot. */
function hdrDisplayBins(stops: number) {
  if (stops <= 0.05) return 0;
  const fraction = Math.min(0.4, 0.15 * stops);
  return Math.max(1, Math.round(256 * fraction / (1 - fraction)));
}

export function whitePosition(stops: number) {
  const extra = hdrDisplayBins(stops);
  return extra ? 255.5 / (255 + extra) : 1;
}

/** Distribute each HDR count by how much of its interval each display bin covers. */
export function combinedCounts(source: Uint32Array, stops: number) {
  const count = source.length - 256;
  const extra = hdrDisplayBins(stops);
  const row = new Float32Array(256 + extra);
  row.set(source.subarray(0, 256));
  // In a grid of count * extra units the input bins span extra units each.
  for (let i = 0; i < count; i++) {
    const lo = i * extra, hi = lo + extra;
    for (let j = Math.floor(lo / count); j * count < hi; j++) {
      const overlap = Math.min(hi, (j + 1) * count) - Math.max(lo, j * count);
      row[256 + j]! += source[256 + i]! * overlap / extra;
    }
  }
  return row;
}

function gaussian(sigma: number) {
  const radius = Math.floor(3 * sigma) + 1;
  const weights = Array.from({length: radius * 2 + 1}, (_, i) => Math.exp(-0.5 * ((i - radius) / sigma) ** 2));
  const sum = weights.reduce((s, x) => s + x, 0);
  return weights.map(x => x / sum);
}

const fine = gaussian(1.2);
const broad = gaussian(6);

function smooth(row: Float32Array, weights: number[]) {
  const radius = (weights.length - 1) / 2;
  return row.map((_, index) => {
    let total = 0;
    for (let i = 0; i < weights.length; i++) {
      const at = Math.max(0, Math.min(row.length - 1, index + i - radius));
      total += row[at]! * weights[i]!;
    }
    return total;
  });
}

/** HistogramDisplay scales all the fine curves against one broadly smoothed peak. */
export function histogramDisplay(h: Histogram, stops = 0) {
  const rows = [h.r, h.g, h.b, h.y].map(source => {
    const row = combinedCounts(source, stops);
    row[0] = row[1] = 0;
    if (row.length === 256) row[254] = row[255] = 0;
    return row;
  });
  const top = 1.1 * Math.max(1, ...rows.map(row => Math.max(...smooth(row, broad))));
  const lines = rows.map(row => smooth(row, fine).map(v => Math.min(1, Math.sqrt(v / top))));
  return {red: lines[0]!, green: lines[1]!, blue: lines[2]!, luma: lines[3]!};
}
