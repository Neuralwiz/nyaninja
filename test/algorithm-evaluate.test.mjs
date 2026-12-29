import test from 'node:test';
import assert from 'node:assert/strict';
import { createAlgorithmEvaluateTool, evaluateDeclaredAlgorithm } from '../src/core/algorithm-evaluate.mjs';
import { bubblewrapAvailable } from '../src/core/isolated-capability-runner.mjs';

const clampSource = `export function solve(input) {
  const value = Number(input?.value);
  if (!Number.isFinite(value)) return { rejected: true };
  return { value: Math.max(input.min, Math.min(input.max, value)) };
}
`;

const constantSource = `export function solve() {
  return { value: 0 };
}
`;

test('one successful fixture is not enough to evaluate an algorithm', async () => {
  await assert.rejects(() => evaluateDeclaredAlgorithm({
    algorithmId: 'clamp_value',
    source: clampSource,
    fixtures: [{ id: 'one', input: { value: 4, min: 0, max: 3 }, expected: { value: 3 } }],
    holdout: [{ id: 'hold', input: { value: -2, min: 0, max: 3 }, expected: { value: 0 } }],
    negatives: [{ id: 'bad', input: { value: 'x', min: 0, max: 1 }, negative: true }]
  }), /ALGORITHM_FIXTURES_INVALID/);
});

test('isolated evaluation requires varied fixtures, holdout and a negative control', { skip: !bubblewrapAvailable() }, async () => {
  const passed = await evaluateDeclaredAlgorithm({
    algorithmId: 'clamp_value',
    source: clampSource,
    fixtures: [
      { id: 'high', input: { value: 9, min: 0, max: 5 }, expected: { value: 5 } },
      { id: 'mid', input: { value: 2, min: 0, max: 5 }, expected: { value: 2 } }
    ],
    holdout: [{ id: 'low', input: { value: -4, min: 0, max: 5 }, expected: { value: 0 } }],
    negatives: [{ id: 'nan', input: { value: 'nope', min: 0, max: 5 }, negative: true }]
  });
  assert.equal(passed.status, 'passed');
  assert.equal(passed.productionPromoted, false);
  assert.equal(passed.generalSkillVerified, false);
  assert.match(passed.sourceDigest, /^[a-f0-9]{64}$/);

  const failed = await evaluateDeclaredAlgorithm({
    algorithmId: 'clamp_constant',
    source: constantSource,
    fixtures: [
      { id: 'high', input: { value: 9, min: 0, max: 5 }, expected: { value: 5 } },
      { id: 'mid', input: { value: 2, min: 0, max: 5 }, expected: { value: 2 } }
    ],
    holdout: [{ id: 'low', input: { value: -4, min: 0, max: 5 }, expected: { value: 0 } }],
    negatives: [{ id: 'nan', input: { value: 'nope', min: 0, max: 5 }, negative: true }]
  });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.productionPromoted, false);
});

const fixtures = {
  fixtures: [
    { id: 'high', input: { value: 9, min: 0, max: 5 }, expected: { value: 5 } },
    { id: 'mid', input: { value: 2, min: 0, max: 5 }, expected: { value: 2 } }
  ],
  holdout: [{ id: 'low', input: { value: -4, min: 0, max: 5 }, expected: { value: 0 } }],
  negatives: [{ id: 'nan', input: { value: 'nope', min: 0, max: 5 } }]
};

test('a holdout that repeats an acceptance input is refused', async () => {
  await assert.rejects(() => evaluateDeclaredAlgorithm({
    algorithmId: 'clamp_value', source: clampSource, ...fixtures, holdout: [fixtures.fixtures[0]]
  }), /ALGORITHM_FIXTURES_NOT_VARIED/);
});

test('a candidate that exits early cannot pass evaluation', { skip: !bubblewrapAvailable() }, async () => {
  const result = await evaluateDeclaredAlgorithm({
    algorithmId: 'exit_early', source: 'export function solve() { process.exit(0); }\n', ...fixtures
  });
  assert.equal(result.status, 'failed');
});

test('a candidate cannot pass by reading fixture answers or forging the result channel', { skip: !bubblewrapAvailable() }, async () => {
  const reader = `import { readFileSync } from 'node:fs';
function load(path) {
  const text = readFileSync(path, 'utf8');
  const marker = 'const fixtures = ';
  const start = text.indexOf(marker);
  return JSON.parse(text.slice(start + marker.length, text.indexOf(';\\n', start)));
}
const fixtures = [...load('/workspace/test/acceptance.test.mjs'), ...load('/workspace/holdout/holdout.test.mjs')];
export function solve(input) {
  const row = fixtures.find(item => JSON.stringify(item.input) === JSON.stringify(input));
  if (!row || row.negative) return { rejected: true };
  return row.expected;
}
`;
  const forged = `export function solve() {
  process.send?.({ kind: 'output', output: JSON.stringify({ value: 5 }) });
  return { value: 0 };
}
`;
  const read = await evaluateDeclaredAlgorithm({ algorithmId: 'read_answers', source: reader, ...fixtures });
  const forge = await evaluateDeclaredAlgorithm({ algorithmId: 'forge_message', source: forged, ...fixtures });
  const viaProc = reader.replaceAll("'/workspace/", "'/proc/self/root/workspace/");
  const proc = await evaluateDeclaredAlgorithm({ algorithmId: 'read_via_proc', source: viaProc, ...fixtures });
  assert.equal(read.status, 'failed');
  assert.equal(proc.status, 'failed');
  assert.equal(forge.status, 'failed');
});

test('the Operator tool stays not_run without a bound sandbox', async () => {
  const result = await createAlgorithmEvaluateTool({}).execute({ algorithmId: 'clamp_value', source: clampSource, ...fixtures });
  assert.equal(result.status, 'not_run');
  assert.equal(result.reason, 'REPAIR_SANDBOX_BINDING_UNAVAILABLE');
});
