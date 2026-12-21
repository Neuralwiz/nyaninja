import test from 'node:test';
import assert from 'node:assert/strict';
import { isAllowedPreviewCdnUrl, previewCdnCspSources } from '../src/build/preview-cdn.mjs';

test('preview CDN allowlist accepts well-known static hosts and rejects other origins', () => {
  assert.equal(isAllowedPreviewCdnUrl('https://cdn.tailwindcss.com/'), true);
  assert.equal(isAllowedPreviewCdnUrl('https://cdn.jsdelivr.net/npm/canvas-confetti@1.9.3/dist/confetti.browser.js'), true);
  assert.equal(isAllowedPreviewCdnUrl('https://fonts.googleapis.com/css2?family=Inter'), true);
  assert.equal(isAllowedPreviewCdnUrl('https://evil.example/x.js'), false);
  assert.equal(isAllowedPreviewCdnUrl('http://cdn.tailwindcss.com/'), false);
  assert.match(previewCdnCspSources(), /https:\/\/cdn\.tailwindcss\.com/);
  assert.doesNotMatch(previewCdnCspSources(), /evil\.example/);
});
