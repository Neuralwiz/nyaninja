import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluateClaimLedger } from '../src/core/game-claim-ledger.mjs';
import { compactProjectOutcomeForChat, mutationsNeedProjectBuild, summarizeProjectOutcome } from '../src/runner/project-outcome.mjs';
import { appendLedgerToAnswer, needsClosingRetest, withGameLedgerAnswerPolicy } from '../src/runner/game-proof-integration.mjs';

const goal = 'Fortsätt utveckla och förbättra Askkvakt-spelet.';
const digest = 'a'.repeat(64);
const tool = (name, output, status = 'ok') => ({ kind: 'tool', name, output, status });
const ledger = name => evaluateClaimLedger({
  ...JSON.parse(readFileSync(new URL('../fixtures/proof-game/recorded-run-' + name + '.json', import.meta.url))),
  artifactDigest: digest
});
const build = (extra = {}) => tool('project_build', {
  schema: 'nyaninja/project-build-result/v1', status: 'commands_passed', workspaceIntegrityStatus: 'verified',
  artifactStatus: 'captured', artifactManifest: { artifactDigest: digest, workspaceRevision: 7 },
  artifactPreview: { status: 'available', url: '/v1/projects/p/artifacts/' + digest + '/cap/dist/index.html' },
  browserStatus: 'inspected', browserEvidence: { status: 'inspected', artifactDigest: digest },
  assetAudit: { status: 'verified' }, claimLedger: ledger('ok'), ...extra
});
const probe = (hash = digest) => tool('gameplay_probe_artifact', { status: 'passed', verification: 'passed', artifactDigest: hash });

test('a replay carries no new evidence and cannot hide either a real build or a failure', () => {
  const replay = name => tool(name, { priorStatus: 'completed' }, 'duplicate');
  const rows = [build({ claimLedger: null }), probe(), replay('project_build'), replay('gameplay_probe_artifact')];
  assert.equal(summarizeProjectOutcome(rows, goal).status, 'passed');
  assert.equal(summarizeProjectOutcome(rows.slice(2), goal).status, 'incomplete');
  assert.equal(summarizeProjectOutcome([...rows, tool('project_build', {}, 'failed'), replay('project_build')], goal).status, 'incomplete');
});

test('asset receipts invalidate delivery and trigger retest together, while reuse and rejected writes do neither', () => {
  for (const [name, output, changed] of [
    ['project_asset_delete', { status: 'deleted' }, true],
    ['game_asset_process', { status: 'partial', created: ['sprite'] }, true],
    ['game_asset_generate_procedural_sprite', { status: 'created' }, true],
    ['game_asset_generate_set', { status: 'completed', created: 0, reused: 2 }, false],
    ['project_asset_delete', { status: 'blocked' }, false],
    ['game_install_runtime_kit', { unchanged: true }, false]
  ]) {
    const rows = [build(), tool(name, output)];
    const outcome = summarizeProjectOutcome(rows, goal);
    assert.equal(outcome.status, changed ? 'incomplete' : 'passed', name);
    if (changed) assert.equal(outcome.artifactPreviewUrl, null);
    assert.equal(needsClosingRetest(rows, goal), changed, name);
  }
});

test('missing artifact identity, older probes and contradictory browser evidence cannot pass', () => {
  const noLedger = build({ claimLedger: null });
  const unbound = build({ claimLedger: null, artifactManifest: {} });
  for (const rows of [
    [unbound, tool('gameplay_probe_artifact', { status: 'passed', verification: 'passed', artifactDigest: null })],
    [probe(), noLedger], [build({ browserEvidence: { status: 'inspected', artifactDigest: 'b'.repeat(64) } })],
    [build(), tool('gameplay_probe_artifact', { artifactDigest: digest, status: 'failed', verification: 'failed' })],
    [noLedger, probe(), tool('gameplay_probe_artifact', {}, 'unknown')]
  ]) assert.notEqual(summarizeProjectOutcome(rows, goal).status, 'passed');
  assert.equal(summarizeProjectOutcome([noLedger, probe()], goal).status, 'passed');
  assert.notEqual(summarizeProjectOutcome([unbound], 'Build a website').status, 'passed');
});

test('short follow-ups retain the game evidence requirement, even when playtesting was incomplete', () => {
  const outcome = summarizeProjectOutcome([build({ claimLedger: ledger('broken') })], 'Fortsätt');
  assert.equal(outcome.gameRequired, true);
  assert.equal(outcome.reason, 'GAME_CLAIMS_UNPROVEN');
  assert.equal(summarizeProjectOutcome([build({ claimLedger: null, genreGate: { status: 'ready' } })], 'kör vidare').status, 'incomplete');
});

test('a later workspace revision or uncertain write cannot inherit a green build', () => {
  for (const rows of [[build()], [build(), tool('workspace_write_file', {}, 'unknown')]]) {
    const outcome = summarizeProjectOutcome(rows, goal, { workspaceRevision: rows.length === 1 ? 8 : 7 });
    assert.equal(outcome.status, 'incomplete');
    assert.equal(outcome.artifactPreviewUrl, null);
  }
});

test('final answer policy cannot treat stale or mismatched playtests as proof', async () => {
  const policy = withGameLedgerAnswerPolicy({ validate: async () => ({ ok: true }) });
  const answer = 'Du kan attackera och döda fiender.';
  assert.equal((await policy.validate(answer, [build()])).ok, true);
  for (const rows of [
    [build(), tool('workspace_write_file', { path: 'game.js' })],
    [build(), tool('project_build', {}, 'failed')],
    [build({ artifactManifest: { artifactDigest: 'b'.repeat(64) } })]
  ]) assert.equal((await policy.validate(answer, rows)).ok, false);
  assert.doesNotMatch(appendLedgerToAnswer('Svar', [build(), tool('project_build', {}, 'failed')]), /✅/);
  assert.doesNotThrow(() => appendLedgerToAnswer('Svar', [build({ claimLedger: { claims: [{}] } })]));
});

test('an unverifiable write cannot start an automatic build', () => {
  const unknown = tool('workspace_apply_edits', {}, 'unknown');
  assert.equal(needsClosingRetest([build(), unknown], goal), false);
  assert.equal(summarizeProjectOutcome([build(), unknown], goal).status, 'incomplete');
});

test('the final answer and outcome follow independently versioned asset inputs', () => {
  const inventory = 'c'.repeat(64);
  const rows = [build({ assetInventoryDigest: inventory })];
  assert.equal(summarizeProjectOutcome(rows, goal, { assetInventoryDigest: inventory }).status, 'passed');
  for (const assetInventoryDigest of ['d'.repeat(64), null]) {
    const outcome = summarizeProjectOutcome(rows, goal, { workspaceRevision: 7, assetInventoryDigest });
    assert.equal(outcome.reason, 'PROJECT_CHANGED_AFTER_BUILD');
    assert.doesNotMatch(appendLedgerToAnswer('Allt fungerar.', rows, outcome), /Allt fungerar|✅/);
  }
  const failed = tool('gameplay_probe_artifact', { artifactDigest: digest, status: 'failed' });
  assert.doesNotMatch(appendLedgerToAnswer('Allt fungerar.', [...rows, failed],
    summarizeProjectOutcome([...rows, failed], goal)), /Allt fungerar|✅/);
});

test('plain source edits without a build target do not require project_build', () => {
  const write = path => tool('workspace_write_file', { path });
  assert.equal(mutationsNeedProjectBuild([write('math.js'), write('math.test.mjs')]), false);
  assert.equal(mutationsNeedProjectBuild([write('index.html')]), true);
  assert.equal(summarizeProjectOutcome([
    write('math.js'),
    tool('project_build', { schema: 'nyaninja/project-build-result/v1', status: 'not_applicable', reason: 'NO_BUILD_TARGET' })
  ], 'Skapa math.js och kör testerna').status, 'not_applicable');
});

test('the reserved closing test can refute an earlier answer', () => {
  const closing = { ...build({ claimLedger: ledger('broken') }), closingRetest: true };
  const rows = [build(), tool('workspace_write_file', { path: 'game.js' }), closing];
  const answer = appendLedgerToAnswer('Alla attacker fungerar.', rows, summarizeProjectOutcome(rows, goal));
  assert.doesNotMatch(answer, /Alla attacker fungerar/);
  assert.match(answer, /Slutkontrollen kunde inte/);
});

test('web source changes and mixed unknown mutations require build verification', () => {
 assert.equal(mutationsNeedProjectBuild([tool('workspace_write_file',{path:'xai-site/src/App.tsx'})]),true);
 assert.equal(mutationsNeedProjectBuild([tool('workspace_write_file',{path:'math.js'}),tool('workspace_write_file',{})]),true);
 assert.equal(mutationsNeedProjectBuild([build(),tool('workspace_write_file',{path:'src/main.js'})]),true);
});

test('a green browser status without digest-bound inspection evidence cannot certify delivery', () => {
  const noEvidence = build({ claimLedger: null, browserEvidence: null });
  const wrongEvidence = build({ claimLedger: null, browserEvidence: { status: 'inspected', artifactDigest: 'b'.repeat(64) } });
  for (const receipt of [noEvidence, wrongEvidence]) {
    const outcome = summarizeProjectOutcome([receipt], 'Build a website');
    assert.equal(outcome.status, 'incomplete');
    assert.equal(outcome.reason, 'PROJECT_ARTIFACT_EVIDENCE_MISMATCH');
    assert.equal(outcome.artifactPreviewUrl, null);
  }
});

test('chat restore keeps only the compact project outcome fields', () => {
  assert.deepEqual(compactProjectOutcomeForChat({
    status: 'failed', reason: 'PROJECT_BUILD_FAILED', gameRequired: true,
    artifactPreviewUrl: '/v1/projects/p/artifacts/x', claimLedger: { verdict: 'unplayable' }
  }), { status: 'failed', reason: 'PROJECT_BUILD_FAILED', gameRequired: true });
  assert.equal(compactProjectOutcomeForChat(null), null);
});
