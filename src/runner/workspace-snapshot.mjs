import { createHash } from 'node:crypto';
import { lstat, mkdtemp, mkdir, open, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { isSensitiveProjectPath, normalizeProjectPath } from '../policy/write-scope.mjs';

const SNAPSHOT_SCHEMA = 'nyaninja/project-execution-snapshot/v1';
const SNAPSHOT_ID_PREFIX = 'nyaninja:project-execution-snapshot:v1:';
const MAX_FILES = 300;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_TOTAL_BYTES = 4 * 1024 * 1024;
const sha256 = value => createHash('sha256').update(value).digest('hex');
const fail = code => { throw new Error(code); };

function validateSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot) ||
      snapshot.schema !== SNAPSHOT_SCHEMA ||
      !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0 ||
      !/^[a-f0-9]{32}$/.test(snapshot.snapshotId ?? '') ||
      !/^[a-f0-9]{64}$/.test(snapshot.manifestSha256 ?? '') ||
      !Array.isArray(snapshot.files) || snapshot.files.length > MAX_FILES) {
    fail('RUNNER_SNAPSHOT_INVALID');
  }

  let totalBytes = 0;
  let previousPath = '';
  const seenPaths = new Set();
  const seenPortablePaths = new Set();
  const manifestFiles = [];

  for (const file of snapshot.files) {
    if (!file || typeof file !== 'object' || Array.isArray(file)) fail('RUNNER_SNAPSHOT_FILE_INVALID');
    let path;
    try { path = normalizeProjectPath(file.path); }
    catch { fail('RUNNER_SNAPSHOT_PATH_INVALID'); }
    if (path !== file.path || isSensitiveProjectPath(path)) fail('RUNNER_SNAPSHOT_PATH_DENIED');
    if (seenPaths.has(path)) fail('RUNNER_SNAPSHOT_PATH_DUPLICATE');
    const portablePath = path.toLocaleLowerCase('en-US');
    if (seenPortablePaths.has(portablePath)) fail('RUNNER_SNAPSHOT_PATH_COLLISION');
    seenPaths.add(path);
    seenPortablePaths.add(portablePath);
    if (previousPath && path.localeCompare(previousPath) < 0) fail('RUNNER_SNAPSHOT_MANIFEST_ORDER_INVALID');
    previousPath = path;

    if (!/^[a-f0-9]{64}$/.test(file.sha256 ?? '') ||
        !Number.isSafeInteger(file.size) || file.size < 0 || file.size > MAX_FILE_BYTES ||
        !Number.isSafeInteger(file.version) || file.version < 1 ||
        typeof file.content !== 'string' || file.content.includes('\0')) {
      fail('RUNNER_SNAPSHOT_FILE_INVALID');
    }
    const bytes = Buffer.from(file.content, 'utf8');
    if (bytes.byteLength !== file.size || sha256(bytes) !== file.sha256) fail('RUNNER_SNAPSHOT_FILE_DIGEST_MISMATCH');
    totalBytes += bytes.byteLength;
    if (totalBytes > MAX_TOTAL_BYTES) fail('RUNNER_SNAPSHOT_TOO_LARGE');
    manifestFiles.push({ path, sha256: file.sha256, size: file.size, version: file.version });
  }

  for (const path of seenPaths) {
    const parts = path.split('/');
    for (let index = 1; index < parts.length; index++) {
      const ancestor = parts.slice(0, index).join('/');\n      if (seenPaths.has(ancestor)) fail('RUNNER_SNAPSHOT_FILE_DIRECTORY_CONFLICT');\n      if (seenPortablePaths.has(ancestor.toLocaleLowerCase('en-US'))) fail('RUNNER_SNAPSHOT_FILE_DIRECTORY_CONFLICT');
    }
  }

  if (snapshot.totalBytes !== totalBytes) fail('RUNNER_SNAPSHOT_TOTAL_SIZE_MISMATCH');
  const manifest = { schema: SNAPSHOT_SCHEMA, revision: snapshot.revision, files: manifestFiles };
  const manifestSha256 = sha256(JSON.stringify(manifest));
  if (manifestSha256 !== snapshot.manifestSha256 ||
      sha256(SNAPSHOT_ID_PREFIX + manifestSha256).slice(0, 32) !== snapshot.snapshotId) {
    fail('RUNNER_SNAPSHOT_MANIFEST_DIGEST_MISMATCH');
  }

  return { totalBytes, files: manifestFiles };
}

/**
 * Rehydrates a lease-authorized immutable project snapshot into a fresh runner
 * directory. This verifies the full manifest and every file before returning
 * a workspace. The caller owns cleanup and must still execute inside a sandbox.
 */
export async function materializeWorkspaceSnapshot(snapshot, { parentDirectory = tmpdir() } = {}) {
  const validated = validateSnapshot(snapshot);
  const parent = resolve(parentDirectory);
  const parentStat = await lstat(parent);
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink()) fail('RUNNER_SNAPSHOT_PARENT_INVALID');

  const workspacePath = await mkdtemp(join(parent, 'nyaninja-workspace-'));
  let complete = false;
  try {
    for (const file of snapshot.files) {
      const absolute = resolve(workspacePath, ...file.path.split('/'));
      const relativePath = absolute.slice(workspacePath.length + 1);
      if (!relativePath || relativePath.startsWith('..' + sep) || absolute === workspacePath) {
        fail('RUNNER_SNAPSHOT_PATH_ESCAPE');
      }
      const directory = dirname(absolute);
      await mkdir(directory, { recursive: true, mode: 0o755 });
      const handle = await open(absolute, 'wx', 0o644);
      try {
        await handle.writeFile(file.content, 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
    }

    const actualPaths = [];
    async function walk(directory, prefix = '') {
      const entries = await readdir(directory, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        const relativePath = prefix ? prefix + '/' + entry.name : entry.name;
        const absolute = join(directory, entry.name);
        const info = await lstat(absolute);
        if (info.isSymbolicLink()) fail('RUNNER_SNAPSHOT_SYMLINK_DETECTED');
        if (info.isDirectory()) await walk(absolute, relativePath);
        else if (info.isFile()) actualPaths.push(relativePath);
        else fail('RUNNER_SNAPSHOT_SPECIAL_FILE_DETECTED');
      }
    }
    await walk(workspacePath);
    const expectedPaths = validated.files.map(file => file.path);
    if (JSON.stringify(actualPaths) !== JSON.stringify(expectedPaths)) fail('RUNNER_SNAPSHOT_MATERIALIZATION_MISMATCH');

    complete = true;
    return Object.freeze({
      workspacePath,
      snapshotId: snapshot.snapshotId,
      revision: snapshot.revision,
      manifestSha256: snapshot.manifestSha256,
      fileCount: validated.files.length,
      totalBytes: validated.totalBytes,
      async cleanup() {
        await rm(workspacePath, { recursive: true, force: true });
      }
    });
  } finally {
    if (!complete) await rm(workspacePath, { recursive: true, force: true });
  }
}
