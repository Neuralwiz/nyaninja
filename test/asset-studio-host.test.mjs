import test from 'node:test';
import assert from 'node:assert/strict';
import { assetStudioStaticPath, isAssetStudioHostRequest } from '../src/runner/asset-studio-host.mjs';

test('Asset Studio host serves its own root from the static asset directory', () => {
  assert.equal(isAssetStudioHostRequest(new Request('https://asset.cryptchat.chat/')), true);
  assert.equal(assetStudioStaticPath('/'), '/asset-studio/index.html');
  assert.equal(assetStudioStaticPath('/app.js'), '/asset-studio/app.js');
  assert.equal(assetStudioStaticPath('/fonts/geist.woff2'), '/fonts/geist.woff2');
});

test('API and health routes stay on the Worker API, not the static app', () => {
  assert.equal(isAssetStudioHostRequest(new Request('https://asset.cryptchat.chat/api/chat', { method: 'POST' })), false);
  assert.equal(isAssetStudioHostRequest(new Request('https://asset.cryptchat.chat/v1/projects/abc/assets')), false);
  assert.equal(isAssetStudioHostRequest(new Request('https://asset.cryptchat.chat/health')), false);
  assert.equal(isAssetStudioHostRequest(new Request('https://nyaninja.cryptchat.chat/')), false);
});

test('static path mapping rejects traversal and backslash paths', () => {
  assert.throws(() => assetStudioStaticPath('/../worker.mjs'), /ASSET_STUDIO_PATH_INVALID/);
  assert.throws(() => assetStudioStaticPath('/..\\worker.mjs'), /ASSET_STUDIO_PATH_INVALID/);
});

test('FORGE application shell and browser module are present and parse cleanly', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('../demo/studio/asset-studio/index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../demo/studio/asset-studio/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../demo/studio/asset-studio/studio.css', import.meta.url), 'utf8');
  assert.match(html, /<title>FORGE — Asset Studio<\/title>/);
  assert.match(html, /src="\.\/app\.js"/);
  assert.match(css, /@font-face/);
  assert.doesNotThrow(() => new Function(app));
});

test('Asset Studio documents and routes authenticated binary imports and model/audio/video assets', async () => {
  const { readFile } = await import('node:fs/promises');
  const api = await readFile(new URL('../src/runner/worker-api.mjs', import.meta.url), 'utf8');
  const app = await readFile(new URL('../demo/studio/asset-studio/app.js', import.meta.url), 'utf8');
  assert.match(api, /parts\[3\] === 'assets' && request\.method === 'POST'/);
  assert.match(api, /model\/gltf-binary/);
  assert.match(api, /PROJECT_ASSET_ORIGIN_REJECTED/);
  assert.match(app, /function importAsset\(file\)/);
  assert.match(app, /model\/gltf-binary/);
  assert.match(app, /requestAnimationFrame/);
  assert.doesNotThrow(() => new Function(app));
});

test('Asset Studio verifies stored asset ETags and inspects GLB v2 structure before describing it', async () => {
  const { readFile } = await import('node:fs/promises');
  const app = await readFile(new URL('../demo/studio/asset-studio/app.js', import.meta.url), 'utf8');
  assert.match(app, /etag!==asset\.sha256/);
  assert.match(app, /GLB_HEADER_INVALID/);
  assert.match(app, /model\.animations/);
  assert.match(app, /R2 HASH VERIFIED/);
  assert.doesNotThrow(() => new Function(app));
});
