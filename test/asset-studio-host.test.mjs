import test from 'node:test';
import assert from 'node:assert/strict';
import { assetStudioStaticPath, isAssetStudioHostRequest } from '../src/runner/asset-studio-host.mjs';

test('Asset Studio host serves its own root from the static asset directory', () => {
  assert.equal(isAssetStudioHostRequest(new Request('https://asset.cryptchat.chat/')), true);
  assert.equal(assetStudioStaticPath('/'), '/asset-studio/index.html');
  assert.equal(assetStudioStaticPath('/app.js'), '/asset-studio/app.js');\n  assert.equal(assetStudioStaticPath('/fonts/geist.woff2'), '/fonts/geist.woff2');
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
