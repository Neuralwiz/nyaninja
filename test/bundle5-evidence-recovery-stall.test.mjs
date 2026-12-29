import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { analyzeMissionTrajectory } from '../src/core/mission-trajectory.mjs';
import { composeMissionIntelligence } from '../src/core/closed-loop-decision.mjs';
import { resolveChatMissionRecovery } from '../src/core/chat-mission-recovery.mjs';
import { classifyExecutionBlocker, buildExecutionRecoveryEnvelope } from '../src/core/execution-recovery.mjs';
import { rankAdaptiveStrategies, observeAdaptiveEnvironment } from '../src/core/adaptive-strategy.mjs';
import { createMissionInertiaController } from '../src/core/mission-inertia-controller.mjs';
import { createProgressLedger, stepHasNewObservation } from '../src/core/progress-ledger.mjs';

const answerPolicy = { validate: async () => ({ ok: true }), strip: async text => text };
const allow = async () => ({ allowed: true });
const calls = (step, ...list) => ({ kind: 'tool_calls', calls: list.map((call, index) => ({ id: 's' + step + '-' + index, ...call })) });

const readReceipt = (path, sha) => ({
  kind: 'tool', name: 'workspace_read_file', status: 'ok', workspaceRevision: 1,
  input: { path }, output: { path, sha256: sha, content: 'body-' + path }
});
const failReceipt = (path, revision = 1) => ({
  kind: 'tool', name: 'workspace_read_file', status: 'failed', workspaceRevision: revision,
  input: { path }, output: { reason: 'SOURCE_READ_FAILED' }
});

test('distinct diagnostic reads that gather new information are not stagnation', () => {
  const receipts = [
    readReceipt('a.mjs', 'a'.repeat(64)),
    readReceipt('b.mjs', 'b'.repeat(64)),
    readReceipt('c.mjs', 'c'.repeat(64)),
    failReceipt('missing-a.mjs'),
    failReceipt('missing-b.mjs'),
    failReceipt('missing-c.mjs')
  ];
  const ledger = createProgressLedger();
  for (const receipt of receipts.slice(0, 3)) {
    const step = ledger.observeStep([receipt]);
    assert.equal(step.progressed, true);
    assert.equal(stepHasNewObservation(step.transitions), true);
  }
  const trajectory = analyzeMissionTrajectory({ receipts: receipts.slice(0, 3) });
  assert.equal(trajectory.stagnation, false);
  assert.equal(trajectory.nextAction, 'observe');
  const failedDiagnosis = analyzeMissionTrajectory({ receipts: receipts.slice(3) });
  assert.equal(failedDiagnosis.stagnation, false);
  assert.notEqual(failedDiagnosis.nextAction, 'change_strategy');
  const intelligence = composeMissionIntelligence({ receipts: receipts.slice(0, 3), stalledSteps: 4 });
  assert.notEqual(intelligence.execute.nextAction, 'change_strategy');
  assert.equal(intelligence.execute.modelChoosesTool, true);
});

test('read-heavy diagnosis is not force-stopped by stall rules', async () => {
  let reads = 0;
  const registry = new ToolRegistry().register({
    name: 'workspace_read_file', description: 'Read a workspace file', risk: 'read',
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
    execute: async ({ path }) => { reads += 1; return { path, content: 'content for ' + path, sha256: path.padEnd(64, '0').slice(0, 64) }; }
  });
  const events = [];
  let turn = 0;
  const model = {
    complete: async ({ tools }) => {
      turn += 1;
      if (tools.length === 0) return { kind: 'final', text: 'Diagnosis stopped too early.' };
      if (turn <= 4) return calls(turn, { name: 'workspace_read_file', arguments: { path: 'src/file-' + turn + '.mjs' } });
      return { kind: 'final', text: 'Read four distinct files and formed a diagnosis.' };
    }
  };
  const result = await runAgent({
    runId: 'read-heavy-diagnosis', goal: 'Diagnose the failure by reading the relevant files',
    model, registry, authorizeTool: allow, answerPolicy, missionMemory: true,
    policy: runPolicy({ maxSteps: 12, maxToolCalls: 12 }),
    onEvent: event => events.push(event)
  });
  assert.equal(result.status, 'completed');
  assert.equal(reads, 4);
  assert.equal(events.some(event => event.type === 'agent.stall_stop'), false);
  assert.equal(result.receipts.some(receipt => receipt.name === 'stall_notice'), false);
});

test('repeated identical failing calls with zero new information still stall and keep idempotency protection', async () => {
  let reads = 0;
  const registry = new ToolRegistry().register({
    name: 'workspace_read_file', description: 'Read a workspace file', risk: 'read',
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
    execute: async () => { reads += 1; throw new Error('SOURCE_READ_FAILED'); }
  });
  const events = [];
  const seen = [];
  let turn = 0;
  const model = {
    complete: async ({ messages, tools }) => {
      turn += 1;
      seen.push(messages.filter(message => message.role === 'system').map(message => message.content).join('\n'));
      if (tools.length === 0) return { kind: 'final', text: 'Blocked: the same read kept failing.' };
      return calls(turn, { name: 'workspace_read_file', arguments: { path: 'src/missing.mjs' } });
    }
  };
  const result = await runAgent({
    runId: 'identical-failure-stall', goal: 'Read the missing file',
    model, registry, authorizeTool: allow, answerPolicy, missionMemory: true,
    policy: runPolicy({ maxSteps: 16, maxToolCalls: 16 }),
    onEvent: event => events.push(event)
  });
  assert.ok(['completed', 'completed_with_caveat'].includes(result.status));
  assert.ok(events.some(event => event.type === 'agent.stall_detected'));
  assert.ok(events.some(event => event.type === 'agent.stall_stop'));
  assert.ok(seen.some(text => /STALL RECOVERY ENVELOPE/.test(text)));
  assert.ok(reads >= 1);
  assert.equal(result.receipts.some(receipt => receipt.output?.reason === 'NEGATIVE_STRATEGY_DISPROVEN' || receipt.output?.reason === 'MISSION_STRATEGY_FROZEN' || receipt.output?.reason === 'TOOL_IDENTICAL_FAILURE_REPEATED'), true);

  const invalidRegistry = new ToolRegistry().register({
    name: 'workspace_read_file', description: 'Read a workspace file', risk: 'read',
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
    execute: async () => ({ path: 'ok' })
  });
  let invalidTurn = 0;
  const invalid = await runAgent({
    runId: 'identical-invalid-replay', goal: 'Read a file',
    registry: invalidRegistry, authorizeTool: allow, answerPolicy,
    model: {
      complete: async () => {
        invalidTurn += 1;
        if (invalidTurn <= 2) return calls(invalidTurn, { name: 'workspace_read_file', arguments: {} });
        return { kind: 'final', text: 'Corrected after the identical invalid call was blocked.' };
      }
    },
    policy: runPolicy({ maxSteps: 4, maxToolCalls: 4 })
  });
  assert.equal(invalid.receipts.filter(receipt => receipt.output?.reason === 'TOOL_ARGUMENTS_INVALID').length, 1);
  assert.equal(invalid.receipts.some(receipt => receipt.output?.reason === 'TOOL_IDENTICAL_FAILURE_REPEATED'), true);
});

test('unknown write outcomes still fail closed and require reconciliation', async () => {
  const registry = new ToolRegistry().register({
    name: 'write_record', description: 'Write a project record', risk: 'write',
    execute: async () => { throw new Error('TOOL_TIMEOUT_UNKNOWN'); }
  });
  const result = await runAgent({
    runId: 'bundle5-unknown-write', goal: 'Store a record', registry, authorizeTool: allow, answerPolicy,
    model: { complete: async () => ({ kind: 'tool_calls', calls: [{ name: 'write_record', arguments: {} }] }) },
    policy: runPolicy({ maxSteps: 1 })
  });
  const decision = result.receipts.find(row => row.name === 'closed_loop.decision');
  assert.equal(decision?.output?.execute?.nextAction, 'reconcile');
  assert.equal(decision?.output?.execute?.retryAllowed, false);
  const intelligence = composeMissionIntelligence({
    receipts: [{ id: 'tool-unknown', kind: 'tool', name: 'write_record', status: 'unknown', output: { effectRisk: 'write' } }]
  });
  assert.equal(intelligence.execute.nextAction, 'reconcile');
  assert.equal(intelligence.execute.retryAllowed, false);
});

test('a new owner message while a non-conflicting paused run exists starts a fresh turn', () => {
  const paused = [
    { type: 'mission.accepted', payload: { goal: 'Build a model' } },
    { type: 'mission.agent_run_started', payload: { runId: 'run-stable' } },
    { type: 'mission.agent_run_completed', payload: { runId: 'run-stable', status: 'blocked', reason: 'COST_CEILING_EXCEEDED' } },
    { type: 'mission.assistant_response', payload: { runId: 'run-stable', message: 'Budget paused', status: 'blocked', reason: 'COST_CEILING_EXCEEDED' } }
  ];
  assert.deepEqual(resolveChatMissionRecovery(paused, 'Build a model'), { status: 'resume', runId: 'run-stable' });
  assert.deepEqual(resolveChatMissionRecovery(paused, 'fortsätt', { continuation: true }), { status: 'resume', runId: 'run-stable', continuation: true });
  const next = resolveChatMissionRecovery(paused, 'Start a different sketch');
  assert.equal(next.status, 'fresh');
  assert.equal(next.runId, null);
  assert.equal(next.pausedRunId, 'run-stable');
  assert.deepEqual(resolveChatMissionRecovery([
    { type: 'mission.accepted', payload: { goal: 'Transfer funds' } },
    { type: 'mission.agent_run_started', payload: { runId: 'run-ambiguous' } },
    { type: 'mission.agent_run_completed', payload: { runId: 'run-ambiguous', status: 'unknown' } }
  ], 'Start a different sketch'), { status: 'blocked', reason: 'MISSION_RUN_OUTCOME_UNKNOWN' });
});

test('recovery classification and ranking stay evidence-based without a numeric score game', () => {
  assert.equal(classifyExecutionBlocker({ code: 'WORKSPACE_INDEX_TIMEOUT' }).category, 'transient_failure');
  assert.equal(classifyExecutionBlocker({ code: 'ASSET_PIPELINE_NOT_READY' }).category, 'capability_unavailable');
  assert.equal(classifyExecutionBlocker({ code: 'SOMETHING_UNKNOWN' }).category, 'unclassified_failure');
  const envelope = buildExecutionRecoveryEnvelope({
    toolName: 'workspace_read_file',
    diagnosis: classifyExecutionBlocker({ code: 'WORKSPACE_INDEX_TIMEOUT', toolName: 'workspace_read_file' })
  });
  assert.equal(envelope.model_chooses_tool, true);
  assert.equal(envelope.category, 'transient_failure');

  const registry = new ToolRegistry();
  registry.register({ name: 'browser_read', description: 'Read page', risk: 'read', capabilities: ['web.read'], effects: ['observe.page'], execute: async () => ({}) });
  registry.register({ name: 'browser_extract', description: 'Extract page', risk: 'read', capabilities: ['web.read'], effects: ['observe.page'], execute: async () => ({}) });
  const decision = rankAdaptiveStrategies({
    environment: observeAdaptiveEnvironment({ registry }),
    registry, failedToolName: 'browser_read',
    diagnosis: { category: 'transient_failure', stopCurrentPath: false },
    failedStatus: 'failed'
  });
  assert.equal(decision.selected.toolName, 'browser_extract');
  assert.equal(decision.selected.rank, 1);
  assert.equal(Object.hasOwn(decision.selected, 'score'), false);
});

test('inertia freeze lifts when revision or arguments change and still blocks identical replay', () => {
  const controller = createMissionInertiaController(null, {
    windowMs: 60000, halfLifeMs: 60000, deepThreshold: 1, freezeThreshold: 2, freezeDurationMs: 30000
  });
  const failure = {
    tool: 'terminal_exec', transition: 'STAGNATED', failure: 'TEST_FAILURE',
    actionFingerprint: 'a'.repeat(64), fingerprint: 'b'.repeat(64), scope: '1:env-a:'
  };
  controller.observe({ transitions: [failure], nowMs: 1000 });
  controller.observe({ transitions: [failure], nowMs: 1001 });
  assert.equal(controller.getActionFreeze('terminal_exec', 'a'.repeat(64), 1002, '1:env-a:')?.failure, 'TEST_FAILURE');
  assert.equal(controller.getActionFreeze('terminal_exec', 'a'.repeat(64), 1002, '2:env-a:'), null);
  assert.equal(controller.getActionFreeze('terminal_exec', 'c'.repeat(64), 1002, '1:env-a:'), null);
});
