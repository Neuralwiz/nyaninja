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
      availabilityReason: 'BROWSER_BINDING_MISSING',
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
  assert.equal(model.tools.unavailable.find(item => item.name === 'disabled_probe').availabilityReason, 'BROWSER_BINDING_MISSING');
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
  assert.equal(received.find(item => item.role === 'user')?.role, 'user');
  assert.match(String(received.find(item => String(item.content ?? '').startsWith('MISSION INTELLIGENCE'))?.content ?? ''), /^MISSION INTELLIGENCE/);
});


test('shared system context packet gives the Operator four consistent evidence-bound views', async () => {
  const { createNyaNinjaRuntime } = await import('../src/core/runtime.mjs');
  const runtime = createNyaNinjaRuntime({ runId: 'system-context-runtime' });
  const graph = runtime.getCapabilityGraph();
  const model = buildSystemSelfModel({
    runId: 'system-context-model', registry: registryFixture(),
    capabilityGraph: graph
  });
  const packet = model.systemContext;
  assert.equal(packet.schema, 'nyaninja/system-context-packet/v1');
  assert.equal(packet.source.digest, graph.digest);
  assert.equal(packet.authority, 'descriptive_only');
  assert.equal(packet.permissionsChanged, false);
  assert.equal(packet.execution, 'not_performed');
  assert.ok(packet.structureMap.some(item => item.id === 'agent-loop'));
  assert.ok(packet.structureMap.some(item => item.id === 'progress-ledger'));
  assert.ok(packet.flowMap.some(edge => edge.from.capability === 'agent-loop'));
  assert.ok(packet.capabilityMap.some(item => item.id === 'mission-inertia'));
  assert.equal(packet.integrityMap.missingRequiredInputCount, 3);
  assert.equal(packet.integrityMap.totalMissingRequiredInputCount, 3);
  assert.ok(packet.integrityMap.isolatedCapabilityIds.includes('gameplay-reality-feedback'));
  assert.match(formatSystemSelfModel(model), /"systemContext":\{"schema":"nyaninja\/system-context-packet\/v1"/);
});

test('system context packet rejects graph tampering and reports unknown focus IDs', async () => {
  const { createNyaNinjaRuntime } = await import('../src/core/runtime.mjs');
  const runtime = createNyaNinjaRuntime({ runId: 'system-context-integrity' });
  const graph = runtime.getCapabilityGraph();
  assert.throws(() => buildSystemSelfModel({
    runId: 'tampered-context', registry: registryFixture(),
    capabilityGraph: { ...graph, digest: '0'.repeat(64) }
  }), /SYSTEM_CONTEXT_PACKET_GRAPH_DIGEST_INVALID/);
  const model = buildSystemSelfModel({
    runId: 'unknown-focus-context', registry: registryFixture(),
    capabilityGraph: graph,
    systemContextFocusCapabilityIds: ['does-not-exist']
  });
  assert.deepEqual(model.systemContext.scope.unknownFocusCapabilityIds, ['does-not-exist']);
  const focused = buildSystemSelfModel({
    runId: 'focused-context', registry: registryFixture(),
    capabilityGraph: graph,
    systemContextFocusCapabilityIds: ['agent-loop']
  }).systemContext;
  const focusedIds = focused.structureMap.map(item => item.id);
  assert.equal(focused.scope.mode, 'focused_with_neighbors');
  assert.ok(focusedIds.includes('mission-inertia'));
  assert.ok(!focusedIds.includes('gameplay-reality-feedback'));
  assert.equal(focused.integrityMap.missingRequiredInputCount, 0);
  assert.equal(focused.integrityMap.totalMissingRequiredInputCount, 3);
});


test('runtime injects the shared context packet into the first actual model turn', async () => {
  const { createNyaNinjaRuntime } = await import('../src/core/runtime.mjs');
  const runtime = createNyaNinjaRuntime({ runId: 'system-context-agent-injection' });
  let received = null;
  const result = await runtime.runAgent({
    runId: 'system-context-agent-injection',
    goal: 'Explain how the agent loop connects to progress feedback.',
    registry: registryFixture(),
    authorizeTool: allow,
    answerPolicy,
    model: {
      provider: 'test',
      model: 'context-test',
      complete: async input => {
        received = input.messages;
        return { kind: 'final', text: 'The shared context packet is present.' };
      }
    }
  });
  assert.equal(result.status, 'completed');
  const contextReceipt = result.receipts.find(receipt => receipt.name === 'system.self_model_snapshot');
  assert.ok(contextReceipt?.input.systemContextDigest);
  assert.equal(contextReceipt.output.systemContextCapabilityCount, 11);
  assert.equal(contextReceipt.output.systemContextConnectionCount, 14);
  const message = received.find(item => item.role === 'system' &&
    typeof item.content === 'string' && item.content.startsWith('NYANINJA OPERATIONAL SELF-MODEL'));
  assert.ok(message);
  assert.match(message.content, /descriptive_only/);
  assert.match(message.content, /gameplay-reality-feedback/);
  assert.match(message.content, /omitted_for_operational_context|system-context-packet\/v1/);
});

test('observation priorities retain global gaps even when the context focuses elsewhere', async () => {
  const { createNyaNinjaRuntime } = await import('../src/core/runtime.mjs');
  const { buildSystemContextPacket } = await import('../src/core/system-context-packet.mjs');
  const graph = createNyaNinjaRuntime({ runId: 'observation-focus' }).getCapabilityGraph();
  const packet = buildSystemContextPacket({
    capabilityGraph: graph, focusCapabilityIds: ['mission-inertia'], maxCapabilities: 1
  });
  assert.deepEqual(packet.structureMap.map(item => item.id), ['mission-inertia']);
  assert.equal(packet.integrityMap.totalMissingRequiredInputCount, 3);
  assert.equal(packet.observationPriorities.authority, 'descriptive_only');
  assert.equal(packet.observationPriorities.runtimeImpact, 'not_verified');
  const gap = packet.observationPriorities.entries.find(item => item.capabilityId === 'gameplay-reality-feedback');
  assert.ok(gap);
  assert.ok(gap.reasons.includes('required_input_unconnected'));
  assert.equal(gap.missingInputs.length, 3);
});

test('runtime delivers observation priorities to the actual model request without granting authority', async () => {
  const { createNyaNinjaRuntime } = await import('../src/core/runtime.mjs');
  const runtime = createNyaNinjaRuntime({ runId: 'observation-agent' });
  let packet;
  const result = await runtime.runAgent({
    runId: 'observation-agent', goal: 'Inspect structural gaps.',
    registry: registryFixture(), authorizeTool: allow, answerPolicy,
    model: { provider: 'test', model: 'observation-test', complete: async ({ messages }) => {
      const message = messages.find(item => item.role === 'system' &&
        item.content.startsWith('NYANINJA OPERATIONAL SELF-MODEL'));
      assert.ok(message);
      const json = message.content.slice(message.content.indexOf('{')).split('\nUse this as')[0];
      packet = JSON.parse(json).systemContext;
      return { kind: 'final', text: 'Structural observations received.' };
    } }
  });
  assert.equal(result.status, 'completed');
  assert.ok(packet.observationPriorities.entries.some(item =>
    item.capabilityId === 'gameplay-reality-feedback' &&
    item.reasons.includes('required_input_unconnected')));
  assert.equal(packet.authority, 'descriptive_only');
  assert.equal(packet.observationPriorities.runtimeImpact, 'not_verified');
});

test('subsequent model requests see fresh registry and receipt observations with matching journal digests', async () => {
  const registry = new ToolRegistry();
  let executions = 0;
  registry.register({ name: 'read_project', description: 'Read project', risk: 'read',
    capabilities: ['project.read'], execute: async () => {
      executions++;
      registry.setAvailability('read_project', false, 'TOOL_RUNTIME_UNAVAILABLE');
      return { changed: true };
    } });
  const seen = [], toolMapDigests = [];
  const result = await runAgent({ runId: 'live-observations', goal: 'Inspect project', registry,
    authorizeTool: allow, answerPolicy, toolCapabilities: ['project.read'],
    model: { complete: async ({ messages, tools }) => {
      const snapshots = messages.filter(message => message.role === 'system' &&
        message.content.startsWith('NYANINJA OPERATIONAL SELF-MODEL'));
      assert.ok(snapshots.length >= 1);
      const snapshot = JSON.parse(snapshots.at(-1).content.slice(snapshots.at(-1).content.indexOf('{')).split('\nUse this as')[0]);
      seen.push(snapshot);
      const mapMessage = messages.findLast(message => message.role === 'system' && message.content.startsWith('CURRENT RUNTIME TOOL MAP'));
      const map = JSON.parse(mapMessage.content.slice(mapMessage.content.indexOf('{')));
      assert.deepEqual(map.availableToolNames, tools.map(tool => tool.name).sort());
      toolMapDigests.push(map.digest);
      if (seen.length === 1) {
        assert.equal(snapshot.journal.receiptCount, 0);
        assert.ok(snapshot.tools.available.some(tool => tool.name === 'read_project'));
        return { kind: 'tool_calls', calls: [{ name: 'read_project', arguments: {} }] };
      }
      assert.ok(snapshot.journal.recentOutcomes.some(entry => entry.kind === 'tool' && entry.name === 'read_project' && entry.status === 'ok'));
      assert.ok(snapshot.tools.unavailable.some(tool => tool.name === 'read_project'));
      assert.ok(!tools.some(tool => tool.name === 'read_project'));
      return { kind: 'final', text: 'Read completed; tool no longer available.' };
    } }
  });
  assert.equal(result.status, 'completed');
  assert.equal(executions, 1);
  assert.equal(seen.length, 2);
  assert.notEqual(seen[0].digest, seen[1].digest);
  const snapshots = result.receipts.filter(receipt => receipt.name === 'system.self_model_snapshot');
  assert.equal(snapshots.length, 1, 'refresh uses existing model receipts, not a second journal stream');
  assert.equal(snapshots[0].input.digest, seen[0].digest);
  assert.deepEqual(result.receipts.filter(receipt => receipt.kind === 'model' && receipt.name === 'complete')
    .map(receipt => receipt.input.selfModelDigest), seen.map(snapshot => snapshot.digest));
  assert.deepEqual(result.receipts.filter(receipt => receipt.kind === 'model' && receipt.name === 'complete')
    .map(receipt => receipt.input.toolMapDigest), toolMapDigests);
  assert.equal(await result.journal.verify(), true);
});

test('answer repair receives fresh observations without enabling tools', async () => {
  const seen = [];
  const result = await runAgent({ runId: 'repair-observations', goal: 'Inspect project', registry: registryFixture(),
    authorizeTool: allow,
    answerPolicy: { validate: async candidate => ({ ok: candidate === 'Corrected', violations: ['UNSUPPORTED'] }), strip: async text => text },
    model: { complete: async ({ messages, tools }) => {
      const snapshotMessage = messages.findLast(message => message.role === 'system' && message.content.startsWith('NYANINJA OPERATIONAL SELF-MODEL'));
      const snapshot = JSON.parse(snapshotMessage.content.slice(snapshotMessage.content.indexOf('{')).split('\nUse this as')[0]);
      seen.push(snapshot);
      if (seen.length === 1) return { kind: 'final', text: 'Unsupported' };
      assert.equal(tools.length, 0);
      const runtimeMap = messages.findLast(message => message.role === 'system' && message.content.startsWith('CURRENT RUNTIME TOOL MAP'));
      assert.deepEqual(JSON.parse(runtimeMap.content.slice(runtimeMap.content.indexOf('{'))).availableToolNames, []);
      assert.ok(snapshot.journal.recentOutcomes.some(entry => entry.kind === 'model' && entry.name === 'complete'));
      return { kind: 'final', text: 'Corrected' };
    } }
  });
  assert.equal(result.status, 'completed_with_caveat');
  assert.equal(result.answer, 'Corrected');
  assert.equal(seen.length, 2);
  assert.equal(result.receipts.find(receipt => receipt.name === 'answer_repair').input.selfModelDigest, seen[1].digest);
});


test('compact operational context preserves identity and tool authority without the architecture map', async () => {
  const { createNyaNinjaRuntime } = await import('../src/core/runtime.mjs');
  const graph = createNyaNinjaRuntime({ runId: 'compact-context' }).getCapabilityGraph();
  const model = buildSystemSelfModel({
    runId: 'compact-context', registry: registryFixture(),
    toolCapabilities: ['project.read'], capabilityGraph: graph
  });
  const full = formatSystemSelfModel(model);
  const compact = formatSystemSelfModel(model, { compact: true });
  assert.ok(compact.length < full.length);
  assert.ok(compact.includes(model.digest));
  assert.ok(compact.includes('read_project'));
  assert.ok(compact.includes('trusted authorizer'));
  assert.ok(compact.includes('omitted_for_operational_context'));
  assert.ok(!compact.includes('"structureMap":'));
  const omitted = formatSystemSelfModel(model, { compact: true, omitUnavailable: true });
  assert.ok(omitted.length < compact.length);
  assert.ok(omitted.includes('omitted_for_operational_context'));
  assert.ok(omitted.includes('read_project'));
  assert.ok(!omitted.includes('publish_site'));
  assert.equal(formatSystemSelfModel(model), full, 'projection must not mutate durable self-model');
  const decision = formatSystemSelfModel(model, { compact: true, omitUnavailable: true, decision: true });
  assert.ok(decision.length < omitted.length);
  assert.ok(decision.includes('decision_local_names_only'));
  assert.ok(decision.includes('read_project'));
  assert.equal(formatSystemSelfModel(model), full, 'decision projection must not mutate durable self-model');
});
