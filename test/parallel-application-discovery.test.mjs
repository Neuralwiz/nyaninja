import test from 'node:test';
import assert from 'node:assert/strict';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';

function namedTools(options) {
  return Object.fromEntries(createApplicationBridgeTools(options).map(tool => [tool.name, tool]));
}

test('application discovery starts budget lookup before computer observation resolves', { timeout: 5000 }, async () => {
  let releaseObservation;
  const observationGate = new Promise(resolve => { releaseObservation = resolve; });
  let budgetLookupStarted = false;
  const tools = namedTools({
    projectId: 'independent-discovery-reads',
    localBlender: {
      observe: async () => {
        await observationGate;
        return { toolchain: [{ name: 'blender', available: true, version: '4.0' }] };
      }
    },
    getRemainingUsd: async () => {
      budgetLookupStarted = true;
      releaseObservation();
      return 0;
    }
  });
  const result = await tools.application_discover.execute({});
  assert.equal(budgetLookupStarted, true);
  assert.equal(result.status, 'observed');
  assert.equal(result.applications.find(app => app.applicationId === 'blender')?.available, true);
});

test('missing budget data stays fail-closed while Blender discovery succeeds', async () => {
  const tools = namedTools({
    projectId: 'budget-unavailable',
    localBlender: {
      observe: async () => ({ toolchain: [{ name: 'blender', available: true }] })
    },
    getRemainingUsd: async () => { throw new Error('BUDGET_SOURCE_OFFLINE'); }
  });
  const result = await tools.application_discover.execute({});
  assert.equal(result.status, 'observed');
  assert.equal(result.applications.find(app => app.applicationId === 'blender')?.available, true);
  assert.equal(result.construction?.schema, 'nyaninja/creative-construction-method/v1');
  assert.equal(result.construction?.neural?.providers?.some(provider => provider.id === 'xai.concept-image' && provider.authorized === true), false);
});
