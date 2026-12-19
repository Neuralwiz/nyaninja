import test from 'node:test';
import assert from 'node:assert/strict';
import { RunJournal } from '../src/core/journal.mjs';
import { PREDICTION_SCHEMA, recordPrediction } from '../src/reality/prediction-calibration.mjs';
import {
  reconcileJournalReality, buildShadowProjection, buildPredictiveRealitySnapshot
} from '../src/reality/predictive-reality-loop.mjs';

async function journalWith(t, entries = []) {
  const journal = new RunJournal({ runId: 'predictive-reality-test' });
  for (const entry of entries) await journal.append(entry);
  t.after(() => {});
  return journal;
}

const attention = {
  ranked: [
    { id: 'receipt-failed', kind: 'blocker', score: 82 },
    { id: 'missing-proof', kind: 'knowledge_gap', score: 58 }
  ],
  deferred: [{ id: 'deadline-1', kind: 'deadline', score: 42 }]
};
const posture = { level: 'cautious' };

test('PHANTOM reconciliation reconstructs a deterministic journal-only timeline', async t => {
  const journal = await journalWith(t, [
    { kind: 'tool', name: 'asset.inspect', status: 'completed', input: { assetId: 'a' }, output: { digest: 'a'.repeat(64) } },
    { kind: 'tool', name: 'game.playtest', status: 'not_run', input: { scenario: 'mobile' }, output: {} }
  ]);
  const first = await reconcileJournalReality({ journal, scope: 'mission:m1' });
  const second = await reconcileJournalReality({ journal, scope: 'mission:m1' });
  assert.equal(first.status, 'attention_required');
  assert.equal(first.journalIntegrity, 'valid');
  assert.equal(first.coverage, 'journal_only');
  assert.equal(first.summary.eventCount, 2);
  assert.equal(first.summary.not_run, 1);
  assert.equal(first.timelineDigest, second.timelineDigest);
  assert.equal(first.findings[0].code, 'UNPROVEN_OR_UNRUN_WORK');
  assert.equal(first.authority, 'advisory_only');
});

test('PHANTOM flags failed journal operations without claiming external-world verification', async t => {
  const journal = await journalWith(t, [
    { kind: 'tool', name: 'game.repair', status: 'failed', input: {}, output: { reason: 'compile' } }
  ]);
  const result = await reconcileJournalReality({ journal });
  assert.equal(result.status, 'divergence_detected');
  assert.equal(result.findings[0].code, 'UNRESOLVED_EXECUTION_FAILURE');
  assert.equal(result.coverage, 'journal_only');
});

test('Shadow creates bounded, actionable preparations without inventing probabilities or executing', () => {
  const result = buildShadowProjection({ attention, posture, nowMs: 1000 });
  assert.equal(result.status, 'prepared');
  assert.equal(result.branches.length, 3);
  assert.deepEqual(result.branches[0].preparation, [
    'preserve_checkpoint', 'inspect_latest_failure_receipt', 'prepare_one_alternative_strategy'
  ]);
  assert.equal(result.branches[1].preparation.includes('keep_unknown_state_unresolved'), true);
  assert.equal(result.probabilitiesAssigned, false);
  assert.equal(result.execution, 'not_performed');
  assert.equal(result.permissionsChanged, false);
  assert.equal(result.branches[0].expiresAt, 31000);
});

test('Predictive Reality Loop withholds shadow preparation when journal integrity fails', async () => {
  const journal = {
    entries: [{ id: 'bad', name: 'tampered', status: 'completed', hash: '0'.repeat(64) }],
    verify: async () => false
  };
  const result = await buildPredictiveRealitySnapshot({
    journal, scope: 'mission:m1', attention, posture, nowMs: 1000
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.phantom.journalIntegrity, 'invalid');
  assert.equal(result.shadow.status, 'withheld_integrity_failure');
  assert.equal(result.shadow.branches.length, 0);
});

test('Shadow carries forward open, digest-verified forecasts as explicit non-factual contingencies', async t => {
  const journal = await journalWith(t);
  await recordPrediction({
    journal,
    prediction: {
      schema: PREDICTION_SCHEMA,
      id: 'forecast-1',
      projectId: 'project-1',
      proposition: 'The next browser verification may fail',
      outcomes: [
        { id: 'fails', probability: 0.7 },
        { id: 'passes', probability: 0.3 }
      ],
      contextDigest: 'a'.repeat(64),
      createdAt: '2026-12-19T09:00:00.000Z',
      expiresAt: '2026-12-19T10:00:00.000Z'
    }
  });
  const result = await buildPredictiveRealitySnapshot({
    journal, scope: 'mission:m1', attention: { ranked: [], deferred: [] },
    posture: { level: 'alert' }, nowMs: Date.parse('2026-12-19T09:30:00.000Z')
  });
  assert.equal(result.shadow.status, 'prepared');
  assert.equal(result.shadow.forecastCount, 1);
  assert.equal(result.shadow.forecasts[0].outcomes[0].outcomeId, 'fails');
  assert.equal(result.shadow.forecasts[0].outcomes[0].forecastProbability, 0.7);
  assert.equal(result.shadow.forecasts[0].outcomes[0].basis, 'journaled_forecast_not_fact');
  assert.equal(result.shadow.forecasts[0].outcomes[0].preparationMappingRequired, true);
});

test('Shadow rejects invalid posture and oversized branch budgets', () => {
  assert.throws(() => buildShadowProjection({ attention, posture: { level: 'wild' } }), /SHADOW_PROJECTION_INPUT_INVALID/);
  assert.throws(() => buildShadowProjection({ attention, posture, maxBranches: 6 }), /SHADOW_PROJECTION_INPUT_INVALID/);
});
