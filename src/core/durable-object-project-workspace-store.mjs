import { createHash } from 'node:crypto';
import { authorizeProjectWorkspaceWrite, normalizeProjectPath, isSensitiveProjectPath, WRITE_POLICY_SCHEMA } from '../policy/write-scope.mjs';
import { USER_PROJECT_WRITE_PATHS } from '../policy/project-workspace-paths.mjs';

const clone = value => structuredClone(value);
const sha256 = value => createHash('sha256').update(value).digest('hex');
const canonicalJson = value => Array.isArray(value) ? '[' + value.map(canonicalJson).join(',') + ']'
  : value && typeof value === 'object'
    ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}'
    : JSON.stringify(value);
const gitBlobSha = (content, sha) => {
  const bytes = new TextEncoder().encode(content);
  return createHash(sha.length === 64 ? 'sha256' : 'sha1')
    .update('blob ' + bytes.byteLength + String.fromCharCode(0))
    .update(bytes)
    .digest('hex');
};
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
export function createDurableObjectProjectWorkspaceStore({ storage, prefix = 'nyaninja:workspace:' } = {}) {
  validateStorage(storage);
  if (typeof prefix !== 'string' || !prefix.trim() || prefix.length > 140) fail('PROJECT_WORKSPACE_PREFIX_INVALID');
  const key = suffix => prefix + suffix;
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
    async writeFile({ path, content, mode = 'replace', expectedSha256 = null, allowedWritePaths = DEFAULT_WRITE_PATHS } = {}) {
      const normalized = validatePath(path);
      writeAuthorization(normalized, allowedWritePaths);
      const size = validateContent(content);
      if (!['create', 'replace'].includes(mode)) fail('PROJECT_WORKSPACE_WRITE_MODE_INVALID');
      validateExpected(expectedSha256);
      const digest = sha256(content);
      let result;
      storage.transactionSync(() => {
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
          const first = source.indexOf(edit.find);
          if (first < 0 || source.indexOf(edit.find, first + edit.find.length) !== -1) {
            fail('PROJECT_WORKSPACE_REPAIR_EDIT_NOT_UNIQUE');
          }
          outputs.set(edit.path, source.slice(0, first) + edit.replace + source.slice(first + edit.find.length));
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
    async applyEdits({ batchId, edits, expectedRevision = null, allowedWritePaths = DEFAULT_WRITE_PATHS } = {}) {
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
    async appendFile({ path, content, expectedSha256, allowedWritePaths = DEFAULT_WRITE_PATHS } = {}) {
      const normalized = validatePath(path);
      writeAuthorization(normalized, allowedWritePaths);
      validateContent(content);
      validateExpected(expectedSha256);
      const current = storage.kv.get(fileKey(normalized));
      if (!current || current.deleted) fail('PROJECT_WORKSPACE_FILE_NOT_FOUND');
      if (current.sha256 !== expectedSha256) fail('PROJECT_WORKSPACE_CONCURRENT_MODIFICATION');
      const combined = readBlob(current.sha256) + content;
      const size = validateContent(combined);
      return this.writeFile({ path: normalized, content: combined, mode: 'replace', expectedSha256, allowedWritePaths });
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
    async restoreFile({ path, version, expectedSha256 = null, allowedWritePaths = DEFAULT_WRITE_PATHS } = {}) {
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
        expectedSha256, allowedWritePaths
      });
    },
    async deleteFile({ path, expectedSha256, allowedWritePaths = DEFAULT_WRITE_PATHS } = {}) {
      const normalized = validatePath(path);
      writeAuthorization(normalized, allowedWritePaths);
      validateExpected(expectedSha256);
      let result;
      storage.transactionSync(() => {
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
    async createExecutionSnapshotFromFiles({ files, source } = {}) {
      if (!Array.isArray(files) || files.length < 1 || files.length > MAX_FILES ||
          !source || typeof source !== 'object' || Array.isArray(source) ||
          source.provider !== 'github' ||
          typeof source.repository !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(source.repository) ||
          typeof source.snapshotId !== 'string' || !/^[a-f0-9-]{36}$/.test(source.snapshotId) ||
          typeof source.commitSha !== 'string' || !/^[a-f0-9]{40,64}$/i.test(source.commitSha) ||
          typeof source.treeSha !== 'string' || !/^[a-f0-9]{40,64}$/i.test(source.treeSha) ||
          typeof source.manifestSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(source.manifestSha256) ||
          typeof source.contentDigest !== 'string' || !/^[a-f0-9]{64}$/.test(source.contentDigest) ||\n          !Number.isSafeInteger(source.fileCount) || source.fileCount !== files.length ||\n          !Number.isSafeInteger(source.totalBytes) || source.totalBytes < 0) {
        fail('PROJECT_WORKSPACE_SOURCE_SNAPSHOT_INVALID');
      }
      const normalizedSource = {
        provider: 'github', snapshotId: source.snapshotId, repository: source.repository,
        commitSha: source.commitSha.toLowerCase(), treeSha: source.treeSha.toLowerCase(),
        manifestSha256: source.manifestSha256, contentDigest: source.contentDigest
      };
      const seen = new Set();
      const prepared = [];
      let totalBytes = 0;
      for (const file of files) {
        if (!file || typeof file !== 'object' || Array.isArray(file) || typeof file.content !== 'string') {
          fail('PROJECT_WORKSPACE_SOURCE_FILE_INVALID');
        }
        const path = validatePath(file.path);
        const foldedPath = path.toLowerCase();
        if (seen.has(foldedPath)) fail('PROJECT_WORKSPACE_SOURCE_PATH_COLLISION');
        seen.add(foldedPath);
        const size = validateContent(file.content);
        const digest = sha256(file.content);
        if ((file.size !== undefined && file.size !== size) ||
            (file.sha256 !== undefined && file.sha256 !== digest) ||
            typeof file.sha !== 'string' || !/^[a-f0-9]{40,64}$/i.test(file.sha) ||
            gitBlobSha(file.content, file.sha) !== file.sha.toLowerCase() ||
            !['100644', '100755'].includes(file.mode ?? '100644')) {
          fail('PROJECT_WORKSPACE_SOURCE_FILE_DIGEST_MISMATCH');
        }
        totalBytes += size;
        if (totalBytes > MAX_EXECUTION_SNAPSHOT_BYTES) fail('PROJECT_WORKSPACE_EXECUTION_SNAPSHOT_TOO_LARGE');
        prepared.push({
          path, sha256: digest, size, version: 1,
          ...(file.sha ? { sourceSha: file.sha.toLowerCase() } : {})
        });
      }
      prepared.sort((a, b) => a.path.localeCompare(b.path));
      if (totalBytes !== normalizedSource.totalBytes) fail('PROJECT_WORKSPACE_SOURCE_TOTAL_BYTES_MISMATCH');
      const sourceContentDigest = sha256(canonicalJson(prepared.map(file => ({
        path: file.path, sha: file.sourceSha, sha256: file.sha256,
        size: file.size, mode: file.sourceMode
      }))));
      if (sourceContentDigest !== normalizedSource.contentDigest) {
        fail('PROJECT_WORKSPACE_SOURCE_CONTENT_DIGEST_MISMATCH');
      }
      const manifest = {
        schema: 'nyaninja/project-execution-snapshot/v1',
        revision: 0,
        source: normalizedSource,
        files: prepared
      };
      const manifestSha256 = sha256(JSON.stringify(manifest));
      const snapshotId = sha256('nyaninja:project-execution-snapshot:v1:' + manifestSha256).slice(0, 32);
      const record = {
        ...manifest, snapshotId, manifestSha256, totalBytes,
        createdAt: new Date().toISOString()
      };
      const blobsByDigest = new Map();
      for (const file of files) {
        const digest = sha256(file.content);
        const prior = blobsByDigest.get(digest);
        if (prior !== undefined && prior !== file.content) fail('PROJECT_WORKSPACE_BLOB_DIGEST_CONFLICT');
        blobsByDigest.set(digest, file.content);
      }
      storage.transactionSync(() => {
        const meta = storage.kv.get(metaKey) ?? { revision: 0, fileCount: 0, blobBytes: 0 };
        let addedBlobBytes = 0;
        for (const [digest, content] of blobsByDigest) {
          const existingBlob = storage.kv.get(blobKey(digest));
          if (existingBlob !== undefined && existingBlob !== content) fail('PROJECT_WORKSPACE_BLOB_DIGEST_CONFLICT');
          if (existingBlob === undefined) addedBlobBytes += new TextEncoder().encode(content).byteLength;
        }
        if ((meta.blobBytes ?? 0) + addedBlobBytes > MAX_BLOB_BYTES) {
          fail('PROJECT_WORKSPACE_BLOB_STORAGE_LIMIT_EXCEEDED');
        }
        for (const [digest, content] of blobsByDigest) {
          if (storage.kv.get(blobKey(digest)) === undefined) storage.kv.put(blobKey(digest), content);
        }
        if (addedBlobBytes > 0) {
          meta.blobBytes = (meta.blobBytes ?? 0) + addedBlobBytes;
          storage.kv.put(metaKey, meta);
        }
        const storageKey = snapshotKey(snapshotId);
        const existing = storage.kv.get(storageKey);
        if (existing !== undefined && existing.manifestSha256 !== manifestSha256) {
          fail('PROJECT_WORKSPACE_EXECUTION_SNAPSHOT_ID_CONFLICT');
        }
        if (existing === undefined) storage.kv.put(storageKey, record);
      });
      return {
        schema: record.schema, snapshotId, revision: record.revision, manifestSha256,
        fileCount: record.files.length, totalBytes, source: clone(normalizedSource)
      };
    },
    async readExecutionSnapshot({ snapshotId } = {}) {
      if (typeof snapshotId !== 'string' || !/^[a-f0-9]{32}$/.test(snapshotId)) fail('PROJECT_WORKSPACE_EXECUTION_SNAPSHOT_ID_INVALID');
      const record = storage.kv.get(snapshotKey(snapshotId));
      if (!record || record.schema !== 'nyaninja/project-execution-snapshot/v1') return null;
      const manifest = {
        schema: record.schema, revision: record.revision,
        ...(record.source ? { source: record.source } : {}),
        files: record.files
      };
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
      return {
        schema: record.schema, snapshotId, revision: record.revision,
        manifestSha256: record.manifestSha256, totalBytes,
        ...(record.source ? { source: clone(record.source) } : {}),
        files: filesWithContent
      };
    },
    async getSnapshot() {
      const files = await this.listFiles();
      const meta = storage.kv.get(metaKey) ?? { revision: 0, fileCount: 0, blobBytes: 0 };
      return { revision: meta.revision, fileCount: meta.fileCount, files };
    }
  });
}

