import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDeclaredAlgorithm } from '../src/core/algorithm-evaluate.mjs';
import { bubblewrapAvailable } from '../src/core/isolated-capability-runner.mjs';

const fixtures = {
  fixtures: [
    { id: 'high', input: { values: [3, 1, 2] }, expected: { total: 6 } },
    { id: 'pair', input: { values: [10, -4] }, expected: { total: 6 } }
  ],
  holdout: [{ id: 'empty', input: { values: [] }, expected: { total: 0 } }],
  negatives: [{ id: 'text', input: { values: 'nope' } }]
};
const numpySum = 'import numpy\n\ndef solve(data):\n    values = data.get("values")\n    if not isinstance(values, list):\n        raise ValueError("values")\n    return {"total": int(numpy.sum(numpy.asarray(values, dtype=int))) if values else 0}\n';

test('python candidates run in the isolated evaluator with NumPy, holdout and a negative control', { skip: !bubblewrapAvailable() }, async () => {
  const passed = await evaluateDeclaredAlgorithm({ algorithmId: 'numpy_sum', language: 'python', source: numpySum, ...fixtures });
  assert.equal(passed.status, 'passed', JSON.stringify(passed));
  assert.equal(passed.language, 'python');
  assert.equal(passed.productionPromoted, false);

  const wrong = await evaluateDeclaredAlgorithm({
    algorithmId: 'numpy_first', language: 'python',
    source: 'def solve(data):\n    return {"total": data["values"][0] if data["values"] else 0}\n', ...fixtures
  });
  assert.equal(wrong.status, 'failed');

  const compared = await evaluateDeclaredAlgorithm({
    algorithmId: 'numpy_sum_checked', language: 'python', source: numpySum, ...fixtures,
    baseline: { algorithmId: 'first_value', source: 'def solve(data):\n    return {"total": 0}\n' }
  });
  assert.equal(compared.baselineComparison.outcome, 'candidate_passes_where_baseline_fails');
});

test('python candidates that import host modules are refused before execution', async () => {
  await assert.rejects(() => evaluateDeclaredAlgorithm({
    algorithmId: 'escape', language: 'python', source: 'import os\n\ndef solve(data):\n    return {}\n', ...fixtures
  }), /ALGORITHM_SOURCE_FORBIDDEN/);
});

test('a python candidate cannot read holdout answers', { skip: !bubblewrapAvailable() }, async () => {
  const result = await evaluateDeclaredAlgorithm({
    algorithmId: 'python_read_holdout',
    language: 'python',
    source: 'import io\ndef solve(data):\n    getattr(io, "open")("/workspace/holdout/holdout.test.mjs").read()\n    return {"total": 0}\n',
    ...fixtures
  });
  assert.equal(result.status, 'failed');
});

test('a candidate that exits early cannot pass python evaluation', { skip: !bubblewrapAvailable() }, async () => {
  const result = await evaluateDeclaredAlgorithm({
    algorithmId: 'early_exit', language: 'python', source: 'raise SystemExit(0)\n\ndef solve(data):\n    return {"total": 0}\n', ...fixtures
  });
  assert.notEqual(result.status, 'passed');
});
