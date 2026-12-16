import test from 'node:test';
import assert from 'node:assert/strict';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { planAutonomousResearch } from '../src/reality/autonomous-research-loop.mjs';
import { createResearchExperimentExecutor, verifyResearchExperimentExecutionReceipt } from '../src/reality/research-experiment-adapters.mjs';

const plan = planAutonomousResearch({
  question: 'Does the declared offline candidate preserve thermal margin?',
  hypotheses: [
    { id: 'baseline', claim: 'Baseline remains within the envelope.', rationale: 'Reference case.',
      predictions: ['Margin remains positive.'], falsifiers: ['Margin becomes negative.'], evidenceRefs: ['sensor'] },
    { id: 'candidate', claim: 'Candidate improves margin.', rationale: 'Alternative configuration.',
      predictions: ['Margin improves.'], falsifiers: ['No improvement is observed.'], evidenceRefs: ['sensor'] }
  ],
  experiments: [{ id: 'offline-test', question: 'Measure candidate thermal margin.',
    discriminates: ['baseline','candidate'], method: 'Run deterministic offline model.',
    requiredEvidence: ['calibrated sensor trace'],
    acceptanceCriteria: [{ metric: 'thermal_margin', operator: 'gte', threshold: 5, unit: 'C' }],
    falsification: 'Margin below threshold.', costUnits: 2, executionClass: 'offline' }],
  evidence: [{ id: 'sensor', kind: 'measurement', description: 'Calibrated sensor trace',
    status: 'measured', sourceRef: 'dataset:calibrated-01' }],
  budget: { maxExperiments: 1, maxCostUnits: 2 }
});

function registryWith({ risk = 'read', effects = [], estimateCost = () => 1,
  observations = [{ metric: 'thermal_margin', value: 6, unit: 'C', evidenceRef: 'sensor' }] } = {}) {
  const registry = new ToolRegistry();
  registry.register({
    name: 'offline_thermal_sim', version: '1.0.0', description: 'Deterministic offline thermal simulation.',
    risk, effects, inputSchema: { type: 'object', properties: { scenario: { type: 'string' } },
      required: ['scenario'], additionalProperties: false },
    researchAdapter: { id: 'thermal-sim', version: '1.0.0', executionClass: 'offline',
      verifierId: 'independent-criteria-v1', maxCostUnits: 2, estimateCost },
    execute: async () => ({ observations })
  });
  return registry;
}

test('executes a selected offline adapter and emits independently verified evidence receipt', async () => {
  const events = [];
  const executor = createResearchExperimentExecutor({ registry: registryWith(), emit: event => events.push(event) });
  const receipt = await executor.execute({ plan, experimentId: 'offline-test',
    toolName: 'offline_thermal_sim', arguments: { scenario: 'dust-event-extended' },
    evaluatorId: 'independent-evaluator-v1' });
  assert.equal(receipt.status, 'observed');
  assert.equal(receipt.verification.verdict, 'criteria_satisfied');
  assert.equal(verifyResearchExperimentExecutionReceipt(receipt), true);
  assert.equal(events[0].type, 'mission.research_experiment_executed');
  assert.equal(events[0].receiptSha256, receipt.receiptSha256);
  assert.equal(verifyResearchExperimentExecutionReceipt({ ...receipt, estimatedCostUnits: 99 }), false);
});

test('refuses physical, external, write-capable and unselected experiments before execution', async () => {
  const executor = createResearchExperimentExecutor({ registry: registryWith({ risk: 'external' }), emit: () => {} });
  await assert.rejects(() => executor.execute({ plan, experimentId: 'offline-test',
    toolName: 'offline_thermal_sim', arguments: { scenario: 'x' }, evaluatorId: 'evaluator' }),
    /RESEARCH_OFFLINE_ADAPTER_UNAVAILABLE/);
  await assert.rejects(() => executor.execute({ plan: { ...plan, experimentPlan: { ...plan.experimentPlan, selected: [] } },
    experimentId: 'offline-test', toolName: 'offline_thermal_sim', arguments: { scenario: 'x' }, evaluatorId: 'evaluator' }),
    /RESEARCH_EXECUTION_INPUT_INVALID/);
});

test('enforces schema and declared cost ceilings before invoking an adapter', async () => {
  let invoked = false;
  const registry = new ToolRegistry();
  registry.register({ name: 'offline_thermal_sim', version: '1.0.0', description: 'test',
    risk: 'read', effects: [], inputSchema: { type: 'object', required: ['scenario'], properties: {
      scenario: { type: 'string' } }, additionalProperties: false },
    researchAdapter: { id: 'thermal-sim', version: '1.0.0', executionClass: 'offline',
      verifierId: 'criteria-v1', maxCostUnits: 2, estimateCost: () => 3 },
    execute: async () => { invoked = true; return { observations: [] }; } });
  const executor = createResearchExperimentExecutor({ registry, emit: () => {} });
  await assert.rejects(() => executor.execute({ plan, experimentId: 'offline-test',
    toolName: 'offline_thermal_sim', arguments: { scenario: 'x' }, evaluatorId: 'evaluator' }),
    /RESEARCH_ADAPTER_COST_LIMIT_EXCEEDED/);
  assert.equal(invoked, false);
  await assert.rejects(() => executor.execute({ plan, experimentId: 'offline-test',
    toolName: 'offline_thermal_sim', arguments: {}, evaluatorId: 'evaluator' }),
    /RESEARCH_ADAPTER_ARGUMENTS_INVALID/);
});

test('rejects adapter declarations that can write or claim a non-offline execution class', () => {
  const registry = new ToolRegistry();
  assert.throws(() => registry.register({ name: 'unsafe_adapter', version: '1.0.0', description: 'test',
    risk: 'write', effects: [], researchAdapter: { id: 'unsafe', version: '1.0.0',
      executionClass: 'offline', verifierId: 'verifier-v1', maxCostUnits: 2, estimateCost: () => 1 },
    execute: async () => ({ observations: [] }) }), /TOOL_RESEARCH_ADAPTER_INVALID/);
});
