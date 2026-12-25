/**
 * Anatomy-aware animation measurements. Clip existence is not motion quality.
 * Contact bones are the lowest observed joints, not assumed humanoid feet.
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
  let maxAccel = 0;
  let previousStep = 0;
  let maxLengthDelta = 0;
  let maxRootStep = 0;
  const lengths = new Map();
  for (let i = 1; i < frames.length; i++) {
    const prev = boneMap(frames[i - 1]);
    const next = boneMap(frames[i]);
    let frameStep = 0;
    for (const [name, bone] of next) {
      const prior = prev.get(name);
      if (!prior) continue;
      const step = dist(prior.head, bone.head);
      if (step > 1e-5) frozen = false;
      if (step > maxStep) maxStep = step;
      if (step > frameStep) frameStep = step;
      if (Array.isArray(bone.tail) && Array.isArray(prior.tail)) {
        const length = dist(bone.head, bone.tail);
        const priorLength = lengths.get(name) ?? dist(prior.head, prior.tail);
        maxLengthDelta = Math.max(maxLengthDelta, Math.abs(length - priorLength));
        lengths.set(name, length);
      }
    }
    if (i > 1) maxAccel = Math.max(maxAccel, Math.abs(frameStep - previousStep));
    previousStep = frameStep;
    const prevRoot = frames[i - 1]?.root;
    const nextRoot = frames[i]?.root;
    if (Array.isArray(prevRoot) && Array.isArray(nextRoot)) {
      maxRootStep = Math.max(maxRootStep, dist(prevRoot, nextRoot));
    }
  }
  const sliding = (Array.isArray(contacts) ? contacts : []).filter(item => item?.sliding === true);
  const contactFrames = (Array.isArray(contacts) ? contacts : []).filter(item => item?.contact === true);
  const peaks = Array.isArray(motion?.refinement) ? motion.refinement : [];
  const first = frames[0];
  const last = frames.at(-1);
  const loopDelta = first && last ? (() => {
    const start = boneMap(first);
    const end = boneMap(last);
    let peak = 0;
    for (const [name, bone] of end) {
      const origin = start.get(name);
      if (origin) peak = Math.max(peak, dist(origin.head, bone.head));
    }
    return Number(peak.toFixed(5));
  })() : null;
  const centers = frames.map(sample => {
    const heads = (sample.bones ?? []).map(bone => bone.head).filter(head => Array.isArray(head));
    if (!heads.length) return null;
    return [
      heads.reduce((sum, head) => sum + head[0], 0) / heads.length,
      heads.reduce((sum, head) => sum + head[1], 0) / heads.length,
      heads.reduce((sum, head) => sum + head[2], 0) / heads.length
    ];
  }).filter(Boolean);
  let balanceOffset = 0;
  for (let i = 0; i < Math.min(centers.length, contacts.length); i++) {
    const contact = contacts[i];
    if (!contact?.contact || !Array.isArray(contact.head) || !centers[i]) continue;
    balanceOffset = Math.max(balanceOffset, Math.hypot(centers[i][0] - contact.head[0], centers[i][1] - contact.head[1]));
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
    peakAcceleration: Number(maxAccel.toFixed(5)),
    jointContinuityDelta: Number(maxLengthDelta.toFixed(5)),
    rootMotion: Number(maxRootStep.toFixed(5)),
    loopContinuityDelta: loopDelta,
    meshDeformation: deformation == null ? 'not_run' : Number(deformation.toFixed(5)),
    balanceOffset: Number(balanceOffset.toFixed(5)),
    groundContacts: contactFrames.length,
    footSliding: sliding.length,
    contactBones: Object.freeze([...new Set(contactFrames.map(item => item.bone).filter(Boolean))].slice(0, 8)),
    adaptivePeaks: peaks.slice(0, 8),
    interpenetration: isRecord(motion) ? (motion.interpenetration ?? 'not_run') : 'not_run',
    transitions: frames.length > 2 ? 'sampled' : 'not_run',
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
