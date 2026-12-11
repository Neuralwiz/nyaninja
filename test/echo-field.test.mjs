import test from 'node:test';
import assert from 'node:assert/strict';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import { projectMissionSignals, backtraceMissionFailure } from '../src/core/echo-field.mjs';

async function fixture() {
  const runtime = createNyaNinjaRuntime({ runId: 'echo-run', missionId: 'echo-mission' });
  await runtime.journal.append({ kind: 'mission', name: 'mission.task_started', status: 'running',
    input: { missionId: 'echo-mission', taskId: 'task-a', correlationId: 'task-a' } });
  await runtime.journal.append({ kind: 'tool', name: 'tool.browser_observed', status: 'completed',
    input: { missionId: 'echo-mission', taskId: 'task-a', causationId: 'task-a' } });
  await runtime.journal.append({ kind: 'verification', name: 'verification.failed', status: 'failed',
    input: { missionId: 'echo-mission', taskId: 'task-a', causationId: 'task-a' } });
  const snapshot = await runtime.getMissionDnaSnapshot({ missionId: 'echo-mission' });
  const graph = await runtime.getMissionCausalGraph({ missionId: 'echo-mission' });
  return { runtime, snapshot, graph };
}

test('Echo signal projection is deterministic and labels diagnostic features honestly', async () => {
  const { runtime, snapshot } = await fixture();
  const first = projectMissionSignals(snapshot);
  const second = projectMissionSignals(snapshot);
  assert.deepEqual(first, second);
  assert.equal(first.schema, 'nyaninja/echo-signal-projection/v1');
  assert.equal(first.signals.length, 3);
  assert.equal(first.signals[2].channel, 'verification');
  assert.equal(first.signals[2].statusSeverity, 1);
  const failedToolSnapshot = {
    ...snapshot,
    events: snapshot.events.map((event, index) => index === 2
      ? { ...event, kind: 'tool', name: 'browser.crashed', status: 'failed' }
      : event)
  };
  assert.equal(projectMissionSignals(failedToolSnapshot).signals[2].channel, 'error');
  assert.equal(first.interpretation, 'diagnostic_features_not_physical_energy');
  assert.equal(first.causalConclusion, 'not_asserted');
  assert.equal(JSON.stringify(first).includes('prompt'), false);
  assert.equal(runtime.journal.entries.length, 3);
});

test('Echo backtrace follows explicit ancestors and separates chronological context', async () => {
  const { snapshot, graph } = await fixture();
  const target = snapshot.events[2];
  const result = backtraceMissionFailure({ snapshot, graph, targetReceiptHash: target.receiptHash });
  assert.equal(result.schema, 'nyaninja/echo-backtrace/v1');
  assert.equal(result.explicitAncestors.length, 1);
  assert.equal(result.explicitAncestors[0].relation, 'explicit_causation');
  assert.equal(result.forwardReplayRequired, true);
  assert.equal(result.causalConclusion, 'not_asserted');
  assert.equal(result.candidateSemantics, 'earliest_recorded_explicit_ancestor_not_proven_root_cause');
});

test('Echo backtrace rejects mismatched graphs and missing targets', async () => {
  const { snapshot, graph } = await fixture();
  assert.throws(() => backtraceMissionFailure({ snapshot, graph: { ...graph, sourceDnaDigest: 'wrong' },
    targetReceiptHash: snapshot.events[2].receiptHash }), /ECHO_BACKTRACE_GRAPH_MISMATCH/);
  assert.throws(() => backtraceMissionFailure({ snapshot, graph, targetReceiptHash: '0'.repeat(64) }),
    /ECHO_BACKTRACE_TARGET_NOT_FOUND/);
});
