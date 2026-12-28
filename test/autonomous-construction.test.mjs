import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { BLENDER_BRIDGE_OPS } from '../src/core/blender-operations.mjs';
import { BLENDER_GEOM_LIB_SCRIPT } from '../src/core/blender-geom-lib-source.mjs';
import { deriveCreativeGeometryStructure, compileConstructionOperations } from '../src/core/creative-geometry-structure.mjs';
import { selectCreativeConstructionMethod } from '../src/core/creative-construction-method.mjs';

const TREE = 'Bygg ett originaldesignat gående träd med fyra sammanhängande rotben, tre lyktor upphängda i kedjor, naturlig förgrening, avancerat barkmaterial och en tydlig fantasysilhuett. Skapa och rendera modellen och verifiera att alla geometriska krav uppfylls.';
const GANTRY = 'Build an original articulated multi-legged mechanical gantry: a steel deck, four support legs that must reach the ground, two hanging payloads suspended on chains under the arch, the payloads must not intersect the arch, and all parts must stay connected. Render and verify.';

test('geom library source matches the Worker embed', async () => {
  assert.equal(BLENDER_GEOM_LIB_SCRIPT, await readFile(new URL('../src/core/blender_geom_lib.py', import.meta.url), 'utf8'));
});

test('domain-agnostic operators are discoverable and the compiler stays recipe-free', () => {
  for (const op of ['build_skeleton', 'add_tube', 'add_chain', 'add_suspended_payload', 'unify_manifold', 'solve_ground_contact', 'apply_surface_material', 'verify_structure']) {
    assert.equal(BLENDER_BRIDGE_OPS.includes(op), true, op);
  }
  for (const brief of [TREE, GANTRY]) {
    const structure = deriveCreativeGeometryStructure(brief);
    const method = selectCreativeConstructionMethod({ requirements: brief, blenderAvailable: true });
    const compiled = compileConstructionOperations({ requirements: brief, algorithms: method.geometryAlgorithms?.parts ?? [] });
    assert.equal(structure.recipeUsed, false);
    assert.equal(compiled.recipeUsed, false);
    assert.equal(compiled.batches.flat().some(item => item.op === 'build_skeleton'), true);
    assert.equal(compiled.batches.flat().some(item => item.op === 'build_skeleton' && /tree.?generator|gantry.?recipe/i.test(JSON.stringify(item))), false);
    assert.equal(structure.parts.some(part => part.role === 'originaldesignat' || part.role === 'sammanhängande' || part.role === 'that'), false);
  }
  const tree = deriveCreativeGeometryStructure(TREE);
  assert.equal(tree.parts.some(part => (part.role === 'rotben' || part.aliases?.includes('rotben')) && part.count === 4), true);
  assert.equal(tree.parts.some(part => part.role === 'lykt' && part.count === 3), true);
  assert.equal(tree.relations.some(item => item.kind === 'ground_contact' && item.subject === 'rotben'), true);
  assert.equal(tree.relations.some(item => item.kind === 'suspended'), true);
  const gantry = deriveCreativeGeometryStructure(GANTRY);
  assert.equal(gantry.parts.some(part => part.role === 'leg' && part.count === 4), true);
  assert.equal(gantry.relations.some(item => item.kind === 'ground_contact'), true);
});
