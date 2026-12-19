import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { summarizeBuildArtifactBrowserRun } from '../src/runner/artifact-browser-contract.mjs';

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
