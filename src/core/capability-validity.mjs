/**
 * Continuous validity for admitted executable packages.
 * Cognitive delta, negative knowledge and environment identity can force
 * reverification. Revocation is durable and generation-fenced.
 */
import { inspectEnvironmentReuse } from './environment-genome.mjs';
import { SHA256, isRecord } from './capability-identity.mjs';

export function assessAcquiredCapabilityValidity({
  pkg,
  environmentGenome = null,
  previousGenome = null,
  currentEnvironmentDigest = null,
  cognitiveDelta = null,
  negativeKnowledge = [],
  currentRevocationGeneration = null
} = {}) {
  if (!pkg) return Object.freeze({ status: 'missing', applicable: false, reason: 'CAPABILITY_PACKAGE_MISSING' });
  if (pkg.lifecycle === 'revoked' || pkg.revoked === true) {
    return Object.freeze({ status: 'revoked', applicable: false, reason: 'CAPABILITY_PACKAGE_REVOKED' });
  }
  if (Number.isInteger(currentRevocationGeneration) &&
      currentRevocationGeneration > (pkg.revocationGeneration ?? 0)) {
    return Object.freeze({ status: 'revoked', applicable: false, reason: 'CAPABILITY_STALE_GENERATION' });
  }
  // Environment-bound packages cannot be reused without a current identity.
  // Never interpret a missing genome or digest as a match.
  const boundDigest = SHA256.test(pkg.environmentDigest ?? '') ? pkg.environmentDigest : null;
  const observedDigest = SHA256.test(currentEnvironmentDigest ?? '')
    ? currentEnvironmentDigest
    : (SHA256.test(environmentGenome?.compatibilityDigest ?? environmentGenome?.digest ?? '')
      ? (environmentGenome.compatibilityDigest ?? environmentGenome.digest) : null);
  if (boundDigest && !observedDigest && environmentGenome == null) {
    return Object.freeze({ status: 'needs_reverification', applicable: false, reason: 'ENVIRONMENT_IDENTITY_MISSING' });
  }
  if (boundDigest && observedDigest && boundDigest !== observedDigest) {
    return Object.freeze({ status: 'needs_reverification', applicable: false, reason: 'ENVIRONMENT_INCOMPATIBLE' });
  }
  if ((environmentGenome != null || previousGenome != null) &&
      (!environmentGenome || !previousGenome)) {
    return Object.freeze({ status: 'needs_reverification', applicable: false, reason: 'ENVIRONMENT_IDENTITY_MISSING' });
  }
  if (environmentGenome && previousGenome) {
    const reuse = inspectEnvironmentReuse(previousGenome, environmentGenome);
    if (reuse.reuse !== true) {
      return Object.freeze({ status: 'needs_reverification', applicable: false, reason: 'ENVIRONMENT_INCOMPATIBLE' });
    }
  }
  if (isRecord(cognitiveDelta) && Array.isArray(cognitiveDelta.invalidated) && cognitiveDelta.invalidated.length) {
    const hits = cognitiveDelta.invalidated.filter(item =>
      item?.id === pkg.capabilityId || item?.digest === pkg.executableDigest || item?.path === pkg.entrypoint);
    if (hits.length) {
      return Object.freeze({ status: 'needs_reverification', applicable: false, reason: 'COGNITIVE_DELTA_INVALIDATED' });
    }
  }
  const blocked = (Array.isArray(negativeKnowledge) ? negativeKnowledge : []).find(item =>
    item?.tool === pkg.name || item?.capability === pkg.name);
  if (blocked && blocked.class !== 'infrastructure') {
    return Object.freeze({ status: 'needs_reverification', applicable: false, reason: 'NEGATIVE_KNOWLEDGE' });
  }
  if (!SHA256.test(pkg.executableDigest ?? '')) {
    return Object.freeze({ status: 'invalid', applicable: false, reason: 'CAPABILITY_DIGEST_INVALID' });
  }
  return Object.freeze({ status: 'applicable', applicable: true, reason: null });
}
