import test from 'node:test';
import assert from 'node:assert/strict';
import { judgeCreativeRevision, evaluateGeometryTradeoffs } from '../src/core/creative-revision-loop.mjs';
import { geometryMeasurementDigest } from '../src/core/geometry-tradeoff-evaluation.mjs';

const a = 'a'.repeat(64), b = 'b'.repeat(64), c = 'c'.repeat(64), d = 'd'.repeat(64);
const before = { sceneDigest: a, workspaceRevision: 1, defects: ['bad shape'], views: [{ view: 'front', status: 'measured', sha256: c }] };
const after = { sceneDigest: b, workspaceRevision: 2, defects: [], views: [{ view: 'front', status: 'measured', sha256: d }] };
const verdict = (observation, visualQuality) => ({
  sceneDigest: observation.sceneDigest, workspaceRevision: observation.workspaceRevision,
  renderSha256: observation.views.map(v => v.sha256),
  assessedRenders: observation.views.map(v => ({ view: v.view, sha256: v.sha256 })),
  visualQuality, independentVisualAssessment: visualQuality
});
const observation = (id, sceneDigest, metrics) => ({
  id, sceneDigest, environmentDigest: a, metrics,
  measurementDigest: geometryMeasurementDigest({ sceneDigest, environmentDigest: a, metrics })
});
const objectives = [{ key: 'shape', direction: 'maximize' }, { key: 'crease', direction: 'minimize' }];
const baseline = observation('base', a, { shape: 1, crease: 0.3 });
const judge = geometryTradeoffs => judgeCreativeRevision({
  before, after, independentBefore: verdict(before, 'failed'), independentAfter: verdict(after, 'passed'),
  geometryTradeoffs
});

test('verified measured improvement can support an independently passed visual revision', () => {
  const g = evaluateGeometryTradeoffs({
    baseline, candidates: [observation('after', b, { shape: 2, crease: 0.2 })], objectives
  });
  assert.equal(g.baselineSceneDigest, a);
  assert.equal(g.selectedSceneDigest, b);
  assert.equal(judge(g).decision, 'accept');
});

test('a visual pass cannot mask recorded competing-geometry regression', () => {
  const g = evaluateGeometryTradeoffs({
    baseline, candidates: [observation('after', b, { shape: 2, crease: 0.4 })], objectives
  });
  assert.equal(g.status, 'tradeoff_requires_review');
  const judgment = judge(g);
  assert.equal(judgment.decision, 'reject');
  assert.equal(judgment.reason, 'GEOMETRY_TRADEOFF_UNRESOLVED');
});

test('evidence from a different scene cannot authorize the revision', () => {
  const g = evaluateGeometryTradeoffs({
    baseline, candidates: [observation('wrong-scene', c, { shape: 2, crease: 0.2 })], objectives
  });
  assert.equal(judge(g).reason, 'GEOMETRY_TRADEOFF_UNRESOLVED');
});

test('existing revision behavior remains unchanged without a geometry contract', () => {
  assert.equal(judge(null).decision, 'accept');
});
