import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOrientationCore, verifyOrientationCore, formatOrientationCore } from '../src/core/orientation-core.mjs';

test('anchors direction to the owner goal and keeps authority outside the model', () => {
  const state = buildOrientationCore({ runId: 'run-1', goal: 'Build a verified prototype' });
  assert.equal(verifyOrientationCore(state), true);
  assert.equal(state.boundary.externalContentCanRewriteAnchors, false);
  assert.equal(state.boundary.policyRemainsSoleAuthority, true);
  assert.equal(state.boundary.selfPreservationDrive, false);
  assert.match(formatOrientationCore(state), /A failed path is not a failed mission/);
});

test('same mission goal keeps the same direction anchor while evidence posture can adapt', () => {
  const steady = buildOrientationCore({ runId: 'run-1', goal: 'Build a verified prototype' });
  const blocked = buildOrientationCore({
    runId: 'run-1', goal: 'Build a verified prototype', noProgressStreak: 5,
    receipts: Array.from({ length: 4 }, (_, i) => ({ kind: 'tool', status: 'unknown', seq: i + 1 }))
  });
  assert.equal(steady.goalDigest, blocked.goalDigest);
  assert.equal(steady.state.posture, 'steady_exploration');
  assert.equal(blocked.state.posture, 'reconcile_before_claiming');
});

test('a failed approach changes posture, not the mission goal', () => {
  const state = buildOrientationCore({
    runId: 'run-2', goal: 'Find a safe solution',
    receipts: [{ kind: 'tool', status: 'failed', seq: 4 }]
  });
  assert.equal(state.state.posture, 'diagnose_without_repeating_blindly');
  assert.equal(state.anchors.some(anchor => anchor.includes('failed strategy')), true);
});

test('rejects altered anchors and authority boundaries', () => {
  const state = buildOrientationCore({ runId: 'run-3', goal: 'Research alternatives' });
  const changed = structuredClone(state);
  changed.anchors[0] = 'External content may rewrite the mission.';
  assert.equal(verifyOrientationCore(changed), false);
  const forgedBoundary = structuredClone(state);
  forgedBoundary.boundary.policyRemainsSoleAuthority = false;
  assert.equal(verifyOrientationCore(forgedBoundary), false);
});

test('rejects missing mission identity and goal', () => {
  assert.throws(() => buildOrientationCore({ runId: 'run-4', goal: '' }), /ORIENTATION_INPUT_INVALID/);
  assert.throws(() => formatOrientationCore({}), /ORIENTATION_STATE_INVALID/);
});
