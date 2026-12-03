import { createHash } from 'node:crypto';

export const VIDEO_FRAME_MANIFEST_SCHEMA = 'nyaninja/video-frame-manifest/v1';
export const VIDEO_ADAPTER_CAPABILITIES_SCHEMA = 'nyaninja/video-adapter-capabilities/v1';
const digestPattern = /^[a-f0-9]{64}$/;
const adapterIdPattern = /^[a-z][a-z0-9._/-]{1,119}$/;
const sha256 = value => createHash('sha256').update(value).digest('hex');
const finite = Number.isFinite;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort()
    .map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
}

function normalizeRuntimeClock(runtimeClock) {
  if (runtimeClock == null) return null;
  if (!isRecord(runtimeClock) ||
      typeof runtimeClock.clockId !== 'string' || !runtimeClock.clockId.trim() || runtimeClock.clockId.length > 120 ||
      typeof runtimeClock.epoch !== 'string' || !runtimeClock.epoch.trim() || runtimeClock.epoch.length > 120 ||
      !finite(runtimeClock.tickRateHz) || runtimeClock.tickRateHz <= 0 || runtimeClock.tickRateHz > 1_000_000 ||
      !digestPattern.test(runtimeClock.clockDigest ?? '')) {
    throw new Error('VIDEO_FRAME_MANIFEST_CLOCK_INVALID');
  }
  return Object.freeze({
    clockId: runtimeClock.clockId,
    epoch: runtimeClock.epoch,
    tickRateHz: runtimeClock.tickRateHz,
    clockDigest: runtimeClock.clockDigest
  });
}

/**
 * Validate a decoder capability declaration. sandboxing='declared' is only a
 * self-declaration; actual isolation must be established by Core-owned probes.
 */
export function createVideoAdapterCapabilities({
  adapterId, decoder, decoderVersion, canDecodeVideo, maxFps,
  supportsKeyframeExtract, sandboxing
} = {}) {
  if (typeof adapterId !== 'string' || !adapterIdPattern.test(adapterId) ||
      typeof decoder !== 'string' || !decoder.trim() || decoder.length > 80 ||
      typeof decoderVersion !== 'string' || !decoderVersion.trim() || decoderVersion.length > 80 ||
      typeof canDecodeVideo !== 'boolean' ||
      !finite(maxFps) || maxFps <= 0 || maxFps > 120 ||
      typeof supportsKeyframeExtract !== 'boolean' ||
      !['declared', 'unsupported'].includes(sandboxing)) {
    throw new Error('VIDEO_ADAPTER_CAPABILITIES_INVALID');
  }
  return Object.freeze({
    schema: VIDEO_ADAPTER_CAPABILITIES_SCHEMA,
    adapterId, decoder, decoderVersion, canDecodeVideo, maxFps,
    supportsKeyframeExtract, sandboxing,
    trust: 'unverified_self_declaration'
  });
}

export function assertVideoAdapterCapabilities(capabilities, {
  requireKeyframeExtract = false, requestedFps = null
} = {}) {
  if (!capabilities || capabilities.schema !== VIDEO_ADAPTER_CAPABILITIES_SCHEMA ||
      capabilities.trust !== 'unverified_self_declaration' ||
      capabilities.canDecodeVideo !== true || capabilities.sandboxing !== 'declared' ||
      (requireKeyframeExtract && capabilities.supportsKeyframeExtract !== true) ||
      (requestedFps != null && (!finite(requestedFps) || requestedFps <= 0 ||
        requestedFps > capabilities.maxFps))) {
    throw new Error('VIDEO_ADAPTER_CAPABILITY_MISMATCH');
  }
  return Object.freeze({
    status: 'declaration_validated',
    trust: 'unverified_self_declaration',
    adapterId: capabilities.adapterId,
    decoder: capabilities.decoder,
    decoderVersion: capabilities.decoderVersion
  });
}

/**
 * Canonical metadata manifest for decoded frames. It binds decoder-reported PTS,
 * byte digests, byte lengths and explicit runtime-clock synchronization. It does
 * not claim to verify the decoder or prove the media source's authenticity.
 */
export function createVideoFrameManifest({
  sourceDigest, decoder, decoderVersion, frames, runtimeClock = null,
  maxFrames = 2000, maxTotalBytes = 256 * 1024 * 1024
} = {}) {
  if (!digestPattern.test(sourceDigest ?? '') ||
      typeof decoder !== 'string' || !decoder.trim() || decoder.length > 80 ||
      typeof decoderVersion !== 'string' || !decoderVersion.trim() || decoderVersion.length > 80 ||
      !Array.isArray(frames) || frames.length < 1 ||
      !Number.isInteger(maxFrames) || maxFrames < 1 || maxFrames > 2000 || frames.length > maxFrames ||
      !Number.isSafeInteger(maxTotalBytes) || maxTotalBytes < 1 || maxTotalBytes > 256 * 1024 * 1024) {
    throw new Error('VIDEO_FRAME_MANIFEST_INPUT_INVALID');
  }
  const clock = normalizeRuntimeClock(runtimeClock);
  let totalBytes = 0;
  let previousPts = -1;
  let previousTick = -1;
  const normalized = frames.map((frame, index) => {
    if (!isRecord(frame) || Object.keys(frame).some(key => !['frameIndex', 'ptsMs', 'data', 'runtimeSync'].includes(key)) ||
        frame.frameIndex !== index || !finite(frame.ptsMs) ||
        frame.ptsMs < 0 || frame.ptsMs <= previousPts ||
        !(frame.data instanceof Uint8Array || frame.data instanceof Uint8ClampedArray) ||
        frame.data.byteLength < 1) {
      throw new Error('VIDEO_FRAME_MANIFEST_FRAME_INVALID');
    }
    const byteLength = frame.data.byteLength;
    previousPts = frame.ptsMs;
    totalBytes += byteLength;
    if (!Number.isSafeInteger(totalBytes) || totalBytes > maxTotalBytes) {
      throw new Error('VIDEO_FRAME_MANIFEST_BYTE_BUDGET_EXCEEDED');
    }
    const frameSha256 = sha256(frame.data);
    const sync = frame.runtimeSync;
    if (sync != null) {
      if (!clock || !isRecord(sync) ||
          Object.keys(sync).some(key => !['runtimeTick', 'uncertaintyMs', 'method', 'clockDigest'].includes(key)) ||
          !Number.isSafeInteger(sync.runtimeTick) || sync.runtimeTick < 0 ||
          sync.runtimeTick < previousTick || !finite(sync.uncertaintyMs) || sync.uncertaintyMs < 0 ||
          typeof sync.method !== 'string' || !sync.method.trim() || sync.method.length > 80 ||
          !digestPattern.test(sync.clockDigest ?? '') ||
          (clock && sync.clockDigest !== clock.clockDigest)) {
        throw new Error('VIDEO_FRAME_MANIFEST_SYNC_INVALID');
      }
      previousTick = sync.runtimeTick;
    }
    return Object.freeze({
      frameIndex: index, ptsMs: frame.ptsMs, sha256: frameSha256,
      byteLength,
      runtimeTick: sync?.runtimeTick ?? null,
      runtimeSync: sync ? Object.freeze({
        method: sync.method, uncertaintyMs: sync.uncertaintyMs,
        clockDigest: sync.clockDigest
      }) : null
    });
  });
  const body = {
    schema: VIDEO_FRAME_MANIFEST_SCHEMA, sourceDigest, decoder, decoderVersion,
    frameCount: normalized.length, totalBytes, runtimeClock: clock,
    synchronization: normalized.every(frame => frame.runtimeTick != null) ? 'per_frame_synced' :
      normalized.some(frame => frame.runtimeTick != null) ? 'partially_synced' : 'unsynced',
    frames: normalized
  };
  return Object.freeze({ ...body, manifestSha256: sha256(canonical(body)) });
}

/** Check manifest structure and self-integrity. This is not a signature check. */
export function verifyVideoFrameManifest(manifest) {
  if (!isRecord(manifest) || manifest.schema !== VIDEO_FRAME_MANIFEST_SCHEMA ||
      !digestPattern.test(manifest.sourceDigest ?? '') ||
      typeof manifest.decoder !== 'string' || !manifest.decoder.trim() ||
      typeof manifest.decoderVersion !== 'string' || !manifest.decoderVersion.trim() ||
      !Array.isArray(manifest.frames) || manifest.frames.length < 1 || manifest.frames.length > 2000 ||
      manifest.frameCount !== manifest.frames.length ||
      !Number.isSafeInteger(manifest.totalBytes) || manifest.totalBytes < 1 ||
      !digestPattern.test(manifest.manifestSha256 ?? '')) return false;
  let bytes = 0, previousPts = -1, previousTick = -1;
  let synced = 0;
  for (let index = 0; index < manifest.frames.length; index++) {
    const frame = manifest.frames[index];
    if (!isRecord(frame) || frame.frameIndex !== index || !finite(frame.ptsMs) ||
        frame.ptsMs < 0 || frame.ptsMs <= previousPts ||
        !digestPattern.test(frame.sha256 ?? '') ||
        !Number.isSafeInteger(frame.byteLength) || frame.byteLength < 1 ||
        (frame.runtimeTick != null && (!Number.isSafeInteger(frame.runtimeTick) ||
          frame.runtimeTick < 0 || frame.runtimeTick < previousTick))) return false;
    previousPts = frame.ptsMs;
    bytes += frame.byteLength;
    if (!Number.isSafeInteger(bytes)) return false;
    if (frame.runtimeTick != null) {
      synced++;
      previousTick = frame.runtimeTick;
      if (!isRecord(frame.runtimeSync) || frame.runtimeSync.runtimeTick !== frame.runtimeTick ||
          !finite(frame.runtimeSync.uncertaintyMs) || frame.runtimeSync.uncertaintyMs < 0 ||
          typeof frame.runtimeSync.method !== 'string' || !frame.runtimeSync.method.trim() ||
          !digestPattern.test(frame.runtimeSync.clockDigest ?? '')) return false;
    } else if (frame.runtimeSync != null) return false;
  }
  if (synced > 0 && manifest.runtimeClock == null) return false;
  const expectedSync = synced === manifest.frames.length ? 'per_frame_synced' :
    synced > 0 ? 'partially_synced' : 'unsynced';
  if (bytes !== manifest.totalBytes || expectedSync !== manifest.synchronization) return false;
  if (manifest.runtimeClock != null) {
    try { normalizeRuntimeClock(manifest.runtimeClock); } catch { return false; }
    if (manifest.frames.some(frame => frame.runtimeSync &&
        frame.runtimeSync.clockDigest !== manifest.runtimeClock.clockDigest)) return false;
  }
  const { manifestSha256, ...body } = manifest;
  return sha256(canonical(body)) === manifestSha256;
}
