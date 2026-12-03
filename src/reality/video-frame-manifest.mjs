import { createHash } from 'node:crypto';

export const VIDEO_FRAME_MANIFEST_SCHEMA = 'nyaninja/video-frame-manifest/v1';
const digestPattern = /^[a-f0-9]{64}$/;
const finite = Number.isFinite;

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort()
    .map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

/** A decoder adapter must explicitly declare isolation and bounded capabilities. */
export function createVideoAdapterCapabilities({
  adapterId, decoder, decoderVersion, canDecodeVideo, maxFps,
  supportsKeyframeExtract, sandboxed
} = {}) {
  if (typeof adapterId !== 'string' || !adapterId.trim() ||
      typeof decoder !== 'string' || !decoder.trim() ||
      typeof decoderVersion !== 'string' || !decoderVersion.trim() ||
      typeof canDecodeVideo !== 'boolean' ||
      !finite(maxFps) || maxFps <= 0 || maxFps > 120 ||
      typeof supportsKeyframeExtract !== 'boolean' ||
      sandboxed !== true) {
    throw new Error('VIDEO_ADAPTER_CAPABILITIES_INVALID');
  }
  return Object.freeze({
    schema: 'nyaninja/video-adapter-capabilities/v1',
    adapterId, decoder, decoderVersion, canDecodeVideo, maxFps,
    supportsKeyframeExtract, sandboxed: true
  });
}

/**
 * Build a canonical manifest from decoded frames. runtimeTick is never inferred from ptsMs:
 * callers must supply an explicit synchronization result for every frame.
 */
export function createVideoFrameManifest({
  sourceDigest, decoder, decoderVersion, frames, runtimeClock = null,
  maxFrames = 2000, maxTotalBytes = 256 * 1024 * 1024
} = {}) {
  if (!digestPattern.test(sourceDigest ?? '') ||
      typeof decoder !== 'string' || !decoder.trim() ||
      typeof decoderVersion !== 'string' || !decoderVersion.trim() ||
      !Array.isArray(frames) || frames.length < 1 || frames.length > maxFrames ||
      !Number.isInteger(maxFrames) || maxFrames < 1 || maxFrames > 2000 ||
      !Number.isSafeInteger(maxTotalBytes) || maxTotalBytes < 1) {
    throw new Error('VIDEO_FRAME_MANIFEST_INPUT_INVALID');
  }
  let totalBytes = 0;
  let previousPts = -1;
  const normalized = frames.map((frame, index) => {
    if (!frame || frame.frameIndex !== index || !finite(frame.ptsMs) ||
        frame.ptsMs < 0 || frame.ptsMs <= previousPts ||
        !digestPattern.test(frame.sha256 ?? '') ||
        !Number.isSafeInteger(frame.byteLength) || frame.byteLength < 1) {
      throw new Error('VIDEO_FRAME_MANIFEST_FRAME_INVALID');
    }
    previousPts = frame.ptsMs;
    totalBytes += frame.byteLength;
    if (!Number.isSafeInteger(totalBytes) || totalBytes > maxTotalBytes) {
      throw new Error('VIDEO_FRAME_MANIFEST_BYTE_BUDGET_EXCEEDED');
    }
    const sync = frame.runtimeSync;
    if (sync != null && (!Number.isSafeInteger(sync.runtimeTick) || sync.runtimeTick < 0 ||
        !finite(sync.uncertaintyMs) || sync.uncertaintyMs < 0 ||
        typeof sync.method !== 'string' || !sync.method.trim() ||
        !digestPattern.test(sync.clockDigest ?? ''))) {
      throw new Error('VIDEO_FRAME_MANIFEST_SYNC_INVALID');
    }
    return Object.freeze({
      frameIndex: index, ptsMs: frame.ptsMs, sha256: frame.sha256,
      byteLength: frame.byteLength,
      runtimeTick: sync?.runtimeTick ?? null,
      runtimeSync: sync ? Object.freeze({
        method: sync.method, uncertaintyMs: sync.uncertaintyMs,
        clockDigest: sync.clockDigest
      }) : null
    });
  });
  const body = {
    schema: VIDEO_FRAME_MANIFEST_SCHEMA, sourceDigest, decoder, decoderVersion,
    frameCount: normalized.length, totalBytes, runtimeClock,
    synchronization: normalized.every(frame => frame.runtimeTick != null) ? 'per_frame_synced' :
      normalized.some(frame => frame.runtimeTick != null) ? 'partially_synced' : 'unsynced',
    frames: normalized
  };
  return Object.freeze({ ...body, manifestSha256: sha256(canonical(body)) });
}

/** Reject adapter claims that would permit decoding outside an isolated execution boundary. */
export function assertVideoAdapterCapabilities(capabilities, {
  requireKeyframeExtract = false, requestedFps = null
} = {}) {
  if (!capabilities || capabilities.schema !== 'nyaninja/video-adapter-capabilities/v1' ||
      capabilities.canDecodeVideo !== true || capabilities.sandboxed !== true ||
      (requireKeyframeExtract && capabilities.supportsKeyframeExtract !== true) ||
      (requestedFps != null && (!finite(requestedFps) || requestedFps <= 0 ||
        requestedFps > capabilities.maxFps))) {
    throw new Error('VIDEO_ADAPTER_CAPABILITY_MISMATCH');
  }
  return true;
}
