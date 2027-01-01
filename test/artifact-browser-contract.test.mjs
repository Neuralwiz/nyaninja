import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { artifactObservationUrlDigest, buildArtifactPreviewUrl, buildPlayableArtifactEvent, redactArtifactLoggedRequest, redactArtifactObservationUrl, resolveBuildHtmlEntrypoint, summarizeBuildArtifactBrowserRun } from '../src/runner/artifact-browser-contract.mjs';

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

test('Browser Run summary keeps observed asset paths and drops signed artifact tokens', () => {
  const digest = 'd'.repeat(64);
  const token = Buffer.from(JSON.stringify({
    v: 1, projectId: 'a'.repeat(32), executionNamespaceId: 'exec-' + 'e'.repeat(64),
    artifactDigest: digest, expiresAt: Date.now() + 60_000
  })).toString('base64url') + '.' + 's'.repeat(43);
  const page = 'https://studio.example/v1/projects/' + 'a'.repeat(32) + '/artifacts/' + digest + '/' + token + '/dist/index.html?access_token=query-secret';
  const glb = 'https://studio.example/v1/projects/' + 'a'.repeat(32) + '/artifacts/' + digest + '/' + token + '/dist/public/assets/models/hero-1.glb?token=query-secret';
  const summary = summarizeBuildArtifactBrowserRun({
    status: 'completed',
    result: {
      type: 'build_artifact_browser_run',
      inspection: {
        url: page, readyState: 'complete', pageErrors: [], consoleErrors: [],
        resourceErrors: [glb], failedImages: [glb],
        resourceCount: 3, assetResources: [glb, 12, '']
      },
      screenshot: { type: 'browser_screenshot', mediaType: 'image/png', data: 'aGVsbG8=' }
    }
  }, digest, Date.now(), page);
  const relative = 'v1/projects/' + 'a'.repeat(32) + '/artifacts/' + digest + '/dist/public/assets/models/hero-1.glb';
  assert.deepEqual(summary.assetResources, [relative]);
  assert.deepEqual(summary.failedImages, [relative]);
  assert.deepEqual(summary.resourceErrors, [relative]);
  assert.equal(summary.resourceCount, 3);
  assert.equal(summary.url, 'v1/projects/' + 'a'.repeat(32) + '/artifacts/' + digest + '/dist/index.html');
  assert.equal(summary.urlDigest, artifactObservationUrlDigest(page));
  assert.equal(summary.artifactDigest, digest);
  assert.equal(redactArtifactObservationUrl(glb), relative);
  const serialized = JSON.stringify(summary);
  assert.equal(serialized.includes(token), false);
  assert.equal(serialized.includes('query-secret'), false);
  assert.equal(serialized.includes('access_token'), false);
});

test('artifact URL redaction removes the capability slot by route position', () => {
  const digest = 'd'.repeat(64);
  const projectId = 'a'.repeat(32);
  const payload = extra => Buffer.from(JSON.stringify({
    v: 1, executionNamespaceId: 'exec-' + 'e'.repeat(64), expiresAt: Date.now() + 60_000, ...extra
  })).toString('base64url') + '.' + 's'.repeat(43);
  const valid = payload({ projectId, artifactDigest: digest });
  const wrongProject = payload({ projectId: 'b'.repeat(32), artifactDigest: digest });
  const wrongDigest = payload({ projectId, artifactDigest: 'c'.repeat(64) });
  const slots = [valid, 'not-a-token', 'garbage.token', wrongProject, wrongDigest];
  const redacted = slots.map(slot => redactArtifactObservationUrl(
    'https://studio.example/v1/projects/' + projectId + '/artifacts/' + digest + '/' + slot + '/dist/index.html?access_token=query-secret#frag'
  ));
  for (const value of redacted) {
    assert.equal(value, 'v1/projects/' + projectId + '/artifacts/' + digest + '/dist/index.html');
  }
  const summaries = slots.map(slot => summarizeBuildArtifactBrowserRun({
    status: 'completed',
    result: {
      type: 'build_artifact_browser_run',
      inspection: {
        url: 'https://studio.example/v1/projects/' + projectId + '/artifacts/' + digest + '/' + slot + '/dist/index.html',
        readyState: 'complete', pageErrors: [], consoleErrors: [], resourceErrors: [], failedImages: [],
        assetResources: ['https://studio.example/v1/projects/' + projectId + '/artifacts/' + digest + '/' + slot + '/dist/public/assets/models/hero-1.glb']
      },
      screenshot: { type: 'browser_screenshot', mediaType: 'image/png', data: 'aGVsbG8=' }
    }
  }, digest));
  const serialized = JSON.stringify({ redacted, summaries });
  for (const slot of slots) assert.equal(serialized.includes(slot), false);
  assert.equal(serialized.includes('query-secret'), false);
  assert.equal(redactArtifactObservationUrl(
    'https://studio.example/v1/projects/' + projectId + '/artifacts/' + digest + '/dist/index.html?access_token=query-secret'
  ), 'v1/projects/' + projectId + '/artifacts/' + digest);
  assert.equal(redactArtifactObservationUrl('https://studio.example/assets/hero.png?token=query-secret#frag'), 'https://studio.example/assets/hero.png');
});

test('logged artifact requests never retain launch codes or grant values', () => {
  const projectId = 'a'.repeat(32);
  const digest = 'd'.repeat(64);
  const code = 'c'.repeat(43);
  const grantId = 'g'.repeat(43);
  const launchUrl = 'https://artifacts.example/v1/projects/' + projectId + '/artifact-launch?code=' + code;
  const previewLaunch = 'https://artifacts.example/v1/projects/' + projectId + '/preview-launch?code=' + code;
  const cleanUrl = 'https://artifacts.example/v1/projects/' + projectId + '/artifacts/' + digest + '/dist/index.html';
  const logged = [
    redactArtifactLoggedRequest({
      url: launchUrl,
      cookie: '__Host-nyaninja_artifact=' + grantId,
      body: 'code=' + code
    }),
    redactArtifactLoggedRequest({
      url: previewLaunch,
      cookie: '__Host-nyaninja_preview=' + grantId,
      body: 'code=' + code
    }),
    redactArtifactObservationUrl(launchUrl),
    redactArtifactObservationUrl(cleanUrl + '?code=' + code)
  ];
  const summary = summarizeBuildArtifactBrowserRun({
    status: 'completed',
    result: {
      type: 'build_artifact_browser_run',
      inspection: {
        url: launchUrl,
        readyState: 'complete', pageErrors: [], consoleErrors: [],
        resourceErrors: [cleanUrl + '?grant=' + grantId],
        failedImages: [],
        assetResources: [cleanUrl]
      },
      screenshot: { type: 'browser_screenshot', mediaType: 'image/png', data: 'aGVsbG8=' }
    }
  }, digest);
  const serialized = JSON.stringify({ logged, summary });
  assert.equal(serialized.includes(code), false);
  assert.equal(serialized.includes(grantId), false);
  assert.equal(logged[0].cookiePresent, true);
  assert.deepEqual(logged[0].cookieNames, ['__Host-nyaninja_artifact']);
  assert.equal(Object.hasOwn(logged[0], 'cookie'), false);
  assert.equal(redactArtifactObservationUrl(launchUrl),
    'https://artifacts.example/v1/projects/' + projectId + '/artifact-launch');
});

test('repair diagnostic observation keeps the redacted Browser Run URL', () => {
  const digest = 'd'.repeat(64);
  const projectId = 'a'.repeat(32);
  const token = Buffer.from(JSON.stringify({
    v: 1, projectId, executionNamespaceId: 'exec-' + 'e'.repeat(64),
    artifactDigest: digest, expiresAt: Date.now() + 60_000
  })).toString('base64url') + '.' + 's'.repeat(43);
  const page = 'https://studio.example/v1/projects/' + projectId + '/artifacts/' + digest + '/' + token + '/dist/index.html';
  const observation = {
    ...summarizeBuildArtifactBrowserRun({
      status: 'completed',
      result: {
        type: 'build_artifact_browser_run',
        inspection: { url: page, readyState: 'complete', pageErrors: [], consoleErrors: [], resourceErrors: [], failedImages: [] },
        screenshot: { type: 'browser_screenshot', mediaType: 'image/png', data: 'aGVsbG8=' }
      }
    }, digest),
    workspaceRevision: 3
  };
  assert.equal(observation.url, 'v1/projects/' + projectId + '/artifacts/' + digest + '/dist/index.html');
  assert.equal(JSON.stringify(observation).includes(token), false);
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

test('nested dist HTML entrypoints resolve to their own signed artifact preview', () => {
  const digest = 'd'.repeat(64);
  const token = 'capability.' + 's'.repeat(43);
  const preview = buildArtifactPreviewUrl('https://studio.example.test/ignored?old=1', {
    projectId: 'website-project',
    manifest: { artifactDigest: digest, files: [
      { path: 'dist/assets/app.js' },
      { path: 'dist/client/index.html' }
    ] },
    capability: { token, expiresAt: 1_900_000, artifactOrigin: 'https://artifacts.example.test' }
  });
  assert.equal(preview.entrypoint, 'dist/client/index.html');
  assert.equal(preview.url, 'https://artifacts.example.test/v1/projects/website-project/artifacts/' + digest + '/dist/client/index.html');
  assert.equal(preview.url.includes(token), false);
  const event = buildPlayableArtifactEvent({
    artifactDigest: digest,
    artifactManifest: { artifactDigest: digest },
    artifactPreview: { status: 'available', url: preview.url, entrypoint: preview.entrypoint, expiresAt: preview.expiresAt }
  }, 'https://studio.example.test/api/chat');
  assert.equal(event.entrypoint, 'dist/client/index.html');
  assert.equal(event.artifactUrl, preview.url);
});

test('ambiguous or unsafe artifact entrypoints never choose a preview', () => {
  const digest = 'd'.repeat(64);
  const base = { projectId: 'website-project', capability: { token: 'capability.' + 's'.repeat(43), expiresAt: 1_900_000, artifactOrigin: 'https://artifacts.example.test' } };
  assert.equal(resolveBuildHtmlEntrypoint({ files: [{ path: 'dist/index.html' }, { path: 'build/index.html' }] }), null);
  assert.equal(buildArtifactPreviewUrl('https://studio.example.test', { ...base, manifest: { artifactDigest: digest, files: [
    { path: 'dist/index.html' }, { path: 'build/index.html' }
  ] } }), null);
  assert.equal(buildArtifactPreviewUrl('https://studio.example.test', { ...base, manifest: { artifactDigest: digest, files: [
    { path: '../dist/index.html' }
  ] } }), null);
  assert.equal(buildArtifactPreviewUrl('https://studio.example.test', { ...base, projectId: '', manifest: { artifactDigest: digest, files: [{ path: 'dist/index.html' }] } }), null);
});
