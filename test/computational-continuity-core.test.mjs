import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createActionIdentity, createActionMemoryRecord } from '../src/core/action-memory.mjs';
import {
  createContinuityIdentity,
  deriveAdaptiveShellBudget,
  inspectContinuityReuse,
  laboratoryReuseBenefit,
  preserveRecoveryIntegrity
} from '../src/core/computational-continuity.mjs';
import { runComputationalContinuityExperiment } from '../src/core/computational-continuity-mission.mjs';
import { RunJournal } from '../src/core/journal.mjs';
import { createPatternEngine } from '../src/patterns/pattern-engine.mjs';
import { createCognitiveSkillEngine } from '../src/reality/cognitive-skill-engine.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');

test('continuity reuse rejects incompatible environments and corrupted records', () => {
  const identity = createActionIdentity({
    kind: 'install',
    command: 'npm install --no-save --package-lock=false --no-audit --no-fund',
    inputsDigest: sha('inputs'),
    environmentDigest: sha('env'),
    toolchainDigest: sha('toolchain'),
    policyDigest: sha('policy'),
    projectId: 'proj-lab'
  });
  const artifacts = [{ path: 'package-lock.json', content: '{"lockfileVersion":3}\n' }];
  const record = createActionMemoryRecord(identity, { logsDigest: sha('logs'), artifacts });
  assert.equal(inspectContinuityReuse({
    record, identity, expected: { environmentDigest: sha('env'), projectId: 'proj-lab', artifacts }
  }).reuse, true);
  assert.equal(inspectContinuityReuse({
    record, identity, expected: { environmentDigest: sha('other-env'), projectId: 'proj-lab', artifacts }
  }).reason, 'INCOMPATIBLE_ENVIRONMENT');
  assert.equal(inspectContinuityReuse({
    record: { ...record, outputDigest: 'corrupt' }, identity, expected: { environmentDigest: sha('env'), projectId: 'proj-lab', artifacts }
  }).reason, 'ACTION_CACHE_CORRUPTED');
  const continuity = createContinuityIdentity({
    projectId: 'proj-lab', sourceRevision: sha('rev'),
    environmentDigest: sha('env'), toolchainDigest: sha('toolchain'), policyDigest: sha('policy')
  });
  assert.equal(continuity.projectId, 'proj-lab');
});

test('recovery integrity preserves ownership, mission, budget and evidence without process restore', () => {
  const before = {
    projectId: 'proj-lab', missionId: 'mission-one', remainingUsd: 4.5, evidenceDigest: sha('evidence'), worldId: sha('world')
  };
  const after = { ...before, missionId: 'mission-two' };
  const preserved = preserveRecoveryIntegrity({ before, after, processesPreserved: false });
  assert.equal(preserved.status, 'passed');
  assert.equal(preserved.processesPreserved, false);
  assert.equal(preserveRecoveryIntegrity({
    before, after: { ...after, remainingUsd: 9 }, processesPreserved: false
  }).status, 'failed');
  assert.equal(preserveRecoveryIntegrity({
    before, after, processesPreserved: true
  }).reason, 'FILESYSTEM_RESTORE_CLAIMED_PROCESS_MEMORY');
});

test('adaptive shell budget fails closed and never raises the existing ceiling', () => {
  const budget = deriveAdaptiveShellBudget({
    telemetry: {
      runtimeId: 'project-runtime', observedAtMs: Date.now(),
      cpuSlots: 2, activeCpuProcesses: 0, availableMemoryBytes: 2_000_000_000,
      memoryPerTaskBytes: 512_000_000, runnerSlots: 6, activeRunnerJobs: 0,
      diskFreeBytes: 8_000_000_000, diskPerTaskBytes: 256_000_000
    },
    planMaxParallelism: 4
  });
  assert.equal(budget.maxParallelism <= 4, true);
  assert.equal(budget.maxRunningJobs <= 6, true);
  const fallback = deriveAdaptiveShellBudget({ telemetry: null, planMaxParallelism: 4 });
  assert.equal(fallback.maxParallelism, 0);
  assert.equal(fallback.source, 'telemetry-unavailable');
});

test('laboratory reuse is recorded only after measured benefit and independent verification', async () => {
  const journal = new RunJournal({ runId: 'continuity-skill', missionId: 'mission-skill', projectId: 'project-skill' });
  const patternEngine = createPatternEngine({ journal });
  const skillEngine = createCognitiveSkillEngine({ journal, patternEngine });
  await journal.append({
    kind: 'tool', name: 'project_build', status: 'ok',
    input: { revision: 2 }, output: { cacheHit: true }
  });
  const receipt = journal.entries.at(-1);
  await assert.rejects(skillEngine.recordLaboratoryReuseExperience({
    experience: {
      cacheHits: 1, measuredBenefit: true, coldMs: 20, warmMs: 5,
      independentVerification: { status: 'failed', independent: true }
    },
    sourceReceipts: [{ id: receipt.id, hash: receipt.hash }]
  }), /LABORATORY_REUSE_UNVERIFIED/);
  const recorded = await skillEngine.recordLaboratoryReuseExperience({
    experience: {
      cacheHits: 2, measuredBenefit: true, coldMs: 40, warmMs: 12,
      evidenceDigest: sha('evidence'),
      independentVerification: { status: 'passed', independent: true }
    },
    sourceReceipts: [{ id: receipt.id, hash: receipt.hash }]
  });
  assert.equal(recorded.grantsPermission, false);
  const retrieved = await skillEngine.retrieveSkills({ query: 'Reuse the laboratory install after restore' });
  assert.equal(retrieved.some(item => item.experienceId === recorded.experienceId), true);
  const investigation = await skillEngine.retrieveSkills({ query: 'Find GET /health' });
  assert.equal(investigation.some(item => item.experienceId === recorded.experienceId), false);
  assert.equal(laboratoryReuseBenefit({
    coldMs: 40, warmMs: 12, cacheHits: 2,
    independentVerification: { status: 'passed', independent: true }
  }).eligible, true);
});

test('continuity experiment requires second-mission reuse and independent retest', async () => {
  const adapters = {
    establishMissionOne: async () => ({ status: 'ok' }),
    runMissionOneBuild: async () => ({ status: 'ok', installationMs: 8, testRan: true }),
    independentlyVerify: async () => ({ status: 'ok', correctness: 'passed' }),
    shutdownExecutionContainer: async () => ({ status: 'ok' }),
    restoreProjectWorld: async () => ({ status: 'ok', processesPreserved: false, worldIdentityPreserved: true }),
    wakeRequiredServices: async ({ incompatibleEnvironment }) => incompatibleEnvironment
      ? { status: 'failed', reason: 'INCOMPATIBLE_IMAGE' }
      : { status: 'ok' },
    runMissionTwoReuse: async ({ corruptedCache, staleLease, concurrent } = {}) => {
      if (staleLease) return { status: 'ok', accepted: false };
      if (corruptedCache) return { status: 'ok', reused: false, cacheHits: 0 };
      if (concurrent) return { status: 'ok', duplicatedSideEffects: false, cacheHits: 1 };
      return { status: 'ok', reused: true, cacheHits: 1, installationMs: 1 };
    },
    runMissionTwoRetest: async () => ({ status: 'ok', testRan: true }),
    recordContinuityEvidence: async () => ({
      status: 'ok',
      recoveryIntegrity: { status: 'passed' }
    })
  };
  const passed = await runComputationalContinuityExperiment({ adapters });
  assert.equal(passed.status, 'passed');
  assert.equal(passed.secondMissionReused, true);
  const incompatible = await runComputationalContinuityExperiment({
    adapters, inject: { incompatibleEnvironment: true }
  });
  assert.equal(incompatible.status, 'failed');
  assert.equal(incompatible.incompatibleEnvironmentRejected, true);
});

test('recovery requires explicit ownership and a nonnegative budget', () => {
  const state = { missionId: 'mission', remainingUsd: 1, evidenceDigest: sha('evidence') };
  assert.equal(preserveRecoveryIntegrity({ before: state, after: state }).status, 'failed');
  const negative = { ...state, projectId: 'project', remainingUsd: -1 };
  assert.equal(preserveRecoveryIntegrity({ before: negative, after: negative }).status, 'failed');
});

test('Laboratory savings require a positive measured improvement and integer cache hits', async () => {
  const independentVerification = { status: 'passed', independent: true };
  const journal = new RunJournal({ runId: 'invalid-lab', missionId: 'mission', projectId: 'project' });
  const skillEngine = createCognitiveSkillEngine({ journal, patternEngine: createPatternEngine({ journal }) });
  await journal.append({ kind: 'tool', name: 'project_build', status: 'ok', input: {}, output: {} });
  const receipt = journal.entries.at(-1);
  for (const [coldMs, warmMs, cacheHits] of [[-1,-2,1],[10,-1,1],[10,10,1],[10,5,0.5],[10,5,Infinity],[null,5,1]]) {
    const experience = { coldMs, warmMs, cacheHits, independentVerification, measuredBenefit: true };
    assert.equal(laboratoryReuseBenefit(experience).eligible, false);
    await assert.rejects(skillEngine.recordLaboratoryReuseExperience({
      experience, sourceReceipts: [{ id: receipt.id, hash: receipt.hash }]
    }), /LABORATORY_REUSE_BENEFIT_UNPROVEN/);
  }
  assert.equal(laboratoryReuseBenefit({ coldMs: 10, warmMs: 5, cacheHits: 1, independentVerification }).eligible, true);
});
