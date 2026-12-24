import test from 'node:test';
import assert from 'node:assert/strict';
import { composeEnvironmentGenome, dependencyPreparationIdentity, runtimeProfileFromComputerObservation, verifiedBuildIdentity } from '../src/core/environment-genome.mjs';

const observation = {
  schema: 'nyaninja/linux-computer-observation/v1',
  imageIdentity: 'a'.repeat(64),
  os: 'Linux 6.12.0',
  arch: 'x86_64',
  cpuSlots: 2,
  availableMemoryBytes: 512 * 1024 * 1024,
  diskFreeBytes: 1024 * 1024 * 1024,
  restoredFromSnapshot: false,
  processesPreserved: true,
  toolchain: [
    { name: 'node', available: true, version: 'v22.24.0' },
    { name: 'npm', available: true, version: '10.9.2' },
    { name: 'python3', available: true, version: 'Python 3.11.2' },
    { name: 'git', available: true, version: 'git version 2.39.5' }
  ]
};

test('environment genome binds observation, lockfile and restoration reference', () => {
  const genome = composeEnvironmentGenome({
    observation,
    lockfileDigest: 'b'.repeat(64),
    workspaceDigest: 'c'.repeat(64),
    snapshotId: 'snap-1',
    securityProfile: 'execution_internet'
  });
  assert.equal(genome.schema, 'nyaninja/environment-genome/v1');
  assert.match(genome.digest, /^[a-f0-9]{64}$/);
  assert.equal(genome.imageIdentity, observation.imageIdentity);
  assert.equal(composeEnvironmentGenome({
    observation, lockfileDigest: 'b'.repeat(64), workspaceDigest: 'c'.repeat(64),
    snapshotId: 'snap-1', securityProfile: 'execution_internet'
  }).digest, genome.digest);
  assert.notEqual(composeEnvironmentGenome({
    observation, lockfileDigest: 'd'.repeat(64), workspaceDigest: 'c'.repeat(64),
    snapshotId: 'snap-1', securityProfile: 'execution_internet'
  }).digest, genome.digest);
  const restored = composeEnvironmentGenome({
    observation: { ...observation, restoredFromSnapshot: true, processesPreserved: false, availableMemoryBytes: 256 * 1024 * 1024 },
    lockfileDigest: 'b'.repeat(64), workspaceDigest: 'c'.repeat(64),
    snapshotId: 'snap-1', securityProfile: 'execution_internet'
  });
  assert.notEqual(restored.digest, genome.digest);
  assert.equal(restored.compatibilityDigest, genome.compatibilityDigest);
});

test('runtime profile is derived from the computer observation instead of a second probe', () => {
  const profile = runtimeProfileFromComputerObservation(observation);
  assert.equal(profile.tools.node.version, '22.24.0');
  assert.equal(profile.tools.npm.version, '10.9.2');
  assert.equal(profile.tools.python3.version, '3.11.2');
  assert.equal(profile.tools.git.version, '2.39.5');
});

test('dependency preparation identity changes when the lockfile changes', () => {
  const first = dependencyPreparationIdentity({
    environmentDigest: 'e'.repeat(64),
    lockfileDigest: 'f'.repeat(64),
    runtimeProfileDigest: '1'.repeat(64)
  });
  const second = dependencyPreparationIdentity({
    environmentDigest: 'e'.repeat(64),
    lockfileDigest: '2'.repeat(64),
    runtimeProfileDigest: '1'.repeat(64)
  });
  assert.notEqual(first, second);
});

test('verified build identity changes when the workspace digest changes', () => {
  const first = verifiedBuildIdentity({
    environmentDigest: 'e'.repeat(64),
    planDigest: 'a'.repeat(64),
    workspaceDigest: 'b'.repeat(64),
    runtimeProfileDigest: 'c'.repeat(64)
  });
  const second = verifiedBuildIdentity({
    environmentDigest: 'e'.repeat(64),
    planDigest: 'a'.repeat(64),
    workspaceDigest: 'd'.repeat(64),
    runtimeProfileDigest: 'c'.repeat(64)
  });
  assert.notEqual(first, second);
});
