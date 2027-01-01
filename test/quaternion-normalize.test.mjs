import test from 'node:test';
import assert from 'node:assert/strict';
import { compileAssetGraph } from '../src/asset3d/asset-graph.ts';
import { normalizeCompileGraphArguments } from '../src/asset3d/asset-graph-repair.mjs';

const material = { name: 'alloy', color: [0.3, 0.5, 0.7], metallic: 0.8, roughness: 0.3 };
const graph = q => ({
  schema: 'nyaninja.asset-graph/v1',
  name: 'oriented block',
  cell: 0.08,
  materials: [material],
  joints: [{ name: 'base', parent: -1, head: [0, 0, 0] }],
  primitives: [{ kind: 'box', c: [0, 0, 0], h: [0.7, 0.15, 0.25], round: 0.04, joint: 0, material: 0, k: 0.02, q }],
  clips: []
});

test('a non-unit quaternion is normalized before construction and matches the unit rotation', () => {
  const unit = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
  const scaled = unit.map(value => value * 4);
  assert.deepEqual(compileAssetGraph(graph(scaled)), compileAssetGraph(graph(unit)));
  const normalized = normalizeCompileGraphArguments({ graph: graph(scaled) });
  const q = normalized.arguments.graph.primitives[0].q;
  assert.ok(Math.abs(Math.hypot(...q) - 1) < 1e-9);
  assert.equal(normalized.repairs.some(item => item.kind === 'quaternion_normalized'), true);
});

test('zero, NaN and infinite quaternions fail with a machine-readable diagnostic', () => {
  for (const q of [[0, 0, 0, 0], [0, 0, NaN, 1], [0, 0, Infinity, 1], [0, 0, 1]]) {
    assert.throws(() => compileAssetGraph(graph(q)), error => {
      assert.equal(error.code, 'QUATERNION_INVALID');
      assert.equal(error.field, 'q');
      assert.equal(typeof error.component, 'string');
      assert.equal(error.repair, 'normalize_or_replace_quaternion');
      return true;
    });
  }
});
