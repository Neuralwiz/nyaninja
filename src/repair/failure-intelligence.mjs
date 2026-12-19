import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/journal.mjs';
import { selectRepairExperiment } from './experiment-planner.mjs';
import { verifyRepairDiagnosticReceipt } from './diagnostic-executor.mjs';
import { buildRepairEvidenceGraph } from './evidence-graph.mjs';
import { createProgressLedger } from '../core/progress-ledger.mjs';

export const FAILURE_INTELLIGENCE_SCHEMA = 'nyaninja/failure-intelligence/v1';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const cleanCode = value => typeof value === 'string'
  ? value.trim().toUpperCase().replace(/[^A-Z0-9_.:-]+/g, '_').slice(0, 160) || null
  : null;
const cleanPath = value => typeof value === 'string'
  ? value.replace(/\\/g, '/').replace(/^\.\//, '').slice(0, 240)
  : null;
const unique = values => [...new Set(values.filter(Boolean))].sort();

function normalizeFailure(candidate) {
  const evaluation = candidate?.evaluation ?? {};
  const sandbox = evaluation.sandbox ?? {};
  const holdoutFailures = Array.isArray(sandbox.holdoutFailures)
    ? sandbox.holdoutFailures.map(item => typeof item === 'string'
      ? { caseId: cleanCode(item), reason: null }
      : {
          caseId: cleanCode(item?.caseId ?? item?.testId ?? item?.id ?? item?.code ?? item?.name),
          reason: cleanCode(item?.reason ?? item?.errorCode)
        })
      .filter(item => item.caseId || item.reason)
      .sort((a, b) => canonicalJson(a).localeCompare(canonicalJson(b)))
    : [];
  const paths = unique((candidate?.files ?? []).map(file => cleanPath(file?.path)));
  const testSuite = sandbox.projectTestSuite ?? sandbox.testSuite ?? null;
  const boundary = sandbox.boundaryProbe ?? null;
  return {
    patchSha256: /^[a-f0-9]{64}$/.test(candidate?.patchSha256 ?? '') ? candidate.patchSha256 : null,
    paths,
    reason: cleanCode(candidate?.reason),
    evaluationStatus: cleanCode(evaluation.status),
    errorCode: cleanCode(evaluation.errorCode),
    exitCode: Number.isInteger(evaluation.exitCode) ? evaluation.exitCode : null,
    testsPassed: evaluation.testsPassed === true,
    evaluatorTrusted: evaluation.evaluatorTrusted == null ? null : evaluation.evaluatorTrusted === true,
    holdout: Number.isInteger(sandbox.holdoutPassed) && Number.isInteger(sandbox.holdoutTotal)
      ? { passed: sandbox.holdoutPassed, total: sandbox.holdoutTotal, failures: holdoutFailures }
      : null,
    testSuite: testSuite ? {
      passed: testSuite.passed === true,
      exitCode: Number.isInteger(testSuite.exitCode) ? testSuite.exitCode : null,
      errorCode: cleanCode(testSuite.errorCode)
    } : null,
    boundary: boundary ? {
      hostHidden: boundary.hostHidden === true,
      workspaceReadOnly: boundary.workspaceReadOnly === true,
      networkBlocked: boundary.networkBlocked === true
    } : null,
    stabilityStatus: cleanCode(sandbox.stability?.status),
    timedOut: sandbox.candidateTimedOut === true
  };
}

function classifySignals(status, errorCode, candidates) {
  const signals = [];
  if (errorCode) signals.push({ family: 'repair_execution_error', code: errorCode });
  if (candidates.some(item => item.evaluatorTrusted === false)) {
    signals.push({ family: 'evaluator_trust', code: 'EVALUATOR_NOT_TRUSTED' });
  }
  if (candidates.some(item => item.boundary &&
    (!item.boundary.hostHidden || !item.boundary.workspaceReadOnly || !item.boundary.networkBlocked))) {
    signals.push({ family: 'sandbox_boundary', code: 'SANDBOX_BOUNDARY_NOT_PROVEN' });
  }
  if (candidates.some(item => item.timedOut || item.evaluationStatus === 'TIMEOUT')) {
    signals.push({ family: 'execution_timeout', code: 'EXECUTION_TIMEOUT' });
  }
  if (candidates.some(item => item.holdout && item.holdout.passed < item.holdout.total)) {
    signals.push({ family: 'holdout_regression', code: 'HOLDOUT_NOT_FULLY_PASSED' });
  }
  if (candidates.some(item => item.testSuite && !item.testSuite.passed)) {
    signals.push({ family: 'project_test_regression', code: 'PROJECT_TEST_SUITE_NOT_PROVEN' });
  }
  if (candidates.some(item => item.stabilityStatus && !['PASS', 'PASSED', 'STABLE', 'OK'].includes(item.stabilityStatus))) {
    signals.push({ family: 'unstable_result', code: 'STABILITY_NOT_PROVEN' });
  }
  if (status === 'no_candidate' && signals.length === 0) {
    signals.push({ family: 'insufficient_evidence', code: 'NO_ELIGIBLE_CANDIDATE' });
  }
  if (!signals.length) signals.push({ family: 'unclassified', code: 'FAILURE_FAMILY_UNKNOWN' });
  return signals.sort((a, b) => a.family.localeCompare(b.family) || a.code.localeCompare(b.code));
}

function hypothesesFor(signals, candidates) {
  const hypotheses = [];
  const add = (id, statement, supports, contradicts, experiment) => hypotheses.push({
    id, statement, status: 'unconfirmed',
    supportingSignals: supports,
    contradictorySignals: contradicts,
    discriminatingExperiment: experiment
  });

  for (const signal of signals) {
    if (signal.family === 'repair_execution_error') add(
      'repair_executor_or_adapter_failure',
      'The repair attempt may have failed in orchestration or executor setup before candidate behavior could be evaluated.',
      [signal.code], [],
      { kind: 'executor_health_probe', action: 'Run a read-only executor availability and pinned-evaluator identity probe without executing a candidate.', expectedIfTrue: 'The executor or evaluator prerequisite fails independently.', expectedIfFalse: 'The executor and evaluator prerequisites pass; the original failure remains unexplained.', risk: 'read_only' }
    );
    else if (signal.family === 'evaluator_trust') add(
      'evaluator_identity_mismatch',
      'The evaluator identity or digest may not match the configured trusted evaluator.',
      [signal.code], [],
      { kind: 'verify_evaluator_binding', action: 'Recompute the evaluator digest from the pinned evaluator artifact and compare it with the executor receipt.', expectedIfTrue: 'The independently computed digest differs from the configured digest or receipt.', expectedIfFalse: 'All three digests match exactly.', risk: 'read_only' }
    );
    else if (signal.family === 'sandbox_boundary') add(
      'sandbox_isolation_incomplete',
      'One or more required sandbox isolation properties were not demonstrated.',
      [signal.code], [],
      { kind: 'repeat_boundary_probe', action: 'Run the executor boundary probe without applying a candidate patch.', expectedIfTrue: 'The same isolation property fails again.', expectedIfFalse: 'All required isolation properties are independently observed as true.', risk: 'read_only' }
    );
    else if (signal.family === 'artifact_evidence_binding') add(
      'stale_or_unbound_runtime_evidence',
      'Runtime observations are not bound to the exact source revision and artifact under repair.',
      [signal.code], [],
      { kind: 'rebind_runtime_evidence', action: 'Regenerate the smallest affected runtime or browser observation against the exact current source revision and artifact digest.', expectedIfTrue: 'The regenerated observation carries matching source, revision and artifact identities.', expectedIfFalse: 'The observation remains stale or unbound; do not use it to approve a repair.', risk: 'read_only' }
    );
    else if (signal.family === 'external_runtime_failure') add(
      'external_runtime_contract_failure',
      'A runtime, browser, gameplay or project diagnostic reports a failure outside the candidate evaluator.',
      [signal.code], [],
      { kind: 'reproduce_external_failure', action: 'Reproduce the exact external failure on the unchanged baseline and record the same artifact-bound observation.', expectedIfTrue: 'The unchanged baseline reproduces the reported failure with matching identity.', expectedIfFalse: 'The failure cannot be reproduced on the pinned baseline and remains unconfirmed.', risk: 'bounded_execution' }
    );
    else if (signal.family === 'execution_timeout') add(
      'execution_budget_or_hang',
      'The candidate execution may exceed its budget or become blocked.',
      [signal.code], [],
      { kind: 'bounded_reproduction', action: 'Repeat the unchanged baseline and candidate under the same fixed timeout while recording phase timings.', expectedIfTrue: 'The same phase exceeds its budget or stalls.', expectedIfFalse: 'Both runs complete within budget.', risk: 'bounded_execution' }
    );
    else if (signal.family === 'holdout_regression') add(
      'candidate_breaks_hidden_scenario',
      'The candidate may violate one or more hidden holdout scenarios.',
      [signal.code], [],
      { kind: 'holdout_failure_reproduction', action: 'Re-run only the failing holdout cases against baseline and candidate using the same evaluator digest.', expectedIfTrue: 'The candidate fails a case that baseline passes.', expectedIfFalse: 'The failure cannot be reproduced or baseline fails identically.', risk: 'bounded_execution' }
    );
    else if (signal.family === 'project_test_regression') add(
      'candidate_breaks_project_contract',
      'The candidate may violate an existing project test contract.',
      [signal.code], [],
      { kind: 'project_test_reproduction', action: 'Run the exact failing project test suite against baseline and candidate in isolated workspaces.', expectedIfTrue: 'The failure is candidate-specific.', expectedIfFalse: 'The baseline fails the same test or the failure is not reproducible.', risk: 'bounded_execution' }
    );
    else if (signal.family === 'unstable_result') add(
      'nondeterministic_evaluation',
      'The observed result may be unstable across repeated evaluations.',
      [signal.code], [],
      { kind: 'repeatability_check', action: 'Evaluate the identical immutable candidate multiple times with the same evaluator and environment fingerprint.', expectedIfTrue: 'Outcomes or measured outputs differ across repetitions.', expectedIfFalse: 'All repetitions produce the same result and digest.', risk: 'bounded_execution' }
    );
  }

  if (!hypotheses.length) add(
    'unknown_failure_cause',
    'The available evidence does not identify a sufficiently supported failure family.',
    signals.map(item => item.code), [],
    { kind: 'collect_missing_evidence', action: 'Identify the first missing or unknown verifier field and rerun only the smallest diagnostic that can produce it.', expectedIfTrue: 'A missing evidence field is produced and resolves a specific uncertainty.', expectedIfFalse: 'The diagnostic remains inconclusive; stop rather than infer a root cause.', risk: 'read_only' }
  );
  return hypotheses;
}

/**
 * Reuse the Operator's progress semantics for ordered, trusted repair evaluations.
 * Candidate identity is deliberately excluded from the action key: competing patches are
 * experiments against the same pinned baseline/evaluator, so only observed outcomes
 * distinguish RESOLVED, SHIFTED, STAGNATED and REGRESSED.
 */
function classifyCandidateProgress(candidates, identity = {}) {
  const ledger = createProgressLedger();
  const action = {
    sourceCommitSha: identity.sourceCommitSha ?? null,
    workspaceRevision: identity.workspaceRevision ?? null,
    artifactDigest: identity.artifactDigest ?? null,
    evaluatorDigest: identity.evaluatorDigest ?? null
  };
  const receipts = [];
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    const evaluation = candidate?.evaluation ?? {};
    if (evaluation.status !== 'completed' || !Number.isInteger(evaluation.exitCode) ||
        evaluation.evaluatorTrusted !== true) continue;
    const sandbox = evaluation.sandbox ?? {};
    const suite = sandbox.projectTestSuite ?? sandbox.testSuite ?? null;
    const holdoutKnown = Number.isInteger(sandbox.holdoutPassed) && Number.isInteger(sandbox.holdoutTotal);
    const holdoutPassed = !holdoutKnown || sandbox.holdoutPassed === sandbox.holdoutTotal;
    const passed = evaluation.exitCode === 0 && evaluation.testsPassed === true &&
      (!suite || (suite.passed === true && suite.exitCode === 0)) && holdoutPassed;
    receipts.push({
      kind: 'tool', name: 'repair.candidate.evaluate', status: 'ok', input: action,
      output: {
        ok: passed, status: passed ? 'passed' : 'failed',
        exitCode: evaluation.exitCode, testsPassed: evaluation.testsPassed === true,
        errorCode: cleanCode(evaluation.errorCode),
        testSuite: suite ? {
          passed: suite.passed === true,
          exitCode: Number.isInteger(suite.exitCode) ? suite.exitCode : null,
          errorCode: cleanCode(suite.errorCode)
        } : null,
        holdout: holdoutKnown ? {
          passed: sandbox.holdoutPassed, total: sandbox.holdoutTotal,
          failures: (Array.isArray(sandbox.holdoutFailures) ? sandbox.holdoutFailures : [])
            .map(item => typeof item === 'string' ? cleanCode(item) : cleanCode(item?.reason ?? item?.errorCode ?? item?.caseId))
            .filter(Boolean).sort()
        } : null
      }
    });
  }
  const observed = ledger.observeStep(receipts);
  return Object.freeze({
    schema: 'nyaninja/repair-candidate-progress/v1',
    evaluatedCount: receipts.length,
    progressed: observed.progressed,
    counts: observed.counts,
    transitions: observed.transitions
  });
}

function buildFailureCausalGraph({ evidenceGraph, signals, hypotheses }) {
  const nodes = [];
  const edges = [];
  const addNode = node => nodes.push(node);
  const addEdge = edge => edges.push(edge);

  for (const observation of evidenceGraph.observations) {
    const id = 'observation:' + observation.observationSha256;
    addNode({ id, type: 'observation', status: observation.status, bindingStatus: observation.bindingStatus });
    if (observation.status === 'failed') {
      const target = 'signal:external_runtime_failure:EXTERNAL_DIAGNOSTIC_FAILURE_OBSERVED';
      if (signals.some(signal => signal.family === 'external_runtime_failure')) {
        addEdge({ from: id, to: target, relation: 'observed_as' });
      }
    }
    if (observation.bindingStatus === 'stale' || observation.bindingStatus === 'unbound') {
      const target = 'signal:artifact_evidence_binding:' +
        (evidenceGraph.counts.stale ? 'STALE_OR_MISMATCHED_EVIDENCE' : 'EVIDENCE_IDENTITY_UNBOUND');
      if (signals.some(signal => signal.family === 'artifact_evidence_binding')) {
        addEdge({ from: id, to: target, relation: 'flags_binding' });
      }
    }
  }

  for (const signal of signals) {
    const id = 'signal:' + signal.family + ':' + signal.code;
    addNode({ id, type: 'signal', family: signal.family, code: signal.code });
  }
  for (const hypothesis of hypotheses) {
    const id = 'hypothesis:' + hypothesis.id;
    addNode({ id, type: 'hypothesis', status: hypothesis.status });
    for (const signalCode of hypothesis.supportingSignals ?? []) {
      const source = signals.find(signal => signal.code === signalCode);
      if (source) addEdge({
        from: 'signal:' + source.family + ':' + source.code,
        to: id,
        relation: 'supports'
      });
    }
    for (const signalCode of hypothesis.contradictorySignals ?? []) {
      const source = signals.find(signal => signal.code === signalCode);
      if (source) addEdge({
        from: 'signal:' + source.family + ':' + source.code,
        to: id,
        relation: 'contradicts'
      });
    }
  }

  nodes.sort((a, b) => a.id.localeCompare(b.id));
  const distinctEdges = [...new Map(edges.map(edge => [canonicalJson(edge), edge])).values()]
    .sort((a, b) => canonicalJson(a).localeCompare(canonicalJson(b)));
  const body = { schema: 'nyaninja/repair-causal-evidence-graph/v1', interpretation: 'evidence_relationships_not_proven_causality', nodes, edges: distinctEdges };
  return Object.freeze({ ...body, fingerprint: sha256(canonicalJson(body)) });
}

/**
 * Deterministic failure fingerprint and falsifiable diagnostic suggestions.
 * All hypotheses remain unconfirmed; this module never asserts root cause.
 */
export function analyzeRepairFailure({ status = 'unknown', candidates = [], errorCode = null, baselineDiagnostic = null, repairEvidence = null, identity = {}, attemptedExperimentKinds = [], diagnosticResults = [] } = {}) {
  if (!Array.isArray(candidates) || candidates.length > 6) throw new Error('FAILURE_INTELLIGENCE_CANDIDATES_INVALID');
  if (!Array.isArray(diagnosticResults) || diagnosticResults.length > 8) throw new Error('FAILURE_INTELLIGENCE_DIAGNOSTIC_RESULTS_INVALID');
  const normalizedError = cleanCode(errorCode);
  const candidateProgress = classifyCandidateProgress(candidates, identity);
  const verifiedDiagnosticResults = diagnosticResults
    .filter(item => ['completed', 'inconclusive'].includes(item?.status) &&
      verifyRepairDiagnosticReceipt(item, { identity }));
  const rejectedDiagnosticCount = diagnosticResults.length - verifiedDiagnosticResults.length;
  const trustedDiagnosticObservations = verifiedDiagnosticResults
    .filter(item => item?.status === 'completed' && item?.executionStatus === 'completed' &&
      ['supports_hypothesis', 'refutes_hypothesis', 'inconclusive'].includes(item.outcome) &&
      item.observation && typeof item.observation === 'object')
    .map(item => item.observation);
  const evidenceGraph = buildRepairEvidenceGraph({
    ...(repairEvidence ?? {}),
    diagnostics: [...(repairEvidence?.diagnostics ?? []), ...trustedDiagnosticObservations],
    identity
  });
  const normalizedCandidates = candidates.map(normalizeFailure)
    .sort((a, b) => String(a.patchSha256).localeCompare(String(b.patchSha256)) ||
      canonicalJson(a).localeCompare(canonicalJson(b)));
  const signals = classifySignals(status, normalizedError, normalizedCandidates);
  if (evidenceGraph.counts.stale || evidenceGraph.counts.unbound) signals.push({
    family: 'artifact_evidence_binding',
    code: evidenceGraph.counts.stale ? 'STALE_OR_MISMATCHED_EVIDENCE' : 'EVIDENCE_IDENTITY_UNBOUND'
  });
  if (evidenceGraph.counts.failed) signals.push({
    family: 'external_runtime_failure', code: 'EXTERNAL_DIAGNOSTIC_FAILURE_OBSERVED'
  });
  signals.sort((a, b) => a.family.localeCompare(b.family) || a.code.localeCompare(b.code));
  // Patch identity is an evidence reference, not the failure itself. Excluding
  // it lets the same underlying failing contract be recognized across new fixes.
  const semanticCandidates = normalizedCandidates
    .map(({ patchSha256, ...failure }) => failure)
    .sort((a, b) => canonicalJson(a).localeCompare(canonicalJson(b)));
  const distinctSemanticCandidates = [...new Map(
    semanticCandidates.map(candidate => [canonicalJson(candidate), candidate])
  ).values()];
  const fingerprintInput = {
    schema: FAILURE_INTELLIGENCE_SCHEMA,
    status: cleanCode(status) ?? 'UNKNOWN',
    errorCode: normalizedError,
    candidates: distinctSemanticCandidates,
    repairEvidenceFingerprint: evidenceGraph.fingerprint,
    diagnosticResults: verifiedDiagnosticResults.map(item => ({
      kind: cleanCode(item?.kind), hypothesisId: cleanCode(item?.hypothesisId),
      status: cleanCode(item?.status), outcome: cleanCode(item?.outcome),
      evidenceSha256: /^[a-f0-9]{64}$/.test(item?.evidenceSha256 ?? '') ? item.evidenceSha256 : null
    }))
  };
  const families = unique(signals.map(signal => signal.family));
  const hypotheses = hypothesesFor(signals, normalizedCandidates);
  for (const result of verifiedDiagnosticResults) {
    if (result?.status !== 'completed' || result?.executionStatus !== 'completed') continue;
    const hypothesis = hypotheses.find(item => item.id === result.hypothesisId);
    if (!hypothesis) continue;
    hypothesis.diagnosticExecution = {
      kind: cleanCode(result.kind), outcome: result.outcome,
      evidenceSha256: /^[a-f0-9]{64}$/.test(result.evidenceSha256 ?? '') ? result.evidenceSha256 : null
    };
    if (result.outcome === 'supports_hypothesis') hypothesis.status = 'supported_by_trusted_diagnostic';
    else if (result.outcome === 'refutes_hypothesis') hypothesis.status = 'refuted_by_trusted_diagnostic';
    else hypothesis.status = 'inconclusive_after_trusted_diagnostic';
  }
  const baselineTrusted = baselineDiagnostic?.evaluatorTrusted === true &&
    baselineDiagnostic?.evaluatorSha256 != null;
  const baselineCompleted = baselineDiagnostic?.status === 'completed' &&
    Number.isInteger(baselineDiagnostic?.exitCode);
  const baselineComparison = !baselineDiagnostic || baselineDiagnostic.status === 'not_run'
    ? { status: 'not_run', evidence: 'not_run' }
    : !baselineCompleted || !baselineTrusted
      ? { status: 'inconclusive', evidence: baselineDiagnostic.status ?? 'unknown' }
      : baselineDiagnostic.exitCode === 0 && baselineDiagnostic.testsPassed === true
        ? { status: 'baseline_passes_candidate_failed', evidence: 'baseline_passed_same_pinned_evaluator' }
        : baselineDiagnostic.exitCode !== 0 || baselineDiagnostic.testsPassed === false
          ? { status: 'baseline_also_fails', evidence: 'baseline_failed_same_pinned_evaluator' }
          : { status: 'inconclusive', evidence: 'baseline_result_inconsistent' };
  if (baselineComparison.status === 'baseline_passes_candidate_failed') {
    for (const hypothesis of hypotheses) {
      hypothesis.baselineComparison = baselineComparison;
      hypothesis.supportingSignals = unique([...hypothesis.supportingSignals, 'BASELINE_PASSES_CANDIDATE_FAILS']);
    }
  } else if (baselineComparison.status === 'baseline_also_fails' || baselineComparison.status === 'inconclusive') {
    for (const hypothesis of hypotheses) hypothesis.baselineComparison = baselineComparison;
  }
  fingerprintInput.baselineComparison = baselineComparison;
  const fingerprint = sha256(canonicalJson(fingerprintInput));
  const experimentPlan = selectRepairExperiment({ hypotheses, attemptedKinds: attemptedExperimentKinds, diagnosticResults: verifiedDiagnosticResults });
  const causalGraph = buildFailureCausalGraph({ evidenceGraph, signals, hypotheses });

  return Object.freeze({
    schema: FAILURE_INTELLIGENCE_SCHEMA,
    fingerprint,
    evidenceGraph,
    causalGraph,
    families,
    signals,
    hypotheses,
    diagnosticResults: verifiedDiagnosticResults.map(item => ({
      kind: cleanCode(item?.kind), hypothesisId: cleanCode(item?.hypothesisId),
      status: cleanCode(item?.status), outcome: cleanCode(item?.outcome),
      evidenceSha256: /^[a-f0-9]{64}$/.test(item?.evidenceSha256 ?? '') ? item.evidenceSha256 : null
    })),
    candidateProgress,
    diagnosticIntegrity: { verifiedCount: verifiedDiagnosticResults.length, rejectedCount: rejectedDiagnosticCount },
    experimentPlan,
    nextExperiment: experimentPlan.selected ?? null,
    baselineComparison,
    confidence: 'not_estimated',
    rootCause: 'unknown',
    evidenceCompleteness: normalizedCandidates.length
      ? normalizedCandidates.every(item => item.evaluationStatus && item.evaluationStatus !== 'UNKNOWN')
        ? 'partial' : 'incomplete'
      : 'incomplete',
    candidateCount: normalizedCandidates.length,
    distinctFailureObservations: distinctSemanticCandidates.length,
    candidatePatchDigests: unique(normalizedCandidates.map(item => item.patchSha256))
  });
}
