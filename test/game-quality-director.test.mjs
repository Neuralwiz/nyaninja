import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluateGameQualityDecision, createGameQualityDirectorTool } from '../src/core/game-quality-director.mjs';

const digest = 'a'.repeat(64);
const contract = {
  intent: 'An original mobile-first action roguelite with readable combat and deliberate progression.',
  objectives: [
    { id: 'combat.readability', outcome: 'Player and enemies remain distinguishable during combat on a phone.', importance: 1 },
    { id: 'combat.response', outcome: 'Attacks produce visible, measurable hit feedback.', importance: 0.9 },
    { id: 'progression.loop', outcome: 'A completed encounter changes progression state.', importance: 0.7 }
  ]
};
const observations = [
  { objectiveId: 'combat.readability', status: 'failed', impact: 0.95, confidence: 0.9, finding: 'Enemy silhouettes disappear against the floor on narrow screens.', evidence: [
    { kind: 'browser_observation', ref: 'browser:artifact:phone:frame-04', status: 'failed', artifactDigest: digest }
  ] },
  { objectiveId: 'combat.response', status: 'verified', impact: 0.2, confidence: 0.95, finding: 'Hit feedback was observed in the exact build.', evidence: [
    { kind: 'playtest_claim', ref: 'playtest:artifact:combat-hit', status: 'observed', artifactDigest: digest }
  ] },
  { objectiveId: 'progression.loop', status: 'not_run', impact: 0.7, confidence: 0, finding: 'Progression was not exercised.', evidence: [
    { kind: 'playtest_claim', ref: 'playtest:artifact:progression', status: 'not_run', artifactDigest: digest }
  ] }
];
const actions = [
  { id: 'fix.enemy-contrast', objectiveId: 'combat.readability', type: 'repair', tool: 'workspace_edit_file', description: 'Adjust the actual sprite/floor contrast in the phone layout.', rationale: 'The current browser frame shows a high-impact readability failure.', expectedGain: 0.9, confidence: 0.85, cost: 0.25, dependenciesReady: true, evidenceRefs: ['browser:artifact:phone:frame-04'] },
  { id: 'verify.progression', objectiveId: 'progression.loop', type: 'verify', tool: 'gameplay_probe_artifact', description: 'Exercise a real encounter and observe the progression state transition.', rationale: 'The requested progression outcome has not been tested.', expectedGain: 0.75, confidence: 0.8, cost: 0.15, dependenciesReady: true },
  { id: 'repair.blocked', objectiveId: 'combat.readability', type: 'repair', tool: 'workspace_edit_file', description: 'Attempt a fix that depends on a missing asset.', rationale: 'The required asset is not available yet.', expectedGain: 1, confidence: 1, cost: 0.01, dependenciesReady: false }
];

test('director ranks improvements against the current game contract, evidence and resource cost', () => {
  const result = evaluateGameQualityDecision({ contract, observations, actions });
  assert.equal(result.schema, 'nyaninja/game-quality-decision/v1');
  assert.equal(result.status, 'action_selected');
  assert.equal(result.selected.id, 'fix.enemy-contrast');
  assert.equal(result.selected.tool, 'workspace_edit_file');
  assert.deepEqual(result.missingEvidence, ['progression.loop']);
  assert.equal(result.rankedActions.find(row => row.id === 'repair.blocked').blocked, true);
  assert.match(result.caveat, /does not certify game quality/);
});

test('director never treats not_run as verified and asks for evidence when no useful action exists', () => {
  const result = evaluateGameQualityDecision({
    contract,
    observations: [{ objectiveId: 'progression.loop', status: 'not_run', impact: 0.8, confidence: 0, evidence: [
      { kind: 'playtest_claim', ref: 'playtest:progression', status: 'not_run' }
    ] }],
    actions: []
  });
  assert.equal(result.status, 'evidence_required');
  assert.deepEqual(result.missingEvidence, ['combat.readability', 'combat.response', 'progression.loop']);
  assert.equal(result.selected, null);
});

test('director supports game-specific objectives without a fixed genre checklist or universal score gate', () => {
  const custom = {
    intent: 'A quiet narrative exploration game with environmental storytelling.',
    objectives: [
      { id: 'world.atmosphere', outcome: 'The visual and audio language supports quiet exploration.', importance: 0.95 }
    ]
  };
  const result = evaluateGameQualityDecision({
    contract: custom,
    observations: [{ objectiveId: 'world.atmosphere', status: 'verified', impact: 0.4, confidence: 0.7, evidence: [
      { kind: 'browser_observation', ref: 'browser:artifact:ambient-scene', status: 'observed', artifactDigest: digest }
    ] }],
    actions: []
  });
  assert.equal(result.status, 'no_open_evidence_gaps');
  assert.deepEqual(result.objectiveStates.map(row => row.id), ['world.atmosphere']);
});

test('director rejects contradictory or ungrounded verification evidence', () => {
  assert.throws(() => evaluateGameQualityDecision({
    contract,
    observations: [{ objectiveId: 'combat.response', status: 'verified', impact: 1, confidence: 1, evidence: [
      { kind: 'playtest_claim', ref: 'claim:hit', status: 'failed' }
    ] }],
    actions: []
  }), /GAME_QUALITY_EVIDENCE_CONFLICT/);
  assert.throws(() => evaluateGameQualityDecision({
    contract,
    observations: [{ objectiveId: 'combat.response', status: 'verified', impact: 1, confidence: 1, evidence: [
      { kind: 'playtest_claim', ref: 'claim:hit', status: 'observed', artifactDigest: 'not-a-digest' }
    ] }],
    actions: []
  }), /GAME_QUALITY_ARTIFACT_DIGEST_INVALID/);
});

test('director persists each selected decision through the existing mission journal callback', async () => {
  const persisted = [];
  const events = [];
  const tool = createGameQualityDirectorTool({
    persistDecision: async decision => persisted.push(decision),
    emit: event => events.push(event)
  });
  assert.equal(tool.name, 'game_quality_director');
  assert.equal(tool.risk, 'write');
  assert.deepEqual(tool.capabilities, ['workspace.write']);
  const result = await tool.execute({ contract, observations, actions });
  assert.equal(result.journal, 'persisted');
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].selected.id, 'fix.enemy-contrast');
  assert.deepEqual(events, [], 'the Worker persistence callback owns the single durable activity event');
});

test('director reports journal unavailability instead of claiming a durable decision', async () => {
  const tool = createGameQualityDirectorTool();
  const result = await tool.execute({ contract, observations, actions });
  assert.equal(result.journal, 'unavailable');
  assert.equal(result.status, 'action_selected');
});


test('director requires evidence for failed claims and rejects action references it cannot trace', () => {
  assert.throws(() => evaluateGameQualityDecision({
    contract: { intent: 'Test game', objectives: [{ id: 'loop.primary', outcome: 'The core loop works.', importance: 1 }] },
    observations: [{ objectiveId: 'loop.primary', status: 'failed', impact: 1, confidence: 1, evidence: [] }],
    actions: []
  }), /GAME_QUALITY_EVIDENCE_REQUIRED/);
  assert.throws(() => evaluateGameQualityDecision({
    contract: { intent: 'Test game', objectives: [{ id: 'loop.primary', outcome: 'The core loop works.', importance: 1 }] },
    observations: [{ objectiveId: 'loop.primary', status: 'failed', impact: 1, confidence: 1, evidence: [
      { kind: 'browser_observation', ref: 'browser:failure', status: 'failed' }
    ] }],
    actions: [{ id: 'fix.loop', objectiveId: 'loop.primary', type: 'repair', tool: 'workspace_edit_file',
      description: 'Repair the observed issue.', rationale: 'Evidence points to a source defect.',
      expectedGain: 0.8, confidence: 0.8, cost: 0.2, dependenciesReady: true, evidenceRefs: ['browser:other'] }]
  }), /GAME_QUALITY_ACTION_EVIDENCE_UNKNOWN/);
});

test('Worker exposes the director only in the owned durable project registry and journals decisions', () => {
  const source = readFileSync(new URL('../src/runner/chat-runtime.mjs', import.meta.url), 'utf8');
  assert.match(source, /import \{ createGameQualityDirectorTool \} from '\.\.\/core\/game-quality-director\.mjs';/);
  assert.match(source, /registry\.register\(createGameQualityDirectorTool\(/);
  assert.match(source, /type: 'gameplay\.quality_decision_recorded'/);
  assert.match(source, /persistDecision: async decision =>/);
  assert.match(source, /while \(activityBuffer\.length\) await flushAgentActivity\(\)/);
  assert.match(source, /activityPersistedCount < activityIndex/);
});


test('director can prioritize verification when the only objective has not been tested', () => {
  const result = evaluateGameQualityDecision({
    contract: { intent: 'A tactics game with a turn-based encounter loop.', objectives: [
      { id: 'combat.turn-loop', outcome: 'A player action advances the enemy turn.', importance: 1 }
    ] },
    observations: [{ objectiveId: 'combat.turn-loop', status: 'not_run', impact: 0.9, confidence: 0, evidence: [
      { kind: 'playtest_claim', ref: 'playtest:turn-loop', status: 'not_run' }
    ] }],
    actions: [{ id: 'verify.turn-loop', objectiveId: 'combat.turn-loop', type: 'verify', tool: 'gameplay_probe_artifact',
      description: 'Exercise a player turn and observe the enemy response.',
      rationale: 'No browser evidence exists for the defining turn transition.',
      expectedGain: 0.9, confidence: 0.9, cost: 0.2, dependenciesReady: true,
      evidenceRefs: ['playtest:turn-loop'] }]
  });
  assert.equal(result.status, 'action_selected');
  assert.equal(result.selected.id, 'verify.turn-loop');
});


test('director refuses actions that are not registered in the current Operator', async () => {
  const tool = createGameQualityDirectorTool({ isToolAvailable: name => name === 'gameplay_probe_artifact' });
  await assert.rejects(() => tool.execute({ contract, observations, actions }), /GAME_QUALITY_ACTION_TOOL_UNAVAILABLE/);
});

test('Worker suggestions cannot persist model assertions as playtest observations', async () => {
  let saved;
  const tool = createGameQualityDirectorTool({suggestionsOnly:true, persistDecision:decision=>{ saved=decision; }});
  await tool.execute({contract,observations,actions});
  assert.ok(saved.objectiveStates.every(row=>row.status==='not_run' && row.evidenceCount===0));
  assert.deepEqual(saved.missingEvidence, contract.objectives.map(row=>row.id));
  assert.ok(!JSON.stringify(saved).includes('browser:artifact:phone'));
});
