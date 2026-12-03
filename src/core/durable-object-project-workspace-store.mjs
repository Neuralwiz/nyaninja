import { createHash } from 'node:crypto';
import { authorizeWrite, normalizeProjectPath, isSensitiveProjectPath, WRITE_POLICY_SCHEMA } from '../policy/write-scope.mjs';

const clone = value => structuredClone(value);
const sha256 = value => createHash('sha256').update(value).digest('hex');
const MAX_FILE_BYTES = 256 * 1024;
const MAX_FILES = 300;
const MAX_BLOB_BYTES = 16 * 1024 * 1024;
const DEFAULT_WRITE_PATHS = Object.freeze(['src', 'public', 'assets', 'index.html', 'game.json', 'package.json', 'README.md']);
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
  const readBlob = digest => {
    const blob = storage.kv.get(blobKey(digest));
    if (typeof blob !== 'string' || sha256(blob) !== digest) fail('PROJECT_WORKSPACE_BLOB_CORRUPT');
    return blob;
  };
  const writeAuthorization = (path, allowedWritePaths) => {
    const policy = { schema: WRITE_POLICY_SCHEMA, allowedWritePaths: allowedWritePaths ?? DEFAULT_WRITE_PATHS };
    const decision = authorizeWrite(path, policy);
    if (!decision.allowed) fail('PROJECT_WORKSPACE_WRITE_DENIED:' + decision.reason);
    return decision;
  };
  return Object.freeze({
    async listFiles() {
      const rows = storage.kv.list({ prefix: key('file:') });
      return [...rows.values()].filter(row => row && row.deleted !== true)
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
      return [...rows.values()].sort((a, b) => b.seq - a.seq).slice(0, limit).reverse().map(clone);
    },
    async getSnapshot() {
      const files = await this.listFiles();
      const meta = storage.kv.get(metaKey) ?? { revision: 0, fileCount: 0, blobBytes: 0 };
      return { revision: meta.revision, fileCount: meta.fileCount, files };
    }
  });
}

/** Remote adapter to the same project's RepairCoordinator Durable Object. */
export function createRemoteDurableObjectProjectWorkspaceStore({ coordinator } = {}) {
  for (const method of ['listWorkspaceFiles', 'readWorkspaceFile', 'readWorkspaceFileVersion', 'writeWorkspaceFile', 'appendWorkspaceFile', 'restoreWorkspaceFile', 'deleteWorkspaceFile', 'listWorkspaceRevisions', 'getWorkspaceSnapshot']) {
    if (typeof coordinator?.[method] !== 'function') fail('PROJECT_WORKSPACE_COORDINATOR_INVALID');
  }
  return Object.freeze({
    listFiles: () => coordinator.listWorkspaceFiles(),
    readFile: input => coordinator.readWorkspaceFile(input),
    readFileVersion: input => coordinator.readWorkspaceFileVersion(input),
    writeFile: input => coordinator.writeWorkspaceFile(input),
    appendFile: input => coordinator.appendWorkspaceFile(input),
    restoreFile: input => coordinator.restoreWorkspaceFile(input),
    deleteFile: input => coordinator.deleteWorkspaceFile(input),
    listRevisions: input => coordinator.listWorkspaceRevisions(input),
    getSnapshot: () => coordinator.getWorkspaceSnapshot()
  });
}
