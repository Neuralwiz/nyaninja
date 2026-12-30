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
  // Genome-based compatibility is an additional check when this evidence is
  // supplied. Packages without genome observations still use their independently
  // verified environmentDigest at the acquisition/execution boundary.
  // Never interpret *one* missing genome as a match for the other.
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
