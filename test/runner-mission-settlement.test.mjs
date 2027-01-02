import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { reconcileRunnerTaskSettlements } from '../src/runner/runner-mission-settlement.mjs';
import { buildRunnerMissionTaskSettlementEvent, projectRunnerJobToMissionTaskState } from '../src/runner/runner-bridge.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const jobId = 'a'.repeat(32);
const link = { taskId: 'task-1', planDigest: digest('plan'), claimId: 'claim-1234567890123456' };
const fence = { missionId: 'mission-1', runId: 'run-1', attemptId: 'attempt-1', generation: 3 };

function makeJob() {
  const artifactDigest = digest('artifact');
  return {
    jobId, projectId: 'project-1', missionId: 'mission-1', runId: 'run-1',
    state: 'completed', updatedAt: '2026-12-15T17:00:00.000Z',
    missionFence: fence, missionTask: link,
    resultDigest: digest('result'), receiptDigest: digest('receipt'),
    artifactDigest,
    verification: {
      status: 'passed', verifierId: 'independent-verifier',
      evaluatorSha256: digest('evaluator'), evidenceDigest: digest('evidence'),
      artifactDigest
    }
  };
}

function makeStorage(initial = null) {
  let cursor = initial;
  const writes = [];
  return {
    writes,
    async get() { return cursor; },
    async put(key, value) { cursor = value; writes.push(['put', key, value]); },
    async delete(key) { cursor = null; writes.push(['delete', key]); },
    current() { return cursor; }
  };
}

function dependencies({ job = makeJob(), currentStatus = 'completed', fenceError = null,
  appendEvidence = async () => true, nextCursor = null } = {}) {
  let taskState = currentStatus === 'completed'
    ? { status: 'completed', claimId: link.claimId, result: { runnerJobId: jobId } }
    : { status: 'running', claimId: link.claimId };
  const calls = { settled: 0, evidence: 0 };
  return {
    calls,
    storage: makeStorage(),
    bridge: { async listMissionTaskSettlementsPage() { return { items: [job], nextCursor }; } },
    missionRunLeaseStore: {
      async assertDeferredTaskFence() { if (fenceError) throw fenceError; return { valid: true }; }
    },
    missionTaskStore: {
      async getTaskStates() { return { [link.taskId]: structuredClone(taskState) }; },
      async settleTask(input) {
        calls.settled++;
        assert.equal(input.claimId, link.claimId);
        taskState = { status: 'completed', claimId: link.claimId, result: { runnerJobId: jobId } };
        return { settled: true };
      }
    },
    async appendEvidence(...args) { calls.evidence++; return appendEvidence(...args); }
  };
}

test('transient deferred-fence lookup failure pins the page for retry', async () => {
  const deps = dependencies({ fenceError: new Error('storage temporarily unavailable') });
  deps.storage = makeStorage('9'.repeat(32));
  const result = await reconcileRunnerTaskSettlements(deps);
  assert.equal(result.pending, 1);
  assert.equal(result.nextCursor, null);
  assert.equal(deps.storage.current(), '9'.repeat(32));
  assert.deepEqual(deps.storage.writes, []);
});

test('confirmed stale-generation fence rejection is terminal and does not retry the page', async () => {
  const deps = dependencies({ fenceError: new Error('MISSION_RUN_DEFERRED_TASK_FENCE_REJECTED') });
  const result = await reconcileRunnerTaskSettlements(deps);
  assert.equal(result.pending, 0);
  assert.equal(deps.storage.current(), null);
  assert.deepEqual(deps.storage.writes, [['delete', 'nyaninja:runner-task-settlement-cursor']]);
});

test('failed evidence projection pins the page and a later successful retry completes it', async () => {
  let attempts = 0;
  const deps = dependencies({
    appendEvidence: async () => ++attempts > 1
  });
  const first = await reconcileRunnerTaskSettlements(deps);
  assert.equal(first.pending, 1);
  assert.equal(first.projected, 0);
  assert.equal(deps.storage.current(), null);
  assert.deepEqual(deps.storage.writes, []);

  const second = await reconcileRunnerTaskSettlements(deps);
  assert.equal(second.pending, 0);
  assert.equal(second.projected, 1);
  assert.equal(deps.storage.current(), null);
  assert.deepEqual(deps.storage.writes, [
    ['delete', 'nyaninja:runner-task-settlement-cursor']
  ]);
});

test('running claim is settled before evidence is projected', async () => {
  const deps = dependencies({ currentStatus: 'running' });
  const result = await reconcileRunnerTaskSettlements(deps);
  assert.equal(result.settled, 1);
  assert.equal(result.projected, 1);
  assert.equal(result.pending, 0);
  assert.deepEqual(result.missions, [{ projectId: 'project-1', missionId: 'mission-1' }]);
  assert.equal(deps.calls.settled, 1);
  assert.equal(deps.calls.evidence, 1);
});

test('already-terminal task states still recover evidence and do not advance past a lost receipt', async () => {
  for (const currentStatus of ['failed', 'unknown', 'blocked', 'cancelled']) {
    const deps = dependencies({ currentStatus: 'completed' });
    deps.missionTaskStore.getTaskStates = async () => ({
      [link.taskId]: { status: currentStatus, claimId: link.claimId, result: { runnerJobId: jobId } }
    });
    const result = await reconcileRunnerTaskSettlements(deps);
    assert.equal(result.pending, 0, currentStatus);
    assert.equal(deps.calls.settled, 0, currentStatus);
    assert.equal(deps.calls.evidence, 1, currentStatus);
    assert.equal(result.projected, 1, currentStatus);
  }
});

test('unknown runner outcomes settle as unknown and never as completed', async () => {
  const job = { ...makeJob(), state: 'needs_reconciliation', verification: null };
  const deps = dependencies({ job, currentStatus: 'running' });
  let settledState = null;
  deps.missionTaskStore.settleTask = async input => {
    deps.calls.settled++;
    settledState = input.state;
    return { settled: true };
  };
  deps.missionTaskStore.getTaskStates = async () => ({
    [link.taskId]: settledState
      ? { ...settledState, claimId: link.claimId }
      : { status: 'running', claimId: link.claimId }
  });
  const result = await reconcileRunnerTaskSettlements(deps);
  assert.equal(settledState.status, 'unknown');
  assert.notEqual(settledState.status, 'completed');
  assert.equal(result.settled, 1);
  const projected = projectRunnerJobToMissionTaskState(job);
  const event = buildRunnerMissionTaskSettlementEvent({
    job, link, state: projected, taskState: { ...projected, claimId: link.claimId }
  });
  assert.equal(event.payload.activity, 'task_unknown');
  assert.notEqual(event.payload.activity, 'task_completed');
});

test('a later page is not skipped while any item remains pending', async () => {
  const deps = dependencies({
    appendEvidence: async () => false,
    nextCursor: 'b'.repeat(32)
  });
  deps.storage = makeStorage('9'.repeat(32));
  const result = await reconcileRunnerTaskSettlements(deps);
  assert.equal(result.pending, 1);
  assert.equal(result.nextCursor, 'b'.repeat(32));
  assert.equal(deps.storage.current(), '9'.repeat(32));
  assert.deepEqual(deps.storage.writes, []);
});
