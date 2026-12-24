import test from 'node:test';
import assert from 'node:assert/strict';
import { composeCoworkerEvaluation, classifyCoworkerFailure, compactCoworkerEvaluation, previousFailureClass, previousStrategyNote } from '../src/core/coworker-evaluation.mjs';
import { agentVisibleBenchmarkBrief, coworkerBenchmarkById, listCoworkerBenchmarks } from '../src/core/coworker-benchmark.mjs';

test('evaluation keeps claims, actions, observations and verification separate', () => {
  const evaluation = composeCoworkerEvaluation({
    missionId: 'mission-eval',
    taskId: 'B-engineering',
    goal: 'Fix the failing test',
    answer: 'I fixed the bug and all tests passed.',
    executionStatus: 'completed',
    receipts: [
      { kind: 'tool', id: 't1', name: 'workspace_read_file', status: 'ok', output: { status: 'ok' } },
      { kind: 'tool', id: 't2', name: 'workspace_apply_edits', status: 'ok', output: { status: 'ok' } }
    ]
  });
  assert.equal(evaluation.schema, 'nyaninja/coworker-evaluation/v1');
  assert.ok(evaluation.claims.length >= 1);
  assert.equal(evaluation.actions.length, 2);
  assert.equal(evaluation.observations.length, 2);
  assert.equal(evaluation.verifiedResults.outcomeVerification, 'not_run');
  assert.equal(evaluation.dimensions.verification, 'not_run');
  assert.equal(evaluation.dimensions.quality, 'not_run');
  assert.equal(evaluation.weightedScore, null);
  assert.equal(evaluation.selfCertificationRejected, true);
  const failure = classifyCoworkerFailure(evaluation);
  assert.equal(failure.class, 'unverified_outcome');
  assert.equal(failure.retainImprovement, false);
  const compact = compactCoworkerEvaluation(evaluation);
  assert.equal(compact.outcomeVerification, 'not_run');
  assert.equal(compact.failureClass, 'unverified_outcome');
  assert.equal(previousStrategyNote([
    { type: 'mission.assistant_response', payload: { failureClass: 'strategy_stagnation' } }
  ]).includes('Change strategy'), true);
  assert.equal(previousFailureClass([
    { type: 'mission.assistant_response', payload: { failureClass: 'unverified_outcome' } },
    { type: 'mission.assistant_response', payload: { failureClass: 'strategy_stagnation' } }
  ]), 'strategy_stagnation');
});

test('independent verification can pass quality without using a default weighted score', () => {
  const digest = 'a'.repeat(64);
  const evaluation = composeCoworkerEvaluation({
    goal: 'Fix the failing test',
    answer: 'The regression test now passes.',
    executionStatus: 'completed',
    receipts: [
      { kind: 'verification', id: 'v1', status: 'passed', output: { status: 'passed', resultDigest: digest } }
    ],
    resultDigest: digest,
    weighting: { verification: 1, quality: 1 }
  });
  assert.equal(evaluation.verifiedResults.outcomeVerification, 'passed');
  assert.equal(evaluation.dimensions.verification, 'passed');
  assert.equal(typeof evaluation.weightedScore, 'number');
});

test('holdout rubrics stay hidden from the agent-visible benchmark brief', () => {
  const visible = listCoworkerBenchmarks();
  assert.equal(visible.some(task => task.holdout), false);
  assert.equal(visible.some(task => task.id === 'E-creative'), false);
  assert.equal(coworkerBenchmarkById('H-holdout-engineering'), null);
  const brief = agentVisibleBenchmarkBrief('B-engineering');
  assert.equal(brief.objective.includes('unfamiliar repository'), true);
  assert.equal('acceptance' in brief, false);
  assert.equal(agentVisibleBenchmarkBrief('H-holdout-engineering'), null);
});
