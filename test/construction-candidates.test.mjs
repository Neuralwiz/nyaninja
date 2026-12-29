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
