import test from 'node:test';
import assert from 'node:assert/strict';

test('standalone asset-studio prototype is not mounted in the Worker entrypoint', async () => {
  const { readFile } = await import('node:fs/promises');
  const worker = await readFile(new URL('../src/runner/worker.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(worker, /asset-studio-host|serveAssetStudioStaticRequest/);
  assert.match(worker, /url\.pathname === '\/asset-studio' \|\| url\.pathname\.startsWith\('\/asset-studio\/'\)/);
  assert.match(worker, /status: 410/);
});

test('asset production architecture uses the active Mission and project inventory', async () => {
  const { readFile } = await import('node:fs/promises');
  const doc = await readFile(new URL('../docs/product/asset-studio.md', import.meta.url), 'utf8');
  assert.match(doc, /active NyaNinja project and Mission/);
  assert.match(doc, /project coordinator owns the asset inventory/);
  assert.match(doc, /no separate asset database, registry, queue, provider client, project identity or Mission/);
  assert.match(doc, /HTTP 410/);
});
