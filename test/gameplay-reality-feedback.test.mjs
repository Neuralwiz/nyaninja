import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGameplayRealityFeedback } from '../src/reality/gameplay-reality-feedback.mjs';

const digest = 'a'.repeat(64);
const contract = {
  intent: 'A mobile action game with readable combat and progression.',
  objectives: [
    { id: 'combat.readability', outcome: 'Enemies remain readable on mobile.', importance: 1 },
    { id: 'progression.loop', outcome: 'Combat advances progression.', importance: 0.8 }
  ]
};
const ledger = {
  schema: 'nyaninja/game-claim-ledger/v1',
  artifactDigest: digest,
  verdict: 'partial',
  summary: { total: 2, proven: 1, failed: 1, notRun: 0, notImplemented: 0 },
  claims: [
    { id: 'mobile_readability', label: 'Mobile readability', status: 'failed', reason: 'ASSETS_HARD_TO_READ', frames: [{ label: 'phone', sha256: 'b'.repeat(64) }] },
    { id: 'progression', label: 'Progression', status: 'proven', frames: [{ label: 'level-up', sha256: 'c'.repeat(64) }] }
  ]
};
const actions = [{
  id: 'fix.mobile-readability', objectiveId: 'combat.readability', type: 'repair',
  tool: 'workspace_edit_file', description: 'Improve contrast in the mobile scene.',
  rationale: 'The exact tested artifact failed the mobile readability claim.',
  expectedGain: 0.9, confidence: 0.9, cost: 0.2, dependenciesReady: true,
  evidenceRefs: ['playtest:' + digest + ':mobile_readability']
}];

test('converts exact artifact-bound playtest claims into quality decisions and cautious posture', () => {
  const result = buildGameplayRealityFeedback({
    ledger, contract,
    bindings: [
      { objectiveId: 'combat.readability', claimIds: ['mobile_readability'], impact: 1 },
      { objectiveId: 'progression.loop', claimIds: ['progression'], impact: 0.2 }
    ],
    actions
  });
  assert.equal(result.schema, 'nyaninja/gameplay-reality-feedback/v1');
  assert.equal(result.artifactDigest, digest);
  assert.equal(result.observations[0].status, 'failed');
  assert.equal(result.observations[1].status, 'verified');
  assert.equal(result.decision.selected.id, 'fix.mobile-readability');
  assert.equal(result.posture, 'cautious');
  assert.equal(result.authority, 'advisory_only');
  assert.equal(result.execution, 'not_performed');
});

test('missing or not-run playtest claims remain unknown and raise observation posture', () => {
  const notRunLedger = {
    ...ledger, claims: [{ id: 'progression', label: 'Progression', status: 'not_run' }]
  };
  const result = buildGameplayRealityFeedback({
    ledger: notRunLedger, contract,
    bindings: [{ objectiveId: 'progression.loop', claimIds: ['progression'], impact: 0.5 }],
    actions: []
  });
  assert.equal(result.observations[0].status, 'not_run');
  assert.equal(result.decision.objectiveStates.find(row => row.id === 'combat.readability').status, 'not_run');
  assert.equal(result.decision.status, 'evidence_required');
  assert.equal(result.posture, 'alert');
});

test('rejects stale/invalid artifact identity and guessed claim bindings', () => {
  assert.throws(() => buildGameplayRealityFeedback({
    ledger: { ...ledger, artifactDigest: 'stale' }, contract, bindings: [], actions
  }), /GAMEPLAY_FEEDBACK_LEDGER_INVALID/);
  assert.throws(() => buildGameplayRealityFeedback({
    ledger, contract,
    bindings: [{ objectiveId: 'combat.readability', claimIds: ['invented_claim'], impact: 1 }],
    actions
  }), /GAMEPLAY_FEEDBACK_CLAIM_UNKNOWN/);
  assert.throws(() => buildGameplayRealityFeedback({
    ledger, contract,
    bindings: [{ objectiveId: 'combat.readability', claimIds: ['mobile_readability'], impact: 2 }],
    actions
  }), /GAMEPLAY_FEEDBACK_BINDING_INVALID/);
});
