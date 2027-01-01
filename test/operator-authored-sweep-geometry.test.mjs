import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compileConstructionOperations,
  deriveCreativeGeometryStructure,
  validateAuthoredSweepSkeleton
} from '../src/core/creative-geometry-structure.mjs';
import { selectGeometryAlgorithms, selectCreativeConstructionMethod } from '../src/core/creative-construction-method.mjs';

const structure = {
  parts: [
    { id: 'body', role: 'body', count: 1, countMode: 'exact' },
    { id: 'limb', role: 'limb', count: 2, countMode: 'exact' }
  ]
};
const algorithms = structure.parts.map(part => ({
  part: part.role, operation: 'add_sdf_mesh', reason: 'VERIFIED_SWEPT_SKELETON_METHOD'
}));
const authored = {
  resolution: 48, maxVertices: 14000, smoothK: 0.03,
  sweeps: [
    { kind: 'sweep', name: 'my-body', semanticId: 'body',
      points: [[0, 0, 0], [0.1, 0.2, 0.4], [0.2, 0.4, 1.0]],
      radii: [0.43, 0.62, 0.34],
      eccentricities: [1, 1.4, 1.1],
      profiles: [2, 2.2, 2],
      twists: [0, 0.1, 0.2] },
    { kind: 'sweep', name: 'left', semanticId: 'limb',
      points: [[0.08, 0.2, 0.3], [-0.3, 0.7, 0.4], [-1.4, 0.9, 0.1]],
      radii: [0.22, 0.12, 0.01] },
    { kind: 'sweep', name: 'right', semanticId: 'limb',
      points: [[0.1, 0.2, 0.36], [0.8, 0.3, 0.3], [0.4, -0.5, 0.8]],
      radii: [0.19, 0.12, 0.02] }
  ]
};

const compile = (skeleton, algorithmsOverride = algorithms) => compileConstructionOperations({
  requirements: 'An original asymmetric organism with a central volume and two independently curved limbs.',
  structure,
  algorithms: algorithmsOverride,
  authoredSkeleton: skeleton
});

test('authored 3D geometry is preserved instead of replaced by a radial creature recipe', () => {
  const validated = validateAuthoredSweepSkeleton(structure, authored);
  assert.equal(validated.status, 'ready');
  assert.equal(validated.plan.recipeUsed, false);
  const compiled = compile(authored);
  assert.equal(compiled.status, 'ready');
  assert.equal(compiled.qualityPath, 'operator_authored_swept_skeleton');
  assert.equal(compiled.verification, 'not_run');
  assert.equal(compiled.executed, false);
  const op = compiled.operations.find(item => item.op === 'add_sdf_mesh');
  assert.equal(op.args.resolution, 48);
  assert.equal(op.args.maxVertices, 14000);
  const identityReceipt = compiled.operations.find(item => item.op === 'run_isolated_script');
  assert.ok(identityReceipt, 'semantic part metadata must survive the Blender build');
  const bound = JSON.parse(identityReceipt.args.inputs.fusedPartsJson);
  assert.deepEqual(bound.map(item => item.semanticId), ['body', 'limb', 'limb']);
  assert.ok(identityReceipt.args.source.includes('\n'), 'Blender script uses actual line breaks');
  assert.deepEqual(op.args.primitives.map(s => s.points), authored.sweeps.map(s => s.points));
  assert.deepEqual(op.args.primitives.map(s => s.radii), authored.sweeps.map(s => s.radii));
  assert.equal(compiled.operations.some(item => item.op === 'deform_region' || item.op === 'refine_local' || item.op === 'add_camera'), false);
  authored.sweeps[0].points[0][0] = 4;
  assert.equal(op.args.primitives[0].points[0][0], 0, 'plan must not alias mutable input');
  authored.sweeps[0].points[0][0] = 0;
});

test('missing parts, unknown anatomy, and invalid geometric values fail closed', () => {
  const cases = [
    { ...authored, sweeps: authored.sweeps.slice(0, 2) },
    { ...authored, sweeps: [...authored.sweeps, { ...authored.sweeps[1], name: 'unknown', semanticId: 'imaginary' }] },
    { ...authored, sweeps: authored.sweeps.map((s, i) => i ? s : { ...s, radii: [0.1, -0.2, 0.1] }) },
    { ...authored, sweeps: authored.sweeps.map((s, i) => i ? s : { ...s, points: [[0, 0, 0], [Infinity, 0, 0], [1, 1, 1]] }) },
    { ...authored, resolution: 2048 },
    { ...authored, maxVertices: 10000000 },
    { ...authored, sweeps: authored.sweeps.map((s, i) => i ? s : { ...s, radii: [0.2] }) },
    { ...authored, sweeps: authored.sweeps.map((s, i) => i ? s : { ...s, eccentricities: [1, 1] }) }
  ];
  for (const candidate of cases) {
    const compiled = compile(candidate);
    assert.equal(compiled.status, 'not_run', JSON.stringify(candidate).slice(0, 100));
    assert.equal(compiled.operations.length, 0);
    assert.equal(compiled.verification, 'not_run');
  }
});

test('authoring does not silently bypass a method decision or claim independent verification', () => {
  const missingMethod = compile(authored, [{ operation: 'add_primitive', reason: 'STRUCTURAL_PART_FORM' }]);
  assert.equal(missingMethod.status, 'not_run');
  assert.equal(missingMethod.reason, 'AUTHORED_SWEEP_METHOD_NOT_SELECTED');
  assert.equal(missingMethod.operations.length, 0);
  assert.equal(compile(authored).recipeUsed, false);
});


test('explicit geometry participates in native method selection but method memory alone does not force it', () => {
  const requirements = 'A strange creature with a mantle and two curling tentacles, connected to its body.';
  const selected = selectGeometryAlgorithms({
    requirements, blenderAvailable: true,
    blenderOperations: ['add_sdf_mesh', 'add_tube', 'add_primitive'],
    authoredSkeleton: authored
  });
  assert.equal(selected.parts.length > 0, true);
  assert.equal(selected.parts.every(part =>
    part.operation === 'add_sdf_mesh' && part.reason === 'OPERATOR_AUTHORED_SWEPT_METHOD'), true);
  const old = selectGeometryAlgorithms({
    requirements, blenderAvailable: true,
    blenderOperations: ['add_sdf_mesh', 'add_tube', 'add_primitive']
  });
  assert.equal(old.parts.some(part => part.reason === 'OPERATOR_AUTHORED_SWEPT_METHOD'), false);
  const parsed = deriveCreativeGeometryStructure(requirements);
  const matching = {
    sweeps: parsed.parts.flatMap(part => Array.from({ length: part.count ?? 1 }, (_, index) => ({
      kind: 'sweep',
      name: part.role + '_' + index,
      semanticId: part.id ?? part.role,
      points: [[index, 0, 0], [index + 0.1, 0.2, 0.4], [index + 0.3, 0.3, 1]],
      radii: [0.2, 0.3, 0.1]
    })))
  };
  assert.ok(matching.sweeps.length > 0);
  const selectedMethod = selectCreativeConstructionMethod({
    requirements, blenderAvailable: true,
    blenderOperations: ['add_sdf_mesh', 'add_tube', 'add_primitive', 'measure_geometry'],
    authoredSkeleton: matching
  });
  assert.equal(selectedMethod.geometryAlgorithms.parts.every(part =>
    part.reason === 'OPERATOR_AUTHORED_SWEPT_METHOD'), true);
  assert.equal(selectedMethod.composition.executableOperations.status, 'ready',
    JSON.stringify(selectedMethod.composition.executableOperations));
  assert.equal(selectedMethod.composition.executableOperations.verification, 'not_run');
  assert.equal(selectedMethod.composition.executableOperations.recipeUsed, false);
  const rejected = selectCreativeConstructionMethod({
    requirements, blenderAvailable: true,
    blenderOperations: ['add_sdf_mesh', 'add_tube', 'add_primitive'],
    authoredSkeleton: { ...matching, sweeps: matching.sweeps.slice(0, -1) }
  });
  assert.equal(rejected.method, null);
  assert.equal(rejected.status, 'not_run');
  assert.equal(rejected.reason, 'AUTHORED_SWEEP_PART_COVERAGE_INCOMPLETE');
});
