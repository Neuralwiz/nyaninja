import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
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

function playtestBuild({ revision, artifactDigest, sha256, claimStatus }) {
  const { planDigest, assetInventoryDigest, scenarioDigest } = input;
  return {
    schema: 'nyaninja/project-build-result/v1', status: 'commands_passed', workspaceIntegrityStatus: 'verified',
    artifactStatus: 'captured', workspaceRevision: revision, planDigest, assetInventoryDigest,
    artifactManifest: { artifactDigest, workspaceRevision: revision, planDigest },
    browserStatus: 'inspected',
    browserEvidence: {
      artifactDigest, status: 'inspected', sceneId: 'arena',
      boundModels: [{
        assetId: 'boss-1', sha256, gameObjectId: 'boss-model',
        loaded: true, instantiated: true, sceneAttached: true, meshCount: 1
      }]
    },
    assetAudit: { status: 'verified' },
    artifactPreview: { status: 'available', expiresAt: Date.now() + 60000 },
    claimLedger: {
      schema: 'nyaninja/game-claim-ledger/v1', artifactDigest, scenarioDigest, sceneId: 'arena', contractPresent: true,
      requirementContractDigest: contractDigest, verdict: claimStatus === 'proven' ? 'proven' : 'partial',
      claims: [{ id: 'project:turn', status: claimStatus, label: 'Turn' }],
      summary: { total: 1, failed: claimStatus === 'failed' ? 1 : 0, proven: claimStatus === 'proven' ? 1 : 0, notRun: 0, notImplemented: 0 }
    }
  };
}

test('observeGameBuild compares improved assets only with verified revision lineage', async () => {
  const storage = projectStorage();
  const coordinator = new RepairCoordinator({ storage }, { RUNNER_RECEIPT_SIGNING_KEY: randomBytes(32).toString('base64') });
  await coordinator.claimMissionRun({ ...fence, now: Date.now() });
  const baselineSha = 'a'.repeat(64);
  const improvedSha = 'b'.repeat(64);
  const swappedSha = 'c'.repeat(64);
  coordinator.getProjectAsset = async () => ({ assetId: 'boss-1', version: 2, sha256: improvedSha });
  coordinator.getProjectAssetRevision = async ({ version }) => version === 1
    ? { assetId: 'boss-1', version: 1, sha256: baselineSha }
    : { assetId: 'boss-1', version: 2, sha256: improvedSha, parentSha256: baselineSha };
  const journal = new RunJournal({ ...identity, store: coordinator.journalStore });
  const contract = {
    digest: contractDigest, intent: 'Turn when asked.',
    objectives: [{ id: 'turn', outcome: 'The player can turn.', importance: 1 }]
  };
  const observe = build => observeGameBuild({
    build, contract, fence, journal, coordinator, previous: [],
    currentAssetDigest: async () => input.assetInventoryDigest,
    isAvailable: () => true, emit() {}
  });

  const baselineBuild = playtestBuild({
    revision: 0, artifactDigest: '1'.repeat(64), sha256: baselineSha, claimStatus: 'failed'
  });
  await journal.append({
    kind: 'tool', name: 'project_build', status: 'ok', output: baselineBuild,
    projectId: identity.projectId, missionId: identity.missionId, runId: identity.runId
  });
  const baselineQuality = await observe(baselineBuild);
  assert.equal(baselineQuality?.baselineDigest, null);

  await coordinator.writeWorkspaceFile({
    path: 'index.html', content: '<canvas></canvas>', mode: 'create', expectedSha256: null
  });
  const improvedBuild = playtestBuild({
    revision: 1, artifactDigest: '2'.repeat(64), sha256: improvedSha, claimStatus: 'proven'
  });
  await journal.append({
    kind: 'tool', name: 'project_build', status: 'ok', output: improvedBuild,
    projectId: identity.projectId, missionId: identity.missionId, runId: identity.runId
  });
  await journal.append({
    kind: 'tool', name: 'chat_asset_revise', status: 'ok',
    output: { assetId: 'boss-1', sha256: improvedSha, attemptId: fence.attemptId },
    projectId: identity.projectId, missionId: identity.missionId, runId: identity.runId
  });
  const improved = await observe(improvedBuild);
  assert.equal(improved?.baselineDigest, baselineBuild.artifactManifest.artifactDigest);
  assert.equal(improved?.assetComparison?.status, 'comparable');
  assert.equal(improved?.assetComparison?.assets?.[0]?.baselineSha256, baselineSha);
  assert.equal(improved?.assetComparison?.assets?.[0]?.candidateSha256, improvedSha);
  assert.notEqual(improved?.assetComparison?.status, 'unknown');

  coordinator.getProjectAsset = async () => ({ assetId: 'boss-1', version: 2, sha256: swappedSha });
  coordinator.getProjectAssetRevision = async ({ version }) => version === 1
    ? { assetId: 'boss-1', version: 1, sha256: baselineSha }
    : { assetId: 'boss-1', version: 2, sha256: swappedSha };
  const firstHtml = '<canvas></canvas>';
  await coordinator.writeWorkspaceFile({
    path: 'index.html', content: '<canvas></canvas><p>swap</p>', mode: 'replace',
    expectedSha256: createHash('sha256').update(firstHtml).digest('hex')
  });
  const swapped = await observe(playtestBuild({
    revision: 2, artifactDigest: '3'.repeat(64), sha256: swappedSha, claimStatus: 'proven'
  }));
  assert.equal(swapped?.assetComparison?.status, 'unknown');
  assert.equal(swapped?.assetComparison?.reason, 'ASSET_LINEAGE_UNVERIFIED');
  assert.equal(swapped?.recommendation, 'collect_evidence');
});

test('a next-version replacement without a parent receipt stays unknown', async () => {
  const storage = projectStorage();
  const coordinator = new RepairCoordinator({ storage }, { RUNNER_RECEIPT_SIGNING_KEY: randomBytes(32).toString('base64') });
  await coordinator.claimMissionRun({ ...fence, now: Date.now() });
  const baselineSha = 'a'.repeat(64);
  const replacementSha = 'd'.repeat(64);
  coordinator.getProjectAsset = async () => ({ assetId: 'boss-1', version: 2, sha256: replacementSha });
  coordinator.getProjectAssetRevision = async ({ version }) => version === 1
    ? { assetId: 'boss-1', version: 1, sha256: baselineSha }
    : { assetId: 'boss-1', version: 2, sha256: replacementSha };
  const journal = new RunJournal({ ...identity, store: coordinator.journalStore });
  const contract = {
    digest: contractDigest, intent: 'Turn when asked.',
    objectives: [{ id: 'turn', outcome: 'The player can turn.', importance: 1 }]
  };
  const observe = build => observeGameBuild({
    build, contract, fence, journal, coordinator, previous: [],
    currentAssetDigest: async () => input.assetInventoryDigest,
    isAvailable: () => true, emit() {}
  });
  const baselineBuild = playtestBuild({
    revision: 0, artifactDigest: '1'.repeat(64), sha256: baselineSha, claimStatus: 'failed'
  });
  baselineBuild.browserEvidence.boundModels[0].sceneAttached = true;
  baselineBuild.browserEvidence.boundModels[0].meshCount = 1;
  await journal.append({
    kind: 'tool', name: 'project_build', status: 'ok', output: baselineBuild,
    projectId: identity.projectId, missionId: identity.missionId, runId: identity.runId
  });
  await observe(baselineBuild);
  await coordinator.writeWorkspaceFile({
    path: 'index.html', content: '<canvas></canvas>', mode: 'create', expectedSha256: null
  });
  const replacement = playtestBuild({
    revision: 1, artifactDigest: '4'.repeat(64), sha256: replacementSha, claimStatus: 'proven'
  });
  replacement.browserEvidence.boundModels[0].sceneAttached = true;
  replacement.browserEvidence.boundModels[0].meshCount = 1;
  const result = await observe(replacement);
  assert.equal(result?.assetComparison?.status, 'unknown');
  assert.equal(result?.recommendation, 'collect_evidence');
});

test('loaded and hash-checked bound models without scene instantiation stay unknown', async () => {
  const storage = projectStorage();
  const coordinator = new RepairCoordinator({ storage }, { RUNNER_RECEIPT_SIGNING_KEY: randomBytes(32).toString('base64') });
  await coordinator.claimMissionRun({ ...fence, now: Date.now() });
  const sha256 = 'a'.repeat(64);
  coordinator.getProjectAsset = async () => ({ assetId: 'boss-1', version: 1, sha256 });
  coordinator.getProjectAssetRevision = async () => ({ assetId: 'boss-1', version: 1, sha256 });
  const journal = new RunJournal({ ...identity, store: coordinator.journalStore });
  const contract = {
    digest: contractDigest, intent: 'Turn when asked.',
    objectives: [{ id: 'turn', outcome: 'The player can turn.', importance: 1 }]
  };
  const observe = build => observeGameBuild({
    build, contract, fence, journal, coordinator, previous: [],
    currentAssetDigest: async () => input.assetInventoryDigest,
    isAvailable: () => true, emit() {}
  });
  const baselineBuild = playtestBuild({
    revision: 0, artifactDigest: '1'.repeat(64), sha256, claimStatus: 'failed'
  });
  baselineBuild.browserEvidence.boundModels = [{
    assetId: 'boss-1', sha256, gameObjectId: 'boss-model', loaded: true, instantiated: false
  }];
  await journal.append({
    kind: 'tool', name: 'project_build', status: 'ok', output: baselineBuild,
    projectId: identity.projectId, missionId: identity.missionId, runId: identity.runId
  });
  await observe(baselineBuild);
  await coordinator.writeWorkspaceFile({
    path: 'index.html', content: '<canvas></canvas>', mode: 'create', expectedSha256: null
  });
  const candidate = playtestBuild({
    revision: 1, artifactDigest: '5'.repeat(64), sha256, claimStatus: 'proven'
  });
  candidate.browserEvidence.boundModels = [{
    assetId: 'boss-1', sha256, gameObjectId: 'boss-model', loaded: true, instantiated: false
  }];
  const result = await observe(candidate);
  assert.equal(result?.assetComparison?.status, 'unknown');
  assert.equal(result?.recommendation, 'collect_evidence');
});

test('historical bound-model evidence must match the exact artifact digest', async () => {
  const storage = projectStorage();
  const coordinator = new RepairCoordinator({ storage }, { RUNNER_RECEIPT_SIGNING_KEY: randomBytes(32).toString('base64') });
  await coordinator.claimMissionRun({ ...fence, now: Date.now() });
  const baselineSha = 'a'.repeat(64);
  const improvedSha = 'b'.repeat(64);
  coordinator.getProjectAsset = async () => ({ assetId: 'boss-1', version: 2, sha256: improvedSha });
  coordinator.getProjectAssetRevision = async ({ version }) => version === 1
    ? { assetId: 'boss-1', version: 1, sha256: baselineSha }
    : { assetId: 'boss-1', version: 2, sha256: improvedSha, parentSha256: baselineSha };
  const journal = new RunJournal({ ...identity, store: coordinator.journalStore });
  const contract = {
    digest: contractDigest, intent: 'Turn when asked.',
    objectives: [{ id: 'turn', outcome: 'The player can turn.', importance: 1 }]
  };
  const observe = build => observeGameBuild({
    build, contract, fence, journal, coordinator, previous: [],
    currentAssetDigest: async () => input.assetInventoryDigest,
    isAvailable: () => true, emit() {}
  });
  const baselineBuild = playtestBuild({
    revision: 0, artifactDigest: '1'.repeat(64), sha256: baselineSha, claimStatus: 'failed'
  });
  await observe(baselineBuild);
  await journal.append({
    kind: 'tool', name: 'project_build', status: 'ok',
    output: playtestBuild({ revision: 0, artifactDigest: '9'.repeat(64), sha256: improvedSha, claimStatus: 'failed' }),
    projectId: identity.projectId, missionId: identity.missionId, runId: identity.runId
  });
  await coordinator.writeWorkspaceFile({
    path: 'index.html', content: '<canvas></canvas>', mode: 'create', expectedSha256: null
  });
  await journal.append({
    kind: 'tool', name: 'chat_asset_revise', status: 'ok',
    output: { assetId: 'boss-1', sha256: improvedSha, attemptId: fence.attemptId },
    projectId: identity.projectId, missionId: identity.missionId, runId: identity.runId
  });
  const result = await observe(playtestBuild({
    revision: 1, artifactDigest: '2'.repeat(64), sha256: improvedSha, claimStatus: 'proven'
  }));
  assert.equal(result?.assetComparison?.status, 'unknown');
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
