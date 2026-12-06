import test from 'node:test';
import assert from 'node:assert/strict';
import { buildArtifactBrowserRunCode } from '../src/runner/worker-api.mjs';

test('build artifact browser run derives bounded viewport probes from rendered CSS breakpoints', () => {
  const code = buildArtifactBrowserRunCode('https://example.test/artifacts/index.html');
  assert.match(code, /responsiveBreakpoints/);
  assert.match(code, /document\.styleSheets/);
  assert.match(code, /rule\.conditionText/);
  assert.match(code, /breakpoint-below-/);
  assert.match(code, /breakpoint-above-/);
  assert.match(code, /selectedBreakpoints/);
  assert.match(code, /testedWidths/);
  assert.doesNotMatch(code, /const viewportProfiles = \[\s*\{ name: 'mobile', width: 390, height: 844/);
});

test('build artifact browser run rejects unsafe preview URLs before creating a probe', () => {
  assert.throws(() => buildArtifactBrowserRunCode('javascript:alert(1)'), /BUILD_ARTIFACT_BROWSER_URL_INVALID/);
  assert.throws(() => buildArtifactBrowserRunCode('https://user:pass@example.test/'), /BUILD_ARTIFACT_BROWSER_URL_INVALID/);
});
