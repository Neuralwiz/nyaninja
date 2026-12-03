import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createVideoAdapterCapabilities, assertVideoAdapterCapabilities,
  createVideoFrameManifest
} from '../src/reality/video-frame-manifest.mjs';
import { createVideoBurstPlan } from '../src/reality/video-burst-plan.mjs';

const digest = value => value.repeat(64);

test('adapter capability contract requires explicit sandboxing and bounds', () => {
  const capabilities = createVideoAdapterCapabilities({
    adapterId: 'ffmpeg-bwrap-v1', decoder: 'ffmpeg', decoderVersion: '7.1',
    canDecodeVideo: true, maxFps: 12, supportsKeyframeExtract: true, sandboxed: true
  });
  assert.equal(assertVideoAdapterCapabilities(capabilities, { requestedFps: 10 }), true);
  assert.throws(() => assertVideoAdapterCapabilities(capabilities, { requestedFps: 13 }), /VIDEO_ADAPTER_CAPABILITY_MISMATCH/);
  assert.throws(() => createVideoAdapterCapabilities({
    adapterId: 'unsafe', decoder: 'ffmpeg', decoderVersion: '7.1',
    canDecodeVideo: true, maxFps: 12, supportsKeyframeExtract: true, sandboxed: false
  }), /VIDEO_ADAPTER_CAPABILITIES_INVALID/);
});

test('frame manifest binds actual PTS, content digests and explicit runtime clock sync', () => {
  const manifest = createVideoFrameManifest({
    sourceDigest: digest('a'), decoder: 'ffmpeg', decoderVersion: '7.1',
    frames: [
      { frameIndex: 0, ptsMs: 40, sha256: digest('b'), byteLength: 4096,
        runtimeSync: { runtimeTick: 100, uncertaintyMs: 1.5, method: 'shared_monotonic_clock', clockDigest: digest('c') } },
      { frameIndex: 1, ptsMs: 80, sha256: digest('d'), byteLength: 4096 }
    ]
  });
  assert.equal(manifest.frames[0].ptsMs, 40);
  assert.equal(manifest.frames[0].runtimeTick, 100);
  assert.equal(manifest.frames[1].runtimeTick, null);
  assert.equal(manifest.synchronization, 'partially_synced');
  assert.equal(manifest.manifestSha256.length, 64);
  assert.equal(createVideoFrameManifest({
    sourceDigest: digest('a'), decoder: 'ffmpeg', decoderVersion: '7.1',
    frames: [
      { frameIndex: 0, ptsMs: 40, sha256: digest('b'), byteLength: 4096 },
      { frameIndex: 1, ptsMs: 80, sha256: digest('d'), byteLength: 4096 }
    ]
  }).manifestSha256, createVideoFrameManifest({
    sourceDigest: digest('a'), decoder: 'ffmpeg', decoderVersion: '7.1',
    frames: [
      { frameIndex: 0, ptsMs: 40, sha256: digest('b'), byteLength: 4096 },
      { frameIndex: 1, ptsMs: 80, sha256: digest('d'), byteLength: 4096 }
    ]
  }).manifestSha256);
});

test('manifest rejects guessed, non-monotonic or over-budget frame metadata', () => {
  const base = { sourceDigest: digest('a'), decoder: 'ffmpeg', decoderVersion: '7.1' };
  assert.throws(() => createVideoFrameManifest({ ...base, frames: [
    { frameIndex: 0, ptsMs: 80, sha256: digest('b'), byteLength: 4 },
    { frameIndex: 1, ptsMs: 40, sha256: digest('c'), byteLength: 4 }
  ] }), /VIDEO_FRAME_MANIFEST_FRAME_INVALID/);
  assert.throws(() => createVideoFrameManifest({ ...base, maxTotalBytes: 4, frames: [
    { frameIndex: 0, ptsMs: 40, sha256: digest('b'), byteLength: 5 }
  ] }), /VIDEO_FRAME_MANIFEST_BYTE_BUDGET_EXCEEDED/);
  assert.throws(() => createVideoFrameManifest({ ...base, frames: [
    { frameIndex: 0, ptsMs: 40, sha256: digest('b'), byteLength: 4,
      runtimeSync: { runtimeTick: 2, uncertaintyMs: 1, method: 'guess', clockDigest: 'bad' } }
  ] }), /VIDEO_FRAME_MANIFEST_SYNC_INVALID/);
});

test('burst plan prioritizes deterministic anomaly windows without decoding or model calls', () => {
  const analysis = {
    evidenceSha256: digest('e'),
    frames: [
      { timestampMs: 0, meanLuminance: 0.5 },
      { timestampMs: 100, meanLuminance: 0.001 },
      { timestampMs: 200, meanLuminance: 0.4 }
    ],
    transitions: [
      { toTimestampMs: 100, changedFraction: 0.5, motion: { meanDxGrid: 1, meanDyGrid: 0 } },
      { toTimestampMs: 200, changedFraction: 0, motion: { meanDxGrid: 0, meanDyGrid: 0 } }
    ]
  };
  const plan = createVideoBurstPlan({ analysis, maxBurstFrames: 5 });
  assert.deepEqual(plan.windows.map(item => item.reason), ['motion_peak', 'near_black_frame', 'low_change_interval']);
  assert.equal(plan.windows[0].startMs, 0);
  assert.equal(plan.windows[0].requestedFps, 10);
  assert.throws(() => createVideoBurstPlan({ analysis, framesPerSecond: 100 }), /VIDEO_BURST_PLAN_INPUT_INVALID/);
});
