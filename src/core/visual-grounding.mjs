/**
 * Bind a rendered design observation to screenshot, artifact, viewport, DOM
 * identity, geometry, computed CSS and a likely source location.
 * Missing bindings stay unknown. This does not authorize a write.
 */
import { createHash } from 'node:crypto';

export const VISUAL_GROUNDING_SCHEMA = 'nyaninja/visual-grounding/v1';
const SHA256 = /^[a-f0-9]{64}$/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const text = (value, max = 120) => typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;

function rectOf(value) {
  if (!isRecord(value)) return null;
  const nums = ['x', 'y', 'width', 'height'].map(key => Number(value[key]));
  return nums.every(Number.isFinite) ? { x: nums[0], y: nums[1], width: nums[2], height: nums[3] } : null;
}

function cssOf(value) {
  if (!isRecord(value)) return null;
  const keys = ['color', 'backgroundColor', 'fontSize', 'fontFamily', 'fontWeight', 'display', 'width', 'height'];
  const css = {};
  for (const key of keys) if (typeof value[key] === 'string' && value[key]) css[key] = value[key].slice(0, 80);
  return Object.keys(css).length ? css : null;
}

export function isolateDesignDefectSource({ observation = {}, files = [] } = {}) {
  const needles = [
    text(observation.elementId, 80),
    text(observation.component, 80),
    text(observation.text, 48),
    text(observation.selector, 80)
  ].filter(Boolean);
  if (!needles.length) return Object.freeze({ status: 'not_isolated', reason: 'NO_SOURCE_NEEDLE', hits: [] });
  const hits = [];
  for (const file of Array.isArray(files) ? files : []) {
    if (typeof file?.path !== 'string' || typeof file?.content !== 'string') continue;
    const lines = file.content.split('\n');
    lines.forEach((line, index) => {
      if (needles.some(needle => line.includes(needle))) {
        hits.push({ path: file.path, line: index + 1, excerpt: line.trim().slice(0, 160) });
      }
    });
  }
  return hits.length
    ? Object.freeze({ status: 'isolated', hits: hits.slice(0, 8) })
    : Object.freeze({ status: 'not_isolated', reason: 'SOURCE_PATTERN_NOT_FOUND', hits: [] });
}

export function groundDesignObservation({
  observation = {}, screenshotDigest = null, artifactDigest = null, workspaceRevision = null,
  viewport = null, files = []
} = {}) {
  if (!isRecord(observation)) {
    return Object.freeze({ schema: VISUAL_GROUNDING_SCHEMA, status: 'not_run', reason: 'OBSERVATION_MISSING' });
  }
  const source = isolateDesignDefectSource({ observation, files });
  const grounded = {
    schema: VISUAL_GROUNDING_SCHEMA,
    status: 'grounded',
    code: text(observation.code, 64),
    screenshotDigest: SHA256.test(screenshotDigest ?? '') ? screenshotDigest : null,
    artifactDigest: SHA256.test(artifactDigest ?? '') ? artifactDigest : null,
    workspaceRevision: Number.isSafeInteger(workspaceRevision) ? workspaceRevision : null,
    viewport: Number.isSafeInteger(viewport) ? viewport : (isRecord(viewport) && Number.isSafeInteger(viewport.width) ? viewport.width : null),
    elementId: text(observation.elementId, 80),
    selector: text(observation.selector, 120),
    component: text(observation.component, 80),
    text: text(observation.text, 80),
    rect: rectOf(observation.rect),
    css: cssOf(observation.css),
    source
  };
  const missing = ['screenshotDigest', 'artifactDigest', 'viewport', 'elementId', 'rect', 'css']
    .filter(key => grounded[key] == null);
  if (source.status !== 'isolated') missing.push('source');
  return Object.freeze({
    ...grounded,
    missing,
    complete: missing.length === 0,
    groundingDigest: digest(grounded)
  });
}

export function groundDesignObservations({
  observations = [], screenshotDigest = null, artifactDigest = null, workspaceRevision = null,
  viewport = null, files = []
} = {}) {
  const rows = (Array.isArray(observations) ? observations : []).slice(0, 24).map(observation =>
    groundDesignObservation({ observation, screenshotDigest, artifactDigest, workspaceRevision, viewport, files }));
  return Object.freeze({
    schema: VISUAL_GROUNDING_SCHEMA,
    status: rows.length ? 'grounded' : 'not_run',
    observations: rows,
    completeCount: rows.filter(row => row.complete).length,
    unknownCount: rows.filter(row => row.missing?.length).length
  });
}
