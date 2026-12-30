/**
 * Smallest verified render/export reuse inspection. Broad caching stays off
 * until artifact delivery is reliable. A camera or view change invalidates the
 * affected render without invalidating unrelated geometry identity.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

const SHA256 = /^[a-f0-9]{64}$/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');

export function composeRenderReuseIdentity({
  inputSha256,
  view,
  cameraDigest = null,
  environmentDigest,
  implementationId,
  width = null,
  height = null
} = {}) {
  if (!SHA256.test(inputSha256 ?? '') || typeof view !== 'string' || !view ||
      !SHA256.test(environmentDigest ?? '') || typeof implementationId !== 'string' || !implementationId) {
    throw new Error('RENDER_REUSE_IDENTITY_INVALID');
  }
  if (cameraDigest != null && !SHA256.test(cameraDigest)) throw new Error('RENDER_REUSE_IDENTITY_INVALID');
  const body = {
    schema: 'nyaninja/render-reuse-identity/v1',
    inputSha256,
    view: view.slice(0, 40),
    cameraDigest,
    environmentDigest,
    implementationId: implementationId.slice(0, 80),
    width: Number.isInteger(width) ? width : null,
    height: Number.isInteger(height) ? height : null
  };
  return Object.freeze({ ...body, digest: digest(body) });
}

export function inspectRenderReuse(record, expected, artifact = null) {
  if (!isRecord(record) || !isRecord(expected)) {
    return Object.freeze({ reuse: false, reason: 'RENDER_REUSE_RECORD_INVALID' });
  }
  let identity;
  try { identity = composeRenderReuseIdentity(expected); }
  catch { return Object.freeze({ reuse: false, reason: 'RENDER_REUSE_IDENTITY_INVALID' }); }
  if (record.inputSha256 !== identity.inputSha256) {
    return Object.freeze({ reuse: false, reason: 'RENDER_REUSE_INPUT_CHANGED' });
  }
  if (record.view !== identity.view || record.cameraDigest !== identity.cameraDigest) {
    return Object.freeze({ reuse: false, reason: 'RENDER_REUSE_CAMERA_CHANGED' });
  }
  if (record.environmentDigest !== identity.environmentDigest || record.implementationId !== identity.implementationId) {
    return Object.freeze({ reuse: false, reason: 'RENDER_REUSE_ENVIRONMENT_CHANGED' });
  }
  // Dimensions are part of render identity. Older records without dimensions
  // must not satisfy a request for a specific resolution.
  if ((record.width ?? null) !== identity.width || (record.height ?? null) !== identity.height) {
    return Object.freeze({ reuse: false, reason: 'RENDER_REUSE_DIMENSIONS_CHANGED' });
  }
  // An existing identity digest, when present, must match the complete request.
  if (record.digest != null && record.digest !== identity.digest) {
    return Object.freeze({ reuse: false, reason: 'RENDER_REUSE_IDENTITY_CHANGED' });
  }
  if (!SHA256.test(record.artifactSha256 ?? '') || !Number.isSafeInteger(record.artifactSize) || record.artifactSize < 1) {
    return Object.freeze({ reuse: false, reason: 'RENDER_REUSE_ARTIFACT_UNVERIFIED' });
  }
  // Metadata in a historical cache record is not proof the artifact still exists.
  // Callers must provide an independently inspected artifact identity.
  if (!isRecord(artifact)) {
    return Object.freeze({ reuse: false, reason: 'RENDER_REUSE_ARTIFACT_UNOBSERVED' });
  }
  if (artifact.sha256 !== record.artifactSha256 || artifact.size !== record.artifactSize) {
    return Object.freeze({ reuse: false, reason: 'RENDER_REUSE_ARTIFACT_MISMATCH' });
  }
  return Object.freeze({ reuse: true, reason: null, identityDigest: identity.digest, artifactSha256: record.artifactSha256 });
}
