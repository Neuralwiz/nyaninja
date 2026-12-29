import test from 'node:test';
import assert from 'node:assert/strict';
import { rankMissionTools, focusMissionTools } from '../src/core/mission-tool-focus.mjs';
import { applyAdmittedToolOrdering, candidateAlgorithmRecord, TOOL_ORDERING_CANDIDATES } from '../src/core/adaptive-tool-ordering.mjs';
import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { formatCurrentPlanState } from '../src/core/mission-memory.mjs';

const answerPolicy = { validate: async () => ({ ok: true }), strip: async text => text };
const allow = async () => ({ allowed: true });

const unknownVerifier = {
  name: 'zxq_revision_check',
  capabilities: ['verification.independent'],
  effects: ['verification.run'],
  description: 'Independently check the current revision.',
  risk: 'read'
};

test('a previously unknown verifier is prioritized from declared capabilities after a write', () => {
  const tools = [
    { name: 'incidental_probe', capabilities: ['workspace.read'], effects: ['workspace.read'], description: 'Unrelated catalog entry.' },
    { name: 'project_build', capabilities: ['workspace.build'], effects: ['workspace.build'], description: 'Build the project.' },
    unknownVerifier,
    { name: 'terminal_exec', capabilities: ['process.execute'], effects: ['process.execute'], description: 'Run a command.' }
  ];
  const ranked = rankMissionTools(tools, {
    goal: 'Repair the failing route',
    mission: { plan: [] },
    receipts: [{
      id: 'w1', seq: 1, kind: 'tool', name: 'workspace_write_file', status: 'ok',
      input: { path: 'src/a.mjs' }, output: { path: 'src/a.mjs' }
    }]
  });
  const names = ranked.tools.map(tool => tool.name);
  assert.equal(names.includes('zxq_revision_check'), true);
  assert.ok(
    names.indexOf('zxq_revision_check') < names.indexOf('incidental_probe'),
    'capability-declared verifier must outrank an unrelated reader: ' + names.join(',')
  );
  assert.equal(ranked.ranking.find(row => row.name === 'zxq_revision_check')?.reasons.includes('capability_or_effect_match'), true);
});

test('different tasks produce different work orders without hardcoded specialist names', () => {
  const tools = [
    { name: 'alpha_reader', capabilities: ['workspace.read'], effects: ['workspace.read'], description: 'Read project files.' },
    { name: 'beta_writer', capabilities: ['workspace.write'], effects: ['workspace.write'], description: 'Write project files.' },
    { name: 'gamma_facts', capabilities: ['web.search'], effects: ['network.read'], description: 'Fetch public facts.' },
    { name: 'delta_source', capabilities: ['github.repositories.read'], effects: ['github.read'], description: 'Read repository source.' }
  ];
  const inspect = focusMissionTools(tools, { goal: 'Read the workspace file src/a.mjs' }).map(tool => tool.name);
  const news = focusMissionTools(tools, { goal: 'What is the latest public news?' }).map(tool => tool.name);
  const source = focusMissionTools(tools, { goal: 'Inspect the NyaNinja repository source' }).map(tool => tool.name);
  assert.equal(inspect[0], 'alpha_reader');
  assert.equal(news[0], 'gamma_facts');
  assert.equal(source[0], 'delta_source');
  assert.notDeepEqual(inspect, news);
  assert.notDeepEqual(news, source);
});

test('new observations change ranking of the same catalog', () => {
  const tools = [
    { name: 'alpha_reader', capabilities: ['workspace.read'], effects: ['workspace.read'], description: 'Read project files.' },
    { name: 'beta_builder', capabilities: ['workspace.build'], effects: ['workspace.build'], description: 'Build the project.' },
    unknownVerifier
  ];
  const before = focusMissionTools(tools, {
    goal: 'Repair the failing route',
    receipts: []
  }).map(tool => tool.name);
  const afterWrite = focusMissionTools(tools, {
    goal: 'Repair the failing route',
    receipts: [{
      id: 'w1', kind: 'tool', name: 'workspace_write_file', status: 'ok',
      input: { path: 'src/a.mjs' }, output: { path: 'src/a.mjs' }
    }]
  }).map(tool => tool.name);
  assert.notDeepEqual(before, afterWrite);
  assert.ok(afterWrite.indexOf('zxq_revision_check') < afterWrite.indexOf('alpha_reader'));
});

test('admitted ordering algorithms can be compared on independent capability cases', () => {
  const tools = [
    { name: 'alpha_reader', capabilities: ['workspace.read'], effects: ['workspace.read'], description: 'Read project files.' },
    { name: 'beta_writer', capabilities: ['workspace.write'], effects: ['workspace.write'], description: 'Write project files.' },
    unknownVerifier
  ];
  const options = {
    goal: 'Repair src/a.mjs',
    mission: { plan: [] },
    receipts: [],
    requiredCapabilities: ['workspace.read']
  };
  const baseline = rankMissionTools(tools, options);
  const candidate = TOOL_ORDERING_CANDIDATES.find(item => item.identity === 'adaptive-tool-ordering.dependency');
  const admitted = applyAdmittedToolOrdering(baseline, { ...options, tools }, candidateAlgorithmRecord(candidate));
  assert.equal(baseline.tools.length, tools.length);
  assert.equal((admitted.tools ?? baseline.tools).length, tools.length);
  assert.equal(baseline.tools.every(tool => tools.some(item => item.name === tool.name)), true);
});

test('changed observations reach the model through a compact decision view while schema order stays cache-stable', async () => {
  const registry = new ToolRegistry();
  registry.register({
    name: 'alpha_reader', risk: 'read', description: 'Read a project file.',
    capabilities: ['workspace.read'], effects: ['workspace.read'],
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
    execute: async ({ path }) => ({ path, content: 'before', sha256: 'a'.repeat(64), workspaceRevision: 1 })
  });
  registry.register({
    name: 'beta_writer', risk: 'write', description: 'Write a project file.',
    capabilities: ['workspace.write'], effects: ['workspace.write'],
    inputSchema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'], additionalProperties: false },
    execute: async ({ path, content }) => ({ path, content, status: 'saved' })
  });
  registry.register({
    name: 'zxq_revision_check', risk: 'read', description: 'Independently check the current revision.',
    capabilities: ['verification.independent'], effects: ['verification.run'],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => ({ verification: { independent: true, status: 'passed' } })
  });
  const seen = [];
  let turn = 0;
  const result = await runAgent({
    runId: 'decision-view-observations',
    goal: 'Repair src/a.mjs and verify',
    registry, authorizeTool: allow, answerPolicy, missionMemory: true,
    model: {
      complete: async ({ messages, tools }) => {
        turn++;
        seen.push({
          tools: tools.map(tool => tool.name),
          view: messages.map(message => String(message.content ?? '')).find(text => text.startsWith('CURRENT DECISION VIEW')) ?? null
        });
        if (turn === 1) {
          return { kind: 'tool_calls', calls: [{ id: 'w1', name: 'beta_writer', arguments: { path: 'src/a.mjs', content: 'after' } }] };
        }
        return { kind: 'final', text: 'The write is recorded; verification is still open.' };
      }
    },
    policy: runPolicy({ maxSteps: 4, maxToolCalls: 4 })
  });
  assert.equal(seen.length >= 2, true);
  assert.deepEqual(seen[1].tools, seen[0].tools, 'provider tool schema order stays stable for prompt cache');
  assert.equal(typeof seen[0].view, 'string');
  assert.equal(typeof seen[1].view, 'string');
  assert.notEqual(seen[0].view, seen[1].view, 'new observations must change the model-facing decision view');
  assert.match(seen[1].view, /zxq_revision_check/);
  assert.equal(result.receipts.some(receipt => receipt.kind === 'tool' && receipt.name === 'beta_writer' && receipt.status === 'ok'), true);
});

test('verified sub-goal does not finish a larger mission that still has mandatory open steps', async () => {
  const registry = new ToolRegistry().register({
    name: 'laboratory_verify', description: 'Independent verification', risk: 'read',
    capabilities: ['verification.independent'], effects: ['verification.run'],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => ({ verification: { independent: true, status: 'passed' } })
  });
  let modelCalls = 0;
  const result = await runAgent({
    runId: 'verified-subgoal-continues',
    goal: 'Verify the repair and finish the checkout repair',
    registry, authorizeTool: allow, answerPolicy, missionMemory: true,
    policy: runPolicy({ maxSteps: 8, maxToolCalls: 8, maxOpenPlanContinuations: 6 }),
    model: {
      complete: async () => {
        modelCalls++;
        if (modelCalls === 1) {
          return { kind: 'tool_calls', calls: [
            { id: 'plan-1', name: 'update_plan', arguments: { plan: [
              { title: 'Independent verification', status: 'done' },
              { title: 'Repair the checkout', status: 'pending' }
            ] } },
            { id: 'verify-1', name: 'laboratory_verify', arguments: {} }
          ] };
        }
        if (modelCalls === 2) {
          return { kind: 'final', text: 'Laboratory verification passed, but the checkout repair is still open.' };
        }
        if (modelCalls === 3) {
          return { kind: 'tool_calls', calls: [
            { id: 'plan-2', name: 'update_plan', arguments: { plan: [
              { title: 'Independent verification', status: 'done' },
              { title: 'Repair the checkout', status: 'blocked', note: 'Checkout repair remains outside this verification receipt.' }
            ] } }
          ] };
        }
        return { kind: 'final', text: 'Checkout repair remains blocked after the verified laboratory sub-goal.' };
      }
    }
  });
  assert.ok(modelCalls >= 3, 'mandatory remaining work must continue after a verified sub-goal');
  assert.equal(result.receipts.filter(receipt => receipt.name === 'continue_open_plan' && receipt.status === 'ok').length >= 1, true);
  assert.notEqual(result.reason, 'VERIFIED_WORK_COMPLETE');
});

test('optional plan steps are recognized from the structured optional flag, not title wording', async () => {
  const registry = new ToolRegistry().register({
    name: 'laboratory_verify', description: 'Independent verification', risk: 'read',
    capabilities: ['verification.independent'],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => ({ verification: { independent: true, status: 'passed' } })
  });
  let modelCalls = 0;
  const titledOptional = await runAgent({
    runId: 'linguistic-optional-is-mandatory',
    goal: 'Verify the repair',
    registry, authorizeTool: allow, answerPolicy, missionMemory: true,
    policy: runPolicy({ maxSteps: 6, maxToolCalls: 6 }),
    model: {
      complete: async () => {
        modelCalls++;
        if (modelCalls === 1) {
          return { kind: 'tool_calls', calls: [
            { id: 'plan-1', name: 'update_plan', arguments: { plan: [
              { title: 'Independent verification', status: 'done' },
              { title: 'Next improvement', status: 'pending' }
            ] } },
            { id: 'verify-1', name: 'laboratory_verify', arguments: {} }
          ] };
        }
        if (modelCalls === 2) return { kind: 'final', text: 'Verification passed.' };
        if (modelCalls === 3) {
          return { kind: 'tool_calls', calls: [
            { id: 'plan-2', name: 'update_plan', arguments: { plan: [
              { title: 'Independent verification', status: 'done' },
              { title: 'Next improvement', status: 'skipped', note: 'Not required for this goal.' }
            ] } }
          ] };
        }
        return { kind: 'final', text: 'The remaining titled step was skipped with a reason.' };
      }
    }
  });
  assert.ok(modelCalls >= 3, 'a step titled Next improvement stays mandatory unless optional:true');
  assert.notEqual(titledOptional.reason, 'VERIFIED_WORK_COMPLETE');

  modelCalls = 0;
  const flagged = await runAgent({
    runId: 'structured-optional-can-stop',
    goal: 'Verify the repair',
    registry, authorizeTool: allow, answerPolicy, missionMemory: true,
    policy: runPolicy({ maxSteps: 6, maxToolCalls: 6 }),
    model: {
      complete: async () => {
        modelCalls++;
        if (modelCalls === 1) {
          return { kind: 'tool_calls', calls: [
            { id: 'plan-1', name: 'update_plan', arguments: { plan: [
              { title: 'Independent verification', status: 'done' },
              { title: 'Polish the notes', status: 'pending', optional: true }
            ] } },
            { id: 'verify-1', name: 'laboratory_verify', arguments: {} }
          ] };
        }
        return { kind: 'final', text: 'Independent verification passed. Optional polish can wait.' };
      }
    }
  });
  assert.equal(modelCalls, 2);
  assert.equal(flagged.reason, 'VERIFIED_WORK_COMPLETE');
});

test('a thrown finishGuard is not treated as a missing objection', async () => {
  let turn = 0;
  const result = await runAgent({
    runId: 'finish-guard-throw',
    goal: 'Finish the repair',
    registry: new ToolRegistry(),
    authorizeTool: allow,
    answerPolicy,
    finishGuard: async () => { throw new Error('VERIFIER_UNAVAILABLE'); },
    model: { complete: async () => { turn++; return { kind: 'final', text: 'Done.' }; } },
    policy: runPolicy({ maxSteps: 4 })
  });
  assert.notEqual(result.status, 'completed');
  assert.equal(['blocked', 'failed', 'completed_with_caveat'].includes(result.status), true);
  assert.equal(result.receipts.some(receipt =>
    receipt.name === 'finish_guard' && ['failed', 'blocked', 'unknown'].includes(receipt.status)
  ), true);
  const verification = result.receipts.find(receipt => receipt.name === 'finish_guard');
  assert.notEqual(verification?.output?.status, 'passed');
  assert.notEqual(verification?.status, 'ok');
});

test('plan state preserves blocked and unknown verification instead of collapsing them to not_run', () => {
  const memory = { goal: 'Repair', plan: [{ id: 1, title: 'Verify', status: 'pending' }], nextStep: 'Verify' };
  assert.match(formatCurrentPlanState(memory, { verificationStatus: 'blocked' }), /Independent verification: blocked/);
  assert.match(formatCurrentPlanState(memory, { verificationStatus: 'unknown' }), /Independent verification: unknown/);
  assert.match(formatCurrentPlanState(memory, { verificationStatus: 'failed' }), /Independent verification: failed/);
  assert.match(formatCurrentPlanState(memory, { verificationStatus: 'passed' }), /Independent verification: passed/);
  assert.match(formatCurrentPlanState(memory, { verificationStatus: 'not_run' }), /Independent verification: not_run/);
});
