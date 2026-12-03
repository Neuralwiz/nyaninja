import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { runGameAuthoringLoop, gameAuthoringPolicy } from '../src/core/game-authoring-loop.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const answerPolicy = { validate: async () => ({ ok: true }), strip: async text => text };
const allow = async () => ({ allowed: true });
const milestonePlan = [{ id: 'playable-slice', label: 'Playable vertical slice', kind: 'godot' }];

test('game authoring uses a fast bounded inner-loop profile without removing hard budgets', () => {
  const policy = gameAuthoringPolicy();
  assert.equal(policy.maxSteps, 48);
  assert.equal(policy.maxToolCalls, 128);
  assert.equal(policy.maxCallsPerStep, 8);
  assert.equal(policy.maxRunMs, 15 * 60_000);
  assert.equal(policy.toolTimeoutMs, 45_000);
  assert.ok(policy.maxToolCalls > policy.maxSteps);
});

test('a model final cannot skip a required milestone; the gate is injected into the normal tool loop', async () => {
  let modelCalls = 0;
  let verificationCalls = 0;
  const digest = sha('candidate-v1');
  const model = {
    async complete() {
      modelCalls++;
      return { kind: 'final', text: 'The playable slice is complete.' };
    }
  };
  const registry = new ToolRegistry();
  const result = await runGameAuthoringLoop({
    runId: 'game-run-1', goal: 'Build a game',
    model, registry, authorizeTool: allow, answerPolicy,
    milestones: milestonePlan,
    getCandidateDigest: async () => digest,
    verifyMilestone: async ({ milestone, candidateDigest }) => {
      verificationCalls++;
      assert.equal(milestone.id, 'playable-slice');
      return { status: 'passed', candidateDigest, evidenceDigest: sha('evidence-v1') };
    },
    policy: gameAuthoringPolicy({ maxSteps: 8, maxToolCalls: 8 })
  });
  assert.equal(modelCalls, 2);
  assert.equal(verificationCalls, 1);
  assert.equal(result.status, 'completed');
  assert.equal(result.gameVerification.status, 'passed');
  assert.equal(result.gameVerification.candidateDigest, digest);
  assert.equal(result.gameVerification.milestones[0].result.status, 'passed');
  assert.ok(result.receipts.some(receipt => receipt.name === 'verify_milestone' && receipt.status === 'ok'));
});

test('any workspace edit invalidates earlier milestone passes and forces a fresh verification', async () => {
  let candidateDigest = sha('candidate-before-edit');
  let modelCalls = 0;
  const verificationDigests = [];
  const registry = new ToolRegistry().register({
    name: 'write_file',
    description: 'Apply a scoped source edit in the isolated game workspace.',
    risk: 'write',
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    execute: async () => {
      candidateDigest = sha('candidate-after-edit');
      return { changed: true };
    }
  });
  const model = {
    async complete() {
      modelCalls++;
      if (modelCalls === 2) {
        return { kind: 'tool_calls', calls: [{ name: 'write_file', arguments: { path: 'src/game.gd' } }] };
      }
      return { kind: 'final', text: 'The game is complete.' };
    }
  };
  const result = await runGameAuthoringLoop({
    runId: 'game-run-2', goal: 'Build and improve the game',
    model, registry, authorizeTool: allow, answerPolicy,
    milestones: milestonePlan,
    getCandidateDigest: async () => candidateDigest,
    verifyMilestone: async ({ candidateDigest: digest }) => {
      verificationDigests.push(digest);
      return { status: 'passed', candidateDigest: digest, evidenceDigest: sha('evidence:' + digest) };
    },
    policy: gameAuthoringPolicy({ maxSteps: 12, maxToolCalls: 12 })
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.gameVerification.status, 'passed');
  assert.deepEqual(verificationDigests, [sha('candidate-before-edit'), sha('candidate-after-edit')]);
  assert.equal(result.gameVerification.candidateDigest, candidateDigest);
});

test('a workspace mutation during verification invalidates the result instead of recording a pass', async () => {
  let candidateDigest = sha('candidate-before-check');
  let checks = 0;
  const model = { complete: async () => ({ kind: 'final', text: 'Done.' }) };
  const result = await runGameAuthoringLoop({
    runId: 'game-run-3', goal: 'Verify the game',
    model, registry: new ToolRegistry(), authorizeTool: allow, answerPolicy,
    milestones: milestonePlan,
    getCandidateDigest: async () => candidateDigest,
    verifyMilestone: async ({ candidateDigest: digest }) => {
      checks++;
      if (checks === 1) {
        candidateDigest = sha('candidate-changed-during-check');
      }
      return { status: 'passed', candidateDigest: digest, evidenceDigest: sha('evidence:' + checks) };
    },
    policy: gameAuthoringPolicy({ maxSteps: 10, maxToolCalls: 10 })
  });
  assert.equal(result.status, 'completed');
  assert.equal(checks, 2);
  assert.equal(result.gameVerification.status, 'passed');
  assert.equal(result.gameVerification.candidateDigest, candidateDigest);
});

test('not_run and failed milestones never become a game-authoring pass', async () => {
  const digest = sha('candidate-v1');
  const model = { complete: async () => ({ kind: 'final', text: 'Done.' }) };
  const result = await runGameAuthoringLoop({
    runId: 'game-run-4', goal: 'Verify the game',
    model, registry: new ToolRegistry(), authorizeTool: allow, answerPolicy,
    milestones: milestonePlan,
    getCandidateDigest: async () => digest,
    verifyMilestone: async ({ candidateDigest }) => ({
      status: 'not_run', candidateDigest, reason: 'GODOT_RUNTIME_UNAVAILABLE'
    }),
    policy: gameAuthoringPolicy({ maxSteps: 3, maxToolCalls: 3 })
  });
  assert.notEqual(result.gameVerification.status, 'passed');
  assert.equal(result.gameVerification.milestones[0].result.status, 'not_run');
  assert.notEqual(result.status, 'completed');
});

test('the Director-owned milestone plan rejects duplicate or malformed identifiers', async () => {
  const common = {
    runId: 'game-run-5', goal: 'Build',
    model: { complete: async () => ({ kind: 'final', text: 'Done.' }) },
    registry: new ToolRegistry(), authorizeTool: allow, answerPolicy,
    getCandidateDigest: async () => sha('candidate'),
    verifyMilestone: async ({ candidateDigest }) => ({ status: 'passed', candidateDigest, evidenceDigest: sha('evidence') })
  };
  await assert.rejects(() => runGameAuthoringLoop({ ...common, milestones: [{ id: 'same' }, { id: 'same' }] }), /GAME_AUTHORING_MILESTONE_INVALID/);
  await assert.rejects(() => runGameAuthoringLoop({ ...common, milestones: [] }), /GAME_AUTHORING_MILESTONES_INVALID/);
});
