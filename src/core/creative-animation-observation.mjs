/**
 * Anatomy-aware animation measurements. Clip existence is not motion quality.
 * Support evidence comes from explicit probes on an evaluated mesh.
 */
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function boneMap(sample) {
  const map = new Map();
  for (const bone of Array.isArray(sample?.bones) ? sample.bones : []) {
    if (typeof bone?.name === 'string' && Array.isArray(bone.head)) map.set(bone.name, bone);
  }
  return map;
}

function dist(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return 0;
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

export function measureAnimationObservation({
  motion = null,
  samples = [],
  contacts = [],
  sampled = null,
  clipPresent = false,
  sceneDigest = null
} = {}) {
  if (!(Array.isArray(samples) && samples.length) && motion?.status !== 'measured') {
    return Object.freeze({
      schema: 'nyaninja/creative-animation-observation/v1',
      status: 'not_run',
      reason: clipPresent ? 'MOTION_SAMPLES_MISSING' : 'ANIMATION_CLIP_MISSING',
      animationQuality: 'not_run',
      clipExists: clipPresent === true,
      sceneDigest: typeof sceneDigest === 'string' ? sceneDigest : null
    });
  }
  const frames = Array.isArray(samples) ? samples : [];
  let maxStep = 0;
  let frozen = frames.length > 1;
  let maxAccel = null;
  const fps = Number.isFinite(sampled?.fps) && sampled.fps > 0 ? sampled.fps : null;
  let maxLengthDelta = 0;
  let maxRootStep = 0;
  const lengths = new Map();
  for (let i = 1; i < frames.length; i++) {
    const prev = boneMap(frames[i - 1]);
    const next = boneMap(frames[i]);
    const earlier = boneMap(frames[i - 2]);
    const dt = (frames[i].frame - frames[i - 1].frame) / (fps ?? 1);
    const priorDt = (frames[i - 1].frame - frames[i - 2]?.frame) / (fps ?? 1);
    for (const [name, bone] of next) {
      const prior = prev.get(name);
      if (!prior) continue;
      const step = Math.max(dist(prior.head, bone.head), dist(prior.tail, bone.tail));
      if (step > 1e-5) frozen = false;
      if (step > maxStep) maxStep = step;
      if (fps && priorDt > 0 && dt > 0) {
        for (const end of ['head', 'tail']) {
          const a = earlier.get(name)?.[end], b = prior[end], c = bone[end];
          if (![a, b, c].every(p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite))) continue;
          const delta = c.map((x, axis) => (x - b[axis]) / dt - (b[axis] - a[axis]) / priorDt);
          maxAccel = Math.max(maxAccel ?? 0, 2 * Math.hypot(...delta) / (dt + priorDt));
        }
      }
      if (Array.isArray(bone.tail) && Array.isArray(prior.tail)) {
        const length = dist(bone.head, bone.tail);
        const priorLength = lengths.get(name) ?? dist(prior.head, prior.tail);
        maxLengthDelta = Math.max(maxLengthDelta, Math.abs(length - priorLength));
        lengths.set(name, length);
      }
    }
    const prevRoot = frames[i - 1]?.root;
    const nextRoot = frames[i]?.root;
    if (Array.isArray(prevRoot) && Array.isArray(nextRoot)) {
      maxRootStep = Math.max(maxRootStep, dist(prevRoot, nextRoot));
    }
  }
  const probes = sampled?.contactStatus === 'measured' && Array.isArray(contacts) ? contacts : [];
  const contactFrames = probes.filter(item => item?.contact === true);
  const sliding = contactFrames.filter(item => item.sliding === true);
  const peaks = Array.isArray(motion?.refinement) ? motion.refinement : [];
  const first = frames[0];
  const last = frames.at(-1);
  const loopDelta = first && last ? (() => {
    const start = boneMap(first);
    const end = boneMap(last);
    let peak = 0;
    for (const [name, bone] of end) {
      const origin = start.get(name);
      if (origin) peak = Math.max(peak, dist(origin.head, bone.head), dist(origin.tail, bone.tail));
    }
    return Number(peak.toFixed(5));
  })() : null;
  // Match simultaneous support points by frame. This is a joint centroid, not a mass estimate.
  let balanceOffset = null;
  const centroid = (points, axis) => points.reduce((sum, p) => sum + p[axis], 0) / points.length;
  for (const sample of frames) {
    const heads = [...boneMap(sample).values()].map(bone => bone.head);
    const supports = contactFrames.filter(c => c.frame === sample.frame && Array.isArray(c.point)).map(c => c.point);
    if (!heads.length || !supports.length) continue;
    const delta = [0, 1].map(axis => centroid(heads, axis) - centroid(supports, axis));
    balanceOffset = Math.max(balanceOffset ?? 0, Math.hypot(...delta));
  }
  const deformation = frames.some(sample => isRecord(sample?.meshBounds))
    ? frames.slice(1).reduce((peak, sample, index) => {
      const prev = frames[index]?.meshBounds;
      const next = sample.meshBounds;
      if (!isRecord(prev) || !isRecord(next)) return peak;
      return Math.max(peak, Math.abs((next.height ?? 0) - (prev.height ?? 0)));
    }, 0)
    : null;
  return Object.freeze({
    schema: 'nyaninja/creative-animation-observation/v1',
    status: 'measured',
    assumedHumanoid: false,
    clipExists: clipPresent === true || motion?.status === 'measured',
    sampleCount: frames.length,
    frozenMotion: frozen && frames.length > 1,
    peakBoneStep: Number(maxStep.toFixed(5)),
    peakAcceleration: maxAccel == null ? 'not_run' : Number(maxAccel.toFixed(5)),
    fps,
    jointContinuityDelta: Number(maxLengthDelta.toFixed(5)),
    rootMotion: Number(maxRootStep.toFixed(5)),
    loopContinuityDelta: loopDelta,
    meshDeformation: deformation == null ? 'not_run' : Number(deformation.toFixed(5)),
    coverage: sampled?.coverage ?? null,
    contactStatus: probes.length ? 'measured' : 'not_run',
    contactReason: sampled?.contactReason ?? null,
    groundObject: sampled?.groundObject ?? null,
    balanceOffset: balanceOffset == null ? 'not_run' : Number(balanceOffset.toFixed(5)),
    groundContacts: probes.length ? contactFrames.length : 'not_run',
    slidingComparisons: contactFrames.filter(c => typeof c.sliding === 'boolean').length,
    footSliding: contactFrames.some(c => typeof c.sliding === 'boolean') ? sliding.length : 'not_run',
    contactBones: Object.freeze([...new Set(contactFrames.map(item => item.bone).filter(Boolean))].slice(0, 8)),
    adaptivePeaks: peaks.slice(0, 8),
    interpenetration: isRecord(motion) ? (motion.interpenetration ?? 'not_run') : 'not_run',
    transitions: frames.length > 2 ? 'sampled' : 'not_run',
    physics: 'not_run',
    physicalValidity: 'not_run',
    animationQuality: 'not_run',
    sceneDigest: typeof sceneDigest === 'string' ? sceneDigest : (sampled?.sceneDigest ?? null),
    reason: frozen && frames.length > 1 ? 'FROZEN_MOTION' : null
  });
}

export function animationObservationCurrent(observation, sceneDigest) {
  return Boolean(observation && typeof sceneDigest === 'string' && observation.sceneDigest === sceneDigest);
}

export function selectAdaptiveMotionFrames({ frameStart = 1, frameEnd = 24, suspicious = [] } = {}) {
  const start = Number.isInteger(frameStart) ? frameStart : 1;
  const end = Number.isInteger(frameEnd) ? Math.max(start, frameEnd) : start;
  const frames = new Set([start, end]);
  const span = end - start;
  if (!Number.isSafeInteger(span) || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
    throw new RangeError('INVALID_MOTION_RANGE');
  }
  if (span < 24) return Object.freeze(Array.from({ length: span + 1 }, (_, i) => start + i));
  for (let i = 1; i < 6; i++) frames.add(start + Math.round(span * i / 6));
  const events = [...new Set(Array.isArray(suspicious) ? suspicious : [])]
    .filter(f => Number.isSafeInteger(f) && f >= start && f <= end).sort((a, b) => a - b);
  function spread(items) {
    const pending = items.filter(f => !frames.has(f));
    const count = Math.min(24 - frames.size, pending.length);
    for (let i = 0; i < count; i++) {
      frames.add(pending[Math.round(i * (pending.length - 1) / Math.max(1, count - 1))]);
    }
  }
  spread(events);
  spread([...new Set(events.flatMap(f => [f - 1, f + 1]))].filter(f => f >= start && f <= end).sort((a, b) => a - b));
  return Object.freeze([...frames].sort((a, b) => a - b));
}
