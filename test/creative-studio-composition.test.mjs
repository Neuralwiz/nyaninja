import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCreativeStudioComposition } from '../src/core/creative-studio-composition.mjs';

const projectId = 'c'.repeat(32);
const composition = () => ({
  name: 'Ashen portal', width: 960, height: 600, duration: 2400, loop: true,
  layers: [{
    id: 'layer-one', type: 'image', name: 'Portal', x: 480, y: 300, size: 1,
    color: '#d98b52', text: '', rotation: 0, opacity: 1, animation: 'float',
    assetId: 'portal-art', url: '/v1/projects/' + projectId + '/asset-packs/pack-a/portal.webp', role: 'environment'
  }],
  libraryAssets: [{
    assetId: 'portal-art', url: '/v1/projects/' + projectId + '/asset-packs/pack-a/portal.webp', role: 'environment'
  }]
});

test('Creative Studio composition normalizes into a bounded versioned project document', () => {
  const result = normalizeCreativeStudioComposition(composition(), projectId);
  assert.equal(result.document.schema, 'nyaninja/creative-studio-composition/v1');
  assert.equal(result.document.layers.length, 1);
  assert.equal(JSON.parse(result.content).name, 'Ashen portal');
  assert.ok(new TextEncoder().encode(result.content).byteLength <= 48 * 1024);
});

test('Creative Studio composition rejects cross-project and encoded traversal asset URLs', () => {
  const input = composition();
  input.layers[0].url = '/v1/projects/' + 'd'.repeat(32) + '/asset-packs/pack-a/portal.webp';
  assert.throws(() => normalizeCreativeStudioComposition(input, projectId), /CREATIVE_STUDIO_IMAGE_LAYER_INVALID/);
  for (const suffix of ['pack-a/..%2fsecret', 'pack-a/%2e%2e/secret', 'pack-a/portal.webp?x=1', 'pack-a//portal.webp', 'pack-a/../secret']) {
    const traversal = composition();
    traversal.libraryAssets[0].url = '/v1/projects/' + projectId + '/asset-packs/' + suffix;
    assert.throws(() => normalizeCreativeStudioComposition(traversal, projectId), /CREATIVE_STUDIO_LIBRARY_ASSET_INVALID/);
  }
});

test('Creative Studio composition rejects invalid geometry, layer count and external artwork', () => {
  const geometry = composition(); geometry.layers[0].x = 99999;
  assert.throws(() => normalizeCreativeStudioComposition(geometry, projectId), /CREATIVE_STUDIO_LAYER_INVALID/);
  const external = composition(); external.layers[0].url = 'https://example.com/image.png';
  assert.throws(() => normalizeCreativeStudioComposition(external, projectId), /CREATIVE_STUDIO_IMAGE_LAYER_INVALID/);
  const tooMany = composition(); tooMany.layers = Array.from({ length: 41 }, (_, i) => ({ ...tooMany.layers[0], id: 'layer-' + i }));
  assert.throws(() => normalizeCreativeStudioComposition(tooMany, projectId), /CREATIVE_STUDIO_DOCUMENT_LIMIT_INVALID/);
});

test('Creative Studio composition rejects duplicate IDs and image references that drift from the library', () => {
  const duplicateLayer = composition();
  duplicateLayer.layers.push({ ...duplicateLayer.layers[0] });
  assert.throws(() => normalizeCreativeStudioComposition(duplicateLayer, projectId), /CREATIVE_STUDIO_LAYER_INVALID/);
  const duplicateAsset = composition();
  duplicateAsset.libraryAssets.push({ ...duplicateAsset.libraryAssets[0] });
  assert.throws(() => normalizeCreativeStudioComposition(duplicateAsset, projectId), /CREATIVE_STUDIO_LIBRARY_ASSET_INVALID/);
  const dangling = composition();
  dangling.layers[0].url = '/v1/projects/' + projectId + '/asset-packs/pack-b/other.webp';
  assert.throws(() => normalizeCreativeStudioComposition(dangling, projectId), /CREATIVE_STUDIO_IMAGE_REFERENCE_INVALID/);
});
