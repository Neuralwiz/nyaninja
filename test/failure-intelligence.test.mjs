import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeRepairFailure, FAILURE_INTELLIGENCE_SCHEMA } from '../src/repair/failure-intelligence.mjs';
import { canonicalJson } from '../src/repair/change-capsule.mjs';
import { createHash } from 'node:crypto';

const patchA = 'a'.repeat(64);
const patchB = 'b'.repeat(64);

const digest = value => createHash('sha256').update(value).digest('hex');
function trustedDiagnostic({ identity, outcome, kind = 'holdout_failure_reproduction', hypothesisId = 'candidate_breaks_hidden_scenario' }) {
  const evaluatorSha256 = identity.evaluatorDigest;
  const targetDigest = identity.targetDigest;
  const evidence = {
    operationId: kind, outcome,
    evaluation: { status: 'completed', exitCode: 0, testsPassed: true, evaluatorSha256, evaluatorTrusted: true }
  };
  const evidenceSha256 = digest(canonicalJson(evidence));
  const observation = {
    source: 'trusted_repair_diagnostic', kind, status: 'unknown',
    code: 'DIAGNOSTIC_' + outcome.toUpperCase(), executionStatus: 'completed',
    summary: 'Trusted diagnostic completed: ' + outcome,
    artifactDigest: identity.artifactDigest ?? null,
    sourceDigest: identity.sourceDigest ?? null,
    evaluatorDigest: identity.evaluatorDigest ?? null,
    planDigest: identity.planDigest ?? null,
    sourceCommitSha: identity.sourceCommitSha ?? null,
    workspaceRevision: identity.workspaceRevision ?? null
  };
  const experiment = {
    schema: 'nyaninja/repair-diagnostic-experiment/v1',
    hypothesisId, kind, targetDigest, evaluatorSha256, identity,
    executionSource: 'pinned_baseline_evaluator', adapter: null, outcome, evidenceSha256
  };
  return {
    schema: 'nyaninja/trusted-diagnostic-execution/v1',
    status: outcome === 'inconclusive' ? 'inconclusive' : 'completed',
    executionStatus: 'completed', kind, hypothesisId, outcome,
    evidence, evidenceSha256, observation, identity,
    baselineDigest: targetDigest, evaluatorSha256,
    executionSource: 'pinned_baseline_evaluator',
    experiment, experimentSha256: digest(canonicalJson(experiment))
  };
}


test('failure fingerprints are deterministic and ignore candidate identifiers and ordering', () => {
  const first = analyzeRepairFailure({
    status: 'no_candidate',
    candidates: [{
      id: 'model-preferred',
      patchSha256: patchB,
      files: [{ path: 'src/route.mjs' }],
      eligible: false,
      evaluation: {
        status: 'failed',
        errorCode: 'PROJECT_TEST_SUITE_FAILED',
        sandbox: { testSuite: { passed: false, exitCode: 1, errorCode: 'ASSERTION_FAILED' } }
      }
    }]
  });
  const second = analyzeRepairFailure({
    status: 'no_candidate',
    candidates: [{
      id: 'different-model-id',
      patchSha256: patchA,
      files: [{ path: 'src/route.mjs' }],
      eligible: false,
      evaluation: {
        status: 'failed',
        errorCode: 'PROJECT_TEST_SUITE_FAILED',
        sandbox: { testSuite: { passed: false, exitCode: 1, errorCode: 'ASSERTION_FAILED' } }
      }
    }]
  });
  assert.equal(first.schema, FAILURE_INTELLIGENCE_SCHEMA);
  assert.equal(first.fingerprint, second.fingerprint);
  assert.deepEqual(first.families, ['project_test_regression']);
  assert.notDeepEqual(first.candidatePatchDigests, second.candidatePatchDigests);
  assert.equal(first.fingerprint, second.fingerprint, 'different patch artifacts with the same observed failure should share a failure fingerprint');
});

test('holdout regression produces an unconfirmed hypothesis and a falsifiable reproduction experiment', () => {
  const result = analyzeRepairFailure({
    status: 'no_candidate',
    candidates: [{
      id: 'candidate',
      patchSha256: patchB,
      eligible: false,
      evaluation: {
        status: 'failed',
        evaluatorTrusted: true,
        sandbox: { holdoutPassed: 8, holdoutTotal: 10, holdoutFailures: ['route-edge-case', 'empty-input'] }
      }
    }]
  });
  assert.deepEqual(result.families, ['holdout_regression']);
  assert.equal(result.rootCause, 'unknown');
  assert.equal(result.confidence, 'not_estimated');
  assert.equal(result.hypotheses[0].status, 'unconfirmed');
  assert.equal(result.hypotheses[0].id, 'candidate_breaks_hidden_scenario');
  assert.equal(result.nextExperiment.kind, 'holdout_failure_reproduction');
  assert.equal(result.experimentPlan.status, 'selected');
  assert.equal(result.experimentPlan.selected.executionStatus, 'planned_not_run');
  assert.equal(result.experimentPlan.selected.executionReason, 'AWAITING_TRUSTED_EXECUTOR_DISPATCH');
  assert.match(result.nextExperiment.expectedIfTrue, /baseline passes/);
});

test('missing evaluator evidence is not misclassified as an explicit trust failure', () => {
  const result = analyzeRepairFailure({
    status: 'no_candidate',
    candidates: [{
      id: 'candidate',
      patchSha256: patchA,
      evaluation: { status: 'unknown', evaluatorTrusted: null, errorCode: 'EXECUTOR_UNAVAILABLE' }
    }]
  });
  assert.equal(result.families.includes('evaluator_trust'), false);
  assert.equal(result.rootCause, 'unknown');
  assert.equal(result.evidenceCompleteness, 'incomplete');
});

test('unclassified failures recommend evidence collection rather than inventing a root cause', () => {
  const result = analyzeRepairFailure({ status: 'no_candidate', candidates: [] });
  assert.deepEqual(result.families, ['insufficient_evidence']);
  assert.equal(result.hypotheses[0].id, 'unknown_failure_cause');
  assert.equal(result.nextExperiment.kind, 'collect_missing_evidence');
  assert.equal(result.rootCause, 'unknown');
});

test('execution timeout and sandbox boundary failures remain distinct diagnostic families', () => {
  const result = analyzeRepairFailure({
    status: 'no_candidate',
    candidates: [
      {
        id: 'timeout',
        patchSha256: patchA,
        evaluation: { status: 'timeout', sandbox: { candidateTimedOut: true } }
      },
      {
        id: 'boundary',
        patchSha256: patchB,
        evaluation: { status: 'failed', sandbox: { boundaryProbe: {
          hostHidden: true, workspaceReadOnly: false, networkBlocked: true
        } } }
      }
    ]
  });
  assert.deepEqual(result.families, ['execution_timeout', 'sandbox_boundary']);
  assert.equal(result.hypotheses.length, 2);
});


test('different normalized holdout case identities produce different fingerprints', () => {
  const analyze = caseId => analyzeRepairFailure({
    status: 'no_candidate',
    candidates: [{
      patchSha256: patchA,
      evaluation: {
        status: 'failed',
        sandbox: { holdoutPassed: 1, holdoutTotal: 2, holdoutFailures: [{ caseId, reason: 'INVARIANT_BROKEN' }] }
      }
    }]
  });
  assert.notEqual(analyze('route-empty-input').fingerprint, analyze('route-encoded-segment').fingerprint);
});


test('baseline differential distinguishes candidate-specific regressions from pre-existing baseline failures', () => {
  const candidate = [{
    id: 'candidate',
    patchSha256: patchA,
    eligible: false,
    evaluation: {
      status: 'failed',
      exitCode: 1,
      testsPassed: false,
      evaluatorTrusted: true,
      evaluatorSha256: patchB,
      errorCode: 'HIDDEN_HOLDOUT_FAILED',
      sandbox: { holdoutPassed: 8, holdoutTotal: 10, holdoutFailures: [{ caseId: 'empty-input', reason: 'ASSERTION_FAILED' }] }
    }
  }];
  const baseline = {
    status: 'completed', exitCode: 0, testsPassed: true,
    evaluatorTrusted: true, evaluatorSha256: patchB
  };
  const differential = analyzeRepairFailure({ status: 'no_candidate', candidates: candidate, baselineDiagnostic: baseline });
  assert.equal(differential.baselineComparison.status, 'baseline_passes_candidate_failed');
  assert.ok(differential.hypotheses[0].supportingSignals.includes('BASELINE_PASSES_CANDIDATE_FAILS'));

  const preExisting = analyzeRepairFailure({
    status: 'no_candidate',
    candidates: candidate,
    baselineDiagnostic: { ...baseline, testsPassed: false, exitCode: 1 }
  });
  assert.equal(preExisting.baselineComparison.status, 'baseline_also_fails');
  assert.equal(preExisting.hypotheses[0].baselineComparison.status, 'baseline_also_fails');

  const unknown = analyzeRepairFailure({
    status: 'no_candidate', candidates: candidate,
    baselineDiagnostic: { status: 'unknown', evaluatorTrusted: false }
  });
  assert.equal(unknown.baselineComparison.status, 'inconclusive');
  assert.equal(unknown.rootCause, 'unknown');
});


test('diagnostic planning excludes experiments already attempted in this repair loop', () => {
  const result = analyzeRepairFailure({
    status: 'no_candidate',
    candidates: [{
      id: 'candidate', patchSha256: patchA, eligible: false,
      evaluation: { status: 'failed', sandbox: { holdoutPassed: 1, holdoutTotal: 2, holdoutFailures: ['edge-case'] } }
    }],
    attemptedExperimentKinds: ['holdout_failure_reproduction']
  });
  assert.equal(result.experimentPlan.status, 'inconclusive');
  assert.equal(result.experimentPlan.reason, 'ALL_DIAGNOSTIC_EXPERIMENTS_ALREADY_ATTEMPTED');
  assert.equal(result.nextExperiment, null);
});


test('causal evidence graph traces observations through signals to hypotheses without asserting causality', () => {
  const identity = {
    artifactDigest: 'c'.repeat(64),
    sourceCommitSha: 'd'.repeat(40),
    workspaceRevision: 7,
    targetDigest: 'e'.repeat(64),
    evaluatorDigest: 'f'.repeat(64)
  };
  const input = {
    status: 'no_candidate',
    candidates: [{
      patchSha256: patchA,
      evaluation: {
        status: 'failed',
        sandbox: { holdoutPassed: 1, holdoutTotal: 2, holdoutFailures: ['edge-case'] }
      }
    }],
    repairEvidence: {
      diagnostics: [{
        source: 'browser',
        status: 'failed',
        code: 'PLAYER_INPUT_STUCK',
        ...identity
      }]
    },
    identity
  };
  const first = analyzeRepairFailure(input);
  const second = analyzeRepairFailure(input);
  assert.equal(first.evidenceGraph.counts.failed, 1, 'failed browser observation must survive normalization');
  const graph = first.causalGraph;
  assert.equal(graph.schema, 'nyaninja/repair-causal-evidence-graph/v1');
  assert.equal(graph.interpretation, 'evidence_relationships_not_proven_causality');
  assert.equal(graph.fingerprint, second.causalGraph.fingerprint);
  assert.ok(graph.edges.some(edge => edge.relation === 'observed_as' &&
    edge.from.startsWith('observation:') && edge.to.includes('external_runtime_failure')));
  assert.ok(graph.edges.some(edge => edge.relation === 'supports' &&
    edge.to === 'hypothesis:candidate_breaks_hidden_scenario'));
  assert.equal(first.rootCause, 'unknown');
});


test('trusted diagnostic outcomes update only the targeted hypothesis and remain non-causal', () => {
  const identity = {
    artifactDigest: 'c'.repeat(64),
    sourceCommitSha: 'd'.repeat(40),
    workspaceRevision: 7,
    targetDigest: 'e'.repeat(64),
    evaluatorDigest: 'f'.repeat(64)
  };
  const result = analyzeRepairFailure({
    status: 'no_candidate',
    candidates: [{
      patchSha256: patchA,
      evaluation: {
        status: 'failed',
        sandbox: { holdoutPassed: 1, holdoutTotal: 2, holdoutFailures: [{ caseId: 'edge-case' }] }
      }
    }],
    identity,
    diagnosticResults: [trustedDiagnostic({ identity, outcome: 'supports_hypothesis' })]
  });
  const hypothesis = result.hypotheses.find(item => item.id === 'candidate_breaks_hidden_scenario');
  assert.equal(hypothesis.status, 'supported_by_trusted_diagnostic');
  assert.match(hypothesis.diagnosticExecution.evidenceSha256, /^[a-f0-9]{64}$/);
  assert.equal(hypothesis.diagnosticExecution.evidenceSha256, result.diagnosticResults[0].evidenceSha256);
  assert.equal(result.evidenceGraph.counts.current, 1);
  assert.equal(result.evidenceGraph.counts.passed, 0);
  assert.equal(result.evidenceGraph.counts.unknown, 1);
  assert.equal(result.diagnosticResults[0].outcome, 'SUPPORTS_HYPOTHESIS');
  assert.equal(result.rootCause, 'unknown');
});


test('trusted diagnostic history is carried into planning and retires a refuted hypothesis', () => {
  const identity = {
    artifactDigest: 'c'.repeat(64),
    sourceCommitSha: 'd'.repeat(40),
    workspaceRevision: 7,
    targetDigest: 'e'.repeat(64),
    evaluatorDigest: 'f'.repeat(64)
  };
  const result = analyzeRepairFailure({
    status: 'no_candidate',
    candidates: [{
      patchSha256: patchA,
      evaluation: { status: 'failed', sandbox: { holdoutPassed: 1, holdoutTotal: 2, holdoutFailures: ['edge-case'] } }
    }],
    identity,
    diagnosticResults: [trustedDiagnostic({ identity, outcome: 'refutes_hypothesis' })]
  });
  assert.equal(result.hypotheses[0].status, 'refuted_by_trusted_diagnostic');
  assert.equal(result.experimentPlan.status, 'inconclusive');
  assert.equal(result.experimentPlan.reason, 'ALL_HYPOTHESES_RESOLVED_BY_TRUSTED_DIAGNOSTICS');
  assert.equal(result.rootCause, 'unknown');
});


test('repair Failure Intelligence uses shared progress transitions across trusted candidate evaluations', () => {
  const result = analyzeRepairFailure({
    status: 'no_candidate',
    identity: {
      sourceCommitSha: 'd'.repeat(40), workspaceRevision: 7,
      artifactDigest: 'c'.repeat(64), evaluatorDigest: 'e'.repeat(64)
    },
    candidates: [
      { patchSha256: patchA, evaluation: { status: 'completed', exitCode: 1, testsPassed: false, evaluatorTrusted: true, errorCode: 'ASSERTION_A' } },
      { patchSha256: patchB, evaluation: { status: 'completed', exitCode: 1, testsPassed: false, evaluatorTrusted: true, errorCode: 'ASSERTION_A' } },
      { patchSha256: 'f'.repeat(64), evaluation: { status: 'completed', exitCode: 1, testsPassed: false, evaluatorTrusted: true, errorCode: 'ASSERTION_B' } },
      { patchSha256: '9'.repeat(64), evaluation: { status: 'completed', exitCode: 0, testsPassed: true, evaluatorTrusted: true } }
    ]
  });
  assert.equal(result.candidateProgress.schema, 'nyaninja/repair-candidate-progress/v1');
  assert.equal(result.candidateProgress.evaluatedCount, 4);
  assert.deepEqual(result.candidateProgress.transitions.map(item => item.transition), ['STAGNATED', 'STAGNATED', 'SHIFTED', 'RESOLVED']);
  assert.equal(result.candidateProgress.progressed, true);
  assert.deepEqual(result.candidateProgress.counts, { RESOLVED: 1, SHIFTED: 1, STAGNATED: 2 });
});

test('repair candidate progress ignores untrusted or incomplete evaluator outcomes', () => {
  const result = analyzeRepairFailure({
    status: 'no_candidate',
    candidates: [
      { evaluation: { status: 'completed', exitCode: 0, testsPassed: true, evaluatorTrusted: false } },
      { evaluation: { status: 'not_run', exitCode: null, testsPassed: false, evaluatorTrusted: true } }
    ]
  });
  assert.equal(result.candidateProgress.evaluatedCount, 0);
  assert.deepEqual(result.candidateProgress.transitions, []);
  assert.equal(result.candidateProgress.progressed, false);
});


test('failure intelligence rejects altered, unbound, and forged diagnostic receipts', () => {
  const identity = {
    artifactDigest: 'c'.repeat(64), sourceCommitSha: 'd'.repeat(40),
    workspaceRevision: 7, targetDigest: 'e'.repeat(64), evaluatorDigest: 'f'.repeat(64)
  };
  const valid = trustedDiagnostic({ identity, outcome: 'supports_hypothesis' });
  const tampered = { ...valid, outcome: 'refutes_hypothesis' };
  const wrongTarget = trustedDiagnostic({ identity: { ...identity, targetDigest: '9'.repeat(64) }, outcome: 'supports_hypothesis' });
  const result = analyzeRepairFailure({
    status: 'no_candidate',
    candidates: [{
      patchSha256: patchA,
      evaluation: { status: 'failed', sandbox: { holdoutPassed: 1, holdoutTotal: 2, holdoutFailures: ['edge-case'] } }
    }],
    identity,
    diagnosticResults: [valid, tampered, wrongTarget]
  });
  assert.equal(result.diagnosticIntegrity.verifiedCount, 1);
  assert.equal(result.diagnosticIntegrity.rejectedCount, 2);
  assert.equal(result.hypotheses[0].status, 'supported_by_trusted_diagnostic');
  assert.equal(result.diagnosticResults.length, 1);
});
