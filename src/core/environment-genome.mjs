/**
 * Verified environment identity composed from existing computer observations,
 * lockfiles and restoration references. Observed live state is stored separately
 * from compatibility identity. This is not a second memory store.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const ENVIRONMENT_GENOME_SCHEMA = 'nyaninja/environment-genome/v1';
const SHA256 = /^[a-f0-9]{64}$/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const clip = (value, max = 80) => typeof value === 'string' ? value.trim().slice(0, max) : null;

function toolchainMap(observation) {
  const rows = Array.isArray(observation?.toolchain) ? observation.toolchain : [];
  const tools = {};
  for (const row of rows.slice(0, 12)) {
    if (!isRecord(row) || typeof row.name !== 'string') continue;
    tools[row.name] = {
      status: row.available === true ? 'available' : 'unavailable',
      version: clip(row.version, 80)
    };
  }
  return tools;
}

function requiredToolReady(tool, versionPattern) {
  return tool?.status === 'available' && typeof tool.version === 'string' && versionPattern.test(tool.version);
}

export function runtimeProfileFromComputerObservation(observation) {
  if (!isRecord(observation) || observation.schema !== 'nyaninja/linux-computer-observation/v1') {
    throw new Error('ENVIRONMENT_OBSERVATION_INVALID');
  }
  const tools = toolchainMap(observation);
  const nodeVersion = tools.node?.version?.replace(/^v/, '') ?? null;
  const npmVersion = tools.npm?.version ?? null;
  if (tools.node?.status !== 'available' || !/^\d+\.\d+\.\d+$/.test(nodeVersion ?? '') ||
      tools.npm?.status !== 'available' || !/^\d+\.\d+\.\d+$/.test(npmVersion ?? '')) {
    throw new Error('BUILD_RUNTIME_REQUIRED_TOOL_MISSING');
  }
  const python = tools.python3?.version ?? null;
  const git = tools.git?.version ?? null;
  const body = {
    schema: 'nyaninja/runtime-capability-profile/v1',
    status: 'verified',
    source: 'isolated_execution_container',
    tools: {
      node: { status: 'available', version: nodeVersion },
      npm: { status: 'available', version: npmVersion },
      python3: python && /^Python \d+\.\d+/.test(python)
        ? { status: 'available', version: python.replace(/^Python /, '') }
        : python && /^\d+\.\d+/.test(python)
          ? { status: 'available', version: python }
          : { status: 'unavailable', version: null },
      git: git && /^git version \d+\.\d+/.test(git)
        ? { status: 'available', version: git.replace(/^git version /, '') }
        : git && /^\d+\.\d+/.test(git)
          ? { status: 'available', version: git }
          : { status: 'unavailable', version: null }
    }
  };
  return { ...body, digest: createHash('sha256').update(JSON.stringify(body)).digest('hex') };
}

export function environmentReuseEligible(genome) {
  if (!isRecord(genome) || genome.schema !== ENVIRONMENT_GENOME_SCHEMA) {
    return Object.freeze({ eligible: false, reason: 'ENVIRONMENT_GENOME_INVALID' });
  }
  if (!SHA256.test(genome.imageIdentity ?? '')) {
    return Object.freeze({ eligible: false, reason: 'ENVIRONMENT_IMAGE_IDENTITY_UNKNOWN' });
  }
  if (typeof genome.os !== 'string' || !genome.os) {
    return Object.freeze({ eligible: false, reason: 'ENVIRONMENT_OS_UNKNOWN' });
  }
  if (typeof genome.arch !== 'string' || !genome.arch) {
    return Object.freeze({ eligible: false, reason: 'ENVIRONMENT_ARCH_UNKNOWN' });
  }
  if (typeof genome.nativeAbi !== 'string' || !genome.nativeAbi) {
    return Object.freeze({ eligible: false, reason: 'ENVIRONMENT_NATIVE_ABI_UNKNOWN' });
  }
  if (!requiredToolReady(genome.toolchain?.node, /^(v)?\d+\.\d+\.\d+$/) ||
      !requiredToolReady(genome.toolchain?.npm, /^\d+\.\d+\.\d+$/)) {
    return Object.freeze({ eligible: false, reason: 'ENVIRONMENT_TOOLCHAIN_INCOMPLETE' });
  }
  if (!['execution_internet', 'repair_egress_denied'].includes(genome.securityProfile)) {
    return Object.freeze({ eligible: false, reason: 'ENVIRONMENT_SECURITY_PROFILE_UNKNOWN' });
  }
  if (!SHA256.test(genome.lockfileDigest ?? '') && !SHA256.test(genome.workspaceDigest ?? '')) {
    return Object.freeze({ eligible: false, reason: 'ENVIRONMENT_DEPENDENCY_LOCK_UNKNOWN' });
  }
  if (genome.buildConfigurationDigest != null && !SHA256.test(genome.buildConfigurationDigest)) {
    return Object.freeze({ eligible: false, reason: 'ENVIRONMENT_BUILD_CONFIGURATION_UNKNOWN' });
  }
  return Object.freeze({ eligible: true, reason: null, compatibilityDigest: genome.compatibilityDigest });
}

export function inspectEnvironmentReuse(left, right) {
  const leftEligible = environmentReuseEligible(left);
  const rightEligible = environmentReuseEligible(right);
  if (leftEligible.eligible !== true) return Object.freeze({ reuse: false, reason: leftEligible.reason });
  if (rightEligible.eligible !== true) return Object.freeze({ reuse: false, reason: rightEligible.reason });
  if (left.compatibilityDigest !== right.compatibilityDigest) {
    return Object.freeze({ reuse: false, reason: 'ENVIRONMENT_INCOMPATIBLE' });
  }
  return Object.freeze({ reuse: true, reason: null, compatibilityDigest: left.compatibilityDigest });
}

export function composeEnvironmentGenome({
  observation,
  lockfileDigest = null,
  workspaceDigest = null,
  snapshotId = null,
  securityProfile = 'execution_internet',
  buildConfigurationDigest = null
} = {}) {
  if (!isRecord(observation) || observation.schema !== 'nyaninja/linux-computer-observation/v1') {
    throw new Error('ENVIRONMENT_OBSERVATION_INVALID');
  }
  if (lockfileDigest != null && !SHA256.test(lockfileDigest)) throw new Error('ENVIRONMENT_LOCKFILE_DIGEST_INVALID');
  if (workspaceDigest != null && !SHA256.test(workspaceDigest)) throw new Error('ENVIRONMENT_WORKSPACE_DIGEST_INVALID');
  if (buildConfigurationDigest != null && !SHA256.test(buildConfigurationDigest)) {
    throw new Error('ENVIRONMENT_BUILD_CONFIGURATION_INVALID');
  }
  if (!['execution_internet', 'repair_egress_denied'].includes(securityProfile)) {
    throw new Error('ENVIRONMENT_SECURITY_PROFILE_INVALID');
  }
  const imageIdentity = SHA256.test(observation.containerImageIdentity ?? '')
    ? observation.containerImageIdentity
    : (SHA256.test(observation.imageIdentity ?? '') ? observation.imageIdentity : null);
  const os = clip(observation.os, 80);
  const arch = clip(observation.arch, 40);
  const nativeAbi = clip(observation.nativeAbi, 40) ?? arch;
  const body = {
    schema: ENVIRONMENT_GENOME_SCHEMA,
    imageIdentity,
    os,
    arch,
    nativeAbi,
    toolchain: toolchainMap(observation),
    lockfileDigest,
    workspaceDigest,
    buildConfigurationDigest,
    securityProfile,
    snapshotId: typeof snapshotId === 'string' && snapshotId ? snapshotId.slice(0, 120) : null,
    observed: Object.freeze({
      cpuSlots: Number.isInteger(observation.cpuSlots) ? observation.cpuSlots : null,
      availableMemoryBytes: Number.isSafeInteger(observation.availableMemoryBytes) ? observation.availableMemoryBytes : null,
      diskFreeBytes: Number.isSafeInteger(observation.diskFreeBytes) ? observation.diskFreeBytes : null,
      restoredFromSnapshot: observation.restoredFromSnapshot === true,
      processesPreserved: false
    })
  };
  // Compatibility keys verified image, OS, architecture, native ABI, toolchain,
  // dependency lock, workspace identity, build configuration and security profile.
  // Live memory, disk and restore flags stay in observed state only.
  const compatibility = {
    schema: 'nyaninja/environment-compatibility/v1',
    imageIdentity: body.imageIdentity,
    os: body.os,
    arch: body.arch,
    nativeAbi: body.nativeAbi,
    toolchain: body.toolchain,
    lockfileDigest: body.lockfileDigest,
    workspaceDigest: body.workspaceDigest,
    buildConfigurationDigest: body.buildConfigurationDigest,
    securityProfile: body.securityProfile
  };
  const genome = {
    ...body,
    cpuSlots: body.observed.cpuSlots,
    availableMemoryBytes: body.observed.availableMemoryBytes,
    diskFreeBytes: body.observed.diskFreeBytes,
    restoredFromSnapshot: body.observed.restoredFromSnapshot,
    processesPreserved: false,
    digest: digest(body),
    compatibilityDigest: digest(compatibility)
  };
  const eligibility = environmentReuseEligible(genome);
  return Object.freeze({
    ...genome,
    compatibilityComplete: eligibility.eligible === true,
    reuseEligible: eligibility.eligible === true,
    reuseBlockedReason: eligibility.reason
  });
}

export function dependencyPreparationIdentity({
  environmentDigest,
  lockfileDigest,
  runtimeProfileDigest,
  buildRoot = ''
} = {}) {
  if (!SHA256.test(environmentDigest ?? '') || !SHA256.test(runtimeProfileDigest ?? '')) {
    throw new Error('DEPENDENCY_PREPARATION_IDENTITY_INVALID');
  }
  if (lockfileDigest != null && !SHA256.test(lockfileDigest)) throw new Error('DEPENDENCY_PREPARATION_IDENTITY_INVALID');
  return digest({
    schema: 'nyaninja/dependency-preparation/v1',
    environmentDigest,
    lockfileDigest,
    runtimeProfileDigest,
    buildRoot: typeof buildRoot === 'string' ? buildRoot : ''
  });
}

export function verifiedBuildIdentity({
  environmentDigest,
  planDigest,
  workspaceDigest,
  runtimeProfileDigest,
  buildRoot = ''
} = {}) {
  if (!SHA256.test(environmentDigest ?? '') || !SHA256.test(planDigest ?? '') ||
      !SHA256.test(workspaceDigest ?? '') || !SHA256.test(runtimeProfileDigest ?? '')) {
    throw new Error('VERIFIED_BUILD_IDENTITY_INVALID');
  }
  return digest({
    schema: 'nyaninja/verified-build-identity/v1',
    environmentDigest,
    planDigest,
    workspaceDigest,
    runtimeProfileDigest,
    buildRoot: typeof buildRoot === 'string' ? buildRoot : ''
  });
}
