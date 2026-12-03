import { createHash } from 'node:crypto';

export const VIDEO_EVIDENCE_SCHEMA = 'nyaninja/video-evidence/v1';
const sha256 = value => createHash('sha256').update(value).digest('hex');
const finite = Number.isFinite;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort()
    .map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
}

function validateFrame(frame) {
  if (!frame || !Number.isInteger(frame.width) || !Number.isInteger(frame.height) ||
      frame.width < 1 || frame.height < 1 ||
      !(frame.data instanceof Uint8Array || frame.data instanceof Uint8ClampedArray) ||
      frame.data.length !== frame.width * frame.height * 4 ||
      !finite(frame.timestampMs) || frame.timestampMs < 0) {
    throw new Error('VIDEO_FRAME_INVALID');
  }
}

/**
 * Produces a bounded decoder seek plan. This module deliberately does not decode media:
 * a trusted FFmpeg/browser adapter performs seeks and returns timestamped RGBA frames.
 */
export function createVideoSamplingPlan({
  durationMs, intervalMs = 500, maxFrames = 240, eventTimesMs = [], contextBeforeMs = 200,
  contextAfterMs = 300
} = {}) {
  if (!finite(durationMs) || durationMs <= 0 || !finite(intervalMs) || intervalMs <= 0 ||
      !Number.isInteger(maxFrames) || maxFrames < 2 || maxFrames > 2000 ||
      !Array.isArray(eventTimesMs) || !finite(contextBeforeMs) || contextBeforeMs < 0 ||
      !finite(contextAfterMs) || contextAfterMs < 0 ||
      eventTimesMs.some(value => !finite(value) || value < 0 || value > durationMs)) {
    throw new Error('VIDEO_PLAN_INPUT_INVALID');
  }
  const requested = new Map();
  const add = (timeMs, reason) => {
    const time = Math.round(clamp(timeMs, 0, durationMs));
    const prior = requested.get(time) ?? [];
    if (!prior.includes(reason)) prior.push(reason);
    requested.set(time, prior);
  };
  add(0, 'first_frame');
  add(durationMs, 'last_frame');
  for (let time = intervalMs; time < durationMs; time += intervalMs) add(time, 'uniform_sample');
  for (const eventTime of eventTimesMs) {
    add(eventTime, 'event');
    add(eventTime - contextBeforeMs, 'event_context_before');
    add(eventTime + contextAfterMs, 'event_context_after');
  }
  const all = [...requested.entries()].sort((a, b) => a[0] - b[0])
    .map(([timestampMs, reasons]) => ({ timestampMs, reasons: reasons.sort() }));
  if (all.length <= maxFrames) {
    return Object.freeze({ schema: VIDEO_EVIDENCE_SCHEMA, durationMs, intervalMs, maxFrames,
      requestedFrames: all, omittedFrames: 0, selection: 'complete' });
  }
  // Preserve event frames first, then endpoints; fill remaining capacity evenly from the
  // non-event pool. No silent overflow and no random sampling.
  const mandatory = all.filter(item => item.reasons.includes('event') ||
    item.reasons.includes('first_frame') || item.reasons.includes('last_frame'));
  if (mandatory.length > maxFrames) throw new Error('VIDEO_EVENT_BUDGET_EXCEEDED');
  const pool = all.filter(item => !mandatory.includes(item));
  const slots = maxFrames - mandatory.length;
  const selected = [...mandatory];
  if (slots > 0 && pool.length) {
    for (let i = 0; i < slots; i++) {
      const index = Math.min(pool.length - 1, Math.floor((i + 0.5) * pool.length / slots));
      selected.push(pool[index]);
    }
  }
  const unique = [...new Map(selected.map(item => [item.timestampMs, item])).values()]
    .sort((a, b) => a.timestampMs - b.timestampMs);
  return Object.freeze({ schema: VIDEO_EVIDENCE_SCHEMA, durationMs, intervalMs, maxFrames,
    requestedFrames: unique, omittedFrames: all.length - unique.length, selection: 'bounded_stratified' });
}

function toGray(frame, gridWidth, gridHeight) {
  const values = new Float32Array(gridWidth * gridHeight);
  for (let gy = 0; gy < gridHeight; gy++) {
    const y = Math.min(frame.height - 1, Math.floor((gy + 0.5) * frame.height / gridHeight));
    for (let gx = 0; gx < gridWidth; gx++) {
      const x = Math.min(frame.width - 1, Math.floor((gx + 0.5) * frame.width / gridWidth));
      const i = (y * frame.width + x) * 4;
      values[gy * gridWidth + gx] = (0.2126 * frame.data[i] + 0.7152 * frame.data[i + 1] +
        0.0722 * frame.data[i + 2]) / 255;
    }
  }
  return values;
}

function motionBetween(previous, current, width, height, searchRadius = 2) {
  let dxTotal = 0, dyTotal = 0, confidenceTotal = 0, blocks = 0;
  const patchRadius = 1, margin = searchRadius + patchRadius;
  for (let y = margin; y < height - margin; y += 3) {
    for (let x = margin; x < width - margin; x += 3) {
      let best = Infinity, second = Infinity, bestX = 0, bestY = 0;
      for (let dy = -searchRadius; dy <= searchRadius; dy++) {
        for (let dx = -searchRadius; dx <= searchRadius; dx++) {
          let error = 0;
          for (let py = -patchRadius; py <= patchRadius; py++) {
            for (let px = -patchRadius; px <= patchRadius; px++) {
              const a = previous[(y + py) * width + x + px];
              const b = current[(y + dy + py) * width + x + dx + px];
              error += (a - b) ** 2;
            }
          }
          if (error < best) { second = best; best = error; bestX = dx; bestY = dy; }
          else if (error < second) second = error;
        }
      }
      dxTotal += bestX; dyTotal += bestY;
      confidenceTotal += second === Infinity ? 0 : clamp((second - best) / (second + 1e-6), 0, 1);
      blocks++;
    }
  }
  return { meanDxGrid: blocks ? dxTotal / blocks : 0, meanDyGrid: blocks ? dyTotal / blocks : 0,
    confidence: blocks ? confidenceTotal / blocks : 0, blocks };
}

/**
 * Deterministic temporal diagnostics for decoded RGBA frames. Motion is coarse block matching,
 * not a learned optical-flow estimate. Findings are signals for review, never gameplay truth.
 */
export function analyzeVideoFrames({
  frames, maxAnalysisWidth = 64, maxAnalysisHeight = 48, sceneCutThreshold = 0.35,
  changedPixelThreshold = 0.6, maxTotalBytes = 256 * 1024 * 1024
} = {}) {
  if (!Array.isArray(frames) || frames.length < 2 || frames.length > 2000 ||
      !Number.isInteger(maxAnalysisWidth) || maxAnalysisWidth < 12 ||
      !Number.isInteger(maxAnalysisHeight) || maxAnalysisHeight < 12 ||
      !finite(sceneCutThreshold) || sceneCutThreshold <= 0 || sceneCutThreshold > 1 ||
      !finite(changedPixelThreshold) || changedPixelThreshold <= 0 || changedPixelThreshold > 1 ||
      !Number.isSafeInteger(maxTotalBytes) || maxTotalBytes < 4) {
    throw new Error('VIDEO_ANALYSIS_INPUT_INVALID');
  }
  frames.forEach(validateFrame);
  const totalBytes = frames.reduce((total, frame) => total + frame.data.byteLength, 0);
  if (totalBytes > maxTotalBytes) throw new Error('VIDEO_ANALYSIS_BYTE_BUDGET_EXCEEDED');
  const width = frames[0].width, height = frames[0].height;
  if (frames.some(frame => frame.width !== width || frame.height !== height)) throw new Error('VIDEO_FRAME_DIMENSIONS_MISMATCH');
  for (let i = 1; i < frames.length; i++) {
    if (frames[i].timestampMs <= frames[i - 1].timestampMs) throw new Error('VIDEO_FRAME_ORDER_INVALID');
  }
  const gridWidth = Math.max(12, Math.min(maxAnalysisWidth, width));
  const gridHeight = Math.max(12, Math.min(maxAnalysisHeight, height));
  const analyzed = frames.map((frame, index) => {
    const gray = toGray(frame, gridWidth, gridHeight);
    const digest = sha256(Buffer.from(frame.data));
    let meanLuminance = 0;
    for (const value of gray) meanLuminance += value;
    meanLuminance /= gray.length;
    return { index, timestampMs: frame.timestampMs, digest, gray, meanLuminance };
  });
  const transitions = [];
  for (let i = 1; i < analyzed.length; i++) {
    const before = analyzed[i - 1], after = analyzed[i];
    let absoluteDiff = 0, changed = 0;
    for (let p = 0; p < before.gray.length; p++) {
      const delta = Math.abs(after.gray[p] - before.gray[p]);
      absoluteDiff += delta;
      if (delta >= 0.08) changed++;
    }
    const meanAbsoluteDifference = absoluteDiff / before.gray.length;
    const changedFraction = changed / before.gray.length;
    const motion = motionBetween(before.gray, after.gray, gridWidth, gridHeight);
    transitions.push({
      fromIndex: before.index, toIndex: after.index,
      fromTimestampMs: before.timestampMs, toTimestampMs: after.timestampMs,
      deltaMs: after.timestampMs - before.timestampMs,
      meanAbsoluteDifference, changedFraction,
      meanLuminanceDelta: after.meanLuminance - before.meanLuminance,
      motion,
      sceneCutSuspected: meanAbsoluteDifference >= sceneCutThreshold && changedFraction >= changedPixelThreshold
    });
  }
  const sceneCuts = transitions.filter(item => item.sceneCutSuspected).map(item => ({
    timestampMs: item.toTimestampMs, fromIndex: item.fromIndex, toIndex: item.toIndex,
    meanAbsoluteDifference: item.meanAbsoluteDifference, changedFraction: item.changedFraction
  }));
  const body = {
    schema: VIDEO_EVIDENCE_SCHEMA,
    dimensions: { width, height },
    analysisGrid: { width: gridWidth, height: gridHeight },
    frameCount: analyzed.length,
    frames: analyzed.map(({ index, timestampMs, digest, meanLuminance }) =>
      ({ index, timestampMs, sha256: digest, meanLuminance })),
    transitions, sceneCuts,
    limitations: ['decoded_frames_only', 'coarse_block_matching_not_optical_flow',
      'scene_cut_is_heuristic', 'no_semantic_or_causal_claims']
  };
  return Object.freeze({ ...body, evidenceSha256: sha256(canonical(body)) });
}

/** Bind model-facing claims to source frame digests and keep observation distinct from inference. */
export function createVideoFinding({ code, severity = 'info', observation, interpretation = null,
  frameIndices, analysis } = {}) {
  if (!analysis || analysis.schema !== VIDEO_EVIDENCE_SCHEMA || !Array.isArray(frameIndices) ||
      !frameIndices.length || frameIndices.some(index => !Number.isInteger(index) || index < 0 || index >= analysis.frames.length) ||
      typeof code !== 'string' || !code.trim() || typeof observation !== 'string' || !observation.trim() ||
      !['info', 'warning', 'error', 'critical'].includes(severity) ||
      (interpretation != null && typeof interpretation !== 'string')) {
    throw new Error('VIDEO_FINDING_INPUT_INVALID');
  }
  return Object.freeze({
    schema: VIDEO_EVIDENCE_SCHEMA, code, severity, observation,
    interpretation, epistemicStatus: interpretation ? 'model_hypothesis' : 'observation_only',
    evidence: frameIndices.map(index => ({ index, timestampMs: analysis.frames[index].timestampMs,
      sha256: analysis.frames[index].sha256 })),
    analysisDigest: analysis.evidenceSha256
  });
}


/** Append a completed analysis to the existing authoritative Evidence Ledger. */
export async function appendVideoAnalysisEvidence({
  ledger, runId, projectId, mediaDigest, environmentDigest = null, analysis
} = {}) {
  const validDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  if (!ledger || typeof ledger.append !== 'function' ||
      typeof runId !== 'string' || !runId.trim() ||
      typeof projectId !== 'string' || !projectId.trim() ||
      !validDigest(mediaDigest) ||
      (environmentDigest != null && !validDigest(environmentDigest)) ||
      !analysis || analysis.schema !== VIDEO_EVIDENCE_SCHEMA ||
      !validDigest(analysis.evidenceSha256) || !Array.isArray(analysis.frames)) {
    throw new Error('VIDEO_EVIDENCE_LEDGER_INPUT_INVALID');
  }
  const references = [{
    kind: 'video-analysis',
    id: analysis.evidenceSha256,
    digest: analysis.evidenceSha256
  }];
  for (const cut of (analysis.sceneCuts ?? []).slice(0, 39)) {
    const frame = analysis.frames[cut.toIndex];
    if (frame) references.push({
      kind: 'video-scene-cut-frame',
      id: String(frame.index),
      digest: frame.sha256
    });
  }
  return ledger.append({
    runId, projectId, kind: 'observation', status: 'passed',
    subjectType: 'video_analysis', subjectId: analysis.evidenceSha256,
    artifactDigest: mediaDigest, environmentDigest, references
  });
}
