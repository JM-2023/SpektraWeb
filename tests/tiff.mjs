import assert from 'node:assert/strict';

export function tiffPixels(bytes) {
  assert.equal(bytes.toString('ascii', 0, 2), 'II');
  const ifd = bytes.readUInt32LE(4);
  const tags = new Map();
  for (let i = 0; i < bytes.readUInt16LE(ifd); i++) {
    const p = ifd + 2 + i * 12;
    const type = bytes.readUInt16LE(p + 2);
    if (type !== 3 && type !== 4) continue;
    const size = type === 3 ? 2 : 4;
    const count = bytes.readUInt32LE(p + 4);
    const start = count * size <= 4 ? p + 8 : bytes.readUInt32LE(p + 8);
    tags.set(bytes.readUInt16LE(p), Array.from({ length: count }, (_, j) => bytes.readUIntLE(start + j * size, size)));
  }
  assert.deepEqual(tags.get(258), [16, 16, 16]);
  assert.deepEqual(tags.get(259), [1]);
  assert.deepEqual(tags.get(277), [3]);
  assert.deepEqual(tags.get(284) ?? [1], [1]);
  const width = tags.get(256)[0], height = tags.get(257)[0];
  const counts = tags.get(279);
  const pixels = Buffer.concat(tags.get(273).map((start, i) => bytes.subarray(start, start + counts[i])));
  assert.equal(pixels.length, 6 * width * height);
  return { width, height, pixels };
}
