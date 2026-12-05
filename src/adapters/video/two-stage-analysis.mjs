import {
  analyzeVideoFrames, appendVideoAnalysisEvidence
} from '../../reality/video-analysis.mjs';
import { createVideoBurstPlan } from '../../reality/video-burst-plan.mjs';
import {
  assertVideoAdapterCapabilities, verifyVideoFrameManifest
} from '../../reality/video-frame-manifest.mjs';

const MAX_BURST_WINDOWS = 12;
const MAX_BURST_FRAMES = 240;
const MAX_FRAME_BYTES = 256 * 1024 * 1024;

function analysisFrames(decoded) {
  if (!decoded || !Array.isArray(decoded.frames) || !verifyVideoFrameManifest(decoded.manifest) ||
      decoded.frames.length !== decoded.manifest.frameCount ||
      decoded.manifest.sourceDigest == null) {
    throw new Error('VIDEO_PIPELINE_DECODE_RESULT_INVALID');
  }
  return decoded.frames.map((frame, index) => {
    const manifestFrame = decoded.manifest.frames[index];
    if (!frame || frame.frameIndex !== index || frame.ptsMs !== manifestFrame.ptsMs ||
        frame.sha256 !== manifestFrame.sha256 || frame.data?.byteLength !== manifestFrame.byteLength ||
        frame.width !== decoded.frames[0].width || frame.height !== decoded.frames[0].height) {
      throw new Error('VIDEO_PIPELINE_FRAME_MANIFEST_MISMATCH');
    }
    return {
      width: frame.width, height: frame.height,
      timestampMs: frame.ptsMs, data: frame.data
    };
  });
}

/**
 * Host-side two-stage pipeline:
 * 1) sparse overview decode -> deterministic analysis -> anomaly windows;
 * 2) bounded high-rate burst decodes -> per-window deterministic analysis.
 *
 * The adapter is injected, so this module does not bind the core to FFmpeg.
 */
export async function runTwoStageVideoAnalysis({
  decoder, sourcePath, sourceDigest,
  overview = {}, burst = {}, analysisOptions = {},
  ledger = null, runId = null, projectId = null, environmentDigest = null
} = {}) {
  if (!decoder || typeof decoder.decode !== 'function' ||
      typeof sourcePath !== 'string' || !sourcePath.trim() ||
      typeof sourceDigest !== 'string' || !/^[a-f0-9]{64}$/.test(sourceDigest)) {
    throw new Error('VIDEO_PIPELINE_INPUT_INVALID');
  }

  const overviewOptions = {
    fps: 2, maxFrames: 120, width: 640, height: 360,
    durationMs: 120_000, timeoutMs: 30_000, ...overview
  };
  if (!Number.isInteger(overviewOptions.maxFrames) || overviewOptions.maxFrames < 2 ||
      overviewOptions.maxFrames > 2000 ||
      !Number.isInteger(overviewOptions.width) || !Number.isInteger(overviewOptions.height)) {
    throw new Error('VIDEO_PIPELINE_OVERVIEW_BUDGET_INVALID');
  }

  const overviewDecoded = await decoder.decode({
    sourcePath, sourceDigest, ...overviewOptions
  });
  const overviewFrames = analysisFrames(overviewDecoded);
  if (overviewDecoded.manifest.sourceDigest !== sourceDigest) {
    throw new Error('VIDEO_PIPELINE_SOURCE_DIGEST_MISMATCH');
  }
  assertVideoAdapterCapabilities(overviewDecoded.capabilities, {
    requestedFps: overviewOptions.fps
  });
  const overviewAnalysis = analyzeVideoFrames({
    frames: overviewFrames, ...analysisOptions
  });

  const burstOptions = {
    framesPerSecond: 10, maxBurstWindows: 8,
    maxFramesPerWindow: 16, windowBeforeMs: 250, windowAfterMs: 350,
    ...burst
  };
  if (!Number.isInteger(burstOptions.maxBurstWindows) || burstOptions.maxBurstWindows < 2 ||
      burstOptions.maxBurstWindows > MAX_BURST_WINDOWS ||
      !Number.isInteger(burstOptions.maxFramesPerWindow) || burstOptions.maxFramesPerWindow < 2 ||
      burstOptions.maxFramesPerWindow > MAX_BURST_FRAMES ||
      !Number.isFinite(burstOptions.framesPerSecond) || burstOptions.framesPerSecond <= 0 ||
      burstOptions.framesPerSecond > 12) {
    throw new Error('VIDEO_PIPELINE_BURST_BUDGET_INVALID');
  }

  const burstPlan = createVideoBurstPlan({
    analysis: overviewAnalysis,
    framesPerSecond: burstOptions.framesPerSecond,
    maxBurstFrames: burstOptions.maxBurstWindows,
    windowBeforeMs: burstOptions.windowBeforeMs,
    windowAfterMs: burstOptions.windowAfterMs
  });

  const bursts = [];
  for (const window of burstPlan.windows) {
    const durationMs = Math.max(1, window.endMs - window.startMs);
    const estimatedFrames = Math.ceil(durationMs * burstOptions.framesPerSecond / 1000) + 2;
    const maxFrames = Math.min(burstOptions.maxFramesPerWindow, estimatedFrames);
    const frameBytes = overviewOptions.width * overviewOptions.height * 4;
    const maxOutputBytes = frameBytes * maxFrames;
    if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes > MAX_FRAME_BYTES) {
      throw new Error('VIDEO_PIPELINE_BURST_BYTES_EXCEEDED');
    }
    const decoded = await decoder.decode({
      sourcePath, sourceDigest,
      fps: burstOptions.framesPerSecond,
      maxFrames,
      width: overviewOptions.width,
      height: overviewOptions.height,
      startMs: window.startMs,
      durationMs,
      timeoutMs: overviewOptions.timeoutMs,
      maxOutputBytes
    });
    if (decoded.manifest.sourceDigest !== sourceDigest) {
      throw new Error('VIDEO_PIPELINE_SOURCE_DIGEST_MISMATCH');
    }
    assertVideoAdapterCapabilities(decoded.capabilities, {
      requestedFps: burstOptions.framesPerSecond
    });
    const frames = analysisFrames(decoded);
    const analysis = frames.length >= 2 ? analyzeVideoFrames({ frames, ...analysisOptions }) : null;
    bursts.push(Object.freeze({
      window, manifest: decoded.manifest, analysis,
      status: analysis ? 'analyzed' : 'insufficient_temporal_frames'
    }));
  }

  const ledgerEntries = [];
  if (ledger) {
    const overviewEntry = await appendVideoAnalysisEvidence({
      ledger, runId, projectId, mediaDigest: sourceDigest,
      environmentDigest, analysis: overviewAnalysis,
      frameManifestDigests: [overviewDecoded.manifest.manifestSha256]
    });
    ledgerEntries.push(overviewEntry);
    for (const item of bursts) {
      if (!item.analysis) continue;
      const entry = await appendVideoAnalysisEvidence({
        ledger, runId, projectId, mediaDigest: sourceDigest,
        environmentDigest, analysis: item.analysis,
        frameManifestDigests: [item.manifest.manifestSha256]
      });
      ledgerEntries.push(entry);
    }
  }

  return Object.freeze({
    schema: 'nyaninja/two-stage-video-analysis/v1',
    status: 'decoded_and_analyzed',
    sourceDigest,
    overview: Object.freeze({
      manifest: overviewDecoded.manifest,
      analysis: overviewAnalysis
    }),
    burstPlan,
    bursts: Object.freeze(bursts),
    ledgerEntries: Object.freeze(ledgerEntries),
    execution: Object.freeze({
      overviewFrames: overviewDecoded.frames.length,
      burstCount: bursts.length,
      burstFrames: bursts.reduce((sum, item) => sum + item.manifest.frameCount, 0),
      modelCalls: 0,
      sourceDecodePasses: 1 + bursts.length
    })
  });
}
