import test from 'node:test';
import assert from 'node:assert/strict';
import { describeEngineFabric } from '../src/core/engine-fabric.mjs';

const contract = (adapterId, status) => ({
  schema: 'nyaninja/adapter-contract/v1', adapterId, version: '1.0.0',
  operations: [{ id: 'asset.export', method: 'exportAsset' }],
  capabilities: [{ id: 'asset.export', status, ...(status === 'unsupported' ? { reason: 'Missing exporter' } : {}) }],
  limitations: []
});
test('engine discovery ranks compatible declarations without claiming runtime availability', () => {
  const input = { contracts: [contract('engine-a', 'unsupported'), contract('engine-b', 'supported')], requiredCapabilities: ['asset.export'] };
  const result = describeEngineFabric(input);
  assert.equal(result.engines[0].adapterId, 'engine-b');
  assert.equal(result.engines[0].availability, 'not_verified');
  assert.equal(result.engines[0].conformance, 'not_run');
  assert.equal(result.engines[1].next, 'incompatible');
  assert.equal(result.executionAuthorized, false);
  assert.equal(result.discoverySha256, describeEngineFabric(input).discoverySha256);
});
test('engine discovery rejects duplicate adapter versions', () => {
  const a = contract('engine-a', 'supported');
  assert.throws(() => describeEngineFabric({ contracts: [a,a] }), /DUPLICATE_ADAPTER/);
});
