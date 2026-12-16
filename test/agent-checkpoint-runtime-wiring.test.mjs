import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('chat missions wire the durable checkpoint store to the project coordinator and stable run id', async () => {
  const source = await readFile(new URL('../src/runner/worker-api.mjs', import.meta.url), 'utf8');
  assert.match(source, /createRemoteDurableObjectAgentCheckpointStore/);
  const start = source.indexOf('result = await runtime.runAgent({');
  assert.notEqual(start, -1, 'chat must invoke the shared Agent loop');
  const end = source.indexOf('});', start);
  assert.notEqual(end, -1, 'Agent loop call must close');
  const call = source.slice(start, end);
  assert.match(call, /checkpointStore:\s*projectCoordinator\s*&&\s*missionId/);
  assert.match(call, /createRemoteDurableObjectAgentCheckpointStore\(\{\s*coordinator:\s*projectCoordinator\s*\}\)/);
  assert.match(call, /checkpointKey:\s*runId/);
  assert.match(call, /getWorkspaceRevision:/, 'checkpoint resume must validate the current workspace revision');
});
