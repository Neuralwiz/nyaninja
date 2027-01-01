import test from 'node:test';
import assert from 'node:assert/strict';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import { createMissionReplaySnapshot } from '../src/core/mission-replay-projection.mjs';

async function journalWithEntries() {
  const runtime = createNyaNinjaRuntime({
    runId: 'replay-projection-run',
    projectId: 'project-alpha',
    missionId: 'mission-alpha'
  });
  await runtime.journal.append({
    kind: 'mission', name: 'mission.task_started', status: 'running',
    input: { missionId: 'mission-alpha', taskId: 'task-1', prompt: 'private prompt' },
    output: { token: 'must-not-leak' }
  });
  await runtime.journal.append({
    kind: 'verification', name: 'verification.completed', status: 'completed',
    input: { missionId: 'mission-alpha', checkId: 'browser-1' },
    output: { claim: 'recorded, not independently asserted' }
  });
  await runtime.journal.append({
    kind: 'mission', name: 'mission.task_started', status: 'running',
    input: { missionId: 'mission-beta', taskId: 'task-2' }
  });
  return runtime;
}

test('Mission Replay snapshot projects only the selected mission from the verified RunJournal', async () => {
  const runtime = await journalWithEntries();
  const snapshot = await runtime.getMissionReplaySnapshot({ missionId: 'mission-alpha' });

  assert.equal(snapshot.schema, 'nyaninja/mission-replay-snapshot/v1');
  assert.equal(snapshot.source, 'run-journal');
  assert.equal(snapshot.chainIntegrity, 'verified');
  assert.equal(snapshot.outcomeVerification, 'not_run');
  assert.equal(snapshot.outcome.replayIntegrityIsNotOutcomeVerification, true);
  assert.equal(snapshot.journalEntryCount, 2);
  assert.equal(snapshot.returnedEntryCount, 2);
  assert.deepEqual(snapshot.items.map(item => item.seq), [1, 2]);
  assert.equal(snapshot.items[0].eventClass, 'activity');
  assert.equal(snapshot.items[1].eventClass, 'checkpoint');
  assert.equal(snapshot.items[0].chainIntegrity, 'verified');
  assert.equal(snapshot.items[1].outcomeVerification, 'not_asserted');
  assert.match(snapshot.items[0].receiptHash, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(snapshot).includes('private prompt'), false);
  assert.equal(JSON.stringify(snapshot).includes('must-not-leak'), false);
  assert.equal(JSON.stringify(snapshot).includes('task-2'), false);
});

test('Mission Replay exposes a tool subject without leaking private tool payloads', async () => {
  const runtime = createNyaNinjaRuntime({
    runId: 'replay-subject-run',
    projectId: 'project-alpha',
    missionId: 'mission-alpha'
  });
  await runtime.journal.append({
    kind: 'tool', name: 'github_inspect_public_source', status: 'ok',
    input: { missionId: 'mission-alpha', repository: 'Neuralwiz/nyaninja', path: 'src/runner/worker-api.mjs', query: 'secret-query' },
    output: { content: 'private file contents' }
  });
  const snapshot = await runtime.getMissionReplaySnapshot({ missionId: 'mission-alpha' });
  assert.equal(snapshot.items[0].subject, 'Neuralwiz/nyaninja:src/runner/worker-api.mjs');
  assert.equal(JSON.stringify(snapshot).includes('private file contents'), false);
  assert.equal(JSON.stringify(snapshot).includes('secret-query'), false);
});

test('Mission Replay exposes a bounded GitHub diagnose capsule without tool payloads', async () => {
  const runtime = createNyaNinjaRuntime({
    runId: 'replay-diagnose-run',
    projectId: 'project-alpha',
    missionId: 'mission-alpha'
  });
  await runtime.journal.append({
    kind: 'tool', name: 'github_diagnose_source', status: 'ok',
    input: { missionId: 'mission-alpha', repository: 'Neuralwiz/nyaninja' },
    output: {
      status: 'ok', repository: 'Neuralwiz/nyaninja', visibility: 'unknown',
      publicRead: false, publicError: 'GITHUB_RATE_LIMITED', connection: 'missing',
      next: 'private recovery prose must not leak', commitSha: null
    }
  });
  const snapshot = await runtime.getMissionReplaySnapshot({ missionId: 'mission-alpha' });
  assert.deepEqual(snapshot.items[0].diagnostic, {
    publicRead: false,
    publicError: 'GITHUB_RATE_LIMITED',
    connection: 'missing',
    visibility: 'unknown'
  });
  assert.equal(JSON.stringify(snapshot).includes('private recovery prose must not leak'), false);
});

test('Mission Replay exposes a bounded cost-ceiling capsule without request payloads', async () => {
  const runtime = createNyaNinjaRuntime({
    runId: 'replay-cost-run',
    projectId: 'project-alpha',
    missionId: 'mission-alpha'
  });
  await runtime.journal.append({
    kind: 'model', name: 'complete', status: 'blocked',
    input: { missionId: 'mission-alpha', step: 7, prompt: 'private prompt must not leak' },
    output: {
      error: 'COST_CEILING_EXCEEDED',
      reservationReason: 'DELEGATED_AGENT_BUDGET_EXCEEDED',
      inputBytes: 214_002,
      toolCount: 48,
      requestedMicroUsd: 1_122_880,
      remainingMicroUsd: 591_633
    }
  });
  const snapshot = await runtime.getMissionReplaySnapshot({ missionId: 'mission-alpha' });
  assert.deepEqual(snapshot.items[0].diagnostic, {
    reservationReason: 'DELEGATED_AGENT_BUDGET_EXCEEDED',
    inputBytes: 214_002,
    toolCount: 48,
    requestedMicroUsd: 1_122_880,
    remainingMicroUsd: 591_633
  });
  assert.equal(JSON.stringify(snapshot).includes('private prompt must not leak'), false);
});

test('Mission Replay of a model entry includes sanitized per-call telemetry', async () => {
  const runtime = createNyaNinjaRuntime({
    runId: 'replay-model-telemetry-run',
    projectId: 'project-alpha',
    missionId: 'mission-alpha'
  });
  await runtime.journal.append({
    kind: 'model', name: 'complete', status: 'ok',
    input: { missionId: 'mission-alpha', step: 3, prompt: 'private prompt must not leak' },
    output: {
      responseKind: 'tool_calls',
      telemetry: {
        inputTokens: 1200,
        cachedInputTokens: 800,
        outputTokens: 90,
        reasoningTokens: 40,
        costUsd: 0.064,
        costSource: 'provider',
        effectiveModel: 'grok-4.7',
        requestedModel: 'grok-4.7',
        durationMs: 1800,
        inputBytes: 48210,
        frameTypes: ['secret-frame']
      }
    }
  });
  const snapshot = await runtime.getMissionReplaySnapshot({ missionId: 'mission-alpha' });
  assert.deepEqual(snapshot.items[0].telemetry, {
    inputTokens: 1200,
    cachedInputTokens: 800,
    outputTokens: 90,
    reasoningTokens: 40,
    costUsd: 0.064,
    costSource: 'provider',
    latencyMs: 1800,
    inputBytes: 48210,
    model: 'grok-4.7'
  });
  assert.equal(JSON.stringify(snapshot).includes('private prompt must not leak'), false);
  assert.equal(JSON.stringify(snapshot).includes('secret-frame'), false);
});

test('Mission Replay snapshot exposes bounded history and honest truncation', async () => {
  const runtime = await journalWithEntries();
  const snapshot = await createMissionReplaySnapshot({
    journal: runtime.journal, missionId: 'mission-alpha', limit: 1
  });
  assert.equal(snapshot.journalEntryCount, 2);
  assert.equal(snapshot.returnedEntryCount, 1);
  assert.equal(snapshot.truncated, true);
  assert.equal(snapshot.items[0].seq, 2);
});

test('Mission Replay fails closed when the journal chain has been tampered with', async () => {
  const runtime = await journalWithEntries();
  runtime.journal.entries[0] = { ...runtime.journal.entries[0], status: 'completed' };
  await assert.rejects(runtime.getMissionReplaySnapshot({ missionId: 'mission-alpha' }),
    /MISSION_REPLAY_JOURNAL_INTEGRITY_FAILED/);
});

test('Mission Replay rejects invalid scope and limits', async () => {
  const runtime = await journalWithEntries();
  await assert.rejects(runtime.getMissionReplaySnapshot({ missionId: '' }),
    /MISSION_REPLAY_MISSION_ID_INVALID/);
  await assert.rejects(runtime.getMissionReplaySnapshot({ missionId: 'mission-alpha', limit: 601 }),
    /MISSION_REPLAY_LIMIT_INVALID/);
});

test('Mission Replay includes evidence records scoped by the nested evidence mission identity', async () => {
  const runtime = createNyaNinjaRuntime({
    runId: 'replay-evidence-run',
    projectId: 'project-alpha'
  });
  await runtime.journal.append({
    kind: 'evidence',
    name: 'observation',
    status: 'not_run',
    input: {
      missionId: 'mission-run-scope',
      evidence: {
        schema: 'nyaninja/evidence/v1',
        evidenceId: 'ev_capture_1',
        runId: 'replay-evidence-run',
        projectId: 'project-alpha',
        missionId: 'mission-alpha',
        kind: 'observation',
        status: 'not_run',
        subject: { type: 'runtime_capture', id: 'capture-1' },
        digests: { source: null, artifact: 'a'.repeat(64), evaluator: null, environment: null },
        references: [],
        createdAt: '2026-12-11T15:00:00.000Z'
      }
    },
    output: { signature: null, signatureStatus: 'unsigned' }
  });
  const snapshot = await createMissionReplaySnapshot({
    journal: runtime.journal,
    missionId: 'mission-alpha'
  });
  assert.equal(snapshot.journalEntryCount, 1);
  assert.equal(snapshot.items[0].name, 'observation');
  assert.equal(snapshot.items[0].status, 'not_run');
  assert.equal(snapshot.items[0].outcomeVerification, 'not_asserted');
});

test('nested evidence mission identity takes precedence over a run-scoped mission identity', async () => {
  const runtime = createNyaNinjaRuntime({
    runId: 'replay-cross-mission-evidence-run',
    projectId: 'project-alpha',
    missionId: 'mission-run-scope'
  });
  await runtime.journal.append({
    kind: 'evidence',
    name: 'observation',
    status: 'not_run',
    input: {
      evidence: {
        schema: 'nyaninja/evidence/v1',
        evidenceId: 'ev_capture_cross_scope',
        runId: 'replay-cross-mission-evidence-run',
        projectId: 'project-alpha',
        missionId: 'mission-evidence-scope',
        kind: 'observation',
        status: 'not_run',
        subject: { type: 'runtime_capture', id: 'capture-cross-scope' },
        digests: { source: null, artifact: 'b'.repeat(64), evaluator: null, environment: null },
        references: [],
        createdAt: '2026-12-11T15:00:00.000Z'
      }
    },
    output: { signature: null, signatureStatus: 'unsigned' }
  });
  const evidenceMission = await createMissionReplaySnapshot({
    journal: runtime.journal,
    missionId: 'mission-evidence-scope'
  });
  const runMission = await createMissionReplaySnapshot({
    journal: runtime.journal,
    missionId: 'mission-run-scope'
  });
  assert.equal(evidenceMission.journalEntryCount, 1);
  assert.equal(runMission.journalEntryCount, 0);
});

test('Verified replay attaches historical Linux measurements to their own receipt only', async () => {
  const runtime = await journalWithEntries();
  await runtime.journal.append({
    kind: 'tool', name: 'computer_observe', status: 'ok',
    input: { missionId: 'mission-alpha' },
    output: {
      schema: 'nyaninja/linux-computer-observation/v1', digest: 'c'.repeat(64),
      cpuSlots: 2, availableMemoryBytes: 1200, diskFreeBytes: 40, diskTotalBytes: 80,
      jobs: [{ name: 'private-job' }], hostname: 'private-host', restoredFromSnapshot: true
    }
  });
  const snapshot = await runtime.getMissionReplaySnapshot({ missionId: 'mission-alpha' });
  const item = snapshot.items.at(-1);
  assert.equal(item.laboratory.source, 'recorded_observation');
  assert.equal(item.laboratory.restoredFromSnapshot, true);
  assert.equal(item.laboratory.workspaceRevision, null);
  assert.equal(item.laboratory.cpuSlots, 2);
  assert.equal(item.outcomeVerification, 'not_asserted');
  assert.equal(snapshot.items.filter(i => i.laboratory).length, 1);
  assert.doesNotMatch(JSON.stringify(snapshot), /private-job|private-host/);
});
