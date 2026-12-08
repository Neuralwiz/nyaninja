import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');

test('a run killed by a deploy can be continued at once: only the mission host attests it, only for the same run', async () => {
  const host = await read('../src/runner/chat-run-host.mjs');
  const api = await read('../src/runner/worker-api.mjs');
  // The host launches at most one run per mission; it alone marks its runs as hosted.
  assert.match(host, /publicRepairControlEnvironment\(env\),\s*\/\/[^\n]*\n\s*\{ hostedRun: true \}/);
  assert.match(api, /export async function handleXaiChat\(request, env, \{ hostedRun = false \} = \{\}\)/);
  assert.match(api, /takeoverOrphanLease: hostedRun === true/);
  // The direct path (no host) keeps refusing while the old lease lives.
  assert.match(api, /if \(Date\.parse\(priorLease\.leaseExpiresAt\) > Date\.now\(\) && !takeoverOrphanLease\) \{\s*throw new Error\('MISSION_RUN_ALREADY_ACTIVE'\);/);
  // A new message still cannot push past an interrupted one.
  assert.match(api, /if \(!latestPriorUser \|\| latestPriorUser\.content !== message\) \{\s*throw new Error\('MISSION_RECOVERY_REQUIRED'\);/);
  // The lease is taken over only when the run is being resumed (same logical run id).
  assert.match(api, /\.\.\.\(takeoverOrphanLease && resumed \? \{ takeoverSameRun: true \} : \{\}\)/);
});
