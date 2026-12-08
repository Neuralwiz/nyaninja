import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { inspectRasterImage, buildGameAssetAnimationSequence } from '../src/core/game-asset-animation-sequence.mjs';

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
