import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { decodeRaster, encodePng } from '../src/core/game-asset-raster-tools.mjs';
import { createGameAssetInspectionTool, diagnoseGameAssetVisual, inspectGameAssetPixels } from '../src/core/game-asset-inspection.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
async function keyedSprite() {
  const width = 16, height = 16, data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    const inside = x >= 5 && x <= 10 && y >= 3 && y <= 13;
    data[i] = inside ? 30 : 255;
    data[i + 1] = inside ? 90 : 0;
    data[i + 2] = inside ? 210 : 255;
    data[i + 3] = inside && x === 5 && y === 3 ? 128 : 255;
  }
  return encodePng({ width, height, data });
}
async function transparentSprite() {
  const width = 8, height = 8, data = new Uint8ClampedArray(width * height * 4);
  for (let y = 2; y < 6; y++) for (let x = 2; x < 6; x++) {
    const i = (y * width + x) * 4;
    data[i] = 245; data[i + 1] = 245; data[i + 2] = 240; data[i + 3] = 255;
  }
  return encodePng({ width, height, data });
}
async function transparentMagentaSprite() {
  const width = 8, height = 8, data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = 255; data[i * 4 + 1] = 0; data[i * 4 + 2] = 255; data[i * 4 + 3] = 0;
  }
  for (let y = 2; y < 6; y++) for (let x = 2; x < 6; x++) {
    const i = (y * width + x) * 4;
    data[i] = 245; data[i + 1] = 245; data[i + 2] = 240; data[i + 3] = 255;
  }
  return encodePng({ width, height, data });
}
function setup(bytes, contentType = 'image/png') {
  const sha256 = hash(bytes);
  const asset = {
    assetId: 'hero-main', sha256, path: 'public/assets/hero/main.png',
    kind: 'character', role: 'Main hero', binding: { gameObjectId: 'hero' },
    scope: 'game', contentType, size: bytes.byteLength, objectKey: 'objects/hero'
  };
  let reads = 0;
  let writes = 0;
  const tool = createGameAssetInspectionTool({
    projectId: 'project-1',
    projectCoordinator: {
      getProjectAsset: async ({ assetId }) => assetId === asset.assetId ? asset : null,
      putProjectAsset: async () => { writes++; }
    },
    bucket: {
      get: async key => {
        reads++;
        assert.equal(key, asset.objectKey);
        return {
          size: bytes.byteLength,
          customMetadata: { sha256, projectId: 'project-1' },
          arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
        };
      }
    }
  });
  return { tool, asset, get reads() { return reads; }, get writes() { return writes; } };
}

test('pixel inspection detects a magenta matte despite sparse edge alpha', async () => {
  const result = inspectGameAssetPixels(await decodeRaster(await keyedSprite()));
  assert.equal(result.alpha.present, true);
  assert.equal(result.alpha.transparentRatio, 0);
  assert.ok(result.alpha.partialRatio > 0);
  assert.ok(result.background.magentaBorderRatio > 0.95);
  assert.ok(result.background.magentaPixelRatio > 0.5);
  assert.ok(result.issues.includes('MAGENTA_KEY_BACKGROUND_REMAINS'));
  assert.deepEqual(result.visibleBounds, { x: 5, y: 3, width: 6, height: 11 });
  assert.equal(result.boundsMethod, 'border-colour-distance-heuristic');
  assert.equal(result.diagnosis.cause, 'matte');
  assert.equal(result.diagnosis.cheapestAction, 'game_asset_process:cutout');
  assert.equal(result.diagnosis.paidGeneration, false);
});

test('pixel inspection uses alpha bounds for already transparent artwork', async () => {
  const result = inspectGameAssetPixels(await decodeRaster(await transparentSprite()));
  assert.equal(result.alpha.present, true);
  assert.equal(result.alpha.transparentRatio, 0.75);
  assert.deepEqual(result.visibleBounds, { x: 2, y: 2, width: 4, height: 4 });
  assert.equal(result.issues.includes('MAGENTA_KEY_BACKGROUND_REMAINS'), false);
  assert.equal(result.readability.edgeContrastScore, null);
  assert.equal(result.readability.edgeContrastStatus, 'not_run');
  assert.equal(result.issues.includes('EDGE_CONTRAST_LOW'), false);
  assert.equal(result.readability.boundingBoxUtilization, 0.25);
  assert.equal(result.diagnosis.paidGeneration, false);
  assert.equal(result.diagnosis.cheapestAction, 'check_runtime_scale_camera_contrast_or_binding');
});

test('pixel inspection does not mistake transparent magenta RGB for a visible matte', async () => {
  const result = inspectGameAssetPixels(await decodeRaster(await transparentMagentaSprite()));
  assert.equal(result.alpha.transparentRatio, 0.75);
  assert.equal(result.background.magentaPixelRatio, 0.75);
  assert.equal(result.background.magentaBorderRatio, 0);
  assert.equal(result.issues.includes('MAGENTA_KEY_BACKGROUND_REMAINS'), false);
  assert.deepEqual(result.visibleBounds, { x: 2, y: 2, width: 4, height: 4 });
});

test('asset inspection verifies exact R2 bytes and performs no writes or provider calls', async () => {
  const bytes = await keyedSprite();
  const setupResult = setup(bytes);
  assert.equal(setupResult.tool.name, 'game_asset_inspect');
  const result = await setupResult.tool.execute({
    assets: [{ assetId: setupResult.asset.assetId, expectedSha256: setupResult.asset.sha256 }]
  });
  assert.equal(result.status, 'inspected');
  assert.equal(result.inspected, 1);
  assert.equal(result.assets[0].issues.includes('MAGENTA_KEY_BACKGROUND_REMAINS'), true);
  assert.equal(result.assets[0].diagnosis.paidGeneration, false);
  assert.equal(setupResult.reads, 1);
  assert.equal(setupResult.writes, 0);
});

test('visual diagnosis prefers raster repair over paid regeneration', () => {
  const diagnosis = diagnoseGameAssetVisual({ issues: ['CHROMA_KEY_BLEED'], alphaBased: true });
  assert.equal(diagnosis.cause, 'chroma_bleed');
  assert.equal(diagnosis.cheapestAction, 'game_asset_process:cutout');
  assert.equal(diagnosis.paidGeneration, false);
  assert.equal(diagnosis.runtimeScale, 'not_run');
});

test('pixel inspection flags chroma bleed and measures contrast only against a declared background', async () => {
  const width = 8, height = 8;
  const bleed = new Uint8ClampedArray(width * height * 4);
  const dull = new Uint8ClampedArray(width * height * 4);
  for (let y = 2; y < 6; y++) for (let x = 2; x < 6; x++) {
    const i = (y * width + x) * 4;
    const edge = x === 2 || y === 2 || x === 5 || y === 5;
    bleed[i] = edge ? 255 : 40; bleed[i + 1] = edge ? 0 : 180; bleed[i + 2] = edge ? 255 : 50;
    bleed[i + 3] = edge ? 180 : 255;
    dull[i] = 36; dull[i + 1] = 36; dull[i + 2] = 36; dull[i + 3] = 255;
  }
  const bleedResult = inspectGameAssetPixels({ width, height, data: bleed });
  assert.ok(bleedResult.issues.includes('CHROMA_KEY_BLEED'));
  assert.equal(bleedResult.diagnosis.cause, 'chroma_bleed');
  assert.equal(bleedResult.diagnosis.paidGeneration, false);
  const dullResult = inspectGameAssetPixels({ width, height, data: dull });
  assert.equal(dullResult.readability.edgeContrastScore, null);
  assert.equal(dullResult.issues.includes('EDGE_CONTRAST_LOW'), false);
  assert.equal(dullResult.diagnosis.cause, 'pixels_clean');
  const darkBackground = inspectGameAssetPixels({ width, height, data: dull }, { backgroundRgb: [0, 0, 0] });
  const brightBackground = inspectGameAssetPixels({ width, height, data: dull }, { backgroundRgb: [255, 255, 255] });
  assert.equal(darkBackground.readability.edgeContrastStatus, 'measured_against_supplied_background');
  assert.ok(darkBackground.issues.includes('EDGE_CONTRAST_LOW'));
  assert.equal(darkBackground.diagnosis.cause, 'asset_contrast');
  assert.equal(darkBackground.diagnosis.cheapestAction, 'game_asset_process:outline');
  assert.equal(darkBackground.diagnosis.paidGeneration, false);
  assert.equal(brightBackground.issues.includes('EDGE_CONTRAST_LOW'), false);
  assert.ok(brightBackground.readability.edgeContrastScore > darkBackground.readability.edgeContrastScore);
});

test('fully transparent RGB cannot alter a sprite contrast assessment', () => {
  const width = 8, height = 8;
  const black = new Uint8ClampedArray(width * height * 4);
  const white = new Uint8ClampedArray(width * height * 4);
  for (let y = 2; y < 6; y++) for (let x = 2; x < 6; x++) {
    const i = (y * width + x) * 4;
    for (const data of [black, white]) {
      data[i] = 50; data[i + 1] = 50; data[i + 2] = 50; data[i + 3] = 255;
    }
  }
  for (let i = 0; i < white.length; i += 4) {
    if (white[i + 3] === 0) white[i] = white[i + 1] = white[i + 2] = 255;
  }
  const opts = { backgroundRgb: [0, 0, 0] };
  const blackResult = inspectGameAssetPixels({ width, height, data: black }, opts);
  const whiteResult = inspectGameAssetPixels({ width, height, data: white }, opts);
  assert.equal(blackResult.readability.edgeContrastScore, whiteResult.readability.edgeContrastScore);
  assert.equal(blackResult.issues.includes('EDGE_CONTRAST_LOW'), whiteResult.issues.includes('EDGE_CONTRAST_LOW'));
  assert.throws(() => inspectGameAssetPixels({ width, height, data: black }, { backgroundRgb: [0, 20, 999] }), /GAME_ASSET_BACKGROUND_RGB_INVALID/);
});

test('asset inspection refuses stale hashes before reading binary content', async () => {
  const setupResult = setup(await keyedSprite());
  await assert.rejects(() => setupResult.tool.execute({
    assets: [{ assetId: setupResult.asset.assetId, expectedSha256: '0'.repeat(64) }]
  }), /GAME_ASSET_INSPECT_CAS_CONFLICT/);
  assert.equal(setupResult.reads, 0);
});

test('asset inspection reports unsupported formats without trying to decode them', async () => {
  const setupResult = setup(new Uint8Array([1, 2, 3, 4]), 'image/webp');
  const result = await setupResult.tool.execute({
    assets: [{ assetId: setupResult.asset.assetId, expectedSha256: setupResult.asset.sha256 }]
  });
  assert.equal(result.status, 'unsupported');
  assert.equal(result.assets[0].reason, 'GAME_ASSET_INSPECT_FORMAT_UNSUPPORTED');
  assert.equal(result.assets[0].integrity, 'r2_sha256_verified');
  assert.equal(setupResult.reads, 1);
});
