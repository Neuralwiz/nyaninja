import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateGeometryTradeoffs, estimateGeometrySensitivity, geometryMeasurementDigest } from '../src/core/geometry-tradeoff-evaluation.mjs';

const a = 'a'.repeat(64), b = 'b'.repeat(64), c = 'c'.repeat(64);
const obs = (id, metrics, sceneDigest = a, environmentDigest = b) => ({
  id, metrics, sceneDigest, environmentDigest,
  measurementDigest: geometryMeasurementDigest({ metrics, sceneDigest, environmentDigest })
});
const objectives = [
  { key: 'hierarchy', direction: 'maximize' },
  { key: 'junctionDeviation', direction: 'minimize' }
];
const base = obs('base', { hierarchy: 0.13, junctionDeviation: 0.20 });

test('non-regressing measured improvement is eligible but does not attest visual quality', () => {
  const r = evaluateGeometryTradeoffs({ baseline: base, candidates: [
    obs('strong', { hierarchy: 0.17, junctionDeviation: 0.15 }),
    obs('weaker', { hierarchy: 0.14, junctionDeviation: 0.18 })
  ], objectives });
  assert.equal(r.status, 'measured_improvement');
  assert.deepEqual(r.frontier, ['strong']);
  assert.equal(r.selected, 'strong');
  assert.equal(r.visualQuality, 'not_run');
  assert.equal(r.changesAuthorized, false);
  assert.match(r.evidenceDigest, /^[a-f0-9]{64}$/);
});

test('Pareto trade-offs do not silently become improvements', () => {
  const r = evaluateGeometryTradeoffs({ baseline: base, candidates: [
    obs('hierarchy-only', { hierarchy: 0.20, junctionDeviation: 0.24 }),
    obs('junction-only', { hierarchy: 0.10, junctionDeviation: 0.14 })
  ], objectives });
  assert.equal(r.status, 'tradeoff_requires_review');
  assert.equal(r.selected, null);
  assert.deepEqual(r.frontier, ['hierarchy-only', 'junction-only']);
  assert.equal(r.evaluated[0].regressions[0].key, 'junctionDeviation');
});

test('hard quality limits reject an otherwise improving candidate', () => {
  const r = evaluateGeometryTradeoffs({ baseline: base, candidates: [
    obs('violates', { hierarchy: 0.21, junctionDeviation: 0.19 })
  ], objectives: [{ key: 'hierarchy', direction: 'maximize', upperBound: 0.2 }, objectives[1]] });
  assert.equal(r.status, 'no_feasible_candidate');
  assert.deepEqual(r.evaluated[0].failures, ['hierarchy:upper_bound']);
});

test('baseline regression allowances are explicit and remain review-only', () => {
  const r = evaluateGeometryTradeoffs({ baseline: base, candidates: [
    obs('mixed', { hierarchy: 0.19, junctionDeviation: 0.22 })
  ], objectives: [objectives[0], { ...objectives[1], maxRegression: 0.01 }] });
  assert.equal(r.status, 'no_feasible_candidate');
  assert.deepEqual(r.evaluated[0].failures, ['junctionDeviation:regression_limit']);
});

test('unknown, duplicate, or unbound evidence is never treated as successful', () => {
  const missingHash = { ...base, sceneDigest: null };
  assert.equal(evaluateGeometryTradeoffs({ baseline: missingHash, candidates: [obs('x', base.metrics)], objectives }).status, 'not_run');
  assert.equal(evaluateGeometryTradeoffs({ baseline: base, candidates: [obs('x', base.metrics), obs('x', base.metrics)], objectives }).status, 'not_run');
  assert.equal(evaluateGeometryTradeoffs({ baseline: base, candidates: [obs('x', { hierarchy: NaN, junctionDeviation: 0.1 })], objectives }).status, 'not_run');
});

test('sensitivity uses measured parameter perturbations rather than geometry-specific rules', () => {
  const r = estimateGeometrySensitivity({
    parameter: 'control_radius',
    lower: { ...obs('low', { hierarchy: 0.1, junctionDeviation: 0.4 }), parameterValue: 1 },
    upper: { ...obs('high', { hierarchy: 0.3, junctionDeviation: 0.2 }), parameterValue: 3 },
    objectives
  });
  assert.equal(r.status, 'measured');
  assert.ok(Math.abs(r.derivatives.hierarchy - 0.1) < 1e-12);
  assert.ok(Math.abs(r.derivatives.junctionDeviation + 0.1) < 1e-12);
  assert.equal(r.changesAuthorized, false);
});

test('metric tampering and environment changes invalidate reuse', () => {
  const valid = obs('valid', { hierarchy: 0.21, junctionDeviation: 0.14 });
  const tampered = { ...valid, metrics: { ...valid.metrics, hierarchy: 0.51 } };
  assert.equal(evaluateGeometryTradeoffs({ baseline: base, candidates: [tampered], objectives }).status, 'not_run');
  assert.equal(evaluateGeometryTradeoffs({ baseline: base, candidates: [obs('other-env', valid.metrics, a, c)], objectives }).status, 'not_run');
});

test('multiple safe Pareto choices require review rather than arbitrary selection', () => {
  const r = evaluateGeometryTradeoffs({ baseline: base, candidates: [
    obs('strong-hierarchy', { hierarchy: 0.22, junctionDeviation: 0.19 }),
    obs('strong-junction', { hierarchy: 0.16, junctionDeviation: 0.11 })
  ], objectives });
  assert.equal(r.status, 'multiple_improvements_requires_review');
  assert.equal(r.selected, null);
  assert.equal(r.frontier.length, 2);
});

test('baseline-dominated candidates are not mistaken for Pareto trade-offs', () => {
  const r = evaluateGeometryTradeoffs({
    baseline: base, candidates: [obs('worse', { hierarchy: 0.1, junctionDeviation: 0.3 })], objectives
  });
  assert.equal(r.status, 'no_improving_candidate');
  assert.deepEqual(r.frontier, []);
  assert.equal(r.selected, null);
});

test('explicit bounded resource constraints allow quality gains without relaxing quality gates', () => {
  const baseline = obs('base', { deviation: 0.2, vertices: 8000 });
  const quality = { key: 'deviation', direction: 'minimize' };
  const resource = { key: 'vertices', direction: 'minimize', constraintOnly: true, upperBound: 12000 };
  const run = (metrics, objectives = [quality, resource]) =>
    evaluateGeometryTradeoffs({ baseline, candidates: [obs('candidate', metrics)], objectives });
  assert.equal(run({ deviation: 0.13, vertices: 10000 }).selected, 'candidate');
  assert.equal(run({ deviation: 0.13, vertices: 12001 }).status, 'no_feasible_candidate');
  assert.equal(run({ deviation: 0.21, vertices: 7000 }).selected, null);
  assert.equal(run({ deviation: 0.2, vertices: 7000 }).selected, null);
  assert.equal(run({ deviation: 0.13, vertices: 10000 }, [quality, { ...resource, constraintOnly: false }]).selected, null);
  assert.equal(run({ deviation: 0.13, vertices: 10000 }, [quality, { ...resource, upperBound: undefined }]).status, 'not_run');
  assert.equal(run({ deviation: 0.13, vertices: 10000 }, [resource]).status, 'not_run');
  assert.equal(run({ deviation: 0.13, vertices: 10000 }, [quality, { ...resource, maxRegression: 1000 }]).status, 'no_feasible_candidate');
});
