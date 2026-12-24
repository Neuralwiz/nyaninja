/**
 * Named project worlds for the existing Linux execution computer.
 * A world is a filesystem identity plus evidence. It is never a process or
 * memory checkpoint. Snapshot expiration does not erase world identity.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const PROJECT_WORLD_SCHEMA = 'nyaninja/project-world/v1';
export const PROJECT_WORLD_KINDS = Object.freeze(['baseline', 'experimental_candidate', 'verified_delivery']);
const SHA256 = /^[a-f0-9]{64}$/;
const SHA1 = /^[a-f0-9]{40}$/;
const NAME = /^[a-z][a-z0-9._-]{0,63}$/;
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };

function normalizeArtifacts(artifacts) {
  if (artifacts == null) return [];
  if (!Array.isArray(artifacts) || artifacts.length > 16) fail('PROJECT_WORLD_ARTIFACTS_INVALID');
  return artifacts.map(item => {
    if (!isRecord(item) || !SHA256.test(item.digest ?? '') || typeof item.kind !== 'string' || !NAME.test(item.kind)) {
      fail('PROJECT_WORLD_ARTIFACT_INVALID');
    }
    return Object.freeze({ kind: item.kind, digest: item.digest });
  }).sort((left, right) => left.kind.localeCompare(right.kind) || left.digest.localeCompare(right.digest));
}

function normalizeSnapshotRef(snapshotRef) {
  if (snapshotRef == null) {
    return Object.freeze({ id: null, status: 'absent', filesystemOnly: true, processesPreserved: false });
  }
  if (!isRecord(snapshotRef)) fail('PROJECT_WORLD_SNAPSHOT_REF_INVALID');
  const id = typeof snapshotRef.id === 'string' && snapshotRef.id ? snapshotRef.id.slice(0, 120) : null;
  const status = ['present', 'expired', 'incompatible_image', 'restore_failed', 'absent'].includes(snapshotRef.status)
    ? snapshotRef.status : (id ? 'present' : 'absent');
  return Object.freeze({
    id,
    status,
    imageIdentity: SHA256.test(snapshotRef.imageIdentity ?? '') ? snapshotRef.imageIdentity : null,
    filesystemOnly: true,
    processesPreserved: false
  });
}

export function createProjectWorld({
  projectId,
  name,
  kind,
  sourceRevision,
  environmentGenomeDigest,
  parentWorldId = null,
  snapshotRef = null,
  artifacts = [],
  wakeRecipeDigest = null,
  verificationEvidenceDigest = null
} = {}) {
  if (typeof projectId !== 'string' || !projectId.trim() || projectId.length > 120) fail('PROJECT_WORLD_PROJECT_INVALID');
  if (typeof name !== 'string' || !NAME.test(name)) fail('PROJECT_WORLD_NAME_INVALID');
  if (!PROJECT_WORLD_KINDS.includes(kind)) fail('PROJECT_WORLD_KIND_INVALID');
  if (typeof sourceRevision !== 'string' || !(SHA1.test(sourceRevision) || SHA256.test(sourceRevision))) {
    fail('PROJECT_WORLD_SOURCE_REVISION_INVALID');
  }
  if (!SHA256.test(environmentGenomeDigest ?? '')) fail('PROJECT_WORLD_GENOME_INVALID');
  if (parentWorldId != null && !SHA256.test(parentWorldId)) fail('PROJECT_WORLD_PARENT_INVALID');
  if (wakeRecipeDigest != null && !SHA256.test(wakeRecipeDigest)) fail('PROJECT_WORLD_WAKE_RECIPE_INVALID');
  if (verificationEvidenceDigest != null && !SHA256.test(verificationEvidenceDigest)) {
    fail('PROJECT_WORLD_VERIFICATION_INVALID');
  }
  if (kind === 'verified_delivery' && !SHA256.test(verificationEvidenceDigest ?? '')) {
    fail('PROJECT_WORLD_DELIVERY_UNVERIFIED');
  }
  const snapshot = normalizeSnapshotRef(snapshotRef);
  const body = {
    schema: PROJECT_WORLD_SCHEMA,
    projectId: projectId.trim(),
    name,
    kind,
    sourceRevision,
    environmentGenomeDigest,
    parentWorldId,
    snapshotRef: snapshot,
    artifacts: normalizeArtifacts(artifacts),
    wakeRecipeDigest,
    verificationEvidenceDigest,
    filesystemOnly: true,
    processesPreserved: false,
    memoryCheckpoint: false
  };
  const worldId = digest({
    schema: body.schema,
    projectId: body.projectId,
    name: body.name,
    kind: body.kind,
    sourceRevision: body.sourceRevision,
    environmentGenomeDigest: body.environmentGenomeDigest,
    parentWorldId: body.parentWorldId,
    artifacts: body.artifacts,
    wakeRecipeDigest: body.wakeRecipeDigest,
    verificationEvidenceDigest: body.verificationEvidenceDigest
  });
  return Object.freeze({ ...body, worldId });
}

export function verifyProjectWorld(world) {
  if (!isRecord(world) || world.schema !== PROJECT_WORLD_SCHEMA) return false;
  try {
    const rebuilt = createProjectWorld(world);
    return rebuilt.worldId === world.worldId &&
      world.filesystemOnly === true &&
      world.processesPreserved === false &&
      world.memoryCheckpoint === false;
  } catch {
    return false;
  }
}

export function markProjectWorldSnapshot(world, snapshotRef) {
  if (!verifyProjectWorld(world)) fail('PROJECT_WORLD_INVALID');
  return createProjectWorld({ ...world, snapshotRef });
}

export function worldIdentitySurvivesSnapshotExpiration(world) {
  if (!verifyProjectWorld(world)) return false;
  const expired = markProjectWorldSnapshot(world, {
    id: world.snapshotRef?.id ?? null,
    status: 'expired',
    imageIdentity: world.snapshotRef?.imageIdentity ?? null
  });
  return expired.worldId === world.worldId && expired.snapshotRef.status === 'expired';
}
