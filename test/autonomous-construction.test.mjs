import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { BLENDER_BRIDGE_OPS } from '../src/core/blender-operations.mjs';
import { BLENDER_GEOM_LIB_SCRIPT } from '../src/core/blender-geom-lib-source.mjs';
import { deriveCreativeGeometryStructure, compileConstructionOperations } from '../src/core/creative-geometry-structure.mjs';
import { selectCreativeConstructionMethod } from '../src/core/creative-construction-method.mjs';
import { deriveStructuralRequirements } from '../src/core/creative-identity.mjs';
import { verifyStructuralRequirements } from '../src/core/creative-structural-verification.mjs';

const TREE = 'Bygg ett originaldesignat gående träd med fyra sammanhängande rotben, tre lyktor upphängda i kedjor, naturlig förgrening, avancerat barkmaterial och en tydlig fantasysilhuett. Skapa och rendera modellen och verifiera att alla geometriska krav uppfylls.';
const GANTRY = 'Build an original articulated multi-legged mechanical gantry: a steel deck, four support legs that must reach the ground, two hanging payloads suspended on chains under the arch, the payloads must not intersect the arch, and all parts must stay connected. Render and verify.';
const GOTHIC = 'Bygg en 3D-modell av ett gotiskt fyrbent stensvalv med två hängande rökelsekar i tunna smideskedjor under valvet och ett glödande runaltare centrerat i mitten på marken. Alla fyra stenspelare ska stå stadigt på marken och smälta ihop i ett sammanhängande gotiskt valv. Rökelsekaren och kedjorna ska hänga fritt utan att skära in i stensvalvet eller altaret, och runaltaret ska stå tydligt centrerat under valvet. Skapa modellen, rendera tydliga bilder av resultatet och verifiera att alla geometriska krav uppfylls.';

test('geom library source matches the Worker embed', async () => {
  assert.equal(BLENDER_GEOM_LIB_SCRIPT, await readFile(new URL('../src/core/blender_geom_lib.py', import.meta.url), 'utf8'));
});

test('domain-agnostic operators are discoverable and the compiler stays recipe-free', () => {
  for (const op of ['build_skeleton', 'add_tube', 'add_loft', 'add_chain', 'add_suspended_payload', 'unify_manifold', 'solve_ground_contact', 'apply_surface_material', 'verify_structure']) {
    assert.equal(BLENDER_BRIDGE_OPS.includes(op), true, op);
  }
  for (const brief of [TREE, GANTRY, GOTHIC]) {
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
  const gothic = deriveCreativeGeometryStructure(GOTHIC);
  assert.equal(gothic.recipeUsed, false);
  assert.equal(gothic.parts.some(part => part.role === 'stenspelare' && part.count === 4), true);
  assert.equal(gothic.relations.some(item => item.kind === 'ground_contact'), true);
  assert.equal(gothic.relations.some(item => item.kind === 'suspended'), true);
  assert.equal(gothic.acceptance.nonPenetration, true);
});

test('support remains a structural noun and fused counts need surviving geometry', () => {
  const supports = deriveStructuralRequirements('Build a platform with four supports.');
  assert.equal(supports.parts.some(part => part.name === 'support' && part.count === 4), true);
  const legs = deriveStructuralRequirements(GANTRY);
  assert.equal(legs.parts.some(part => part.name === 'leg' && part.count === 4), true);
  const metadataOnly = verifyStructuralRequirements({
    requirements: 'Build a body with four legs.',
    observation: {
      objects: [{
        name: 'Body',
        type: 'MESH',
        vertices: 8,
        fusedParts: [
          { name: 'legA', semanticId: 'leg' },
          { name: 'legB', semanticId: 'leg' },
          { name: 'legC', semanticId: 'leg' },
          { name: 'legD', semanticId: 'leg' }
        ]
      }]
    }
  });
  const binding = metadataOnly.bindings.find(item => item.part === 'leg');
  assert.equal(binding?.satisfied, false);
  assert.equal(binding?.observed, 0);
});
