import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSystemSelfModel, formatSystemSelfModel } from '../src/core/system-self-model.mjs';
import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';

const answerPolicy = { validate: async () => ({ ok: true }), strip: async text => text };
const allow = async () => ({ allowed: true });

function registryFixture() {
  return new ToolRegistry()
    .register({
      name: 'read_project',
      version: '2.1.0',
      description: 'Read project files.',
      risk: 'read',
      capabilities: ['project.read'],
      effects: ['workspace.read'],
      execute: async () => ({ ok: true })
    })
    .register({
      name: 'publish_site',
      description: 'Publish an external site.',
      risk: 'external',
      capabilities: ['site.publish'],
      effects: ['network.write'],
      approvalPolicy: 'always',
      execute: async () => ({ ok: true })
    })
    .register({
      name: 'disabled_probe',
      description: 'Disabled probe.',
      risk: 'read',
      availability: false,
      execute: async () => ({ ok: true })
    });
}

test('self-model reports actual tool availability separately from authorization', () => {
  const registry = registryFixture();
  const model = buildSystemSelfModel({
    runId: 'run-self-model',
    model: { provider: 'xai-responses', name: 'grok-4.7' },
    registry,
    toolCapabilities: ['project.read'],
    missionMemory: true,
    missionIdentity: { projectId: 'project-1', missionId: 'mission-1' },
    journal: { runId: 'run-self-model', entries: [
      { kind: 'tool', name: 'read_project', status: 'ok' },
      { kind: 'tool', name: 'publish_site', status: 'blocked' },
      { kind: 'tool', name: 'browser_run', status: 'unknown' }
    ] },
    policy: runPolicy({ maxSteps: 7, maxToolCalls: 9, maxRunMs: 12000 }),
    specialists: [
      { id: 'skeptic', role: 'skeptic', focus: 'Challenge assumptions and find counterexamples.', mode: 'read_only_challenge' },
      { id: 'architect', role: 'architect', focus: 'Review architecture and dependencies.', mode: 'read_only_challenge' }
    ],
    workerProfiles: [{
      id: 'researcher', version: '1.0.0', role: 'Research specialist',
      description: 'Collects source-bound facts.', mode: 'mission_worker', maxRisk: 'read',
      capabilities: [{ id: 'research', version: '1.0.0' }], permissions: ['web.read'],
      workspaceScope: 'none', independentReviewRequired: true
    }]
  });
  assert.equal(model.identity.name, 'NyaNinja');
  assert.deepEqual(model.identity.activeModel, { provider: 'xai-responses', name: 'grok-4.7' });
  assert.equal(model.run.workspaceRevision, null, 'an unobserved workspace revision stays explicitly unknown');
  assert.equal(model.tools.available.length, 1);
  assert.equal(model.tools.available[0].name, 'read_project');
  assert.equal(model.tools.unavailable.find(item => item.name === 'publish_site').reasons[0], 'capability_not_enabled_for_run');
  assert.equal(model.tools.unavailable.find(item => item.name === 'disabled_probe').reasons[0], 'registry_unavailable');
  assert.equal(model.tools.available[0].approval, 'trusted_policy_decides');
  assert.equal(model.missionExecution.enabled, false);
  assert.equal(model.specialists.entries[0].writeAuthority, false);
  assert.equal(model.specialists.entries[0].focus, 'Challenge assumptions and find counterexamples.');
  assert.equal(model.bots.configuredCount, 1);
  assert.equal(model.bots.profiles[0].id, 'researcher');
  assert.equal(model.bots.profiles[0].maxRisk, 'read');
  assert.equal(model.bots.profiles[0].workspaceScope, 'none');
  assert.equal(model.bots.profiles[0].executionStatus, 'blocked');
  assert.ok(model.bots.profiles[0].blockers.includes('commit_or_execute_capability_not_ready'));
  assert.equal(model.journal.statusCounts.blocked, 1);
  assert.equal(model.journal.statusCounts.unknown, 1);
  assert.equal(model.budgets.maxSteps, 7);
  assert.match(formatSystemSelfModel(model), /trusted authorizer rechecks every call/);
});

test('mission DAG is described only when the exact executor path is available', () => {
  const registry = new ToolRegistry()
    .register({ name: 'mission_commit_plan', description: 'Commit plan', risk: 'write', capabilities: ['mission.plan.commit'], execute: async () => ({}) })
    .register({ name: 'mission_execute_committed', description: 'Execute plan', risk: 'write', capabilities: ['mission.execute'], execute: async () => ({}) });
  const model = buildSystemSelfModel({
    runId: 'mission-self-model',
    registry,
    toolCapabilities: ['mission.plan.commit', 'mission.execute'],
    missionMemory: true,
    missionIdentity: { projectId: 'project-1', missionId: 'mission-1' },
    missionExecutionCatalog: [{
      capabilityId: 'project.inspect',
      capabilityVersion: '1.0.0',
      toolName: 'inspect_project',
      toolVersion: '1.0.0',
      verifierToolName: 'verify_project',
      verifierToolVersion: '1.0.0',
      inputSchema: { type: 'object' }
    }],
    workerProfiles: [{
      id: 'researcher', version: '1.0.0', role: 'Research specialist',
      description: 'Collects source-bound facts.', mode: 'mission_worker',
      maxRisk: 'read', capabilities: [{ id: 'project.inspect', version: '1.0.0' }],
      permissions: ['project.read'], workspaceScope: 'none', independentReviewRequired: true
    }]
  });
  assert.equal(model.missionExecution.enabled, true);
  assert.equal(model.missionExecution.verifiedBindings[0].capability.id, 'project.inspect');
  assert.equal(model.bots.profiles[0].executionStatus, 'ready');
  assert.equal(model.bots.profiles[0].toolBindings[0].executor.name, 'inspect_project');
  assert.equal(model.bots.profiles[0].toolBindings[0].verifier.name, 'verify_project');
});

test('self-model carries a bounded, current Mission working-memory snapshot', () => {
  const model = buildSystemSelfModel({
    runId: 'working-memory-model',
    registry: registryFixture(),
    workingMemory: {
      goal: 'Repair the failing build without repeating completed work.',
      plan: [
        { id: 1, title: 'Inspect the failure', status: 'done' },
        { id: 2, title: 'Patch the root cause', status: 'in_progress', note: 'Only change the isolated workspace.' }
      ],
      findings: [{ text: 'The failure is caused by a stale generated manifest.', receipts: ['r-001'] }],
      nextStep: 'Run the independent regression suite.',
      updates: 3,
      step: 4, maxSteps: 12, toolCalls: 7, maxToolCalls: 24, remainingRunMs: 45000
    }
  });
  assert.equal(model.workingMemory.goal, 'Repair the failing build without repeating completed work.');
  assert.deepEqual(model.workingMemory.plan.map(item => item.status), ['done', 'in_progress']);
  assert.equal(model.workingMemory.findings[0].text, 'The failure is caused by a stale generated manifest.');
  assert.deepEqual(model.workingMemory.findings[0].receipts, ['r-001']);
  assert.equal(model.workingMemory.nextStep, 'Run the independent regression suite.');
  assert.deepEqual(model.workingMemory.turn, {
    step: 4, maxSteps: 12, toolCalls: 7, maxToolCalls: 24, remainingRunMs: 45000
  });
  assert.match(formatSystemSelfModel(model), /workingMemory/);
});

test('agent refreshes operational context with current Mission state and new receipts each turn', async () => {
  const registry = new ToolRegistry().register({
    name: 'inspect_once', version: '1.0.0', description: 'Inspect one bounded fact.',
    risk: 'read', capabilities: ['project.read'], execute: async () => ({ fact: 'observed' })
  });
  const snapshots = [];
  let turn = 0;
  const result = await runAgent({
    runId: 'self-model-refresh-run',
    goal: 'Inspect one fact and report it.',
    model: { provider: 'test', model: 'test-model', complete: async ({ messages }) => {
      const message = messages.find(item => item.role === 'system' &&
        typeof item.content === 'string' &&
        item.content.startsWith('NYANINJA OPERATIONAL SELF-MODEL'));
      assert.ok(message);
      const start = message.content.indexOf('{');
      const end = message.content.indexOf('\\nUse this');
      snapshots.push(JSON.parse(message.content.slice(start, end)));
      turn++;
      return turn === 1
        ? { kind: 'tool_calls', calls: [{ id: 'inspect-once', name: 'inspect_once', arguments: {} }] }
        : { kind: 'final', text: 'The fact was observed.' };
    } },
    registry, toolCapabilities: ['project.read'], missionMemory: true,
    missionIdentity: { projectId: 'project-1', missionId: 'mission-1' },
    authorizeTool: allow, answerPolicy
  });
  assert.equal(result.status, 'completed');
  assert.equal(snapshots.length, 2);
  assert.equal(snapshots[0].workingMemory.turn.step, 1);
  assert.equal(snapshots[1].workingMemory.turn.step, 2);
  assert.equal(snapshots[1].workingMemory.turn.toolCalls, 1);
  assert.ok(snapshots[1].journal.receiptCount > snapshots[0].journal.receiptCount);
  assert.notEqual(snapshots[1].digest, snapshots[0].digest);
});

test('agent receives a refreshed self-model in its actual first model context', async () => {
  let received = null;
  const registry = registryFixture();
  const result = await runAgent({
    runId: 'self-model-agent-run',
    goal: 'Explain what tools are available.',
    model: { provider: 'xai-responses', model: 'grok-4.7', complete: async input => {
      received = input.messages;
      return { kind: 'final', text: 'I can read project files when the trusted policy authorizes it.' };
    } },
    registry,
    toolCapabilities: ['project.read'],
    workerProfiles: [{
      id: 'researcher', version: '1.0.0', role: 'Research specialist',
      description: 'Collects source-bound facts.', mode: 'mission_worker', maxRisk: 'read',
      capabilities: [{ id: 'research', version: '1.0.0' }], permissions: ['web.read'],
      workspaceScope: 'none', independentReviewRequired: true
    }],
    authorizeTool: allow,
    answerPolicy
  });
  assert.equal(result.status, 'completed');
  const selfModelReceipt = result.receipts.find(receipt => receipt.name === 'system.self_model_snapshot' && receipt.status === 'completed');
  assert.ok(selfModelReceipt);
  assert.equal(selfModelReceipt.output.botProfileCount, 1);
  const message = received.find(item => item.role === 'system' &&
    typeof item.content === 'string' &&
    item.content.startsWith('NYANINJA OPERATIONAL SELF-MODEL'));
  assert.ok(message);
  assert.match(message.content, /read_project/);
  assert.match(message.content, /\"activeModel\":\{\"provider\":\"xai-responses\",\"name\":\"grok-4.7\"\}/);
  assert.match(message.content, /researcher/);
  assert.match(message.content, /mission_worker/);
  assert.match(message.content, /trusted authorizer/);
  assert.equal(received.at(-1).role, 'user');
});
