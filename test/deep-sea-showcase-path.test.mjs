import test from 'node:test';
import assert from 'node:assert/strict';
import { compileConstructionOperations, deriveCreativeGeometryStructure } from '../src/core/creative-geometry-structure.mjs';

const BRIEF = 'A mysterious deep-sea creature: a spiral-twisted ribbed shell, a soft mantle, and six long tapering tentacles that curl in different directions. Asymmetric and alive. All parts must stay connected.';

test('showcase brief compiles named shell, mantle and curling tentacles through the general path', () => {
  const structure = deriveCreativeGeometryStructure(BRIEF);
  assert.deepEqual(structure.parts.map(part => part.role + ':' + part.count), ['shell:1', 'mantle:1', 'tentacle:6']);
  assert.equal(structure.acceptance.connected, true);
  const compiled = compileConstructionOperations({
    requirements: BRIEF,
    structure,
    algorithms: structure.parts.map(part => ({
      part: part.role,
      count: part.count,
      operation: 'add_sdf_mesh',
      reason: 'VERIFIED_SWEPT_SKELETON_METHOD'
    }))
  });
  assert.equal(compiled.status, 'ready', compiled.reason);
  const primitives = compiled.operations.find(item => item.op === 'add_sdf_mesh').args.primitives;
  const sweeps = primitives.filter(item => item.kind === 'sweep');
  assert.deepEqual(sweeps.map(item => item.name), ['mantle', 'shell', 'tentacleA', 'tentacleB', 'tentacleC', 'tentacleD', 'tentacleE', 'tentacleF']);
  const mantle = sweeps.find(item => item.name === 'mantle');
  const shell = sweeps.find(item => item.name === 'shell');
  assert.equal(shell.ribs, 5);
  assert.equal(shell.points.length, 6);
  assert.equal(shell.twists.at(-1) > 2, true);
  assert.equal(shell.points[0][2] < mantle.points.at(-1)[2], true);
  assert.equal(shell.radii[0] >= 0.1, true);
  assert.equal(sweeps.filter(item => item.name.startsWith('tentacle')).every(item => item.points.length >= 6), true);
  assert.equal(primitives.length <= 16, true);
});
