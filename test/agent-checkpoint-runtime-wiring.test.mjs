import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('project runtime persists checkpoints and injects them into the shared Agent loop', async () => {
  const factory = await readFile(new URL('../src/runner/runtime-factory.mjs', import.meta.url), 'utf8');
  const runtime = await readFile(new URL('../src/core/runtime.mjs', import.meta.url), 'utf8');
  assert.match(factory, /createRemoteDurableObjectAgentCheckpointStore/);
  assert.match(factory, /agentCheckpointStore\s*=\s*checkpointCoordinatorReady/);
  assert.match(factory, /agentCheckpointStore,/);
  assert.match(factory, /recordBotRuntimeReadiness/);
  assert.match(factory, /onSystemSelfModel/);
  assert.match(factory, /projectId: runtimeOptions\.projectId, selfModel/);
  assert.match(factory, /suppliedSelfModelObserver/);
  assert.match(factory, /await suppliedSelfModelObserver\(selfModel\)/);
  assert.match(factory, /await coordinator\.recordBotRuntimeReadiness/);
  const start = runtime.indexOf('runAgent: async input =>');
  assert.notEqual(start, -1, 'runtime must expose the shared Agent loop');
  const end = runtime.indexOf('patternEngine,', start);
  assert.notEqual(end, -1, 'runtime wrapper must inject its durable dependencies');
  const call = runtime.slice(start, end);
  assert.match(call, /checkpointStore:\s*input\?\.checkpointStore\s*\?\?\s*agentCheckpointStore/);
  assert.match(call, /checkpointKey:\s*input\?\.checkpointKey\s*\?\?\s*input\?\.runId\s*\?\?\s*runId/);
  assert.match(call, /idempotency:\s*input\?\.idempotency\s*\?\?\s*idempotency/);
});
