import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/core/journal.mjs';
import { runProjectMathLab } from '../src/verification/project-math-lab.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const source = 'export const adapter = true;';
const evaluatorSource = 'trusted evaluator', runnerSource = 'trusted runner', environmentSource = 'isolated image';
const content = '{"name":"foreign-game"}';
const files = [{ path: 'package.json', size: Buffer.byteLength(content), sha256: sha(content) }];
const project = { id: 'snapshot-1',
  manifestSha256: sha(JSON.stringify(files.map(f => ({ path: f.path, size: f.size, sha256: f.sha256 })))),
  revision: 7, sourceCommitSha: 'a'.repeat(40) };
const contract = {
  schema: 'nyaninja/adapter-contract/v1', adapterId: 'foreign/engine-adapter', version: '1.0.0',
  operations: [
    { id: 'simulation.initialize', method: 'initialize' }, { id: 'simulation.advance', method: 'advance' },
    { id: 'simulation.observe', method: 'observe' }, { id: 'simulation.reset', method: 'reset' }
  ],
  capabilities: [{ id: 'simulation.deterministic_replay', status: 'supported' }],
  limitations: ['Self-declared until independently probed']
};

async function run(overrides = {}) {
  const rawBatches = ['train-1', 'holdout-1'].map(seed => ({
    seed, role: seed.startsWith('train') ? 'baseline' : 'holdout',
    rounds: [0, 1].map(index => ({ index, id: seed + '-' + index, stateDigest: sha(seed + index),
      metrics: { score: index * 10, tick: index + 1 }, events: index ? ['progress'] : [] }))
  }));
  const batches = rawBatches.map(batch => ({
    ...batch, roundsDigest: sha(canonicalJson(batch.rounds))
  }));
  const executionBase = {
    schema: 'nyaninja/project-math-execution/v1', status: 'completed', executed: true,
    sourceDigest: project.manifestSha256, adapterSourceSha256: sha(source),
    evaluator: { id: 'evaluator/v1', sha256: sha(evaluatorSource) },
    runner: { id: 'runner/v1', sha256: sha(runnerSource) },
    environment: { id: 'isolated/v1', sha256: sha(environmentSource) },
    sourceCommitSha: project.sourceCommitSha, workspaceRevision: project.revision,
    isolation: { hostHidden: true, workspaceReadOnly: true, networkBlocked: true, credentialsWithheld: true },
    batches, observationDigest: sha(canonicalJson(batches))
  };
  return runProjectMathLab({
    files, readFile: async () => ({ content, sha256: files[0].sha256 }), project,
    discoverAdapter: async () => ({ contract, source, sourceSha256: sha(source) }),
    executeIsolated: async ({ plan }) => ({ ...executionBase, planDigest: plan.planDigest }),
    evaluator: { id: 'evaluator/v1', sha256: sha(evaluatorSource),
      evaluate: async () => ({ findings: [{ code: 'state_progression_observed', status: 'passed',
        detail: 'State changes across sampled rounds.' }] }) },
    runner: { id: 'runner/v1', sha256: sha(runnerSource) },
    environment: { id: 'isolated/v1', sha256: sha(environmentSource) },
    trainSeeds: ['train-1'], holdoutSeeds: ['holdout-1'], roundsPerSeed: 2,
    ...overrides
  });
}

test('Math Lab discovers a foreign project and emits hash-bound round batches into the shared evidence graph', async () => {
  const result = await run();
  assert.equal(result.status, 'completed');
  assert.equal(result.evidenceGraph.counts.current, 3);
  assert.equal(result.evidenceGraph.counts.failed, 0);
  const roundEvidence = result.evidenceGraph.observations.find(item => item.kind === 'game_round_batch');
  assert.equal(roundEvidence.measurements['score.mean'], 5);
  assert.match(roundEvidence.roundsDigest, /^[a-f0-9]{64}$/);
  assert.equal(roundEvidence.sampleCount, 2);
  assert.equal(result.repairContext.observations[0].source, 'math_lab');
  assert.match(result.repairContext.observations[0].code, /^round_batch_[a-f0-9]{64}$/);
  assert.equal(result.repairContext.sourceCommitSha, 'a'.repeat(40));
  assert.equal(result.report.execution.isolation.networkBlocked, true);
  assert.equal(result.repairContext.requireFreshHoldout, true);
  assert.deepEqual(result.repairContext.seedLedger, ['train-1', 'holdout-1']);
});

test('Math Lab refuses missing isolation proof and has no host-execution fallback', async () => {
  await assert.rejects(() => run({ executeIsolated: undefined }), /PROJECT_MATH_LAB_DEPENDENCIES_REQUIRED/);
  await assert.rejects(() => run({ executeIsolated: async ({ plan }) => ({
    schema: 'nyaninja/project-math-execution/v1', status: 'completed', executed: true,
    planDigest: plan.planDigest, sourceDigest: project.manifestSha256, adapterSourceSha256: sha(source),
    evaluator: { id: 'evaluator/v1', sha256: sha(evaluatorSource) },
    runner: { id: 'runner/v1', sha256: sha(runnerSource) },
    environment: { id: 'isolated/v1', sha256: sha(environmentSource) },
    sourceCommitSha: project.sourceCommitSha, workspaceRevision: project.revision,
    isolation: { hostHidden: true, workspaceReadOnly: true, networkBlocked: false, credentialsWithheld: true },
    batches: [], observationDigest: sha('empty')
  }) }), /PROJECT_MATH_EXECUTION_RECEIPT_INVALID/);
});

test('Math Lab rejects stale project inventories, unpinned adapters and reused holdout seeds', async () => {
  await assert.rejects(() => run({ project: { ...project, manifestSha256: '0'.repeat(64) } }), /PROJECT_MATH_PROJECT_DISCOVERY_INCOMPLETE/);
  await assert.rejects(() => run({ priorSeeds: ['holdout-1'] }), /PROJECT_MATH_HOLDOUT_SEEDS_NOT_FRESH/);
  await assert.rejects(() => run({ discoverAdapter: async () => ({ contract, source, sourceSha256: '0'.repeat(64) }) }), /PROJECT_MATH_ADAPTER_SOURCE_UNPINNED/);
});
