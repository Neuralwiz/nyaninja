import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const deployScript = await readFile(new URL('../scripts/deploy.mjs', import.meta.url), 'utf8');

test('emergency Wrangler deploy does not suppress configured Container rollouts', () => {
  assert.match(deployScript, /scripts\/wrangler-deploy\.mjs/);
  assert.match(deployScript, /--tag', head/);
  assert.doesNotMatch(deployScript, /--containers-rollout/);
});
