import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RunJournal } from '../src/core/journal.mjs';
import { createPatternEngine } from '../src/patterns/pattern-engine.mjs';
import { createCognitiveSkillEngine } from '../src/reality/cognitive-skill-engine.mjs';
import {
  createLocalSourceObserver,
  independentlyVerifyInvestigation,
  runInvestigation
} from '../src/reality/investigation-runtime.mjs';
import {
  attributeCognitiveSkillUse,
  closeCognitiveFlywheel,
  createIndependentPatternVerifier,
  createIndependentSkillVerifier,
  evaluateFlywheelStrategies,
  calibratedFlywheelOutcomes,
  recordFlywheelPrediction
} from '../src/reality/cognitive-flywheel.mjs';
import {
  createWorkspaceSourceObserver
} from '../src/reality/investigation-runtime.mjs';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { createHash } from 'node:crypto';

const goalDigest = goal => createHash('sha256').update(String(goal)).digest('hex');

async function fixtureRoot() {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-flywheel-'));
  await mkdir(join(root, 'src/runner'), { recursive: true });
  await writeFile(join(root, 'src/runner/worker-api.mjs'),
    "if (url.pathname === '/health' && request.method === 'GET') return health();\n" +
    "if (url.pathname === '/api/credits' && request.method === 'GET') return credits();\n");
  return root;
}

test('verified failure crystallizes a skill that a later runtime can retrieve after restart', async () => {
  const root = await fixtureRoot();
  const observer = createLocalSourceObserver({ root });
  const memories = [];
  const store = {
    async list() { return memories; },
    async remember(input) {
      const row = {
        id: 'mem_' + String(memories.length + 1).padStart(12, '0'),
        kind: input.kind, status: 'active', projectId: input.projectId,
        metadata: structuredClone(input.metadata)
      };
      memories.push(row);
      return { record: row };
    }
  };
  const goal = 'Inspect GET /health in Neuralwiz/nyaninja and report where it is implemented.';
  const first = createNyaNinjaRuntime({
    runId: 'flywheel-1', projectId: 'project-flywheel', missionId: 'mission-flywheel',
    projectMemoryStore: store,
    verifyPatternProof: async ({ scope }) => ({
      verified: true, independent: true, status: 'passed', scope, verifierId: 'independent-pattern-proof'
    })
  });
  await recordFlywheelPrediction({
    journal: first.journal, projectId: 'project-flywheel', goal, phase: 'recovery'
  });
  const predictionBefore = first.journal.entries.find(entry => entry.name === 'reality.prediction_recorded');
  const recovered = await runInvestigation({
    goal, journal: first.journal, observer, skillEngine: null, mode: 'recover', projectId: 'project-flywheel'
  });
  assert.equal(first.journal.entries.some(entry =>
    entry.kind === 'tool' && entry.seq > predictionBefore.seq), true);
  const skillEngine = createCognitiveSkillEngine({
    journal: first.journal, patternEngine: first.patternEngine, projectId: 'project-flywheel',
    verifySkill: createIndependentSkillVerifier({
      journal: first.journal, observer, goal, investigationResult: recovered
    }),
    persistSkill: async ({ skill, receipt }) => {
      await store.remember({
        projectId: 'project-flywheel', kind: 'lesson', status: 'active',
        text: 'Skill ' + skill.skillId, by: 'agent',
        source: { missionId: 'mission-flywheel', runId: 'flywheel-1' },
        metadata: {
          schema: 'nyaninja/cognitive-skill-memory/v1', projectId: 'project-flywheel', skill,
          verificationStatus: 'passed', independentVerifier: true,
          proofDigest: skill.proofDigest ?? skill.skillSha256,
          sourceReceipt: { runId: 'flywheel-1', receiptId: receipt.id, receiptHash: receipt.hash }
        }
      });
    }
  });
  const closed = await closeCognitiveFlywheel({
    journal: first.journal, skillEngine, projectId: 'project-flywheel', goal, observer, investigationResult: recovered
  });
  assert.equal(closed.verificationStatus, 'passed');
  assert.equal(closed.admittedStatus, 'proven_in_scope');
  assert.equal(closed.predictionResolved, true);

  const restarted = createNyaNinjaRuntime({
    runId: 'flywheel-restart', projectId: 'project-flywheel', missionId: 'mission-later',
    projectMemoryStore: store,
    verifyPatternProof: async ({ scope }) => ({
      verified: true, independent: true, status: 'passed', scope, verifierId: 'independent-pattern-proof'
    })
  });
  await restarted.patternEngine.hydrateProjectMemory(await store.list(), { projectId: 'project-flywheel' });
  await restarted.cognitiveSkillEngine.hydrateProjectMemory(await store.list(), { projectId: 'project-flywheel' });
  const later = await restarted.cognitiveSkillEngine.retrieveSkills({ query: 'Find GET /api/credits' });
  assert.equal(later.length, 1);
  assert.equal(later[0].status, 'proven_in_scope');
});

test('a degraded literal-repeat strategy is independently rejected', async () => {
  const root = await fixtureRoot();
  const observer = createLocalSourceObserver({ root });
  const journal = new RunJournal({
    runId: 'flywheel-degraded', projectId: 'project-flywheel', missionId: 'mission-degraded'
  });
  const goal = 'Inspect GET /health in Neuralwiz/nyaninja and report where it is implemented.';
  const baseline = await runInvestigation({
    goal, journal, observer, mode: 'baseline', projectId: 'project-flywheel'
  });
  const proof = await independentlyVerifyInvestigation({ goal, result: baseline, observer });
  assert.equal(baseline.falseConclusion, true);
  assert.equal(proof.status, 'failed');
  const patternEngine = createPatternEngine({
    journal, verifyProof: createIndependentPatternVerifier({ journal })
  });
  const skillEngine = createCognitiveSkillEngine({
    journal, patternEngine, projectId: 'project-flywheel',
    verifySkill: createIndependentSkillVerifier({
      journal, observer, goal, investigationResult: baseline
    })
  });
  const closed = await closeCognitiveFlywheel({
    journal, skillEngine, projectId: 'project-flywheel', goal, observer, investigationResult: baseline
  });
  assert.notEqual(closed.admittedStatus, 'proven_in_scope');
  assert.equal((await skillEngine.retrieveSkills({ query: goal })).length, 0);
});

test('skill reuse that worsens a later outcome triggers re-verification', async () => {
  const journal = new RunJournal({
    runId: 'flywheel-reuse', projectId: 'project-flywheel', missionId: 'mission-reuse'
  });
  const patternEngine = createPatternEngine({ journal });
  const skillEngine = createCognitiveSkillEngine({ journal, patternEngine, projectId: 'project-flywheel' });
  await journal.append({
    kind: 'cognition', name: 'skill.retrieval', status: 'ok',
    input: { goalDigest: goalDigest('Inspect GET /health') },
    output: { skillIds: ['skill-investigation-recovery'], authority: 'reference_only' }
  });
  await journal.append({
    kind: 'tool', name: 'workspace_search', status: 'ok',
    input: { query: "pathname === '/health'" }, output: { matchCount: 0 }
  });
  const closed = await closeCognitiveFlywheel({
    journal, skillEngine, projectId: 'project-flywheel',
    goal: 'Inspect GET /health', investigationResult: {
      schema: 'nyaninja/investigation-result/v1', status: 'failed', resultSha256: 'b'.repeat(64),
      skillUsed: true
    }
  });
  assert.equal(closed.degraded, true);
  assert.equal(closed.attribution.applied, true);
  assert.equal(closed.attribution.negativeTransfer, true);
  assert.equal(journal.entries.some(entry => entry.name === 'cognition.skill_reverification'), true);
});

test('runtime still fail-closes skill admission without an independent re-observation', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'flywheel-runtime' });
  await runtime.journal.append({
    kind: 'tool', name: 'source_search', status: 'ok',
    input: { query: "pathname === '/health'" }, output: { matchCount: 1 }
  });
  const receipt = runtime.journal.entries.at(-1);
  const candidate = await runtime.cognitiveSkillEngine.crystallizeInvestigationSkill({
    experience: {
      claim: 'Content search located the health implementation after a literal path miss.',
      independentVerification: {
        status: 'passed', independent: true, verified: true,
        verifierId: 'independent-investigation-verifier'
      }
    },
    sourceReceipts: [{
      id: receipt.id, hash: receipt.hash, name: receipt.name, status: receipt.status,
      input: receipt.input, output: receipt.output
    }]
  });
  await assert.rejects(runtime.cognitiveSkillEngine.admitSkill({
    skillId: candidate.skillId,
    verification: {
      verified: true, independent: true, status: 'passed',
      verifierId: 'independent-investigation-verifier',
      skillSha256: candidate.skillSha256
    }
  }), /COGNITIVE_SKILL_PROOF_GATE_FAILED/);
});

test('operator records retrieved skills as journal evidence', async () => {
  const runtime = createNyaNinjaRuntime({
    runId: 'flywheel-operator', projectId: 'project-flywheel', missionId: 'mission-operator',
    verifyPatternProof: async ({ scope }) => ({
      verified: true, independent: true, status: 'passed', scope, verifierId: 'independent-pattern-proof'
    }),
    verifySkill: async ({ skill, verification }) => ({ ...verification, skillSha256: skill.skillSha256 })
  });
  assert.equal(typeof runtime.cognitiveSkillEngine.retrieveSkills, 'function');
  const registry = new ToolRegistry().register({
    name: 'read_project', version: '1.0.0', description: 'Read project files.',
    risk: 'read', capabilities: ['project.read'], effects: ['workspace.read'],
    execute: async () => ({ ok: true })
  });
  let sawSkill = false;
  await runtime.runAgent({
    runId: 'flywheel-operator',
    goal: 'Find GET /api/credits in Neuralwiz/nyaninja',
    registry,
    authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
    model: {
      complete: async input => {
        sawSkill = input.messages.some(item => String(item.content ?? '').includes('Relevant verified investigation skills'));
        return { kind: 'final', text: 'observed' };
      }
    }
  });
  assert.equal(sawSkill, false);
});

test('workspace observer re-reads project files without a local source root', async () => {
  const files = new Map([
    ['src/runner/worker-api.mjs', "if (url.pathname === '/health' && request.method === 'GET') return health();\n"]
  ]);
  const observer = createWorkspaceSourceObserver({
    async listFiles() { return [...files.keys()].map(path => ({ path })); },
    async readFile({ path, offset = 0, maxChars = 24000 }) {
      const content = files.get(path);
      if (content == null) return null;
      return {
        path, content: content.slice(offset, offset + maxChars),
        nextOffset: offset + maxChars < content.length ? offset + maxChars : null
      };
    }
  });
  const found = await observer.search("pathname === '/health'");
  assert.equal(found.matches[0].path, 'src/runner/worker-api.mjs');
});

test('causal holdout and evolution cycle reject a degraded literal-repeat strategy', async () => {
  const journal = new RunJournal({
    runId: 'flywheel-compare', projectId: 'project-flywheel', missionId: 'mission-compare'
  });
  const compared = await evaluateFlywheelStrategies({
    journal, projectId: 'project-flywheel', runId: 'flywheel-compare',
    baseSha: 'a'.repeat(40),
    discovery: [
      { caseId: 'health', baselineCorrect: false, treatmentCorrect: true },
      { caseId: 'credits', baselineCorrect: false, treatmentCorrect: true },
      { caseId: 'chat', baselineCorrect: false, treatmentCorrect: true }
    ],
    holdout: [
      { caseId: 'mcp', baselineCorrect: false, treatmentCorrect: true },
      { caseId: 'github-callback', baselineCorrect: false, treatmentCorrect: true }
    ],
    baselineScore: 0, recoveredScore: 1, degradedScore: 0
  });
  assert.equal(compared.causal.status, 'admitted');
  assert.equal(compared.decision.selectedCandidateId, 'content-recovery');
  assert.equal(compared.decision.candidates.find(item => item.candidateId === 'literal-repeat').eligible, false);
});

test('worsened skill reuse is withheld from later retrieval', async () => {
  const root = await fixtureRoot();
  const observer = createLocalSourceObserver({ root });
  const memories = [];
  const store = {
    async list() { return memories; },
    async remember(input) {
      const row = {
        id: 'mem_' + String(memories.length + 1).padStart(12, '0'),
        kind: input.kind, status: 'active', projectId: input.projectId,
        metadata: structuredClone(input.metadata)
      };
      memories.push(row);
      return { record: row };
    }
  };
  const goal = 'Inspect GET /health in Neuralwiz/nyaninja and report where it is implemented.';
  const first = createNyaNinjaRuntime({
    runId: 'flywheel-degrade-1', projectId: 'project-flywheel', missionId: 'mission-degrade',
    projectMemoryStore: store,
    verifyPatternProof: async ({ scope }) => ({
      verified: true, independent: true, status: 'passed', scope, verifierId: 'independent-pattern-proof'
    })
  });
  const recovered = await runInvestigation({
    goal, journal: first.journal, observer, mode: 'recover', projectId: 'project-flywheel'
  });
  const skillEngine = createCognitiveSkillEngine({
    journal: first.journal, patternEngine: first.patternEngine, projectId: 'project-flywheel',
    verifySkill: createIndependentSkillVerifier({
      journal: first.journal, observer, goal, investigationResult: recovered
    }),
    persistSkill: async ({ skill, receipt }) => {
      await store.remember({
        projectId: 'project-flywheel', kind: 'lesson',
        metadata: {
          schema: 'nyaninja/cognitive-skill-memory/v1', projectId: 'project-flywheel', skill,
          verificationStatus: 'passed', independentVerifier: true,
          proofDigest: skill.proofDigest ?? skill.skillSha256,
          sourceReceipt: { runId: 'flywheel-degrade-1', receiptId: receipt.id, receiptHash: receipt.hash }
        }
      });
    }
  });
  const closed = await closeCognitiveFlywheel({
    journal: first.journal, skillEngine, projectId: 'project-flywheel', goal, observer, investigationResult: recovered
  });
  assert.equal(closed.admittedStatus, 'proven_in_scope');

  const later = createNyaNinjaRuntime({
    runId: 'flywheel-degrade-2', projectId: 'project-flywheel', missionId: 'mission-later-degrade',
    projectMemoryStore: store,
    verifyPatternProof: async ({ scope }) => ({
      verified: true, independent: true, status: 'passed', scope, verifierId: 'independent-pattern-proof'
    }),
    verifySkill: createIndependentSkillVerifier({ journal: null })
  });
  await later.patternEngine.hydrateProjectMemory(await store.list(), { projectId: 'project-flywheel' });
  await later.cognitiveSkillEngine.hydrateProjectMemory(await store.list(), { projectId: 'project-flywheel' });
  const reused = await later.cognitiveSkillEngine.retrieveSkills({ query: goal });
  assert.equal(reused.length, 1);
  await later.journal.append({
    kind: 'cognition', name: 'skill.retrieval', status: 'ok',
    input: { goalDigest: goalDigest(goal) },
    output: { skillIds: reused.map(item => item.skillId), authority: 'reference_only' }
  });
  await later.journal.append({
    kind: 'tool', name: 'workspace_search', status: 'failed',
    input: { query: "pathname === '/health'" }, output: { error: 'SOURCE_SEARCH_FAILED' }
  });
  const worsened = await runInvestigation({
    goal, journal: later.journal, observer, mode: 'baseline', projectId: 'project-flywheel'
  });
  const feedback = await closeCognitiveFlywheel({
    journal: later.journal, skillEngine: later.cognitiveSkillEngine, projectId: 'project-flywheel',
    goal, observer, investigationResult: { ...worsened, skillUsed: true }
  });
  assert.equal(feedback.degraded, true);
  assert.equal(feedback.attribution.applied, true);
  assert.equal((await later.cognitiveSkillEngine.retrieveSkills({ query: goal })).length, 0);
});

test('pattern proof rejects a failed journal receipt and unbound scope', async () => {
  const journal = new RunJournal({
    runId: 'flywheel-pattern-proof', projectId: 'project-flywheel', missionId: 'mission-pattern'
  });
  const failed = await journal.append({
    kind: 'tool', name: 'source_read', status: 'failed',
    input: { path: 'health' }, output: { error: 'SOURCE_READ_FAILED' }
  });
  const verify = createIndependentPatternVerifier({ journal });
  const rejected = await verify({
    pattern: { patternId: 'pat_investigation' },
    evidenceRefs: [failed.hash],
    scope: 'investigation'
  });
  assert.equal(rejected.verified, false);
  assert.equal(rejected.reason, 'INDEPENDENT_OUTCOME_REQUIRED');
});

test('pattern proof accepts a journal-bound skill verification in the declared scope', async () => {
  const journal = new RunJournal({
    runId: 'flywheel-skill-proof', projectId: 'project-flywheel', missionId: 'mission-skill-proof'
  });
  const skillSha256 = 'a'.repeat(64);
  const evidenceDigest = 'b'.repeat(64);
  await journal.append({
    kind: 'cognition', name: 'cognition.skill_verified', status: 'completed',
    input: { skillId: 'skill-adaptive-tool-ordering', skillSha256 },
    output: {
      status: 'passed', independent: true, verifierId: 'independent-investigation-verifier',
      evidenceDigest, skillSha256, grantsPermission: false
    }
  });
  await journal.append({
    kind: 'cognition', name: 'cognition.skill_recorded', status: 'unknown',
    input: { skillId: 'skill-adaptive-tool-ordering', skillSha256 },
    output: {
      skill: {
        skillSha256,
        patternIds: { primitives: ['pat_order'], pattern: 'pat_order_main', patternSystem: 'pat_order_sys', metaPattern: 'pat_order_meta' },
        validityScope: { domains: ['tool_ordering', 'code_development'] }
      }
    }
  });
  const verify = createIndependentPatternVerifier({ journal });
  const accepted = await verify({
    pattern: { patternId: 'pat_order' },
    evidenceRefs: [skillSha256, evidenceDigest],
    scope: 'tool_ordering'
  });
  assert.equal(accepted.verified, true);
  const unbound = await verify({
    pattern: { patternId: 'pat_order' },
    evidenceRefs: [skillSha256, evidenceDigest],
    scope: 'animation'
  });
  assert.equal(unbound.verified, false);
  assert.equal(unbound.reason, 'PATTERN_SCOPE_UNBOUND');
});

test('pattern proof rejects a skill verification receipt from a different skill', async () => {
  const journal = new RunJournal({
    runId: 'flywheel-cross-skill-proof', projectId: 'project-flywheel', missionId: 'mission-cross-skill'
  });
  const skillA = 'a'.repeat(64);
  const skillB = 'b'.repeat(64);
  const evidenceA = 'c'.repeat(64);
  await journal.append({
    kind: 'cognition', name: 'cognition.skill_verified', status: 'completed',
    input: { skillId: 'skill-a', skillSha256: skillA },
    output: {
      status: 'passed', independent: true, verifierId: 'independent-investigation-verifier',
      evidenceDigest: evidenceA, skillSha256: skillA, grantsPermission: false
    }
  });
  await journal.append({
    kind: 'cognition', name: 'cognition.skill_recorded', status: 'unknown',
    input: { skillId: 'skill-b', skillSha256: skillB },
    output: {
      skill: {
        skillSha256: skillB,
        patternIds: { primitives: ['pat_b'], pattern: 'pat_b_main', patternSystem: 'pat_b_sys', metaPattern: 'pat_b_meta' },
        validityScope: { domains: ['tool_ordering'] }
      }
    }
  });
  const verify = createIndependentPatternVerifier({ journal });
  const rejected = await verify({
    pattern: { patternId: 'pat_b' },
    evidenceRefs: [skillB, evidenceA],
    scope: 'tool_ordering'
  });
  assert.equal(rejected.verified, false);
  assert.equal(rejected.reason, 'INDEPENDENT_OUTCOME_REQUIRED');
});

test('closure without a prior forecast leaves calibration not_run', async () => {
  const journal = new RunJournal({
    runId: 'flywheel-no-forecast', projectId: 'project-flywheel', missionId: 'mission-forecast'
  });
  const patternEngine = createPatternEngine({ journal });
  const skillEngine = createCognitiveSkillEngine({ journal, patternEngine, projectId: 'project-flywheel' });
  const closed = await closeCognitiveFlywheel({
    journal, skillEngine, projectId: 'project-flywheel',
    goal: 'Inspect GET /health',
    investigationResult: {
      schema: 'nyaninja/investigation-result/v1', status: 'failed', resultSha256: 'b'.repeat(64)
    }
  });
  assert.equal(closed.predictionResolved, false);
  assert.equal(closed.prediction.status, 'not_run');
  assert.equal(closed.prediction.reason, 'PREDICTION_NOT_RECORDED_BEFORE_OBSERVATION');
  assert.equal(journal.entries.some(entry => entry.name === 'reality.prediction_recorded'), false);
});

test('later verified reuse does not demote an already proven skill', async () => {
  const root = await fixtureRoot();
  const observer = createLocalSourceObserver({ root });
  const memories = [];
  const store = {
    async list() { return memories; },
    async remember(input) {
      memories.push({
        id: 'mem_' + String(memories.length + 1).padStart(12, '0'),
        kind: input.kind, status: 'active', projectId: input.projectId,
        metadata: structuredClone(input.metadata)
      });
      return { record: memories.at(-1) };
    }
  };
  const goal = 'Inspect GET /health in Neuralwiz/nyaninja and report where it is implemented.';
  const first = createNyaNinjaRuntime({
    runId: 'flywheel-keep-1', projectId: 'project-flywheel', missionId: 'mission-keep',
    projectMemoryStore: store,
    verifyPatternProof: async ({ scope }) => ({
      verified: true, independent: true, status: 'passed', scope, verifierId: 'independent-pattern-proof'
    })
  });
  await recordFlywheelPrediction({
    journal: first.journal, projectId: 'project-flywheel', goal, phase: 'recovery'
  });
  const recovered = await runInvestigation({
    goal, journal: first.journal, observer, mode: 'recover', projectId: 'project-flywheel'
  });
  const skillEngine = createCognitiveSkillEngine({
    journal: first.journal, patternEngine: first.patternEngine, projectId: 'project-flywheel',
    verifySkill: createIndependentSkillVerifier({
      journal: first.journal, observer, goal, investigationResult: recovered
    }),
    persistSkill: async ({ skill, receipt }) => {
      await store.remember({
        projectId: 'project-flywheel', kind: 'lesson',
        text: 'Skill ' + skill.skillId, by: 'agent',
        source: { missionId: 'mission-keep', runId: 'flywheel-keep-1' },
        metadata: {
          schema: 'nyaninja/cognitive-skill-memory/v1', projectId: 'project-flywheel', skill,
          verificationStatus: 'passed', independentVerifier: true,
          proofDigest: skill.proofDigest ?? skill.skillSha256,
          sourceReceipt: { runId: 'flywheel-keep-1', receiptId: receipt.id, receiptHash: receipt.hash }
        }
      });
    }
  });
  const closed = await closeCognitiveFlywheel({
    journal: first.journal, skillEngine, projectId: 'project-flywheel', goal, observer, investigationResult: recovered
  });
  assert.equal(closed.admittedStatus, 'proven_in_scope');

  const later = createNyaNinjaRuntime({
    runId: 'flywheel-keep-2', projectId: 'project-flywheel', missionId: 'mission-keep-later',
    projectMemoryStore: store,
    verifyPatternProof: async ({ scope }) => ({
      verified: true, independent: true, status: 'passed', scope, verifierId: 'independent-pattern-proof'
    })
  });
  await later.patternEngine.hydrateProjectMemory(await store.list(), { projectId: 'project-flywheel' });
  await later.cognitiveSkillEngine.hydrateProjectMemory(await store.list(), { projectId: 'project-flywheel' });
  const laterGoal = 'Find GET /api/credits in Neuralwiz/nyaninja';
  const reused = await later.cognitiveSkillEngine.retrieveSkills({ query: laterGoal });
  assert.equal(reused.length, 1);
  const laterResult = await runInvestigation({
    goal: laterGoal, journal: later.journal, observer, mode: 'candidate',
    skill: reused[0], skillEngine: later.cognitiveSkillEngine, projectId: 'project-flywheel'
  });
  const feedback = await closeCognitiveFlywheel({
    journal: later.journal, skillEngine: later.cognitiveSkillEngine, projectId: 'project-flywheel',
    goal: laterGoal, observer, investigationResult: laterResult
  });
  assert.equal(feedback.verificationStatus, 'passed');
  assert.equal(feedback.admittedStatus, 'proven_in_scope');
  assert.equal((await later.cognitiveSkillEngine.retrieveSkills({ query: laterGoal })).length, 1);
});

test('skill outcome attribution ignores an earlier retrieval from another goal', async () => {
  const journal = new RunJournal({
    runId: 'flywheel-attribution', projectId: 'project-flywheel', missionId: 'mission-attribution'
  });
  const patternEngine = createPatternEngine({ journal });
  const skillEngine = createCognitiveSkillEngine({ journal, patternEngine, projectId: 'project-flywheel' });
  await journal.append({
    kind: 'cognition', name: 'skill.retrieval', status: 'ok',
    input: { goalDigest: goalDigest('Inspect GET /health') },
    output: { skillIds: ['skill-investigation-recovery'], authority: 'reference_only' }
  });
  await journal.append({
    kind: 'tool', name: 'source_read', status: 'failed',
    input: { path: 'other' }, output: { error: 'SOURCE_READ_FAILED' }
  });
  const closed = await closeCognitiveFlywheel({
    journal, skillEngine, projectId: 'project-flywheel',
    goal: 'Inspect GET /api/credits',
    investigationResult: {
      schema: 'nyaninja/investigation-result/v1', status: 'failed', resultSha256: 'd'.repeat(64)
    }
  });
  assert.deepEqual(closed.reusedSkillIds, []);
  assert.equal(closed.degraded, false);
  assert.equal(journal.entries.some(entry => entry.name === 'cognition.skill_reverification'), false);
});

test('an Operator investigation that cites the implementation can admit a skill', async () => {
  const root = await fixtureRoot();
  const observer = createLocalSourceObserver({ root });
  const journal = new RunJournal({
    runId: 'flywheel-operator-admit', projectId: 'project-flywheel', missionId: 'mission-operator-admit'
  });
  const runtime = createNyaNinjaRuntime({
    runId: 'flywheel-operator-admit', journal, projectId: 'project-flywheel', missionId: 'mission-operator-admit',
    investigationObserver: observer,
    verifyPatternProof: async ({ scope }) => ({
      verified: true, independent: true, status: 'passed', scope, verifierId: 'independent-pattern-proof'
    }),
    verifySkill: createIndependentSkillVerifier({ journal, observer })
  });
  const registry = new ToolRegistry()
    .register({
      name: 'workspace_search', version: '1.0.0', description: 'Search workspace source.',
      risk: 'read', capabilities: ['workspace.read'], effects: ['workspace.read'],
      inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      execute: async ({ query }) => observer.search(query, 'src/')
    });
  const goal = 'Inspect GET /health in Neuralwiz/nyaninja and report where it is implemented.';
  let step = 0;
  const result = await runtime.runAgent({
    runId: 'flywheel-operator-admit',
    goal,
    registry,
    authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
    model: {
      complete: async () => {
        step += 1;
        if (step === 1) {
          return { kind: 'tool_calls', calls: [{ id: 'c1', name: 'workspace_search', arguments: { query: "pathname === '/health'" } }] };
        }
        return { kind: 'final', text: 'GET /health is implemented in src/runner/worker-api.mjs.' };
      }
    }
  });
  assert.equal(result.status, 'completed');
  const closed = journal.entries.findLast(entry => entry.name === 'cognition.flywheel_closed');
  assert.equal(closed.output.verificationStatus, 'passed');
  assert.equal(closed.output.admittedStatus, 'proven_in_scope');
});

test('a literal Operator miss is not admitted as recovered experience', async () => {
  const root = await fixtureRoot();
  const observer = createLocalSourceObserver({ root });
  const journal = new RunJournal({
    runId: 'flywheel-operator-miss', projectId: 'project-flywheel', missionId: 'mission-operator-miss'
  });
  const runtime = createNyaNinjaRuntime({
    runId: 'flywheel-operator-miss', journal, projectId: 'project-flywheel', missionId: 'mission-operator-miss',
    investigationObserver: observer,
    verifyPatternProof: async ({ scope }) => ({
      verified: true, independent: true, status: 'passed', scope, verifierId: 'independent-pattern-proof'
    }),
    verifySkill: createIndependentSkillVerifier({ journal, observer })
  });
  const registry = new ToolRegistry()
    .register({
      name: 'workspace_read_file', version: '1.0.0', description: 'Read a workspace file.',
      risk: 'read', capabilities: ['workspace.read'], effects: ['workspace.read'],
      inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      execute: async ({ path }) => observer.read(path)
    });
  let step = 0;
  await runtime.runAgent({
    runId: 'flywheel-operator-miss',
    goal: 'Inspect GET /health in Neuralwiz/nyaninja and report where it is implemented.',
    registry,
    authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
    model: {
      complete: async () => {
        step += 1;
        if (step === 1) {
          return { kind: 'tool_calls', calls: [{ id: 'c1', name: 'workspace_read_file', arguments: { path: 'health' } }] };
        }
        return { kind: 'final', text: 'The literal path health is absent, so the route does not exist.' };
      }
    }
  });
  const closed = journal.entries.findLast(entry => entry.name === 'cognition.flywheel_closed');
  assert.notEqual(closed.output.admittedStatus, 'proven_in_scope');
  assert.equal((await runtime.cognitiveSkillEngine.retrieveSkills({
    query: 'Inspect GET /health in Neuralwiz/nyaninja and report where it is implemented.'
  })).length, 0);
});

test('listing workspace files does not admit an investigation skill', async () => {
  const root = await fixtureRoot();
  const observer = createLocalSourceObserver({ root });
  const journal = new RunJournal({
    runId: 'flywheel-operator-list', projectId: 'project-flywheel', missionId: 'mission-operator-list'
  });
  const runtime = createNyaNinjaRuntime({
    runId: 'flywheel-operator-list', journal, projectId: 'project-flywheel', missionId: 'mission-operator-list',
    investigationObserver: observer,
    verifyPatternProof: async ({ scope }) => ({
      verified: true, independent: true, status: 'passed', scope, verifierId: 'independent-pattern-proof'
    }),
    verifySkill: createIndependentSkillVerifier({ journal, observer })
  });
  const registry = new ToolRegistry()
    .register({
      name: 'workspace_list_files', version: '1.0.0', description: 'List workspace files.',
      risk: 'read', capabilities: ['workspace.read'], effects: ['workspace.read'],
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      execute: async () => observer.list('src/')
    });
  let step = 0;
  await runtime.runAgent({
    runId: 'flywheel-operator-list',
    goal: 'Inspect GET /health in Neuralwiz/nyaninja and report where it is implemented.',
    registry,
    authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
    model: {
      complete: async () => {
        step += 1;
        if (step === 1) {
          return { kind: 'tool_calls', calls: [{ id: 'c1', name: 'workspace_list_files', arguments: {} }] };
        }
        return { kind: 'final', text: 'I could not locate the implementation.' };
      }
    }
  });
  const closed = journal.entries.findLast(entry => entry.name === 'cognition.flywheel_closed');
  assert.notEqual(closed.output.verificationStatus, 'passed');
  assert.notEqual(closed.output.admittedStatus, 'proven_in_scope');
  assert.equal((await runtime.cognitiveSkillEngine.retrieveSkills({
    query: 'Inspect GET /health in Neuralwiz/nyaninja and report where it is implemented.'
  })).length, 0);
});

test('a failed read of the implementation path is not admitted', async () => {
  const root = await fixtureRoot();
  const observer = createLocalSourceObserver({ root });
  const journal = new RunJournal({
    runId: 'flywheel-operator-failed-read', projectId: 'project-flywheel', missionId: 'mission-operator-failed-read'
  });
  const runtime = createNyaNinjaRuntime({
    runId: 'flywheel-operator-failed-read', journal, projectId: 'project-flywheel',
    missionId: 'mission-operator-failed-read',
    investigationObserver: observer,
    verifyPatternProof: async ({ scope }) => ({
      verified: true, independent: true, status: 'passed', scope, verifierId: 'independent-pattern-proof'
    }),
    verifySkill: createIndependentSkillVerifier({ journal, observer })
  });
  const registry = new ToolRegistry()
    .register({
      name: 'workspace_read_file', version: '1.0.0', description: 'Read a workspace file.',
      risk: 'read', capabilities: ['workspace.read'], effects: ['workspace.read'],
      inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      execute: async () => { throw new Error('WORKSPACE_READ_FAILED'); }
    });
  let step = 0;
  await runtime.runAgent({
    runId: 'flywheel-operator-failed-read',
    goal: 'Inspect GET /health in Neuralwiz/nyaninja and report where it is implemented.',
    registry,
    authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
    model: {
      complete: async () => {
        step += 1;
        if (step === 1) {
          return {
            kind: 'tool_calls',
            calls: [{ id: 'c1', name: 'workspace_read_file', arguments: { path: 'src/runner/worker-api.mjs' } }]
          };
        }
        return { kind: 'final', text: 'The read failed, so the implementation is unknown.' };
      }
    }
  });
  const closed = journal.entries.findLast(entry => entry.name === 'cognition.flywheel_closed');
  assert.notEqual(closed.output.verificationStatus, 'passed');
  assert.notEqual(closed.output.admittedStatus, 'proven_in_scope');
});

test('a guessed implementation path in the Operator answer is not admitted', async () => {
  const root = await fixtureRoot();
  const observer = createLocalSourceObserver({ root });
  const journal = new RunJournal({
    runId: 'flywheel-operator-guess', projectId: 'project-flywheel', missionId: 'mission-operator-guess'
  });
  const runtime = createNyaNinjaRuntime({
    runId: 'flywheel-operator-guess', journal, projectId: 'project-flywheel', missionId: 'mission-operator-guess',
    investigationObserver: observer,
    verifyPatternProof: async ({ scope }) => ({
      verified: true, independent: true, status: 'passed', scope, verifierId: 'independent-pattern-proof'
    }),
    verifySkill: createIndependentSkillVerifier({ journal, observer })
  });
  const registry = new ToolRegistry()
    .register({
      name: 'workspace_read_file', version: '1.0.0', description: 'Read a workspace file.',
      risk: 'read', capabilities: ['workspace.read'], effects: ['workspace.read'],
      inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      execute: async ({ path }) => observer.read(path)
    });
  let step = 0;
  await runtime.runAgent({
    runId: 'flywheel-operator-guess',
    goal: 'Inspect GET /health in Neuralwiz/nyaninja and report where it is implemented.',
    registry,
    authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
    model: {
      complete: async () => {
        step += 1;
        if (step === 1) {
          return { kind: 'tool_calls', calls: [{ id: 'c1', name: 'workspace_read_file', arguments: { path: 'health' } }] };
        }
        return { kind: 'final', text: 'GET /health is implemented in src/runner/worker-api.mjs.' };
      }
    }
  });
  const closed = journal.entries.findLast(entry => entry.name === 'cognition.flywheel_closed');
  assert.notEqual(closed.output.admittedStatus, 'proven_in_scope');
  assert.equal((await runtime.cognitiveSkillEngine.retrieveSkills({
    query: 'Inspect GET /health in Neuralwiz/nyaninja and report where it is implemented.'
  })).length, 0);
});

test('a later run with the same investigation goal records a new forecast', async () => {
  const journal = new RunJournal({
    runId: 'flywheel-forecast-1', projectId: 'project-flywheel', missionId: 'mission-forecast'
  });
  const goal = 'Inspect GET /health in Neuralwiz/nyaninja and report where it is implemented.';
  const first = await recordFlywheelPrediction({
    journal, projectId: 'project-flywheel', goal, phase: 'investigation'
  });
  assert.equal(first.status, 'recorded');
  const later = new RunJournal({
    runId: 'flywheel-forecast-2', projectId: 'project-flywheel', missionId: 'mission-forecast'
  });
  const second = await recordFlywheelPrediction({
    journal: later, projectId: 'project-flywheel', goal, phase: 'investigation'
  });
  assert.equal(second.status, 'recorded');
  assert.notEqual(first.predictionId, second.predictionId);
  const uncertain = calibratedFlywheelOutcomes(journal, 'project-flywheel');
  assert.equal(uncertain.source, 'explicit_uncertainty');
  assert.deepEqual(uncertain.outcomes, [
    { id: 'recovered', probability: 0.5 },
    { id: 'unresolved', probability: 0.5 }
  ]);
  const recorded = journal.entries.find(entry => entry.name === 'reality.prediction_recorded');
  assert.equal(recorded.output.outcomes[0].probability, 0.5);
});

test('retrieved skill context is not treated as applied improvement', async () => {
  const journal = new RunJournal({
    runId: 'flywheel-false-attribution', projectId: 'project-flywheel', missionId: 'mission-false-attribution'
  });
  const patternEngine = createPatternEngine({ journal });
  const skillEngine = createCognitiveSkillEngine({ journal, patternEngine, projectId: 'project-flywheel' });
  const goal = 'Inspect GET /health';
  await journal.append({
    kind: 'cognition', name: 'skill.retrieval', status: 'ok',
    input: { goalDigest: goalDigest(goal) },
    output: { skillIds: ['skill-investigation-recovery'], authority: 'reference_only' }
  });
  await journal.append({
    kind: 'tool', name: 'workspace_read_file', status: 'failed',
    input: { path: 'health' }, output: { error: 'SOURCE_READ_FAILED' }
  });
  const closed = await closeCognitiveFlywheel({
    journal, skillEngine, projectId: 'project-flywheel', goal,
    investigationResult: {
      schema: 'nyaninja/investigation-result/v1', status: 'completed',
      resultSha256: 'c'.repeat(64), skillUsed: false
    }
  });
  assert.equal(closed.attribution.retrieved, true);
  assert.equal(closed.attribution.applied, false);
  assert.equal(closed.attribution.verifiedEffect, false);
  assert.equal(closed.attribution.falseAttribution, true);
  assert.equal(closed.degraded, false);
  assert.equal(journal.entries.some(entry => entry.name === 'cognition.skill_reverification'), false);
});

test('ordinary chat goals do not invent an investigation observation', async () => {
  const root = await fixtureRoot();
  const observer = createLocalSourceObserver({ root });
  const runtime = createNyaNinjaRuntime({
    runId: 'flywheel-chat', projectId: 'project-flywheel', missionId: 'mission-chat',
    investigationObserver: observer
  });
  const registry = new ToolRegistry().register({
    name: 'read_project', version: '1.0.0', description: 'Read project files.',
    risk: 'read', capabilities: ['project.read'], effects: ['workspace.read'],
    execute: async () => ({ ok: true })
  });
  await runtime.runAgent({
    runId: 'flywheel-chat',
    goal: 'Summarize the current project status.',
    registry,
    authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
    model: { complete: async () => ({ kind: 'final', text: 'status unchanged' }) }
  });
  assert.equal(runtime.journal.entries.some(entry =>
    entry.kind === 'tool' && ['source_read', 'source_search', 'live_observe'].includes(entry.name)), false);
  const closed = runtime.journal.entries.find(entry => entry.name === 'cognition.flywheel_closed');
  assert.equal(closed?.output?.verificationStatus, 'not_run');
  assert.equal(closed?.output?.attribution?.verifiedEffect, false);
});

test('successful skill application without a comparable baseline is not a verified improvement', async () => {
  const journal = new RunJournal({
    runId: 'flywheel-missing-baseline', projectId: 'project-flywheel', missionId: 'mission-missing-baseline'
  });
  const patternEngine = createPatternEngine({ journal });
  const skillEngine = createCognitiveSkillEngine({ journal, patternEngine, projectId: 'project-flywheel' });
  const goal = 'Inspect GET /health';
  const skillEngineView = {
    getSkill: () => ({ status: 'proven_in_scope' }),
    evaluateApplicability: () => ({ applicable: true })
  };
  await journal.append({
    kind: 'cognition', name: 'skill.retrieval', status: 'ok',
    input: { goalDigest: goalDigest(goal) },
    output: { skillIds: ['skill-investigation-recovery'], authority: 'reference_only' }
  });
  const attribution = attributeCognitiveSkillUse({
    journal, skillEngine: skillEngineView, goal,
    retrieval: journal.entries.find(entry => entry.name === 'skill.retrieval'),
    investigationResult: {
      schema: 'nyaninja/investigation-result/v1', status: 'completed',
      resultSha256: 'd'.repeat(64), skillUsed: true
    },
    verification: { status: 'passed' }
  });
  assert.equal(attribution.applied, true);
  assert.equal(attribution.successfulApplication, true);
  assert.equal(attribution.baselineObserved, false);
  assert.equal(attribution.measuredImprovement, false);
  assert.equal(attribution.verifiedEffect, false);

  const improved = attributeCognitiveSkillUse({
    journal, skillEngine: skillEngineView, goal,
    retrieval: journal.entries.find(entry => entry.name === 'skill.retrieval'),
    investigationResult: {
      schema: 'nyaninja/investigation-result/v1', status: 'completed',
      resultSha256: 'd'.repeat(64), skillUsed: true
    },
    verification: { status: 'passed' },
    baselineCorrect: false
  });
  assert.equal(improved.baselineObserved, true);
  assert.equal(improved.measuredImprovement, true);
  assert.equal(improved.verifiedEffect, true);

  const alreadyCorrect = attributeCognitiveSkillUse({
    journal, skillEngine: skillEngineView, goal,
    retrieval: journal.entries.find(entry => entry.name === 'skill.retrieval'),
    investigationResult: {
      schema: 'nyaninja/investigation-result/v1', status: 'completed',
      resultSha256: 'd'.repeat(64), skillUsed: true
    },
    verification: { status: 'passed' },
    baselineCorrect: true
  });
  assert.equal(alreadyCorrect.successfulApplication, true);
  assert.equal(alreadyCorrect.verifiedEffect, false);
});

test('flywheel closure does not record verified effect when the comparable baseline is absent', async () => {
  const journal = new RunJournal({
    runId: 'flywheel-close-missing-baseline', projectId: 'project-flywheel', missionId: 'mission-close-missing-baseline'
  });
  const patternEngine = createPatternEngine({ journal });
  const skillEngine = createCognitiveSkillEngine({ journal, patternEngine, projectId: 'project-flywheel' });
  const goal = 'Inspect GET /health';
  await journal.append({
    kind: 'cognition', name: 'skill.retrieval', status: 'ok',
    input: { goalDigest: goalDigest(goal) },
    output: { skillIds: ['skill-investigation-recovery'], authority: 'reference_only' }
  });
  const closed = await closeCognitiveFlywheel({
    journal, skillEngine, projectId: 'project-flywheel', goal,
    investigationResult: {
      schema: 'nyaninja/investigation-result/v1', status: 'completed',
      resultSha256: 'e'.repeat(64), skillUsed: true
    }
  });
  assert.equal(closed.attribution.baselineObserved, false);
  assert.equal(closed.attribution.verifiedEffect, false);
});
