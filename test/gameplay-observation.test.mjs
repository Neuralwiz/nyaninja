import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { projectStorage } from './support/project-storage.mjs';
import { RunJournal } from '../src/core/journal.mjs';
import { observeGameBuild } from '../src/runner/game-proof-integration.mjs';
import { compareGameplayRealityRuns } from '../src/reality/gameplay-reality-feedback.mjs';
import './support/cloudflare-stubs.mjs';
const { RepairCoordinator } = await import('../src/runner/repair-coordinator.mjs');

const identity = {projectId:'a'.repeat(32), missionId:'mission', runId:'run'};
const fence = {...identity, attemptId:'attempt',generation:1};
const contractDigest = 'b'.repeat(64);
const input = {fence,revision:0,artifactDigest:'a'.repeat(64),contractDigest,scenarioDigest:'c'.repeat(64),
  planDigest:'d'.repeat(64),assetInventoryDigest:'e'.repeat(64),claims:[{id:'project:turn',status:'failed'}]};

test('a playtest needs an active fence, current revision and authentic journal history', async () => {
  const storage = projectStorage();
  const coordinator = new RepairCoordinator({storage}, {RUNNER_RECEIPT_SIGNING_KEY:randomBytes(32).toString('base64')});
  await assert.rejects(coordinator.attestGameplayObservation(input),/FENCE_REJECTED/);
  await coordinator.claimMissionRun({...fence,now:Date.now()});
  await assert.rejects(coordinator.attestGameplayObservation({...input,revision:2}),/STALE/);
  await assert.rejects(coordinator.attestGameplayObservation({...input,scenarioDigest:null}),/INVALID/);
  const journal = new RunJournal({...identity,store:coordinator.journalStore});
  const row = await journal.append(await coordinator.attestGameplayObservation(input));
  const history = changes => coordinator.listGameplayObservations({...identity,contractDigest,...changes});
  assert.deepEqual(await history(),[row]);
  assert.deepEqual(await history({contractDigest:'f'.repeat(64)}),[]);
  assert.deepEqual(await history({projectId:'b'.repeat(32)}),[]);
  assert.deepEqual(await history({missionId:'other'}),[]);
  const forged = structuredClone(row);
  forged.input.evidence.references[0].kind='proven';
  assert.equal(coordinator.verifyGameplayObservation(forged),false);
  storage.kv.put('nyaninja:journal:run:run:000001',forged);
  await assert.rejects(history(),/JOURNAL_CORRUPT/);
});

test('missing observations never create a measured improvement', () => {
  const sample = (artifactDigest,status) => ({...identity, schema:'nyaninja/game-claim-ledger/v1', artifactDigest,
    scenarioDigest:input.scenarioDigest,status:'observed',claims:[{id:'project:turn',status}]});
  const result = compareGameplayRealityRuns({ baseline:sample(input.artifactDigest,'not_run'),
    candidate:sample('f'.repeat(64),'proven') });
  assert.equal(result.recommendation,'collect_evidence');
  assert.deepEqual(result.improvements,[]);
});

test('asset drift, expired preview and mismatched browser receipts prevent signing', async () => {
  const {artifactDigest,planDigest,assetInventoryDigest,scenarioDigest} = input;
  const build = {schema:'nyaninja/project-build-result/v1', status:'commands_passed', workspaceIntegrityStatus:'verified',
    artifactStatus:'captured',workspaceRevision:0, planDigest,assetInventoryDigest,
    artifactManifest:{artifactDigest,workspaceRevision:0,planDigest},browserStatus:'inspected',
    browserEvidence:{artifactDigest,status:'inspected'},assetAudit:{status:'verified'},
    artifactPreview:{status:'available',expiresAt:Date.now()+60000},
    claimLedger:{schema:'nyaninja/game-claim-ledger/v1',artifactDigest,scenarioDigest,contractPresent:true,
      requirementContractDigest:contractDigest,verdict:'partial',claims:[{...input.claims[0],label:'Turn'}],
      summary:{total:1,failed:1,proven:0,notRun:0,notImplemented:0}}};
  const args = {fence,contract:{digest:contractDigest},coordinator:{attestGameplayObservation(){throw new Error('REACHED_SIGNER');}},
    currentAssetDigest:async()=>assetInventoryDigest};
  await assert.rejects(observeGameBuild({...args,build}),/REACHED_SIGNER/);
  for (const change of [{assetInventoryDigest:'f'.repeat(64)}, {browserEvidence:{status:'inspected'}},
    {artifactPreview:{status:'available',expiresAt:1}}, {workspaceRevision:1}]) {
    assert.equal(await observeGameBuild({...args,build:{...build,...change}}),null);
  }
});
