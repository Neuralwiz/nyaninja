import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { decodeRaster, encodePng } from '../src/core/game-asset-raster-tools.mjs';
import {
  assertCompleteGameAssetBinding,
  createSpriteDeliveryPng,
  ensureSpriteDelivery,
  keyedSpriteDrawnRaw,
  spriteDeliveryIdentity
} from '../src/core/game-sprite-delivery.mjs';
import { auditProjectAssetUsage } from '../src/core/project-asset-audit.mjs';
import { createGameAssetSetTool } from '../src/core/game-asset-set.mjs';
import { createGameFinishGuard } from '../src/runner/game-proof-integration.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function magentaSprite() {
  const width = 16, height = 16;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    const subject = x >= 5 && x <= 10 && y >= 4 && y <= 12;
    data[i] = subject ? 196 : 255;
    data[i + 1] = subject ? 140 : 0;
    data[i + 2] = subject ? 48 : 255;
    data[i + 3] = 255;
  }
  return encodePng({ width, height, data });
}

test('partial animation bindings are rejected before generation', () => {
  assert.throws(() => assertCompleteGameAssetBinding({ gameObjectId: 'player-lantern', animationState: 'idle' }), /PROJECT_ASSET_ANIMATION_BINDING_INVALID/);
  assert.equal(assertCompleteGameAssetBinding({ gameObjectId: 'player-lantern' }).gameObjectId, 'player-lantern');
});

test('asset set rejects a partial animation binding before any paid generation', async () => {
  let calls = 0;
  const tool = createGameAssetSetTool({
    async generateAsset() { calls++; return { path: 'public/assets/hero.png', sha256: 'a'.repeat(64), version: 1, size: 10 }; },
    async editAsset() { throw new Error('UNEXPECTED_EDIT'); },
    async getAsset() { return null; }
  });
  await assert.rejects(() => tool.execute({
    artDirection: 'Painterly night harbour, brass and fog, readable silhouettes',
    assets: [
      { assetId: 'hero01', kind: 'character', role: 'hero', binding: { gameObjectId: 'hero', animationState: 'idle' }, pathBase: 'public/assets/hero01', prompt: 'A small brass lantern hero' },
      { assetId: 'prop01', kind: 'prop', role: 'barrel', binding: { gameObjectId: 'barrel' }, pathBase: 'public/assets/prop01', prompt: 'A wooden oil barrel' }
    ]
  }), /PROJECT_ASSET_ANIMATION_BINDING_INVALID/);
  assert.equal(calls, 0);
});

test('keyed sprite delivery writes a transparent trimmed PNG and leaves the source bytes unused as the game path', async () => {
  const source = await magentaSprite();
  const delivered = await createSpriteDeliveryPng(source);
  const image = await decodeRaster(delivered.png);
  let transparent = 0;
  for (let i = 3; i < image.data.length; i += 4) if (image.data[i] < 16) transparent++;
  assert.ok(transparent > 0);
  assert.ok(delivered.width < 16 && delivered.height < 16);
  assert.equal(delivered.inspection.issues.includes('MAGENTA_KEY_BACKGROUND_REMAINS'), false);
});

test('ensureSpriteDelivery stores one immutable cutout bound to the same game object', async () => {
  const bytes = await magentaSprite();
  const digest = hash(bytes);
  const asset = {
    assetId: 'lykta-spelare', kind: 'prop', role: 'player lantern', path: 'public/assets/lykta-spelare.jpg',
    contentType: 'image/jpeg', size: bytes.length, sha256: digest, objectKey: 'obj', binding: { gameObjectId: 'player-lantern' }
  };
  const stored = new Map();
  const projectCoordinator = {
    getProjectAsset: async ({ assetId }) => stored.get(assetId) ?? null,
    putProjectAsset: async input => {
      const sha256 = hash(input.bytes);
      const saved = { ...input, sha256 };
      stored.set(input.assetId, saved);
      return saved;
    }
  };
  const bucket = {
    get: async () => ({ size: bytes.length, customMetadata: { sha256: digest, projectId: 'project-1' }, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) })
  };
  const first = await ensureSpriteDelivery({ projectCoordinator, bucket, projectId: 'project-1', asset });
  const second = await ensureSpriteDelivery({ projectCoordinator, bucket, projectId: 'project-1', asset });
  assert.equal(first.status, 'created');
  assert.equal(second.status, 'reused');
  assert.equal(first.path, 'public/assets/lykta-spelare.cutout.png');
  assert.equal(stored.get('lykta-spelare.cutout').binding.gameObjectId, 'player-lantern');
  assert.equal(spriteDeliveryIdentity(asset).path, first.path);
});

test('asset audit fails a raw keyed JPEG draw and accepts the transparent delivery path', () => {
  const keyed = {
    assetId: 'lykta-spelare', path: 'public/assets/lykta-spelare.jpg', kind: 'prop', contentType: 'image/jpeg',
    sha256: 'a'.repeat(64), binding: { gameObjectId: 'player-lantern' }
  };
  const delivery = {
    assetId: 'lykta-spelare.cutout', path: 'public/assets/lykta-spelare.cutout.png', kind: 'prop', contentType: 'image/png',
    sha256: 'b'.repeat(64), binding: { gameObjectId: 'player-lantern' }
  };
  const raw = auditProjectAssetUsage({
    assets: [keyed, delivery],
    workspaceFiles: [{ path: 'index.html', content: "const player = { id: 'player-lantern' }; playerImg.src = 'public/assets/lykta-spelare.jpg';" }],
    artifactFiles: [{ path: 'dist/assets/lykta-spelare.jpg' }, { path: 'dist/assets/lykta-spelare.cutout.png' }],
    browserEvidence: { status: 'inspected', assetResources: ['https://preview.example/assets/lykta-spelare.jpg'] }
  });
  assert.equal(raw.status, 'failed');
  assert.equal(raw.items.find(item => item.assetId === 'lykta-spelare').status, 'keyed_sprite_drawn_raw');
  assert.equal(keyedSpriteDrawnRaw({
    asset: keyed, assets: [keyed, delivery],
    workspaceFiles: [{ path: 'index.html', content: "const player = { id: 'player-lantern' }; img.src = 'assets/lykta-spelare.cutout.png';" }]
  }), false);

  const delivered = auditProjectAssetUsage({
    assets: [keyed, delivery],
    workspaceFiles: [{ path: 'index.html', content: "const player = { id: 'player-lantern' }; img.src = 'assets/lykta-spelare.cutout.png';" }],
    artifactFiles: [{ path: 'dist/assets/lykta-spelare.cutout.png' }],
    browserEvidence: { status: 'inspected', assetResources: ['https://preview.example/assets/lykta-spelare.cutout.png'] }
  });
  assert.equal(delivered.items.find(item => item.assetId === 'lykta-spelare').status, 'unused');
  assert.equal(delivered.items.find(item => item.assetId === 'lykta-spelare.cutout').status, 'verified');
});

test('finish guard refuses to stop a game whose asset audit failed', () => {
  const guard = createGameFinishGuard({ goal: 'Bygg ett spel med en spelare som rör sig', buildsRemaining: () => 2 });
  const nudge = guard([
    { kind: 'tool', status: 'ok', name: 'workspace_write_file', output: { path: 'index.html' } },
    { kind: 'tool', status: 'ok', name: 'project_build', output: {
      schema: 'nyaninja/project-build-result/v1',
      status: 'commands_passed',
      artifactManifest: { artifactDigest: 'c'.repeat(64) },
      assetAudit: { status: 'failed', items: [{ assetId: 'lykta-spelare', status: 'keyed_sprite_drawn_raw' }] }
    } }
  ]);
  assert.equal(nudge.reason, 'GAME_ASSET_DELIVERY_FAILED');
  assert.match(nudge.message, /cutout|NyaKit|delivery PNG|transparent/i);
});

test('finish guard reports animation and browser-load asset faults from the existing audit', () => {
  const guard = createGameFinishGuard({ goal: 'Bygg ett spel med en spelare som rör sig', buildsRemaining: () => 2 });
  const nudge = guard([
    { kind: 'tool', status: 'ok', name: 'workspace_write_file', output: { path: 'index.html' } },
    { kind: 'tool', status: 'ok', name: 'project_build', output: {
      schema: 'nyaninja/project-build-result/v1',
      status: 'commands_passed',
      artifactManifest: { artifactDigest: 'c'.repeat(64) },
      assetAudit: { status: 'failed', items: [{ assetId: 'hero-walk', status: 'invalid_animation_binding' }] }
    } }
  ]);
  assert.equal(nudge.reason, 'GAME_ASSET_DELIVERY_FAILED');
  assert.match(nudge.message, /invalid_animation_binding/);
});
