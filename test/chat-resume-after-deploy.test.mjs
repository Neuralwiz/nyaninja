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

test('chat recovery reuses privately persisted image attachments and exposes missing ones honestly', async () => {
  const api = await read('../src/runner/worker-api.mjs');
  const studio = await read('../demo/studio/studio.js');
  assert.match(api, /attachmentAvailable: payload\.imageAttached === true && \/\^\[a-f0-9\]\{64\}\$\//);
  assert.match(api, /imageAvailable: latestUser\.attachmentAvailable === true/);
  assert.match(studio, /pendingRun\?\.imageAttached===true&&pendingRun\.imageAvailable!==true/);
  assert.doesNotMatch(studio, /pendingRun\.status!==\"resume\"\|\|pendingRun\.imageAttached/);
  assert.match(studio, /Skärmbild sparad privat · kan användas vid återupptagning/);
});

test('a blocked multi-run recovery is visible and offers a safe new chat without replaying work', async () => {
  const studio = await read('../demo/studio/studio.js');
  assert.match(studio, /pending\?\.status===\"blocked\"/);
  assert.match(studio, /Flera avbrutna körningar hittades i samma uppdrag/);
  assert.match(studio, /Ny chatt i projektet/);
  assert.match(studio, /startNewMission\(\)/);
});
