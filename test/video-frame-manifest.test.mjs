import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createVideoAdapterCapabilities, assertVideoAdapterCapabilities,
  createVideoFrameManifest, verifyVideoFrameManifest
} from '../src/reality/video-frame-manifest.mjs';
import { analyzeVideoFrames } from '../src/reality/video-analysis.mjs';
import { createVideoBurstPlan } from '../src/reality/video-burst-plan.mjs';

const digest = value => value.repeat(64);

function rgbaFrame(timestampMs, pixelFn, width = 48, height = 36) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const index = (y * width + x) * 4;
    const [r, g, b] = pixelFn(x, y);
    data[index] = r; data[index + 1] = g; data[index + 2] = b; data[index + 3] = 255;
  }
  return { width, height, timestampMs, data };
}

function checker(timestampMs, shift = 0) {
  return rgbaFrame(timestampMs, (x, y) => {
    const value = ((Math.floor((x - shift) / 6) + Math.floor(y / 6)) % 2) === 0 ? 230 : 20;
    return [value, value, value];
  });
}

test('video adapter capability checks retain self-declaration status instead of claiming sandbox proof', () => {
  const capabilities = createVideoAdapterCapabilities({
    adapterId: 'decoder/ffmpeg-bwrap',
    decoder: 'ffmpeg',
    decoderVersion: '7.1',
    canDecodeVideo: true,
    maxFps: 12,
    supportsKeyframeExtract: true,
    sandboxing: 'declared'
  });
  const result = assertVideoAdapterCapabilities(capabilities, {
    requestedFps: 10, requireKeyframeExtract: true
  });
  assert.equal(result.status, 'declaration_validated');
  assert.equal(result.trust, 'unverified_self_declaration');
  assert.throws(() => assertVideoAdapterCapabilities(capabilities, { requestedFps: 13 }), /VIDEO_ADAPTER_CAPABILITY_MISMATCH/);
  const unsupported = createVideoAdapterCapabilities({
    adapterId: 'decoder/unsafe',
    decoder: 'ffmpeg',
    decoderVersion: '7.1',
    canDecodeVideo: true,
    maxFps: 12,
    supportsKeyframeExtract: false,
    sandboxing: 'unsupported'
  });
  assert.throws(() => assertVideoAdapterCapabilities(unsupported), /VIDEO_ADAPTER_CAPABILITY_MISMATCH/);
});

test('frame manifest binds monotonic PTS, frame hashes and explicit runtime clock synchronization', () => {
  const clockDigest = digest('c');
  const manifest = createVideoFrameManifest({
    sourceDigest: digest('a'),
    decoder: 'ffmpeg',
    decoderVersion: '7.1',
    runtimeClock: {
      clockId: 'game-clock',
      epoch: 'session-42',
      tickRateHz: 60,
      clockDigest
    },
    frames: [
      {
        frameIndex: 0, ptsMs: 40, sha256: digest('b'), byteLength: 4096,
        runtimeSync: { runtimeTick: 100, uncertaintyMs: 1.5, method: 'shared_monotonic_clock', clockDigest }
      },
      { frameIndex: 1, ptsMs: 80, sha256: digest('d'), byteLength: 4096 }
    ]
  });
  assert.equal(manifest.frames[0].ptsMs, 40);
  assert.equal(manifest.frames[0].runtimeTick, 100);
  assert.equal(manifest.frames[1].runtimeTick, null);
  assert.equal(manifest.synchronization, 'partially_synced');
  assert.equal(verifyVideoFrameManifest(manifest), true);
  assert.equal(verifyVideoFrameManifest({ ...manifest, frames: manifest.frames.map((frame, i) => i ? frame : { ...frame, ptsMs: 99 }) }), false);
});

test('frame manifest rejects guessed, non-monotonic, mismatched-clock and over-budget metadata', () => {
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

test('burst plan ranks measured anomalies and binds each request to the source frame digest', () => {
  const analysis = analyzeVideoFrames({
    frames: [
      checker(0, 0),
      checker(100, 1),
      rgbaFrame(200, () => [0, 0, 0]),
      rgbaFrame(300, () => [0, 0, 0])
    ]
  });
  const plan = createVideoBurstPlan({
    analysis, maxBurstFrames: 8, motionThreshold: 0.1,
    frozenThreshold: 0.001, blackLuminanceThreshold: 0.015
  });
  assert.equal(plan.sourceAnalysisDigest, analysis.evidenceSha256);
  assert.ok(plan.windows.some(item => item.reason === 'motion_peak'));
  assert.ok(plan.windows.some(item => item.reason === 'near_black_frame'));
  assert.ok(plan.windows.some(item => item.reason === 'low_change_interval'));
  for (const window of plan.windows) {
    assert.equal(window.triggerFrameSha256, analysis.frames[window.triggerFrameIndex].sha256);
    assert.ok(window.startMs <= window.triggerMs);
    assert.ok(window.endMs >= window.triggerMs);
    assert.ok(window.endMs <= analysis.frames.at(-1).timestampMs);
  }
  const tampered = { ...analysis, frames: analysis.frames.map((frame, i) => i ? frame : { ...frame, timestampMs: 999 }) };
  assert.throws(() => createVideoBurstPlan({ analysis: tampered }), /VIDEO_BURST_PLAN_INPUT_INVALID/);
});

test('burst planner rejects malformed transitions and unbounded requests', () => {
  const analysis = analyzeVideoFrames({ frames: [checker(0), checker(100, 1)] });
  const malformed = { ...analysis, transitions: [{ ...analysis.transitions[0], toTimestampMs: 999 }] };
  // The changed digest is rejected before transition interpretation.
  assert.throws(() => createVideoBurstPlan({ analysis: malformed }), /VIDEO_BURST_PLAN_INPUT_INVALID/);
  assert.throws(() => createVideoBurstPlan({ analysis, framesPerSecond: 100 }), /VIDEO_BURST_PLAN_INPUT_INVALID/);
});
