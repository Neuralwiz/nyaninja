import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGameplayRealityFeedback, judgeGameplayClaimFidelity } from '../src/reality/gameplay-reality-feedback.mjs';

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
  assert.equal(result.fidelity.unproven.includes('melee_attack'), true);
  assert.equal(result.visual.assessment, 'not_run');
});

test('requested Diablo mechanics stay not_run until the ledger proves them', () => {
  const goal = 'Skapa ett Diablo-liknande action-RPG med WASD, attacker, loot, inventarie och en boss.';
  const missing = judgeGameplayClaimFidelity({ goal, ledger: null });
  assert.equal(missing.status, 'not_run');
  assert.ok(missing.unproven.includes('boss'));
  const partial = judgeGameplayClaimFidelity({
    goal,
    ledger: { claims: [{ id: 'game_starts', status: 'proven' }, { id: 'movement', status: 'proven' }] }
  });
  assert.equal(partial.status, 'partial');
  assert.ok(partial.unproven.includes('loot_drop') || partial.unproven.includes('boss'));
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


test('matched baseline and candidate ledgers expose improvements without hiding regressions', async () => {
  const baseline = {
    ...ledger, artifactDigest: 'd'.repeat(64),
    claims: [
      { id: 'mobile_readability', scenario: 'boot', status: 'failed' },
      { id: 'progression', scenario: 'kill', status: 'proven' },
      { id: 'boss_patterns', scenario: 'boss', status: 'not_run' }
    ]
  };
  const candidate = {
    ...ledger, artifactDigest: 'e'.repeat(64),
    claims: [
      { id: 'mobile_readability', scenario: 'boot', status: 'proven' },
      { id: 'progression', scenario: 'kill', status: 'failed' },
      { id: 'boss_patterns', scenario: 'boss', status: 'not_run' }
    ]
  };
  const { compareGameplayRealityRuns } = await import('../src/reality/gameplay-reality-feedback.mjs');
  const result = compareGameplayRealityRuns({ baseline, candidate });
  assert.equal(result.status, 'candidate_regressed');
  assert.equal(result.candidateDisposition, 'repair_required');
  assert.deepEqual(result.improvements.map(row => row.id), ['mobile_readability']);
  assert.deepEqual(result.regressions.map(row => row.id), ['progression']);
  assert.deepEqual(result.unresolved.map(row => row.id), ['boss_patterns']);
  assert.equal(result.promotion, 'not_performed');
});

test('candidate becomes review-eligible only when every matched claim is proven and no regression exists', async () => {
  const { compareGameplayRealityRuns } = await import('../src/reality/gameplay-reality-feedback.mjs');
  const baseline = {
    ...ledger, artifactDigest: 'd'.repeat(64),
    claims: [{ id: 'movement', scenario: 'move', status: 'failed' }]
  };
  const candidate = {
    ...ledger, artifactDigest: 'e'.repeat(64),
    claims: [{ id: 'movement', scenario: 'move', status: 'proven' }]
  };
  const result = compareGameplayRealityRuns({ baseline, candidate });
  assert.equal(result.status, 'candidate_ready_for_review');
  assert.equal(result.candidateDisposition, 'eligible_for_review');
  assert.equal(result.summary.improved, 1);
  assert.equal(result.promotion, 'not_performed');
});

test('an improved asset with a new digest and valid lineage is a valid comparison', async () => {
  const { compareGameplayRealityRuns } = await import('../src/reality/gameplay-reality-feedback.mjs');
  const baseline = {
    ...ledger, projectId: 'project-a', status: 'observed', artifactDigest: 'd'.repeat(64),
    scenarioDigest: '1'.repeat(64), sceneId: 'arena', environmentDigest: '2'.repeat(64),
    boundModels: [{ assetId: 'boss-1', sha256: 'a'.repeat(64), gameObjectId: 'boss-model', instantiated: true, sceneAttached: true, meshCount: 1 }],
    claims: [{ id: 'movement', scenario: 'move', status: 'failed' }]
  };
  const candidate = {
    ...ledger, projectId: 'project-a', status: 'observed', artifactDigest: 'e'.repeat(64),
    scenarioDigest: '1'.repeat(64), sceneId: 'arena', environmentDigest: '2'.repeat(64),
    boundModels: [{ assetId: 'boss-1', sha256: 'b'.repeat(64), gameObjectId: 'boss-model', instantiated: true, sceneAttached: true, meshCount: 1 }],
    claims: [{ id: 'movement', scenario: 'move', status: 'proven' }]
  };
  const result = compareGameplayRealityRuns({
    baseline, candidate,
    lineage: [{ assetId: 'boss-1', sha256: 'b'.repeat(64), previousSha256: 'a'.repeat(64), receiptId: 'r-revise-1' }],
    verifiedReceipts: ['r-revise-1']
  });
  assert.equal(result.status, 'candidate_ready_for_review');
  assert.equal(result.summary.improved, 1);
  assert.equal(result.assetComparison.status, 'comparable');
  assert.equal(result.assetComparison.assets[0].baselineSha256, 'a'.repeat(64));
  assert.equal(result.assetComparison.assets[0].candidateSha256, 'b'.repeat(64));
  assert.notEqual(result.assetComparison.assets[0].baselineSha256, result.assetComparison.assets[0].candidateSha256);
});

test('a swapped unrelated asset with the same id and no lineage yields unknown', async () => {
  const { compareGameplayRealityRuns } = await import('../src/reality/gameplay-reality-feedback.mjs');
  const baseline = {
    ...ledger, projectId: 'project-a', status: 'observed', artifactDigest: 'd'.repeat(64),
    scenarioDigest: '1'.repeat(64), sceneId: 'arena', environmentDigest: '2'.repeat(64),
    boundModels: [{ assetId: 'boss-1', sha256: 'a'.repeat(64), gameObjectId: 'boss-model', instantiated: true, sceneAttached: true, meshCount: 1 }],
    claims: [{ id: 'movement', scenario: 'move', status: 'failed' }]
  };
  const candidate = {
    ...ledger, projectId: 'project-a', status: 'observed', artifactDigest: 'e'.repeat(64),
    scenarioDigest: '1'.repeat(64), sceneId: 'arena', environmentDigest: '2'.repeat(64),
    boundModels: [{ assetId: 'boss-1', sha256: 'c'.repeat(64), gameObjectId: 'boss-model', instantiated: true, sceneAttached: true, meshCount: 1 }],
    claims: [{ id: 'movement', scenario: 'move', status: 'proven' }]
  };
  const result = compareGameplayRealityRuns({ baseline, candidate, lineage: [] });
  assert.equal(result.status, 'unknown');
  assert.equal(result.recommendation, 'collect_evidence');
  assert.equal(result.assetComparison.status, 'unknown');
  assert.equal(result.assetComparison.reason, 'ASSET_LINEAGE_UNVERIFIED');
  assert.equal(result.assetComparison.assets[0].baselineSha256, 'a'.repeat(64));
  assert.equal(result.assetComparison.assets[0].candidateSha256, 'c'.repeat(64));
});

test('a lineage link without a production receipt yields unknown', async () => {
  const { compareGameplayRealityRuns } = await import('../src/reality/gameplay-reality-feedback.mjs');
  const baseline = {
    ...ledger, projectId: 'project-a', status: 'observed', artifactDigest: 'd'.repeat(64),
    scenarioDigest: '1'.repeat(64), sceneId: 'arena', environmentDigest: '2'.repeat(64),
    boundModels: [{ assetId: 'boss-1', sha256: 'a'.repeat(64), gameObjectId: 'boss-model', instantiated: true, sceneAttached: true, meshCount: 1 }],
    claims: [{ id: 'movement', scenario: 'move', status: 'failed' }]
  };
  const candidate = {
    ...ledger, projectId: 'project-a', status: 'observed', artifactDigest: 'e'.repeat(64),
    scenarioDigest: '1'.repeat(64), sceneId: 'arena', environmentDigest: '2'.repeat(64),
    boundModels: [{ assetId: 'boss-1', sha256: 'b'.repeat(64), gameObjectId: 'boss-model', instantiated: true, sceneAttached: true, meshCount: 1 }],
    claims: [{ id: 'movement', scenario: 'move', status: 'proven' }]
  };
  const result = compareGameplayRealityRuns({
    baseline, candidate,
    lineage: [{ assetId: 'boss-1', sha256: 'b'.repeat(64), previousSha256: 'a'.repeat(64) }]
  });
  assert.equal(result.status, 'unknown');
  assert.equal(result.assetComparison.reason, 'ASSET_LINEAGE_UNVERIFIED');
});

test('missing or mismatched bound-model comparison context yields unknown', async () => {
  const { compareGameplayRealityRuns } = await import('../src/reality/gameplay-reality-feedback.mjs');
  const baseline = {
    ...ledger, projectId: 'project-a', status: 'observed', artifactDigest: 'd'.repeat(64),
    scenarioDigest: '1'.repeat(64), sceneId: 'arena', environmentDigest: '2'.repeat(64),
    boundModels: [{ assetId: 'boss-1', sha256: 'a'.repeat(64), gameObjectId: 'boss-model', instantiated: true, sceneAttached: true, meshCount: 1 }],
    claims: [{ id: 'movement', scenario: 'move', status: 'failed' }]
  };
  const candidate = {
    ...ledger, projectId: 'project-a', status: 'observed', artifactDigest: 'e'.repeat(64),
    scenarioDigest: '1'.repeat(64), sceneId: 'arena', environmentDigest: '2'.repeat(64),
    boundModels: [{ assetId: 'boss-1', sha256: 'a'.repeat(64), gameObjectId: 'boss-model', instantiated: true, sceneAttached: true, meshCount: 1 }],
    claims: [{ id: 'movement', scenario: 'move', status: 'proven' }]
  };
  const lineage = [];
  for (const field of ['projectId', 'sceneId', 'scenarioDigest', 'environmentDigest']) {
    const missingBaseline = { ...baseline };
    delete missingBaseline[field];
    const missing = compareGameplayRealityRuns({ baseline: missingBaseline, candidate, lineage });
    assert.equal(missing.status, 'unknown', field + ' missing on baseline');
    assert.equal(missing.assetComparison.reason, 'ASSET_COMPARISON_CONTEXT_MISMATCH');
    const missingCandidate = { ...candidate };
    delete missingCandidate[field];
    const missingOther = compareGameplayRealityRuns({ baseline, candidate: missingCandidate, lineage });
    assert.equal(missingOther.status, 'unknown', field + ' missing on candidate');
  }
  const mismatched = compareGameplayRealityRuns({
    baseline, candidate: { ...candidate, environmentDigest: '3'.repeat(64) }, lineage
  });
  assert.equal(mismatched.status, 'unknown');
  assert.equal(mismatched.assetComparison.reason, 'ASSET_COMPARISON_CONTEXT_MISMATCH');
});

test('adversarial comparisons cannot accept swapped artifacts, forged receipts or hidden regressions', async () => {
  const { compareGameplayRealityRuns } = await import('../src/reality/gameplay-reality-feedback.mjs');
  const baseline = {
    ...ledger, projectId: 'project-a', status: 'observed', artifactDigest: 'd'.repeat(64),
    scenarioDigest: '1'.repeat(64), sceneId: 'arena', environmentDigest: '2'.repeat(64),
    boundModels: [{ assetId: 'boss-1', sha256: 'a'.repeat(64), gameObjectId: 'boss-model', instantiated: true, sceneAttached: true, meshCount: 1 }],
    claims: [
      { id: 'movement', scenario: 'move', status: 'proven' },
      { id: 'combat', scenario: 'attack', status: 'failed' }
    ]
  };
  const improved = {
    ...ledger, projectId: 'project-a', status: 'observed', artifactDigest: 'e'.repeat(64),
    scenarioDigest: '1'.repeat(64), sceneId: 'arena', environmentDigest: '2'.repeat(64),
    boundModels: [{ assetId: 'boss-1', sha256: 'b'.repeat(64), gameObjectId: 'boss-model', instantiated: true, sceneAttached: true, meshCount: 1 }],
    claims: [
      { id: 'movement', scenario: 'move', status: 'proven' },
      { id: 'combat', scenario: 'attack', status: 'proven' }
    ]
  };
  const lineage = [{ assetId: 'boss-1', sha256: 'b'.repeat(64), previousSha256: 'a'.repeat(64), receiptId: 'r-revise-1' }];
  const forged = compareGameplayRealityRuns({
    baseline, candidate: improved, lineage, verifiedReceipts: ['r-other-receipt']
  });
  assert.equal(forged.status, 'unknown');
  assert.equal(forged.assetComparison.reason, 'ASSET_LINEAGE_UNVERIFIED');
  const swappedArtifact = compareGameplayRealityRuns({
    baseline,
    candidate: {
      ...improved,
      boundModels: [{ assetId: 'boss-1', sha256: 'c'.repeat(64), gameObjectId: 'boss-model', instantiated: true, sceneAttached: true, meshCount: 1 }]
    },
    lineage, verifiedReceipts: ['r-revise-1']
  });
  assert.equal(swappedArtifact.status, 'unknown');
  const missingEnv = compareGameplayRealityRuns({
    baseline, candidate: { ...improved, environmentDigest: undefined }, lineage, verifiedReceipts: ['r-revise-1']
  });
  assert.equal(missingEnv.status, 'unknown');
  const hidden = compareGameplayRealityRuns({
    baseline,
    candidate: {
      ...improved,
      claims: [
        { id: 'movement', scenario: 'move', status: 'not_run' },
        { id: 'combat', scenario: 'attack', status: 'proven' }
      ]
    },
    lineage, verifiedReceipts: ['r-revise-1']
  });
  assert.equal(hidden.status, 'candidate_regressed');
  assert.deepEqual(hidden.regressions.map(row => row.id), ['movement']);
  assert.equal(hidden.recommendation, 'retain_baseline');
});

test('comparison refuses different claim sets, scenarios or identical artifacts', async () => {
  const { compareGameplayRealityRuns } = await import('../src/reality/gameplay-reality-feedback.mjs');
  const baseline = { ...ledger, artifactDigest: 'd'.repeat(64), claims: [{ id: 'movement', scenario: 'move', status: 'proven' }] };
  assert.throws(() => compareGameplayRealityRuns({ baseline, candidate: { ...baseline } }), /GAMEPLAY_COMPARISON_ARTIFACTS_IDENTICAL/);
  assert.throws(() => compareGameplayRealityRuns({ baseline, candidate: { ...baseline, artifactDigest: 'e'.repeat(64), claims: [{ id: 'combat', scenario: 'attack', status: 'proven' }] } }), /GAMEPLAY_COMPARISON_CLAIM_SET_MISMATCH/);
  assert.throws(() => compareGameplayRealityRuns({ baseline, candidate: { ...baseline, artifactDigest: 'e'.repeat(64), claims: [{ id: 'movement', scenario: 'jump', status: 'proven' }] } }), /GAMEPLAY_COMPARISON_SCENARIO_MISMATCH/);
});
