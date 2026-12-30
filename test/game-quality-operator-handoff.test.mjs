import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluateClaimLedger } from '../src/core/game-claim-ledger.mjs';
import { rankMissionTools } from '../src/core/mission-tool-focus.mjs';
import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { RunJournal } from '../src/core/journal.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { createGameFinishGuard, gameFeedback } from '../src/runner/game-proof-integration.mjs';

const GOAL = 'Skapa ett action-RPG med WASD-rörelse, attacker, fiender som jagar dig, loot, inventarie, en boss och omstart när du dör.';
const CONTRACT = 'c'.repeat(64);
const DIGEST = 'a'.repeat(64);
const recorded = name => JSON.parse(readFileSync(new URL('../fixtures/proof-game/recorded-run-' + name + '.json', import.meta.url), 'utf8'));
const ledgerFor = name => {
  const { claims, run } = recorded(name);
  return { ...evaluateClaimLedger({ claims, run, artifactDigest: DIGEST }), requirementContractDigest: CONTRACT };
};
const write = path => ({ kind: 'tool', status: 'ok', name: 'workspace_write_file', output: { path } });
const quality = (tool = 'workspace_search') => ({
  observation: 'obs-1',
  revision: 6,
  artifactDigest: DIGEST,
  selected: { id: 'inspect.0', tool, type: 'inspect', objectiveId: 'combat.readability' },
  promotionAuthorized: false
});
const build = (ledger, extra = {}) => ({
  kind: 'tool', status: 'ok', name: 'project_build',
  output: {
    schema: 'nyaninja/project-build-result/v1',
    status: 'commands_passed',
    workspaceRevision: 6,
    artifactManifest: { artifactDigest: ledger.artifactDigest, workspaceRevision: 6 },
    claimLedger: ledger,
    qualityFeedback: quality(),
    ...extra
  }
});

test('a bound-model playtest defect becomes a construction target for revision', () => {
  const rows = [write('index.html'), build(ledgerFor('broken'), {
    assetAudit: {
      status: 'inconclusive',
      items: [{
        assetId: 'boss-1', sha256: 'b'.repeat(64), gameObjectId: 'boss-model',
        status: 'bound_model_not_instantiated'
      }]
    }
  })];
  const feedback = gameFeedback(rows, 6, null, CONTRACT);
  assert.deepEqual(feedback?.constructionTarget, {
    assetId: 'boss-1',
    sha256: 'b'.repeat(64),
    gameObjectId: 'boss-model',
    status: 'bound_model_not_instantiated',
    artifactDigest: DIGEST
  });
});

test('bound quality decision exposes a non-authorizing Operator tool hint', () => {
  const rows = [write('index.html'), build(ledgerFor('broken'))];
  const feedback = gameFeedback(rows, 6, null, CONTRACT);
  assert.equal(feedback?.promotionAuthorized, false);
  assert.equal(feedback?.authority, 'advisory_only');
  assert.deepEqual(feedback?.toolHints, ['workspace_search']);
  assert.equal(feedback?.selected?.tool, 'workspace_search');
});

test('quality hint ranks the recommended tool without granting execution', () => {
  const rows = [write('index.html'), build(ledgerFor('broken'))];
  const feedback = gameFeedback(rows, 6, null, CONTRACT);
  const tools = [
    { name: 'workspace_list_files', capabilities: ['workspace.read'], effects: ['workspace.read'], description: 'List files.' },
    { name: 'workspace_search', capabilities: ['workspace.read'], effects: ['workspace.read'], description: 'Search source.' },
    { name: 'workspace_write_file', capabilities: ['workspace.write'], effects: ['workspace.write'], description: 'Write a file.' }
  ];
  const without = rankMissionTools(tools, { goal: GOAL, receipts: rows, evidenceToolHints: [] });
  const withHint = rankMissionTools(tools, { goal: GOAL, receipts: rows, evidenceToolHints: feedback?.toolHints ?? [] });
  assert.notEqual(without.tools[0]?.name, 'workspace_search');
  assert.equal(withHint.tools[0]?.name, 'workspace_search');
  assert.equal(feedback?.promotionAuthorized, false);
});

test('a later receipt of the recommended tool consumes the hint; missing receipt stays pending', () => {
  const pending = [write('index.html'), build(ledgerFor('broken'))];
  const attempted = [...pending, { kind: 'tool', name: 'workspace_search', status: 'failed', output: { error: 'NO_MATCH' } }];
  assert.deepEqual(gameFeedback(pending, 6, null, CONTRACT)?.toolHints, ['workspace_search']);
  assert.deepEqual(gameFeedback(attempted, 6, null, CONTRACT)?.toolHints, []);
  const guard = createGameFinishGuard({ goal: GOAL, buildsRemaining: () => 2 });
  const nudge = guard(pending);
  assert.equal(nudge.reason, 'GAME_QUALITY_ACTION_PENDING');
  assert.match(nudge.message, /workspace_search/);
  assert.match(nudge.message, /not authorization|does not authorize|advisory/i);
  assert.equal(guard(attempted)?.reason === 'GAME_QUALITY_ACTION_PENDING', false);
});

test('unknown quality observation stays unknown and invents no selected action', () => {
  const rows = [write('index.html'), build(ledgerFor('broken'), {
    qualityFeedback: {
      status: 'unknown',
      reason: 'GAMEPLAY_QUALITY_OBSERVATION_UNAVAILABLE',
      revision: 6,
      artifactDigest: DIGEST,
      promotionAuthorized: false
    }
  })];
  const feedback = gameFeedback(rows, 6, null, CONTRACT);
  assert.equal(feedback?.status, 'unknown');
  assert.equal(feedback?.promotionAuthorized, false);
  assert.deepEqual(feedback?.toolHints, []);
  assert.equal(feedback?.selectedActionReceipt, 'not_applicable');
  const guard = createGameFinishGuard({ goal: GOAL, buildsRemaining: () => 2 });
  assert.notEqual(guard(rows)?.reason, 'GAME_QUALITY_ACTION_PENDING');
});

test('stale revision and a forged authorization flag never keep the quality hint', () => {
  const rows = [write('index.html'), build(ledgerFor('broken'), { qualityFeedback: { ...quality(), promotionAuthorized: true } })];
  assert.equal(gameFeedback(rows, 7, null, CONTRACT)?.next, 'verify_changed_source');
  assert.equal(gameFeedback(rows, 7, null, CONTRACT)?.toolHints, undefined);
  const current = gameFeedback(rows, 6, null, CONTRACT);
  assert.equal(current?.promotionAuthorized, false);
  assert.deepEqual(current?.toolHints, ['workspace_search']);
});

test('Operator turn receives the quality hint through projectFeedback and still requires a real tool receipt', async () => {
  const rows = [write('index.html'), build(ledgerFor('broken'))];
  const journal = new RunJournal({ runId: 'quality-handoff' });
  for (const row of rows) await journal.append(row);
  const registry = new ToolRegistry()
    .register({
      name: 'workspace_list_files', description: 'List files.', risk: 'read',
      capabilities: ['workspace.read'], effects: ['workspace.read'],
      execute: async () => ({ files: ['index.html'] })
    })
    .register({
      name: 'workspace_search', description: 'Search source.', risk: 'read',
      capabilities: ['workspace.read'], effects: ['workspace.read'],
      execute: async () => ({ matches: ['combat'] })
    });
  let seenTools = [];
  let seenEvidence = '';
  const result = await runAgent({
    runId: 'quality-handoff',
    goal: GOAL,
    journal,
    registry,
    authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
    getWorkspaceRevision: async () => 6,
    projectFeedback: (receipts, revision) => gameFeedback(receipts, revision, null, CONTRACT),
    finishGuard: createGameFinishGuard({ goal: GOAL, buildsRemaining: () => 2 }),
    policy: runPolicy({ maxSteps: 3 }),
    model: {
      complete: async ({ tools, messages }) => {
        seenTools = tools.map(tool => tool.name);
        seenEvidence = messages.filter(message => message.role === 'system').map(message => message.content).join('\n');
        const searched = journal.entries.some(row => row.kind === 'tool' && row.name === 'workspace_search');
        const nudged = journal.entries.some(row => row.kind === 'mission' && row.output?.reason === 'GAME_QUALITY_ACTION_PENDING');
        if (!nudged) return { kind: 'final', text: 'The quality decision already selected the next inspection.' };
        if (!searched) {
          return { kind: 'tool_calls', calls: [{ id: 'search-1', name: 'workspace_search', arguments: { query: 'combat' } }] };
        }
        return { kind: 'final', text: 'The recommended inspection ran and produced a receipt.' };
      }
    }
  });
  assert.equal(seenTools[0], 'workspace_search');
  assert.match(seenEvidence, /workspace_search/);
  assert.match(seenEvidence, /advisory_only|promotionAuthorized/);
  const receipt = result.receipts.find(row => row.kind === 'tool' && row.name === 'workspace_search');
  assert.equal(receipt?.status, 'ok');
  assert.equal(result.receipts.some(row => row.kind === 'mission' && row.output?.reason === 'GAME_QUALITY_ACTION_PENDING'), true);
});
