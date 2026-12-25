import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');

test('a run killed by a deploy is resumable only with a host-bound termination proof', async () => {
  const host = await read('../src/runner/chat-run-host.mjs');
  const live = await read('../src/core/chat-live-run.mjs');
  const runtime = await read('../src/runner/chat-runtime.mjs');
  const lease = await read('../src/core/durable-object-mission-run-lease-store.mjs');
  assert.match(host, /hostedRunEpoch: epoch, hostDeadlineAt, hostedRunRecoveryProof: recoveryProof/);
  assert.match(live, /schema: 'nyaninja\/live-run-termination-proof\/v1'[\s\S]{0,400}previousHostEpoch: record\.epoch[\s\S]{0,300}hostObservedIdle: pump === null && starting === null/);
  assert.match(runtime, /hostedRunRecoveryProof: hostedRun === true \? hostedRunRecoveryProof : null/);
  assert.match(runtime, /proof\.previousHostEpoch === priorLease\.hostEpoch/);
  assert.match(runtime, /previousRunId: priorLease\.runId, previousAttemptId: priorLease\.attemptId/);
  assert.match(runtime, /MISSION_RUN_TERMINATION_UNPROVEN/);
  assert.match(lease, /validTakeoverProof\(input\.takeoverProof, prior, input\.missionId, input\.now\)/);
  assert.match(lease, /prior\.generation !== input\.generation/);
  assert.doesNotMatch(runtime, /takeoverSameRun|takeoverOrphanLease/);
});

test('chat recovery reuses privately persisted image attachments and exposes missing ones honestly', async () => {
  const api = await read('../src/runner/worker-api.mjs');
  const projection = await read('../src/runner/project-memory-projection.mjs');
  const studio = await read('../demo/studio/studio.js');
  assert.match(api, /projectChatMessagesFromEvents/);
  assert.ok(projection.includes("attachmentAvailable: /^[a-f0-9]{64}$/.test(payload.attachmentId ?? '')"));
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
