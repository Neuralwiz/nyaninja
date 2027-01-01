import test from 'node:test';
import assert from 'node:assert/strict';
import { bindCandidateOperations, judgeCandidate, measureCandidate, normalizeConstructionExperiment, selectCandidate } from '../src/core/construction-candidates.mjs';

const plan = normalizeConstructionExperiment({
  candidates: [{ id: 'a', parameters: { r: 1 } }, { id: 'b', parameters: { r: 2 } }],
  objective: { metric: 'size:Body:z', direction: 'minimize' },
  invariants: [{ metric: 'topology:Body:closed', op: 'eq', value: 1 }]
});

test('candidate parameters bind into script inputs and placeholder arguments', () => {
  const bound = bindCandidateOperations([
    { op: 'add_primitive', args: { kind: 'cube', name: 'Body', scale: ['$r', 1, 1] } },
    { op: 'run_isolated_script', args: { path: 'x.py', source: '$r', inputs: { k: 3 } } }
  ], { r: 2 });
  assert.deepEqual(bound[0].args.scale, [2, 1, 1]);
  assert.deepEqual(bound[1].args.inputs, { k: 3, r: 2 });
  assert.equal(bound[1].args.source, '$r');
});

test('unmeasured or violating candidates are never selected', () => {
  const observation = { objects: [{ name: 'Body', worldBounds: { size: [1, 1, 2] } }] };
  const receipts = [{ op: 'analyze_topology', output: { name: 'Body', closed: true } }];
  const measured = measureCandidate(plan.metrics, { receipts, observation });
  assert.deepEqual(measured, { 'size:Body:z': 2, 'topology:Body:closed': 1 });
  const missing = measureCandidate(plan.metrics, { receipts: [], observation });
  assert.equal(judgeCandidate(plan, missing).feasible, false);
  const rows = [
    { id: 'a', metrics: missing, ...judgeCandidate(plan, missing) },
    { id: 'b', metrics: measured, ...judgeCandidate(plan, measured) }
  ];
  assert.equal(selectCandidate(plan, rows).id, 'b');
  assert.equal(selectCandidate(plan, rows.slice(0, 1)), null);
  assert.throws(() => normalizeConstructionExperiment({ ...plan, objective: { metric: 'beauty', direction: 'maximize' } }), /CANDIDATE_METRIC_INVALID/);
});

test('candidates can be scored by measured deviation and resource cost', () => {
  const scored = normalizeConstructionExperiment({
    candidates: [{ id: 'coarse', parameters: { resolution: 12 } }, { id: 'fine', parameters: { resolution: 24 } }],
    objective: { metric: 'deviation:Body:p95', direction: 'minimize' },
    invariants: [
      { metric: 'topology:Body:closed', op: 'eq', value: 1 },
      { metric: 'topology:Body:nonManifoldEdges', op: 'eq', value: 0 },
      { metric: 'structure:unsatisfied', op: 'eq', value: 0 }
    ],
    tieBreakers: [
      { metric: 'cost:Body:vertices', direction: 'minimize' },
      { metric: 'cost:Body:peakMemoryBytes', direction: 'minimize' },
      { metric: 'cost:Body:estimatedExportBytes', direction: 'minimize' }
    ]
  });
  const receipts = [
    { op: 'add_sdf_mesh', output: { name: 'Body', vertices: 800, deviation: { p95: 0.02 }, peakMemoryBytes: 1000, tradeoff: { vertices: 800, deviationP95: 0.02, peakMemoryBytes: 1000, estimatedExportBytes: 20000, meshingElapsedMs: 40 } } },
    { op: 'analyze_topology', output: { name: 'Body', closed: true, nonManifoldEdges: 0 } }
  ];
  const measured = measureCandidate(scored.metrics, {
    receipts,
    observation: { objects: [{ name: 'Body' }] },
    verification: { status: 'passed', unsatisfied: [], missing: [] }
  });
  assert.equal(measured['deviation:Body:p95'], 0.02);
  assert.equal(measured['cost:Body:vertices'], 800);
  assert.equal(measured['cost:Body:peakMemoryBytes'], 1000);
  assert.equal(measured['cost:Body:estimatedExportBytes'], 20000);
  assert.equal(judgeCandidate(scored, measured).feasible, true);
  const missing = measureCandidate(scored.metrics, { receipts: [], observation: { objects: [] } });
  assert.equal(judgeCandidate(scored, missing).feasible, false);
  const rows = [
    { id: 'coarse', feasible: true, metrics: { ...measured, 'deviation:Body:p95': 0.02, 'cost:Body:vertices': 400, 'cost:Body:peakMemoryBytes': 800 } },
    { id: 'fine', feasible: true, metrics: { ...measured, 'deviation:Body:p95': 0.008, 'cost:Body:vertices': 1600, 'cost:Body:peakMemoryBytes': 1400 } }
  ];
  assert.equal(selectCandidate(scored, rows).id, 'fine');
  const tied = [
    { id: 'heavy', feasible: true, metrics: { ...measured, 'deviation:Body:p95': 0.008, 'cost:Body:vertices': 1600, 'cost:Body:peakMemoryBytes': 1800 } },
    { id: 'light', feasible: true, metrics: { ...measured, 'deviation:Body:p95': 0.008, 'cost:Body:vertices': 900, 'cost:Body:peakMemoryBytes': 1100 } }
  ];
  assert.equal(selectCandidate(scored, tied).id, 'light');
});

test('candidates can be scored by measured coverage and lost features', () => {
  const scored = normalizeConstructionExperiment({
    candidates: [{ id: 'coarse', parameters: { resolution: 12 } }, { id: 'fine', parameters: { resolution: 24 } }],
    objective: { metric: 'coverage:Body:percent', direction: 'maximize' },
    invariants: [
      { metric: 'feature:Body:lost', op: 'eq', value: 0 },
      { metric: 'coverage:Body:missP95', op: 'lte', value: 0.02 }
    ],
    tieBreakers: [{ metric: 'cost:Body:vertices', direction: 'minimize' }]
  });
  const receipts = [
    { op: 'add_sdf_mesh', output: {
      name: 'Body', vertices: 800,
      coverage: { percent: 97.5, missP95: 0.004 },
      featureReport: { lostFeatures: [], preserved: true },
      tradeoff: { vertices: 800, coveragePercent: 97.5 }
    } }
  ];
  const measured = measureCandidate(scored.metrics, { receipts, observation: { objects: [{ name: 'Body' }] } });
  assert.equal(measured['coverage:Body:percent'], 97.5);
  assert.equal(measured['coverage:Body:missP95'], 0.004);
  assert.equal(measured['feature:Body:lost'], 0);
  assert.equal(judgeCandidate(scored, measured).feasible, true);
  const lost = measureCandidate(scored.metrics, {
    receipts: [{ op: 'add_sdf_mesh', output: { name: 'Body', coverage: { percent: 80, missP95: 0.05 }, featureReport: { lostFeatures: ['lost_cavity'] } } }],
    observation: { objects: [{ name: 'Body' }] }
  });
  assert.equal(lost['feature:Body:lost'], 1);
  assert.equal(judgeCandidate(scored, lost).feasible, false);
});

test('incomplete ranking evidence cannot select a winner in either input order', () => {
  const scored = normalizeConstructionExperiment({
    candidates: [{ id: 'a', parameters: { r: 1 } }, { id: 'b', parameters: { r: 2 } }],
    objective: { metric: 'size:Body:z', direction: 'minimize' },
    tieBreakers: [{ metric: 'cost:Body:vertices', direction: 'minimize' }]
  });
  const a = { id: 'a', feasible: true, metrics: { 'size:Body:z': 1, 'cost:Body:vertices': null } };
  const b = { id: 'b', feasible: true, metrics: { 'size:Body:z': 1, 'cost:Body:vertices': 10 } };
  assert.equal(selectCandidate(scored, [a, b]), null);
  assert.equal(selectCandidate(scored, [b, a]), null);
  a.metrics['cost:Body:vertices'] = 20;
  assert.equal(selectCandidate(scored, [a, b]).id, 'b');
  assert.equal(selectCandidate(scored, [b, a]).id, 'b');
});

test('missing defect and structural observations are not zero defects', () => {
  const metrics = ['structure:unsatisfied', 'visual:defects'].map(metric => {
    const [kind, a] = metric.split(':');
    return { metric, kind, a };
  });
  assert.deepEqual(measureCandidate(metrics, {
    verification: { status: 'passed' }, visual: { status: 'measured' }
  }), { 'structure:unsatisfied': null, 'visual:defects': null });
  assert.deepEqual(measureCandidate(metrics, {
    verification: { status: 'passed', unsatisfied: [], missing: [] },
    visual: { status: 'measured', defects: [] }
  }), { 'structure:unsatisfied': 0, 'visual:defects': 0 });
});

test('unmeasured invariants are distinguished from measured violations', () => {
  const unknown = judgeCandidate(plan, { 'size:Body:z': 2 });
  assert.equal(unknown.reason, 'INVARIANT_UNMEASURED');
  assert.deepEqual(unknown.missingMetrics, ['topology:Body:closed']);
  const failed = judgeCandidate(plan, { 'size:Body:z': 2, 'topology:Body:closed': 0 });
  assert.equal(failed.reason, 'INVARIANT_VIOLATED:topology:Body:closed');
});

test('experiments support authored categorical strategies without predefined method names', () => {
  const experiment = normalizeConstructionExperiment({
    candidates: [
      { id: 'a', parameters: { strategy: 'authored-field', adaptive: true } },
      { id: 'b', parameters: { strategy: 'authored-sweep', adaptive: false } }
    ],
    objective: { metric: 'result:error', direction: 'minimize' }
  });
  const source = 'result = solve(inputs)';
  const operations = [{ op: 'run_isolated_script', args: { source } }];
  for (const candidate of experiment.candidates) {
    const [bound] = bindCandidateOperations(operations, candidate.parameters);
    assert.deepEqual(bound.args.inputs, candidate.parameters);
    assert.equal(bound.args.source, source);
  }
  assert.throws(() => normalizeConstructionExperiment({
    ...experiment, candidates: [{ id: 'a', parameters: { strategy: {} } }, experiment.candidates[1]]
  }), /CANDIDATES_INVALID/);
});

test('equally measured candidates have a reproducible selection independent of trial order', () => {
  const metrics = { 'size:Body:z': 2, 'topology:Body:closed': 1 };
  const a = { id: 'a', metrics, ...judgeCandidate(plan, metrics) };
  const b = { id: 'b', metrics, ...judgeCandidate(plan, metrics) };
  assert.equal(selectCandidate(plan, [a, b]).id, 'a');
  assert.equal(selectCandidate(plan, [b, a]).id, 'a');
});

test('distance metrics require two distinct objects and match the exact unordered pair', () => {
  assert.throws(() => normalizeConstructionExperiment({
    ...plan, objective: { metric: 'distance:Body:Body', direction: 'minimize' }
  }), /CANDIDATE_METRIC_INVALID/);
  const metric = { metric: 'distance:Body:Arm', kind: 'distance', a: 'Body', b: 'Arm' };
  const geometry = { pairs: [
    { kind: 'non_penetration', a: 'Body', b: 'Leg', distance: 0 },
    { kind: 'non_penetration', a: 'Arm', b: 'Body', distance: 0.25 }
  ] };
  assert.equal(measureCandidate([metric], { geometry })[metric.metric], 0.25);
});
