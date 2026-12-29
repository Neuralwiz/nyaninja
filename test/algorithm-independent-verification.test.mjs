import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDeclaredAlgorithm } from '../src/core/algorithm-evaluate.mjs';
import { bubblewrapAvailable } from '../src/core/isolated-capability-runner.mjs';

const clearance = [
  'import math',
  'def solve(data):',
  '    a, b = data["a"], data["b"]',
  '    gaps = [max(b[i] - a[i + 3], a[i] - b[i + 3]) for i in range(3)]',
  '    outside = math.sqrt(sum(max(g, 0.0) ** 2 for g in gaps))',
  '    return {"clearance": outside if outside > 0 else max(gaps)}',
  ''
].join('\n');
const memorized = [
  'TABLE = {str(sorted([(0, 0, 0, 1, 1, 1), (3, 0, 0, 4, 1, 1)])): 2.0, str(sorted([(0, 0, 0, 2, 2, 2), (1, 0, 0, 3, 2, 2)])): -1.0, str(sorted([(0, 0, 0, 1, 1, 1), (4, 5, 0, 5, 6, 1)])): 5.0}',
  'def solve(data):',
  '    a, b = data.get("a"), data.get("b")',
  '    if not isinstance(a, list) or len(a) != 6 or not isinstance(b, list) or len(b) != 6:',
  '        raise ValueError("boxes")',
  '    return {"clearance": TABLE.get(str(sorted([tuple(a), tuple(b)])), 0.0)}',
  ''
].join('\n');
const box = (x, y, z, s = 1) => [x, y, z, x + s, y + s, z + s];
const suite = {
  fixtures: [
    { id: 'apart', input: { a: box(0, 0, 0), b: box(3, 0, 0) }, expected: { clearance: 2 } },
    { id: 'overlap', input: { a: box(0, 0, 0, 2), b: box(1, 0, 0, 2) }, expected: { clearance: -1 } }
  ],
  holdout: [{ id: 'diagonal', input: { a: box(0, 0, 0), b: box(4, 5, 0) }, expected: { clearance: 5 } }],
  negatives: [{ id: 'short', input: { a: [0], b: box(0, 0, 0) } }]
};
const properties = {
  generator: { a: { kind: 'numbers', length: 6, min: -5, max: 5 }, b: { kind: 'numbers', length: 6, min: -5, max: 5 } },
  checks: [
    { kind: 'varies', output: 'clearance' },
    { kind: 'permutation_invariant', output: 'clearance', fields: ['a', 'b'] },
    { kind: 'translate_invariant', output: 'clearance', fields: ['a', 'b'], stride: 3 },
    { kind: 'scale_equivariant', output: 'clearance', fields: ['a', 'b'] }
  ],
  samples: 6
};

test('evaluator-generated properties accept a general method and reject a memorized table', { skip: !bubblewrapAvailable() }, async () => {
  const accepted = await evaluateDeclaredAlgorithm({
    algorithmId: 'box_clearance', language: 'python', source: clearance, ...suite, tolerance: 1e-6, properties, propertySeed: 11
  });
  assert.equal(accepted.status, 'passed', JSON.stringify(accepted.independentVerification));
  assert.equal(accepted.independentVerification.generatedBy, 'evaluator');
  assert.equal(accepted.independentVerification.seed, 11);

  const memorizedFixtures = await evaluateDeclaredAlgorithm({
    algorithmId: 'box_clearance', language: 'python', source: memorized, ...suite, tolerance: 1e-6
  });
  assert.equal(memorizedFixtures.status, 'passed');
  assert.equal(memorizedFixtures.independentVerification.status, 'not_run');

  const rejected = await evaluateDeclaredAlgorithm({
    algorithmId: 'box_clearance', language: 'python', source: memorized, ...suite, tolerance: 1e-6, properties, propertySeed: 11
  });
  assert.equal(rejected.status, 'failed');
  assert.equal(rejected.independentVerification.reason, 'GENERATED_PROPERTY_FAILED');
  assert.equal(rejected.independentVerification.counterexamples[0].reason, 'OUTPUT_DID_NOT_VARY');
});

test('property checks must include a variation requirement', async () => {
  await assert.rejects(() => evaluateDeclaredAlgorithm({
    algorithmId: 'box_clearance', language: 'python', source: clearance, ...suite,
    properties: { generator: { a: { kind: 'numbers', length: 6, min: -1, max: 1 } }, checks: [{ kind: 'finite', output: 'clearance' }] }
  }), /ALGORITHM_PROPERTY_VARIATION_REQUIRED/);
});
