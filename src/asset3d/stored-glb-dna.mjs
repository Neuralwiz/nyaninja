/**
 * Bind a stored GLB to Asset DNA without inventing a procedural creature graph.
 * graphSha256 is the digest of a trusted construction-source record, not a
 * morphology graph. Publication stays on the existing project asset store.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/journal.mjs';
import { deriveAssetDNA } from './asset-dna.mjs';
import { verifyAssetRevision } from './asset-verifier.mjs';
import { inspectMotion } from './motion-inspector.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const HEX = /^[a-f0-9]{64}$/;

export async function bindStoredGlbDna({
  projectId,
  assetId,
  bytes,
  parentVersionId = null,
  sceneDigest = null,
  blendSha256 = null,
  graphSha256 = null,
  validateBytes = null
} = {}) {
  if (typeof projectId !== 'string' || !/^[a-zA-Z0-9._-]{1,128}$/.test(projectId) ||
      typeof assetId !== 'string' || !/^[a-zA-Z0-9._-]{1,128}$/.test(assetId)) {
    throw new Error('ASSET_IDENTITY_INVALID');
  }
  const copy = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const glbSha256 = sha(copy);
  const parent = typeof parentVersionId === 'string' && HEX.test(parentVersionId) ? parentVersionId : null;
  const provenance = Object.freeze({
    schema: HEX.test(graphSha256 ?? '')
      ? 'nyaninja/graph-construction-source/v1'
      : 'nyaninja/blender-construction-source/v1',
    projectId,
    assetId,
    glbSha256,
    sceneDigest: HEX.test(sceneDigest ?? '') ? sceneDigest : null,
    blendSha256: HEX.test(blendSha256 ?? '') ? blendSha256 : null,
    sourceGraphSha256: HEX.test(graphSha256 ?? '') ? graphSha256 : null,
    creatureGraph: null
  });
  const graphJson = canonicalJson(provenance);
  const boundGraphSha256 = sha(graphJson);
  const versionId = sha(JSON.stringify([projectId, assetId, parent, boundGraphSha256, glbSha256]));
  const revision = Object.freeze({
    projectId, assetId, versionId, parentVersionId: parent,
    graphSha256: boundGraphSha256, glbSha256
  });
  const candidate = { revision, graphJson, bytes: copy };
  const dna = await deriveAssetDNA(candidate);
  const format = await verifyAssetRevision(candidate, validateBytes);
  let motion;
  try {
    motion = { ...inspectMotion(copy), revision: { ...revision } };
  } catch (error) {
    motion = {
      status: 'not_run',
      reason: String(error?.message || error).slice(0, 160),
      revision: { ...revision },
      physicalValidity: 'not_run'
    };
  }
  return Object.freeze({
    revision,
    provenance,
    graphJson,
    dna,
    format,
    motion,
    independentVerification: format.status === 'passed' ? 'passed' : format.status === 'failed' ? 'failed' : 'not_run'
  });
}

export function boundMotionSummary(motion) {
  const clips = Array.isArray(motion?.clips) ? motion.clips : [];
  return Object.freeze({
    status: typeof motion?.status === 'string' ? motion.status : 'not_run',
    reason: typeof motion?.reason === 'string' ? motion.reason.slice(0, 160) : null,
    clipCount: clips.length,
    clipNames: Object.freeze(clips.map(clip => String(clip?.name ?? '')).filter(Boolean).slice(0, 16)),
    physicalValidity: 'not_run',
    visualQuality: 'not_run'
  });
}

export function animationObservationCurrent(observation, sceneDigest) {
  return Boolean(observation && HEX.test(sceneDigest ?? '') && observation.sceneDigest === sceneDigest);
}
