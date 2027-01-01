import test from 'node:test';
import assert from 'node:assert/strict';
import { assessFormPreservation } from '../src/core/creative-structural-verification.mjs';

const before = Object.freeze({
  status: 'measured',
  prominences: [
    { name: 'body', radius: 0.6 },
    { name: 'tentacleA', radius: 0.25 }
  ],
  meanConcavity: 0.3,
  curvatureContrast: 0.4,
  silhouetteContrast: 0.25
});

function candidate(prominences) {
  return {
    ...before,
    prominences
  };
}

test('disappearing appendage cannot pass form-preservation verification', () => {
  const judgment = assessFormPreservation({
    before,
    after: candidate([{ name: 'body', radius: 0.6 }])
  });
  assert.equal(judgment.preserved, false);
  assert.equal(judgment.status, 'not_run');
  assert.equal(judgment.reason, 'FORM_DEFINITION_PROMINENCE_NOT_COMPARABLE');
  assert.deepEqual(judgment.uncomparable, ['tentacleA']);
});

test('missing, malformed and ambiguous appendage measurements fail closed', () => {
  for (const invalid of [
    { name: 'tentacleA', radius: null },
    { name: 'tentacleA', radius: 0 },
    { name: 'tentacleA', radius: Number.NaN }
  ]) {
    const judgment = assessFormPreservation({
      before,
      after: candidate([{ name: 'body', radius: 0.6 }, invalid])
    });
    assert.equal(judgment.preserved, false);
    assert.equal(judgment.reason, 'FORM_DEFINITION_PROMINENCE_NOT_COMPARABLE');
  }
  const duplicated = assessFormPreservation({
    before,
    after: candidate([
      { name: 'body', radius: 0.6 },
      { name: 'tentacleA', radius: 0.25 },
      { name: 'tentacleA', radius: 0.25 }
    ])
  });
  assert.equal(duplicated.preserved, false);
  assert.deepEqual(duplicated.uncomparable, ['tentacleA']);
});

test('valid matching forms remain comparable and real losses are rejected', () => {
  const preserved = assessFormPreservation({
    before,
    after: candidate([{ name: 'body', radius: 0.59 }, { name: 'tentacleA', radius: 0.23 }])
  });
  assert.equal(preserved.preserved, true);
  assert.equal(preserved.status, 'preserved');
  const lost = assessFormPreservation({
    before,
    after: candidate([{ name: 'body', radius: 0.59 }, { name: 'tentacleA', radius: 0.1 }])
  });
  assert.equal(lost.preserved, false);
  assert.equal(lost.reason, 'FORM_DEFINITION_PROMINENCE_LOST');
});
