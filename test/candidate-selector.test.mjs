import test from 'node:test';
import assert from 'node:assert/strict';
import { selectRepairCandidate, REPAIR_SELECTOR_ID } from '../src/repair/candidate-selector.mjs';

const digest = 'a'.repeat(64);
function candidate(id, {
  path = 'src/a.mjs',
  find = 'value = 1',
  replace = 'value = 2',
  sandbox = {}
} = {}) {
  return {
    id,
    eligible: true,
    patch: [{ path, expectedSha256: digest, find, replace }],
    evaluation: {
      status: 'completed',
      exitCode: 0,
      testsPassed: true,
      evaluatorTrusted: true,
      evaluatorSha256: digest,
      sandbox
    }
  };
}

test('selector ignores candidate IDs and chooses the smaller verified change surface', () => {
  const broad = candidate('a-model-favorite', {
    path: 'src/large.mjs',
    find: 'export function x() { return value; }',
    replace: 'export function x() { return normalize(value); }'
  });
  const narrow = candidate('z-model-unfavorite', {
    path: 'src/a.mjs',
    find: 'x',
    replace: 'y'
  });

  const result = selectRepairCandidate([broad, narrow]);
  assert.equal(result.selector, REPAIR_SELECTOR_ID);
  assert.equal(result.selectedCandidate, narrow);
  assert.equal(result.ranking[0].candidateId, 'z-model-unfavorite');
  assert.equal(result.ranking[0].eligible, true);
});

test('selector rejects incomplete or failed hidden holdout evidence even when top-level flags claim success', () => {
  const incomplete = candidate('incomplete', {
    sandbox: { holdoutPassed: 9 }
  });
  const failed = candidate('failed-holdout', {
    sandbox: { holdoutPassed: 9, holdoutTotal: 10 }
  });

  const result = selectRepairCandidate([incomplete, failed]);
  assert.equal(result.selectedCandidate, null);
  assert.deepEqual(result.ranking.map(item => item.rejection), [
    'HOLDOUT_EVIDENCE_INCOMPLETE',
    'HOLDOUT_NOT_FULLY_PASSED'
  ]);
});

test('selector rejects an untrusted evaluator regardless of candidate metadata', () => {
  const untrusted = candidate('winner', {});
  untrusted.evaluation.evaluatorTrusted = false;
  const result = selectRepairCandidate([untrusted]);
  assert.equal(result.selectedCandidate, null);
  assert.equal(result.ranking[0].rejection, 'EVALUATOR_NOT_TRUSTED');
});

test('selector rejects a failed sandbox boundary probe', () => {
  const boundaryFailure = candidate('boundary-failure', {
    sandbox: { boundaryProbe: { hostHidden: true, workspaceReadOnly: true, networkBlocked: false } }
  });
  const result = selectRepairCandidate([boundaryFailure]);
  assert.equal(result.selectedCandidate, null);
  assert.equal(result.ranking[0].rejection, 'SANDBOX_BOUNDARY_NOT_PROVEN');
});

test('selector rejects a project test suite failure despite a passing top-level summary', () => {
  const regression = candidate('regression', {
    sandbox: { testSuite: { passed: false, exitCode: 1, errorCode: 'TEST_FAILED' } }
  });
  const result = selectRepairCandidate([regression]);
  assert.equal(result.selectedCandidate, null);
  assert.equal(result.ranking[0].rejection, 'PROJECT_TEST_SUITE_NOT_PROVEN');
});

test('selector prefers stronger holdout evidence before minimizing the patch', () => {
  const smallButWeak = candidate('small', {
    find: 'x',
    replace: 'y',
    sandbox: { holdoutPassed: 4, holdoutTotal: 4 }
  });
  const largerWithMoreEvidence = candidate('larger', {
    find: 'export const x = 1;',
    replace: 'export const x = validate(1);',
    sandbox: { holdoutPassed: 15, holdoutTotal: 15 }
  });
  const result = selectRepairCandidate([smallButWeak, largerWithMoreEvidence]);
  assert.equal(result.selectedCandidate, largerWithMoreEvidence);
});

test('selector uses patch digest as the final deterministic tie-breaker', () => {
  const first = candidate('first', { find: 'a', replace: 'b' });
  const second = candidate('second', { find: 'c', replace: 'd' });
  const resultA = selectRepairCandidate([first, second]);
  const resultB = selectRepairCandidate([second, first]);
  assert.equal(resultA.selectedCandidate.patch[0].find, resultB.selectedCandidate.patch[0].find);
});


test('selector requires consistent proof fields across the candidate portfolio', () => {
  const withHoldout = candidate('with-holdout', {
    sandbox: { holdoutPassed: 12, holdoutTotal: 12 }
  });
  const missingHoldout = candidate('missing-holdout');
  const holdoutResult = selectRepairCandidate([withHoldout, missingHoldout]);
  assert.equal(holdoutResult.ranking.find(item => item.candidateId === 'missing-holdout').rejection,
    'HOLDOUT_EVIDENCE_MISSING');

  const withBoundary = candidate('with-boundary', {
    sandbox: { boundaryProbe: { hostHidden: true, workspaceReadOnly: true, networkBlocked: true } }
  });
  const missingBoundary = candidate('missing-boundary');
  const boundaryResult = selectRepairCandidate([withBoundary, missingBoundary]);
  assert.equal(boundaryResult.ranking.find(item => item.candidateId === 'missing-boundary').rejection,
    'SANDBOX_BOUNDARY_EVIDENCE_MISSING');

  const withSuite = candidate('with-suite', {
    sandbox: { testSuite: { passed: true, exitCode: 0, errorCode: null } }
  });
  const missingSuite = candidate('missing-suite');
  const suiteResult = selectRepairCandidate([withSuite, missingSuite]);
  assert.equal(suiteResult.ranking.find(item => item.candidateId === 'missing-suite').rejection,
    'PROJECT_TEST_SUITE_EVIDENCE_MISSING');
});


test('selector rejects a candidate whose evaluator digest differs from the expected pinned evaluator', () => {
  const expected = 'b'.repeat(64);
  const forged = candidate('digest-mismatch');
  forged.evaluation.evaluatorSha256 = digest;
  forged.evaluation.evaluatorTrusted = true;
  const result = selectRepairCandidate([forged], { expectedEvaluatorSha256: expected });
  assert.equal(result.selectedCandidate, null);
  assert.equal(result.ranking[0].rejection, 'EVALUATOR_NOT_TRUSTED');
});

test('selector validates the expected evaluator digest format', () => {
  assert.throws(() => selectRepairCandidate([], { expectedEvaluatorSha256: 'not-a-digest' }),
    /REPAIR_SELECTOR_EXPECTED_EVALUATOR_DIGEST_INVALID/);
});
