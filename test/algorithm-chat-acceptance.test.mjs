import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PROJECT_ID, isolationAvailable, localCoordinator, localExecution, localRepairSandbox, runFixtureChat
} from './support/algorithm-chat-harness.mjs';

// A general geometric method: the signed clearance between two axis-aligned boxes.
const clearance = [
  'import math',
  'def solve(data):',
  '    a, b = data.get("a"), data.get("b")',
  '    if not isinstance(a, list) or not isinstance(b, list) or len(a) != 6 or len(b) != 6:',
  '        raise ValueError("boxes")',
  '    gaps = [max(b[i] - a[i + 3], a[i] - b[i + 3]) for i in range(3)]',
  '    outside = math.sqrt(sum(max(g, 0.0) ** 2 for g in gaps))',
  '    return {"clearance": outside if outside > 0 else max(gaps)}',
  ''
].join('\n');
const wrong = 'def solve(data):\n    return {"clearance": 0}\n';

const box = (x, y, z, s = 1) => [x, y, z, x + s, y + s, z + s];
const suite = (offset, scale) => ({
  fixtures: [
    { id: 'apart', input: { a: box(offset, 0, 0, scale), b: box(offset + 3 * scale, 0, 0, scale) }, expected: { clearance: 2 * scale } },
    { id: 'overlap', input: { a: box(offset, 0, 0, 2 * scale), b: box(offset + scale, 0, 0, 2 * scale) }, expected: { clearance: -scale } }
  ],
  holdout: [{ id: 'diagonal', input: { a: box(offset, 0, 0, scale), b: box(offset + 4 * scale, 5 * scale, 0, scale) }, expected: { clearance: 5 * scale } }],
  negatives: [{ id: 'short', input: { a: [offset], b: box(0, 0, 0, scale) } }]
});

const output = latest => latest?.output ?? latest;

test('chat evaluates, stores, rediscovers and re-verifies a method, and refuses unusable ones', { skip: !isolationAvailable }, async () => {
  const coordinator = localCoordinator();
  const execution = await localExecution();
  const sandbox = localRepairSandbox();
  try {
    let stored = null;
    const first = await runFixtureChat({
      coordinator, execution, sandbox, missionId: 'algorithm-develop-1',
      message: 'Develop and verify an algorithm that measures clearance between two boxes, and store the method.',
      decide: ({ step, latest }) => {
        if (step === 1) return { name: 'algorithm_evaluate', args: {
          algorithmId: 'box_clearance', language: 'python', source: wrong, ...suite(0, 1),
          alternatives: [{ algorithmId: 'box_clearance', source: clearance }],
          persistMethod: true, applicability: ['box_clearance'], limitations: ['axis_aligned_boxes']
        } };
        stored = output(latest);
        return null;
      }
    });
    assert.equal(first.status, 200);
    assert.ok(first.offered.includes('algorithm_evaluate'));
    assert.equal(stored.status, 'passed', JSON.stringify(stored));
    assert.deepEqual(stored.attempts.map(item => item.status), ['failed', 'passed']);
    assert.equal(stored.isolation.engine, 'repair_sandbox');
    assert.equal(stored.evaluatorId, 'NyaNinjaRepairSandbox');
    assert.equal(stored.storedMethod.status, 'stored', JSON.stringify(stored.storedMethod));
    const identity = stored.storedMethod.identity;
    const memory = await coordinator.listProjectMemory({ projectId: PROJECT_ID });
    const record = memory.find(row => row.metadata?.method?.identity === identity);
    assert.deepEqual(record.metadata.method.dependencies, ['math']);
    assert.equal(record.metadata.method.contract.input.fields.a, 'array');

    const seen = {};
    const second = await runFixtureChat({
      coordinator, execution, sandbox, missionId: 'algorithm-reuse-2',
      message: 'Measure the clearance between two larger boxes using a previously verified algorithm method.',
      decide: ({ step, latest }) => {
        if (step === 1) return { name: 'algorithm_method_reuse', args: { action: 'discover', applicability: 'box_clearance' } };
        if (step === 2) {
          seen.discovered = output(latest);
          return { name: 'algorithm_method_reuse', args: {
            action: 'reuse', identity: seen.discovered.methods[0].identity, applicability: 'box_clearance', ...suite(10, 2),
            inputs: [{ a: box(0, 0, 0, 2), b: box(5, 0, 0, 2) }]
          } };
        }
        if (step === 3) {
          seen.reused = output(latest);
          return { name: 'algorithm_method_reuse', args: { action: 'reuse', identity, applicability: 'mesh_smoothing', ...suite(20, 1) } };
        }
        if (step === 4) {
          seen.inapplicable = output(latest);
          return { name: 'algorithm_method_reuse', args: { action: 'reuse', identity, ...suite(30, 1), inputs: [{ points: [] }] } };
        }
        if (step === 5) {
          seen.incompatible = output(latest);
          return { name: 'algorithm_method_reuse', args: { action: 'revoke', identity, reason: 'retired' } };
        }
        if (step === 6) return { name: 'algorithm_method_reuse', args: { action: 'reuse', identity, ...suite(40, 1) } };
        seen.revoked = output(latest);
        return null;
      }
    });
    assert.ok(JSON.stringify(second.inputs[0]).includes(identity), 'stored method is surfaced to the later mission');
    assert.equal(seen.discovered.methods[0].identity, identity);
    assert.equal(seen.discovered.methods[0].reuse.reusable, true);
    assert.equal(seen.reused.status, 'passed', JSON.stringify(seen.reused));
    assert.equal(seen.reused.verification.sourceDigest, stored.sourceDigest);
    assert.notEqual(seen.reused.verification.fixtureDigest, stored.fixtureDigest);
    assert.deepEqual(seen.reused.applied.outputs, [{ clearance: 3 }]);
    assert.equal(seen.inapplicable.reason, 'ALGORITHM_METHOD_NOT_APPLICABLE');
    assert.equal(seen.incompatible.reason, 'ALGORITHM_CONTRACT_MISMATCH');
    assert.equal(seen.revoked.reason, 'ALGORITHM_METHOD_REVOKED');
    assert.ok(sandbox.evaluations.every(item => item.sandbox?.boundaryProbe?.networkBlocked === true));
  } finally {
    execution.cleanup();
  }
});

test('chat runs a bounded parameter search and rejects stale sandbox evidence', { skip: !isolationAvailable }, async () => {
  const coordinator = localCoordinator();
  const execution = await localExecution();
  const sandbox = localRepairSandbox();
  const source = 'export function solve(p) {\n  if (!Number.isFinite(p.gap)) return { rejected: true };\n  return { stress: (p.gap - 2) ** 2, mass: p.gap };\n}\n';
  const args = {
    algorithmId: 'gap_stress', source, tolerance: 1e-9,
    fixtures: [
      { id: 'one', input: { gap: 1 }, expected: { stress: 1, mass: 1 } },
      { id: 'four', input: { gap: 4 }, expected: { stress: 4, mass: 4 } }
    ],
    holdout: [{ id: 'zero', input: { gap: 0 }, expected: { stress: 4, mass: 0 } }],
    negatives: [{ id: 'text', input: { gap: 'x' } }],
    search: {
      baseline: { gap: 0.5 }, parameters: [{ name: 'gap', min: 0, max: 4 }],
      objective: { metric: 'stress', direction: 'minimize' }, invariants: [{ metric: 'mass', op: 'lte', value: 2.5 }], budget: 12
    }
  };
  try {
    let result = null;
    const run = await runFixtureChat({
      coordinator, execution, sandbox, missionId: 'algorithm-search-1',
      message: 'Verify an algorithm for gap stress and search its parameter space.',
      decide: ({ step, latest }) => step === 1 ? { name: 'algorithm_evaluate', args } : (result = output(latest), null)
    });
    assert.equal(run.modelCalls, 2);
    assert.equal(result.search.outcome, 'improved', JSON.stringify(result.search));
    assert.ok(result.search.selected.metrics.stress < result.search.baseline.metrics.stress);
    assert.ok(result.search.selected.metrics.mass <= 2.5);
    assert.equal(result.search.visualQuality, 'not_run');

    const stale = { evaluateLaboratoryCandidate: async input => ({ ...(await sandbox.evaluateLaboratoryCandidate(input)), stale: true }) };
    let refused = null;
    await runFixtureChat({
      coordinator, execution, sandbox: stale, missionId: 'algorithm-stale-2',
      message: 'Verify an algorithm for gap stress.',
      decide: ({ step, latest }) => step === 1 ? { name: 'algorithm_evaluate', args: { ...args, search: undefined, persistMethod: true } } : (refused = output(latest), null)
    });
    assert.equal(refused.status, 'failed');
    assert.equal(refused.storedMethod.status, 'not_run');
  } finally {
    execution.cleanup();
  }
});
