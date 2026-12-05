import { verifyVideoAnalysis } from './video-analysis.mjs';

const finite = Number.isFinite;
const digestPattern = /^[a-f0-9]{64}$/;

/**
 * Deterministic second-stage burst selection. This emits a decoder request plan
 * only; the adapter must return actual PTS values and a fresh frame manifest.
 */
export function createVideoBurstPlan({
  analysis, windowBeforeMs = 250, windowAfterMs = 350,
  maxBurstFrames = 24, framesPerSecond = 10,
  motionThreshold = 0.18, frozenThreshold = 0.001,
  blackLuminanceThreshold = 0.015
} = {}) {
  if (!verifyVideoAnalysis(analysis) || !Array.isArray(analysis.frames) ||
      !Array.isArray(analysis.transitions) || analysis.frames.length < 2 ||
      analysis.transitions.length !== analysis.frames.length - 1 ||
      !finite(windowBeforeMs) || windowBeforeMs < 0 ||
      !finite(windowAfterMs) || windowAfterMs < 0 ||
      !Number.isInteger(maxBurstFrames) || maxBurstFrames < 2 || maxBurstFrames > 240 ||
      !finite(framesPerSecond) || framesPerSecond <= 0 || framesPerSecond > 60 ||
      !finite(motionThreshold) || motionThreshold < 0 ||
      !finite(frozenThreshold) || frozenThreshold < 0 || frozenThreshold > 1 ||
      !finite(blackLuminanceThreshold) || blackLuminanceThreshold < 0 || blackLuminanceThreshold > 1) {
    throw new Error('VIDEO_BURST_PLAN_INPUT_INVALID');
  }

  const frames = analysis.frames;
  const durationEndMs = frames.at(-1).timestampMs;
  if (frames.some((frame, index) => !finite(frame.timestampMs) || frame.timestampMs < 0 ||
      (index > 0 && frame.timestampMs <= frames[index - 1].timestampMs) ||
      !digestPattern.test(frame.sha256 ?? '') || !finite(frame.meanLuminance) ||
      frame.meanLuminance < 0 || frame.meanLuminance > 1)) {
    throw new Error('VIDEO_BURST_ANALYSIS_FRAMES_INVALID');
  }

  const candidates = [];
  for (let index = 0; index < analysis.transitions.length; index++) {
    const transition = analysis.transitions[index];
    const expectedFrom = frames[index].timestampMs;
    const expectedTo = frames[index + 1].timestampMs;
    const dx = transition?.motion?.meanDxGrid;
    const dy = transition?.motion?.meanDyGrid;
    if (!transition || transition.fromTimestampMs !== expectedFrom ||
        transition.toTimestampMs !== expectedTo || !finite(transition.changedFraction) ||
        transition.changedFraction < 0 || transition.changedFraction > 1 ||
        !finite(dx) || !finite(dy)) {
      throw new Error('VIDEO_BURST_ANALYSIS_TRANSITION_INVALID');
    }
    const magnitude = Math.hypot(dx, dy);
    if (magnitude >= motionThreshold) candidates.push({
      timestampMs: expectedTo, frameIndex: index + 1, reason: 'motion_peak', score: magnitude
    });
    if (transition.changedFraction <= frozenThreshold) candidates.push({
      timestampMs: expectedTo, frameIndex: index + 1,
      reason: 'low_change_interval', score: 1 - transition.changedFraction
    });
  }
  for (let index = 0; index < frames.length; index++) {
    const frame = frames[index];
    if (frame.meanLuminance <= blackLuminanceThreshold) candidates.push({
      timestampMs: frame.timestampMs, frameIndex: index,
      reason: 'near_black_frame', score: 1 - frame.meanLuminance
    });
  }

  candidates.sort((a, b) => b.score - a.score ||
    a.timestampMs - b.timestampMs || a.reason.localeCompare(b.reason));
  const unique = [];
  const seen = new Set();
  for (const candidate of candidates) {
    const key = candidate.timestampMs + ':' + candidate.reason;
    if (!seen.has(key)) { unique.push(candidate); seen.add(key); }
  }
  const selected = unique.slice(0, maxBurstFrames);
  const windows = selected.map(candidate => ({
    startMs: Math.max(0, candidate.timestampMs - windowBeforeMs),
    endMs: Math.min(durationEndMs, candidate.timestampMs + windowAfterMs),
    triggerMs: candidate.timestampMs,
    triggerFrameIndex: candidate.frameIndex,
    triggerFrameSha256: frames[candidate.frameIndex].sha256,
    reason: candidate.reason,
    requestedFps: framesPerSecond,
    priority: candidate.score
  })).sort((a, b) => a.startMs - b.startMs || a.triggerMs - b.triggerMs);

  return Object.freeze({
    schema: 'nyaninja/video-burst-plan/v1',
    sourceAnalysisDigest: analysis.evidenceSha256,
    windows: Object.freeze(windows.map(window => Object.freeze(window))),
    candidateCount: unique.length,
    omittedCandidates: Math.max(0, unique.length - windows.length),
    selection: 'deterministic_ranked_anomaly_windows'
  });
}
