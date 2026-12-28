import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compileConstructionOperations,
  compilePrimitiveConstructionOperations,
  deriveCreativeGeometryStructure
} from '../src/core/creative-geometry-structure.mjs';
import { measureRenderedView } from '../src/core/creative-visual-observation.mjs';
import { encodePng } from '../src/core/game-asset-raster-tools.mjs';

const BRIEF = 'Build an original keelspore organism: a swollen keel, three tapering limbs, a translucent canopy above the keel, wet hide, and connected surfaces.';

test('organic briefs compile fused surfaces, branching curves and PBR instead of cubes', () => {
  const structure = deriveCreativeGeometryStructure(BRIEF);
  assert.equal(structure.recipeUsed, false);
  assert.equal(structure.parts.some(part => part.organic), true);
  const primitive = compilePrimitiveConstructionOperations({ requirements: BRIEF, structure });
  const structured = compileConstructionOperations({ requirements: BRIEF, structure });
  assert.equal(primitive.operations.some(item => item.op === 'add_primitive' && item.args.kind === 'cube'), true);
  assert.equal(structured.operations.some(item => item.op === 'add_primitive' && item.args.kind === 'cube'), false);
  assert.equal(structured.operations.some(item => item.op === 'add_metaball' && Array.isArray(item.args.elements)), true);
  assert.equal(structured.operations.some(item => item.op === 'add_curve' && Array.isArray(item.args.points)), true);
  assert.equal(structured.operations.some(item => item.op === 'remesh'), true);
  assert.equal(structured.operations.some(item => item.op === 'subdivision_surface'), true);
  assert.equal(structured.operations.some(item => item.op === 'add_material' && item.args.subsurface > 0), true);
  assert.equal(structured.recipeUsed, false);
  assert.equal(structured.operations.length <= 64, true);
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
