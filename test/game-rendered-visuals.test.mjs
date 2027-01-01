import test from 'node:test';
import assert from 'node:assert/strict';
import { encodePng } from '../src/core/game-asset-raster-tools.mjs';
import { inspectRenderedFrames, magentaCoverage } from '../src/core/game-rendered-visuals.mjs';

function solid(width, height, rgba) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set(rgba, i);
  return { width, height, data };
}

function cleanFrame() {
  const image = solid(48,32,[18,36,28,255]);
  image.data.set([80,90,100,255], 4);
  return image;
}

test('magenta coverage ignores a clean playfield and flags a keyed field', () => {
  assert.equal(magentaCoverage(solid(32, 32, [20, 40, 30, 255])).ratio, 0);
  assert.ok(magentaCoverage(solid(32, 32, [255, 0, 255, 255])).ratio > 0.9);
});

test('playtest frames with a visible magenta field fail closed', async () => {
  const png = await encodePng(solid(48, 32, [255, 0, 255, 255]));
  const clean = await encodePng(cleanFrame());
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

test('missing or partially unreadable gameplay frames cannot be claimed checked', async () => {
  const absent = await inspectRenderedFrames([{ label: 'boot' }, null]);
  assert.equal(absent.status, 'not_run');
  assert.equal(absent.framesDecoded, 0);
  const clean = await encodePng(cleanFrame());
  const partial = await inspectRenderedFrames([{ label: 'boot', data: Buffer.from(clean).toString('base64') }, { label: 'move', data: 'invalid' }]);
  assert.equal(partial.status, 'not_run');
  assert.equal(partial.framesDecoded, 1);
  assert.equal(partial.framesRequested, 2);
});

test('uniform non-magenta frame is insufficient visual evidence', async () => {
 const png = await encodePng(solid(48,32,[0,0,0,255]));
 const result = await inspectRenderedFrames([{label:'boot',data:Buffer.from(png).toString('base64')}]);
 assert.equal(result.status,'not_run');
 assert.equal(result.framesDecoded,1);
 assert.equal(result.findings[0].issue,'FRAME_UNIFORM');
});

test('transparent RGB variation cannot masquerade as visible gameplay', async () => {
  const hidden = solid(48, 32, [0, 0, 0, 0]);
  for (let i = 0; i < hidden.data.length; i += 4) {
    hidden.data[i] = (i / 4) % 253;
    hidden.data[i + 1] = (i / 8) % 251;
  }
  const png = await encodePng(hidden);
  const result = await inspectRenderedFrames([{ label: 'invisible', data: Buffer.from(png).toString('base64') }]);
  assert.equal(result.status, 'not_run');
  assert.equal(result.framesDecoded, 1);
  assert.ok(result.findings.some(row => row.issue === 'FRAME_TRANSPARENT'));
});

test('uniform frame evidence includes dimensions and exact pixel color without claiming checked', async () => {
  const png = await encodePng(solid(48, 32, [10, 20, 30, 255]));
  const result = await inspectRenderedFrames([{ label: 'puzzle', data: Buffer.from(png).toString('base64') }]);
  assert.equal(result.status, 'not_run');
  assert.deepEqual(result.findings.find(row => row.issue === 'FRAME_UNIFORM'),
    { label: 'puzzle', issue: 'FRAME_UNIFORM', width: 48, height: 32, rgba: [10, 20, 30, 255] });
});

test('a transparent frame cannot be hidden behind another valid frame', async () => {
  const png = await encodePng(solid(48, 32, [0, 0, 0, 0]));
  const clean = await encodePng(cleanFrame());
  const result = await inspectRenderedFrames([
    { label: 'scene', data: Buffer.from(clean).toString('base64') },
    { label: 'blank', data: Buffer.from(png).toString('base64') }
  ]);
  assert.equal(result.status, 'not_run');
  assert.equal(result.framesDecoded, 2);
});

test('near-uniform frame emits advisory contrast evidence without declaring failure', async () => {
 const image = solid(48,32,[20,20,20,255]); image.data.set([24,22,20,255],4);
 const png = await encodePng(image);
 const result = await inspectRenderedFrames([{label:'scene',data:Buffer.from(png).toString('base64')}]);
 assert.equal(result.status,'checked');
 assert.equal(result.findings[0].issue,'FRAME_LOW_CONTRAST');
 assert.equal(result.findings[0].channelRange,4);
});
