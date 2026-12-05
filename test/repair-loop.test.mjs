import test from 'node:test';
import assert from 'node:assert/strict';
import { runRepairAgentLoop } from '../src/repair/repair-agent.mjs';
import { createChangeCapsule, sha256, verifyChangeCapsule } from '../src/repair/change-capsule.mjs';

function capsule(status, candidateId, candidates = []) {
  return createChangeCapsule({
    runId: 'loop-test-' + status,
    baseline: { sourceSha256: sha256('baseline'), status: 'captured', files: [] },
    evaluator: { id: 'loop-test-evaluator', sha256: sha256('evaluator') },
    environment: { execution: 'test-executor', hostFallback: false },
    candidates,
    decision: { status, candidateId },
    promotion: { status: 'not_run' },
    rollback: { status: 'not_run' },
    verificationLearning: { status: 'not_run' }
  });
}

test('repair agent loop feeds isolated failure evidence into a bounded retry and binds the history', async () => {
  const proposals = [];
  let call = 0;
  const model = {
    provider: 'test',
    model: 'test-model',
    async propose(args) {
      proposals.push(args);
      return { candidates: [{ id: 'model-fix', edits: [] }] };
    }
  };
  const failedCandidate = {
    id: 'model-fix',
    eligible: false,
    reason: null,
    evaluation: {
      status: 'failed',
      exitCode: 1,
      testsPassed: false,
      evaluatorTrusted: true,
      errorCode: 'REPAIR_SANDBOX_CANDIDATE_FAILED',
      sandbox: {
        candidateStderr: 'SyntaxError: Unexpected token if',
        holdoutPassed: 1,
        holdoutTotal: 15,
        holdoutFailures: [{ input: '..sample', expected: { ok: true, value: '..sample' }, actual: { ok: false, error: 'INVALID_ROUTE_SEGMENT' } }]
      }
    }
  };
  const passedCandidate = {
    id: 'model-fix',
    eligible: true,
    reason: null,
    evaluation: { status: 'completed', exitCode: 0, testsPassed: true, evaluatorTrusted: true, sandbox: { holdoutPassed: 15, holdoutTotal: 15 } }
  };

  const result = await runRepairAgentLoop(async input => {
    call++;
    await input.model.propose({
      goal: input.goal,
      files: [{ path: 'src/example.mjs', sha256: sha256('source'), content: 'export const value = 1;' }],
      constraints: { allowedWritePaths: ['src'], protectedPaths: ['test'] }
    });
    if (call === 1) {
      return {
        status: 'no_candidate',
        selectedCandidateId: null,
        candidates: [failedCandidate],
        capsule: capsule('no_candidate', null, [failedCandidate]),
        baselineDiagnostic: {
          status: 'completed', exitCode: 0, testsPassed: true,
          evaluatorTrusted: true, evaluatorSha256: sha256('evaluator')
        },
        patternLearning: { status: 'recorded', observationIds: ['obs-1'] }
      };
    }
    return {
      status: 'candidate_selected_pending_review',
      selectedCandidateId: 'model-fix',
      candidates: [passedCandidate],
      capsule: capsule('candidate_selected_pending_review', 'model-fix', [passedCandidate]),
      patternLearning: { status: 'recorded', observationIds: ['obs-2'] }
    };
  }, {
    goal: 'Repair the bug',
    model,
    executor: { evaluate: async () => ({}) },
    evaluator: { id: 'loop-test-evaluator', sha256: sha256('evaluator') }
  }, { maxAttempts: 3 });

  assert.equal(result.status, 'candidate_selected_pending_review');
  assert.equal(result.repairLoop.attempts.length, 2);
  assert.equal(proposals[0].constraints.repairAttempt, 1);
  assert.equal(proposals[1].constraints.repairAttempt, 2);
  assert.equal(proposals[1].goal, 'Repair the bug');
  assert.equal(proposals[1].constraints.repairAttempt, 2);
  assert.equal(proposals[1].constraints.previousFailure.candidates[0].evaluation.status, 'failed');
  assert.equal(proposals[1].constraints.previousFailure.candidates[0].evaluation.sandbox.holdoutFailures[0].input, '..sample');
  assert.equal(proposals[1].constraints.previousFailure.failureIntelligence.rootCause, 'unknown');
  assert.deepEqual(proposals[1].constraints.previousFailure.failureIntelligence.families, ['holdout_regression']);
  assert.equal(proposals[1].constraints.previousFailure.failureIntelligence.hypotheses[0].status, 'unconfirmed');
  assert.equal(proposals[1].constraints.previousFailure.failureIntelligence.nextExperiment.kind, 'holdout_failure_reproduction');
  assert.equal(proposals[1].constraints.diagnosticExperiment.selected.kind, 'holdout_failure_reproduction');
  assert.equal(proposals[1].constraints.diagnosticExperiment.selected.executionStatus, 'planned_not_run');
  assert.equal(proposals[1].constraints.previousFailure.failureIntelligence.baselineComparison.status, 'baseline_passes_candidate_failed');
  assert.equal(result.capsule.environment.repairLoop.attempts.length, 2);
  assert.equal(result.capsule.environment.repairLoop.attempts[0].status, 'no_candidate');
  assert.equal(result.capsule.environment.repairLoop.attempts[1].status, 'candidate_selected_pending_review');
  assert.equal(result.capsule.environment.repairLoop.attempts[0].candidateOutcomes[0].evaluationStatus, 'failed');
  assert.equal(result.capsule.environment.repairLoop.attempts[1].candidateOutcomes[0].evaluationStatus, 'completed');
  assert.equal(verifyChangeCapsule(result.capsule), true);
  assert.equal(verifyChangeCapsule(result.repairLoop.attempts[0].capsule), true);
});

test('repair agent loop stops at its configured bound when all candidates fail', async () => {
  let calls = 0;
  const result = await runRepairAgentLoop(async input => {
    calls++;
    await input.model.propose({
      goal: input.goal,
      files: [{ path: 'src/example.mjs', sha256: sha256('source'), content: 'x' }],
      constraints: {}
    });
    return {
      status: 'no_candidate',
      selectedCandidateId: null,
      candidates: [],
      capsule: capsule('no_candidate', null)
    };
  }, {
    goal: 'Repair',
    model: { propose: async () => ({ candidates: [] }) },
    evaluator: { id: 'loop-test-evaluator', sha256: sha256('evaluator') }
  }, { maxAttempts: 2 });
  assert.equal(calls, 2);
  assert.equal(result.status, 'repair_loop_stalled');
  assert.equal(result.repairLoop.attempts.length, 2);
  assert.equal(result.repairLoop.attempts[1].progress, 'no_progress');
  assert.deepEqual(result.repairLoop.attempts[0].failureIntelligence.families, ['insufficient_evidence']);
  assert.equal(result.repairLoop.attempts[0].failureIntelligence.nextExperiment.kind, 'collect_missing_evidence');
});

test('repair loop stops after the same patch reproduces the same normalized failure', async () => {
  let calls = 0;
  const repeatedCandidate = {
    id: 'same-fix',
    eligible: false,
    reason: null,
    patch: [{ path: 'src/example.mjs', expectedSha256: sha256('before'), find: 'bug()', replace: 'fixed()' }],
    evaluation: {
      status: 'failed', exitCode: 1, testsPassed: false, evaluatorTrusted: true,
      errorCode: 'HIDDEN_HOLDOUT_FAILED',
      sandbox: {
        holdoutFailures: [{ caseId: 'regression-1', reason: 'INVARIANT_BROKEN' }],
        holdoutPassed: 1, holdoutTotal: 2,
        testSuite: { passed: false, exitCode: 1, errorCode: 'TEST_FAILED', files: ['test/example.test.mjs'], stderr: 'same stable failure' }
      }
    }
  };
  const result = await runRepairAgentLoop(async () => {
    calls++;
    return { status: 'no_candidate', selectedCandidateId: null, candidates: [repeatedCandidate], capsule: null };
  }, {
    goal: 'Repair',
    model: { propose: async () => ({ candidates: [] }) },
    evaluator: { id: 'loop-test-evaluator', sha256: sha256('evaluator') }
  }, { maxAttempts: 5 });

  assert.equal(calls, 2);
  assert.equal(result.status, 'repair_loop_stalled');
  assert.equal(result.repairLoop.attempts.length, 2);
  assert.equal(result.repairLoop.attempts[0].progress, 'initial');
  assert.equal(result.repairLoop.attempts[1].progress, 'no_progress');
  assert.equal(result.repairLoop.attempts[0].failureSignature, result.repairLoop.attempts[1].failureSignature);
  assert.equal(result.repairLoop.attempts[0].failureIntelligence.fingerprint, result.repairLoop.attempts[1].failureIntelligence.fingerprint);
  assert.equal(result.repairLoop.attempts[0].failureIntelligence.nextExperiment.kind, 'holdout_failure_reproduction');
});
