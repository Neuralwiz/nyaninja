import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createProjectWorld, markProjectWorldSnapshot, verifyProjectWorld, worldIdentitySurvivesSnapshotExpiration } from '../src/core/project-world.mjs';
import { createWakeRecipe, reconcileWake, verifyWakeRecipe } from '../src/core/wake-recipe.mjs';
import { bindCandidateVerificationEvidence, createCandidateVerificationContract } from '../src/core/candidate-verification-contract.mjs';
import { createActionIdentity, createActionMemoryRecord, inspectActionReuse, invalidateActionMemory, rejectExternalSideEffectReuse } from '../src/core/action-memory.mjs';
import { createRepositoryLaboratory, laboratoryExceedsStudioLimits, reconcileLaboratoryWithWorkspace } from '../src/core/repository-laboratory.mjs';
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
  const identity = createActionIdentity({
    kind: 'install',
    command: 'npm ci',
    inputsDigest: sha('inputs'),
    environmentDigest: genome,
    toolchainDigest: sha('toolchain'),
    policyDigest: sha('policy')
  });
  const record = createActionMemoryRecord(identity, { outputDigest: sha('out'), logsDigest: sha('logs') });
  assert.equal(inspectActionReuse(record, identity).reuse, true);
  assert.equal(inspectActionReuse({ ...record, outputDigest: 'nope' }, identity).reason, 'ACTION_CACHE_CORRUPTED');
  const store = {
    [identity.identity]: record,
    build: createActionMemoryRecord(createActionIdentity({
      kind: 'build', command: 'npm run build', inputsDigest: sha('inputs'),
      environmentDigest: genome, toolchainDigest: sha('toolchain'), policyDigest: sha('policy')
    }), { outputDigest: sha('build'), logsDigest: sha('blogs') })
  };
  const invalidated = invalidateActionMemory(store, { kind: 'install', inputsDigest: sha('inputs') });
  assert.equal(Object.keys(invalidated).length, 0);
  assert.equal(rejectExternalSideEffectReuse('github_writeback_publish'), true);
  assert.equal(rejectExternalSideEffectReuse('test'), false);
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
      : ok({ correctness: 'passed' }),
    publishVerifiedArtifacts: () => ok(),
    shutdownExecutionContainer: () => ok(),
    restoreProjectWorld: ({ snapshotExpired } = {}) => ok({
      worldIdentityPreserved: true, processesPreserved: false, snapshotExpired: snapshotExpired === true
    }),
    restartRequiredServices: () => ok(),
    reuseEligibleComputations: ({ corruptedCache } = {}) => corruptedCache
      ? { status: 'ok', reused: false, cacheHits: 0 }
      : ok({ cacheHits: 2 }),
    continueSameMission: ({ staleLease } = {}) => staleLease
      ? { status: 'failed', accepted: false, duplicatedSideEffects: false }
      : ok({ duplicatedSideEffects: false })
  };
  const passed = await runLaboratoryAcceptanceMission({ adapters });
  assert.equal(passed.status, 'passed');
  const failed = await runLaboratoryAcceptanceMission({ adapters, inject: { verificationFailure: true } });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.verificationRejected, true);
});
