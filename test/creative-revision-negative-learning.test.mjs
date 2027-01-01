import test from 'node:test';
import assert from 'node:assert/strict';
import {
  judgeCreativeRevision,
  projectRejectedCreativeRepair
} from '../src/core/creative-revision-loop.mjs';

const hypothesis = Object.freeze({
  id: 'h1', status: 'open',
  defect: 'unnatural_connection',
  intervention: { op: 'inspect', args: { name: 'Root' } }
});

test('inconclusive, measured-only and budget-limited revisions do not poison method learning', () => {
  const cases = [
    null,
    {},
    { accepted: false },
    { decision: 'not_run', accepted: false, reason: 'REVISION_EVIDENCE_INCOMPLETE' },
    { decision: 'measured_only', accepted: false, reason: 'MEASURED_DEFECTS_REDUCED_VISUAL_QUALITY_NOT_RUN' },
    { decision: 'stop', accepted: false, reason: 'AUTHORIZED_BUDGET_EXHAUSTED' },
    { decision: 'stop', accepted: false, reason: 'REVISION_BUDGET_EXHAUSTED' },
    { decision: 'accept', accepted: true }
  ];
  for (const judgment of cases) {
    const projected = projectRejectedCreativeRepair({ hypothesis, judgment });
    assert.equal(projected.status, 'not_run', JSON.stringify(judgment));
    assert.equal(projected.reason, 'NO_REJECTED_REPAIR');
  }
  assert.equal(projectRejectedCreativeRepair({ judgment: { decision: 'reject', accepted: false } }).status, 'not_run');
});

test('a definitive rejected repair produces scoped negative knowledge', () => {
  const judgment = judgeCreativeRevision({
    before: { defects: [{ kind: 'unnatural_connection' }] },
    after: { defects: [{ kind: 'unnatural_connection' }] }
  });
  assert.equal(judgment.decision, 'reject');
  assert.equal(projectRejectedCreativeRepair({ hypothesis, judgment }).status, 'not_run');
  const projected = projectRejectedCreativeRepair({ hypothesis, judgment: { decision: 'reject', accepted: false, independentComparisonVerified: true, reason: 'INDEPENDENT_ASSESSMENT_DID_NOT_IMPROVE' } });
  assert.equal(projected.status, 'recorded');
  assert.equal(projected.hypothesisId, 'h1');
  assert.equal(projected.defect, 'unnatural_connection');
  assert.equal(projected.retrySameIntervention, false);
  assert.equal(projected.reason, 'INDEPENDENT_ASSESSMENT_DID_NOT_IMPROVE');
});

test('real measured improvement without an independent visual verdict stays reviewable', () => {
  const judgment = judgeCreativeRevision({
    before: { defects: [{ kind: 'unnatural_connection' }] },
    after: { defects: [] }
  });
  assert.equal(judgment.decision, 'measured_only');
  assert.equal(projectRejectedCreativeRepair({ hypothesis, judgment }).status, 'not_run');
});

test('an exhausted budget cannot be mistaken for a disproven technique', () => {
  const judgment = judgeCreativeRevision({ remainingUsd: 0 });
  assert.equal(judgment.decision, 'stop');
  assert.equal(projectRejectedCreativeRepair({ hypothesis, judgment }).status, 'not_run');
});
