import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { encodePng, decodeRaster } from '../src/core/game-asset-raster-tools.mjs';
import { finishPackImage, buildAssetPack, zipStore, crc32, borderVariance } from '../src/core/asset-pack.mjs';
import { createAssetPackTool, serveAssetPackFile } from '../src/runner/asset-pack-integration.mjs';
import { gameProductionGuidance } from '../src/core/game-production-guidance.mjs';

// A symbol: a filled disc off-centre on a flat grey backdrop (what Grok Imagine returns for an isolated subject).
async function symbolPng({ w = 300, h = 240, cx = 110, cy = 130, r = 70, bg = [128, 128, 128], fg = [220, 60, 40] } = {}) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4, inside = (x - cx) ** 2 + (y - cy) ** 2 < r * r; const c = inside ? fg : bg; data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255; }
  return encodePng({ width: w, height: h, data });
}
function unzipNames(zip) {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = zip.length - 22; assert.equal(v.getUint32(end, true), 0x06054b50);
  const count = v.getUint16(end + 10, true); let p = v.getUint32(end + 16, true); const out = [];
  for (let k = 0; k < count; k++) {
    assert.equal(v.getUint32(p, true), 0x02014b50);
    const crc = v.getUint32(p + 16, true), size = v.getUint32(p + 20, true), nameLen = v.getUint16(p + 28, true), local = v.getUint32(p + 42, true);
    const name = new TextDecoder().decode(zip.subarray(p + 46, p + 46 + nameLen));
    const lnameLen = v.getUint16(local + 26, true), data = zip.subarray(local + 30 + lnameLen, local + 30 + lnameLen + size);
    assert.equal(crc32(data), crc, 'CRC of ' + name);
    out.push(name); p += 46 + nameLen;
  }
  return out;
}

test('a symbol on a flat backdrop comes out cut out, trimmed, centred and square', async () => {
  const bytes = await symbolPng();
  assert.ok(borderVariance(await decodeRaster(bytes)) < 1);
  const out = await finishPackImage(bytes, { size: 256, marginRatio: 0.1 });
  assert.equal(out.width, 256); assert.equal(out.height, 256); assert.equal(out.transparent, true);
  const img = await decodeRaster(out.png);
  assert.equal(img.data[3], 0, 'corner is transparent');
  const centre = (128 * 256 + 128) * 4; assert.equal(img.data[centre + 3], 255, 'subject is opaque');
  // even margin: first opaque column from the left ≈ from the right
  const row = 128, opaque = x => img.data[(row * 256 + x) * 4 + 3] > 128;
  let left = 0; while (!opaque(left)) left++; let right = 255; while (!opaque(right)) right--;
  assert.ok(Math.abs(left - (255 - right)) <= 2, 'centred ' + left + ' / ' + (255 - right));
  assert.ok(left >= 18 && left <= 30, 'margin about 10 %: ' + left);
});

test('a pack has finished symbols, untouched sources, contact sheet, manifest, README and a valid ZIP', async () => {
  const a = await symbolPng(), b = await symbolPng({ fg: [40, 160, 90], cx: 180 });
  const sha = x => createHash('sha256').update(x).digest('hex');
  const pack = await buildAssetPack({ title: 'Ny Tide — symboler', size: 256, items: [
    { assetId: 'koi', role: 'slot-symbol-high', kind: 'icon', contentType: 'image/png', bytes: a, sha256: sha(a) },
    { assetId: 'jade-a', role: 'slot-symbol-low', kind: 'icon', contentType: 'image/png', bytes: b, sha256: sha(b) }] });
  const names = unzipNames(pack.zip).map(n => n.slice(pack.packId.length + 1));
  for (const n of ['symbols/koi.png', 'symbols/jade-a.png', 'source/koi.png', 'contact-sheet.png', 'manifest.json', 'README.txt']) assert.ok(names.includes(n), n);
  assert.match(pack.packId, /^ny-tide-symboler-[a-f0-9]{10}$/);
  assert.equal(pack.manifest.count, 2); assert.equal(pack.manifest.items[0].transparent, true);
  await assert.rejects(buildAssetPack({ title: 'x', items: [{ assetId: 'a', contentType: 'image/png', bytes: a, sha256: 'f'.repeat(64) }] }), /ASSET_PACK_EMPTY/);
  const mixed = await buildAssetPack({ title: 'x', items: [{ assetId: 'a', contentType: 'image/png', bytes: a, sha256: sha(a) }, { assetId: 'b', contentType: 'image/png', bytes: b, sha256: 'f'.repeat(64) }] });
  assert.deepEqual(mixed.skipped, [{ assetId: 'b', reason: 'HASH_MISMATCH' }], 'a tampered file is left out and reported');
});

test('asset_pack_publish reads verified project art, stores the pack and announces it for the chat gallery', async () => {
  const a = await symbolPng(); const sha = createHash('sha256').update(a).digest('hex');
  const objectKey = 'projects/' + 'p'.repeat(32) + '/assets/' + sha; const r2 = new Map(); r2.set(objectKey, a);
  const env = { GAME_ASSETS: {
    get: async key => r2.has(key) ? { size: r2.get(key).length, arrayBuffer: async () => r2.get(key).buffer.slice(0), body: r2.get(key), customMetadata: r2.get(key).meta ?? { projectId: 'p'.repeat(32), sha256: sha } } : null,
    put: async (key, bytes, opts) => { const copy = new Uint8Array(bytes); copy.meta = opts.customMetadata; r2.set(key, copy); }
  } };
  const events = [];
  const pc = { listProjectAssets: async () => [{ assetId: 'koi', role: 'slot-symbol-high', kind: 'icon', contentType: 'image/png', objectKey, sha256: sha, size: a.length, scope: 'game' }] };
  const tool = createAssetPackTool({ env, projectId: 'p'.repeat(32), projectCoordinator: pc, emit: e => events.push(e) });
  const res = await tool.execute({ title: 'Koi pack', size: 256 });
  assert.equal(res.ok, true); assert.equal(res.count, 1);
  assert.match(res.downloadUrl, /^\/v1\/projects\/p{32}\/asset-packs\/koi-pack-[a-f0-9]{10}\/pack\.zip$/);
  assert.ok(r2.has('asset-packs/' + 'p'.repeat(32) + '/' + res.packId + '/pack.zip'));
  assert.equal(events.at(-1).type, 'asset_pack.ready'); assert.equal(events.at(-1).items[0].transparent, true);
  const served = await serveAssetPackFile(env, 'p'.repeat(32), res.packId, 'pack.zip');
  assert.equal(served.status, 200); assert.match(served.headers.get('content-disposition'), /attachment/);
  assert.equal((await serveAssetPackFile(env, 'q'.repeat(32), res.packId, 'pack.zip')).status, 404, 'another project cannot read it');
  assert.equal((await serveAssetPackFile(env, 'p'.repeat(32), res.packId, '../x.zip')).status, 400);
  assert.equal((await tool.execute({ title: 'x', assetIds: ['nope'] })).error, 'ASSET_PACK_ASSETS_NOT_FOUND');

  const corruptCoordinator = { listProjectAssets: async () => [{
    assetId: 'koi', role: 'slot-symbol-high', kind: 'icon', contentType: 'image/png',
    objectKey, sha256: sha, size: a.length, scope: 'game'
  }] };
  const corruptTool = createAssetPackTool({ env, projectId: 'p'.repeat(32), projectCoordinator: corruptCoordinator });
  const foreignObject = { ...env, GAME_ASSETS: { ...env.GAME_ASSETS,
    get: async key => key === objectKey ? { size: a.length, arrayBuffer: async () => a.buffer.slice(0), customMetadata: { projectId: 'q'.repeat(32), sha256: sha } } : env.GAME_ASSETS.get(key),
  } };
  const foreignTool = createAssetPackTool({ env: foreignObject, projectId: 'p'.repeat(32), projectCoordinator: corruptCoordinator });
  assert.equal((await foreignTool.execute({ title: 'Foreign asset' })).error, 'ASSET_PACK_OBJECT_INTEGRITY_FAILED');
  const malformedTool = createAssetPackTool({ env, projectId: 'p'.repeat(32), projectCoordinator: {
    listProjectAssets: async () => [{ assetId: 'koi', objectKey, size: a.length, contentType: 'image/png' }]
  } });
  assert.equal((await malformedTool.execute({ title: 'Missing hash' })).error, 'ASSET_PACK_METADATA_INVALID');
  assert.match(gameProductionGuidance(), /create brand-new original art/);
});


test('generic asset-pack errors do not recommend slot-only planning', async () => {
  const { createAssetPackTool } = await import('../src/runner/asset-pack-integration.mjs');
  const tool = createAssetPackTool({
    env: { GAME_ASSETS: { get: async () => null, put: async () => null } },
    projectId: 'project-test',
    projectCoordinator: { listProjectAssets: async () => [] }
  });
  const result = await tool.execute({ title: 'Empty pack' });
  assert.equal(result.error, 'ASSET_PACK_EMPTY');
  assert.match(result.hint, /game_asset_generate_set/);
  assert.doesNotMatch(result.hint, /slot_asset_plan/i);
});


test('asset-pack guidance adapts cut-out treatment to the asset role', async () => {
  const { createAssetPackTool } = await import('../src/runner/asset-pack-integration.mjs');
  const tool = createAssetPackTool({});
  assert.match(tool.description, /asset roles that need a clean cut-out/);
  assert.match(tool.description, /preserve full scenes, backgrounds and environment plates/);
  assert.doesNotMatch(tool.description, /Generate symbols isolated/);
});
