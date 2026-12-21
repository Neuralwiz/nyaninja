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
  runInvestigation
} from '../src/reality/investigation-runtime.mjs';
import { classifyEvidenceLayers } from '../src/reality/evidence-layers.mjs';

async function fixtureRoot() {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-skill-'));
  await mkdir(join(root, 'src/runner'), { recursive: true });
  await mkdir(join(root, 'src/core'), { recursive: true });
  await writeFile(join(root, 'src/runner/worker-api.mjs'),
    "if (url.pathname === '/health' && request.method === 'GET') {\n  return health();\n}\n" +
    "if (url.pathname === '/api/credits' && request.method === 'GET') return credits();\n" +
    "if (url.pathname === '/mcp') return mcp();\n");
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
  assert.equal(identifyInvestigationObject('Observe live GET https://nyaninja.cryptchat.chat/health').kind, 'web_page');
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
