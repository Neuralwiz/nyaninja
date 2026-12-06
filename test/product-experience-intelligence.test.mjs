import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { inspectProductExperience } from '../src/core/product-experience-intelligence.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const file = (path, content) => ({ path, size: new TextEncoder().encode(content).byteLength, sha256: hash(content), content });

test('product experience intelligence discovers source-level design and accessibility evidence without choosing a stack', async () => {
  const sources = [
    file('index.html', '<html><head><meta name="viewport" content="width=device-width"><meta name="description" content="Product"></head><body><header>Brand</header><main><h1>Welcome</h1><button aria-label="Open menu">Menu</button><img src="/hero.webp"></main></body></html>'),
    file('styles/site.css', ':root{--surface:#101010;--space:1rem}@media(max-width:700px){.grid{display:block}}:focus-visible{outline:2px solid currentColor}@media(prefers-reduced-motion:reduce){*{animation:none}}'),
    file('src/routes.ts', 'const route = { path: "/settings" };'),
    file('public/assets/hero.webp', 'binary-placeholder-for-inventory-only')
  ];
  const result = await inspectProductExperience({
    files: sources,
    readFile: async ({ path }) => ({ content: sources.find(item => item.path === path).content, sha256: sources.find(item => item.path === path).sha256, nextOffset: null })
  });
  assert.equal(result.status, 'inspected');
  assert.equal(result.productSurface.pageCandidates.length, 1);
  assert.ok(result.productSurface.visualAssets.some(asset => asset.path === 'public/assets/hero.webp'));
  assert.equal(result.signals.designTokens, 2);
  assert.equal(result.signals.mediaQueries, 2);
  assert.equal(result.signals.primaryHeadings, 1);
  assert.equal(result.signals.imagesWithoutAlt, 1);
  assert.equal(result.signals.controlsWithoutAccessibleName, 0);
  assert.equal(result.interpretation.aestheticQuality, 'not_assessed');
  assert.equal(result.interpretation.frameworkAssumption, null);
  assert.match(result.profileDigest, /^[a-f0-9]{64}$/);
});

test('product experience intelligence preserves uncertainty and detects source integrity failures', async () => {
  const item = file('index.html', '<main>App</main>');
  const mismatch = await inspectProductExperience({
    files: [item],
    readFile: async () => ({ content: '<main>Changed</main>', sha256: item.sha256, nextOffset: null })
  });
  assert.equal(mismatch.status, 'incomplete');
  assert.ok(mismatch.evidence.some(entry => entry.kind === 'integrity-mismatch'));
  const empty = await inspectProductExperience({ files: [], readFile: async () => null });
  assert.equal(empty.status, 'unknown');
});

test('product experience intelligence rejects unsafe limits and reports bounded partial reads', async () => {
  await assert.rejects(() => inspectProductExperience({ files: [], readFile: async () => null, maxFiles: 99999 }), /PRODUCT_EXPERIENCE_INPUT_INVALID/);
  const item = file('index.html', '<main>App</main>');
  const partial = await inspectProductExperience({
    files: [item],
    readFile: async () => ({ content: item.content.slice(0, 3), sha256: item.sha256, nextOffset: 3 })
  });
  assert.equal(partial.status, 'partial');
});
