/**
 * Isolated experimental candidate worlds.
 * Baseline workspace and frozen acceptance tests stay unchanged.
 * Candidate files live under a distinct laboratory subdirectory.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const ISOLATED_CANDIDATE_SCHEMA = 'nyaninja/isolated-candidate-world/v1';
export const CANDIDATE_WORLD_ROOT = '/opt/nyaninja-worlds';
const NAME = /^[a-z][a-z0-9._-]{0,63}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const fail = code => { throw new Error(code); };

export function candidateWorldRoot(name) {
  if (typeof name !== 'string' || !NAME.test(name)) fail('CANDIDATE_WORLD_NAME_INVALID');
  return CANDIDATE_WORLD_ROOT + '/' + name;
}

export function createIsolatedCandidateWorld({
  projectId,
  name,
  parentWorldId,
  sourceRevision,
  environmentGenomeDigest,
  files
} = {}) {
  if (typeof projectId !== 'string' || !projectId.trim()) fail('CANDIDATE_WORLD_PROJECT_INVALID');
  if (!SHA256.test(parentWorldId ?? '')) fail('CANDIDATE_WORLD_PARENT_INVALID');
  if (typeof sourceRevision !== 'string' || !sourceRevision) fail('CANDIDATE_WORLD_SOURCE_INVALID');
  if (!SHA256.test(environmentGenomeDigest ?? '')) fail('CANDIDATE_WORLD_GENOME_INVALID');
  if (!Array.isArray(files) || files.length < 1 || files.length > 2000) fail('CANDIDATE_WORLD_FILES_INVALID');
  const normalized = files.map(file => {
    if (typeof file?.path !== 'string' || typeof file.content !== 'string') fail('CANDIDATE_WORLD_FILE_INVALID');
    if (file.path.startsWith('/') || file.path.split('/').includes('..')) fail('CANDIDATE_WORLD_PATH_DENIED');
    const sha256 = createHash('sha256').update(file.content).digest('hex');
    if (file.sha256 && file.sha256 !== sha256) fail('CANDIDATE_WORLD_HASH_MISMATCH');
    return { path: file.path, content: file.content, sha256 };
  }).sort((left, right) => left.path.localeCompare(right.path));
  const body = {
    schema: ISOLATED_CANDIDATE_SCHEMA,
    projectId: projectId.trim(),
    name,
    root: candidateWorldRoot(name),
    parentWorldId,
    sourceRevision,
    environmentGenomeDigest,
    treeDigest: digest(normalized.map(({ path, sha256 }) => ({ path, sha256 }))),
    fileCount: normalized.length,
    baselineWorkspaceMutated: false,
    frozenTestsMutated: false
  };
  return Object.freeze({ ...body, worldId: digest(body), files: Object.freeze(normalized) });
}

export function verifyIsolatedCandidateWorld(world) {
  if (!world || world.schema !== ISOLATED_CANDIDATE_SCHEMA) return false;
  try {
    const rebuilt = createIsolatedCandidateWorld(world);
    return rebuilt.worldId === world.worldId &&
      world.baselineWorkspaceMutated === false &&
      world.frozenTestsMutated === false;
  } catch {
    return false;
  }
}
