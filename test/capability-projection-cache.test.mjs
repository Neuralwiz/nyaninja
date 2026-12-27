import test from 'node:test';
import assert from 'node:assert/strict';
import {
  capabilityCatalogDigest, projectToolCapabilities, createCapabilityProjectionCache
} from '../src/core/capability-projection.mjs';

test('cached capability projection preserves canonical digest, retrieval and identity', () => {
  const tools = [
    { name: 'application_discover', description: 'Discover Blender tools', capabilities: ['process.execute'], availability: true },
    { name: 'workspace_read_file', description: 'Read project file', capabilities: ['workspace.read'], availability: true }
  ];
  const expected = projectToolCapabilities(tools);
  const cache = createCapabilityProjectionCache();
  const cached = cache.get(tools);
  assert.equal(cached.catalogDigest, capabilityCatalogDigest(tools));
  assert.equal(cached.digest, expected.digest);
  assert.deepEqual(cached.retrieve({ goal: 'Discover Blender tools' }), expected.retrieve({ goal: 'Discover Blender tools' }));
  assert.equal(cache.get(tools), cached, 'same authorized catalog reuses cached projection');
  const changed = cache.get(tools.map((tool, i) => i ? tool : { ...tool, availability: false }));
  assert.notEqual(changed, cached, 'availability changes must invalidate the projection');
  assert.notEqual(changed.catalogDigest, cached.catalogDigest);
});

test('direct capability projection still computes digest when no caller digest supplied', () => {
  const tools = [{ name: 'read_probe', description: 'Read one probe', capabilities: ['workspace.read'] }];
  assert.equal(projectToolCapabilities(tools).catalogDigest, capabilityCatalogDigest(tools));
});
