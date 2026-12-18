import test from 'node:test';
import assert from 'node:assert/strict';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import { createMissionDnaSnapshot, compareMissionDna, buildMissionCausalGraph } from '../src/core/mission-dna.mjs';

async function makeRuntime(runId, missionId) {
  const runtime = createNyaNinjaRuntime({ runId, missionId });
  await runtime.journal.append({
    kind: 'mission', name: 'mission.task_started', status: 'running',
    input: { missionId, taskId: 'task-1', planDigest: 'plan-a', correlationId: 'corr-1', prompt: 'private text' },
    output: { token: 'secret' }
  });
  await runtime.journal.append({
    kind: 'verification', name: 'verification.completed', status: 'completed',
    input: { missionId, taskId: 'task-1', causationId: 'corr-1', parentReceiptHash: runtime.journal.entries[0].hash },
    output: { resultDigest: 'result-a' }
  });
  return runtime;
}

test('Mission DNA is deterministic, bounded, and exposes only explicit lineage metadata', async () => {
  const runtime = await makeRuntime('dna-run-a', 'mission-a');
  const first = await createMissionDnaSnapshot({ journal: runtime.journal, missionId: 'mission-a' });
  const second = await createMissionDnaSnapshot({ journal: runtime.journal, missionId: 'mission-a' });
  assert.equal(first.schema, 'nyaninja/mission-dna/v1');
  assert.equal(first.chainIntegrity, 'verified');
  assert.equal(first.outcomeVerification, 'not_asserted');
  assert.equal(first.dnaDigest, second.dnaDigest);
  assert.equal(first.eventCount, 2);
  assert.equal(first.explicitCorrelationCount, 1);
  assert.equal(first.explicitCausationCount, 1);
  assert.equal(first.resolvedParentReceiptCount, 1);
  assert.equal(first.events[1].lineage.parentReceiptResolved, true);
  assert.equal(JSON.stringify(first).includes('private text'), false);
  assert.equal(JSON.stringify(first).includes('secret'), false);
});

test('Mission DNA comparison reports structural overlap without causal or outcome claims', async () => {
  const leftRuntime = await makeRuntime('dna-run-left', 'mission-left');
  const rightRuntime = await makeRuntime('dna-run-right', 'mission-right');
  const left = await createMissionDnaSnapshot({ journal: leftRuntime.journal, missionId: 'mission-left' });
  const right = await createMissionDnaSnapshot({ journal: rightRuntime.journal, missionId: 'mission-right' });
  const comparison = compareMissionDna(left, right);
  assert.equal(comparison.schema, 'nyaninja/mission-dna-comparison/v1');
  assert.equal(comparison.sharedEventCount, 2);
  assert.equal(comparison.structuralSimilarity, 1);
  assert.equal(comparison.interpretation, 'recorded_structure_only');
  assert.equal(comparison.causalConclusion, 'not_asserted');
  assert.equal(comparison.outcomeConclusion, 'not_asserted');
});

test('Mission DNA fails closed on tampered journals and invalid comparisons', async () => {
  const runtime = await makeRuntime('dna-run-bad', 'mission-bad');
  runtime.journal.entries[0] = { ...runtime.journal.entries[0], status: 'completed' };
  await assert.rejects(createMissionDnaSnapshot({ journal: runtime.journal, missionId: 'mission-bad' }),
    /MISSION_DNA_JOURNAL_INTEGRITY_FAILED/);
  assert.throws(() => compareMissionDna({}, {}), /MISSION_DNA_COMPARISON_REQUIRES_VERIFIED_SNAPSHOTS/);
});

test('Mission DNA enforces bounded event windows and explicit truncation', async () => {
  const runtime = await makeRuntime('dna-run-limit', 'mission-limit');
  const snapshot = await createMissionDnaSnapshot({ journal: runtime.journal, missionId: 'mission-limit', limit: 1 });
  assert.equal(snapshot.eventCount, 2);
  assert.equal(snapshot.returnedEventCount, 1);
  assert.equal(snapshot.truncated, true);
});

test('Mission causal graph links only explicit causation and parent-receipt references', async () => {
  const runtime = await makeRuntime('dna-run-graph', 'mission-graph');
  const snapshot = await createMissionDnaSnapshot({ journal: runtime.journal, missionId: 'mission-graph' });
  const graph = buildMissionCausalGraph(snapshot);
  assert.equal(graph.schema, 'nyaninja/mission-causal-graph/v1');
  assert.equal(graph.nodes.length, 2);
  assert.equal(graph.edges.length, 2);
  assert.deepEqual(new Set(graph.edges.map(edge => edge.relation)),
    new Set(['explicit_causation', 'parent_receipt']));
  assert.equal(graph.edgeSemantics, 'explicit_references_only');
  assert.equal(graph.unresolvedReferences.length, 0);
  assert.equal(graph.causalConclusion, 'not_asserted');
});

test('Mission causal graph keeps references outside a bounded window unresolved', async () => {
  const runtime = await makeRuntime('dna-run-graph-truncated', 'mission-graph-truncated');
  const snapshot = await createMissionDnaSnapshot({ journal: runtime.journal, missionId: 'mission-graph-truncated', limit: 1 });
  const graph = buildMissionCausalGraph(snapshot);
  assert.equal(graph.edges.length, 0);
  assert.equal(graph.unresolvedReferences.length, 2);
});

test('Mission DNA includes evidence events using the same mission scope as Mission Replay', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'dna-run-evidence-scope', missionId: 'run-scope' });
  await runtime.journal.append({
    kind: 'evidence', name: 'observation', status: 'passed',
    input: { missionId: 'run-scope', evidence: { missionId: 'mission-evidence', evidenceId: 'ev_1', status: 'passed' } },
    output: { signatureStatus: 'unsigned' }
  });
  await runtime.journal.append({
    kind: 'evidence', name: 'observation', status: 'passed',
    input: { missionId: 'run-scope', evidence: { missionId: 'other-mission', evidenceId: 'ev_2', status: 'passed' } },
    output: { signatureStatus: 'unsigned' }
  });
  const evidenceMission = await createMissionDnaSnapshot({ journal: runtime.journal, missionId: 'mission-evidence' });
  const otherMission = await createMissionDnaSnapshot({ journal: runtime.journal, missionId: 'other-mission' });
  const runScope = await createMissionDnaSnapshot({ journal: runtime.journal, missionId: 'run-scope' });
  assert.equal(evidenceMission.eventCount, 1);
  assert.equal(evidenceMission.events[0].name, 'observation');
  assert.equal(otherMission.eventCount, 1);
  assert.equal(runScope.eventCount, 0);
});
