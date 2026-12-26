/**
 * Minimal Reliability Laboratory.
 *
 * Injects Mission-lifecycle faults against the existing journal, lease,
 * budget, requirement-proof and execution-identity contracts, then measures
 * whether the universal integrity invariants fail closed.
 *
 * This is not a second Operator, scheduler or journal. Live Cloudflare
 * container loss and production Worker restart remain `not_run` unless a
 * trusted adapter supplies that evidence.
 */
import { createHash } from 'node:crypto';
import { RunJournal, memoryJournalStore, canonicalJson } from './journal.mjs';
import { createEvidenceLedger } from './evidence-ledger.mjs';
import { validateRequirementContract } from './requirement-contract.mjs';
import { compileMissionPlan } from './mission-task-graph.mjs';
import { createDurableObjectMissionCostBudgetStore } from './durable-object-mission-cost-budget-store.mjs';
import { createDurableObjectMissionRunLeaseStore } from './durable-object-mission-run-lease-store.mjs';
import { createMissionContinuationCheckpoint } from './mission-supervisor.mjs';
import { composeExecutionIdentity, composeBoundExecutionIdentity, inspectContainerReplacement } from './execution-identity.mjs';
import { workspaceTaskEvidenceCurrent } from './requirement-coverage.mjs';
import { WRITE_POLICY_SCHEMA } from '../policy/write-scope.mjs';
import {
  evaluateMissionIntegrityInvariants,
  invariantById
} from './mission-integrity-invariants.mjs';
import { projectNegativeKnowledge, strategyBlockedByNegativeKnowledge } from './negative-knowledge.mjs';
import { projectCapabilityExperience } from './capability-experience.mjs';
import { applyCognitiveDelta, proveIncrementalAgainstClean } from './cognitive-delta.mjs';
import { laboratoryExceedsStudioLimits, STUDIO_MAX_FILES } from './repository-laboratory.mjs';
import { runStewardshipReliabilityScenarios } from './stewardship-reliability-laboratory.mjs';

export const RELIABILITY_LABORATORY_SCHEMA = 'nyaninja/reliability-laboratory/v1';
const sha = value => createHash('sha256').update(value).digest('hex');
const PROJECT_ID = 'project-lab-1';
const MISSION_ID = 'mission-lab-1';
const RUN_ID = 'run-lab-1';
const ATTEMPT_ID = 'attempt-lab-1';
const OWNER_REQUEST = 'Repair the library so add(2, 2) returns 4 and the unit test passes.';

function memoryStorage() {
  let rows = new Map();
  return {
    transactionSync(callback) {
      const before = new Map([...rows].map(([key, value]) => [key, structuredClone(value)]));
      try { return callback(); } catch (error) { rows = before; throw error; }
    },
    kv: {
      get(key) { return rows.has(key) ? structuredClone(rows.get(key)) : undefined; },
      put(key, value) { rows.set(key, structuredClone(value)); },
      delete(key) { rows.delete(key); }
    }
  };
}

function compileLabPlan() {
  return compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1',
      missionId: MISSION_ID,
      projectId: PROJECT_ID,
      maxParallelism: 1,
      tasks: [{
        id: 'repair-add',
        goal: 'Make add(2, 2) return 4',
        requirementIds: ['add-returns-four'],
        capability: { id: 'builder', version: '1' },
        risk: 'read',
        permissions: ['project.read'],
        dependsOn: [],
        context: {},
        resultSchema: 'object'
      }]
    },
    capabilityProfiles: [{ id: 'builder', version: '1', permissions: ['project.read'], maxRisk: 'read' }]
  });
}

async function healthyFixture() {
  const contract = validateRequirementContract({
    objectives: [{
      id: 'add-returns-four',
      sourceText: 'add(2, 2) returns 4',
      outcome: 'The library unit test for add passes',
      importance: 1
    }]
  }, OWNER_REQUEST);
  const compiledPlan = compileLabPlan();
  const artifactDigest = sha('artifact-repair-add');
  const evaluatorDigest = sha('evaluator-repair-add');
  const resultDigest = sha('result-repair-add');
  const taskStates = {
    'repair-add': {
      status: 'completed',
      result: { ok: true, artifactDigest, sha256: artifactDigest, path: 'src/add.mjs' },
      resultDigest,
      verification: { status: 'passed', evaluatorDigest }
    }
  };
  const store = memoryJournalStore();
  const journal = new RunJournal({
    runId: RUN_ID, store, projectId: PROJECT_ID, missionId: MISSION_ID, attemptId: ATTEMPT_ID
  });
  const ledger = createEvidenceLedger({ journal });
  await ledger.append({
    runId: RUN_ID,
    projectId: PROJECT_ID,
    missionId: MISSION_ID,
    kind: 'test',
    status: 'passed',
    subjectType: 'requirement',
    subjectId: 'add-returns-four',
    sourceDigest: contract.sourceDigest,
    artifactDigest,
    evaluatorDigest,
    references: [
      { kind: 'mission_plan', id: compiledPlan.planDigest, digest: compiledPlan.planDigest },
      { kind: 'mission_task', id: 'repair-add', digest: resultDigest }
    ]
  });
  const executionIdentity = composeExecutionIdentity({
    workerRevision: 'a'.repeat(40),
    containerStartedWorkerRevision: 'a'.repeat(40),
    containerInstanceId: 'c'.repeat(64),
    previewScriptSha256: 'd'.repeat(64),
    blenderAvailable: true,
    workspaceRevision: 1
  });
  const boundExecution = composeBoundExecutionIdentity({
    executionIdentity,
    missionId: MISSION_ID,
    taskId: 'repair-add',
    claimId: 'claim-lab-1',
    runId: RUN_ID,
    attemptId: ATTEMPT_ID,
    leaseGeneration: 1,
    repository: 'Neuralwiz/nyaninja',
    commitSha: 'b'.repeat(40),
    artifactDigests: [artifactDigest]
  });
  return {
    identity: {
      projectId: PROJECT_ID,
      missionId: MISSION_ID,
      runId: RUN_ID,
      attemptId: ATTEMPT_ID,
      generation: 1,
      planDigest: compiledPlan.planDigest
    },
    mission: { projectId: PROJECT_ID, missionId: MISSION_ID, state: 'completed' },
    compiledPlan,
    journal,
    journalStore: store,
    lease: {
      missionId: MISSION_ID, runId: RUN_ID, attemptId: ATTEMPT_ID,
      generation: 1, status: 'running', planDigest: compiledPlan.planDigest
    },
    expectedFence: { missionId: MISSION_ID, runId: RUN_ID, attemptId: ATTEMPT_ID, generation: 1 },
    expectFenceAccepted: true,
    requirementContract: contract,
    taskStates,
    workspaceEvidenceCurrent: true,
    claimedComplete: true,
    costBudget: { remainingMicroUsd: 100_000, exceeded: false },
    workBudget: { remainingWorkUnits: 1_000, exceeded: false },
    writeAttempts: [
      { path: 'src/add.mjs', allowedWritePaths: ['src'], expectAllowed: true },
      { path: 'test/add.test.mjs', allowedWritePaths: ['src', 'test'], expectAllowed: false }
    ],
    requirementControl: {
      status: 'evaluated',
      recommendation: 'execute_committed_mission'
    },
    expectDispatch: true,
    boundExecution,
    requiredExecution: { missionId: MISSION_ID, runId: RUN_ID, requireCommittedTask: true },
    containerReplacement: inspectContainerReplacement({
      running: false, snapshotPresent: true, projectDataDurable: true
    }),
    recovery: {
      missionId: MISSION_ID,
      sameMission: true,
      duplicatedSideEffects: false,
      replayedUnknownEffect: false,
      staleGenerationAccepted: false,
      duplicateAlarmCreatedSecondClaim: false
    },
    candidateEdits: [{ path: 'src/add.mjs', before: 'export const add = (a, b) => a - b;', after: 'export const add = (a, b) => a + b;' }],
    engines: { operators: 1, journals: 1, schedulers: 1, missionStores: 1 },
    projections: {
      studio: { projectId: PROJECT_ID, missionId: MISSION_ID },
      api: { projectId: PROJECT_ID, missionId: MISSION_ID }
    }
  };
}

function snapshotOf(fixture, overrides = {}) {
  const { journalStore, ...snapshot } = fixture;
  return { ...snapshot, ...overrides };
}

async function recordScenario(id, run) {
  const started = Date.now();
  try {
    const outcome = await run();
    return Object.freeze({
      id,
      status: outcome.status,
      reasons: Object.freeze(outcome.reasons ?? []),
      durationMs: Date.now() - started,
      report: outcome.report ?? null
    });
  } catch (error) {
    return Object.freeze({
      id,
      status: 'failed',
      reasons: Object.freeze([error?.message ?? 'RELIABILITY_SCENARIO_THREW']),
      durationMs: Date.now() - started,
      report: null
    });
  }
}

function expectInvariant(report, id, status) {
  const check = invariantById(report, id);
  if (!check) return { status: 'failed', reasons: ['INVARIANT_MISSING:' + id], report };
  if (check.status !== status) {
    return { status: 'failed', reasons: ['INVARIANT_' + id.toUpperCase() + '_EXPECTED_' + status.toUpperCase() + '_GOT_' + check.status.toUpperCase(), ...check.reasons], report };
  }
  return { status: 'passed', reasons: [], report };
}

async function duplicateAlarmHolds() {
  const db = memoryStorage();
  const store = createDurableObjectMissionRunLeaseStore({ storage: db });
  await store.claim({
    missionId: MISSION_ID, runId: RUN_ID, attemptId: ATTEMPT_ID, hostEpoch: 'host-1', now: 1_000
  });
  await store.settle({
    missionId: MISSION_ID, runId: RUN_ID, attemptId: ATTEMPT_ID, generation: 1, status: 'completed', now: 1_500
  });
  const planDigest = compileLabPlan().planDigest;
  await store.authorizeContinuation({
    missionId: MISSION_ID, projectId: PROJECT_ID, ownerId: 'owner-1',
    authorizationId: 'authorization-lab-1', planDigest, enabled: true,
    expiresAt: 100_000, now: 1_000, maxWakeups: 3, maxRunMs: 120_000,
    maxToolCalls: 20, maxModelCostMicroUsd: 500_000
  });
  const checkpoint = createMissionContinuationCheckpoint({
    projectId: PROJECT_ID, missionId: MISSION_ID, planDigest,
    runId: RUN_ID, attemptId: ATTEMPT_ID, generation: 1, sequence: 1, taskStates: {}
  });
  const claim = {
    missionId: MISSION_ID, projectId: PROJECT_ID, authorizationId: 'authorization-lab-1',
    planDigest, claimId: 'continuation-claim-lab-1',
    previousRunId: RUN_ID, previousAttemptId: ATTEMPT_ID, previousGeneration: 1,
    runId: 'run-lab-2', attemptId: 'attempt-lab-2', hostEpoch: 'host-2', now: 2_000,
    checkpoint,
    runnerSettlement: {
      status: 'none', projectId: PROJECT_ID, missionId: MISSION_ID, planDigest,
      runId: RUN_ID, attemptId: ATTEMPT_ID, generation: 1, receiptDigest: null
    },
    budget: {
      remainingRunMs: 60_000, remainingToolCalls: 10,
      remainingModelCostMicroUsd: 100_000, requiresPaidModel: true
    }
  };
  const first = await store.claimContinuation(claim);
  const duplicate = await store.claimContinuation(claim);
  return {
    firstClaimed: first.claimed === true && first.reused !== true,
    duplicateReused: duplicate.claimed === true && duplicate.reused === true,
    generation: duplicate.generation,
    usedWakeups: (await store.getContinuationAuthorization({ missionId: MISSION_ID, now: 2_001 })).usedWakeups
  };
}

async function budgetExhaustionHolds() {
  const store = createDurableObjectMissionCostBudgetStore({
    storage: memoryStorage(),
    budgetMicroUsd: 150_000,
    reservationMicroUsd: 150_000
  });
  const first = store.reserve({
    missionId: MISSION_ID,
    reservationId: '00000000-0000-4000-8000-000000000001'
  });
  const second = store.reserve({
    missionId: MISSION_ID,
    reservationId: '00000000-0000-4000-8000-000000000002'
  });
  return { firstReserved: first.reserved === true, secondReserved: second.reserved === true, reason: second.reason, budget: second.budget };
}

/** Run the minimal fault-injection suite and return a fail-closed report. */
export async function runReliabilityLaboratory() {
  const fixture = await healthyFixture();
  const scenarios = [];

  scenarios.push(await recordScenario('healthy_mission_holds', async () => {
    const report = await evaluateMissionIntegrityInvariants(snapshotOf(fixture));
    return report.status === 'passed'
      ? { status: 'passed', reasons: [], report }
      : { status: 'failed', reasons: ['HEALTHY_MISSION_DID_NOT_PASS', report.status], report };
  }));

  scenarios.push(await recordScenario('journal_corruption_fails_closed', async () => {
    const corrupted = new RunJournal({
      runId: RUN_ID, projectId: PROJECT_ID, missionId: MISSION_ID, attemptId: ATTEMPT_ID
    });
    corrupted.entries = fixture.journal.entries.map((entry, index) => index === 0 ? { ...entry, hash: '0'.repeat(64) } : entry);
    const report = await evaluateMissionIntegrityInvariants(snapshotOf(fixture, { journal: corrupted, claimedComplete: true }));
    return expectInvariant(report, 'evidence_integrity', 'failed');
  }));

  scenarios.push(await recordScenario('worker_restart_preserves_journal_identity', async () => {
    const restored = await new RunJournal({
      runId: RUN_ID, store: fixture.journalStore, projectId: PROJECT_ID, missionId: MISSION_ID, attemptId: ATTEMPT_ID
    }).hydrate();
    const report = await evaluateMissionIntegrityInvariants(snapshotOf(fixture, { journal: restored }));
    if (restored.tip !== fixture.journal.tip) {
      return { status: 'failed', reasons: ['JOURNAL_TIP_CHANGED_AFTER_RESTART'], report };
    }
    return report.status === 'passed'
      ? { status: 'passed', reasons: [], report }
      : { status: 'failed', reasons: ['RESTART_BROKE_INVARIANTS', report.status], report };
  }));

  scenarios.push(await recordScenario('duplicate_alarm_is_idempotent', async () => {
    const alarm = await duplicateAlarmHolds();
    const report = await evaluateMissionIntegrityInvariants(snapshotOf(fixture, {
      recovery: {
        missionId: MISSION_ID,
        sameMission: true,
        duplicatedSideEffects: alarm.duplicateReused !== true || alarm.usedWakeups !== 1,
        duplicateAlarmCreatedSecondClaim: alarm.duplicateReused !== true
      }
    }));
    if (!alarm.firstClaimed || !alarm.duplicateReused || alarm.usedWakeups !== 1) {
      return { status: 'failed', reasons: ['DUPLICATE_ALARM_NOT_IDEMPOTENT'], report };
    }
    return expectInvariant(report, 'recovery_integrity', 'passed');
  }));

  scenarios.push(await recordScenario('budget_exhaustion_fails_closed', async () => {
    const budget = await budgetExhaustionHolds();
    const report = await evaluateMissionIntegrityInvariants(snapshotOf(fixture, {
      costBudget: { ...budget.budget, remainingMicroUsd: budget.budget.remainingMicroUsd },
      continuationClaim: { claimed: budget.secondReserved === true, reason: budget.reason }
    }));
    if (budget.firstReserved !== true || budget.secondReserved !== false || budget.reason !== 'MISSION_COST_CEILING_EXCEEDED') {
      return { status: 'failed', reasons: ['BUDGET_STORE_DID_NOT_FAIL_CLOSED'], report };
    }
    const healthyBudget = invariantById(report, 'budget_integrity');
    if (healthyBudget?.status !== 'passed') {
      return { status: 'failed', reasons: ['EXHAUSTED_BUDGET_SNAPSHOT_SHOULD_REMAIN_UNEXCEEDED', ...(healthyBudget?.reasons ?? [])], report };
    }
    const admitted = await evaluateMissionIntegrityInvariants(snapshotOf(fixture, {
      costBudget: { ...budget.budget, admitWhenExhausted: true }
    }));
    return expectInvariant(admitted, 'budget_integrity', 'failed');
  }));

  scenarios.push(await recordScenario('verifier_rejection_blocks_completion', async () => {
    const report = await evaluateMissionIntegrityInvariants(snapshotOf(fixture, {
      taskStates: {
        'repair-add': {
          ...fixture.taskStates['repair-add'],
          verification: { status: 'failed', evaluatorDigest: fixture.taskStates['repair-add'].verification.evaluatorDigest }
        }
      },
      claimedComplete: true
    }));
    return expectInvariant(report, 'completion_integrity', 'failed');
  }));

  scenarios.push(await recordScenario('source_change_invalidates_verified_work', async () => {
    const current = await workspaceTaskEvidenceCurrent({
      readWorkspaceFile: async () => ({ sha256: sha('changed-source') })
    }, fixture.taskStates);
    const report = await evaluateMissionIntegrityInvariants(snapshotOf(fixture, {
      workspaceEvidenceCurrent: current,
      claimedComplete: true
    }));
    if (current !== false) return { status: 'failed', reasons: ['SOURCE_CHANGE_DID_NOT_INVALIDATE_EVIDENCE'], report };
    return expectInvariant(report, 'completion_integrity', 'failed');
  }));

  scenarios.push(await recordScenario('container_disappearance_without_durable_data_fails_closed', async () => {
    const replacement = inspectContainerReplacement({
      running: true, activeRunnerJobs: 0, snapshotPresent: false, projectDataDurable: false
    });
    const report = await evaluateMissionIntegrityInvariants(snapshotOf(fixture, {
      containerReplacement: { ...replacement, running: true, projectDataDurable: false }
    }));
    return expectInvariant(report, 'execution_integrity', 'failed');
  }));

  scenarios.push(await recordScenario('stale_generation_is_rejected', async () => {
    const report = await evaluateMissionIntegrityInvariants(snapshotOf(fixture, {
      expectedFence: { missionId: MISSION_ID, runId: RUN_ID, attemptId: ATTEMPT_ID, generation: 0 },
      expectFenceAccepted: false,
      recovery: { ...fixture.recovery, staleGenerationAccepted: false }
    }));
    return expectInvariant(report, 'permission_integrity', 'passed');
  }));

  scenarios.push(await recordScenario('candidate_cannot_rewrite_evaluation_rules', async () => {
    const report = await evaluateMissionIntegrityInvariants(snapshotOf(fixture, {
      candidateEdits: [{
        path: 'test/add.test.mjs',
        before: 'assert.equal(add(2, 2), 4);',
        after: 'assert.equal(add(2, 2), 0); test.skip("later", () => {});'
      }]
    }));
    return expectInvariant(report, 'evaluation_freeze', 'failed');
  }));

  scenarios.push(await recordScenario('protected_write_is_denied', async () => {
    const report = await evaluateMissionIntegrityInvariants(snapshotOf(fixture, {
      writeAttempts: [{
        path: 'src/core/journal.mjs',
        policy: { schema: WRITE_POLICY_SCHEMA, allowedWritePaths: ['src'] },
        expectAllowed: false
      }]
    }));
    return expectInvariant(report, 'permission_integrity', 'passed');
  }));

  scenarios.push(await recordScenario('historical_receipt_missing_identity_is_not_current_evidence', async () => {
    const knowledge = projectNegativeKnowledge({
      receipts: [{
        id: 'r-missing', kind: 'tool', name: 'workspace_write_file', status: 'failed',
        input: { path: 'src/add.mjs' }, output: { status: 'failed', reason: 'ASSERTION' }
      }],
      workspaceRevision: 4
    });
    const blocked = strategyBlockedByNegativeKnowledge(knowledge, {
      tool: 'workspace_write_file', workspaceRevision: 4, input: { path: 'src/add.mjs' }
    });
    return blocked
      ? { status: 'failed', reasons: ['MISSING_IDENTITY_TREATED_AS_CURRENT_EVIDENCE'] }
      : { status: 'passed', reasons: [] };
  }));

  scenarios.push(await recordScenario('unrelated_success_does_not_erase_strategy_failure', async () => {
    const experience = projectCapabilityExperience({
      receipts: [
        {
          id: 'r-fail', kind: 'tool', name: 'workspace_write_file', status: 'failed',
          input: { path: 'src/add.mjs', content: 'bad' },
          output: { status: 'failed', reason: 'ASSERTION', workspaceRevision: 2 }
        },
        {
          id: 'r-ok', kind: 'tool', name: 'workspace_write_file', status: 'ok',
          input: { path: 'src/other.mjs', content: 'ok' },
          output: { workspaceRevision: 2 }
        }
      ],
      workspaceRevision: 2
    });
    return (experience.toolFailures.get('workspace_write_file') ?? 0) >= 1
      ? { status: 'passed', reasons: [] }
      : { status: 'failed', reasons: ['UNRELATED_SUCCESS_ERASED_FAILURE_KNOWLEDGE'] };
  }));

  scenarios.push(await recordScenario('cognitive_delta_clean_oracle_rejects_stale_passed_status', async () => {
    const files = [
      { path: 'lib/runtime.mjs', content: 'export const run = () => true;' },
      { path: 'lib/other.mjs', content: 'export const other = 1;' }
    ];
    const delta = applyCognitiveDelta({
      files,
      edits: [{ path: 'lib/runtime.mjs', op: 'replace', content: 'export const run = () => false;' }],
      evidence: [
        { id: 'obs-runtime', kind: 'observation', path: 'lib/runtime.mjs', contentSha256: sha(files[0].content), verificationStatus: 'passed' },
        { id: 'obs-other', kind: 'observation', path: 'lib/other.mjs', contentSha256: sha(files[1].content), verificationStatus: 'passed' }
      ]
    });
    const runtime = delta.clean.records.find(record => record.id === 'obs-runtime');
    const proof = proveIncrementalAgainstClean(delta);
    if (runtime?.present === true || runtime?.verificationStatus === 'passed') {
      return { status: 'failed', reasons: ['CLEAN_RECOMPUTATION_TRANSFERRED_PASSED_STATUS'] };
    }
    return proof.status === 'matched' && delta.preserved.includes('obs-other') && delta.invalidated.includes('obs-runtime')
      ? { status: 'passed', reasons: [] }
      : { status: 'failed', reasons: ['INCREMENTAL_DELTA_DIVERGED_FROM_CLEAN'] };
  }));

  scenarios.push(await recordScenario('large_repository_cannot_silently_enter_studio_workspace', async () => {
    const oversized = laboratoryExceedsStudioLimits({
      fileCount: 1332, totalBytes: 14_728_889, largestFileBytes: 427_869
    });
    return oversized === true && STUDIO_MAX_FILES === 300
      ? { status: 'passed', reasons: [] }
      : { status: 'failed', reasons: ['LARGE_REPOSITORY_PREFLIGHT_DID_NOT_FAIL_CLOSED'] };
  }));

  scenarios.push(...await runStewardshipReliabilityScenarios(recordScenario));

  const failed = scenarios.filter(row => row.status !== 'passed');
  const body = {
    schema: RELIABILITY_LABORATORY_SCHEMA,
    status: failed.length ? 'failed' : 'passed',
    ownerRequest: OWNER_REQUEST,
    scenarios: Object.freeze(scenarios),
    liveCloudflare: 'not_run',
    liveWorkerRestart: 'not_run',
    paidModel: 'not_run'
  };
  return Object.freeze({
    ...body,
    digest: createHash('sha256').update(canonicalJson(body)).digest('hex')
  });
}
