/**
 * Evaluate a declared algorithm against independent fixtures on the existing
 * isolated capability runner. One successful example is never admission.
 * Production promotion stays false.
 */
import { digestValue, fail, isRecord, sha256Text } from './capability-identity.mjs';
import { evaluateIsolatedCandidate } from './isolated-capability-runner.mjs';

export const ALGORITHM_EVALUATE_SCHEMA = 'nyaninja/algorithm-evaluate/v1';

function fixtureTestSource(fixture, candidatePath) {
  const input = JSON.stringify(fixture.input ?? null);
  if (fixture.negative === true) {
    return [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { solve } from './" + candidatePath + "';",
      "test(" + JSON.stringify(fixture.id) + ", () => {",
      "  let failed = false;",
      "  try {",
      "    const output = solve(" + input + ");",
      "    failed = output == null || output.rejected === true;",
      "  } catch {",
      "    failed = true;",
      "  }",
      "  assert.equal(failed, true);",
      "});",
      ""
    ].join('\n');
  }
  return [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { solve } from './" + candidatePath + "';",
    "test(" + JSON.stringify(fixture.id) + ", () => {",
    "  assert.deepEqual(solve(" + input + "), " + JSON.stringify(fixture.expected) + ");",
    "});",
    ""
  ].join('\n');
}

function normalizeFixtures(fixtures, { min = 1, field }) {
  if (!Array.isArray(fixtures) || fixtures.length < min || fixtures.length > 12) fail('ALGORITHM_FIXTURES_INVALID:' + field);
  return fixtures.map((fixture, index) => {
    if (!isRecord(fixture) || typeof fixture.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(fixture.id)) {
      fail('ALGORITHM_FIXTURE_INVALID');
    }
    if (fixture.negative !== true && !Object.hasOwn(fixture, 'expected')) fail('ALGORITHM_FIXTURE_EXPECTED_REQUIRED');
    return Object.freeze({
      id: fixture.id,
      input: fixture.input ?? null,
      expected: fixture.expected,
      negative: fixture.negative === true,
      holdout: field === 'holdout',
      index
    });
  });
}

export async function evaluateDeclaredAlgorithm({
  algorithmId,
  source,
  fixtures,
  holdout = [],
  negatives = [],
  constructorId = 'operator',
  evaluatorId = 'isolated-algorithm-evaluator'
} = {}) {
  if (typeof algorithmId !== 'string' || !/^[a-z][a-z0-9_]{1,63}$/.test(algorithmId)) fail('ALGORITHM_ID_INVALID');
  if (typeof source !== 'string' || source.length < 8 || source.length > 20_000) fail('ALGORITHM_SOURCE_INVALID');
  if (!/\bexport\s+(async\s+)?function\s+solve\b|\bexport\s+\{\s*solve\s*\}/.test(source)) fail('ALGORITHM_SOLVE_EXPORT_REQUIRED');
  if (constructorId === evaluatorId) fail('CAPABILITY_VERIFICATION_NOT_INDEPENDENT');
  const acceptance = normalizeFixtures(fixtures, { min: 2, field: 'acceptance' });
  const holdouts = normalizeFixtures(holdout, { min: 1, field: 'holdout' });
  const negative = normalizeFixtures(negatives, { min: 1, field: 'negative' }).map(item => ({ ...item, negative: true }));
  const distinctInputs = new Set(acceptance.map(item => digestValue(item.input)));
  if (distinctInputs.size < 2) fail('ALGORITHM_FIXTURES_NOT_VARIED');

  const candidatePath = 'candidate.mjs';
  const candidateFiles = [{ path: candidatePath, content: source }];
  const acceptanceTests = [...acceptance, ...negative].map(fixture => ({
    path: 'test/' + fixture.id + '.test.mjs',
    content: fixtureTestSource(fixture, '../' + candidatePath)
  }));
  const holdoutTests = holdouts.map(fixture => ({
    path: 'holdout/' + fixture.id + '.test.mjs',
    content: fixtureTestSource(fixture, '../' + candidatePath)
  }));

  const evaluation = await evaluateIsolatedCandidate({
    candidateFiles,
    acceptanceTests,
    holdoutTests,
    constructorId,
    evaluatorId
  });
  const sourceDigest = sha256Text(source);
  const verified = evaluation.status === 'passed' &&
    acceptance.length >= 2 && holdouts.length >= 1 && negative.length >= 1;
  return Object.freeze({
    schema: ALGORITHM_EVALUATE_SCHEMA,
    algorithmId,
    sourceDigest,
    status: evaluation.status === 'not_run' ? 'not_run' : (verified ? 'passed' : 'failed'),
    reason: evaluation.reason ?? (verified ? 'INDEPENDENT_FIXTURES_PASSED' : 'ALGORITHM_NOT_VERIFIED'),
    acceptanceCount: acceptance.length,
    holdoutCount: holdouts.length,
    negativeCount: negative.length,
    isolation: evaluation.isolation ?? null,
    logsDigest: evaluation.logsDigest ?? null,
    constructorId,
    evaluatorId,
    independent: true,
    singleExampleInsufficient: true,
    grantsPermission: false,
    productionPromoted: false,
    admission: 'not_requested'
  });
}

export function createAlgorithmEvaluateTool({ emit } = {}) {
  return {
    name: 'algorithm_evaluate',
    description: 'Evaluate a declared JavaScript algorithm in the existing isolated capability runner. Requires at least two varied acceptance fixtures, one holdout and one negative control. One successful example is never verification. Does not grant permission or promote to production.',
    risk: 'read',
    version: '1.0.0',
    capabilities: ['mission.research'],
    effects: [],
    inputSchema: {
      type: 'object',
      properties: {
        algorithmId: { type: 'string', minLength: 2, maxLength: 64 },
        source: { type: 'string', minLength: 8, maxLength: 20000 },
        fixtures: { type: 'array', minItems: 2, maxItems: 12, items: { type: 'object' } },
        holdout: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'object' } },
        negatives: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'object' } }
      },
      required: ['algorithmId', 'source', 'fixtures', 'holdout', 'negatives'],
      additionalProperties: false
    },
    execute: async input => {
      const result = await evaluateDeclaredAlgorithm(input);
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
