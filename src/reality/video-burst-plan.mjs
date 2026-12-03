/**
 * Deterministic second-stage burst selection. This is a request plan only; a decoder
 * adapter must return actual PTS values and a fresh frame manifest for extracted frames.
 */
export function createVideoBurstPlan({
  analysis, windowBeforeMs = 250, windowAfterMs = 350,
  maxBurstFrames = 24, framesPerSecond = 10,
  motionThreshold = 0.18, frozenThreshold = 0.001,
  blackLuminanceThreshold = 0.015
} = {}) {
  if (!analysis || !Array.isArray(analysis.frames) || !Array.isArray(analysis.transitions) ||
      analysis.frames.length < 2 || !Number.isFinite(windowBeforeMs) || windowBeforeMs < 0 ||
      !Number.isFinite(windowAfterMs) || windowAfterMs < 0 ||
      !Number.isInteger(maxBurstFrames) || maxBurstFrames < 2 || maxBurstFrames > 240 ||
      !Number.isFinite(framesPerSecond) || framesPerSecond <= 0 || framesPerSecond > 60 ||
      !Number.isFinite(motionThreshold) || motionThreshold < 0 ||
      !Number.isFinite(frozenThreshold) || frozenThreshold < 0 ||
      !Number.isFinite(blackLuminanceThreshold) || blackLuminanceThreshold < 0) {
    throw new Error('VIDEO_BURST_PLAN_INPUT_INVALID');
  }
  const candidates = [];
  for (const transition of analysis.transitions) {
    const magnitude = Math.hypot(transition.motion?.meanDxGrid ?? 0, transition.motion?.meanDyGrid ?? 0);
    if (magnitude >= motionThreshold) candidates.push({
      timestampMs: transition.toTimestampMs, reason: 'motion_peak', score: magnitude
    });
    if (transition.changedFraction <= frozenThreshold) candidates.push({
      timestampMs: transition.toTimestampMs, reason: 'low_change_interval',
      score: 1 - transition.changedFraction
    });
  }
  for (const frame of analysis.frames) {
    if (frame.meanLuminance <= blackLuminanceThreshold) candidates.push({
      timestampMs: frame.timestampMs, reason: 'near_black_frame',
      score: 1 - frame.meanLuminance
    });
  }
  candidates.sort((a, b) => b.score - a.score || a.timestampMs - b.timestampMs || a.reason.localeCompare(b.reason));
  const selected = [];
  const seen = new Set();
  for (const candidate of candidates) {
    const key = candidate.timestampMs + ':' + candidate.reason;
    if (!seen.has(key)) { selected.push(candidate); seen.add(key); }
  }
  const windows = selected.slice(0, maxBurstFrames).map(candidate => ({
    startMs: Math.max(0, candidate.timestampMs - windowBeforeMs),
    endMs: candidate.timestampMs + windowAfterMs,
    triggerMs: candidate.timestampMs, reason: candidate.reason,
    requestedFps: framesPerSecond, priority: candidate.score
  })).sort((a, b) => a.startMs - b.startMs || a.triggerMs - b.triggerMs);
  return Object.freeze({
    schema: 'nyaninja/video-burst-plan/v1',
    sourceAnalysisDigest: analysis.evidenceSha256 ?? null,
    windows: Object.freeze(windows.map(window => Object.freeze(window))),
    omittedCandidates: Math.max(0, selected.length - windows.length),
    selection: 'deterministic_ranked_anomaly_windows'
  });
}
