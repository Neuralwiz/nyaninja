import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { compileMissionPlan, deriveTaskReadiness } from '../src/core/mission-task-graph.mjs';
import { createMemoryMissionTaskStore, runMissionTaskGraph } from '../src/core/mission-task-scheduler.mjs';
import { createMissionTaskRunnerExecutor } from '../src/runner/mission-task-runner-executor.mjs';
import { reconcileRunnerTaskSettlements } from '../src/runner/runner-mission-settlement.mjs';
import { buildRunnerMissionTaskSettlementEvent } from '../src/runner/runner-bridge.mjs';
import { projectChatActivityFromEvents } from '../src/runner/chat-activity-projection.mjs';
import { createRepairVerificationOrchestrator } from '../src/core/repair-verification-orchestrator.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const projectId = 'd'.repeat(32);
const missionId = 'mission-engineering-loop';
const runId = 'chat-run-engineering-loop';
const attemptId = 'attempt-engineering-loop';
const fence = { missionId, runId, attemptId, generation: 4 };
const sourceCommitSha = 'c'.repeat(40);
const workspaceRevision = 12;
const artifactDigest = sha('compiled-dist-artifact');

function fakeStorage() {
  let cursor = null;
  return {
    async get() { return cursor; },
    async put(_key, value) { cursor = value; },
    async delete() { cursor = null; }
  };
}

function successfulBuild() {
  return {
    schema: 'nyaninja/project-build-result/v1',
    status: 'commands_passed',
    workspaceRevision,
    workspaceIntegrityStatus: 'verified',
    artifactStatus: 'captured',
    artifactManifest: { workspaceRevision, artifactDigest },
    browserStatus: 'inspected',
    browserEvidence: {
      artifactDigest, status: 'inspected', errorCount: 0,
      readyState: 'complete', screenshotCaptured: true, screenshotDigest: sha('browser-screenshot')
    }
  };
}

test('Superior Engineering Loop proves plan → Runner → durable settlement → chat → build → browser → independent verifier', async () => {
  const compiledPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', missionId, projectId, maxParallelism: 1,
      tasks: [{
        id: 'implement-and-test',
        goal: 'Implement the requested change and run the pinned evaluator.',
        capability: { id: 'runner.code', version: '1' },
        risk: 'write', permissions: ['workspace.write'], dependsOn: [],
        context: {}, resultSchema: 'nyaninja/task-result/v1'
      }, {
        id: 'prepare-verification',
        goal: 'Consume the verified implementation result and prepare the artifact verification stage.',
        capability: { id: 'local.audit', version: '1' },
        risk: 'read', permissions: [], dependsOn: ['implement-and-test'],
        context: {}, resultSchema: 'nyaninja/task-result/v1'
      }]
    },
    capabilityProfiles: [
      { id: 'runner.code', version: '1', permissions: ['workspace.write'], maxRisk: 'write' },
      { id: 'local.audit', version: '1', permissions: [], maxRisk: 'read' }
    ]
  });

  const taskStore = createMemoryMissionTaskStore();
  let queuedJob = null;
  const runnerExecutor = createMissionTaskRunnerExecutor({
    coordinator: {
      async enqueue(input, missionFence) {
        queuedJob = {
          jobId: 'a'.repeat(32), projectId: input.projectId, missionId: input.missionId,
          runId: input.runId, source: structuredClone(input.source),
          evaluator: structuredClone(input.evaluator),
          missionTask: structuredClone(input.missionTask),
          missionFence: structuredClone(missionFence), payloadDigest: sha('runner-job-payload')
        };
        return { job: queuedJob, created: true };
      }
    },
    resolveJobInput: async () => ({
      source: { repository: 'Neuralwiz/nyaninja', commitSha: sourceCommitSha },
      task: {
        kind: 'source-repair', instructions: 'Apply the bounded source repair and run its evaluator.',
        allowedWritePaths: ['src']
      },
      evaluator: { id: 'node-test', sha256: sha('frozen-evaluator'), argv: ['node', '--test', 'test/target.test.mjs'] },
      workspaceSnapshot: {
        snapshotId: 'b'.repeat(32), revision: workspaceRevision,
        manifestSha256: sha('workspace-manifest')
      }
    })
  });

  const dispatched = await runMissionTaskGraph({
    compiledPlan, store: taskStore, missionFence: fence,
    authorizeTask: async () => ({ allowed: true, approved: true }),
    executeTask: input => input.task.id === 'implement-and-test'
      ? runnerExecutor.executeTask(input)
      : { preparedFromRunnerArtifact: true, artifactDigest },
    verifyTask: async ({ resultDigest, task }) => {
      if (task.id === 'implement-and-test') throw new Error('Deferred Runner work must be verified by the Runner evaluator.');
      return { status: 'passed', resultDigest, verifier: 'independent-preparation-verifier' };
    }
  });
  assert.equal(dispatched.status, 'in_progress');
  assert.equal(dispatched.taskStates['implement-and-test'].status, 'running');
  assert.ok(queuedJob);
  assert.equal(queuedJob.missionTask.planDigest, compiledPlan.planDigest);
  assert.equal(queuedJob.missionTask.taskId, 'implement-and-test');
  assert.deepEqual(queuedJob.missionFence, fence);

  const terminalJob = {
    ...queuedJob,
    state: 'completed',
    updatedAt: '2026-12-18T12:00:00.000Z',
    source: { repository: 'Neuralwiz/nyaninja', commitSha: sourceCommitSha },
    workspaceSnapshot: {
      snapshotId: 'b'.repeat(32), revision: workspaceRevision,
      manifestSha256: sha('workspace-manifest')
    },
    resultDigest: sha('runner-result'),
    receiptDigest: sha('signed-runner-receipt'),
    artifactDigest,
    verification: {
      status: 'passed', verifierId: 'frozen-runner-evaluator',
      evaluatorSha256: sha('frozen-evaluator'),
      evidenceDigest: sha('runner-verification-evidence'),
      artifactDigest, attestationRequired: false
    }
  };
  const missionEvents = [];
  const reconciled = await reconcileRunnerTaskSettlements({
    storage: fakeStorage(),
    bridge: { async listMissionTaskSettlementsPage() { return { items: [terminalJob], nextCursor: null }; } },
    missionRunLeaseStore: { async assertDeferredTaskFence() { return { valid: true }; } },
    missionTaskStore: taskStore,
    appendEvidence: async (job, link, state, taskState) => {
      const evidence = buildRunnerMissionTaskSettlementEvent({ job, link, state, taskState });
      assert.ok(evidence, 'the terminal task state must retain its exact claim for evidence binding');
      missionEvents.push({
        eventId: 'mission-event-runner-activity', seq: 1,
        projectId, missionId, occurredAt: terminalJob.updatedAt,
        type: 'mission.runner_activity',
        payload: {
          runId: terminalJob.runId, jobId: terminalJob.jobId, state: terminalJob.state,
          attempt: 1, missionFence: terminalJob.missionFence,
          payloadDigest: queuedJob.payloadDigest, sourceCommitSha,
          evaluatorSha256: terminalJob.verification.evaluatorSha256,
          missionTask: terminalJob.missionTask, runnerId: 'runner-test',
          receiptDigest: terminalJob.receiptDigest,
          verification: terminalJob.verification
        }
      });
      missionEvents.push({
        eventId: 'mission-event-runner-settlement', seq: 2,
        projectId, missionId, occurredAt: terminalJob.updatedAt,
        type: evidence.type, payload: evidence.payload
      });
      return true;
    }
  });
  assert.deepEqual(
    { settled: reconciled.settled, pending: reconciled.pending, projected: reconciled.projected },
    { settled: 1, pending: 0, projected: 1 }
  );

  const continued = await runMissionTaskGraph({
    compiledPlan, store: taskStore, missionFence: fence,
    authorizeTask: async () => ({ allowed: true, approved: true }),
    executeTask: async ({ task }) => ({
      preparedFromRunnerArtifact: true,
      artifactDigest,
      taskId: task.id
    }),
    verifyTask: async ({ resultDigest }) => ({
      status: 'passed', resultDigest, verifier: 'independent-preparation-verifier'
    })
  });
  assert.equal(continued.status, 'completed', 'the dependent task may run only after Runner settlement verification');

  const settledStates = await taskStore.getTaskStates({
    projectId, missionId, planDigest: compiledPlan.planDigest
  });
  assert.equal(settledStates['implement-and-test'].claimId, queuedJob.missionTask.claimId);
  assert.equal(settledStates['implement-and-test'].verification.status, 'passed');
  assert.equal(settledStates['prepare-verification'].verification.status, 'passed');
  assert.deepEqual(deriveTaskReadiness(compiledPlan, settledStates).map(item => item.status), ['verified', 'verified']);

  const activity = projectChatActivityFromEvents(missionEvents, 120, { runId, attemptId });
  assert.equal(activity.length, 1);
  assert.equal(activity[0].kind, 'mission.task_completed');
  assert.equal(activity[0].tone, 'success');
  assert.equal(activity[0].details.planDigest, compiledPlan.planDigest);
  assert.equal(activity[0].details.receiptDigest, terminalJob.receiptDigest);

  const checks = ['project_build', 'compiled_artifact_browser_run', 'independent_verifier']
    .map(id => ({ id, status: 'not_run' }));
  let mission = {
    projectId, missionId, planDigest: compiledPlan.planDigest, compiledPlan,
    lastAgentRun: { runId, attemptId, status: 'completed' },
    repairVerification: {
      actionDigest: compiledPlan.planDigest,
      capsuleSha256: sha('change-capsule'),
      sourceRevision: workspaceRevision,
      attempt: 0, status: 'awaiting_verification', startedAt: null, checks
    }
  };
  const verificationEvents = [];
  const verificationCoordinator = {
    async getMission() { return structuredClone(mission); },
    async listMissionEvents() { return structuredClone(missionEvents); },
    async getWorkspaceExecutionSnapshot() {
      return { revision: workspaceRevision, files: [{ path: 'dist/index.html', sha256: artifactDigest, version: 1 }] };
    },
    async appendMissionEvent(event) {
      verificationEvents.push(structuredClone(event));
      const payload = event.payload;
      if (event.type === 'mission.repair_verification_started') {
        mission.repairVerification = {
          ...mission.repairVerification, status: 'running', attempt: payload.attempt,
          snapshotDigest: payload.snapshotDigest, startedAt: new Date().toISOString(),
          checks: checks.map(item => ({ ...item }))
        };
      } else if (event.type === 'mission.repair_check_recorded') {
        mission.repairVerification.checks = mission.repairVerification.checks.map(item =>
          item.id === payload.checkId ? { ...item, ...payload } : item);
      } else if (event.type === 'mission.repair_verification_completed') {
        mission.repairVerification = {
          ...mission.repairVerification, status: payload.status,
          finalEvidenceDigest: payload.evidenceDigest, completedAt: new Date().toISOString()
        };
      }
      return { created: true, mission: structuredClone(mission) };
    }
  };
  const registry = {
    get(name) {
      return name === 'project_build'
        ? { availability: true, execute: async () => successfulBuild() }
        : null;
    }
  };
  const independentVerifier = async input => ({
    status: 'passed', resultDigest: input.resultDigest, evaluatorDigest: sha('independent-verifier')
  });
  const verified = await createRepairVerificationOrchestrator({
    coordinator: verificationCoordinator, registry,
    verifier: independentVerifier,
    verifierBinding: {
      capabilityId: 'project.build', capabilityVersion: '1', toolName: 'read_only_independent_verifier'
    }
  }).run({ projectId, missionId });

  assert.equal(verified.status, 'passed');
  assert.equal(verified.deliveryStatus, 'passed');
  assert.equal(verified.delivery.runnerEvidenceStatus, 'verified');
  assert.equal(verified.delivery.runnerEvidence.length, 1);
  assert.equal(verified.delivery.runnerEvidence[0].receiptDigest, terminalJob.receiptDigest);
  assert.deepEqual(verified.checks.map(item => item.status), ['passed', 'passed', 'passed']);
  assert.equal(verified.checks[0].artifactDigest, artifactDigest);
  assert.equal(verified.checks[1].artifactDigest, artifactDigest);
  assert.equal(verified.checks[2].artifactDigest, artifactDigest);
  assert.equal(verificationEvents.at(-1).payload.status, 'passed');

  const wholeChainPassed =
    dispatched.status === 'in_progress' &&
    continued.status === 'completed' &&
    reconciled.pending === 0 &&
    reconciled.projected === 1 &&
    deriveTaskReadiness(compiledPlan, settledStates).every(item => item.status === 'verified') &&
    activity.length === 1 && activity[0].tone === 'success' &&
    verified.status === 'passed' &&
    verified.checks.every(item => item.status === 'passed') &&
    verified.checks.every(item => item.artifactDigest === artifactDigest);
  assert.equal(wholeChainPassed, true);
});
