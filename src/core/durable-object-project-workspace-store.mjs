import { createHash } from 'node:crypto';
import { authorizeProjectWorkspaceWrite, normalizeProjectPath, isSensitiveProjectPath, WRITE_POLICY_SCHEMA } from '../policy/write-scope.mjs';
import { USER_PROJECT_WRITE_PATHS } from '../policy/project-workspace-paths.mjs';
import { locateUniqueExactMatch } from './exact-edit-match.mjs';

const clone = value => structuredClone(value);
const sha256 = value => createHash('sha256').update(value).digest('hex');
const MAX_FILE_BYTES = 256 * 1024;
const MAX_FILES = 300;
const MAX_BLOB_BYTES = 16 * 1024 * 1024;
const MAX_EXECUTION_SNAPSHOT_BYTES = 4 * 1024 * 1024;
const MAX_REVISION_EVENTS = 5000;
const MAX_EDIT_BATCH = 24;
const DEFAULT_WRITE_PATHS = USER_PROJECT_WRITE_PATHS;
const fail = code => { throw new Error(code); };

function validateStorage(storage) {
  if (typeof storage?.transactionSync !== 'function' ||
      typeof storage?.kv?.get !== 'function' ||
      typeof storage?.kv?.put !== 'function' ||
      typeof storage?.kv?.list !== 'function') fail('PROJECT_WORKSPACE_STORAGE_INVALID');
}
function validatePath(input) {
  const path = normalizeProjectPath(input);
  if (isSensitiveProjectPath(path)) fail('PROJECT_WORKSPACE_SENSITIVE_PATH_DENIED');
  return path;
}
function encoded(path) { return encodeURIComponent(path); }
function validateExpected(value) {
  if (value !== null && (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value))) {
    fail('PROJECT_WORKSPACE_EXPECTED_HASH_INVALID');
  }
}
function validateContent(value) {
  if (typeof value !== 'string' || value.includes('\0')) fail('PROJECT_WORKSPACE_CONTENT_INVALID');
  const bytes = new TextEncoder().encode(value).byteLength;
  if (bytes > MAX_FILE_BYTES) fail('PROJECT_WORKSPACE_FILE_TOO_LARGE');
  return bytes;
}

/**
 * Durable, content-addressed project files in the existing per-project SQLite DO.
 * Every mutation is CAS-bound and keeps immutable blobs plus per-file history.
 */
export function createDurableObjectProjectWorkspaceStore({ storage, prefix = 'nyaninja:workspace:', missionRunLeasePrefix = 'nyaninja:mission-run-lease:' } = {}) {
  validateStorage(storage);
  if (typeof prefix !== 'string' || !prefix.trim() || prefix.length > 140) fail('PROJECT_WORKSPACE_PREFIX_INVALID');
  const key = suffix => prefix + suffix;
  const missionLeaseKey = missionId => missionRunLeasePrefix + sha256(missionId);
  const assertMissionFence = (fence, now = Date.now()) => {
    if (!fence || typeof fence !== 'object' || Array.isArray(fence) ||
        typeof fence.missionId !== 'string' || typeof fence.runId !== 'string' ||
        typeof fence.attemptId !== 'string' || !Number.isSafeInteger(fence.generation) ||
        !Number.isFinite(now)) fail('MISSION_RUN_FENCE_REQUIRED');
    const lease = storage.kv.get(missionLeaseKey(fence.missionId));
    const leaseExpiresAt = Date.parse(lease?.leaseExpiresAt ?? '');
    if (!lease || lease.status !== 'running' || lease.runId !== fence.runId ||
        lease.attemptId !== fence.attemptId || lease.generation !== fence.generation ||
        !Number.isFinite(leaseExpiresAt) || leaseExpiresAt <= now) fail('MISSION_RUN_LEASE_LOST');
  };
  const fileKey = path => key('file:' + encoded(path));
  const blobKey = digest => key('blob:' + digest);
  const historyPrefix = path => key('history:' + encoded(path) + ':');
  const historyKey = (path, version) => historyPrefix(path) + String(version).padStart(8, '0');
  const revisionKey = seq => key('revision:' + String(seq).padStart(8, '0'));
  const metaKey = key('meta');
  const snapshotKey = snapshotId => key('execution-snapshot:' + snapshotId);
  const readBlob = digest => {
    const blob = storage.kv.get(blobKey(digest));
    if (typeof blob !== 'string' || sha256(blob) !== digest) fail('PROJECT_WORKSPACE_BLOB_CORRUPT');
    return blob;
  };
  const writeAuthorization = (path, allowedWritePaths) => {
    const policy = { schema: WRITE_POLICY_SCHEMA, allowedWritePaths: allowedWritePaths ?? DEFAULT_WRITE_PATHS };
    const decision = authorizeProjectWorkspaceWrite(path, policy);
    if (!decision.allowed) fail('PROJECT_WORKSPACE_WRITE_DENIED:' + decision.reason);
    return decision;
  };
  return Object.freeze({
    async listFiles() {
      const rows = storage.kv.list({ prefix: key('file:') });
      return Array.from(rows, ([, row]) => row).filter(row => row && row.deleted !== true)
        .map(row => ({ path: row.path, sha256: row.sha256, size: row.size, version: row.version, updatedAt: row.updatedAt }))
        .sort((a, b) => a.path.localeCompare(b.path));
    },
    async readFile({ path, offset = 0, maxChars = 12000 } = {}) {
      const normalized = validatePath(path);
      if (!Number.isSafeInteger(offset) || offset < 0 ||
          !Number.isSafeInteger(maxChars) || maxChars < 1 || maxChars > 24000) fail('PROJECT_WORKSPACE_READ_RANGE_INVALID');
      const row = storage.kv.get(fileKey(normalized));
      if (!row || row.deleted) return null;
      const content = readBlob(row.sha256);
      return {
        path: normalized, sha256: row.sha256, size: row.size, version: row.version,
        content: content.slice(offset, offset + maxChars),
        offset, nextOffset: offset + maxChars < content.length ? offset + maxChars : null,
        totalChars: content.length
      };
    },
    async writeFile({ path, content, mode = 'replace', expectedSha256 = null, allowedWritePaths = DEFAULT_WRITE_PATHS, missionRunFence = null } = {}) {
      const normalized = validatePath(path);
      writeAuthorization(normalized, allowedWritePaths);
      const size = validateContent(content);
      if (!['create', 'replace'].includes(mode)) fail('PROJECT_WORKSPACE_WRITE_MODE_INVALID');
      validateExpected(expectedSha256);
      const digest = sha256(content);
      let result;
      storage.transactionSync(() => {
        if (missionRunFence) assertMissionFence(missionRunFence);
        const current = storage.kv.get(fileKey(normalized));
        const exists = Boolean(current && !current.deleted);
        if (mode === 'create' && exists) fail('PROJECT_WORKSPACE_FILE_ALREADY_EXISTS');
        if (mode === 'replace' && !exists) fail('PROJECT_WORKSPACE_FILE_NOT_FOUND');
        if ((exists ? current.sha256 : null) !== expectedSha256) fail('PROJECT_WORKSPACE_CONCURRENT_MODIFICATION');
        const meta = storage.kv.get(metaKey) ?? { revision: 0, fileCount: 0, blobBytes: 0 };
        if (meta.revision >= MAX_REVISION_EVENTS) fail('PROJECT_WORKSPACE_REVISION_LIMIT');
        if (!exists && meta.fileCount >= MAX_FILES) fail('PROJECT_WORKSPACE_FILE_COUNT_LIMIT');
        if (storage.kv.get(blobKey(digest)) === undefined) {
          if (meta.blobBytes + size > MAX_BLOB_BYTES) fail('PROJECT_WORKSPACE_STORAGE_QUOTA');
          storage.kv.put(blobKey(digest), content);
          meta.blobBytes += size;
        }
        const version = (current?.version ?? 0) + 1;
        const updatedAt = new Date().toISOString();
        const row = { path: normalized, sha256: digest, size, version, updatedAt, deleted: false };
        const event = { seq: meta.revision + 1, type: exists ? 'file.replaced' : 'file.created', path: normalized, version, previousSha256: current?.sha256 ?? null, sha256: digest, occurredAt: updatedAt };
        storage.kv.put(fileKey(normalized), row);
        storage.kv.put(historyKey(normalized, version), { ...row, blobKey: blobKey(digest) });
        storage.kv.put(revisionKey(event.seq), event);
        meta.revision = event.seq;
        if (!exists) meta.fileCount += 1;
        storage.kv.put(metaKey, meta);
        result = { ...row, created: !exists, revision: event.seq };
      });
      return clone(result);
    },
    async importRepositorySnapshot({
      projectId, snapshotId, repository, commitSha, treeSha, manifestSha256,
      importId, expectedRevision = 0, files
    } = {}) {
      if (typeof projectId !== 'string' || !projectId.trim() || projectId.length > 128 ||
          typeof snapshotId !== 'string' || !/^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.test(snapshotId) ||
          typeof repository !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository) ||
          typeof commitSha !== 'string' || !/^[a-f0-9]{40}$/.test(commitSha) ||
          typeof treeSha !== 'string' || !/^[a-f0-9]{40}$/.test(treeSha) ||
          typeof manifestSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(manifestSha256) ||
          typeof importId !== 'string' || !/^[a-f0-9]{64}$/.test(importId) ||
          !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
        fail('PROJECT_WORKSPACE_REPOSITORY_IMPORT_IDENTITY_INVALID');
      }
      if (!Array.isArray(files) || files.length < 1 || files.length > MAX_FILES) {
        fail('PROJECT_WORKSPACE_REPOSITORY_IMPORT_FILE_SET_INVALID');
      }
      const seen = new Set();
      let totalBytes = 0;
      const normalizedFiles = files.map(file => {
        if (!file || typeof file !== 'object' || Array.isArray(file)) {
          fail('PROJECT_WORKSPACE_REPOSITORY_IMPORT_FILE_INVALID');
        }
        const path = validatePath(file.path);
        writeAuthorization(path, DEFAULT_WRITE_PATHS);
        const folded = path.toLocaleLowerCase('en-US');
        if (seen.has(folded)) fail('PROJECT_WORKSPACE_REPOSITORY_IMPORT_PATH_COLLISION');
        seen.add(folded);
        const size = validateContent(file.content);
        totalBytes += size;
        if (totalBytes > MAX_EXECUTION_SNAPSHOT_BYTES) {
          fail('PROJECT_WORKSPACE_REPOSITORY_IMPORT_SNAPSHOT_TOO_LARGE');
        }
        return { path, content: file.content, size, sha256: sha256(file.content) };
      }).sort((a, b) => a.path.localeCompare(b.path));
      const identity = { projectId, snapshotId, repository, commitSha, treeSha, manifestSha256 };
      const importKey = key('repository-import:' + importId);
      let result;
      storage.transactionSync(() => {
        const prior = storage.kv.get(importKey);
        if (prior !== undefined) {
          if (JSON.stringify(prior.identity) !== JSON.stringify(identity) ||
              prior.receipt?.importId !== importId ||
              sha256(JSON.stringify(Object.fromEntries(Object.entries(prior.receipt).filter(([name]) => name !== 'receiptSha256')))) !== prior.receipt.receiptSha256) {
            fail('PROJECT_WORKSPACE_REPOSITORY_IMPORT_IDEMPOTENCY_CONFLICT');
          }
          result = { ...clone(prior.receipt), replayed: true };
          return;
        }
        const meta = storage.kv.get(metaKey) ?? { revision: 0, fileCount: 0, blobBytes: 0 };
        if (meta.revision !== expectedRevision) fail('PROJECT_WORKSPACE_CONCURRENT_MODIFICATION');
        if (meta.revision !== 0 || meta.fileCount !== 0) {
          fail('PROJECT_WORKSPACE_REPOSITORY_IMPORT_REQUIRES_EMPTY_WORKSPACE');
        }
        if (meta.repositoryImportPending && meta.repositoryImportPending !== importId) {
          fail('PROJECT_WORKSPACE_REPOSITORY_IMPORT_VERIFICATION_PENDING');
        }
        meta.repositoryImportPending = importId;
        if (meta.revision + normalizedFiles.length > MAX_REVISION_EVENTS) {
          fail('PROJECT_WORKSPACE_REVISION_LIMIT');
        }
        let additionalBlobBytes = 0;
        for (const file of normalizedFiles) {
          if (storage.kv.get(fileKey(file.path)) !== undefined) {
            fail('PROJECT_WORKSPACE_REPOSITORY_IMPORT_WORKSPACE_NOT_EMPTY');
          }
          if (storage.kv.get(blobKey(file.sha256)) === undefined) additionalBlobBytes += file.size;
        }
        if (meta.blobBytes + additionalBlobBytes > MAX_BLOB_BYTES) {
          fail('PROJECT_WORKSPACE_STORAGE_QUOTA');
        }
        const importedAt = new Date().toISOString();
        const imported = [];
        for (const file of normalizedFiles) {
          if (storage.kv.get(blobKey(file.sha256)) === undefined) {
            storage.kv.put(blobKey(file.sha256), file.content);
            meta.blobBytes += file.size;
          }
          const version = 1;
          const revision = meta.revision + 1;
          const row = { path: file.path, sha256: file.sha256, size: file.size, version, updatedAt: importedAt, deleted: false };
          const event = {
            seq: revision, type: 'repository.snapshot.imported', path: file.path, version,
            previousSha256: null, sha256: file.sha256, importId, snapshotId,
            repository, commitSha, manifestSha256, occurredAt: importedAt
          };
          storage.kv.put(fileKey(file.path), row);
          storage.kv.put(historyKey(file.path, version), { ...row, blobKey: blobKey(file.sha256) });
          storage.kv.put(revisionKey(revision), event);
          meta.revision = revision;
          imported.push({ path: file.path, sha256: file.sha256, size: file.size, version, revision });
        }
        meta.fileCount = normalizedFiles.length;
        storage.kv.put(metaKey, meta);
        const receiptBody = {
          schema: 'nyaninja/project-repository-import-receipt/v1',
          status: 'imported', importId, ...identity, previousRevision: expectedRevision,
          revision: meta.revision, importedAt, totalBytes, files: imported
        };
        const receipt = { ...receiptBody, receiptSha256: sha256(JSON.stringify(receiptBody)) };
        storage.kv.put(importKey, { identity, receipt });
        result = receipt;
      });
      return clone(result);
    },
    async getRepositoryImportReceipt({ importId } = {}) {
      if (typeof importId !== 'string' || !/^[a-f0-9]{64}$/.test(importId)) {
        fail('PROJECT_WORKSPACE_REPOSITORY_IMPORT_ID_INVALID');
      }
      const record = storage.kv.get(key('repository-import:' + importId));
      if (record === undefined) return null;
      const receipt = record.receipt;
      if (!receipt || receipt.importId !== importId ||
          sha256(JSON.stringify(Object.fromEntries(Object.entries(receipt).filter(([name]) => name !== 'receiptSha256')))) !== receipt.receiptSha256) {
        fail('PROJECT_WORKSPACE_REPOSITORY_IMPORT_RECEIPT_CORRUPT');
      }
      for (const file of receipt.files) {
        const history = storage.kv.get(historyKey(file.path, file.version));
        if (!history || history.sha256 !== file.sha256 || history.size !== file.size) {
          fail('PROJECT_WORKSPACE_REPOSITORY_IMPORT_FILE_RECEIPT_MISMATCH');
        }
        const content = readBlob(file.sha256);
        if (new TextEncoder().encode(content).byteLength !== file.size || sha256(content) !== file.sha256) {
          fail('PROJECT_WORKSPACE_REPOSITORY_IMPORT_FILE_RECEIPT_MISMATCH');
        }
      }
      return clone(receipt);
    },
    async verifyRepositoryImportReceipt({ importId } = {}) {
      const receipt = await this.getRepositoryImportReceipt({ importId });
      if (!receipt) fail('PROJECT_WORKSPACE_REPOSITORY_IMPORT_RECEIPT_MISSING');
      const importKey = key('repository-import:' + importId);
      let verification;
      storage.transactionSync(() => {
        const record = storage.kv.get(importKey);
        if (!record || record.receipt?.receiptSha256 !== receipt.receiptSha256) {
          fail('PROJECT_WORKSPACE_REPOSITORY_IMPORT_RECEIPT_CHANGED');
        }
        if (record.verification?.status === 'verified' &&
            record.verification.receiptSha256 === receipt.receiptSha256) {
          verification = clone(record.verification);
          return;
        }
        const meta = storage.kv.get(metaKey) ?? { revision: 0, fileCount: 0, blobBytes: 0 };
        if (meta.repositoryImportPending !== importId) {
          fail('PROJECT_WORKSPACE_REPOSITORY_IMPORT_VERIFICATION_PENDING');
        }
        if (meta.revision !== receipt.revision || meta.fileCount !== receipt.files.length) {
          fail('PROJECT_WORKSPACE_REPOSITORY_IMPORT_READBACK_MISMATCH');
        }
        for (const file of receipt.files) {
          const current = storage.kv.get(fileKey(file.path));
          if (!current || current.deleted === true || current.sha256 !== file.sha256 ||
              current.size !== file.size || current.version !== file.version) {
            fail('PROJECT_WORKSPACE_REPOSITORY_IMPORT_READBACK_MISMATCH');
          }
        }
        verification = {
          schema: 'nyaninja/project-repository-import-verification/v1',
          status: 'verified', importId, receiptSha256: receipt.receiptSha256,
          verifiedAt: new Date().toISOString()
        };
        record.verification = verification;
        storage.kv.put(importKey, record);
        meta.repositoryImportPending = null;
        storage.kv.put(metaKey, meta);
      });
      return { receipt, verification: clone(verification) };
    },
    async getRepairApplication({ actionDigest } = {}) {
      if (typeof actionDigest !== 'string' || !/^[a-f0-9]{64}$/.test(actionDigest)) {
        fail('PROJECT_WORKSPACE_REPAIR_IDENTITY_INVALID');
      }
      const record = storage.kv.get(key('repair-apply:' + actionDigest));
      if (record === undefined) return null;
      if (record.actionDigest !== actionDigest || !record.receipt || record.receipt.actionDigest !== actionDigest) {
        fail('PROJECT_WORKSPACE_REPAIR_RECEIPT_CORRUPT');
      }
      return clone(record.receipt);
    },
    async applyRepairEdits({ expectedRevision, edits, actionDigest, capsuleSha256, candidateId, allowedWritePaths = DEFAULT_WRITE_PATHS } = {}) {
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) fail('PROJECT_WORKSPACE_REPAIR_REVISION_INVALID');
      if (typeof actionDigest !== 'string' || !/^[a-f0-9]{64}$/.test(actionDigest) ||
          typeof capsuleSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(capsuleSha256) ||
          typeof candidateId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(candidateId)) {
        fail('PROJECT_WORKSPACE_REPAIR_IDENTITY_INVALID');
      }
      if (!Array.isArray(edits) || edits.length < 1 || edits.length > 12) fail('PROJECT_WORKSPACE_REPAIR_EDIT_SET_INVALID');
      const normalizedEdits = edits.map(edit => {
        if (!edit || typeof edit !== 'object' || Array.isArray(edit)) fail('PROJECT_WORKSPACE_REPAIR_EDIT_INVALID');
        const path = validatePath(edit.path);
        writeAuthorization(path, allowedWritePaths);
        validateExpected(edit.expectedSha256);
        if (typeof edit.find !== 'string' || !edit.find.length || typeof edit.replace !== 'string') {
          fail('PROJECT_WORKSPACE_REPAIR_EDIT_INVALID');
        }
        validateContent(edit.find);
        validateContent(edit.replace);
        return { path, expectedSha256: edit.expectedSha256, find: edit.find, replace: edit.replace };
      });
      const applyKey = key('repair-apply:' + actionDigest);
      let result;
      storage.transactionSync(() => {
        const prior = storage.kv.get(applyKey);
        if (prior !== undefined) {
          if (prior.actionDigest !== actionDigest || prior.capsuleSha256 !== capsuleSha256 ||
              prior.candidateId !== candidateId) fail('PROJECT_WORKSPACE_REPAIR_IDEMPOTENCY_CONFLICT');
          result = { ...clone(prior.receipt), replayed: true };
          return;
        }
        const meta = storage.kv.get(metaKey) ?? { revision: 0, fileCount: 0, blobBytes: 0 };
        if (meta.revision !== expectedRevision) fail('PROJECT_WORKSPACE_CONCURRENT_MODIFICATION');
        const originals = new Map();
        const outputs = new Map();
        for (const edit of normalizedEdits) {
          const current = storage.kv.get(fileKey(edit.path));
          if (!current || current.deleted) fail('PROJECT_WORKSPACE_FILE_NOT_FOUND');
          if (current.sha256 !== edit.expectedSha256) fail('PROJECT_WORKSPACE_CONCURRENT_MODIFICATION');
          if (!originals.has(edit.path)) {
            const content = readBlob(current.sha256);
            originals.set(edit.path, current);
            outputs.set(edit.path, content);
          }
          const source = outputs.get(edit.path);
          const located = locateUniqueExactMatch(source, edit.find);
          if (located.status !== 'unique') fail('PROJECT_WORKSPACE_REPAIR_EDIT_NOT_UNIQUE');
          outputs.set(edit.path, source.slice(0, located.index) + edit.replace + source.slice(located.index + edit.find.length));
        }
        const changed = [];
        for (const [path, content] of outputs) {
          const size = validateContent(content);
          const previous = originals.get(path);
          const digest = sha256(content);
          if (digest === previous.sha256) fail('PROJECT_WORKSPACE_REPAIR_NOOP');
          changed.push({ path, content, size, sha256: digest, previous });
        }
        if (meta.revision + changed.length > MAX_REVISION_EVENTS) fail('PROJECT_WORKSPACE_REVISION_LIMIT');
        let additionalBlobBytes = 0;
        for (const file of changed) {
          if (storage.kv.get(blobKey(file.sha256)) === undefined) additionalBlobBytes += file.size;
        }
        if (meta.blobBytes + additionalBlobBytes > MAX_BLOB_BYTES) fail('PROJECT_WORKSPACE_STORAGE_QUOTA');
        const appliedAt = new Date().toISOString();
        const files = [];
        for (const file of changed) {
          if (storage.kv.get(blobKey(file.sha256)) === undefined) {
            storage.kv.put(blobKey(file.sha256), file.content);
            meta.blobBytes += file.size;
          }
          const version = file.previous.version + 1;
          const revision = meta.revision + 1;
          const row = { path: file.path, sha256: file.sha256, size: file.size, version, updatedAt: appliedAt, deleted: false };
          const event = {
            seq: revision, type: 'repair.candidate.applied', path: file.path, version,
            previousSha256: file.previous.sha256, sha256: file.sha256, actionDigest,
            capsuleSha256, candidateId, occurredAt: appliedAt
          };
          storage.kv.put(fileKey(file.path), row);
          storage.kv.put(historyKey(file.path, version), { ...row, blobKey: blobKey(file.sha256) });
          storage.kv.put(revisionKey(revision), event);
          meta.revision = revision;
          files.push({ path: file.path, sha256: file.sha256, previousSha256: file.previous.sha256, version, revision });
        }
        storage.kv.put(metaKey, meta);
        const receipt = {
          status: 'applied', actionDigest, capsuleSha256, candidateId,
          previousRevision: expectedRevision, revision: meta.revision, appliedAt, files
        };
        storage.kv.put(applyKey, { actionDigest, capsuleSha256, candidateId, receipt });
        result = receipt;
      });
      return clone(result);
    },
    /**
     * Atomic multi-file CAS batch (create/replace/delete). Every expected hash, the policy,
     * file-count, revision and blob limits are checked inside one storage transaction before
     * anything is written; any failure rolls the whole batch back.
     */
    async applyEdits({ batchId, edits, expectedRevision = null, allowedWritePaths = DEFAULT_WRITE_PATHS, missionRunFence = null } = {}) {
      if (typeof batchId !== 'string' || !/^[a-f0-9]{32}$/.test(batchId)) fail('PROJECT_WORKSPACE_EDIT_BATCH_ID_INVALID');
      if (expectedRevision !== null && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)) fail('PROJECT_WORKSPACE_EXPECTED_REVISION_INVALID');
      if (!Array.isArray(edits) || edits.length < 1 || edits.length > MAX_EDIT_BATCH) fail('PROJECT_WORKSPACE_EDIT_BATCH_INVALID');
      const seen = new Set();
      const normalized = edits.map(edit => {
        if (!edit || typeof edit !== 'object' || Array.isArray(edit)) fail('PROJECT_WORKSPACE_EDIT_INVALID');
        const path = validatePath(edit.path);
        writeAuthorization(path, allowedWritePaths);
        if (seen.has(path)) fail('PROJECT_WORKSPACE_EDIT_DUPLICATE_PATH');
        seen.add(path);
        if (!['create', 'replace', 'delete'].includes(edit.op)) fail('PROJECT_WORKSPACE_EDIT_OP_INVALID');
        validateExpected(edit.expectedSha256);
        if ((edit.op === 'create') !== (edit.expectedSha256 === null)) fail('PROJECT_WORKSPACE_EXPECTED_HASH_INVALID');
        if (edit.op === 'delete') return { path, op: 'delete', expectedSha256: edit.expectedSha256 };
        const size = validateContent(edit.content);
        return { path, op: edit.op, expectedSha256: edit.expectedSha256, content: edit.content, size, sha256: sha256(edit.content) };
      });
      const batchKey = key('edit-batch:' + batchId);
      const editsDigest = sha256(JSON.stringify(normalized.map(({ path, op, expectedSha256, sha256: digest = null }) => [path, op, expectedSha256, digest])));
      let result;
      storage.transactionSync(() => {
        if (missionRunFence) assertMissionFence(missionRunFence);
        const prior = storage.kv.get(batchKey);
        if (prior !== undefined) {
          if (prior.editsDigest !== editsDigest) fail('PROJECT_WORKSPACE_EDIT_BATCH_ID_CONFLICT');
          result = { ...clone(prior.receipt), replayed: true };
          return;
        }
        const meta = storage.kv.get(metaKey) ?? { revision: 0, fileCount: 0, blobBytes: 0 };
        if (expectedRevision !== null && meta.revision !== expectedRevision) fail('PROJECT_WORKSPACE_CONCURRENT_MODIFICATION');
        const currents = normalized.map(edit => {
          const current = storage.kv.get(fileKey(edit.path));
          const exists = Boolean(current && !current.deleted);
          if (edit.op === 'create' && exists) fail('PROJECT_WORKSPACE_FILE_ALREADY_EXISTS');
          if (edit.op !== 'create' && !exists) fail('PROJECT_WORKSPACE_FILE_NOT_FOUND');
          if ((exists ? current.sha256 : null) !== edit.expectedSha256) fail('PROJECT_WORKSPACE_CONCURRENT_MODIFICATION');
          return current ?? null;
        });
        if (meta.revision + normalized.length > MAX_REVISION_EVENTS) fail('PROJECT_WORKSPACE_REVISION_LIMIT');
        const creates = normalized.filter(edit => edit.op === 'create').length;
        const deletes = normalized.filter(edit => edit.op === 'delete').length;
        if (creates > deletes && meta.fileCount + creates - deletes > MAX_FILES) fail('PROJECT_WORKSPACE_FILE_COUNT_LIMIT');
        const newBlobs = new Map();
        for (const edit of normalized) {
          if (edit.op !== 'delete' && !newBlobs.has(edit.sha256) && storage.kv.get(blobKey(edit.sha256)) === undefined) newBlobs.set(edit.sha256, edit);
        }
        const additional = [...newBlobs.values()].reduce((sum, edit) => sum + edit.size, 0);
        if (meta.blobBytes + additional > MAX_BLOB_BYTES) fail('PROJECT_WORKSPACE_STORAGE_QUOTA');
        const appliedAt = new Date().toISOString();
        const previousRevision = meta.revision;
        const files = [];
        for (const [digest, edit] of newBlobs) storage.kv.put(blobKey(digest), edit.content);
        meta.blobBytes += additional;
        normalized.forEach((edit, index) => {
          const current = currents[index];
          const version = (current?.version ?? 0) + 1;
          const seq = meta.revision + 1;
          const deleted = edit.op === 'delete';
          const row = deleted
            ? { path: edit.path, sha256: current.sha256, size: current.size, version, updatedAt: appliedAt, deleted: true }
            : { path: edit.path, sha256: edit.sha256, size: edit.size, version, updatedAt: appliedAt, deleted: false };
          const type = edit.op === 'create' ? 'file.created' : deleted ? 'file.deleted' : 'file.replaced';
          storage.kv.put(fileKey(edit.path), row);
          storage.kv.put(historyKey(edit.path, version), { ...row, blobKey: blobKey(row.sha256) });
          storage.kv.put(revisionKey(seq), { seq, type, path: edit.path, version, previousSha256: current && !current.deleted ? current.sha256 : null,
            sha256: deleted ? null : edit.sha256, batchId, occurredAt: appliedAt });
          meta.revision = seq;
          files.push({ path: edit.path, op: edit.op, previousSha256: edit.expectedSha256, sha256: deleted ? null : edit.sha256,
            size: deleted ? 0 : edit.size, version, revision: seq });
        });
        meta.fileCount = Math.max(0, meta.fileCount + creates - deletes);
        storage.kv.put(metaKey, meta);
        const receipt = { status: 'applied', batchId, editsDigest, previousRevision, revision: meta.revision, appliedAt, files };
        storage.kv.put(batchKey, { batchId, editsDigest, receipt });
        result = receipt;
      });
      return clone(result);
    },
    async appendFile({ path, content, expectedSha256, allowedWritePaths = DEFAULT_WRITE_PATHS, missionRunFence = null } = {}) {
      const normalized = validatePath(path);
      writeAuthorization(normalized, allowedWritePaths);
      validateContent(content);
      validateExpected(expectedSha256);
      const current = storage.kv.get(fileKey(normalized));
      if (!current || current.deleted) fail('PROJECT_WORKSPACE_FILE_NOT_FOUND');
      if (current.sha256 !== expectedSha256) fail('PROJECT_WORKSPACE_CONCURRENT_MODIFICATION');
      const combined = readBlob(current.sha256) + content;
      const size = validateContent(combined);
      return this.writeFile({ path: normalized, content: combined, mode: 'replace', expectedSha256, allowedWritePaths, missionRunFence });
    },
    async readFileVersion({ path, version, offset = 0, maxChars = 12000 } = {}) {
      const normalized = validatePath(path);
      if (!Number.isSafeInteger(version) || version < 1 ||
          !Number.isSafeInteger(offset) || offset < 0 ||
          !Number.isSafeInteger(maxChars) || maxChars < 1 || maxChars > 24000) fail('PROJECT_WORKSPACE_READ_RANGE_INVALID');
      const history = storage.kv.get(historyKey(normalized, version));
      if (!history || history.deleted) return null;
      const content = readBlob(history.sha256);
      return {
        path: normalized, sha256: history.sha256, size: history.size, version: history.version,
        content: content.slice(offset, offset + maxChars),
        offset, nextOffset: offset + maxChars < content.length ? offset + maxChars : null,
        totalChars: content.length
      };
    },
    async restoreFile({ path, version, expectedSha256 = null, allowedWritePaths = DEFAULT_WRITE_PATHS, missionRunFence = null } = {}) {
      const normalized = validatePath(path);
      writeAuthorization(normalized, allowedWritePaths);
      validateExpected(expectedSha256);
      const history = storage.kv.get(historyKey(normalized, version));
      if (!history || history.deleted) fail('PROJECT_WORKSPACE_VERSION_NOT_RESTORABLE');
      const content = readBlob(history.sha256);
      const current = storage.kv.get(fileKey(normalized));
      const exists = Boolean(current && !current.deleted);
      if ((exists ? current.sha256 : null) !== expectedSha256) fail('PROJECT_WORKSPACE_CONCURRENT_MODIFICATION');
      return this.writeFile({
        path: normalized, content, mode: exists ? 'replace' : 'create',
        expectedSha256, allowedWritePaths, missionRunFence
      });
    },
    async deleteFile({ path, expectedSha256, allowedWritePaths = DEFAULT_WRITE_PATHS, missionRunFence = null } = {}) {
      const normalized = validatePath(path);
      writeAuthorization(normalized, allowedWritePaths);
      validateExpected(expectedSha256);
      let result;
      storage.transactionSync(() => {
        if (missionRunFence) assertMissionFence(missionRunFence);
        const current = storage.kv.get(fileKey(normalized));
        if (!current || current.deleted) fail('PROJECT_WORKSPACE_FILE_NOT_FOUND');
        if (current.sha256 !== expectedSha256) fail('PROJECT_WORKSPACE_CONCURRENT_MODIFICATION');
        const meta = storage.kv.get(metaKey) ?? { revision: 0, fileCount: 0, blobBytes: 0 };
        if (meta.revision >= MAX_REVISION_EVENTS) fail('PROJECT_WORKSPACE_REVISION_LIMIT');
        const updatedAt = new Date().toISOString();
        const version = current.version + 1;
        const row = { path: normalized, sha256: current.sha256, size: current.size, version, updatedAt, deleted: true };
        const event = { seq: meta.revision + 1, type: 'file.deleted', path: normalized, version, previousSha256: current.sha256, sha256: null, occurredAt: updatedAt };
        storage.kv.put(fileKey(normalized), row);
        storage.kv.put(historyKey(normalized, version), { ...row, blobKey: blobKey(current.sha256) });
        storage.kv.put(revisionKey(event.seq), event);
        meta.revision = event.seq;
        meta.fileCount = Math.max(0, meta.fileCount - 1);
        storage.kv.put(metaKey, meta);
        result = { ...row, revision: event.seq };
      });
      return clone(result);
    },
    async listRevisions({ limit = 100 } = {}) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) fail('PROJECT_WORKSPACE_REVISION_LIMIT_INVALID');
      const rows = storage.kv.list({ prefix: key('revision:') });
      return Array.from(rows, ([, row]) => row).sort((a, b) => b.seq - a.seq).slice(0, limit).reverse().map(clone);
    },
    async createExecutionSnapshot() {
      const rows = storage.kv.list({ prefix: key('file:') });
      const files = Array.from(rows, ([, row]) => row).filter(row => row && row.deleted !== true)
        .map(row => ({ path: row.path, sha256: row.sha256, size: row.size, version: row.version, updatedAt: row.updatedAt }))
        .sort((a, b) => a.path.localeCompare(b.path));
      const meta = storage.kv.get(metaKey) ?? { revision: 0, fileCount: 0, blobBytes: 0 };
      if (meta.repositoryImportPending) fail('PROJECT_WORKSPACE_REPOSITORY_IMPORT_VERIFICATION_PENDING');
      const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
      if (totalBytes > MAX_EXECUTION_SNAPSHOT_BYTES) fail('PROJECT_WORKSPACE_EXECUTION_SNAPSHOT_TOO_LARGE');
      const manifest = { schema: 'nyaninja/project-execution-snapshot/v1', revision: meta.revision,
        files: files.map(({ path, sha256: digest, size, version }) => ({ path, sha256: digest, size, version })) };
      const manifestSha256 = sha256(JSON.stringify(manifest));
      const snapshotId = sha256('nyaninja:project-execution-snapshot:v1:' + manifestSha256).slice(0, 32);
      const record = { ...manifest, snapshotId, manifestSha256, totalBytes, createdAt: new Date().toISOString() };
      storage.transactionSync(() => {
        const storageKey = snapshotKey(snapshotId), existing = storage.kv.get(storageKey);
        if (existing !== undefined && existing.manifestSha256 !== manifestSha256) fail('PROJECT_WORKSPACE_EXECUTION_SNAPSHOT_ID_CONFLICT');
        if (existing === undefined) storage.kv.put(storageKey, record);
      });
      return { schema: record.schema, snapshotId, revision: record.revision, manifestSha256, fileCount: record.files.length, totalBytes };
    },
    async readExecutionSnapshot({ snapshotId } = {}) {
      if (typeof snapshotId !== 'string' || !/^[a-f0-9]{32}$/.test(snapshotId)) fail('PROJECT_WORKSPACE_EXECUTION_SNAPSHOT_ID_INVALID');
      const record = storage.kv.get(snapshotKey(snapshotId));
      if (!record || record.schema !== 'nyaninja/project-execution-snapshot/v1') return null;
      const manifest = { schema: record.schema, revision: record.revision, files: record.files };
      if (sha256(JSON.stringify(manifest)) !== record.manifestSha256 ||
          sha256('nyaninja:project-execution-snapshot:v1:' + record.manifestSha256).slice(0, 32) !== snapshotId) fail('PROJECT_WORKSPACE_EXECUTION_SNAPSHOT_CORRUPT');
      let totalBytes = 0;
      const filesWithContent = record.files.map(file => {
        const content = readBlob(file.sha256), size = new TextEncoder().encode(content).byteLength;
        if (size !== file.size) fail('PROJECT_WORKSPACE_EXECUTION_SNAPSHOT_FILE_CORRUPT');
        totalBytes += size;
        return { ...file, content };
      });
      if (totalBytes !== record.totalBytes || totalBytes > MAX_EXECUTION_SNAPSHOT_BYTES) fail('PROJECT_WORKSPACE_EXECUTION_SNAPSHOT_SIZE_MISMATCH');
      return { schema: record.schema, snapshotId, revision: record.revision, manifestSha256: record.manifestSha256, totalBytes, files: filesWithContent };
    },
    getRevision() {
      return (storage.kv.get(metaKey) ?? { revision: 0 }).revision;
    },
    async getReferenceSnapshot() {
      const snapshot = await this.getSnapshot();
      const totalBytes = snapshot.files.reduce((sum, file) => sum + file.size, 0);
      if (!Number.isSafeInteger(totalBytes) || totalBytes > MAX_EXECUTION_SNAPSHOT_BYTES) {
        fail('PROJECT_WORKSPACE_EXECUTION_SNAPSHOT_TOO_LARGE');
      }
      const files = snapshot.files.map(row => {
        const content = readBlob(row.sha256);
        if (new TextEncoder().encode(content).byteLength !== row.size) {
          fail('PROJECT_WORKSPACE_REFERENCE_SNAPSHOT_CHANGED');
        }
        return { path: row.path, content };
      });
      return { revision: snapshot.revision, totalBytes, files };
    },
    async getSnapshot() {
      const files = await this.listFiles();
      const meta = storage.kv.get(metaKey) ?? { revision: 0, fileCount: 0, blobBytes: 0 };
      return { revision: meta.revision, fileCount: meta.fileCount, files };
    }
  });
}

