import test from 'node:test';
import assert from 'node:assert/strict';
import { isolationAvailable, localCoordinator, localExecution, localRepairSandbox, runFixtureChat } from './support/algorithm-chat-harness.mjs';
import { composeAlgorithmMethods } from '../src/core/algorithm-composition.mjs';
import { sha256Text } from '../src/core/capability-identity.mjs';
import { applyAlgorithm, createAlgorithmEvaluateTool, evaluateDeclaredAlgorithm, searchAlgorithmParameters } from '../src/core/algorithm-evaluate.mjs';
import { bubblewrapAvailable, evaluateIsolatedCandidate } from '../src/core/isolated-capability-runner.mjs';

const output = latest => latest?.output ?? latest;
const skip = !bubblewrapAvailable();

const radius = 'import math\ndef solve(data):\n    x, y = data.get("x"), data.get("y")\n    if not isinstance(x, (int, float)) or not isinstance(y, (int, float)):\n        raise ValueError("point")\n    return {"r": math.hypot(x, y)}\n';
const falloff = 'import math\ndef solve(data):\n    d, k = data.get("d"), data.get("k")\n    if not isinstance(d, (int, float)) or not isinstance(k, (int, float)) or k <= 0:\n        raise ValueError("falloff")\n    return {"w": math.exp(-d / k)}\n';
const props = (generator, out, extra = []) => ({ generator, checks: [{ kind: 'varies', output: out }, ...extra], samples: 4 });
const num = (min, max) => ({ kind: 'number', min, max });
const suite = (cases, expected, bad) => ({
  fixtures: cases.slice(0, 2).map((input, i) => ({ id: 'f' + i, input, expected: expected(input) })),
  holdout: [{ id: 'h', input: cases[2], expected: expected(cases[2]) }],
  negatives: [{ id: 'n', input: bad }]
});

test('chat composes stored methods, verifies the whole and invalidates it with a parent', { skip: !isolationAvailable }, async () => {
  const coordinator = localCoordinator();
  const execution = await localExecution();
  const sandbox = localRepairSandbox();
  try {
    const ids = [];
    await runFixtureChat({
      coordinator, execution, sandbox, missionId: 'compose-a', connectingIp: '198.51.100.130',
      message: 'Develop and verify two algorithm methods for distance and falloff, and store them.',
      decide: ({ step, latest }) => {
        if (step === 1) return { name: 'algorithm_evaluate', args: {
          algorithmId: 'planar_radius', language: 'python', source: radius, tolerance: 1e-9, persistMethod: true,
          ...suite([{ x: 3, y: 4 }, { x: 0, y: 2 }, { x: 6, y: 8 }], p => ({ r: Math.hypot(p.x, p.y) }), { x: 'a', y: 1 }),
          properties: props({ x: num(-5, 5), y: num(-5, 5) }, 'r', [{ kind: 'bounded', output: 'r', min: 0 }])
        } };
        if (step === 2) {
          ids.push(output(latest).storedMethod?.identity);
          return { name: 'algorithm_evaluate', args: {
            algorithmId: 'exp_falloff', language: 'python', source: falloff, tolerance: 1e-9, persistMethod: true,
            ...suite([{ d: 0, k: 1 }, { d: 1, k: 1 }, { d: 2, k: 4 }], p => ({ w: Math.exp(-p.d / p.k) }), { d: 1, k: 0 }),
            properties: props({ d: num(0, 5), k: num(0.5, 3) }, 'w', [{ kind: 'monotonic', output: 'w', fields: ['d'], direction: 'decreasing' }])
          } };
        }
        if (step === 3) ids.push(output(latest).storedMethod?.identity);
        return null;
      }
    });
    assert.ok(ids.every(id => /^[a-f0-9]{64}$/.test(id ?? '')), JSON.stringify(ids));

    const cases = [{ x: 3, y: 4, k: 2 }, { x: 0, y: 1, k: 1 }, { x: 1, y: 1, k: 3 }];
    const composed = {
      action: 'compose', algorithmId: 'radial_weight', tolerance: 1e-9,
      steps: [{ identity: ids[0] }, { identity: ids[1], bind: { d: 'r' } }],
      ...suite(cases, p => ({ w: Math.exp(-Math.hypot(p.x, p.y) / p.k) }), { x: 1, y: 1, k: -1 })
    };
    const properties = { ...props({ x: num(-4, 4), y: num(-4, 4), k: num(0.5, 3) }, 'w', [{ kind: 'bounded', output: 'w', min: 0, max: 1 }]), edges: true };
    const seen = {};
    await runFixtureChat({
      coordinator, execution, sandbox, missionId: 'compose-b', connectingIp: '198.51.100.131',
      message: 'Compose the stored distance and falloff algorithm methods into a radial weight.',
      decide: ({ step, latest }) => {
        if (step === 1) return { name: 'algorithm_method_reuse', args: { ...composed, steps: [{ identity: ids[0] }, { identity: ids[1] }] } };
        if (step === 2) { seen.unbound = output(latest); return { name: 'algorithm_method_reuse', args: composed }; }
        if (step === 3) { seen.unverified = output(latest); return { name: 'algorithm_method_reuse', args: { ...composed, properties, persistMethod: true, inputs: [{ x: 0, y: 2, k: 2 }] } }; }
        if (step === 4) {
          seen.composed = output(latest);
          return { name: 'algorithm_method_reuse', args: { ...composed, algorithmId: 'planar_radius', steps: [{ identity: seen.composed.storedMethod.identity }, { identity: ids[1], bind: { d: 'w' } }] } };
        }
        if (step === 5) { seen.lineage = output(latest); return { name: 'algorithm_method_reuse', args: { action: 'revoke', identity: ids[0], reason: 'retired' } }; }
        if (step === 6) return { name: 'algorithm_method_reuse', args: { action: 'discover', identity: seen.composed.storedMethod.identity } };
        if (step === 7) seen.after = output(latest);
        return null;
      }
    });
    assert.equal(seen.unbound.reason, 'ALGORITHM_COMPOSITION_IO_INCOMPATIBLE');
    assert.equal(seen.unverified.status, 'not_run');
    assert.equal(seen.unverified.reason, 'COMPOSITION_NOT_INDEPENDENTLY_VERIFIED');
    assert.equal(seen.composed.status, 'passed', JSON.stringify(seen.composed).slice(0, 500));
    assert.equal(seen.composed.parentVerificationInherited, false);
    assert.deepEqual(seen.composed.composition.parents.map(item => item.identity), ids);
    assert.ok(Math.abs(seen.composed.applied.outputs[0].w - Math.exp(-1)) < 1e-9);
    assert.equal(seen.composed.storedMethod.status, 'stored');
    assert.equal(seen.lineage.reason, 'ALGORITHM_COMPOSITION_ID_CONFLICT');
    assert.equal(seen.after.selected.reuse.reason, 'ALGORITHM_COMPOSITION_PARENT_INVALID');
  } finally {
    execution.cleanup();
  }
});

const square = 'export function solve(p) {\n  if (!Number.isFinite(p.v)) return { rejected: true };\n  return { s: p.v * p.v };\n}\n';
const squareSuite = suite([{ v: 2 }, { v: 3 }, { v: -4 }], p => ({ s: p.v * p.v }), { v: 'x' });

test('property checks reject missing outputs, broken bounds and disagreement with a reference', { skip }, async () => {
  const missing = await evaluateDeclaredAlgorithm({
    algorithmId: 'square_v', source: square, ...squareSuite, propertySeed: 3,
    properties: props({ v: num(-5, 5) }, 's', [{ kind: 'finite', output: 'absent' }])
  });
  assert.equal(missing.status, 'failed');
  assert.equal(missing.independentVerification.counterexamples[0].reason, 'OUTPUT_FIELD_MISSING');

  const edge = 'export function solve(p) {\n  if (!Number.isFinite(p.v)) return { rejected: true };\n  return { s: p.v >= 10 ? -1 : p.v * p.v };\n}\n';
  const bounded = await evaluateDeclaredAlgorithm({
    algorithmId: 'square_v', source: edge, ...squareSuite, propertySeed: 3,
    properties: { ...props({ v: num(-5, 10) }, 's', [{ kind: 'bounded', output: 's', min: 0 }]), edges: true }
  });
  assert.equal(bounded.status, 'failed');
  assert.equal(bounded.independentVerification.counterexamples[0].check, 'bounded');

  const bound = createAlgorithmEvaluateTool({ evaluateCandidate: evaluateIsolatedCandidate });
  const args = { algorithmId: 'square_v', source: square, ...squareSuite, properties: props({ v: num(-5, 5) }, 's') };
  const agreed = await bound.execute({ ...args, reference: { source: 'def solve(p):\n    return {"s": p["v"] ** 2}\n', language: 'python' } });
  assert.equal(agreed.differential.status, 'passed', JSON.stringify(agreed.differential));
  const disagreed = await bound.execute({ ...args, reference: { source: 'export function solve(p) { return { s: p.v * p.v + 1 }; }\n' } });
  assert.equal(disagreed.status, 'failed');
  assert.equal(disagreed.reason, 'ALGORITHM_REFERENCE_MISMATCH');
  const drifting = 'export function solve(p) {\n  if (!Number.isFinite(p.v)) return { rejected: true };\n  return { s: [2, 3, -4].includes(p.v) ? p.v * p.v : p.v * p.v + 1 };\n}\n';
  const fallback = await bound.execute({ ...args, source: drifting, alternatives: [{ algorithmId: 'square_alt', source: square }], reference: { source: square } });
  assert.equal(fallback.status, 'passed', JSON.stringify(fallback.attempts));
  assert.equal(fallback.algorithmId, 'square_alt');
  assert.equal(fallback.attempts[0].reason, 'ALGORITHM_REFERENCE_MISMATCH');
});

test('adaptive search refines within budget and reports a Pareto front', { skip }, async () => {
  const source = 'export function solve(p) { return { loss: (p.x - 0.37) ** 2 + (p.y + 1.3) ** 2, cost: p.x + p.y }; }\n';
  const search = {
    baseline: { x: 0, y: 0 }, parameters: [{ name: 'x', min: -5, max: 5 }, { name: 'y', min: -5, max: 5 }],
    objective: { metric: 'loss', direction: 'minimize' }, budget: 20
  };
  const plain = await searchAlgorithmParameters({ algorithmId: 'loss_fn', source, search });
  const adaptive = await searchAlgorithmParameters({
    algorithmId: 'loss_fn', source, search: { ...search, adaptive: true, tradeoffs: [{ metric: 'cost', direction: 'minimize' }] }
  });
  assert.equal(adaptive.status, 'passed', JSON.stringify(adaptive));
  assert.ok(adaptive.evaluated <= 20);
  assert.ok(adaptive.refined > 0);
  assert.ok(adaptive.selected.metrics.loss <= plain.selected.metrics.loss);
  assert.equal(adaptive.replayed, true);
  assert.match(adaptive.selectedDigest, /^[a-f0-9]{64}$/);
  assert.ok(adaptive.paretoFront.length >= 1);
  for (const row of adaptive.paretoFront) {
    assert.equal(adaptive.paretoFront.some(other => other !== row && other.metrics.loss <= row.metrics.loss &&
      other.metrics.cost <= row.metrics.cost && (other.metrics.loss < row.metrics.loss || other.metrics.cost < row.metrics.cost)), false);
  }
});

test('JavaScript methods compose into one executable candidate', { skip }, async () => {
  const method = (algorithmId, source, input, out) => ({
    algorithmId, version: '1.0.0', language: 'javascript', source, sourceDigest: sha256Text(source), identity: sha256Text(algorithmId),
    independentVerification: { seed: 1 }, dependencies: [], resourceLimits: { fixtureTimeoutMs: 5000 },
    contract: { input: { type: 'object', fields: input }, output: { type: 'object', fields: out } }
  });
  const composed = composeAlgorithmMethods([
    { method: method('square_v', square, { v: 'number' }, { s: 'number' }) },
    { method: method('half_v', 'export function solve(p) { return { h: p.v / 2 }; }\n', { v: 'number' }, { h: 'number' }), bind: { v: 's' } }
  ]);
  const applied = await applyAlgorithm({ algorithmId: 'half_square', source: composed.source, inputs: [{ v: 4 }] });
  assert.deepEqual(applied.outputs, [{ h: 8 }]);
  assert.equal(composed.plan.parentVerificationInherited, false);
  const split = method('split_v', 'export function solve(p) { return { a: p.v, b: -p.v }; }\n', { v: 'number' }, { a: 'number', b: 'number' });
  const half = method('half_v', 'export function solve(p) { return { h: p.v / 2 }; }\n', { v: 'number' }, { h: 'number' });
  const left = composeAlgorithmMethods([{ method: split }, { method: half, bind: { v: 'a' } }]);
  const right = composeAlgorithmMethods([{ method: split }, { method: half, bind: { v: 'b' } }]);
  assert.notEqual(left.plan.compositionDigest, right.plan.compositionDigest);
});

test('many concurrent JavaScript fixtures stay within the sandbox process limit', { skip }, async () => {
  const source = 'export function solve(p) {\n  if (!Number.isFinite(p.v)) return { rejected: true };\n  const t = Date.now(); while (Date.now() - t < 30);\n  return { s: p.v };\n}\n';
  const row = n => ({ id: 'f' + n, input: { v: n }, expected: { s: n } });
  const result = await evaluateDeclaredAlgorithm({
    algorithmId: 'busy_v', source, fixtures: [1, 2, 3, 4, 5, 6, 7, 8].map(row), holdout: [9, 10, 11, 12, 13, 14].map(row),
    negatives: [{ id: 'n', input: { v: 'x' } }]
  });
  assert.equal(result.status, 'passed', result.reason);
});
