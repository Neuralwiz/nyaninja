import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { RunJournal, canonicalJson } from '../src/core/journal.mjs';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { createXaiResponsesModel } from '../src/repair/xai-responses-model.mjs';
import { wrapDelegatedGrantCostBudget } from '../src/runner/delegated-agent-grant-store.mjs';
import { createDurableObjectProjectMemoryStore } from '../src/core/project-memory.mjs';
import { createCognitiveSkillEngine } from '../src/reality/cognitive-skill-engine.mjs';
import { runInvestigation, independentlyVerifyInvestigation } from '../src/reality/investigation-runtime.mjs';
import { runMissionIntelligencePulse } from '../src/core/mission-intelligence-pulse.mjs';
import { consolidateMissionExperience } from '../src/reality/experience-consolidation.mjs';

const answerPolicy = { validate: async () => ({ ok: true }), strip: async text => text };
const authorizeTool = async () => ({ allowed: true });
const projectId = 'experience-project';
const missionId = 'source-study';
const goal = 'Inspect POST /salinity';
const hash = body => createHash('sha256').update(canonicalJson(body)).digest('hex');
const file = [
  "if (url.pathname === '/salinity' && request.method === 'POST') return sample()",
  "if (url.pathname === '/depth' && request.method === 'GET') return depth()",
  "if (url.pathname === '/air' && request.method === 'PATCH') return adjust()"
];
const observer = {
  async read(path) {
    if (path !== 'src/probes.mjs') throw new Error('NOT_FOUND');
    return { path, content: file.join('\n'), digest: hash(file) };
  },
  async search(query) {
    const matches = file.map((text, i) => ({ path: 'src/probes.mjs', text, line: i + 1 }))
      .filter(row => row.text.includes(query));
    return { matches, digest: hash(matches) };
  },
  async list() { return { files: ['src/probes.mjs'], digest: hash(file) }; }
};
const investigate = (target, journal = new RunJournal({ runId: 'probe', projectId, missionId })) =>
  runInvestigation({ goal: target, journal, projectId, observer, mode: 'recover' });
const verify = (result, target = goal) => independentlyVerifyInvestigation({ goal: target, result, observer });

for (const [label, change] of [
  ['unbound result digest', row => { row.observations++; }],
  ['wrong line with fresh digest', row => { row.implementation.line = 2; }],
  ['stale search with fresh digest', row => { row.implementation.digest = '0'.repeat(64); }],
  ['mismatched source text', row => { row.implementation.text = file[2]; }],
  ['failed execution', row => { row.status = 'failed'; }]
]) test('independent source verification rejects ' + label, async () => {
  const result = structuredClone(await investigate(goal));
  assert.equal((await verify(result)).status, 'passed');
  change(result);
  if (!label.startsWith('unbound')) {
    delete result.resultSha256;
    result.resultSha256 = hash(result);
  }
  assert.equal((await verify(result)).status, 'failed');
});

test('another route in the same file cannot prove the method', async () => {
  const target = 'Inspect GET /salinity';
  assert.equal((await verify(await investigate(target), target)).status, 'failed');
});

test('consolidation identifies denied model work as a resource question in the next pulse', async () => {
  const journal = new RunJournal({ runId: 'short-grant', projectId, missionId });
  await journal.append({ kind: 'model', name: 'complete', status: 'blocked', input: { step: 1 },
    output: { error: 'COST_CEILING_EXCEEDED', reservationReason: 'DELEGATED_AGENT_BUDGET_EXCEEDED',
      requestedMicroUsd: 300000, remainingMicroUsd: 210000 } });
  await consolidateMissionExperience({ journal });
  const result = await runMissionIntelligencePulse({ journal, missionId, projectId });
  assert.equal(result.modelCalls, 0);
  assert.equal(result.nextQuestionId, 'model-reservation-fit');
});

test('the paid adapter can retry a smaller tool catalog after denial without raising the grant', async () => {
  const registry = new ToolRegistry();
  for (let i = 0; i < 32; i++) registry.register({
    name: 'sensor_' + i, description: 'Read sensor. ' + 'x'.repeat(3000), risk: 'read', execute: async () => ({})
  });
  const calls = [], reservations = [];
  const costBudget = wrapDelegatedGrantCostBudget({
    async reserve(row) { reservations.push(row); return { reserved: true }; },
    async settle() { return { settled: true }; }
  }, 0.12);
  const model = createXaiResponsesModel({
    apiKey: 'fixture', model: 'grok-4.3', costBudget, requireCostBudget: true,
    fetchImpl: async (url, init) => {
      calls.push(JSON.parse(init.body));
      return new Response('data: ' + JSON.stringify({ type: 'response.completed', response: {
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'Recorded.' }] }],
        usage: { input_tokens: 200, output_tokens: 10 }
      } }) + '\n\n');
    }
  });
  const result = await runAgent({ runId: 'grant-retry', goal: 'Read the sensor status', model, registry,
    authorizeTool, answerPolicy, policy: runPolicy({ compactSelfModel: true, maxSteps: 2 }) });
  assert.equal(result.status, 'completed');
  assert.equal(calls.length, 1);
  assert.equal(reservations.length, 1);
  assert.ok(reservations[0].amountMicroUsd <= 120000);
  assert.ok(calls[0].tools.length > 0 && calls[0].tools.length < 32);
  const map = calls[0].input.find(item => item.content?.startsWith('CURRENT RUNTIME TOOL MAP'));
  assert.deepEqual(JSON.parse(map.content.slice(map.content.indexOf('{'))).availableToolNames,
    calls[0].tools.map(tool => tool.name).sort());
});

for (const invalidated of [true, false]) test('checkpoint refreshes skill context exactly once, invalidated=' + invalidated, async () => {
  let saved, seen;
  const checkpointStore = {
    get: async () => saved,
    save: async ({ checkpoint }) => { saved = { version: 1, integrity: 'verified', checkpoint }; return { saved: true, version: 1 }; },
    clear: async () => ({ cleared: true })
  };
  const registry = new ToolRegistry().register({ name: 'read_probe', description: 'Read', risk: 'read', execute: async () => ({ ok: true }) });
  const args = { runId: 'resume-study', registry, goal, checkpointStore, answerPolicy, authorizeTool };
  const cognitiveSkillEngine = { retrieveSkills: async () => [{ skillId: 'previous-reference' }] };
  await runAgent({ ...args, cognitiveSkillEngine, policy: runPolicy({ maxSteps: 1 }),
    model: { complete: async () => ({ kind: 'tool_calls', calls: [{ name: 'read_probe', id: 'one', arguments: {} }] }) } });
  await runAgent({ ...args, cognitiveSkillEngine: invalidated ? { retrieveSkills: async () => [] } : cognitiveSkillEngine,
    model: { complete: async ({ messages }) => { seen = messages; return { kind: 'final', text: 'Observed' }; } } });
  assert.ok(seen.some(row => row.role === 'tool'));
  assert.equal(seen.filter(row => row.content?.includes('previous-reference')).length, invalidated ? 0 : 1);
});

async function study() {
  const rows = new Map();
  const storage = {
    transactionSync: fn => fn(),
    kv: { get: key => structuredClone(rows.get(key)), put: (key, value) => rows.set(key, structuredClone(value)),
      delete: key => rows.delete(key), list: ({ prefix }) => [...rows].filter(([key]) => key.startsWith(prefix)) }
  };
  const memory = createDurableObjectProjectMemoryStore({ storage });
  const first = createNyaNinjaRuntime({ runId: 'study-first', projectId, missionId, projectMemoryStore: memory,
    verifyPatternProof: async ({ scope }) => ({ ...await verify(result), scope }) });
  const result = await investigate(goal, first.journal);
  const proof = await verify(result);
  assert.equal(proof.status, 'passed');
  const sourceReceipts = first.journal.entries.filter(row => row.kind === 'tool' && row.status === 'ok');
  const engine = createCognitiveSkillEngine({ journal: first.journal, patternEngine: first.patternEngine, projectId,
    verifySkill: async ({ skill }) => ({ ...await verify(result), skillSha256: skill.skillSha256 }),
    persistSkill: ({ skill, receipt }) => memory.remember({
      projectId, kind: 'lesson', text: 'Skill ' + skill.skillId, by: 'agent', source: { missionId, runId: receipt.runId },
      metadata: { schema: 'nyaninja/cognitive-skill-memory/v1', projectId, skill, verificationStatus: 'passed',
        independentVerifier: true, proofDigest: skill.proofDigest,
        sourceReceipt: { runId: receipt.runId, receiptId: receipt.id, receiptHash: receipt.hash } }
    })
  });
  const candidate = await engine.crystallizeInvestigationSkill({
    sourceReceipts, experience: { claim: 'Source search located the route.', independentVerification: proof }
  });
  const admitted = await engine.admitSkill({ skillId: candidate.skillId });
  const records = await memory.list({ projectId });
  async function restart(input = records) {
    const next = createNyaNinjaRuntime({ runId: 'study-next', missionId: 'next', projectId, projectMemoryStore: memory });
    await next.patternEngine.hydrateProjectMemory(input, { projectId });
    await next.cognitiveSkillEngine.hydrateProjectMemory(input, { projectId });
    return next;
  }
  return { admitted, records, restart, memory };
}
const retrieve = runtime => runtime.cognitiveSkillEngine.retrieveSkills({ query: 'Find GET /depth' });

for (const action of ['retired', 'needs_reverification', 'falsified']) test('hydration cannot resurrect ' + action + ' evidence', async () => {
  const { admitted, restart, memory } = await study();
  const runtime = await restart();
  assert.equal((await retrieve(runtime)).length, 1);
  const { skillId } = admitted;
  if (action === 'retired') await runtime.cognitiveSkillEngine.retireSkill({ skillId });
  if (action === 'needs_reverification') await runtime.cognitiveSkillEngine.markSkillForReverification({ skillId });
  if (action === 'falsified') await runtime.patternEngine.recordOutcome({
    patternId: admitted.patternIds.pattern, outcome: 'falsified', conclusion: 'Contradictory observation',
    evidenceRefs: ['counterexample'], verificationStatus: 'failed'
  });
  await runtime.cognitiveSkillEngine.hydrate();
  assert.equal((await retrieve(runtime)).length, 0);
  assert.equal((await retrieve(await restart(await memory.list({ projectId })))).length, 0);
});

for (const fault of ['content', 'proof', 'outer project', 'tenant']) test('memory drops an invalid skill binding: ' + fault, async () => {
  const { records, restart } = await study();
  const row = records.find(item => item.metadata.skill);
  if (fault === 'content') row.metadata.skill.title = 'Replaced reference';
  if (fault === 'proof') row.metadata.proofDigest = '9'.repeat(64);
  if (fault === 'outer project') row.projectId = 'different-project';
  if (fault === 'tenant') row.metadata.skill.validityScope.tenantScope = 'external:elsewhere';
  assert.equal((await retrieve(await restart(records))).length, 0);
});

test('out-of-domain goals cannot inherit an investigation just by sharing a common word', async () => {
  const { restart } = await study();
  const runtime = await restart();
  assert.equal((await runtime.cognitiveSkillEngine.retrieveSkills({ query: 'Write a poem about the sea and air' })).length, 0);
});
