/**
 * Anatomy-aware animation measurements. Clip existence is not motion quality.
 */
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function measureAnimationObservation({
  motion = null,
  samples = [],
  contacts = [],
  clipPresent = false
} = {}) {
  if (!clipPresent && !(Array.isArray(samples) && samples.length) && motion?.status !== 'measured') {
    return Object.freeze({
      schema: 'nyaninja/creative-animation-observation/v1',
      status: 'not_run',
      reason: clipPresent ? 'MOTION_SAMPLES_MISSING' : 'ANIMATION_CLIP_MISSING',
      animationQuality: 'not_run',
      clipExists: clipPresent === true
    });
  }
  const frames = Array.isArray(samples) ? samples : [];
  let maxStep = 0;
  let frozen = frames.length > 1;
  for (let i = 1; i < frames.length; i++) {
    const prev = frames[i - 1]?.bones ?? [];
    const next = frames[i]?.bones ?? [];
    for (let b = 0; b < Math.min(prev.length, next.length); b++) {
      const a = prev[b]?.head;
      const c = next[b]?.head;
      if (!Array.isArray(a) || !Array.isArray(c)) continue;
      const step = Math.hypot(c[0] - a[0], c[1] - a[1], c[2] - a[2]);
      if (step > 1e-5) frozen = false;
      if (step > maxStep) maxStep = step;
    }
  }
  const sliding = (Array.isArray(contacts) ? contacts : []).filter(item => item?.sliding === true);
  const peaks = Array.isArray(motion?.refinement) ? motion.refinement : [];
  return Object.freeze({
    schema: 'nyaninja/creative-animation-observation/v1',
    status: 'measured',
    clipExists: clipPresent === true || motion?.status === 'measured',
    sampleCount: frames.length,
    frozenMotion: frozen && frames.length > 1,
    peakBoneStep: Number(maxStep.toFixed(5)),
    groundContacts: (Array.isArray(contacts) ? contacts : []).length,
    footSliding: sliding.length,
    adaptivePeaks: peaks.slice(0, 8),
    interpenetration: isRecord(motion) ? (motion.interpenetration ?? 'not_run') : 'not_run',
    physics: 'not_run',
    animationQuality: 'not_run',
    reason: frozen && frames.length > 1 ? 'FROZEN_MOTION' : null
  });
}

export function selectAdaptiveMotionFrames({ frameStart = 1, frameEnd = 24, suspicious = [] } = {}) {
  const start = Number.isInteger(frameStart) ? frameStart : 1;
  const end = Number.isInteger(frameEnd) ? Math.max(start, frameEnd) : start;
  const base = [];
  const span = Math.max(1, end - start);
  const step = Math.max(1, Math.round(span / 6));
  for (let frame = start; frame <= end; frame += step) base.push(frame);
  if (base.at(-1) !== end) base.push(end);
  for (const frame of Array.isArray(suspicious) ? suspicious : []) {
    if (!Number.isInteger(frame)) continue;
    for (const extra of [frame - 1, frame, frame + 1]) {
      if (extra >= start && extra <= end) base.push(extra);
    }
  }
  return Object.freeze([...new Set(base)].sort((a, b) => a - b).slice(0, 24));
}
