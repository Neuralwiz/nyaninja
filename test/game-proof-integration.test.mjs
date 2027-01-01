import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluateClaimLedger } from '../src/core/game-claim-ledger.mjs';
import {
  createGameFinishGuard, createProjectFinishGuard, withGameLedgerAnswerPolicy, appendLedgerToAnswer, latestBuildLedger,
  playtestStatusLabel, createGameRuntimeKitTool, needsClosingRetest, closingRetestReceipt
} from '../src/runner/game-proof-integration.mjs';
import { GAME_RUNTIME_KIT_PATH } from '../src/core/game-runtime-kit.mjs';

const GOAL = 'Skapa ett action-RPG med WASD-rörelse, attacker, fiender som jagar dig, loot, inventarie, en boss och omstart när du dör.';
const recorded = name => JSON.parse(readFileSync(new URL('../fixtures/proof-game/recorded-run-' + name + '.json', import.meta.url), 'utf8'));
const ledgerFor = name => { const { claims, run } = recorded(name); return evaluateClaimLedger({ claims, run, artifactDigest: 'a'.repeat(64) }); };
const write = path => ({ kind: 'tool', status: 'ok', name: 'workspace_write_file', output: { path } });
const build = ledger => ({ kind: 'tool', status: 'ok', name: 'project_build', output: { schema: 'nyaninja/project-build-result/v1', artifactManifest: { artifactDigest: ledger.artifactDigest }, claimLedger: ledger } });

test('finish guard ignores non-game goals and turns without writes', () => {
  assert.equal(createGameFinishGuard({ goal: 'Vad är huvudstaden i Norge?', buildsRemaining: () => 3 }), null);
  const guard = createGameFinishGuard({ goal: GOAL, buildsRemaining: () => 3 });
  assert.equal(typeof guard, 'function');
  assert.equal(guard([]), null);
});

test('project finish guard closes non-game mutations that were never built', () => {
  const guard = createProjectFinishGuard({ goal: 'Bygg en enkel projektsida', buildsRemaining: () => 3 });
  assert.equal(typeof guard, 'function');
  assert.equal(guard([]), null);
  assert.equal(guard([write('index.html')]).reason, 'PROJECT_NEVER_BUILT');
  assert.equal(guard([write('index.html'), build(ledgerFor('ok'))]), null);
  assert.equal(guard([write('math.js'), write('math.test.mjs')]), null, 'plain source files without a build target do not force npm');
});

test('finish guard demands a build, a closing rebuild and one repair pass, then lets go', () => {
  let remaining = 3;
  const guard = createGameFinishGuard({ goal: GOAL, buildsRemaining: () => remaining });
  assert.equal(guard([write('index.html')]).reason, 'GAME_NEVER_BUILT');
  const broken = ledgerFor('broken');
  assert.equal(guard([write('index.html'), build(broken), write('game.js')]).reason, 'GAME_CHANGED_AFTER_BUILD');
  const nudge = guard([write('index.html'), build(broken)]);
  assert.equal(nudge.reason, 'GAME_CLAIMS_UNPROVEN');
  assert.match(nudge.message, /melee_attack|enemy_kill/);
  assert.equal(guard([write('index.html'), build(broken)]), null, 'repair nudge fires only once');
  remaining = 0;
  assert.equal(guard([write('index.html')]), null, 'never blocks finishing when no builds remain');
});

test('latestBuildLedger flags edits after the last build', () => {
  const ok = ledgerFor('ok');
  assert.equal(latestBuildLedger([write('a'), build(ok)]).changedAfter, false);
  assert.equal(latestBuildLedger([build(ok), write('a')]).changedAfter, true);
  assert.equal(latestBuildLedger([write('a')]).index, -1);
});

test('asset generation, upload and animation binding invalidate an older playtest proof', () => {
  const ok = ledgerFor('ok');
  const assetMutations = [
    ['game_asset_generate', { status: 'created' }],
    ['game_asset_generate_set', { status: 'completed', created: 2, reused: 0 }],
    ['game_asset_edit', { status: 'created' }],
    ['game_asset_upload', { status: 'created' }],
    ['game_asset_process', { status: 'created' }],
    ['game_asset_generate_procedural_sprite', { status: 'created' }],
    ['project_asset_delete', { status: 'deleted' }],
    ['project_asset_upload', { status: 'created' }],
    ['project_visual_asset_generate', { status: 'created' }]
  ];
  for (const [name, output] of assetMutations) {
    const assetReceipt = { kind: 'tool', status: 'ok', name, output };
    const receipts = [build(ok), assetReceipt];
    assert.equal(latestBuildLedger(receipts).changedAfter, true, name + ' must stale the previous build ledger');
    assert.equal(needsClosingRetest(receipts, GOAL), true, name + ' must require a closing build and playtest');
  }
  for (const name of ['game_asset_list', 'game_asset_inventory', 'game_asset_plan', 'game_validate_assets', 'game_asset_sequence', 'game_asset_animation_runtime']) {
    const readOnly = { kind: 'tool', status: 'ok', name, output: { assets: [] } };
    assert.equal(latestBuildLedger([build(ok), readOnly]).changedAfter, false, name + ' is inspection/descriptor-only and must not stale a build');
  }
  for (const [name, output] of [
    ['game_asset_process', { status: 'partial', created: [] }],
    ['game_asset_generate_procedural_sprite', { status: 'rejected' }],
    ['project_asset_delete', { status: 'not_found' }],
    ['game_asset_generate_set', { status: 'completed', created: 0, reused: 2 }],
    ['game_asset_generate_set', { status: 'completed', created: 0, reused: 2, artBible: { action: 'reused' } }]
  ]) {
    const noMutation = { kind: 'tool', status: 'ok', name, output };
    assert.equal(latestBuildLedger([build(ok), noMutation]).changedAfter, false, name + ' must not stale a build without a durable asset mutation');
  }
  const createdBible = { kind: 'tool', status: 'ok', name: 'game_asset_generate_set', output: { status: 'completed', created: 0, reused: 2, artBible: { action: 'created' } } };
  assert.equal(latestBuildLedger([build(ok), createdBible]).changedAfter, true, 'creating the style bible is a workspace mutation even when all images are reused');
});

test('answer policy rejects claims the ledger refutes and appends the protocol', async () => {
  const base = { validate: async () => ({ ok: true, violations: [] }), strip: text => text };
  const policy = withGameLedgerAnswerPolicy(base);
  const receipts = [write('index.html'), build(ledgerFor('broken'))];
  const verdict = await policy.validate('Klart! Du kan attackera och döda fiender, och bossen fungerar.', receipts);
  assert.equal(verdict.ok, false);
  assert.ok(verdict.violations.some(item => /UNPROVEN_GAME_CLAIM/.test(item)));
  const fine = await policy.validate('Rörelsen fungerar. Attacker träffar inte ännu.', receipts);
  assert.notEqual(fine.ok, false);
  const answer = appendLedgerToAnswer('Här är spelet.', receipts);
  assert.match(answer, /Speltestarens protokoll/);
  assert.equal(appendLedgerToAnswer('Hej', [write('a')]), 'Hej');
});

test('playtest status labels are plain Swedish', () => {
  assert.match(playtestStatusLabel({ type: 'gameplay.playtest_started', claimCount: 9 }), /Speltestaren spelar bygget · 9/);
  assert.match(playtestStatusLabel({ type: 'gameplay.playtest_scenario_started', scenario: 'boss', index: 3, count: 8 }), /möter bossen · 3\/8/);
  assert.match(playtestStatusLabel({ type: 'gameplay.playtest_completed', summary: { proven: 5, total: 7 } }), /5 av 7/);
  assert.match(playtestStatusLabel({ type: 'gameplay.playtest_budget_exhausted' }), /tidsbudgeten tog slut.*ej testade/);
  assert.equal(playtestStatusLabel({ type: 'other' }), null);
});

test('runtime kit tool writes through the hashed workspace path and is idempotent', async () => {
  const files = new Map();
  const writes = [];
  const projectCoordinator = {
    async readWorkspaceFile({ path }) { return files.get(path) ?? null; },
    async writeWorkspaceFile(input) {
      writes.push(input);
      const { createHash } = await import('node:crypto');
      const sha256 = createHash('sha256').update(input.content, 'utf8').digest('hex');
      files.set(input.path, { path: input.path, sha256, version: writes.length });
      return { sha256, version: writes.length };
    }
  };
  const tool = createGameRuntimeKitTool({ projectCoordinator });
  assert.deepEqual(tool.capabilities, ['workspace.write']);
  const first = await tool.execute({});
  assert.equal(first.path, GAME_RUNTIME_KIT_PATH);
  assert.equal(writes[0].mode, 'create');
  assert.equal(writes[0].expectedSha256, null);
  assert.match(writes[0].content, /NyaKit/);
  const second = await tool.execute({});
  assert.equal(second.unchanged, true);
  assert.equal(writes.length, 1);
  assert.match(first.usage.contract, /NyaKit\.contract/);
});

test('a build refused by the attempt limit does not hide the last ledger from the answer', () => {
  const refused = { kind: 'tool', status: 'ok', name: 'project_build', output: { schema: 'nyaninja/project-build-result/v1', mode: 'blocked', reason: 'PROJECT_BUILD_ATTEMPT_LIMIT' } };
  const receipts = [write('index.html'), build(ledgerFor('broken')), write('game.js'), refused];
  assert.match(appendLedgerToAnswer('Svar.', receipts), /Speltestarens protokoll[\s\S]*filer ändrades efter sista bygget/);
});

test('closing retest: the run rebuilds and replays only stale game source, and the answer says so', () => {
  const broken = ledgerFor('broken'), ok = ledgerFor('ok');
  assert.equal(needsClosingRetest([write('index.html')], 'Vad är klockan?'), false, 'not a game mission');
  assert.equal(needsClosingRetest([], GOAL), false, 'nothing written');
  assert.equal(needsClosingRetest([write('index.html')], GOAL), true, 'written, never built');
  assert.equal(needsClosingRetest([write('index.html'), build(broken)], GOAL), false, 'latest source already playtested');
  const repaired = [write('index.html'), build(broken), write('game.js')];
  assert.equal(needsClosingRetest(repaired, GOAL), true, 'repair never rebuilt');
  const blocked = { kind: 'tool', status: 'ok', name: 'project_build', output: { schema: 'nyaninja/project-build-result/v1', mode: 'blocked', reason: 'PROJECT_BUILD_ATTEMPT_LIMIT' } };
  assert.equal(needsClosingRetest([...repaired, blocked], GOAL), false, 'a refused build must not trigger the same closing build again');
  const failed = { kind: 'tool', status: 'failed', name: 'project_build', output: { error: 'BUILD_PREVIEW_ARTIFACT_UNAVAILABLE' } };
  assert.equal(needsClosingRetest([write('index.html'), failed], GOAL), false, 'a failed build on unchanged source must not be repeated');
  assert.equal(needsClosingRetest([write('index.html'), failed, write('game.js')], GOAL), true, 'a source correction after failure may be retested once');
  const closed = [...repaired, closingRetestReceipt({ schema: 'nyaninja/project-build-result/v1', artifactManifest: { artifactDigest: ok.artifactDigest }, claimLedger: ok })];
  assert.equal(needsClosingRetest(closed, GOAL), false);
  const latest = latestBuildLedger(closed);
  assert.equal(latest.closingRetest, true);
  assert.equal(latest.ledger, ok);
  const answer = appendLedgerToAnswer('Klart.', closed);
  assert.match(answer, /Slutkontroll: NyaNinja byggde och speltestade den sista versionen automatiskt/);
  assert.doesNotMatch(answer, /filer ändrades efter sista bygget/);
});

test('the reserved closing build belongs to the run, not the model', () => {
  const source = readFileSync(new URL('../src/runner/chat-runtime.mjs', import.meta.url), 'utf8');
  assert.match(source, /const closingBuild = projectBuildAttempts >= MAX_PROJECT_BUILD_ATTEMPTS && !closingBuildUsed && closingRetestRequested;/);
  assert.match(source, /buildsRemaining: \(\) => Math\.max\(0, MAX_PROJECT_BUILD_ATTEMPTS - projectBuildAttempts\)\n/);
  assert.match(source, /if \(buildTool && !result\?\.dispatchPaused && !missionLeaseLost/);
  assert.match(source, /needsClosingRetest\(result\.receipts, gameGoal\)/);
  assert.match(source, /closingRetestReceipt\(output\)/);
  assert.match(source, /\['completed', 'completed_with_caveat', 'blocked', 'failed'\]\.includes\(result\?\.status\) &&\n\s+needsClosingRetest/);
  assert.match(source, /result\.receipts\.some\(receipt => receipt\?\.closingRetest === true\)/);
  // The retest runs inside the mission lease, before activity capture closes.
  assert.ok(source.indexOf('closingRetestReceipt(output)') < source.indexOf('if (missionLeaseHeartbeat) clearInterval(missionLeaseHeartbeat);'));
});


test('a failed build is diagnosed once instead of being mistaken for a build that never ran', () => {
  let remaining = 3;
  const guard = createGameFinishGuard({ goal: GOAL, buildsRemaining: () => remaining });
  const failed = { kind: 'tool', status: 'failed', name: 'project_build', output: { error: 'BUILD_PREVIEW_ARTIFACT_UNAVAILABLE' } };
  const receipts = [write('index.html'), failed];
  const nudge = guard(receipts);
  assert.equal(nudge.reason, 'GAME_BUILD_FAILED');
  assert.match(nudge.message, /Do not call project_build again on the unchanged workspace/);
  assert.match(nudge.message, /BUILD_PREVIEW_ARTIFACT_UNAVAILABLE/);
  assert.equal(guard(receipts), null, 'the same failed build must not trigger the same instruction repeatedly');
  const corrected = [...receipts, write('game.js')];
  const rebuild = guard(corrected);
  assert.equal(rebuild.reason, 'GAME_SOURCE_CHANGED_AFTER_FAILED_BUILD');
  assert.match(rebuild.message, /Run project_build once now/);
});

test('reference image delivery does not trigger game finish or closing retest', () => {
 const goal = 'Generera en bild på en boss med attacker och loot till ett spel';
 const asset = {kind:'tool',name:'game_asset_generate',status:'ok',output:{path:'public/assets/boss.png',sha256:'a'.repeat(64)}};
 assert.equal(createGameFinishGuard({goal,buildsRemaining:()=>3}),null);
 assert.equal(createProjectFinishGuard({goal,buildsRemaining:()=>3})([asset]),null);
 assert.equal(needsClosingRetest([asset],goal),false);
 assert.equal(createProjectFinishGuard({goal,buildsRemaining:()=>3})([asset,write('index.html')]).reason,'PROJECT_NEVER_BUILT');
 assert.equal(needsClosingRetest([asset],GOAL),true);
});

test('non-applicable project outcome preserves asset answer despite unrelated ledger', () => {
 const answer = 'Bilden är skapad och sparad.';
 assert.equal(appendLedgerToAnswer(answer,[build(ledgerFor('ok'))],{status:'not_applicable',gameRequired:false}),answer);
});

test('playable encounter keeps its game goal across Blender work and distinguishes platform blockers', async () => {
  const { isGameWorkIntent } = await import('../src/core/game-requirement-contract.mjs');
  const { resolveCreativeGameGoal, isNewGameCreationRequest } = await import('../src/core/project-creation-intent.mjs');
  const goal = 'Skapa ett spelbart bossmöte i Godot med Blender-assets';
  for (const message of [goal, 'Build a playable boss encounter in Godot', 'Bygg en spelbar vertikal slice']) {
    assert.equal(isGameWorkIntent(message), true);
    assert.equal(resolveCreativeGameGoal({ message, ownerGoal: 'Previous game' }), message);
  }
  for (const asset of ['Skapa en modell för ett spelbart bossmöte', 'Build a mesh for a playable encounter',
    'Skapa ett spelbart bossmöte i spelet', 'Create a playable character']) {
    assert.equal(isNewGameCreationRequest(asset), false, asset);
  }
  const guard = createProjectFinishGuard({ goal, buildsRemaining: () => 2 });
  const rows = [{ kind: 'tool', name: 'application_invoke', status: 'failed' }, write('project.godot')];
  assert.equal(guard(rows).reason, 'GAME_NEVER_BUILT');
  for (const reason of ['GODOT_CONFORMANCE_RECEIPT_MISSING', 'GODOT_PRODUCTION_BOUNDARIES_UNAVAILABLE', 'GODOT_EXPORT_PRESETS_MISSING']) {
    const receipts = [...rows, closingRetestReceipt({ schema: 'nyaninja/project-build-result/v1', status: 'blocked', engine: 'godot', reason }), write('scene.tscn')];
    const recoverable = reason === 'GODOT_EXPORT_PRESETS_MISSING';
    assert.equal(guard(receipts).reason, recoverable ? 'GAME_SOURCE_CHANGED_AFTER_FAILED_BUILD' : 'GAME_RUNTIME_UNAVAILABLE');
    assert.equal(needsClosingRetest(receipts, goal), recoverable);
  }
});
