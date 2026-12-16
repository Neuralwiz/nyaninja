import test from 'node:test';
import assert from 'node:assert/strict';
import { createCommanderMissionBridge } from '../src/core/mission-commander-bridge.mjs';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { RunJournal, memoryJournalStore } from '../src/core/journal.mjs';
import { validateRequirementContract } from '../src/core/requirement-contract.mjs';

const projectId = 'project-adaptive-proposal';
const missionId = 'mission-adaptive-proposal';
const runId = 'run-adaptive-proposal';
const attemptId = 'attempt-adaptive-proposal';
const generation = 7;
const missionFence = { projectId, missionId, runId, attemptId, generation };
const requirementContract = validateRequirementContract({
  objectives: [{
    id: 'reliable-navigation', sourceText: 'reliable navigation',
    outcome: 'The application navigation remains reliable.', importance: 1
  }]
}, 'Build a web application with reliable navigation.');
const compiledPlan = compileMissionPlan({
  plan: {
    schema: 'nyaninja/mission-plan/v1',
    projectId, missionId, maxParallelism: 1,
    tasks: [{
      id: 'inspect-navigation', goal: 'Inspect the current navigation behavior',
      capability: { id: 'research', version: '1' }, risk: 'read',
      permissions: ['web.read'], dependsOn: [],
      context: { toolArguments: { query: 'navigation' } },
      resultSchema: 'nyaninja/task-result/v1'
    }]
  },
  capabilityProfiles: [{ id: 'research', version: '1', permissions: ['web.read'], maxRisk: 'read' }]
});

function createFixture({ workspaceFiles = [] } = {}) {
  const journal = new RunJournal({
    runId, missionId, attemptId, store: memoryJournalStore()
  });
  const mission = {
    projectId, missionId, state: 'planned', compiledPlan,
    planDigest: compiledPlan.planDigest, requirementContract
  };
  const missionEvents = [];
  const missionEventKeys = new Set();
  const coordinator = {
    async getMission() { return structuredClone(mission); },
    async appendMissionEvent(event) {
      if (missionEventKeys.has(event.idempotencyKey)) return { created: false };
      missionEventKeys.add(event.idempotencyKey);
      missionEvents.push(structuredClone(event));
      return { created: true };
    },
    async assertMissionRunFence(supplied) {
      if (supplied?.projectId !== projectId || supplied?.missionId !== missionId ||
          supplied?.runId !== runId || supplied?.attemptId !== attemptId ||
          supplied?.generation !== generation) throw new Error('MISSION_RUN_FENCE_STALE');
      return true;
    },
    async listWorkspaceFiles() { return structuredClone(workspaceFiles); },
    async readWorkspaceFile() { throw new Error('UNEXPECTED_WORKSPACE_READ'); }
  };
  const registry = new ToolRegistry();
  registry.register({
    name: 'read_probe', version: '1.0.0', description: 'Read-only research probe',
    risk: 'read', capabilities: ['web.read'], effects: ['network.read'],
    approvalPolicy: 'never',
    inputSchema: {
      type: 'object', properties: { query: { type: 'string', minLength: 1, maxLength: 200 } },
      required: ['query'], additionalProperties: false
    },
    execute: async ({ query }) => ({ result: query })
  });
  registry.register({
    name: 'read_verifier', version: '1.0.0', description: 'Independent read-only verifier',
    risk: 'read', capabilities: ['web.read'], effects: ['network.read'],
    approvalPolicy: 'never',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => ({ status: 'not_run' })
  });
  let executionCalls = 0;
  const runtime = {
    runId, journal,
    async runMissionTaskGraph() { executionCalls += 1; return { status: 'completed' }; }
  };
  const bridge = createCommanderMissionBridge({
    coordinator, runtime, registry,
    bindings: [{ capabilityId: 'research', capabilityVersion: '1', toolName: 'read_probe', toolVersion: '1.0.0' }],
    authorizeTask: async () => ({ allowed: true, approved: true }),
    verifyTask: async () => ({ status: 'passed' }),
    adaptiveExperimentBindings: [{
      capabilityId: 'research', capabilityVersion: '1',
      toolName: 'read_probe', toolVersion: '1.0.0',
      verifierToolName: 'read_verifier', verifierToolVersion: '1.0.0'
    }]
  });
  return { bridge, journal, missionEvents, executionCalls: () => executionCalls };
}

function candidate() {
  return {
    schema: 'nyaninja/adaptive-experiment/v1',
    fence: { missionId, runId, attemptId, generation },
    planDigest: compiledPlan.planDigest,
    target: { kind: 'web-app', id: 'navigation-target', origin: 'https://example.test' },
    goal: 'Determine whether the primary navigation remains reliable.',
    hypothesis: 'The primary navigation remains available after route changes.',
    preconditions: ['The committed project build is the active target.'],
    steps: [{ id: 'inspect-navigation', capability: 'research', input: { query: 'navigation' } }],
    observations: [{ id: 'navigation-visible', question: 'Is the primary navigation visible and labelled?' }],
    falsifiers: ['The primary navigation disappears after route change.'],
    budget: { maxSteps: 1, maxDurationMs: 10000, maxEvidenceBytes: 65536 }
  };
}

test('proposes an open-vocabulary experiment through existing Mission, tool registry and journal without executing it', async () => {
  const f = createFixture();
  const result = await f.bridge.proposeAdaptiveExperiment({
    projectId, missionId, missionFence, candidate: candidate()
  });
  assert.equal(result.status, 'proposed');
  assert.equal(result.executionStatus, 'not_run');
  assert.match(result.productGenomeDigest, /^[a-f0-9]{64}$/);
  assert.match(result.contractDigest, /^[a-f0-9]{64}$/);
  const genome = f.journal.entries.find(entry => entry.name === 'product.genome_snapshot');
  const proposal = f.journal.entries.find(entry => entry.name === 'adaptive_experiment.proposed');
  assert.ok(genome);
  assert.ok(proposal);
  assert.equal(proposal.status, 'not_run');
  assert.equal(proposal.input.productGenomeDigest, result.productGenomeDigest);
  assert.equal(proposal.input.contract.digest, result.contractDigest);
  assert.equal(proposal.input.contract.steps[0].input.query, 'navigation');
  assert.equal(proposal.input.adapterBindings[0].capabilityId, 'research');
  assert.equal(proposal.input.adapterBindings[0].toolName, 'read_probe');
  assert.equal(proposal.input.adapterBindings[0].verifierToolName, 'read_verifier');
  assert.equal(f.missionEvents.length, 1);
  assert.equal(f.missionEvents[0].type, 'mission.experiment_proposed');
  assert.equal(f.missionEvents[0].payload.executionStatus, 'not_run');
  assert.equal(f.missionEvents[0].payload.proposalReceiptHash, proposal.hash);
  assert.equal(await f.journal.verify(), true);
  assert.equal(f.executionCalls(), 0);
});

test('replays the same proposal idempotently without self-changing the Product Genome digest', async () => {
  const f = createFixture();
  const first = await f.bridge.proposeAdaptiveExperiment({
    projectId, missionId, missionFence, candidate: candidate()
  });
  const entriesAfterFirst = f.journal.entries.length;
  const second = await f.bridge.proposeAdaptiveExperiment({
    projectId, missionId, missionFence, candidate: candidate()
  });
  assert.equal(second.status, 'proposed');
  assert.equal(second.duplicate, true);
  assert.equal(second.productGenomeDigest, first.productGenomeDigest);
  assert.equal(second.contractDigest, first.contractDigest);
  assert.equal(second.proposalReceipt, first.proposalReceipt);
  assert.equal(f.journal.entries.length, entriesAfterFirst);
  assert.equal(f.missionEvents.length, 1);
});

test('rejects unregistered capabilities and tool input that fails the registered schema before journaling', async () => {
  const f = createFixture();
  const unknown = candidate();
  unknown.steps[0].capability = 'unregistered';
  await assert.rejects(() => f.bridge.proposeAdaptiveExperiment({
    projectId, missionId, missionFence, candidate: unknown
  }), /ADAPTIVE_EXPERIMENT_STEP_INVALID/);
  const malformed = candidate();
  malformed.steps[0].input = { unexpected: true };
  await assert.rejects(() => f.bridge.proposeAdaptiveExperiment({
    projectId, missionId, missionFence, candidate: malformed
  }), /COMMANDER_ADAPTIVE_EXPERIMENT_TOOL_INPUT_INVALID/);
  assert.equal(f.journal.entries.length, 0);
  assert.equal(f.missionEvents.length, 0);
});

test('rejects a stale Mission fence before adding a proposal or genome receipt', async () => {
  const f = createFixture();
  const staleFence = { ...missionFence, generation: generation - 1 };
  await assert.rejects(() => f.bridge.proposeAdaptiveExperiment({
    projectId, missionId, missionFence: staleFence, candidate: {
      ...candidate(), fence: { missionId, runId, attemptId, generation: generation - 1 }
    }
  }), /assert|MISSION|FENCE/);
  assert.equal(f.journal.entries.length, 0);
  assert.equal(f.missionEvents.length, 0);
});
