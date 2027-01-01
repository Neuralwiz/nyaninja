import test from 'node:test';
import assert from 'node:assert/strict';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { RunJournal } from '../src/core/journal.mjs';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import { runAgent } from '../src/core/agent-loop.mjs';
import {
  acquireMissionCapability, identifyMissingCapability, rehydrateAdmittedCapabilities, revokeAdmittedCapability
} from '../src/core/capability-acquisition.mjs';
import { createCapabilityAcquisitionTool } from '../src/core/capability-acquisition-tool.mjs';
import { classifyCapabilityGap, createCapabilityRequirement } from '../src/core/capability-requirement.mjs';
import { createMemoryCapabilityPackageStore } from '../src/core/capability-package-store.mjs';
import { probeIsolationBoundary } from '../src/core/isolated-capability-runner.mjs';
import { inspectCandidateTree } from '../src/core/acquired-capability.mjs';
import { detectReusableSequences, compareCapabilityVersions } from '../src/core/capability-evolution.mjs';
import { assessAcquiredCapabilityValidity } from '../src/core/capability-validity.mjs';
import { createDurableObjectProjectMemoryStore } from '../src/core/project-memory.mjs';
import { createProjectMemoryCapabilityPackageStore } from '../src/core/capability-package-store.mjs';

const allow = async () => ({ allowed: true });
const answerPolicy = { validate: async () => ({ ok: true }), strip: async text => text };

function geometry(seed, broken = true) {
  const vertices = [
    [seed, 0, 0], [seed + 1, 0, 0], [seed, 1, 0], [seed + 1, 1, 0]
  ];
  const faces = broken
    ? [[0, 1, 2], [1, 3, 2], [0, 1, 99], [2, 2, 2]]
    : [[0, 1, 2], [1, 3, 2]];
  return { vertices, faces };
}

test('isolation boundary is actually enforced before candidate evaluation', async () => {
  const probe = await probeIsolationBoundary();
  assert.equal(probe.status, 'passed');
  assert.equal(probe.probe.hostHidden, true);
  assert.equal(probe.probe.networkBlocked, true);
  assert.equal(probe.probe.workspaceWriteDenied, true);
  assert.equal(probe.probe.secretLeaked, false);
});

test('gap detection distinguishes skill references from executable reuse', () => {
  const registry = new ToolRegistry();
  const requirement = createCapabilityRequirement({
    requiredName: 'construction_repair',
    desiredEffects: ['construction repair'],
    domain: 'construction'
  });
  const gap = classifyCapabilityGap({
    requirement, registry,
    skills: [{ skillId: 'construction_repair', name: 'construction_repair', authority: 'reference_only' }]
  });
  assert.equal(gap.class, 'insufficient');
  assert.equal(gap.reason, 'SKILL_REFERENCE_NOT_EXECUTABLE');
  assert.equal(identifyMissingCapability({
    requiredName: 'construction_repair', registry,
    skills: [{ name: 'construction_repair', skillId: 'construction_repair' }]
  }).missing, true);
});

test('candidate tree inspection rejects path traversal', () => {
  assert.throws(() => inspectCandidateTree({
    files: [{ path: '../escape.mjs', content: 'export const x = 1;\n' }]
  }), /CANDIDATE_TREE_PATH_DENIED/);
});

test('mission A synthesizes, verifies and admits a construction capability; mission B reuses the exact package', async () => {
  const store = createMemoryCapabilityPackageStore();
  const training = geometry(0, true);
  const holdout = geometry(4, true);
  const unseen = geometry(9, true);

  const registryA = new ToolRegistry();
  const journalA = new RunJournal({
    runId: 'mission-a-run', projectId: 'project-capability', missionId: 'mission-a'
  });
  registryA.register(createCapabilityAcquisitionTool({
    registry: registryA,
    getJournal: () => journalA,
    packageStore: store,
    getProjectId: () => 'project-capability',
    getMissionId: () => 'mission-a',
    authorize: allow
  }));

  let step = 0;
  const missionA = await runAgent({
    runId: 'mission-a-run',
    goal: 'Inspect unseen geometry, acquire a missing construction repair capability, and repair the indexed mesh.',
    registry: registryA,
    authorizeTool: allow,
    answerPolicy,
    journal: journalA,
    model: {
      complete: async () => {
        step += 1;
        if (step === 1) {
          return {
            kind: 'tool_calls',
            calls: [{
              id: 'acquire-a',
              name: 'capability_acquire',
              arguments: {
                requiredName: 'construction_repair',
                sourceRevision: 'geom-a',
                desiredEffects: ['construction repair'],
                domain: 'construction',
                observations: [{ geometry: training }],
                holdouts: [holdout]
              }
            }]
          };
        }
        if (step === 2) {
          return {
            kind: 'tool_calls',
            calls: [{
              id: 'repair-a',
              name: 'construction_repair',
              arguments: { geometry: training }
            }]
          };
        }
        const receipt = journalA.entries.find(entry => entry.kind === 'tool' && entry.name === 'construction_repair');
        if (!receipt) return { kind: 'final', text: 'Construction repair did not complete.' };
        return { kind: 'final', text: 'Mission A repaired ' + receipt.output.repairedFaceCount + ' faces.' };
      }
    }
  });
  assert.equal(missionA.status, 'completed');
  const acquired = journalA.entries.find(entry => entry.name === 'capability_acquire');
  assert.equal(acquired.output.status, 'acquired');
  assert.equal(acquired.output.verification.independent, true);
  assert.equal(acquired.output.verification.isolation.enforced, true);
  assert.ok(acquired.output.package.executableDigest);
  const packageA = await store.loadPackage({ projectId: 'project-capability', name: 'construction_repair' });
  assert.equal(packageA.executableDigest, acquired.output.package.executableDigest);

  const runtimeB = createNyaNinjaRuntime({
    runId: 'mission-b-run', projectId: 'project-capability', missionId: 'mission-b'
  });
  const registryB = new ToolRegistry();
  const restored = await rehydrateAdmittedCapabilities({
    registry: registryB, store, projectId: 'project-capability', authorize: allow,
    environmentDigest: packageA.environmentDigest
  });
  assert.equal(restored.restored.includes('construction_repair'), true);
  registryB.register(createCapabilityAcquisitionTool({
    registry: registryB, getJournal: () => runtimeB.journal, packageStore: store,
    getProjectId: () => 'project-capability', authorize: allow
  }));
  const reused = await acquireMissionCapability({
    requiredName: 'construction_repair',
    registry: registryB,
    journal: runtimeB.journal,
    packageStore: store,
    projectId: 'project-capability',
    sourceRevision: 'geom-b',
    expectedRevision: 'geom-b',
    environmentGenomeDigest: packageA.environmentDigest,
    authorize: allow
  });
  assert.equal(reused.status, 'reused');
  const started = Date.now();
  const repaired = await registryB.get('construction_repair').execute({ geometry: unseen });
  const reuseMs = Date.now() - started;
  assert.equal(repaired.executableDigest, packageA.executableDigest);
  assert.equal(repaired.identity, packageA.identity);
  for (const face of repaired.faces) {
    assert.equal(face.every(index => index >= 0 && index < unseen.vertices.length), true);
  }
  const baselineFaces = unseen.faces.filter(face =>
    face.every(index => Number.isInteger(index) && index >= 0 && index < unseen.vertices.length) &&
    new Set(face).size >= 3);
  assert.equal(repaired.faces.length, baselineFaces.length);
  assert.ok(reuseMs >= 0);
  assert.ok(acquired.output.latencyMs >= 0);
});

test('durable project memory rehydrates an admitted package and refuses stale revocation restore', async () => {
  const storage = (() => {
    const rows = new Map();
    return {
      kv: {
        get(key) { const value = rows.get(key); return value === undefined ? undefined : structuredClone(value); },
        put(key, value) { rows.set(key, structuredClone(value)); },
        delete(key) { return rows.delete(key); },
        list({ prefix = '' } = {}) {
          return [...rows.entries()].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b))
            .map(([key, value]) => [key, structuredClone(value)])[Symbol.iterator]();
        }
      },
      transactionSync(callback) {
        const before = new Map([...rows.entries()].map(([key, value]) => [key, structuredClone(value)]));
        try { return callback(); } catch (error) { rows = before; throw error; }
      }
    };
  })();
  const projectMemory = createDurableObjectProjectMemoryStore({ storage });
  const store = createProjectMemoryCapabilityPackageStore({
    projectMemoryStore: projectMemory, projectId: 'project-capability',
    missionId: 'mission-a', runId: 'run-a'
  });
  const journal = new RunJournal({ runId: 'run-a', projectId: 'project-capability', missionId: 'mission-a' });
  const registry = new ToolRegistry();
  const acquired = await acquireMissionCapability({
    requiredName: 'construction_repair',
    requirement: { requiredName: 'construction_repair', desiredEffects: ['construction repair'], domain: 'construction' },
    registry, journal, packageStore: store, projectId: 'project-capability',
    sourceRevision: 'geom-a', expectedRevision: 'geom-a', authorize: allow,
    observations: [{ geometry: geometry(1, true) }],
    holdouts: [geometry(2, true)]
  });
  assert.equal(acquired.status, 'acquired');
  await revokeAdmittedCapability({
    registry, name: 'construction_repair', acquired: acquired.acquired,
    packageStore: store, projectId: 'project-capability', reason: 'test-revoke'
  });
  const later = createProjectMemoryCapabilityPackageStore({
    projectMemoryStore: projectMemory, projectId: 'project-capability',
    missionId: 'mission-b', runId: 'run-b'
  });
  await later.hydrate();
  const admitted = await later.getAdmitted({ projectId: 'project-capability', name: 'construction_repair' });
  assert.equal(admitted.lifecycle, 'revoked');
  const registryB = new ToolRegistry();
  const restored = await rehydrateAdmittedCapabilities({
    registry: registryB, store: later, projectId: 'project-capability', authorize: allow
  });
  assert.equal(restored.count, 0);
});

test('a later Mission reuses the exact admitted package after a durable memory restart', async () => {
  const storage = (() => {
    const rows = new Map();
    return {
      kv: {
        get(key) { const value = rows.get(key); return value === undefined ? undefined : structuredClone(value); },
        put(key, value) { rows.set(key, structuredClone(value)); },
        delete(key) { return rows.delete(key); },
        list({ prefix = '' } = {}) {
          return [...rows.entries()].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b))
            .map(([key, value]) => [key, structuredClone(value)])[Symbol.iterator]();
        }
      },
      transactionSync(callback) {
        const before = new Map([...rows.entries()].map(([key, value]) => [key, structuredClone(value)]));
        try { return callback(); } catch (error) {
          rows.clear();
          for (const [key, value] of before) rows.set(key, value);
          throw error;
        }
      }
    };
  })();
  const projectMemory = createDurableObjectProjectMemoryStore({ storage });
  const storeA = createProjectMemoryCapabilityPackageStore({
    projectMemoryStore: projectMemory, projectId: 'project-capability',
    missionId: 'mission-a', runId: 'run-a'
  });
  const journalA = new RunJournal({ runId: 'run-a', projectId: 'project-capability', missionId: 'mission-a' });
  const registryA = new ToolRegistry();
  const acquired = await acquireMissionCapability({
    requiredName: 'construction_repair',
    requirement: { requiredName: 'construction_repair', desiredEffects: ['construction repair'], domain: 'construction' },
    registry: registryA, journal: journalA, packageStore: storeA, projectId: 'project-capability',
    missionId: 'mission-a', sourceRevision: 'geom-a', expectedRevision: 'geom-a', authorize: allow,
    observations: [{ geometry: geometry(0, true) }],
    holdouts: [geometry(3, true)]
  });
  assert.equal(acquired.status, 'acquired');

  const restartedMemory = createDurableObjectProjectMemoryStore({ storage });
  const storeB = createProjectMemoryCapabilityPackageStore({
    projectMemoryStore: restartedMemory, projectId: 'project-capability',
    missionId: 'mission-b', runId: 'run-b'
  });
  await storeB.hydrate();
  const registryB = new ToolRegistry();
  const restored = await rehydrateAdmittedCapabilities({
    registry: registryB, store: storeB, projectId: 'project-capability', authorize: allow,
    environmentDigest: acquired.package.environmentDigest
  });
  assert.equal(restored.restored.includes('construction_repair'), true);
  const journalB = new RunJournal({ runId: 'run-b', projectId: 'project-capability', missionId: 'mission-b' });
  const reused = await acquireMissionCapability({
    requiredName: 'construction_repair',
    registry: registryB, journal: journalB, packageStore: storeB, projectId: 'project-capability',
    sourceRevision: 'geom-b', expectedRevision: 'geom-b', authorize: allow,
    environmentGenomeDigest: acquired.package.environmentDigest
  });
  assert.equal(reused.status, 'reused');
  const repaired = await registryB.get('construction_repair').execute({ geometry: geometry(8, true) });
  assert.equal(repaired.executableDigest, acquired.package.executableDigest);
  assert.equal(repaired.identity, acquired.package.identity);
  assert.equal(repaired.isolation.isolation.enforced, true);
});

test('adversarial acquisition rejects substitution, forged verification, holdout failure and budget revocation', async () => {
  const registry = new ToolRegistry();
  const forged = await acquireMissionCapability({
    requiredName: 'construction_repair',
    registry, projectId: 'project-capability', sourceRevision: 'geom-a', authorize: allow,
    observations: [{ geometry: geometry(1, true) }],
    holdouts: [geometry(2, true)],
    evaluateCandidate: async () => ({
      status: 'passed', independent: true, evaluatorId: 'NyaNinjaExecutionAgent'
    })
  });
  assert.equal(forged.reason, 'INDEPENDENT_VERIFICATION_FAILED');

  const holdoutFail = await acquireMissionCapability({
    requiredName: 'construction_repair',
    registry: new ToolRegistry(), projectId: 'project-capability', sourceRevision: 'geom-a', authorize: allow,
    observations: [{ geometry: geometry(1, true) }],
    holdouts: [geometry(2, true)],
    suppliedCandidate: {
      name: 'construction_repair',
      entrypoint: 'candidate.mjs',
      files: [{ path: 'candidate.mjs', content: 'export function run(input){ return input.geometry; }\n' }]
    }
  });
  assert.equal(holdoutFail.reason, 'INDEPENDENT_VERIFICATION_FAILED');

  const budget = await acquireMissionCapability({
    requiredName: 'capability_connection_audit',
    registry: new ToolRegistry(), projectId: 'project-capability', sourceRevision: 'rev-1',
    authorize: allow, reserveBudget: async () => ({ reserved: false })
  });
  assert.equal(budget.reason, 'BUDGET_EXHAUSTED');
  assert.equal(budget.costAuthority, 'durable_reservation');
});

test('duplicate admission is idempotent and cross-project packages stay isolated', async () => {
  const store = createMemoryCapabilityPackageStore();
  const journal = new RunJournal({ runId: 'dup-run', projectId: 'project-a', missionId: 'mission-dup' });
  const first = await acquireMissionCapability({
    requiredName: 'construction_repair',
    registry: new ToolRegistry(), journal, packageStore: store, projectId: 'project-a',
    sourceRevision: 'geom-a', authorize: allow,
    observations: [{ geometry: geometry(1, true) }], holdouts: [geometry(2, true)]
  });
  const second = await acquireMissionCapability({
    requiredName: 'construction_repair',
    registry: new ToolRegistry(), journal, packageStore: store, projectId: 'project-a',
    sourceRevision: 'geom-a', authorize: allow
  });
  assert.equal(first.status, 'acquired');
  assert.equal(second.status, 'reused');
  const other = await store.loadPackage({ projectId: 'project-b', name: 'construction_repair' });
  assert.equal(other, null);
});

test('stale authorization fails closed on later invocation', async () => {
  let allowed = true;
  const registry = new ToolRegistry();
  const acquired = await acquireMissionCapability({
    requiredName: 'construction_repair',
    registry, projectId: 'project-capability', sourceRevision: 'geom-a',
    authorize: async () => ({ allowed }),
    observations: [{ geometry: geometry(1, true) }], holdouts: [geometry(2, true)]
  });
  assert.equal(acquired.status, 'acquired');
  allowed = false;
  await assert.rejects(
    () => registry.get('construction_repair').execute({ geometry: geometry(1, true) }),
    /PERMISSION_DENIED|AUTHORIZATION_REQUIRED/
  );
});

test('evolution comparison refuses promotion when required behavior fails', () => {
  const sequences = detectReusableSequences([
    { kind: 'tool', name: 'workspace_read_file', status: 'ok' },
    { kind: 'tool', name: 'workspace_search', status: 'ok' },
    { kind: 'tool', name: 'workspace_read_file', status: 'ok' },
    { kind: 'tool', name: 'workspace_search', status: 'ok' }
  ]);
  assert.equal(sequences[0].sequence, 'workspace_read_file>workspace_search');
  const compared = compareCapabilityVersions({
    baseline: { identity: 'a'.repeat(64), correctness: true, generalization: true, runtimeMs: 20, toolCalls: 4, settledCost: 3, failureRate: 0 },
    candidate: { identity: 'b'.repeat(64), correctness: false, generalization: true, independentVerification: true, runtimeMs: 5, toolCalls: 1, settledCost: 1, failureRate: 0 }
  });
  assert.equal(compared.promote, false);
  const validity = assessAcquiredCapabilityValidity({
    pkg: { lifecycle: 'revoked', executableDigest: 'c'.repeat(64) }
  });
  assert.equal(validity.applicable, false);
});

test('capability acquisition budget ignores model units, charges synthesis once, and still reuses after exhaustion', async () => {
  const journal = new RunJournal({
    runId: 'budget-run', projectId: 'project-capability', missionId: 'mission-budget'
  });
  const registry = new ToolRegistry();
  const store = createMemoryCapabilityPackageStore();
  const tool = createCapabilityAcquisitionTool({
    registry,
    getJournal: () => journal,
    packageStore: store,
    getProjectId: () => 'project-capability',
    getMissionId: () => 'mission-budget',
    authorize: allow,
    evaluateCandidate: async () => ({
      status: 'passed', independent: true, evaluatorId: 'NyaNinjaRepairSandbox'
    })
  });
  assert.equal(Object.hasOwn(tool.inputSchema.properties, 'remainingCostUnits'), false);

  const first = await tool.execute({
    requiredName: 'construction_repair',
    sourceRevision: 'geom-budget',
    observations: [{ geometry: geometry(1, true) }],
    holdouts: [{ geometry: geometry(2, true) }]
  });
  assert.equal(first.status, 'acquired');
  assert.equal(first.costUnits, 3);
  assert.equal(first.costAuthority, 'caller_units');

  const second = await tool.execute({
    requiredName: 'mesh_cleanup',
    sourceRevision: 'geom-budget',
    observations: [{ geometry: geometry(3, true) }],
    holdouts: [{ geometry: geometry(4, true) }]
  });
  assert.equal(second.status, 'acquired');

  const exhausted = await tool.execute({
    requiredName: 'face_filter',
    sourceRevision: 'geom-budget',
    remainingCostUnits: 1000,
    observations: [{ geometry: geometry(5, true) }],
    holdouts: [{ geometry: geometry(6, true) }]
  });
  assert.equal(exhausted.status, 'blocked');
  assert.equal(exhausted.reason, 'BUDGET_EXHAUSTED');

  const blocked = await acquireMissionCapability({
    requiredName: 'face_filter',
    registry,
    journal,
    packageStore: store,
    projectId: 'project-capability',
    sourceRevision: 'geom-budget',
    authorize: allow,
    budget: { maxCostUnits: 8, remainingCostUnits: 2 },
    observations: [{ geometry: geometry(5, true) }],
    holdouts: [{ geometry: geometry(6, true) }]
  });
  assert.equal(blocked.reason, 'BUDGET_EXHAUSTED');

  const reused = await tool.execute({
    requiredName: 'construction_repair',
    sourceRevision: 'geom-budget'
  });
  assert.equal(reused.status, 'reused');
});

test('capability budget ignores other Mission charges and fails closed when accounting is unavailable', async () => {
  const journal = new RunJournal({
    runId: 'budget-scope', projectId: 'project-capability', missionId: 'mission-budget'
  });
  const tool = createCapabilityAcquisitionTool({
    registry: new ToolRegistry(),
    getJournal: () => journal,
    getProjectId: () => 'project-capability',
    getMissionId: () => 'mission-budget',
    authorize: allow,
    requireCompleteAccounting: true,
    getPriorReceipts: () => null
  });
  const blocked = await tool.execute({
    requiredName: 'construction_repair',
    sourceRevision: 'geom-budget',
    observations: [{ geometry: geometry(1, true) }],
    holdouts: [{ geometry: geometry(2, true) }]
  });
  assert.equal(blocked.reason, 'BUDGET_EXHAUSTED');

  const scoped = createCapabilityAcquisitionTool({
    registry: new ToolRegistry(),
    getJournal: () => journal,
    getProjectId: () => 'project-capability',
    getMissionId: () => 'mission-budget',
    authorize: allow,
    evaluateCandidate: async () => ({
      status: 'passed', independent: true, evaluatorId: 'NyaNinjaRepairSandbox'
    }),
    getPriorReceipts: () => ([
      { missionId: 'mission-other', name: 'capability.acquisition', status: 'completed', output: { costUnits: 3 } },
      { missionId: 'mission-other', name: 'capability.acquisition', status: 'completed', output: { costUnits: 3 } }
    ])
  });
  const acquired = await scoped.execute({
    requiredName: 'construction_repair',
    sourceRevision: 'geom-budget',
    observations: [{ geometry: geometry(1, true) }],
    holdouts: [{ geometry: geometry(2, true) }]
  });
  assert.equal(acquired.status, 'acquired');
});

test('failed synthesis settles a durable capability reservation', async () => {
  const settlements = [];
  const failed = await acquireMissionCapability({
    requiredName: 'construction_repair',
    registry: new ToolRegistry(),
    projectId: 'project-capability',
    sourceRevision: 'geom-a',
    authorize: allow,
    reserveBudget: async () => ({ reserved: true, reservationId: 'cap-1' }),
    settleBudget: async input => { settlements.push(input); },
    observations: [{ geometry: geometry(1, true) }],
    holdouts: [{ geometry: geometry(2, true) }],
    evaluateCandidate: async () => ({
      status: 'failed', independent: true, evaluatorId: 'NyaNinjaRepairSandbox'
    })
  });
  assert.equal(failed.reason, 'INDEPENDENT_VERIFICATION_FAILED');
  assert.equal(settlements.length, 1);
  assert.equal(settlements[0].outcome, 'failed');
  assert.equal(settlements[0].units, 3);
});
