import test from 'node:test';
import assert from 'node:assert/strict';
import { safeRelative } from '../src/paths.js';
import { inpaint } from '../src/inpaint.js';

test('safeRelative rejects path traversal', () => {
  assert.throws(() => safeRelative('../escape.png'));
  assert.throws(() => safeRelative('/absolute.png'));
  assert.equal(safeRelative('Floor Plans/3BHK-1450.webp'), 'Floor Plans/3BHK-1450.webp');
});

test('inpaint never changes pixels outside the mask', () => {
  const width = 5, height = 5, channels = 3;
  const raw = Buffer.alloc(width * height * channels);
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 17) % 256;
  const mask = new Uint8Array(width * height); mask[12] = 255;
  const output = inpaint(raw, width, height, channels, mask, 2);
  for (let pixel = 0; pixel < width * height; pixel++) if (!mask[pixel]) {
    for (let c = 0; c < channels; c++) assert.equal(output[pixel * channels + c], raw[pixel * channels + c]);
  }
});
