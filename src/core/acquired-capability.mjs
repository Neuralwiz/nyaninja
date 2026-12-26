/**
 * Versioned acquired capability contracts.
 * Registration uses the existing ToolRegistry. Revocation disables the tool.
 * This is not a second capability authority.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const ACQUIRED_CAPABILITY_SCHEMA = 'nyaninja/acquired-capability/v1';
const NAME = /^[a-z][a-z0-9_]{1,63}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const fail = code => { throw new Error(code); };

export function createAcquiredCapability({
  name,
  version,
  permissions,
  resourceLimits,
  provenance,
  contractDigest,
  verificationDigest
} = {}) {
  if (typeof name !== 'string' || !NAME.test(name)) fail('ACQUIRED_CAPABILITY_NAME_INVALID');
  if (typeof version !== 'string' || !/^[0-9]+\.[0-9]+\.[0-9]+$/.test(version)) fail('ACQUIRED_CAPABILITY_VERSION_INVALID');
  if (!Array.isArray(permissions) || permissions.length < 1 || permissions.some(item => typeof item !== 'string')) {
    fail('ACQUIRED_CAPABILITY_PERMISSIONS_INVALID');
  }
  if (!resourceLimits || typeof resourceLimits !== 'object' ||
      !Number.isInteger(resourceLimits.maxFiles) || resourceLimits.maxFiles < 1 ||
      !Number.isInteger(resourceLimits.timeoutMs) || resourceLimits.timeoutMs < 100) {
    fail('ACQUIRED_CAPABILITY_LIMITS_INVALID');
  }
  if (!provenance || typeof provenance.source !== 'string' || !SHA256.test(provenance.sourceDigest ?? '')) {
    fail('ACQUIRED_CAPABILITY_PROVENANCE_INVALID');
  }
  if (!SHA256.test(contractDigest ?? '') || !SHA256.test(verificationDigest ?? '')) {
    fail('ACQUIRED_CAPABILITY_DIGEST_INVALID');
  }
  const body = {
    schema: ACQUIRED_CAPABILITY_SCHEMA,
    name,
    version,
    permissions: [...new Set(permissions)].sort(),
    resourceLimits: {
      maxFiles: resourceLimits.maxFiles,
      timeoutMs: resourceLimits.timeoutMs
    },
    provenance: {
      source: provenance.source,
      sourceDigest: provenance.sourceDigest
    },
    contractDigest,
    verificationDigest,
    revoked: false
  };
  return Object.freeze({ ...body, identity: digest(body) });
}

export function revokeAcquiredCapability(capability, reason = 'revoked') {
  if (!capability || capability.schema !== ACQUIRED_CAPABILITY_SCHEMA) fail('ACQUIRED_CAPABILITY_INVALID');
  return Object.freeze({
    ...capability,
    revoked: true,
    revokeReason: String(reason).slice(0, 120),
    identity: digest({ ...capability, revoked: true, revokeReason: String(reason).slice(0, 120) })
  });
}

export function inspectCandidateTree({ files, claimedDigest = null, maxFiles = 2000 } = {}) {
  if (!Array.isArray(files) || files.length < 1 || files.length > maxFiles) fail('CANDIDATE_TREE_FILES_INVALID');
  const rows = files.map(file => {
    if (typeof file?.path !== 'string' || typeof file.content !== 'string') fail('CANDIDATE_TREE_FILE_INVALID');
    if (file.path.startsWith('/') || file.path.includes('\\') || file.path.split('/').includes('..')) {
      fail('CANDIDATE_TREE_PATH_DENIED');
    }
    return { path: file.path, sha256: createHash('sha256').update(file.content).digest('hex') };
  }).sort((left, right) => left.path.localeCompare(right.path));
  const treeDigest = digest(rows);
  if (claimedDigest && claimedDigest !== treeDigest) {
    return Object.freeze({ status: 'failed', reason: 'CANDIDATE_TREE_DIGEST_MISMATCH', treeDigest, independent: true });
  }
  return Object.freeze({ status: 'passed', treeDigest, fileCount: rows.length, independent: true });
}
