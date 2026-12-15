import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/journal.mjs';

export const RUNNER_ARTIFACT_MAX_FILES = 300;
export const RUNNER_ARTIFACT_MAX_FILE_BYTES = 256 * 1024;
export const RUNNER_ARTIFACT_MAX_TOTAL_BYTES = 4 * 1024 * 1024;

const DIGEST = /^[a-f0-9]{64}$/;
const fail = code => { throw new Error(code); };
const sha256 = value => createHash('sha256').update(value).digest('hex');
const clone = value => structuredClone(value);

function validate({ storage, bucket, projectId, prefix }) {
  if (typeof storage?.transactionSync !== 'function' ||
      typeof storage?.kv?.get !== 'function' ||
      typeof storage?.kv?.put !== 'function' || typeof storage?.kv?.delete !== 'function' ||
      typeof storage?.kv?.list !== 'function') fail('RUNNER_ARTIFACT_STORAGE_INVALID');
  if (typeof bucket?.put !== 'function' || typeof bucket?.head !== 'function' ||
      typeof bucket?.get !== 'function' || typeof bucket?.delete !== 'function') fail('RUNNER_ARTIFACT_BUCKET_NOT_CONFIGURED');
  if (typeof projectId !== 'string' || !/^[a-f0-9]{32}$/.test(projectId)) fail('RUNNER_ARTIFACT_PROJECT_ID_INVALID');
  if (typeof prefix !== 'string' || !prefix.trim() || prefix.length > 140) fail('RUNNER_ARTIFACT_PREFIX_INVALID');
}

function validatePath(path) {
  if (typeof path !== 'string' || path.length < 1 || path.length > 220 ||
      path.startsWith('/') || path.includes('\\') || !/^[A-Za-z0-9._/-]+$/.test(path) ||
      path.split('/').some(part => !part || part === '.' || part === '..')) {
    fail('RUNNER_ARTIFACT_PATH_INVALID');
  }
  return path;
}

function normalizeFiles(files, deletedPaths = []) {
  if (!Array.isArray(files) || files.length > RUNNER_ARTIFACT_MAX_FILES || !Array.isArray(deletedPaths) || deletedPaths.length > RUNNER_ARTIFACT_MAX_FILES || files.length + deletedPaths.length < 1 || files.length + deletedPaths.length > RUNNER_ARTIFACT_MAX_FILES) {
    fail('RUNNER_ARTIFACT_FILE_COUNT_INVALID');
  }
  const seen = new Set();
  for (const deletedPath of deletedPaths) {
    const path = validatePath(deletedPath);
    if (seen.has(path)) fail('RUNNER_ARTIFACT_PATH_DUPLICATE');
    seen.add(path);
  }
  let totalBytes = 0;
  const normalized = files.map(file => {
    if (!file || typeof file !== 'object' || Array.isArray(file)) fail('RUNNER_ARTIFACT_FILE_INVALID');
    const path = validatePath(file.path);
    if (seen.has(path)) fail('RUNNER_ARTIFACT_PATH_DUPLICATE');
    seen.add(path);
    if (!(file.bytes instanceof Uint8Array) || file.bytes.byteLength > RUNNER_ARTIFACT_MAX_FILE_BYTES) fail('RUNNER_ARTIFACT_FILE_SIZE_INVALID');
    if (typeof file.contentType !== 'string' || !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(file.contentType) ||
        file.contentType.length > 100) fail('RUNNER_ARTIFACT_CONTENT_TYPE_INVALID');
    totalBytes += file.bytes.byteLength;
    if (totalBytes > RUNNER_ARTIFACT_MAX_TOTAL_BYTES) fail('RUNNER_ARTIFACT_TOTAL_SIZE_INVALID');
    const bytes = new Uint8Array(file.bytes);
    return { path, contentType: file.contentType, size: bytes.byteLength, sha256: sha256(bytes), bytes };
  }).sort((a, b) => a.path.localeCompare(b.path));
  return { files: normalized, totalBytes };
}

function normalizeIdentity(input, projectId) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('RUNNER_ARTIFACT_IDENTITY_INVALID');
  if (typeof input.jobId !== 'string' || !/^[a-f0-9]{32}$/.test(input.jobId)) fail('RUNNER_ARTIFACT_JOB_ID_INVALID');
  if (typeof input.missionId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{1,127}$/.test(input.missionId)) fail('RUNNER_ARTIFACT_MISSION_ID_INVALID');
  if (typeof input.taskId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{1,127}$/.test(input.taskId)) fail('RUNNER_ARTIFACT_TASK_ID_INVALID');
  if (typeof input.sourceCommitSha !== 'string' || !/^[a-f0-9]{40,64}$/i.test(input.sourceCommitSha)) fail('RUNNER_ARTIFACT_SOURCE_COMMIT_INVALID');
  if (!DIGEST.test(input.workspaceSnapshotDigest ?? '')) fail('RUNNER_ARTIFACT_WORKSPACE_SNAPSHOT_INVALID');
  if (typeof input.runnerId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{1,119}$/.test(input.runnerId)) fail('RUNNER_ARTIFACT_RUNNER_ID_INVALID');
  if (!Number.isSafeInteger(input.attempt) || input.attempt < 1 || input.attempt > 100) fail('RUNNER_ARTIFACT_ATTEMPT_INVALID');
  return {
    projectId, jobId: input.jobId, missionId: input.missionId, taskId: input.taskId,
    sourceCommitSha: input.sourceCommitSha.toLowerCase(),
    workspaceSnapshotDigest: input.workspaceSnapshotDigest,
    runnerId: input.runnerId, attempt: input.attempt
  };
}

/**
 * Immutable Runner candidate artifacts. Bytes and manifest live in R2; the
 * per-project DO stores only the manifest pointer and identity. The digest
 * commits to the exact file list, file hashes, source commit and input snapshot.
 */
export function createDurableObjectRunnerArtifactStore({ storage, bucket, projectId, prefix = 'nyaninja:runner-artifacts:' } = {}) {
  validate({ storage, bucket, projectId, prefix });
  const rowKey = digest => prefix + 'manifest:' + digest;
  const baseKey = digest => 'projects/' + projectId + '/runner-artifacts/' + digest;
  const readObject = async (key, expectedDigest, expectedSize, artifactDigest) => {
    const object = await bucket.get(key);
    if (!object) fail('RUNNER_ARTIFACT_OBJECT_MISSING');
    const bytes = new Uint8Array(await new Response(object.body).arrayBuffer());
    if (bytes.byteLength !== expectedSize || sha256(bytes) !== expectedDigest ||
        object.customMetadata?.sha256 !== expectedDigest ||
        object.customMetadata?.projectId !== projectId || object.customMetadata?.artifactDigest !== artifactDigest) fail('RUNNER_ARTIFACT_OBJECT_INTEGRITY_FAILED');
    return bytes;
  };

  return Object.freeze({
    async put(input = {}) {
      const identity = normalizeIdentity(input, projectId);
      const deletedPaths = [...new Set((input.deletedPaths ?? []).map(validatePath))].sort((a, b) => a.localeCompare(b));
      if (deletedPaths.length !== (input.deletedPaths ?? []).length) fail('RUNNER_ARTIFACT_PATH_DUPLICATE');
      const { files, totalBytes } = normalizeFiles(input.files, deletedPaths);
      const manifest = {
        schema: 'nyaninja/runner-candidate-artifact/v1',
        ...identity,
        files: files.map(({ path, contentType, size, sha256: digest }) => ({ path, contentType, size, sha256: digest })),
        deletedPaths, totalBytes
      };
      const artifactDigest = sha256(canonicalJson(manifest));
      const objectPrefix = baseKey(artifactDigest);
      for (const file of files) {
        const objectKey = objectPrefix + '/files/' + file.sha256;
        const existing = await bucket.head(objectKey);
        if (existing) {
          if (existing.size !== file.size || existing.customMetadata?.sha256 !== file.sha256 ||
              existing.customMetadata?.projectId !== projectId || existing.customMetadata?.artifactDigest !== artifactDigest) fail('RUNNER_ARTIFACT_OBJECT_INTEGRITY_CONFLICT');
        } else {
          await bucket.put(objectKey, file.bytes, {
            httpMetadata: { contentType: file.contentType, cacheControl: 'private, no-store' },
            customMetadata: { sha256: file.sha256, projectId, artifactDigest }
          });
        }
      }
      const manifestBytes = new TextEncoder().encode(canonicalJson(manifest));
      const manifestKey = objectPrefix + '/manifest.json';
      const existingManifest = await bucket.head(manifestKey);
      if (existingManifest) {
        if (existingManifest.size !== manifestBytes.byteLength ||
            existingManifest.customMetadata?.sha256 !== sha256(manifestBytes) ||
            existingManifest.customMetadata?.artifactDigest !== artifactDigest) fail('RUNNER_ARTIFACT_MANIFEST_CONFLICT');
      } else {
        await bucket.put(manifestKey, manifestBytes, {
          httpMetadata: { contentType: 'application/json', cacheControl: 'private, no-store' },
          customMetadata: { sha256: sha256(manifestBytes), projectId, artifactDigest }
        });
      }
      const row = {
        schema: 'nyaninja/runner-artifact-index/v1', artifactDigest,
        manifestKey, manifestSha256: sha256(manifestBytes), size: totalBytes,
        projectId, jobId: identity.jobId, missionId: identity.missionId,
        taskId: identity.taskId, workspaceSnapshotDigest: identity.workspaceSnapshotDigest,
        runnerId: identity.runnerId, attempt: identity.attempt,
        objectKeys: [...new Set([...files.map(file => objectPrefix + '/files/' + file.sha256), manifestKey])],
        createdAt: new Date().toISOString()
      };
      storage.transactionSync(() => {
        const key = rowKey(artifactDigest);
        const current = storage.kv.get(key);
        if (current && (current.manifestSha256 !== row.manifestSha256 ||
            current.jobId !== row.jobId || current.projectId !== projectId)) fail('RUNNER_ARTIFACT_INDEX_CONFLICT');
        if (!current) storage.kv.put(key, row);
      });
      return { artifactDigest, manifest: clone(manifest), size: totalBytes, fileCount: files.length };
    },

    async get({ artifactDigest, jobId = null, missionId = null, taskId = null } = {}) {
      if (!DIGEST.test(artifactDigest ?? '')) fail('RUNNER_ARTIFACT_DIGEST_INVALID');
      const row = storage.kv.get(rowKey(artifactDigest));
      if (!row || row.projectId !== projectId ||
          (jobId !== null && row.jobId !== jobId) ||
          (missionId !== null && row.missionId !== missionId) ||
          (taskId !== null && row.taskId !== taskId)) return null;
      const manifestBytes = await readObject(row.manifestKey, row.manifestSha256, (await bucket.head(row.manifestKey))?.size, artifactDigest);
      let manifest;
      try { manifest = JSON.parse(new TextDecoder().decode(manifestBytes)); } catch { fail('RUNNER_ARTIFACT_MANIFEST_INVALID'); }
      if (manifest.schema !== 'nyaninja/runner-candidate-artifact/v1' ||
          sha256(canonicalJson(manifest)) !== artifactDigest ||
          manifest.projectId !== projectId || manifest.jobId !== row.jobId ||
          manifest.missionId !== row.missionId || manifest.taskId !== row.taskId ||
          manifest.workspaceSnapshotDigest !== row.workspaceSnapshotDigest ||
          manifest.runnerId !== row.runnerId || manifest.attempt !== row.attempt ||
          !Array.isArray(manifest.files) || manifest.files.length > RUNNER_ARTIFACT_MAX_FILES ||
          !Array.isArray(manifest.deletedPaths) || manifest.files.length + manifest.deletedPaths.length < 1 ||
          manifest.files.length + manifest.deletedPaths.length > RUNNER_ARTIFACT_MAX_FILES) {
        fail('RUNNER_ARTIFACT_MANIFEST_INTEGRITY_FAILED');
      }
      const files = [];
      const seenPaths = new Set();
      for (const deletedPath of manifest.deletedPaths) {
        validatePath(deletedPath);
        if (seenPaths.has(deletedPath)) fail('RUNNER_ARTIFACT_PATH_DUPLICATE');
        seenPaths.add(deletedPath);
      }
      let totalBytes = 0;
      for (const file of manifest.files) {
        validatePath(file.path);
        if (seenPaths.has(file.path)) fail('RUNNER_ARTIFACT_PATH_DUPLICATE');
        seenPaths.add(file.path);
        if (!DIGEST.test(file.sha256 ?? '') || !Number.isSafeInteger(file.size) ||
            file.size < 0 || file.size > RUNNER_ARTIFACT_MAX_FILE_BYTES) fail('RUNNER_ARTIFACT_MANIFEST_FILE_INVALID');
        const key = baseKey(artifactDigest) + '/files/' + file.sha256;
        const bytes = await readObject(key, file.sha256, file.size, artifactDigest);
        totalBytes += bytes.byteLength;
        files.push({ ...file, bytes });
      }
      if (totalBytes !== manifest.totalBytes || totalBytes > RUNNER_ARTIFACT_MAX_TOTAL_BYTES) fail('RUNNER_ARTIFACT_TOTAL_SIZE_INVALID');
      return { artifactDigest, manifest: clone(manifest), files };
    },

    async has({ artifactDigest, jobId = null } = {}) {
      if (!DIGEST.test(artifactDigest ?? '')) return false;
      const row = storage.kv.get(rowKey(artifactDigest));
      return Boolean(row && row.projectId === projectId && (jobId === null || row.jobId === jobId));
    },

    async eraseMission({ missionId } = {}) {
      if (typeof missionId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{1,127}$/.test(missionId)) {
        fail('RUNNER_ARTIFACT_MISSION_ID_INVALID');
      }
      const rows = Array.from(storage.kv.list({ prefix: prefix + 'manifest:' }), ([key, value]) => ({ key, value }))
        .filter(item => item.value?.projectId === projectId && item.value?.missionId === missionId);
      let erased = 0, pending = 0;
      for (const item of rows) {
        const keys = Array.isArray(item.value.objectKeys) ? item.value.objectKeys : [item.value.manifestKey];
        let complete = true;
        for (const objectKey of [...new Set(keys)].filter(key => typeof key === 'string')) {
          try { await bucket.delete(objectKey); } catch { complete = false; }
        }
        if (!complete) { pending++; continue; }
        storage.kv.delete(item.key);
        erased++;
      }
      return { erased, pending };
    }
  });
}
