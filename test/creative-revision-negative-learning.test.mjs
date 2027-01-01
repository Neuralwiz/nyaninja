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

test('two failed absolute verdicts with fewer measured defects do not poison learning', () => {
  const observation = (scene, revision, count) => ({
    sceneDigest: scene.repeat(64), workspaceRevision: revision,
    views: [{ view: 'front', sha256: scene.repeat(64), status: 'measured' }],
    defects: Array.from({ length: count }, () => ({ kind: 'unnatural_connection' }))
  });
  const before = observation('a', 1, 3);
  const after = observation('b', 2, 1);
  const critic = o => ({
    sceneDigest: o.sceneDigest, workspaceRevision: o.workspaceRevision,
    visualQuality: 'failed', independentVisualAssessment: 'failed',
    assessedRenders: o.views, renderSha256: o.views.map(v => v.sha256)
  });
  const input = { before, after, independentBefore: critic(before), independentAfter: critic(after) };
  const judgment = judgeCreativeRevision(input);
  assert.equal(judgment.decision, 'measured_only');
  assert.equal(judgment.accepted, false);
  assert.equal(judgment.visualQuality, 'failed');
  assert.equal(judgment.independentComparisonVerified, true);
  assert.equal(projectRejectedCreativeRepair({ hypothesis, judgment }).status, 'not_run');
  const stale = judgeCreativeRevision({ ...input, independentAfter: { ...input.independentAfter, workspaceRevision: 1 } });
  assert.equal(stale.decision, 'not_run');
  const unchanged = judgeCreativeRevision({ ...input, after: { ...after, defects: before.defects } });
  assert.equal(unchanged.decision, 'reject');
  const unresolved = judgeCreativeRevision({ ...input, geometryTradeoffs: {} });
  assert.equal(unresolved.decision, 'reject');
  assert.equal(projectRejectedCreativeRepair({ hypothesis, judgment: unresolved }).status, 'not_run');
});

test('persisted independent assessment retains view identity across resumed revisions', () => {
  const observation = (scene, revision, defects) => ({
    sceneDigest: scene.repeat(64), workspaceRevision: revision, defects,
    views: ['front', 'side'].map((view, i) => ({
      view, sha256: (i ? 'c' : scene).repeat(64), status: 'measured'
    }))
  });
  const before = observation('a', 1, [{ kind: 'unnatural_connection' }]);
  const after = observation('b', 2, []);
  const critic = (o, verdict) => ({
    visualQuality: verdict, independentVisualAssessment: verdict,
    sceneDigest: o.sceneDigest, workspaceRevision: o.workspaceRevision,
    renderSha256: o.views.map(v => v.sha256),
    assessedRenders: o.views.map(({ view, sha256 }) => ({ view, sha256 }))
  });
  const persisted = JSON.parse(JSON.stringify({ visual: before, critic: critic(before, 'failed') }));
  const input = { before: persisted.visual, after, independentBefore: persisted.critic,
    independentAfter: critic(after, 'passed') };
  assert.equal(judgeCreativeRevision(input).decision, 'accept');
  const { assessedRenders, ...legacy } = persisted.critic;
  assert.equal(judgeCreativeRevision({ ...input, independentBefore: legacy }).decision, 'not_run');
  const swapped = assessedRenders.map((v, i) => ({ ...v, sha256: assessedRenders[1 - i].sha256 }));
  assert.equal(judgeCreativeRevision({ ...input, independentBefore: { ...persisted.critic, assessedRenders: swapped } }).decision, 'not_run');
});
