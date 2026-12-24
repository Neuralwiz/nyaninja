import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildArtifactPreviewUrl, summarizeBuildArtifactBrowserRun } from '../src/runner/artifact-browser-contract.mjs';

test('compiled-artifact Browser Run binds the captured screenshot bytes to a digest', () => {
  const screenshot = { type: 'browser_screenshot', mediaType: 'image/png', data: 'aGVsbG8=' };
  const summary = summarizeBuildArtifactBrowserRun({
    status: 'completed',
    result: {
      type: 'build_artifact_browser_run',
      inspection: {
        readyState: 'complete', pageErrors: [], consoleErrors: [], resourceErrors: [], failedImages: []
      },
      screenshot
    }
  }, 'd'.repeat(64));
  assert.equal(summary.status, 'inspected');
  assert.equal(summary.screenshotCaptured, true);
  assert.equal(summary.screenshotDigest,
    createHash('sha256').update('image/png:aGVsbG8=').digest('hex'));
  assert.equal(summary.screenshotDigest.length, 64);
});

test('missing or malformed screenshots never receive a screenshot digest', () => {
  const summary = summarizeBuildArtifactBrowserRun({
    status: 'completed',
    result: {
      type: 'build_artifact_browser_run',
      inspection: { readyState: 'complete', pageErrors: [], consoleErrors: [], resourceErrors: [], failedImages: [] },
      screenshot: { type: 'browser_screenshot', mediaType: 'image/png', data: '' }
    }
  }, 'd'.repeat(64));
  assert.equal(summary.status, 'inconclusive');
  assert.equal(summary.screenshotCaptured, false);
  assert.equal(summary.screenshotDigest, null);
});


test('nested app build entrypoints resolve to their own artifact preview', () => {
  const digest = 'd'.repeat(64);
  const preview = buildArtifactPreviewUrl('https://studio.example.test/ignored?old=1', {
    projectId: 'website-project',
    manifest: { artifactDigest: digest, files: [
      { path: 'xai-site/dist/assets/app.js' },
      { path: 'xai-site/dist/index.html' }
    ] },
    capability: { token: 'capability_token_123456', expiresAt: Date.now() + 60_000 }
  });
  assert.equal(preview.entrypoint, 'xai-site/dist/index.html');
  assert.match(preview.url, new RegExp('/v1/projects/website-project/artifacts/' + digest + '/capability_token_123456/xai-site/dist/index\\\\.html$'));
});

test('ambiguous, unsafe or expired artifact entrypoints never choose a preview', () => {
  const digest = 'd'.repeat(64);
  const base = { projectId: 'website-project', capability: { token: 'capability_token_123456', expiresAt: Date.now() + 60_000 } };
  assert.equal(buildArtifactPreviewUrl('https://studio.example.test', { ...base, manifest: { artifactDigest: digest, files: [
    { path: 'app/dist/index.html' }, { path: 'other/build/index.html' }
  ] } }), null);
  assert.equal(buildArtifactPreviewUrl('https://studio.example.test', { ...base, manifest: { artifactDigest: digest, files: [
    { path: '../other/dist/index.html' }
  ] } }), null);
  assert.equal(buildArtifactPreviewUrl('https://studio.example.test', { ...base, capability: { ...base.capability, expiresAt: Date.now() - 1 }, manifest: { artifactDigest: digest, files: [{ path: 'app/dist/index.html' }] } }), null);
});
