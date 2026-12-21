const normalize = value => String(value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

function boxCenter(box) {
  if (!Array.isArray(box) || box.length !== 4) return null;
  const [x, y, w, h] = box.map(Number);
  if (![x, y, w, h].every(Number.isFinite) || w < 1 || h < 1) return null;
  return { x: Math.round(x + w / 2), y: Math.round(y + h / 2), box: [x, y, w, h] };
}

function visualAgreement(element, observation) {
  const visual = observation?.visual;
  if (!visual?.grid || !Array.isArray(element.box) || !visual.width || !visual.height) {
    return { modality: 'not_run', agrees: null };
  }
  const [x, y, w, h] = element.box;
  const gx = Math.max(0, Math.min(visual.gridSize - 1, Math.floor(((x + w / 2) / visual.width) * visual.gridSize)));
  const gy = Math.max(0, Math.min(visual.gridSize - 1, Math.floor(((y + h / 2) / visual.height) * visual.gridSize)));
  const cell = visual.grid[gy * visual.gridSize + gx];
  const dark = visual.blackFrame === true;
  return {
    modality: 'pixels',
    agrees: dark ? false : Number.isFinite(cell),
    cellLuminance: Number.isFinite(cell) ? cell : null
  };
}

/**
 * Fuse structured page identity with spatial boxes. Canvas/video targets may fall back
 * to coordinates when a ref is missing. The result is advisory until the live page
 * revalidates that the same target is still present.
 */
export function locateClickTarget(observation, query = {}) {
  if (!observation || !Array.isArray(observation.elements)) {
    return { status: 'not_run', reason: 'OBSERVATION_MISSING', target: null };
  }
  const wantedRef = typeof query.ref === 'string' ? query.ref : null;
  const wantedName = normalize(query.name);
  const wantedRole = normalize(query.role);
  const candidates = observation.elements.filter(element => {
    if (wantedRef && element.ref !== wantedRef) return false;
    if (wantedRole && element.role !== wantedRole) return false;
    if (wantedName && !normalize(element.name).includes(wantedName)) return false;
    return element.visible !== false && element.enabled !== false && element.covered !== true;
  });
  if (!candidates.length || ((wantedRole === 'canvas' || wantedRole === 'video' || query.allowCanvas === true) && candidates.every(element => !element.name))) {
    const canvas = (candidates[0] && ['canvas', 'video'].includes(candidates[0].role) ? candidates[0] : null) ||
      observation.elements.find(element => ['canvas', 'video'].includes(element.role) && boxCenter(element.box));
    if (canvas && canvas.visible !== false && canvas.enabled !== false && canvas.covered !== true && boxCenter(canvas.box) && (!wantedRef || canvas.ref === wantedRef) && (!wantedRole || canvas.role === wantedRole) && (wantedRole === 'canvas' || wantedRole === 'video' || query.allowCanvas === true)) {
      const point = boxCenter(canvas.box);
      return {
        status: 'ok',
        reason: 'CANVAS_COORDINATE_FALLBACK',
        confidence: 'spatial_only',
        target: { ref: canvas.ref, role: canvas.role, name: canvas.name, ...point, modalities: ['dom_accessibility', 'spatial'] }
      };
    }
    return { status: 'no_match', reason: 'TARGET_NOT_IN_OBSERVATION', target: null };
  }
  const ranked = candidates.map(element => {
    const point = boxCenter(element.box);
    const visual = visualAgreement(element, observation);
    const semantic = Boolean(element.role && (element.name || wantedRef));
    const spatial = Boolean(point);
    const confidence = semantic && spatial && visual.agrees !== false ? 'fused' : spatial ? 'spatial' : 'semantic';
    return { element, point, visual, confidence, score: (semantic ? 2 : 0) + (spatial ? 2 : 0) + (visual.agrees === true ? 1 : 0) };
  }).sort((left, right) => right.score - left.score);
  const best = ranked[0];
  if (!best.point && !best.element.ref) return { status: 'no_match', reason: 'TARGET_HAS_NO_CLICK_POINT', target: null };
  return {
    status: 'ok',
    reason: best.confidence === 'fused' ? 'SEMANTIC_AND_SPATIAL_AGREE' : 'PARTIAL_MATCH',
    confidence: best.confidence,
    target: {
      ref: best.element.ref,
      role: best.element.role,
      name: best.element.name,
      ...(best.point ?? {}),
      visual: best.visual,
      modalities: ['dom_accessibility', ...(best.point ? ['spatial'] : []), ...(best.visual.modality === 'pixels' ? ['pixels'] : [])]
    }
  };
}

/** Refuse a click when the previously observed target is gone, renamed, covered or moved off its box. */
export function revalidateClickTarget(previous, liveObservation, { maxShiftPx = 24 } = {}) {
  if (!previous?.ref) return { status: 'not_run', reason: 'PREVIOUS_TARGET_MISSING' };
  if (!liveObservation) return { status: 'stale', reason: 'LIVE_OBSERVATION_MISSING' };
  const live = liveObservation.elements?.find(element => element.ref === previous.ref);
  if (!live) return { status: 'stale', reason: 'TARGET_GONE' };
  if (live.visible === false) return { status: 'blocked', reason: 'TARGET_NOT_VISIBLE' };
  if (previous.role && live.role && normalize(previous.role) !== normalize(live.role)) return { status: 'stale', reason: 'TARGET_ROLE_CHANGED' };
  if (live.covered) return { status: 'blocked', reason: 'TARGET_COVERED' };
  if (live.enabled === false) return { status: 'blocked', reason: 'TARGET_DISABLED' };
  if (previous.name && live.name && normalize(previous.name) !== normalize(live.name)) {
    return { status: 'stale', reason: 'TARGET_IDENTITY_CHANGED' };
  }
  const previousCenter = Number.isFinite(previous.x) && Number.isFinite(previous.y)
    ? { x: previous.x, y: previous.y }
    : Array.isArray(previous.box) && previous.box.length === 4
      ? { x: previous.box[0] + previous.box[2] / 2, y: previous.box[1] + previous.box[3] / 2 }
      : null;
  const liveCenter = Number.isFinite(live.x) && Number.isFinite(live.y)
    ? { x: live.x, y: live.y }
    : Array.isArray(live.box) && live.box.length === 4
      ? { x: live.box[0] + live.box[2] / 2, y: live.box[1] + live.box[3] / 2 }
      : null;
  if (previousCenter && liveCenter) {
    const dx = Math.abs(previousCenter.x - liveCenter.x);
    const dy = Math.abs(previousCenter.y - liveCenter.y);
    if (dx > maxShiftPx || dy > maxShiftPx) return { status: 'stale', reason: 'TARGET_MOVED', shift: { dx, dy } };
  }
  return { status: 'ok', reason: 'TARGET_STILL_PRESENT', target: live };
}
