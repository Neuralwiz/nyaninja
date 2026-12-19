import test from 'node:test';
import assert from 'node:assert/strict';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';

test('runtime readiness now returns one journal-grounded PHANTOM and Shadow projection', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'integrated-predictive-reality', missionId: 'mission-1' });
  await runtime.journal.append({
    kind: 'tool', name: 'game.browser_playtest', status: 'failed',
    input: { scenario: 'mobile-readability' },
    output: { reason: 'SCENE_UNREADABLE' }
  });

  const readiness = await runtime.evaluateMissionReadiness({
    scope: 'mission:mission-1',
    nowMs: 1_000
  });

  assert.equal(readiness.posture.level, 'cautious');
  assert.equal(readiness.predictiveReality.schema, 'nyaninja/predictive-reality-loop/v1');
  assert.equal(readiness.predictiveReality.status, 'ready');
  assert.equal(readiness.predictiveReality.phantom.journalIntegrity, 'valid');
  assert.equal(readiness.predictiveReality.phantom.status, 'divergence_detected');
  assert.equal(readiness.predictiveReality.phantom.coverage, 'journal_only');
  assert.equal(readiness.predictiveReality.shadow.status, 'prepared');
  assert.ok(readiness.predictiveReality.shadow.branches.length > 0);
  assert.equal(readiness.predictiveReality.shadow.branches[0].execution, 'not_performed');
  assert.equal(readiness.predictiveReality.shadow.authority, 'advisory_only');
  assert.equal(readiness.permissionsChanged, false);

  const receipt = runtime.journal.entries.find(entry => entry.name === 'mission.readiness_evaluated');
  assert.equal(receipt.output.predictiveReality.snapshotDigest, readiness.predictiveReality.snapshotDigest);
  assert.equal(receipt.output.predictiveReality.shadowBranchCount, readiness.predictiveReality.shadow.branches.length);
});

test('runtime readiness returns an empty shadow when there is no evidence-backed attention', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'integrated-predictive-reality-normal' });
  const readiness = await runtime.evaluateMissionReadiness({ nowMs: 2_000 });
  assert.equal(readiness.predictiveReality.status, 'ready');
  assert.equal(readiness.predictiveReality.phantom.status, 'journal_consistent');
  assert.equal(readiness.predictiveReality.shadow.status, 'no_branches');
  assert.equal(readiness.predictiveReality.shadow.probabilitiesAssigned, false);
});
