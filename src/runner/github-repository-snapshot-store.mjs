import { createHash } from 'node:crypto';

const PROJECT_ID = /^[a-f0-9]{32}$/;
const SNAPSHOT_ID = /^[a-f0-9-]{36}$/;
const PREFIX = 'nyaninja:github-repository-snapshot:v1:';
const BLOB_PREFIX = 'nyaninja:github-repository-snapshot-blob:v1:';
const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_FILES = 300;
const MAX_TOTAL_BYTES = 4 * 1024 * 1024;
const MAX_FILE_BYTES = 256 * 1024;

function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key =>
      JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}
function gitBlobSha(bytes, sha) {
  return createHash(sha.length === 64 ? 'sha256' : 'sha1')
    .update('blob ' + bytes.byteLength + '\\0')
    .update(bytes)
    .digest('hex');
}
function fileContentDigest(files) {
  return createHash('sha256').update(canonicalJson(files.map(file => ({
    path: file.path, sha: file.sha, sha256: file.sha256, size: file.size, mode: file.mode
  })))).digest('hex');
}
function validateMaterialization({ manifest, manifestSha256, materialization }) {
  if (!materialization || materialization.schema !== 'nyaninja/github-repository-materialization/v1' ||
      !['materialized', 'materialized_with_protected_exclusions'].includes(materialization.status) ||
      materialization.repository !== manifest.repository ||
      materialization.resolvedCommitSha !== manifest.resolvedCommitSha ||
      materialization.upstreamTreeSha !== manifest.upstreamTreeSha ||
      materialization.manifestSha256 !== manifestSha256 ||
      !/^[a-f0-9]{64}$/.test(materialization.contentDigest ?? '') ||
      !Array.isArray(materialization.files) || materialization.files.length !== manifest.files.length ||
      materialization.fileCount !== manifest.files.length || materialization.fileCount > MAX_FILES) {
    throw new Error('GITHUB_SNAPSHOT_MATERIALIZATION_INVALID');
  }
  const encoder = new TextEncoder();
  const prepared = [];
  let totalBytes = 0;
  for (let index = 0; index < manifest.files.length; index += 1) {
    const source = manifest.files[index];
    const file = materialization.files[index];
    if (!source || !file || file.path !== source.path || file.sha !== source.sha ||
        file.size !== source.size || file.mode !== (source.mode ?? '100644') ||
        typeof file.content !== 'string' || !/^[a-f0-9]{64}$/.test(file.sha256 ?? '')) {
      throw new Error('GITHUB_SNAPSHOT_MATERIALIZATION_FILE_INVALID');
    }
    const bytes = encoder.encode(file.content);
    if (bytes.byteLength !== file.size || bytes.byteLength > MAX_FILE_BYTES ||
        createHash('sha256').update(bytes).digest('hex') !== file.sha256 ||
        gitBlobSha(bytes, file.sha) !== file.sha.toLowerCase()) {
      throw new Error('GITHUB_SNAPSHOT_MATERIALIZATION_HASH_MISMATCH');
    }
    totalBytes += bytes.byteLength;
    if (totalBytes > MAX_TOTAL_BYTES) throw new Error('GITHUB_SNAPSHOT_MATERIALIZATION_SIZE_LIMIT_EXCEEDED');
    prepared.push({
      path: file.path, sha: file.sha, sha256: file.sha256,
      size: file.size, mode: file.mode, content: file.content
    });
  }
  if (materialization.totalBytes !== totalBytes ||
      materialization.contentDigest !== fileContentDigest(prepared)) {
    throw new Error('GITHUB_SNAPSHOT_MATERIALIZATION_DIGEST_MISMATCH');
  }
  return { files: prepared, totalBytes, contentDigest: materialization.contentDigest };
}

export function createGitHubRepositorySnapshotStore({ storage, now = () => Date.now() } = {}) {
  if (typeof storage?.transactionSync !== 'function' ||
      typeof storage?.kv?.get !== 'function' || typeof storage?.kv?.put !== 'function' ||
      typeof storage?.kv?.list !== 'function' || typeof now !== 'function') {
    throw new Error('GITHUB_SNAPSHOT_STORAGE_INVALID');
  }
  function recordKey(projectId, snapshotId) {
    return PREFIX + projectId + ':' + snapshotId;
  }
  function blobKey(projectId, snapshotId, sha) {
    return BLOB_PREFIX + projectId + ':' + snapshotId + ':' + sha;
  }
  return Object.freeze({
    put({ projectId, snapshotId, manifest, manifestSha256, materialization } = {}) {
      if (!PROJECT_ID.test(projectId ?? '') || !SNAPSHOT_ID.test(snapshotId ?? '') ||
          !manifest || manifest.schema !== 'nyaninja/github-repository-manifest/v1' ||
          manifest.provider !== 'github' || typeof manifest.repository !== 'string' ||
          !/^[a-f0-9]{40,64}$/i.test(manifest.resolvedCommitSha ?? '') ||
          !/^[a-f0-9]{40,64}$/i.test(manifest.upstreamTreeSha ?? '') ||
          !/^[a-f0-9]{64}$/.test(manifestSha256 ?? '') ||
          createHash('sha256').update(canonicalJson(manifest)).digest('hex') !== manifestSha256) {
        throw new Error('GITHUB_SNAPSHOT_INPUT_INVALID');
      }
      const serialized = JSON.stringify(manifest);
      if (new TextEncoder().encode(serialized).byteLength > MAX_MANIFEST_BYTES) {
        throw new Error('GITHUB_SNAPSHOT_MANIFEST_TOO_LARGE');
      }
      const prepared = materialization
        ? validateMaterialization({ manifest, manifestSha256, materialization })
        : null;
      const key = recordKey(projectId, snapshotId);
      const createdAt = now();
      const record = {
        schema: 'nyaninja/github-repository-snapshot-record/v1',
        projectId, snapshotId, manifestSha256,
        repository: manifest.repository,
        resolvedCommitSha: manifest.resolvedCommitSha,
        upstreamTreeSha: manifest.upstreamTreeSha,
        status: manifest.status,
        fileCount: manifest.fileCount,
        totalBytes: manifest.totalBytes,
        createdAt,
        materialization: prepared ? {
          status: materialization.status, contentDigest: prepared.contentDigest,
          fileCount: prepared.files.length, totalBytes: prepared.totalBytes,
          blobCount: new Set(prepared.files.map(file => file.sha)).size,
          materializedAt: createdAt
        } : { status: 'not_materialized', contentDigest: null, fileCount: 0, totalBytes: 0, blobCount: 0, materializedAt: null },
        manifest
      };
      storage.transactionSync(() => {
        if (storage.kv.get(key)) throw new Error('GITHUB_SNAPSHOT_ALREADY_EXISTS');
        if (prepared) {
          const seen = new Set();
          for (const file of prepared.files) {
            if (seen.has(file.sha)) continue;
            seen.add(file.sha);
            const key = blobKey(projectId, snapshotId, file.sha);
            storage.kv.put(key, {
              schema: 'nyaninja/github-repository-snapshot-blob/v1',
              projectId, snapshotId, sha: file.sha, sha256: file.sha256,
              size: file.size, content: file.content
            });
          }
        }
        storage.kv.put(key, record);
      });
      return {
        created: true, snapshotId, manifestSha256, repository: record.repository,
        resolvedCommitSha: record.resolvedCommitSha, status: record.status, createdAt,
        materialization: structuredClone(record.materialization)
      };
    },
    materialize({ projectId, snapshotId, materialization } = {}) {
      if (!PROJECT_ID.test(projectId ?? '') || !SNAPSHOT_ID.test(snapshotId ?? '')) {
        throw new Error('GITHUB_SNAPSHOT_INPUT_INVALID');
      }
      const key = recordKey(projectId, snapshotId);
      const record = storage.kv.get(key);
      if (!record || record.schema !== 'nyaninja/github-repository-snapshot-record/v1' ||
          record.projectId !== projectId || record.snapshotId !== snapshotId) {
        throw new Error('GITHUB_SNAPSHOT_NOT_FOUND');
      }
      if (['materialized', 'materialized_with_protected_exclusions'].includes(record.materialization?.status)) {
        if (record.materialization.contentDigest === materialization?.contentDigest) {
          return {
            materialized: false, idempotent: true, snapshotId,
            contentDigest: record.materialization.contentDigest,
            materialization: structuredClone(record.materialization)
          };
        }
        throw new Error('GITHUB_SNAPSHOT_MATERIALIZATION_CONFLICT');
      }
      const prepared = validateMaterialization({
        manifest: record.manifest, manifestSha256: record.manifestSha256, materialization
      });
      const materializedAt = now();
      const nextRecord = {
        ...record,
        materialization: {
          status: materialization.status, contentDigest: prepared.contentDigest,
          fileCount: prepared.files.length, totalBytes: prepared.totalBytes,
          blobCount: new Set(prepared.files.map(file => file.sha)).size,
          materializedAt
        }
      };
      storage.transactionSync(() => {
        const current = storage.kv.get(key);
        if (!current || current.schema !== 'nyaninja/github-repository-snapshot-record/v1' ||
            current.projectId !== projectId || current.snapshotId !== snapshotId) {
          throw new Error('GITHUB_SNAPSHOT_NOT_FOUND');
        }
        if (current.materialization?.status !== 'not_materialized') {
          if (current.materialization?.contentDigest === prepared.contentDigest) return;
          throw new Error('GITHUB_SNAPSHOT_MATERIALIZATION_CONFLICT');
        }
        const seen = new Set();
        for (const file of prepared.files) {
          if (seen.has(file.sha)) continue;
          seen.add(file.sha);
          storage.kv.put(blobKey(projectId, snapshotId, file.sha), {
            schema: 'nyaninja/github-repository-snapshot-blob/v1',
            projectId, snapshotId, sha: file.sha, sha256: file.sha256,
            size: file.size, content: file.content
          });
        }
        storage.kv.put(key, nextRecord);
      });
      return {
        materialized: true, idempotent: false, snapshotId,
        contentDigest: prepared.contentDigest,
        materialization: structuredClone(nextRecord.materialization)
      };
    },
    get({ projectId, snapshotId } = {}) {
      if (!PROJECT_ID.test(projectId ?? '') || !SNAPSHOT_ID.test(snapshotId ?? '')) return null;
      const record = storage.kv.get(recordKey(projectId, snapshotId));
      if (!record || record.schema !== 'nyaninja/github-repository-snapshot-record/v1' ||
          record.projectId !== projectId || record.snapshotId !== snapshotId) return null;
      return structuredClone(record);
    },
    readMaterializedSnapshot({ projectId, snapshotId } = {}) {
      if (!PROJECT_ID.test(projectId ?? '') || !SNAPSHOT_ID.test(snapshotId ?? '')) return null;
      const record = storage.kv.get(recordKey(projectId, snapshotId));
      if (!record || record.schema !== 'nyaninja/github-repository-snapshot-record/v1' ||
          record.projectId !== projectId || record.snapshotId !== snapshotId) return null;
      if (!['materialized', 'materialized_with_protected_exclusions'].includes(record.materialization?.status)) {
        throw new Error('GITHUB_SNAPSHOT_NOT_MATERIALIZED');
      }
      if (createHash('sha256').update(canonicalJson(record.manifest)).digest('hex') !== record.manifestSha256) {
        throw new Error('GITHUB_SNAPSHOT_MANIFEST_CORRUPT');
      }
      const encoder = new TextEncoder();
      const files = record.manifest.files.map(source => {
        const blob = storage.kv.get(blobKey(projectId, snapshotId, source.sha));
        if (!blob || blob.schema !== 'nyaninja/github-repository-snapshot-blob/v1' ||
            blob.projectId !== projectId || blob.snapshotId !== snapshotId ||
            blob.sha !== source.sha || typeof blob.content !== 'string') {
          throw new Error('GITHUB_SNAPSHOT_BLOB_MISSING');
        }
        const bytes = encoder.encode(blob.content);
        if (bytes.byteLength !== source.size || blob.size !== source.size ||
            createHash('sha256').update(bytes).digest('hex') !== blob.sha256 ||
            gitBlobSha(bytes, source.sha) !== source.sha.toLowerCase()) {
          throw new Error('GITHUB_SNAPSHOT_BLOB_CORRUPT');
        }
        return {
          path: source.path, sha: source.sha, sha256: blob.sha256,
          size: source.size, mode: source.mode ?? '100644', content: blob.content
        };
      });
      const contentDigest = fileContentDigest(files);
      const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
      if (contentDigest !== record.materialization.contentDigest ||
          totalBytes !== record.materialization.totalBytes || files.length !== record.materialization.fileCount) {
        throw new Error('GITHUB_SNAPSHOT_MATERIALIZATION_DIGEST_MISMATCH');
      }
      return Object.freeze({
        projectId, snapshotId, manifestSha256: record.manifestSha256,
        contentDigest, repository: record.repository,
        resolvedCommitSha: record.resolvedCommitSha, upstreamTreeSha: record.upstreamTreeSha,
        fileCount: files.length, totalBytes,
        manifest: structuredClone(record.manifest),
        files: Object.freeze(files.map(file => Object.freeze(file)))
      });
    },
    list({ projectId, limit = 20 } = {}) {
      if (!PROJECT_ID.test(projectId ?? '') || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
        throw new Error('GITHUB_SNAPSHOT_LIST_INPUT_INVALID');
      }
      const rows = storage.kv.list({ prefix: PREFIX + projectId + ':' });
      return [...rows.values()]
        .filter(record => record?.schema === 'nyaninja/github-repository-snapshot-record/v1' && record.projectId === projectId)
        .sort((a, b) => b.createdAt - a.createdAt || a.snapshotId.localeCompare(b.snapshotId))
        .slice(0, limit)
        .map(record => ({
          snapshotId: record.snapshotId, repository: record.repository,
          resolvedCommitSha: record.resolvedCommitSha, upstreamTreeSha: record.upstreamTreeSha,
          manifestSha256: record.manifestSha256, status: record.status,
          fileCount: record.fileCount, totalBytes: record.totalBytes, createdAt: record.createdAt,
          materializationStatus: record.materialization?.status ?? 'not_materialized',
          contentDigest: record.materialization?.contentDigest ?? null
        }));
    }
  });
}
