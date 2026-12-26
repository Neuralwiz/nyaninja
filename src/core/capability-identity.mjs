/**
 * Shared identity, digest and path rules for capability acquisition.
 * This is not a capability authority.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const SHA256 = /^[a-f0-9]{64}$/;
export const CAPABILITY_NAME = /^[a-z][a-z0-9_]{1,63}$/;
export const SEMVER = /^[0-9]+\.[0-9]+\.[0-9]+$/;
export const digestValue = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
export const sha256Text = value => createHash('sha256').update(String(value ?? '')).digest('hex');
export const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const fail = code => { throw new Error(code); };

export function assertSafeRelativePath(path, code = 'CAPABILITY_PATH_DENIED') {
  if (typeof path !== 'string' || !path || path.length > 240) fail(code);
  if (path.startsWith('/') || path.includes('\\') || path.includes('\0') || path.split('/').includes('..') ||
      path.split('/').includes('.') || path.split('/').some(part => part === '')) {
    fail(code);
  }
  return path;
}

export function hashFileRecords(files, { maxFiles = 2000 } = {}) {
  if (!Array.isArray(files) || files.length < 1 || files.length > maxFiles) fail('CAPABILITY_FILES_INVALID');
  return files.map(file => {
    if (!isRecord(file) || typeof file.content !== 'string') fail('CAPABILITY_FILE_INVALID');
    const path = assertSafeRelativePath(file.path);
    const sha256 = sha256Text(file.content);
    if (file.sha256 && file.sha256 !== sha256) fail('CAPABILITY_FILE_HASH_MISMATCH');
    return { path, content: file.content, sha256 };
  }).sort((left, right) => left.path.localeCompare(right.path));
}

export function contentDigest(files) {
  return digestValue(hashFileRecords(files).map(({ path, sha256 }) => ({ path, sha256 })));
}

export function deriveWorldIdentity({ projectId, sourceRevision, label = 'baseline' } = {}) {
  if (typeof projectId !== 'string' || !projectId.trim()) fail('CAPABILITY_PROJECT_INVALID');
  if (typeof sourceRevision !== 'string' || !sourceRevision.trim()) fail('CAPABILITY_SOURCE_REVISION_INVALID');
  return digestValue({
    schema: 'nyaninja/capability-world-identity/v1',
    projectId: projectId.trim(),
    sourceRevision: sourceRevision.trim(),
    label
  });
}

export function deriveEnvironmentDigest(observation = {}) {
  return digestValue({
    schema: 'nyaninja/capability-environment/v1',
    node: observation.node ?? process.version,
    platform: observation.platform ?? process.platform,
    arch: observation.arch ?? process.arch,
    isolation: observation.isolation ?? 'unspecified',
    genomeDigest: SHA256.test(observation.genomeDigest ?? '') ? observation.genomeDigest : null
  });
}

export function sanitizedProcessEnv() {
  return Object.freeze({
    PATH: '/usr/local/bin:/usr/bin:/bin',
    HOME: '/tmp',
    TMPDIR: '/tmp',
    NODE_ENV: 'test',
    LANG: 'C.UTF-8'
  });
}
