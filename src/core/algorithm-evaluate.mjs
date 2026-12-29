/**
 * Evaluate a declared algorithm against fixtures in an isolated evaluator.
 * Production chat supplies the existing repair-sandbox evaluator; local runs
 * use the Bubblewrap capability runner. One successful example is never
 * enough, and nothing is admitted or promoted.
 */
import { digestValue, fail, isRecord, sha256Text } from './capability-identity.mjs';
import { evaluateIsolatedCandidate } from './isolated-capability-runner.mjs';

export const ALGORITHM_EVALUATE_SCHEMA = 'nyaninja/algorithm-evaluate/v1';

const WORKER_SOURCE = [
  "const { parentPort, workerData } = require('node:worker_threads');",
  'const post = parentPort.postMessage.bind(parentPort);',
  'const stringify = JSON.stringify;',
  '(async () => {',
  '  const mod = await import(workerData.url);',
  "  if (typeof mod.solve !== 'function') { post({ kind: 'invalid' }); return; }",
  '  try {',
  '    const output = await mod.solve(workerData.input);',
  "    post({ kind: 'output', output: stringify(output === undefined ? null : output) });",
  '  } catch (error) {',
  "    post({ kind: 'thrown', error: String(error?.name || 'Error') });",
  '  }',
  "})().catch(() => post({ kind: 'invalid' }));"
].join('\n');

function harnessSource(fixtures) {
  return [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { Worker } from 'node:worker_threads';",
    "const url = new URL('../candidate.mjs', import.meta.url).href;",
    'const source = ' + JSON.stringify(WORKER_SOURCE) + ';',
    'function run(input) {',
    '  return new Promise((resolve, reject) => {',
    '    const worker = new Worker(source, { eval: true, workerData: { url, input }, stdout: true, stderr: true });',
    '    worker.stdout.resume(); worker.stderr.resume();',
    '    let settled = false;',
    "    worker.once('message', message => { settled = true; resolve(message); worker.terminate(); });",
    "    worker.once('error', error => { settled = true; reject(error); });",
    "    worker.once('exit', () => { if (!settled) reject(new Error('CANDIDATE_EXITED')); });",
    '  });',
    '}',
    'const fixtures = ' + JSON.stringify(fixtures) + ';',
    'for (const fixture of fixtures) {',
    '  test(fixture.id, async () => {',
    '    const result = await run(fixture.input);',
    "    assert.notEqual(result.kind, 'invalid');",
    '    if (fixture.negative) {',
    "      const rejected = result.kind === 'thrown' || JSON.parse(result.output)?.rejected === true;",
    '      assert.equal(rejected, true);',
    '      return;',
    '    }',
    "    assert.equal(result.kind, 'output');",
    '    assert.deepEqual(JSON.parse(result.output), fixture.expected);',
    '  });',
    '}',
    ''
  ].join('\n');
}

function normalizeFixtures(fixtures, { min, field }) {
  if (!Array.isArray(fixtures) || fixtures.length < min || fixtures.length > 12) fail('ALGORITHM_FIXTURES_INVALID:' + field);
  return fixtures.map(fixture => {
    if (!isRecord(fixture) || typeof fixture.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(fixture.id)) {
      fail('ALGORITHM_FIXTURE_INVALID');
    }
    const negative = field === 'negative';
    if (!negative && !Object.hasOwn(fixture, 'expected')) fail('ALGORITHM_FIXTURE_EXPECTED_REQUIRED');
    const row = {
      id: field + '_' + fixture.id,
      input: fixture.input ?? null,
      ...(negative ? { negative: true } : { expected: fixture.expected })
    };
    if (JSON.stringify(row).length > 4000) fail('ALGORITHM_FIXTURE_TOO_LARGE');
    return row;
  });
}

const ISOLATION_UNAVAILABLE = new Set([
  'CAPABILITY_ISOLATION_NOT_PROVEN', 'CAPABILITY_ISOLATION_UNPROVEN',
  'REPAIR_SANDBOX_BINDING_UNAVAILABLE', 'REPAIR_SANDBOX_BOUNDARY_NOT_PROVEN', 'REPAIR_SANDBOX_STAGE_FAILED'
]);

export async function evaluateDeclaredAlgorithm({
  algorithmId,
  source,
  fixtures,
  holdout = [],
  negatives = [],
  constructorId = 'operator',
  evaluatorId = 'isolated-algorithm-evaluator',
  evaluateCandidate = evaluateIsolatedCandidate
} = {}) {
  if (typeof algorithmId !== 'string' || !/^[a-z][a-z0-9_]{1,63}$/.test(algorithmId)) fail('ALGORITHM_ID_INVALID');
  if (typeof source !== 'string' || source.length < 8 || source.length > 20_000) fail('ALGORITHM_SOURCE_INVALID');
  if (!/\bexport\s+(async\s+)?function\s+solve\b|\bexport\s+\{\s*solve\s*\}/.test(source)) fail('ALGORITHM_SOLVE_EXPORT_REQUIRED');
  if (constructorId === evaluatorId) fail('CAPABILITY_VERIFICATION_NOT_INDEPENDENT');
  const acceptance = normalizeFixtures(fixtures, { min: 2, field: 'acceptance' });
  const holdouts = normalizeFixtures(holdout, { min: 1, field: 'holdout' });
  const negative = normalizeFixtures(negatives, { min: 1, field: 'negative' });
  const all = [...acceptance, ...holdouts, ...negative];
  if (new Set(all.map(item => item.id)).size !== all.length) fail('ALGORITHM_FIXTURE_DUPLICATE');
  if (new Set(all.map(item => digestValue(item.input))).size !== all.length) fail('ALGORITHM_FIXTURES_NOT_VARIED');

  const candidateFiles = [{ path: 'candidate.mjs', content: source }];
  const acceptanceTests = [{ path: 'test/acceptance.test.mjs', content: harnessSource([...acceptance, ...negative]) }];
  const holdoutTests = [{ path: 'holdout/holdout.test.mjs', content: harnessSource(holdouts) }];

  const started = Date.now();
  const evaluation = await evaluateCandidate({
    candidateFiles, acceptanceTests, holdoutTests, constructorId, evaluatorId
  });
  const unavailable = evaluation?.status === 'not_run' || ISOLATION_UNAVAILABLE.has(evaluation?.reason);
  const status = unavailable ? 'not_run' : (evaluation?.status === 'passed' ? 'passed' : 'failed');
  return Object.freeze({
    schema: ALGORITHM_EVALUATE_SCHEMA,
    algorithmId,
    sourceDigest: sha256Text(source),
    fixtureDigest: digestValue(all),
    status,
    reason: evaluation?.reason ?? (status === 'passed' ? 'DECLARED_FIXTURES_PASSED' : 'ALGORITHM_FIXTURES_FAILED'),
    acceptanceCount: acceptance.length,
    holdoutCount: holdouts.length,
    negativeCount: negative.length,
    durationMs: Date.now() - started,
    isolation: evaluation?.isolation?.isolation ?? (evaluation?.contractDigest ? { enforced: true, engine: 'repair_sandbox' } : null),
    contractDigest: evaluation?.contractDigest ?? null,
    logsDigest: evaluation?.logsDigest ?? null,
    constructorId,
    evaluatorId: evaluation?.evaluatorId ?? evaluatorId,
    fixtureOrigin: 'caller_declared',
    generalSkillVerified: false,
    grantsPermission: false,
    productionPromoted: false,
    admission: 'not_requested'
  });
}

export function createAlgorithmEvaluateTool({ emit, evaluateCandidate = null } = {}) {
  const fixture = {
    type: 'object',
    properties: { id: { type: 'string', minLength: 1, maxLength: 64 }, input: {}, expected: {} },
    required: ['id', 'input']
  };
  return {
    name: 'algorithm_evaluate',
    description: 'Run a JavaScript module exporting solve(input) against declared fixtures in the isolated Laboratory evaluator. Requires at least two distinct acceptance fixtures, one distinct holdout and one negative control that solve must reject. Fixtures are caller-declared, so a pass is not a verified general skill. Does not grant permission, admit or promote.',
    risk: 'read',
    version: '1.0.0',
    capabilities: ['mission.research'],
    effects: [],
    timeoutMs: 60_000,
    inputSchema: {
      type: 'object',
      properties: {
        algorithmId: { type: 'string', minLength: 2, maxLength: 64 },
        source: { type: 'string', minLength: 8, maxLength: 20000 },
        fixtures: { type: 'array', minItems: 2, maxItems: 12, items: fixture },
        holdout: { type: 'array', minItems: 1, maxItems: 12, items: fixture },
        negatives: { type: 'array', minItems: 1, maxItems: 12, items: fixture }
      },
      required: ['algorithmId', 'source', 'fixtures', 'holdout', 'negatives'],
      additionalProperties: false
    },
    execute: async ({ algorithmId, source, fixtures, holdout, negatives }) => {
      const result = await evaluateDeclaredAlgorithm({
        algorithmId, source, fixtures, holdout, negatives,
        evaluateCandidate: evaluateCandidate ?? (async () => ({ status: 'not_run', reason: 'REPAIR_SANDBOX_BINDING_UNAVAILABLE' }))
      });
      emit?.({
        type: 'algorithm.evaluate_observed',
        algorithmId: result.algorithmId,
        sourceDigest: result.sourceDigest,
        status: result.status,
        productionPromoted: false
      });
      return result;
    }
  };
}
