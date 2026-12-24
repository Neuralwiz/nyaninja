import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createProjectWorld, markProjectWorldSnapshot, verifyProjectWorld, worldIdentitySurvivesSnapshotExpiration } from '../src/core/project-world.mjs';
import { createWakeRecipe, reconcileWake, verifyWakeRecipe } from '../src/core/wake-recipe.mjs';
import { bindCandidateVerificationEvidence, createCandidateVerificationContract } from '../src/core/candidate-verification-contract.mjs';
import { createActionIdentity, createActionMemoryRecord, inspectActionReuse, invalidateActionMemory, rejectExternalSideEffectReuse } from '../src/core/action-memory.mjs';
import { createRepositoryLaboratory, laboratoryExceedsStudioLimits, reconcileLaboratoryWithWorkspace } from '../src/core/repository-laboratory.mjs';
import { composeEnvironmentGenome, environmentReuseEligible, inspectEnvironmentReuse } from '../src/core/environment-genome.mjs';
import { runLaboratoryAcceptanceMission } from '../src/core/laboratory-mission.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const genome = sha('genome');
const revision = 'a'.repeat(40);

test('named project worlds survive snapshot expiration and never claim process checkpoints', () => {
  const world = createProjectWorld({
    projectId: 'proj-lab',
    name: 'baseline',
    kind: 'baseline',
    sourceRevision: revision,
    environmentGenomeDigest: genome,
    snapshotRef: { id: 'snap-1', status: 'present', imageIdentity: sha('image') },
    artifacts: [{ kind: 'workspace', digest: sha('artifact') }],
    wakeRecipeDigest: sha('wake')
  });
  assert.equal(verifyProjectWorld(world), true);
  assert.equal(world.filesystemOnly, true);
  assert.equal(world.processesPreserved, false);
  assert.equal(world.memoryCheckpoint, false);
  assert.equal(worldIdentitySurvivesSnapshotExpiration(world), true);
  const expired = markProjectWorldSnapshot(world, { id: 'snap-1', status: 'expired' });
  assert.equal(expired.worldId, world.worldId);
  assert.equal(expired.snapshotRef.status, 'expired');
  assert.throws(() => createProjectWorld({
    projectId: 'proj-lab', name: 'delivery', kind: 'verified_delivery',
    sourceRevision: revision, environmentGenomeDigest: genome
  }), /PROJECT_WORLD_DELIVERY_UNVERIFIED/);
});

test('wake recipes restart only allowlisted required services and reject arbitrary commands', () => {
  const recipe = createWakeRecipe({
    permissionScope: ['laboratory.wake.observe', 'laboratory.wake.preview'],
    sourceRevision: revision,
    environmentGenomeDigest: genome,
    services: [{
      id: 'preview', kind: 'preview_http', required: true, port: 4173,
      command: 'python3 -m http.server 4173 --bind 0.0.0.0'
    }]
  });
  assert.equal(verifyWakeRecipe(recipe), true);
  assert.throws(() => createWakeRecipe({
    permissionScope: ['laboratory.wake.preview'],
    sourceRevision: revision,
    environmentGenomeDigest: genome,
    services: [{ id: 'preview', kind: 'preview_http', required: true, port: 4173, command: 'curl https://example.test' }]
  }), /WAKE_RECIPE_COMMAND_NOT_ALLOWLISTED/);
  const lost = reconcileWake({
    recipe,
    observation: { jobs: [{ jobId: 'jdeadbeef', state: 'lost', port: 4173 }] },
    sourceRevision: revision,
    environmentGenomeDigest: genome
  });
  assert.equal(lost.status, 'restart_required');
  assert.equal(lost.processesPreserved, false);
  assert.deepEqual(lost.lostJobs, ['jdeadbeef']);
  assert.equal(reconcileWake({
    recipe, observation: { jobs: [] }, sourceRevision: revision,
    environmentGenomeDigest: genome, snapshotStatus: 'expired'
  }).reason, 'SNAPSHOT_EXPIRED');
  assert.equal(reconcileWake({
    recipe, observation: { jobs: [] }, sourceRevision: revision,
    environmentGenomeDigest: genome, imageCompatible: false
  }).reason, 'INCOMPATIBLE_IMAGE');
});

test('candidate verification rejects constructor-modified tests and mismatched evidence', () => {
  const candidateFiles = [{ path: 'src/add.mjs', content: 'export const add = (a, b) => a + b;\n' }];
  const baselineFiles = [{ path: 'src/add.mjs', content: 'export const add = (a, b) => a - b;\n' }];
  const acceptanceTests = [{ path: 'tests/add.test.mjs', content: 'import test from "node:test";\n' }];
  const contract = createCandidateVerificationContract({
    candidateId: 'add-fix',
    candidateFiles,
    baselineFiles,
    acceptanceTests,
    environmentDigest: genome,
    artifactDigest: sha('artifact')
  });
  assert.equal(contract.constructorMayModifyAcceptanceTests, false);
  assert.throws(() => createCandidateVerificationContract({
    candidateId: 'add-fix',
    candidateFiles: [...candidateFiles, acceptanceTests[0]],
    baselineFiles,
    acceptanceTests,
    environmentDigest: genome,
    artifactDigest: sha('artifact')
  }), /LABORATORY_CONSTRUCTOR_MODIFIED_ACCEPTANCE_TESTS/);
  const accepted = bindCandidateVerificationEvidence(contract, {
    evaluatorId: 'NyaNinjaRepairSandbox',
    contractDigest: contract.digest,
    candidateDigest: contract.candidateDigest,
    acceptanceTestDigest: contract.acceptanceTestDigest,
    environmentDigest: contract.environmentDigest,
    artifactDigest: contract.artifactDigest,
    status: 'passed',
    testPassed: true,
    logsDigest: sha('logs')
  });
  assert.equal(accepted.status, 'accepted');
  assert.equal(bindCandidateVerificationEvidence(contract, {
    ...accepted.evidence, evaluatorId: 'NyaNinjaExecutionAgent', status: 'passed', testPassed: true, logsDigest: sha('logs')
  }).reason, 'LABORATORY_EVALUATOR_MISMATCH');
  assert.equal(bindCandidateVerificationEvidence(contract, {
    evaluatorId: 'NyaNinjaRepairSandbox',
    contractDigest: contract.digest,
    candidateDigest: sha('other'),
    acceptanceTestDigest: contract.acceptanceTestDigest,
    environmentDigest: contract.environmentDigest,
    artifactDigest: contract.artifactDigest,
    status: 'passed', testPassed: true, logsDigest: sha('logs')
  }).reason, 'LABORATORY_EVIDENCE_MISMATCH');
});

test('action memory reuses only matching identities and invalidates downstream evidence', () => {
  const artifacts = [{ path: 'package-lock.json', content: '{"lockfileVersion":3}\n' }];
  const identity = createActionIdentity({
    kind: 'install',
    command: 'npm ci',
    inputsDigest: sha('inputs'),
    environmentDigest: genome,
    toolchainDigest: sha('toolchain'),
    policyDigest: sha('policy'),
    projectId: 'proj-lab'
  });
  const record = createActionMemoryRecord(identity, { logsDigest: sha('logs'), artifacts });
  assert.equal(inspectActionReuse(record, identity, { artifacts }).reuse, true);
  assert.equal(inspectActionReuse({ ...record, outputDigest: 'nope' }, identity, { artifacts }).reason, 'ACTION_CACHE_CORRUPTED');
  assert.equal(inspectActionReuse(record, identity).reason, 'ACTION_ARTIFACT_UNVERIFIED');
  assert.equal(inspectActionReuse(record, identity, {
    artifacts: [{ path: 'package-lock.json', content: '{"lockfileVersion":2}\n' }]
  }).reason, 'ACTION_ARTIFACT_MISMATCH');
  const otherProject = createActionIdentity({
    kind: 'install', command: 'npm ci', inputsDigest: sha('inputs'),
    environmentDigest: genome, toolchainDigest: sha('toolchain'), policyDigest: sha('policy'),
    projectId: 'proj-other'
  });
  assert.equal(inspectActionReuse(record, otherProject, { artifacts }).reason, 'ACTION_IDENTITY_MISMATCH');
  const store = {
    [identity.identity]: record,
    build: createActionMemoryRecord(createActionIdentity({
      kind: 'build', command: 'npm run build', inputsDigest: sha('inputs'),
      environmentDigest: genome, toolchainDigest: sha('toolchain'), policyDigest: sha('policy'),
      projectId: 'proj-lab'
    }), { logsDigest: sha('blogs'), artifacts: [{ path: 'dist/app.mjs', content: 'built\n' }] })
  };
  const invalidated = invalidateActionMemory(store, { kind: 'install', inputsDigest: sha('inputs'), projectId: 'proj-lab' });
  assert.equal(Object.keys(invalidated).length, 0);
  assert.equal(rejectExternalSideEffectReuse('github_writeback_publish'), true);
  assert.equal(rejectExternalSideEffectReuse('test'), false);
  const testIdentity = createActionIdentity({
    kind: 'test', command: 'npm test', inputsDigest: sha('inputs'),
    environmentDigest: genome, toolchainDigest: sha('toolchain'), policyDigest: sha('policy'),
    projectId: 'proj-lab'
  });
  const testRecord = createActionMemoryRecord(testIdentity, {
    logsDigest: sha('tlogs'), artifacts: [{ path: 'tests/add.test.mjs', content: 'ok\n' }]
  });
  assert.equal(inspectActionReuse(testRecord, testIdentity, {
    artifacts: [{ path: 'tests/add.test.mjs', content: 'ok\n' }]
  }).reason, 'ACTION_TEST_REQUIRES_INDEPENDENT_RETEST');
});

test('large repositories stay laboratory-owned when they exceed Studio workspace limits', () => {
  assert.equal(laboratoryExceedsStudioLimits({ fileCount: 301, totalBytes: 1000, largestFileBytes: 20 }), true);
  const laboratory = createRepositoryLaboratory({
    projectId: 'proj-lab',
    sourceRevision: revision,
    owner: 'laboratory',
    fileCount: 301,
    totalBytes: 12_000,
    largestFileBytes: 40,
    treeDigest: sha('tree')
  });
  assert.equal(laboratory.root, '/opt/nyaninja-lab');
  assert.equal(laboratory.competingSourceOfTruth, false);
  const reconciled = reconcileLaboratoryWithWorkspace({
    laboratory, workspaceDigest: sha('workspace'), workspaceFileCount: 12
  });
  assert.equal(reconciled.overwriteWorkspace, false);
  assert.equal(reconciled.status, 'laboratory_authoritative');
  const studioFiles = [
    { path: 'src/a.mjs', content: 'export const a = 1;\n' },
    { path: 'src/b.mjs', content: 'export const b = 2;\n' }
  ];
  const studioLab = createRepositoryLaboratory({
    projectId: 'proj-lab', sourceRevision: revision, owner: 'studio_workspace',
    files: studioFiles, totalBytes: 40, largestFileBytes: 22, treeDigest: undefined
  });
  const sameCountDifferentContent = [
    { path: 'src/a.mjs', content: 'export const a = 9;\n' },
    { path: 'src/b.mjs', content: 'export const b = 2;\n' }
  ];
  const diverged = reconcileLaboratoryWithWorkspace({
    laboratory: studioLab,
    workspaceDigest: studioLab.treeDigest,
    workspaceFileCount: 2,
    workspaceFiles: sameCountDifferentContent,
    laboratoryFiles: studioFiles
  });
  assert.equal(diverged.status, 'diverged');
  assert.equal(diverged.fileCountMatch, true);
  assert.equal(diverged.contentMatch, false);
  assert.equal(diverged.overwriteWorkspace, false);
  assert.throws(() => reconcileLaboratoryWithWorkspace({
    laboratory: studioLab, workspaceDigest: studioLab.treeDigest, workspaceFileCount: 2,
    workspaceFiles: [{ path: '../escape.mjs', content: 'x' }], laboratoryFiles: studioFiles
  }), /LABORATORY_PATH_DENIED/);
  assert.equal(reconcileLaboratoryWithWorkspace({
    laboratory: studioLab, workspaceDigest: studioLab.treeDigest, workspaceFileCount: 2,
    workspaceFiles: studioFiles, laboratoryFiles: studioFiles, concurrentEdit: true
  }).status, 'conflict');
  assert.equal(reconcileLaboratoryWithWorkspace({
    laboratory: studioLab, workspaceDigest: studioLab.treeDigest, workspaceFileCount: 2,
    workspaceFiles: studioFiles, laboratoryFiles: studioFiles, expectedSourceRevision: 'b'.repeat(40)
  }).status, 'stale_revision');
  assert.throws(() => createRepositoryLaboratory({
    projectId: 'proj-lab', sourceRevision: revision, owner: 'studio_workspace',
    fileCount: 301, totalBytes: 12_000, largestFileBytes: 40, treeDigest: sha('tree')
  }), /LABORATORY_STUDIO_LIMIT_EXCEEDED/);
});

test('laboratory mission orchestrator fails closed on verification failure and stale leases', async () => {
  const ok = async extra => ({ status: 'ok', ...extra });
  const adapters = {
    establishBaselineWorld: () => ok(),
    prepareVerifiedEnvironment: () => ok({ installationMs: 12 }),
    executeCandidateImprovement: () => ok(),
    independentlyEvaluate: ({ forceFailure } = {}) => forceFailure
      ? { status: 'failed', reason: 'LABORATORY_VERIFICATION_FAILED' }
      : ok({ correctness: 'passed', independent: true, evidenceDigest: sha('eval') }),
    publishVerifiedArtifacts: () => ok({ artifactDigest: sha('artifact') }),
    shutdownExecutionContainer: () => ok({ containerStopped: true, processesPreserved: false }),
    restoreProjectWorld: ({ snapshotExpired } = {}) => ok({
      worldIdentityPreserved: true, processesPreserved: false, filesystemRestored: true,
      snapshotExpired: snapshotExpired === true
    }),
    restartRequiredServices: () => ok({ authorizedRestart: true, processesPreserved: false }),
    reuseEligibleComputations: ({ corruptedCache } = {}) => corruptedCache
      ? { status: 'ok', reused: false, rejected: true, cacheHits: 0, operation: 'candidate_build_test' }
      : ok({ cacheHits: 2, operation: 'candidate_build_test', benchmark: { operation: 'candidate_build_test', durationMs: 4 } }),
    continueSameMission: ({ staleLease, concurrent } = {}) => staleLease
      ? { status: 'failed', accepted: false, duplicatedSideEffects: false }
      : concurrent
        ? ok({ duplicatedSideEffects: false, deduplicated: true })
        : ok({ duplicatedSideEffects: false, sameMission: true })
  };
  const passed = await runLaboratoryAcceptanceMission({ adapters });
  assert.equal(passed.status, 'passed');
  assert.equal(passed.metrics.correctness, 'passed');
  assert.equal(passed.cloudflareRuntime, 'not_run');
  const missingCorrectness = await runLaboratoryAcceptanceMission({
    adapters: {
      ...adapters,
      independentlyEvaluate: () => ok({ status: 'ok' })
    }
  });
  assert.equal(missingCorrectness.status, 'failed');
  assert.equal(missingCorrectness.reason, 'LABORATORY_CORRECTNESS_EVIDENCE_MISSING');
  const processCheckpoint = await runLaboratoryAcceptanceMission({
    adapters: {
      ...adapters,
      restoreProjectWorld: () => ok({ processesPreserved: true, filesystemRestored: true, worldIdentityPreserved: true })
    }
  });
  assert.equal(processCheckpoint.reason, 'UNEXPECTED_PROCESS_CHECKPOINT');
  const failed = await runLaboratoryAcceptanceMission({ adapters, inject: { verificationFailure: true } });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.verificationRejected, true);
});

test('environment reuse requires complete verified compatibility identity', () => {
  const observation = {
    schema: 'nyaninja/linux-computer-observation/v1',
    imageIdentity: 'a'.repeat(64),
    os: 'Linux 6.12.0',
    arch: 'x86_64',
    cpuSlots: 2,
    availableMemoryBytes: 512 * 1024 * 1024,
    diskFreeBytes: 1024 * 1024 * 1024,
    toolchain: [
      { name: 'node', available: true, version: 'v22.24.0' },
      { name: 'npm', available: true, version: '10.9.2' }
    ]
  };
  const complete = composeEnvironmentGenome({
    observation, lockfileDigest: 'b'.repeat(64), workspaceDigest: 'c'.repeat(64)
  });
  assert.equal(environmentReuseEligible(complete).eligible, true);
  const incomplete = composeEnvironmentGenome({
    observation: { ...observation, imageIdentity: null },
    lockfileDigest: 'b'.repeat(64), workspaceDigest: 'c'.repeat(64)
  });
  assert.equal(incomplete.reuseEligible, false);
  assert.equal(inspectEnvironmentReuse(complete, incomplete).reuse, false);
  const transient = composeEnvironmentGenome({
    observation: { ...observation, availableMemoryBytes: 64 * 1024 * 1024, diskFreeBytes: 8 },
    lockfileDigest: 'b'.repeat(64), workspaceDigest: 'c'.repeat(64)
  });
  assert.equal(transient.compatibilityDigest, complete.compatibilityDigest);
});
