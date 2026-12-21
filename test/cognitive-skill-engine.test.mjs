import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RunJournal } from '../src/core/journal.mjs';
import { createPatternEngine } from '../src/patterns/pattern-engine.mjs';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import {
  createCognitiveSkillEngine,
  FROZEN_SKILL_VERIFICATION,
  verifyCognitiveSkill
} from '../src/reality/cognitive-skill-engine.mjs';
import {
  createLocalSourceObserver,
  identifyInvestigationObject,
  independentlyVerifyInvestigation,
  lineDefinesInvestigatedSymbol,
  runInvestigation
} from '../src/reality/investigation-runtime.mjs';
import { classifyEvidenceLayers } from '../src/reality/evidence-layers.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';

async function fixtureRoot() {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-skill-'));
  await mkdir(join(root, 'src/runner'), { recursive: true });
  await mkdir(join(root, 'src/core'), { recursive: true });
  await writeFile(join(root, 'src/runner/worker-api.mjs'),
    "if (url.pathname === '/health' && request.method === 'GET') {\n  return health();\n}\n" +
    "if (url.pathname === '/api/credits' && request.method === 'GET') return credits();\n" +
    "if (url.pathname === '/mcp' && request.method === 'GET') return mcp();\n");
  await writeFile(join(root, 'src/core/journal.mjs'), 'export class RunJournal {}\n');
  return root;
}

function engines(runId = 'skill-1') {
  const journal = new RunJournal({ runId, missionId: 'mission-skill', projectId: 'project-skill' });
  const patternEngine = createPatternEngine({
    journal,
    verifyProof: async ({ scope }) => ({
      verified: true, independent: true, status: 'passed', scope, verifierId: 'independent-investigation-verifier'
    })
  });
  const skillEngine = createCognitiveSkillEngine({
    journal, patternEngine,
    verifySkill: async ({ skill, verification }) => ({
      ...verification, skillSha256: skill.skillSha256
    })
  });
  return { journal, patternEngine, skillEngine };
}

test('evidence layers keep provenance distinct from semantic support and causality', () => {
  const layers = classifyEvidenceLayers({
    journalIntegrity: 'valid',
    citationsMatched: true,
    claim: 'GET /health is broken in production.',
    receipts: [{
      name: 'github_inspect_public_source', status: 'failed',
      output: { error: 'GITHUB_RATE_LIMITED' }
    }]
  });
  assert.equal(layers.provenance, 'matched');
  assert.equal(layers.semanticSupport, 'unsupported');
  assert.equal(layers.causalEvidence, 'not_established');
  assert.equal(layers.generalization, 'not_established');
  assert.equal(layers.workMethod, false);
});

test('investigation object identification is generic across routes and symbols', () => {
  assert.equal(identifyInvestigationObject('Inspect GET /health in Neuralwiz/nyaninja').locator, '/health');
  assert.equal(identifyInvestigationObject('Find GET /api/credits').query, "pathname === '/api/credits'");
  assert.equal(identifyInvestigationObject('Find the RunJournal class').locator, 'RunJournal');
  assert.equal(identifyInvestigationObject('Find the RunJournal class in the current repository').locator, 'RunJournal');
  assert.equal(identifyInvestigationObject('Find the function runAgent').locator, 'runAgent');
  assert.equal(identifyInvestigationObject('Find composeObservationWorkingSet class function handler symbol').locator, 'composeObservationWorkingSet');
  assert.equal(identifyInvestigationObject('Observe live GET https://nyaninja.cryptchat.chat/health').kind, 'web_page');
});

test('investigation locates registered tool names and reports truncated source lists', async () => {
  const root = await fixtureRoot();
  await writeFile(join(root, 'src/runner/worker-api.mjs'),
    "if (url.pathname === '/health' && request.method === 'GET') {\n  return health();\n}\n" +
    "registry.register({\n  name: 'product_source_checkout',\n  execute: async () => ({ ok: true })\n});\n" +
    "// product_source_checkout is mentioned here without being registered\n");
  for (let index = 0; index < 120; index += 1) {
    await writeFile(join(root, 'src/core/generated-' + String(index).padStart(3, '0') + '.mjs'), 'export const n = ' + index + ';\n');
  }
  const observer = createLocalSourceObserver({ root });
  const listing = await observer.list('src/');
  assert.equal(listing.truncated, true);
  assert.equal(listing.files.length, 100);
  assert.ok(listing.fileCount > 100);
  assert.equal(lineDefinesInvestigatedSymbol("  name: 'product_source_checkout',", 'product_source_checkout'), true);
  assert.equal(lineDefinesInvestigatedSymbol('// product_source_checkout is mentioned here without being registered', 'product_source_checkout'), false);

  const journal = new RunJournal({ runId: 'tool-name', projectId: 'project-skill' });
  const recovered = await runInvestigation({
    goal: 'Find product_source_checkout',
    journal, observer, mode: 'recover'
  });
  assert.equal(recovered.status, 'completed');
  assert.equal(recovered.implementation.path, 'src/runner/worker-api.mjs');
  const verification = await independentlyVerifyInvestigation({
    goal: 'Find product_source_checkout', result: recovered, observer
  });
  assert.equal(verification.status, 'passed');

  const commentOnly = await mkdtemp(join(tmpdir(), 'nyaninja-skill-comment-'));
  await mkdir(join(commentOnly, 'src/runner'), { recursive: true });
  await writeFile(join(commentOnly, 'src/runner/notes.mjs'), '// name: \'github_diagnose_source\'\nexport const unused = true;\n');
  const missed = await runInvestigation({
    goal: 'Find github_diagnose_source',
    journal: new RunJournal({ runId: 'comment-only', projectId: 'project-skill' }),
    observer: createLocalSourceObserver({ root: commentOnly }),
    mode: 'recover'
  });
  assert.equal(missed.status, 'failed');
  assert.equal(missed.conclusion, 'investigation_unresolved');
});

test('baseline literal-path investigation fails closed on the health route', async () => {
  const root = await fixtureRoot();
  const journal = new RunJournal({ runId: 'baseline-health', projectId: 'project-skill' });
  const result = await runInvestigation({
    goal: 'Inspect GET /health in Neuralwiz/nyaninja',
    journal, observer: createLocalSourceObserver({ root }), mode: 'baseline'
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.falseConclusion, true);
  assert.equal(result.skillUsed, false);
});

test('friction-only experience cannot crystallize a work method', async () => {
  const { journal, skillEngine } = engines('friction-skill');
  await journal.append({
    kind: 'tool', name: 'github_inspect_public_source', status: 'failed',
    input: { repository: 'Neuralwiz/nyaninja' }, output: { error: 'GITHUB_RATE_LIMITED' }
  });
  await assert.rejects(skillEngine.crystallizeInvestigationSkill({
    experience: {
      frictionOnly: true,
      claim: 'Public GitHub inspection stalled after a rate limit.',
      independentVerification: { status: 'passed', independent: true }
    },
    sourceReceipts: [{ id: journal.entries[0].id, hash: journal.entries[0].hash, name: journal.entries[0].name, status: 'failed' }]
  }), /COGNITIVE_SKILL_FRICTION_NOT_A_WORK_METHOD/);
});

test('verified investigation crystallizes a Pattern Engine skill that later missions can reuse', async () => {
  const root = await fixtureRoot();
  const observer = createLocalSourceObserver({ root });
  const { journal, skillEngine } = engines('skill-reuse');
  const recovered = await runInvestigation({
    goal: 'Inspect GET /health in Neuralwiz/nyaninja',
    journal, observer,     skillEngine, mode: 'recover'
  });
  const verification = await independentlyVerifyInvestigation({
    goal: 'Inspect GET /health in Neuralwiz/nyaninja', result: recovered, observer
  });
  assert.equal(verification.status, 'passed');
  const receipts = journal.entries.filter(entry => entry.kind === 'tool' && entry.status === 'ok');
  const candidate = await skillEngine.crystallizeInvestigationSkill({
    experience: {
      claim: 'Content search located the health implementation after a literal path miss.',
      independentVerification: verification
    },
    sourceReceipts: receipts.map(entry => ({
      id: entry.id, hash: entry.hash, name: entry.name, status: entry.status,
      input: entry.input, output: entry.output
    }))
  });
  assert.equal(verifyCognitiveSkill(candidate), true);
  assert.deepEqual(candidate.verificationRequirements, FROZEN_SKILL_VERIFICATION);
  const admitted = await skillEngine.admitSkill({
    skillId: candidate.skillId,
    verification: { ...verification, skillSha256: candidate.skillSha256 }
  });
  assert.equal(admitted.status, 'proven_in_scope');
  assert.equal(admitted.changesVerification, false);
  assert.equal(admitted.grantsPermission, false);

  const later = await runInvestigation({
    goal: 'Find GET /api/credits',
    journal: new RunJournal({ runId: 'later-credits', projectId: 'project-skill' }),
    observer, skillEngine, mode: 'candidate',
    skill: (await skillEngine.retrieveSkills({ query: 'Find GET /api/credits' }))[0]
  });
  const laterProof = await independentlyVerifyInvestigation({
    goal: 'Find GET /api/credits', result: later, observer
  });
  assert.equal(later.skillUsed, true);
  assert.equal(laterProof.status, 'passed');
  assert.match(later.implementation.path, /worker-api\.mjs$/);

  const baselineLater = await runInvestigation({
    goal: 'Find GET /api/credits',
    journal: new RunJournal({ runId: 'later-baseline', projectId: 'project-skill' }),
    observer, mode: 'baseline'
  });
  assert.equal(baselineLater.status, 'failed');
});

test('caller-supplied receipt hashes cannot crystallize a skill', async () => {
  const { journal, skillEngine } = engines('fake-receipt');
  await journal.append({
    kind: 'tool', name: 'source_search', status: 'ok',
    input: { query: "pathname === '/health'" }, output: { matchCount: 1 }
  });
  await assert.rejects(skillEngine.crystallizeInvestigationSkill({
    experience: {
      claim: 'Content search located the health implementation after a literal path miss.',
      independentVerification: { status: 'passed', independent: true }
    },
    sourceReceipts: [{ id: 'r999', hash: 'a'.repeat(64), name: 'source_search', status: 'ok' }]
  }), /COGNITIVE_SKILL_PROVENANCE_REQUIRED/);
});

test('falsified backing patterns stop skill retrieval', async () => {
  const root = await fixtureRoot();
  const observer = createLocalSourceObserver({ root });
  const { journal, patternEngine, skillEngine } = engines('falsified-skill');
  const recovered = await runInvestigation({
    goal: 'Inspect GET /health in Neuralwiz/nyaninja',
    journal, observer, skillEngine, mode: 'recover'
  });
  const verification = await independentlyVerifyInvestigation({
    goal: 'Inspect GET /health in Neuralwiz/nyaninja', result: recovered, observer
  });
  const receipts = journal.entries.filter(entry => entry.kind === 'tool' && entry.status === 'ok');
  const candidate = await skillEngine.crystallizeInvestigationSkill({
    experience: {
      claim: 'Content search located the health implementation after a literal path miss.',
      independentVerification: verification
    },
    sourceReceipts: receipts.map(entry => ({
      id: entry.id, hash: entry.hash, name: entry.name, status: entry.status
    }))
  });
  const admitted = await skillEngine.admitSkill({
    skillId: candidate.skillId,
    verification: { ...verification, skillSha256: candidate.skillSha256 }
  });
  assert.equal((await skillEngine.retrieveSkills({ query: 'Inspect GET /health' })).length, 1);
  for (const patternId of [
    ...admitted.patternIds.primitives, admitted.patternIds.pattern,
    admitted.patternIds.patternSystem, admitted.patternIds.metaPattern
  ]) {
    await patternEngine.recordOutcome({
      patternId, outcome: 'falsified', evidenceRefs: ['counterexample'],
      verificationStatus: 'failed', conclusion: 'A counterexample disproved the investigation skill'
    });
  }
  assert.equal((await skillEngine.retrieveSkills({ query: 'Inspect GET /health' })).length, 0);
});

test('independent verification fails closed without a live adapter and rejects the wrong HTTP method', async () => {
  const root = await fixtureRoot();
  const observer = createLocalSourceObserver({ root });
  const live = await independentlyVerifyInvestigation({
    goal: 'Observe live GET https://nyaninja.cryptchat.chat/health',
    result: {
      schema: 'nyaninja/investigation-result/v1',
      falseConclusion: false,
      live: { tag: 'invented' },
      implementation: null,
      resultSha256: 'a'.repeat(64)
    },
    observer
  });
  assert.equal(live.status, 'not_run');
  const journal = new RunJournal({ runId: 'delete-health', projectId: 'project-skill' });
  const recovered = await runInvestigation({
    goal: 'Inspect GET /health in Neuralwiz/nyaninja',
    journal, observer, mode: 'recover'
  });
  const wrongMethod = await independentlyVerifyInvestigation({
    goal: 'Find DELETE /health in Neuralwiz/nyaninja',
    result: recovered, observer
  });
  assert.equal(wrongMethod.status, 'failed');
});

test('a proven skill survives a new runtime through existing project memory', async () => {
  const root = await fixtureRoot();
  const observer = createLocalSourceObserver({ root });
  const memories = [];
  const projectMemoryStore = {
    async remember(input) {
      const row = {
        id: 'mem_skillreuse01', kind: input.kind, status: 'active',
        metadata: structuredClone(input.metadata), projectId: input.projectId
      };
      memories.push(row);
      return { created: true, record: row };
    },
    async list() { return structuredClone(memories); }
  };
  const first = createNyaNinjaRuntime({
    runId: 'skill-memory-run-one', projectId: 'project-skill', missionId: 'mission-one',
    projectMemoryStore,
    verifyPatternProof: async ({ scope }) => ({
      verified: true, independent: true, status: 'passed', scope,
      verifierId: 'independent-investigation-verifier'
    })
  });
  // Runtime admission stays fail-closed; persist through the same project memory
  // adapter the Operator uses after an injected independent verifier admits.
  const { createCognitiveSkillEngine } = await import('../src/reality/cognitive-skill-engine.mjs');
  const skillEngine = createCognitiveSkillEngine({
    journal: first.journal,
    patternEngine: first.patternEngine,
    projectId: 'project-skill',
    verifySkill: async ({ skill, verification }) => ({ ...verification, skillSha256: skill.skillSha256 }),
    persistSkill: async ({ skill, receipt }) => {
      await projectMemoryStore.remember({
        projectId: 'project-skill', kind: 'lesson',
        text: 'Skill ' + skill.skillId,
        by: 'agent', source: { missionId: 'mission-one', runId: 'skill-memory-run-one' },
        metadata: {
          schema: 'nyaninja/cognitive-skill-memory/v1', projectId: 'project-skill', skill,
          verificationStatus: 'passed', independentVerifier: true,
          proofDigest: skill.proofDigest ?? skill.skillSha256,
          sourceReceipt: { runId: 'skill-memory-run-one', receiptId: receipt.id, receiptHash: receipt.hash }
        }
      });
    }
  });
  const recovered = await runInvestigation({
    goal: 'Inspect GET /health in Neuralwiz/nyaninja',
    journal: first.journal, observer, skillEngine, mode: 'recover'
  });
  const verification = await independentlyVerifyInvestigation({
    goal: 'Inspect GET /health in Neuralwiz/nyaninja', result: recovered, observer
  });
  const receipts = first.journal.entries.filter(entry => entry.kind === 'tool' && entry.status === 'ok');
  const candidate = await skillEngine.crystallizeInvestigationSkill({
    experience: {
      claim: 'Content search located the health implementation after a literal path miss.',
      independentVerification: verification
    },
    sourceReceipts: receipts.map(entry => ({ id: entry.id, hash: entry.hash }))
  });
  await skillEngine.admitSkill({
    skillId: candidate.skillId,
    verification: { ...verification, skillSha256: candidate.skillSha256 }
  });
  assert.equal(memories.some(item => item.metadata?.schema === 'nyaninja/cognitive-skill-memory/v1'), true);

  const second = createNyaNinjaRuntime({
    runId: 'skill-memory-run-two', projectId: 'project-skill', missionId: 'mission-two',
    projectMemoryStore,
    verifyPatternProof: async ({ scope }) => ({
      verified: true, independent: true, status: 'passed', scope,
      verifierId: 'independent-investigation-verifier'
    })
  });
  await second.patternEngine.hydrateProjectMemory(await projectMemoryStore.list(), { projectId: 'project-skill' });
  await second.cognitiveSkillEngine.hydrateProjectMemory(await projectMemoryStore.list(), { projectId: 'project-skill' });
  const restored = await second.cognitiveSkillEngine.retrieveSkills({ query: 'Find GET /api/credits' });
  assert.equal(restored.length, 1);
  assert.equal(restored[0].status, 'proven_in_scope');

  let received = null;
  await second.runAgent({
    runId: 'skill-memory-run-two',
    goal: 'Find GET /api/credits in Neuralwiz/nyaninja',
    registry: new ToolRegistry().register({
      name: 'read_project', version: '1.0.0', description: 'Read project files.',
      risk: 'read', capabilities: ['project.read'], effects: ['workspace.read'],
      execute: async () => ({ ok: true })
    }),
    authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
    model: {
      provider: 'test', model: 'same-model',
      complete: async input => {
        received = input.messages;
        return { kind: 'final', text: 'Skill context observed.' };
      }
    }
  });
  assert.equal(received.some(item => typeof item.content === 'string' &&
    item.content.includes('Relevant verified investigation skills')), true);

  const later = await runInvestigation({
    goal: 'Find GET /api/credits',
    journal: second.journal, observer, skillEngine: second.cognitiveSkillEngine,
    mode: 'candidate', skill: restored[0]
  });
  const laterProof = await independentlyVerifyInvestigation({
    goal: 'Find GET /api/credits', result: later, observer
  });
  assert.equal(later.skillUsed, true);
  assert.equal(laterProof.status, 'passed');
});

test('runtime exposes the cognitive skill engine without granting authority', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'skill-runtime' });
  assert.equal(typeof runtime.cognitiveSkillEngine.retrieveSkills, 'function');
  const graph = runtime.getCapabilityGraph();
  assert.equal(graph.capabilities.some(node => node.id === 'cognitive-skill-engine'), true);
  assert.equal(graph.permissionsChanged, false);
  await runtime.journal.append({
    kind: 'tool', name: 'source_search', status: 'ok',
    input: { query: "pathname === '/health'" },
    output: { matchCount: 1 }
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
