import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compileConstructionOperations,
  compilePrimitiveConstructionOperations,
  deriveCreativeGeometryStructure
} from '../src/core/creative-geometry-structure.mjs';
import { compareVisualCandidates, measureRenderedView } from '../src/core/creative-visual-observation.mjs';
import { encodePng } from '../src/core/game-asset-raster-tools.mjs';

const BRIEF = 'Build an original keelspore organism: a swollen keel, three tapering limbs, a translucent canopy above the keel, wet hide, and connected surfaces.';

test('organic briefs compile fused surfaces, branching curves and PBR instead of cubes', () => {
  const structure = deriveCreativeGeometryStructure(BRIEF);
  assert.equal(structure.recipeUsed, false);
  assert.equal(structure.parts.some(part => part.organic), true);
  const primitive = compilePrimitiveConstructionOperations({ requirements: BRIEF, structure });
  const structured = compileConstructionOperations({ requirements: BRIEF, structure });
  const operations = structured.batches.flat();
  const skeleton = operations.find(item => item.op === 'build_skeleton');
  assert.ok(skeleton, 'explicitly described tapering limbs must produce geometry');
  assert.equal(skeleton.args.segments.some(segment => segment.role === 'branch'), true);
  assert.equal(skeleton.args.segments.some(segment => segment.role === 'support_limb'), false);
  assert.equal(structured.reason, undefined);

  assert.equal(primitive.operations.some(item => item.op === 'add_primitive' && item.args.kind === 'cube'), true);
  assert.equal(operations.some(item => item.op === 'add_primitive' && item.args.kind === 'cube'), false);
  assert.equal(operations.some(item => item.op === 'build_skeleton' && Array.isArray(item.args.segments)), true);
  assert.equal(operations.some(item => item.op === 'apply_surface_material'), true);
  assert.equal(operations.some(item => item.op === 'solve_ground_contact'), true);
  assert.equal(structured.qualityPath, 'skeleton_manifold');
  assert.equal(structured.recipeUsed, false);
  assert.equal(structured.batches.every(batch => batch.length <= 60), true);
  assert.equal(operations.filter(item => item.op === 'reset_scene').length, 1);
  assert.equal(structured.batches.slice(0, -1).flat().some(item => item.op === 'export_glb'), false);
  assert.equal(structured.batches.at(-1).some(item => item.op === 'export_glb'), true);
});

test('explicit wheel selections stay primitives and over-budget plans are batched', () => {
  const wheels = compileConstructionOperations({
    requirements: 'Build a robot with four wheels.',
    algorithms: [{ part: 'wheel', operation: 'add_primitive' }]
  });
  assert.equal(wheels.operations.filter(item => item.op === 'add_primitive').length >= 4, true);
  assert.equal(wheels.operations.some(item => item.op === 'add_curve'), false);
  const many = compileConstructionOperations({ requirements: 'Build an organic creature with twelve limbs.' });
  assert.equal(many.status === 'needs_batches' || many.operations.length <= 64, true);
  if (many.status === 'needs_batches') {
    assert.equal(many.operations.length, 0);
    assert.equal(many.batches.flat().some(item => item.op === 'measure_geometry'), true);
    assert.equal(many.batches.every(batch => batch.length <= 64), true);
  }
});

test('visual measurement reports silhouette complexity separately from GLB validity', async () => {
  const width = 16, height = 16;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 10; data[i + 1] = 12; data[i + 2] = 16; data[i + 3] = 255;
  }
  for (let y = 4; y < 12; y++) {
    for (let x = 4; x < 12; x++) {
      const i = (y * width + x) * 4;
      data[i] = 180; data[i + 1] = 160; data[i + 2] = 90;
    }
  }
  const png = await encodePng({ width, height, data });
  const measured = await measureRenderedView({ bytes: png, view: 'front' });
  assert.equal(measured.status, 'measured');
  assert.equal(typeof measured.silhouetteComplexity, 'number');
  assert.equal(typeof measured.facetScore, 'number');
  assert.equal(measured.visualQuality, 'not_run');
});

test('a smaller framing of the same square is not treated as visual improvement', async () => {
  const paint = size => {
    const width = 128, height = 128;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < data.length; i += 4) {
      data[i] = 10; data[i + 1] = 12; data[i + 2] = 16; data[i + 3] = 255;
    }
    const origin = Math.floor((128 - size) / 2);
    for (let y = origin; y < origin + size; y++) {
      for (let x = origin; x < origin + size; x++) {
        const i = (y * width + x) * 4;
        data[i] = 180; data[i + 1] = 160; data[i + 2] = 90;
      }
    }
    return encodePng({ width, height, data });
  };
  const large = await measureRenderedView({ bytes: await paint(64), view: 'front' });
  const small = await measureRenderedView({ bytes: await paint(32), view: 'front' });
  const comparison = compareVisualCandidates({
    baseline: { status: 'measured', views: [large], defects: [] },
    candidate: { status: 'measured', views: [small], defects: [] }
  });
  assert.equal(comparison.improved, false);
});

test('discovered composition stays planning metadata and does not execute Blender', async () => {
  const { createApplicationBridgeTools } = await import('../src/core/application-bridge-tools.mjs');
  const requests = [];
  const localBlender = {
    async run(request) {
      requests.push(request);
      return { status: 'failed', reason: 'INJECTED_BATCH_FAILURE' };
    }
  };
  const batchedBrief = 'Build ten hanging lanterns suspended from chains.';
  const compiled = compileConstructionOperations({ requirements: batchedBrief });
  assert.equal(compiled.batches.length > 1, true);
  const invoke = createApplicationBridgeTools({ missionRequirements: batchedBrief, localBlender })
    .find(tool => tool.name === 'application_invoke');
  const result = await invoke.execute({ applicationId: 'blender', useDiscoveredComposition: true });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'BLENDER_PLANNING_COMPOSITION_ONLY');
  assert.equal(result.planning.planningOnly, true);
  assert.equal(result.planning.geometryOverride, false);
  assert.equal(requests.length, 0);
  assert.equal(compiled.batches.length > 1, true);
});
