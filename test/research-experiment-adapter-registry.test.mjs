import test from 'node:test';
import assert from 'node:assert/strict';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { createResearchExperimentAdapterResolver } from '../src/core/research-experiment-adapter-registry.mjs';

const fence = {
  projectId: 'project-1', missionId: 'mission-1', runId: 'run-1',
  attemptId: 'attempt-1', generation: 1, planDigest: 'a'.repeat(64)
};
const inputSchema = {
  type: 'object', properties: { steps: { type: 'integer', minimum: 1, maximum: 100 } },
  required: ['steps'], additionalProperties: false
};
const input = { steps: 12 };

function fixture({ adapterVersion = '2.0.0', verifierVersion = '1.0.0',
  estimateCost = () => 125_000,
  estimateWork = () => ({ adapterId: 'game_world_experiment', workUnits: 24, estimateDigest: 'b'.repeat(64) }),
  verifyWorkEstimate = value => value?.adapterId === 'game_world_experiment' &&
    value?.workUnits === 24 && value?.estimateDigest === 'b'.repeat(64) } = {}) {
  const registry = new ToolRegistry();
  registry.register({ name: 'game_world_experiment', version: adapterVersion,
    description: 'Bounded deterministic world experiment', risk: 'read',
    capabilities: [], effects: [], inputSchema, execute: async value => ({ observed: value.steps }) });
  registry.register({ name: 'mission_research_independent_verify', version: verifierVersion,
    description: 'Independent research result verifier', risk: 'read', capabilities: [], effects: [],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => ({ verdict: 'inconclusive' }) });
  const resolver = createResearchExperimentAdapterResolver({
    registry, estimateCost, costEstimatorId: 'simulation-cost', costEstimatorVersion: '3.1.0',
    maxCostMicroUsd: 500_000, estimateWork, verifyWorkEstimate,
    workEstimatorId: 'bounded-work-units', workEstimatorVersion: '1.0.0'
  });
  return { registry, resolver };
}
function proposal(overrides = {}) {
  return { experimentId: 'experiment-1', fence,
    adapterId: 'game_world_experiment', adapterVersion: '2.0.0',
    verifierId: 'mission_research_independent_verify', verifierVersion: '1.0.0',
    input, ...overrides };
}

test('pins exact adapter, verifier, schema, Mission fence, input and trusted estimated cost', () => {
  const { resolver } = fixture();
  const binding = resolver.resolve(proposal());
  assert.equal(binding.schema, 'nyaninja/research-experiment-adapter-binding/v2');
  assert.equal(binding.adapter.id, 'game_world_experiment');
  assert.equal(binding.adapter.version, '2.0.0');
  assert.equal(binding.verifier.id, 'mission_research_independent_verify');
  assert.equal(binding.verifier.version, '1.0.0');
  assert.equal(binding.fence.missionId, 'mission-1');
  assert.equal(binding.inputDigest.length, 64);
  assert.equal(binding.estimatedCostMicroUsd, 125_000);
  assert.equal(binding.costEstimator.id, 'simulation-cost');
  assert.equal(binding.workEstimate.workUnits, 24);
  assert.equal(binding.workEstimate.adapterId, binding.adapter.id);
  assert.equal(binding.workEstimator.id, 'bounded-work-units');
  assert.equal(binding.workEstimator.version, '1.0.0');
  assert.match(binding.bindingDigest, /^[a-f0-9]{64}$/);
  assert.equal(resolver.verify(binding).ok, true);
});


test('requires a trusted work-estimate verifier whenever work estimation is enabled', () => {
  const registry = new ToolRegistry();
  assert.throws(() => createResearchExperimentAdapterResolver({
    registry, estimateCost: () => 10, estimateWork: () => ({
      adapterId: 'game_world_experiment', workUnits: 1, estimateDigest: 'a'.repeat(64)
    })
  }), /RESEARCH_EXPERIMENT_RESOLVER_DEPENDENCY_INVALID/);
});

test('binds deterministic work units separately from model-cost accounting', () => {
  let costInput, workInput;
  const { resolver } = fixture({
    estimateCost: args => { costInput = args; return 125_000; },
    estimateWork: args => {
      workInput = args;
      return { adapterId: args.adapterId, workUnits: args.input.steps * 2, estimateDigest: 'c'.repeat(64) };
    },
    verifyWorkEstimate: value => value?.adapterId === 'game_world_experiment' &&
      value?.workUnits === 24 && value?.estimateDigest === 'c'.repeat(64)
  });
  const binding = resolver.resolve(proposal());
  assert.equal(binding.estimatedCostMicroUsd, 125_000);
  assert.equal(binding.workEstimate.workUnits, 24);
  assert.notEqual(binding.workEstimate.workUnits, binding.estimatedCostMicroUsd);
  assert.deepEqual(costInput.input, { steps: 12 });
  assert.deepEqual(workInput.input, { steps: 12 });
  assert.equal(resolver.verify(binding).ok, true);
});

test('rejects invalid work estimates before creating an adapter binding', () => {
  for (const estimateWork of [
    () => null,
    () => ({ adapterId: 'another_adapter', workUnits: 1, estimateDigest: 'd'.repeat(64) }),
    () => ({ adapterId: 'game_world_experiment', workUnits: 0, estimateDigest: 'd'.repeat(64) }),
    () => ({ adapterId: 'game_world_experiment', workUnits: 1, estimateDigest: 'not-a-digest' })
  ]) {
    const { resolver } = fixture({ estimateWork, verifyWorkEstimate: () => true });
    assert.throws(() => resolver.resolve(proposal()), /RESEARCH_EXPERIMENT_WORK_ESTIMATE_INVALID/);
  }
  const { resolver } = fixture({ verifyWorkEstimate: () => false });
  assert.throws(() => resolver.resolve(proposal()), /RESEARCH_EXPERIMENT_WORK_ESTIMATE_INVALID/);
});

test('detects changed work estimate and estimator drift during binding verification', () => {
  let units = 24;
  const { resolver } = fixture({
    estimateWork: () => ({ adapterId: 'game_world_experiment', workUnits: units, estimateDigest: 'e'.repeat(64) }),
    verifyWorkEstimate: value => value?.workUnits === units && value?.estimateDigest === 'e'.repeat(64)
  });
  const binding = resolver.resolve(proposal());
  assert.equal(resolver.verify({ ...binding, workEstimate: { ...binding.workEstimate, workUnits: 25 } }).ok, false);
  units = 25;
  assert.equal(resolver.verify(binding).ok, false);
});

test('rejects unknown adapters, version drift and missing verifier', () => {
  const { resolver } = fixture();
  assert.throws(() => resolver.resolve(proposal({ adapterId: 'model_selected_tool' })),
    /RESEARCH_EXPERIMENT_ADAPTER_NOT_PINNED/);
  assert.throws(() => resolver.resolve(proposal({ adapterVersion: '9.9.9' })),
    /RESEARCH_EXPERIMENT_ADAPTER_NOT_PINNED/);
  assert.throws(() => resolver.resolve(proposal({ verifierVersion: '9.9.9' })),
    /RESEARCH_EXPERIMENT_VERIFIER_NOT_PINNED/);
});

test('validates adapter input against the registered schema before estimating cost', () => {
  let estimates = 0;
  const { resolver } = fixture({ estimateCost: () => { estimates++; return 100; } });
  assert.throws(() => resolver.resolve(proposal({ input: { steps: 101 } })),
    /RESEARCH_EXPERIMENT_ADAPTER_INPUT_INVALID/);
  assert.throws(() => resolver.resolve(proposal({ input: { steps: 1, command: 'rm -rf' } })),
    /RESEARCH_EXPERIMENT_ADAPTER_INPUT_INVALID/);
  assert.equal(estimates, 0);
});

test('model-supplied cost claims never override trusted estimator output', () => {
  let received;
  const { resolver } = fixture({ estimateCost: args => { received = args; return 75_000; } });
  const binding = resolver.resolve(proposal({ claimedCostMicroUsd: 0 }));
  assert.equal(binding.estimatedCostMicroUsd, 75_000);
  assert.deepEqual(received.input, { steps: 12 });
});

test('rejects invalid, non-integer and over-ceiling trusted cost estimates', () => {
  for (const estimateCost of [() => 0, () => -1, () => 1.5, () => 500_001, () => Infinity]) {
    const { resolver } = fixture({ estimateCost });
    assert.throws(() => resolver.resolve(proposal()), /RESEARCH_EXPERIMENT_COST_ESTIMATE_INVALID/);
  }
});

test('requires a distinct registered read-only verifier', () => {
  const { resolver } = fixture();
  assert.throws(() => resolver.resolve(proposal({
    verifierId: 'game_world_experiment', verifierVersion: '2.0.0'
  })), /RESEARCH_EXPERIMENT_VERIFIER_MUST_BE_DISTINCT/);
});

test('rejects read-labelled tools that declare side effects', () => {
  const registry = new ToolRegistry();
  registry.register({ name: 'game_world_experiment', version: '2.0.0',
    description: 'Mislabelled side-effecting adapter', risk: 'read',
    capabilities: [], effects: ['network.write'], inputSchema,
    execute: async () => ({}) });
  registry.register({ name: 'mission_research_independent_verify', version: '1.0.0',
    description: 'Verifier', risk: 'read', capabilities: [], effects: [],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => ({}) });
  const resolver = createResearchExperimentAdapterResolver({ registry, estimateCost: () => 10 });
  assert.throws(() => resolver.resolve(proposal()), /RESEARCH_EXPERIMENT_ADAPTER_NOT_PINNED/);
});

test('detects changed input, cost, adapter availability and binding drift', () => {
  const { registry, resolver } = fixture();
  const binding = resolver.resolve(proposal());
  assert.equal(resolver.verify({ ...binding, input: { steps: 13 } }).ok, false);
  assert.equal(resolver.verify({ ...binding, estimatedCostMicroUsd: 1 }).ok, false);
  registry.setAvailability('game_world_experiment', false);
  assert.equal(resolver.verify(binding).ok, false);
});

test('binds proposals to a valid plan and Mission fence', () => {
  const { resolver } = fixture();
  assert.throws(() => resolver.resolve(proposal({ fence: { ...fence, generation: 0 } })),
    /RESEARCH_EXPERIMENT_FENCE_INVALID/);
  assert.throws(() => resolver.resolve(proposal({ fence: { ...fence, planDigest: 'not-a-digest' } })),
    /RESEARCH_EXPERIMENT_FENCE_INVALID/);
});

test('does not execute adapters or verifiers or mint owner permits', () => {
  let executions = 0;
  const registry = new ToolRegistry();
  registry.register({ name: 'game_world_experiment', version: '1.0.0',
    description: 'Simulation', risk: 'read', effects: [], inputSchema,
    execute: async () => { executions++; return {}; } });
  registry.register({ name: 'independent_verifier', version: '1.0.0',
    description: 'Verifier', risk: 'read', effects: [],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => { executions++; return {}; } });
  const resolver = createResearchExperimentAdapterResolver({ registry, estimateCost: () => 10 });
  resolver.resolve(proposal({ adapterVersion: '1.0.0',
    verifierId: 'independent_verifier', verifierVersion: '1.0.0' }));
  assert.equal(executions, 0);
});
