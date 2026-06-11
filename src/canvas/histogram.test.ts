import { describe, expect, it } from 'vitest';
import { combinedCounts, histogramDisplay, whitePosition } from './histogram';

// Reference samples from the original HDRZone.combined() and HistogramDisplay
// with this synthetic four-channel distribution, including clipped ends.
const samples = [
  {stops: 0, length: 256, values: [0.20796143, 0.63963807, 0.23037541, 0.23037541, 0.9679894]},
  {stops: 0.5, length: 277, values: [0.10472559, 0.32211015, 1, 0.10810785, 0.48746192]},
  {stops: 1, length: 301, values: [0.10496946, 0.32286012, 1, 0.32686278, 0.48859695]},
  {stops: 2, length: 366, values: [0.10558886, 0.32476530, 1, 0.15618373, 0.49148010]},
  {stops: 2.75, length: 427, values: [0.10592488, 0.32579884, 1, 0.29286554, 0.49304417]},
  {stops: 4, length: 427, values: [0.10479056, 0.32230990, 1, 0.40345764, 0.48776433]},
];

describe('Mac histogram display', () => {
  it.each(samples)('matches the reference at $stops stops over SDR white', ({stops, length, values}) => {
    const row = (channel: number) => Uint32Array.from({length: 256 + stops * 32}, (_, i) =>
      i < 2 || (i > 253 && i < 256) ? 3500 : (i * 29 + channel * 13 + i * i) % (150 + channel * 31));
    const h = {r: row(0), g: row(1), b: row(2), y: row(3)};
    const plot = histogramDisplay(h, stops);
    expect(plot.red).toHaveLength(length);
    expect(whitePosition(stops)).toBe(stops ? 255.5 / (length - 1) : 1);
    const actual = [plot.red[0], plot.red[127], plot.red[255], plot.red.at(-1), plot.luma[127]];
    actual.forEach((v, i) => expect(v).toBeCloseTo(values[i]!, 6));
    for (const counts of Object.values(h)) {
      const expected = counts.reduce((a, b) => a + b, 0);
      expect(combinedCounts(counts, stops).reduce((a, b) => a + b, 0)).toBeCloseTo(expected, 3);
    }
  });
});
