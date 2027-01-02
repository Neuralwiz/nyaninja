import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { RunJournal } from '../src/core/journal.mjs';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { rankMissionTools, focusMissionTools } from '../src/core/mission-tool-focus.mjs';
import { createExecutableCapabilityPackage, verifyExecutableCapabilityPackage } from '../src/core/capability-package.mjs';
import {
  ADAPTIVE_TOOL_ORDERING_SOURCE_DIGEST,
  FROZEN_TOOL_ORDERING_EVALUATION,
  FROZEN_TOOL_ORDERING_EVALUATION_DIGEST,
  assertFrozenEvaluationIntact,
  catalogForCase,
  frozenEvaluationDigest
} from '../src/core/adaptive-tool-ordering-contract.mjs';
import {
  TOOL_ORDERING_CANDIDATES,
  candidateAlgorithmRecord
} from '../src/core/adaptive-tool-ordering.mjs';
import {
  compareVerifiedCandidates,
  independentlyVerifyToolOrderingCandidate,
  measureBaselineOrdering
} from '../src/core/adaptive-tool-ordering-verifier.mjs';
import { runAdaptiveToolOrderingCycle } from '../src/core/adaptive-tool-ordering-cycle.mjs';
import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { createIndependentPatternVerifier, createIndependentSkillVerifier } from '../src/reality/cognitive-flywheel.mjs';

const sha = value => createHash('sha256').update(String(value)).digest('hex');
const answerPolicy = { validate: async () => ({ ok: true }), strip: async text => text };

function memoryStore() {
  const memories = [];
  return {
    memories,
    async remember(input) {
      const row = {
        id: 'mem_' + String(memories.length + 1).padStart(12, '0'),
        kind: input.kind, status: 'active', projectId: input.projectId,
        metadata: structuredClone(input.metadata), text: input.text, by: input.by, source: input.source
      };
      memories.push(row);
      return { created: true, record: row };
    },
    async list() { return structuredClone(memories); }
  };
}

function runtimeFor(store, runId, onProof = null) {
  const journal = new RunJournal({
    runId, projectId: 'project-tool-ordering', missionId: 'mission-tool-ordering'
  });
  return createNyaNinjaRuntime({
    runId,
    journal,
    projectId: 'project-tool-ordering',
    missionId: 'mission-tool-ordering',
    projectMemoryStore: store,
    verifyPatternProof: createIndependentPatternVerifier({ journal }),
    verifySkill: async input => {
      const proof = await createIndependentSkillVerifier({ journal })(input);
      onProof?.();
      return proof;
    }
  });
}

test('frozen evaluation digest stays intact and synthetic cases are labelled', async () => {
  const source = await readFile(new URL('../src/core/adaptive-tool-ordering.mjs', import.meta.url));
  assert.equal(createHash('sha256').update(source).digest('hex'), ADAPTIVE_TOOL_ORDERING_SOURCE_DIGEST);
  assert.equal(assertFrozenEvaluationIntact(), true);
  assert.equal(frozenEvaluationDigest(), FROZEN_TOOL_ORDERING_EVALUATION_DIGEST);
  assert.equal(FROZEN_TOOL_ORDERING_EVALUATION.historicalJournals, 'unavailable_in_repository');
  assert.equal(FROZEN_TOOL_ORDERING_EVALUATION.train.every(item => item.synthetic === true), true);
  assert.equal(FROZEN_TOOL_ORDERING_EVALUATION.holdout.every(item => item.synthetic === true), true);
  const tampered = structuredClone(FROZEN_TOOL_ORDERING_EVALUATION);
  tampered.train[0].goal = 'tampered';
  assert.throws(() => assertFrozenEvaluationIntact(tampered), /TOOL_ORDERING_EVALUATION_TAMPERED/);
});

test('production baseline fails train ordering cases and keeps holdout safety cases', () => {
  const baseline = measureBaselineOrdering();
  assert.equal(baseline.synthetic, true);
  assert.equal(baseline.productionMeasurement, false);
  assert.equal(baseline.train.summary.correctness < 1, true);
  assert.equal(baseline.holdout.summary.correctness, 1);
  const reuse = FROZEN_TOOL_ORDERING_EVALUATION.train[1];
  const ranked = rankMissionTools(catalogForCase(reuse), {
    goal: reuse.goal, mission: { plan: [] }, receipts: reuse.receipts, workspaceRevision: 1
  });
  assert.equal(ranked.algorithmApplied, false);
  assert.equal(ranked.tools[0].name, 'workspace_read_file');
});

test('independent verifier rejects manipulated scores, skipped holdouts and weaker candidates', () => {
  const validity = independentlyVerifyToolOrderingCandidate({ candidate: TOOL_ORDERING_CANDIDATES[0] });
  const dependency = independentlyVerifyToolOrderingCandidate({ candidate: TOOL_ORDERING_CANDIDATES[1] });
  const valueCost = independentlyVerifyToolOrderingCandidate({ candidate: TOOL_ORDERING_CANDIDATES[2] });
  assert.equal(validity.independent, true);
  assert.equal(validity.verified, true);
  assert.equal(validity.improved, true);
  assert.equal(validity.evidence.holdout.correctness, 1);
  assert.equal(dependency.improved, false);
  assert.equal(valueCost.verified, true);
  const compared = compareVerifiedCandidates([validity, dependency, valueCost]);
  assert.equal(compared.noImprovement, false);
  assert.equal(['adaptive-tool-ordering.validity', 'adaptive-tool-ordering.value-cost'].includes(compared.selected.evidence.candidateIdentity), true);
  const forged = independentlyVerifyToolOrderingCandidate({
    candidate: TOOL_ORDERING_CANDIDATES[0],
    claimed: { trainSummary: { correctness: 1 }, holdoutSummary: { correctness: 1 } }
  });
  assert.equal(forged.status, 'failed');
  assert.equal(forged.reason, 'CLAIMED_SCORE_MISMATCH');
  const digestMismatch = independentlyVerifyToolOrderingCandidate({
    candidate: TOOL_ORDERING_CANDIDATES[0],
    evaluationDigest: '0'.repeat(64)
  });
  assert.equal(digestMismatch.reason, 'EVALUATION_DIGEST_MISMATCH');
});

test('isolated admitted algorithm changes order and stays inactive without activation or applicability', () => {
  const algorithm = candidateAlgorithmRecord(TOOL_ORDERING_CANDIDATES[0], {
    sourceDigest: sha('adaptive-tool-ordering'),
    lifecycle: 'admitted'
  });
  const tools = catalogForCase({ tools: 'engineering' });
  const reuseReceipts = FROZEN_TOOL_ORDERING_EVALUATION.train[1].receipts;
  const baseline = focusMissionTools(tools, {
    goal: 'Läs src/a.mjs', mission: { plan: [] }, receipts: reuseReceipts, workspaceRevision: 1
  });
  const isolated = rankMissionTools(tools, {
    goal: 'Läs src/a.mjs', mission: { plan: [] }, receipts: reuseReceipts, workspaceRevision: 1,
    isolatedCandidate: true, admittedAlgorithm: algorithm
  });
  const inactive = rankMissionTools(tools, {
    goal: 'Läs src/a.mjs', mission: { plan: [] }, receipts: reuseReceipts, workspaceRevision: 1,
    isolatedCandidate: false, admittedAlgorithm: algorithm
  });
  const news = rankMissionTools(catalogForCase({ tools: 'news' }), {
    goal: 'What is the latest game engine news?', mission: { plan: [] }, receipts: [], workspaceRevision: 1,
    isolatedCandidate: true, admittedAlgorithm: algorithm
  });
  assert.equal(baseline[0].name, 'workspace_read_file');
  assert.equal(isolated.algorithmApplied, true);
  assert.equal(isolated.tools[0].name, 'update_plan');
  assert.deepEqual(isolated.tools.map(tool => tool.name).sort(), tools.map(tool => tool.name).sort());
  assert.equal(inactive.algorithmApplied, false);
  assert.equal(inactive.tools[0].name, 'workspace_read_file');
  assert.equal(news.algorithmApplied, false);
  assert.equal(news.tools[0].name, 'search_web');
});

test('capability package identity stays stable unless algorithm metadata is present', () => {
  const files = [{ path: 'index.mjs', content: 'export const value = 1;\n' }];
  const base = {
    name: 'tool_ordering_probe',
    files,
    entrypoint: 'index.mjs',
    runtimeType: 'trusted_host',
    environmentDigest: 'a'.repeat(64),
    projectId: 'project-tool-ordering',
    verificationContractDigest: 'b'.repeat(64),
    evidenceDigest: 'c'.repeat(64)
  };
  const first = createExecutableCapabilityPackage(base);
  const second = createExecutableCapabilityPackage(base);
  assert.equal(first.identity, second.identity);
  assert.equal(verifyExecutableCapabilityPackage(first), true);
  const withAlgorithm = createExecutableCapabilityPackage({
    ...base,
    algorithm: {
      identity: 'adaptive-tool-ordering.validity',
      version: '1.0.0',
      sourceDigest: 'd'.repeat(64),
      parentLineage: ['rankMissionTools'],
      applicability: { engineeringGoal: true },
      benchmarkEvidence: 'e'.repeat(64),
      verificationEvidence: 'f'.repeat(64),
      limitations: ['advisory'],
      recoveryPath: 'rankMissionTools'
    }
  });
  assert.notEqual(withAlgorithm.identity, first.identity);
  assert.equal(withAlgorithm.algorithm.identity, 'adaptive-tool-ordering.validity');
  assert.equal(verifyExecutableCapabilityPackage({ ...withAlgorithm, content: first.content }), true);
});

test('learning cycle admits, persists, restarts, discovers and reuses the verified algorithm', async () => {
  const store = memoryStore();
  const first = runtimeFor(store, 'tool-ordering-run-one');
  const cycle = await runAdaptiveToolOrderingCycle({ runtime: first, persist: true });
  assert.equal(cycle.status, 'admitted');
  assert.equal(cycle.productionPromoted, false);
  assert.equal(cycle.laboratory.productionPromoted, false);
  assert.equal(cycle.laboratory.schedulerStatus, 'completed');
  assert.equal(cycle.laboratory.decision.selectedCandidateId, cycle.skill.algorithm.identity.replaceAll('.', '-'));
  assert.equal(cycle.skill.status, 'proven_in_scope');
  assert.equal(first.journal.entries.some(entry =>
    entry.name === 'cognition.skill_verified' && entry.output?.independent === true), true);
  assert.equal(cycle.skill.algorithm.identity.startsWith('adaptive-tool-ordering.'), true);
  assert.equal(store.memories.some(item => item.metadata?.schema === 'nyaninja/cognitive-skill-memory/v1'), true);

  const second = runtimeFor(store, 'tool-ordering-run-two');
  await second.patternEngine.hydrateProjectMemory(await store.list(), { projectId: 'project-tool-ordering' });
  await second.cognitiveSkillEngine.hydrateProjectMemory(await store.list(), { projectId: 'project-tool-ordering' });
  const discovered = await second.cognitiveSkillEngine.retrieveSkills({
    query: 'Reparera src/a.mjs', limit: 3
  });
  assert.equal(discovered.some(skill => skill.skillId === 'skill-adaptive-tool-ordering'), true);
  const newsDiscovery = await second.cognitiveSkillEngine.retrieveSkills({
    query: 'What is the latest game engine news?', limit: 3
  });
  assert.equal(newsDiscovery.some(skill => skill.skillId === 'skill-adaptive-tool-ordering'), false);

  const registry = new ToolRegistry();
  for (const tool of catalogForCase({ tools: 'engineering' })) {
    registry.register({
      ...tool, version: '1.0.0', execute: async () => ({ ok: true })
    });
  }
  const priorRead = FROZEN_TOOL_ORDERING_EVALUATION.train[1].receipts[0];
  async function present(runtime, { candidate, runId }) {
    await runtime.journal.append({
      kind: 'tool', name: priorRead.name, status: priorRead.status,
      input: priorRead.input, output: priorRead.output
    });
    let presented;
    await runtime.runAgent({
      runId,
      goal: 'Läs src/a.mjs',
      registry,
      authorizeTool: async () => ({ allowed: true }),
      answerPolicy,
      workspaceRevision: 1,
      adaptiveToolOrderingCandidate: candidate,
      model: { complete: async ({ tools }) => {
        presented = tools.map(tool => tool.name);
        return { kind: 'final', text: 'Catalog observed.' };
      } },
      policy: runPolicy({ maxSteps: 3 })
    });
    return presented;
  }
  const presentedBaseline = await present(second, { candidate: false, runId: 'tool-ordering-run-two' });
  const candidateRuntime = runtimeFor(store, 'tool-ordering-run-two-candidate');
  await candidateRuntime.patternEngine.hydrateProjectMemory(await store.list(), { projectId: 'project-tool-ordering' });
  await candidateRuntime.cognitiveSkillEngine.hydrateProjectMemory(await store.list(), { projectId: 'project-tool-ordering' });
  const presentedCandidate = await present(candidateRuntime, {
    candidate: true, runId: 'tool-ordering-run-two-candidate'
  });
  assert.equal(presentedCandidate[0] !== presentedBaseline[0], true);
  assert.equal(candidateRuntime.journal.entries.some(entry => entry.name === 'tool_ordering.algorithm_applied'), true);

  await candidateRuntime.cognitiveSkillEngine.retireSkill({
    skillId: 'skill-adaptive-tool-ordering', reason: 'learning-cycle-revocation'
  });
  const revokedRuntime = runtimeFor(store, 'tool-ordering-run-two-revoked');
  await revokedRuntime.patternEngine.hydrateProjectMemory(await store.list(), { projectId: 'project-tool-ordering' });
  await revokedRuntime.cognitiveSkillEngine.hydrateProjectMemory(await store.list(), { projectId: 'project-tool-ordering' });
  const presentedRevoked = await present(revokedRuntime, {
    candidate: true, runId: 'tool-ordering-run-two-revoked'
  });
  assert.equal(presentedRevoked[0], presentedBaseline[0]);
  assert.equal(revokedRuntime.journal.entries.some(entry => entry.name === 'tool_ordering.algorithm_applied'), false);
});

test('existing production ranking tests still see the baseline when no candidate is activated', () => {
  const tools = [
    { name: 'search_web', capabilities: ['web.search'], description: 'Search the public web for current information.' },
    { name: 'workspace_apply_edits', capabilities: ['workspace.write'], description: 'Use the latest workspace_read_file receipt before editing.' }
  ];
  assert.equal(focusMissionTools(tools, { goal: 'What is the latest game engine news?', mission: { plan: [] } })[0].name, 'search_web');
});

test('zero capacity and cancellation cannot produce a learned method', async () => {
  for (const options of [{ getConcurrencyBudget: () => 0 }, { signal: AbortSignal.abort() }]) {
    const store = memoryStore();
    const runtime = runtimeFor(store, 'ordering-interrupted');
    const cycle = await runAdaptiveToolOrderingCycle({ runtime, ...options });
    assert.equal(cycle.status, 'not_run');
    assert.equal(cycle.admitted, null);
    assert.equal(store.memories.length, 0);
  }
});

for (const boundary of ['tool_ordering.independent_verification', 'laboratory_verify']) {
  test('abort during ' + boundary + ' prevents skill admission', async () => {
    const store = memoryStore();
    const controller = new AbortController();
    const runtime = runtimeFor(store, 'ordering-interrupted');
    const journal = {
      async append(entry) {
        const receipt = await runtime.journal.append(entry);
        if (entry.name === boundary) controller.abort();
        return receipt;
      }
    };
    const cycle = await runAdaptiveToolOrderingCycle({
      runtime: { ...runtime, journal }, signal: controller.signal
    });
    assert.equal(controller.signal.aborted, true);
    assert.equal(cycle.status, 'not_run');
    assert.equal(cycle.admitted, null);
    assert.equal(store.memories.length, 0);
    assert.equal(runtime.journal.entries.some(row => row.name === 'cognition.skill_verified'), false);
  });
}

test('a non-persisted candidate is never reported as admitted', async () => {
  const store = memoryStore();
  const runtime = runtimeFor(store, 'ordering-preview');
  const cycle = await runAdaptiveToolOrderingCycle({ runtime, persist: false });
  assert.equal(cycle.status, 'candidate');
  assert.equal(store.memories.length, 0);
});

test('cancellation while awaiting the final verifier leaves no proven method', async () => {
  const controller = new AbortController();
  const store = memoryStore();
  const runtime = runtimeFor(store, 'ordering-proof', () => controller.abort());
  const cycle = await runAdaptiveToolOrderingCycle({ runtime, signal: controller.signal });
  assert.equal(controller.signal.aborted, true);
  assert.equal(cycle.status, 'not_run');
  assert.equal(cycle.reason, 'EXPERIMENT_CANCELLED');
  assert.equal(store.memories.length, 0);
  assert.equal(runtime.journal.entries.some(row => row.name === 'cognition.skill_verified'), false);
});

test('a same-revision read cannot stand in for another file or a multi-file goal', () => {
  const tools = catalogForCase({ tools: 'engineering' });
  const algorithm = candidateAlgorithmRecord(TOOL_ORDERING_CANDIDATES[0], {
    sourceDigest: sha('adaptive-tool-ordering'), lifecycle: 'admitted'
  });
  const path = 'mirror/check.gd';
  const read = { kind: 'tool', name: 'workspace_read_file', status: 'ok', input: { path },
    output: { path, sha256: sha('extends SceneTree'), content: 'extends SceneTree', workspaceRevision: 37 } };
  const options = { mission: { plan: [] }, receipts: [read], workspaceRevision: 37,
    isolatedCandidate: true, admittedAlgorithm: algorithm };
  assert.equal(rankMissionTools(tools, { ...options, goal: 'Läs mirror/check.gd' }).algorithmApplied, true);
  for (const goal of ['Läs mirror/project.godot', 'Läs mirror/check.gd och mirror/project.godot', 'Read other/check.gd']) {
    const result = rankMissionTools(tools, { ...options, goal });
    assert.equal(result.algorithmApplied, false);
    assert.deepEqual(result.tools, focusMissionTools(tools, { ...options, goal, isolatedCandidate: false }));
  }
});
