import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { inspectRasterImage, buildGameAssetAnimationSequence, inspectAnimationSequenceMotion } from '../src/core/game-asset-animation-sequence.mjs';
import { encodePng } from '../src/core/game-asset-raster-tools.mjs';

async function solidFrame(width, height, rgba, shiftX = 0) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 2; y < height - 2; y++) {
    for (let x = 2 + shiftX; x < Math.min(width - 2, 6 + shiftX); x++) {
      data.set(rgba, (y * width + x) * 4);
    }
  }
  return encodePng({ width, height, data });
}

const hash = value => createHash('sha256').update(value).digest('hex');
function png(width, height) {
  const bytes = new Uint8Array(24);
  bytes.set([137,80,78,71,13,10,26,10],0);
  bytes.set([0,0,0,13],8);
  bytes.set([73,72,68,82],12);
  new DataView(bytes.buffer).setUint32(16,width);
  new DataView(bytes.buffer).setUint32(20,height);
  return bytes;
}
function asset(id, path, bytes) {
  return {
    assetId:id, path:'public/assets/'+path, sha256:hash(bytes), expectedSha256:hash(bytes),
    contentType:'image/png', dimensions:inspectRasterImage(bytes,'image/png')
  };
}

test('reads PNG frame dimensions from verified image headers', () => {
  assert.deepEqual(inspectRasterImage(png(96,128),'image/png'),{width:96,height:128});
});
test('builds ordered runtime-ready frame sequence with stable hashes and relative URLs', () => {
  const a=asset('hero-idle-01','hero-idle-01.png',png(96,128));
  const b=asset('hero-idle-02','hero-idle-02.png',png(96,128));
  const sequence=buildGameAssetAnimationSequence({assets:[a,b],name:'idle',fps:10,loop:true});
  assert.equal(sequence.schema,'nyaninja/game-asset-animation-sequence/v1');
  assert.equal(sequence.frameCount,2);
  assert.equal(sequence.frameDurationMs,100);
  assert.equal(sequence.durationMs,200);
  assert.deepEqual(sequence.frames.map(frame=>frame.src),['assets/hero-idle-01.png','assets/hero-idle-02.png']);
  assert.deepEqual(sequence.frames.map(frame=>frame.index),[0,1]);
  assert.equal(sequence.pivot, undefined);
  const anchored=buildGameAssetAnimationSequence({assets:[a,b],pivot:{x:0.5,y:0.94}});
  assert.deepEqual(anchored.pivot,{x:0.5,y:0.94});
});
test('rejects stale hashes, duplicate frames, mismatched dimensions and invalid timing', () => {
  const a=asset('hero-idle-01','hero-idle-01.png',png(96,128));
  const b=asset('hero-idle-02','hero-idle-02.png',png(96,128));
  assert.throws(()=>buildGameAssetAnimationSequence({assets:[{...a,expectedSha256:'0'.repeat(64)},b]}),/GAME_ASSET_SEQUENCE_FRAME_INVALID/);
  assert.throws(()=>buildGameAssetAnimationSequence({assets:[a,a]}),/GAME_ASSET_SEQUENCE_DUPLICATE_FRAME/);
  assert.throws(()=>buildGameAssetAnimationSequence({assets:[a,{...b,dimensions:{width:128,height:96}}]}),/GAME_ASSET_SEQUENCE_DIMENSIONS_MISMATCH/);
  assert.throws(()=>buildGameAssetAnimationSequence({assets:[a,b],fps:25}),/GAME_ASSET_SEQUENCE_FPS_INVALID/);
  assert.throws(()=>buildGameAssetAnimationSequence({assets:[a,b],name:'../oops'}),/GAME_ASSET_SEQUENCE_NAME_INVALID/);
  assert.throws(()=>buildGameAssetAnimationSequence({assets:[a,b],pivot:{x:1.1,y:0.5}}),/GAME_ASSET_SEQUENCE_PIVOT_INVALID/);
});
test('rejects unsupported image signatures and malformed dimensions', () => {
  assert.throws(()=>inspectRasterImage(new Uint8Array(24),'image/png'),/GAME_ASSET_IMAGE_SIGNATURE_INVALID/);
  const invalid=png(0,128);
  assert.throws(()=>inspectRasterImage(invalid,'image/png'),/GAME_ASSET_IMAGE_DIMENSIONS_INVALID/);
  assert.throws(()=>inspectRasterImage(png(10,10),'image/avif'),/GAME_ASSET_IMAGE_FORMAT_UNSUPPORTED/);
});


test('decoded sequences reject frozen or empty frames and measure real motion', async () => {
  const still = await solidFrame(16, 16, [220, 80, 40, 255]);
  const moved = await solidFrame(16, 16, [220, 80, 40, 255], 3);
  const empty = await encodePng({ width: 16, height: 16, data: new Uint8ClampedArray(16 * 16 * 4) });
  await assert.rejects(() => inspectAnimationSequenceMotion([
    { bytes: still, contentType: 'image/png', width: 16, height: 16 },
    { bytes: still, contentType: 'image/png', width: 16, height: 16 }
  ]), /GAME_ASSET_SEQUENCE_FROZEN/);
  await assert.rejects(() => inspectAnimationSequenceMotion([
    { bytes: still, contentType: 'image/png', width: 16, height: 16 },
    { bytes: empty, contentType: 'image/png', width: 16, height: 16 }
  ]), /GAME_ASSET_SEQUENCE_FRAME_EMPTY/);
  const motion = await inspectAnimationSequenceMotion([
    { bytes: still, contentType: 'image/png', width: 16, height: 16 },
    { bytes: moved, contentType: 'image/png', width: 16, height: 16 }
  ]);
  assert.equal(motion.schema, 'nyaninja/game-asset-animation-motion/v1');
  assert.equal(motion.status, 'measured');
  assert.equal(motion.frozen, false);
  assert.ok(motion.maxChange > 0);
  assert.ok(motion.maxCentroidJump > 0);
  const webp = await inspectAnimationSequenceMotion([
    { bytes: still, contentType: 'image/webp', width: 16, height: 16 },
    { bytes: moved, contentType: 'image/webp', width: 16, height: 16 }
  ]);
  assert.equal(webp.status, 'not_run');
  assert.equal(webp.reason, 'RASTER_WEBP_DECODE_UNSUPPORTED');
  const hidden = async rgb => {
    const data = new Uint8ClampedArray(16 * 16 * 4);
    data.set([220, 80, 40, 255], (8 * 16 + 8) * 4);
    data.set([rgb, 0, 0, 0], 0);
    return encodePng({ width: 16, height: 16, data });
  };
  const hiddenA = await hidden(10), hiddenB = await hidden(200);
  await assert.rejects(() => inspectAnimationSequenceMotion([
    { bytes: hiddenA, contentType: 'image/png', width: 16, height: 16 },
    { bytes: hiddenB, contentType: 'image/png', width: 16, height: 16 }
  ]), /GAME_ASSET_SEQUENCE_FROZEN/);
});

test('frame URLs resolve under both project preview and signed artifact base paths', () => {
  const a=asset('hero-idle-01','hero-idle-01.png',png(96,128));
  const b=asset('hero-idle-02','hero-idle-02.png',png(96,128));
  const sequence=buildGameAssetAnimationSequence({assets:[a,b]});
  const bases=[
    'https://studio.example/v1/projects/project-1/preview-file/',
    'https://studio.example/v1/projects/project-1/artifacts/digest/token/dist/'
  ];
  for (const base of bases) {
    assert.deepEqual(sequence.frames.map(frame=>new URL(frame.src,base).pathname),[
      new URL('assets/hero-idle-01.png',base).pathname,
      new URL('assets/hero-idle-02.png',base).pathname
    ]);
    assert.ok(sequence.frames.every(frame=>new URL(frame.src,base).pathname.startsWith(new URL(base).pathname)));
  }
});
