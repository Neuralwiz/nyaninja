import test from 'node:test';
import assert from 'node:assert/strict';
import { encodePng } from '../src/core/game-asset-raster-tools.mjs';
import { inspectRenderedFrames, magentaCoverage } from '../src/core/game-rendered-visuals.mjs';

function solid(width, height, rgba) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set(rgba, i);
  return { width, height, data };
}

test('magenta coverage ignores a clean playfield and flags a keyed field', () => {
  assert.equal(magentaCoverage(solid(32, 32, [20, 40, 30, 255])).ratio, 0);
  assert.ok(magentaCoverage(solid(32, 32, [255, 0, 255, 255])).ratio > 0.9);
});

test('playtest frames with a visible magenta field fail closed', async () => {
  const png = await encodePng(solid(48, 32, [255, 0, 255, 255]));
  const clean = await encodePng(solid(48, 32, [18, 36, 28, 255]));
  const failed = await inspectRenderedFrames([{ label: 'start', data: Buffer.from(png).toString('base64') }]);
  assert.equal(failed.status, 'failed');
  assert.deepEqual(failed.magentaFrames, ['start']);
  const checked = await inspectRenderedFrames([{ label: 'start', data: Buffer.from(clean).toString('base64') }]);
  assert.equal(checked.status, 'checked');
  const missing = await inspectRenderedFrames([]);
  assert.equal(missing.status, 'not_run');
  const later = await inspectRenderedFrames([
    ...Array.from({ length: 8 }, (_, index) => ({ label: 'early-' + index, data: Buffer.from(clean).toString('base64') })),
    { label: 'phone', data: Buffer.from(png).toString('base64') }
  ]);
  assert.equal(later.status, 'failed');
  assert.deepEqual(later.magentaFrames, ['phone']);
});
