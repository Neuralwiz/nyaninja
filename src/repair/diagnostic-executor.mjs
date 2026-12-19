import { canonicalJson, sha256 } from './change-capsule.mjs';

export const REPAIR_DIAGNOSTIC_EXECUTOR_SCHEMA = 'nyaninja/trusted-diagnostic-execution/v1';
export const REPAIR_DIAGNOSTIC_EXPERIMENT_SCHEMA = 'nyaninja/repair-diagnostic-experiment/v1';
export const REPAIR_DIAGNOSTIC_OPERATIONS = Object.freeze({
  executor_health_probe: Object.freeze({ mode: 'baseline_evaluator', risk: 'read_only', budgetMs: 30000 }),
  verify_evaluator_binding: Object.freeze({ mode: 'baseline_evaluator', risk: 'read_only', budgetMs: 30000 }),
  repeat_boundary_probe: Object.freeze({ mode: 'baseline_evaluator', risk: 'read_only', budgetMs: 30000 }),
  rebind_runtime_evidence: Object.freeze({ mode: 'runtime_adapter', risk: 'read_only', budgetMs: 45000 }),
  reproduce_external_failure: Object.freeze({ mode: 'runtime_adapter', risk: 'bounded_execution', budgetMs: 60000 }),
  bounded_reproduction: Object.freeze({ mode: 'baseline_evaluator', risk: 'bounded_execution', budgetMs: 45000 }),
  holdout_failure_reproduction: Object.freeze({ mode: 'baseline_evaluator', risk: 'bounded_execution', budgetMs: 45000 }),
  project_test_reproduction: Object.freeze({ mode: 'baseline_evaluator', risk: 'bounded_execution', budgetMs: 45000 }),
  repeatability_check: Object.freeze({ mode: 'baseline_evaluator', risk: 'bounded_execution', budgetMs: 45000 }),
  collect_missing_evidence: Object.freeze({ mode: 'runtime_adapter', risk: 'read_only', budgetMs: 30000 })
});

const DIGEST = /^[a-f0-9]{64}$/;
const COMMIT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const clean = (value, max = 160) => typeof value === 'string'
  ? value.replace(/[\\u0000-\\u001f\\u007f]/g, ' ').trim().slice(0, max)
  : null;


/**
 * Verify the integrity and identity bindings of a persisted diagnostic receipt.
 * This does not turn a diagnostic into a product-test pass; it only verifies
 * that the recorded, bounded diagnostic result has not been altered.
 */
export function verifyRepairDiagnosticReceipt(receipt, { identity: expectedIdentity = null, targetDigest = null, evaluatorSha256 = null } = {}) {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) return false;
  // `not_run` is a deliberate absence sentinel, not an executed receipt. The repair
  // loop may create it before the diagnostic executor is invoked, so it has no
  // executor schema or evidence digest. Keep that shape exact and non-authoritative.
  if (receipt.status === 'not_run') {
    const keys = Object.keys(receipt);
    return keys.every(key => ['schema', 'status', 'reason'].includes(key)) &&
      (receipt.schema == null || receipt.schema === REPAIR_DIAGNOSTIC_EXECUTOR_SCHEMA) &&
      (receipt.reason == null || (typeof receipt.reason === 'string' && receipt.reason.length <= 160)) &&
      receipt.executionStatus == null && receipt.evidenceSha256 == null;
  }
  if (receipt.schema !== REPAIR_DIAGNOSTIC_EXECUTOR_SCHEMA) return false;
  if (receipt.status === 'unknown') return receipt.executionStatus !== 'completed' && receipt.evidenceSha256 == null;
  if (!['completed', 'inconclusive'].includes(receipt.status) ||
      receipt.executionStatus !== 'completed' ||
      typeof receipt.kind !== 'string' || !Object.hasOwn(REPAIR_DIAGNOSTIC_OPERATIONS, receipt.kind) ||
      typeof receipt.hypothesisId !== 'string' || !receipt.hypothesisId ||
      !['supports_hypothesis', 'refutes_hypothesis', 'inconclusive'].includes(receipt.outcome) ||
      !receipt.evidence || typeof receipt.evidence !== 'object' || Array.isArray(receipt.evidence) ||
      !DIGEST.test(receipt.evidenceSha256 ?? '') ||
      !DIGEST.test(receipt.baselineDigest ?? '') ||
      !DIGEST.test(receipt.evaluatorSha256 ?? '') ||
      sha256(canonicalJson(receipt.evidence)) !== receipt.evidenceSha256 ||
      receipt.evidence.operationId !== receipt.kind ||
      receipt.evidence.outcome !== receipt.outcome) return false;

  if (receipt.status === 'inconclusive' && receipt.outcome !== 'inconclusive') return false;
  if (receipt.status === 'completed' && receipt.outcome === 'inconclusive') return false;

  const identity = receipt.identity ?? {};
  if ((identity.artifactDigest != null && !DIGEST.test(identity.artifactDigest)) ||
      (identity.sourceDigest != null && !DIGEST.test(identity.sourceDigest)) ||
      (identity.evaluatorDigest != null && !DIGEST.test(identity.evaluatorDigest)) ||
      (identity.planDigest != null && !DIGEST.test(identity.planDigest)) ||
      (identity.targetDigest != null && !DIGEST.test(identity.targetDigest)) ||
      (identity.sourceCommitSha != null && !COMMIT.test(identity.sourceCommitSha)) ||
      (identity.workspaceRevision != null && (!Number.isSafeInteger(identity.workspaceRevision) || identity.workspaceRevision < 0)) ||
      identity.targetDigest !== receipt.baselineDigest || identity.evaluatorDigest !== receipt.evaluatorSha256 ||
      (targetDigest != null && targetDigest !== receipt.baselineDigest) ||
      (evaluatorSha256 != null && evaluatorSha256 !== receipt.evaluatorSha256)) return false;
  if (expectedIdentity && typeof expectedIdentity === 'object') {
    for (const key of ['artifactDigest', 'sourceDigest', 'evaluatorDigest', 'planDigest', 'targetDigest', 'sourceCommitSha', 'workspaceRevision']) {
      if (expectedIdentity[key] != null && identity[key] !== expectedIdentity[key]) return false;
    }
  }

  const experiment = {
    schema: REPAIR_DIAGNOSTIC_EXPERIMENT_SCHEMA,
    hypothesisId: receipt.hypothesisId,
    kind: receipt.kind,
    targetDigest: receipt.baselineDigest,
    evaluatorSha256: receipt.evaluatorSha256,
    identity,
    executionSource: receipt.executionSource,
    adapter: receipt.executionSource === 'pinned_runtime_diagnostic_adapter'
      ? { id: receipt.evidence.adapterId, sha256: receipt.evidence.adapterSha256 } : null,
    outcome: receipt.outcome,
    evidenceSha256: receipt.evidenceSha256
  };
  if (receipt.experimentSha256 !== sha256(canonicalJson(experiment)) ||
      canonicalJson(receipt.experiment ?? null) !== canonicalJson(experiment)) return false;

  const expectedObservation = {
    source: 'trusted_repair_diagnostic',
    kind: receipt.kind,
    status: 'unknown',
    code: 'DIAGNOSTIC_' + receipt.outcome.toUpperCase(),
    executionStatus: 'completed',
    summary: 'Trusted diagnostic completed: ' + receipt.outcome,
    artifactDigest: identity.artifactDigest ?? null,
    sourceDigest: identity.sourceDigest ?? null,
    evaluatorDigest: identity.evaluatorDigest ?? null,
    planDigest: identity.planDigest ?? null,
    sourceCommitSha: identity.sourceCommitSha ?? null,
    workspaceRevision: identity.workspaceRevision ?? null
  };
  if (canonicalJson(receipt.observation ?? null) !== canonicalJson(expectedObservation)) return false;

  if (receipt.executionSource === 'pinned_runtime_diagnostic_adapter') {
    const evidence = receipt.evidence;
    return REPAIR_DIAGNOSTIC_OPERATIONS[receipt.kind].mode === 'runtime_adapter' &&
      typeof evidence.adapterId === 'string' && evidence.adapterId.length > 0 &&
      DIGEST.test(evidence.adapterSha256 ?? '') &&
      Number.isInteger(evidence.elapsedMs) && evidence.elapsedMs >= 0 &&
      evidence.elapsedMs <= REPAIR_DIAGNOSTIC_OPERATIONS[receipt.kind].budgetMs &&
      DIGEST.test(evidence.detailSha256 ?? '');
  }
  return ['pinned_baseline_evaluator', 'pinned_baseline_evaluator_control'].includes(receipt.executionSource) &&
    REPAIR_DIAGNOSTIC_OPERATIONS[receipt.kind].mode === 'baseline_evaluator' &&
    receipt.evidence.evaluation && typeof receipt.evidence.evaluation === 'object' &&
    receipt.evidence.evaluation.evaluatorSha256 === receipt.evaluatorSha256 &&
    receipt.evidence.evaluation.evaluatorTrusted === true;
}

function normalizedEvaluation(evaluation, evaluatorSha256) {
  const sandbox = evaluation?.sandbox ?? {};
  const holdoutFailures = Array.isArray(sandbox.holdoutFailures)
    ? sandbox.holdoutFailures.slice(0, 100).map(item => typeof item === 'string'
      ? clean(item)
      : clean(item?.caseId ?? item?.testId ?? item?.id ?? item?.code))
    : [];
  const boundary = sandbox.boundaryProbe ?? null;
  const testSuite = sandbox.projectTestSuite ?? sandbox.testSuite ?? null;
  return {
    status: evaluation?.status ?? 'unknown',
    exitCode: Number.isInteger(evaluation?.exitCode) ? evaluation.exitCode : null,
    testsPassed: evaluation?.testsPassed === true,
    evaluatorSha256: evaluation?.evaluatorSha256 ?? null,
    evaluatorTrusted: evaluation?.evaluatorSha256 === evaluatorSha256,
    artifactDigest: DIGEST.test(evaluation?.artifactDigest ?? '') ? evaluation.artifactDigest : null,
    logsDigest: DIGEST.test(evaluation?.logsDigest ?? '') ? evaluation.logsDigest : null,
    errorCode: clean(evaluation?.errorCode),
    timedOut: sandbox.candidateTimedOut === true || evaluation?.status === 'timeout' || /TIMEOUT/.test(String(evaluation?.errorCode ?? '')),
    holdout: Number.isInteger(sandbox.holdoutPassed) && Number.isInteger(sandbox.holdoutTotal)
      ? { passed: sandbox.holdoutPassed, total: sandbox.holdoutTotal, failures: holdoutFailures }
      : null,
    projectTestSuite: testSuite ? {
      passed: testSuite.passed === true,
      exitCode: Number.isInteger(testSuite.exitCode) ? testSuite.exitCode : null,
      errorCode: clean(testSuite.errorCode)
    } : null,
    boundary: boundary ? {
      hostHidden: boundary.hostHidden === true,
      workspaceReadOnly: boundary.workspaceReadOnly === true,
      networkBlocked: boundary.networkBlocked === true
    } : null
  };
}

function normalizedBaselineDiagnostic(value, evaluatorSha256) {
  const sandbox = value?.sandbox ?? {};
  const failures = Array.isArray(sandbox.holdoutFailures)
    ? sandbox.holdoutFailures.slice(0, 100).map(item => typeof item === 'string'
      ? clean(item)
      : clean(item?.caseId ?? item?.testId ?? item?.id ?? item?.code))
    : [];
  const boundary = sandbox.boundaryProbe ?? null;
  const suite = sandbox.testSuite ?? null;
  return {
    status: value?.status ?? 'unknown',
    exitCode: Number.isInteger(value?.exitCode) ? value.exitCode : null,
    testsPassed: value?.testsPassed === true,
    evaluatorSha256: value?.evaluatorSha256 ?? null,
    evaluatorTrusted: value?.evaluatorTrusted === true && value?.evaluatorSha256 === evaluatorSha256,
    artifactDigest: DIGEST.test(value?.artifactDigest ?? '') ? value.artifactDigest : null,
    logsDigest: DIGEST.test(value?.logsDigest ?? '') ? value.logsDigest : null,
    errorCode: clean(value?.errorCode),
    timedOut: sandbox.candidateTimedOut === true || /TIMEOUT/.test(String(value?.errorCode ?? '')),
    holdout: Number.isInteger(sandbox.holdoutPassed) && Number.isInteger(sandbox.holdoutTotal)
      ? { passed: sandbox.holdoutPassed, total: sandbox.holdoutTotal, failures }
      : null,
    projectTestSuite: suite ? {
      passed: suite.passed === true,
      exitCode: Number.isInteger(suite.exitCode) ? suite.exitCode : null,
      errorCode: clean(suite.errorCode)
    } : null,
    boundary: boundary ? {
      hostHidden: boundary.hostHidden === true,
      workspaceReadOnly: boundary.workspaceReadOnly === true,
      networkBlocked: boundary.networkBlocked === true
    } : null
  };
}

function outcomeFor(kind, diagnostic, baselineDiagnostic, candidates) {
  const trusted = diagnostic.evaluatorTrusted && ['completed', 'failed', 'timeout'].includes(diagnostic.status);
  if (!trusted) return 'inconclusive';
  if (kind === 'executor_health_probe') {
    return diagnostic.status === 'completed' ? 'refutes_hypothesis' : 'supports_hypothesis';
  }
  if (kind === 'verify_evaluator_binding') {
    return diagnostic.evaluatorTrusted ? 'refutes_hypothesis' : 'supports_hypothesis';
  }
  if (kind === 'repeat_boundary_probe') {
    if (diagnostic.status !== 'completed') return 'inconclusive';
    const boundary = diagnostic.boundary;
    return boundary && boundary.hostHidden && boundary.workspaceReadOnly && boundary.networkBlocked
      ? 'refutes_hypothesis' : 'supports_hypothesis';
  }
  if (kind === 'holdout_failure_reproduction') {
    if (diagnostic.status !== 'completed') return 'inconclusive';
    const candidateFailures = candidates.flatMap(candidate =>
      (candidate.evaluation?.sandbox?.holdoutFailures ?? []).map(item =>
        typeof item === 'string' ? item : item?.caseId ?? item?.testId ?? item?.id ?? item?.code
      ).filter(Boolean));
    const baselineFailures = diagnostic.holdout?.failures ?? baselineDiagnostic?.sandbox?.holdoutFailures ?? [];
    const baselineFailureSet = new Set(baselineFailures.map(item =>
      typeof item === 'string' ? item : item?.caseId ?? item?.testId ?? item?.id ?? item?.code
    ).filter(Boolean));
    return candidateFailures.some(id => !baselineFailureSet.has(id)) &&
      diagnostic.holdout?.total > 0 && diagnostic.holdout?.passed >= diagnostic.holdout?.total
      ? 'supports_hypothesis'
      : 'inconclusive';
  }
  if (kind === 'project_test_reproduction') {
    if (diagnostic.status !== 'completed') return 'inconclusive';
    const candidateFailed = candidates.some(candidate =>
      candidate.evaluation?.sandbox?.projectTestSuite?.passed === false ||
      candidate.evaluation?.sandbox?.testSuite?.passed === false
    );
    return candidateFailed && diagnostic.projectTestSuite?.passed === true
      ? 'supports_hypothesis' : 'inconclusive';
  }
  if (kind === 'repeatability_check') {
    if (diagnostic.status !== 'completed') return 'inconclusive';
    const prior = baselineDiagnostic ?? {};
    const changed = prior.status !== diagnostic.status ||
      prior.exitCode !== diagnostic.exitCode ||
      prior.artifactDigest !== diagnostic.artifactDigest ||
      prior.logsDigest !== diagnostic.logsDigest;
    return changed ? 'supports_hypothesis' : 'refutes_hypothesis';
  }
  if (kind === 'bounded_reproduction') {
    const priorTimedOut = baselineDiagnostic?.status === 'timeout' || baselineDiagnostic?.sandbox?.candidateTimedOut === true || /TIMEOUT/.test(String(baselineDiagnostic?.errorCode ?? ''));
    const repeatedTimedOut = diagnostic.timedOut === true || diagnostic.status === 'timeout' || /TIMEOUT/.test(String(diagnostic.errorCode ?? ''));
    return priorTimedOut && repeatedTimedOut ? 'supports_hypothesis' :
      priorTimedOut && !repeatedTimedOut ? 'refutes_hypothesis' : 'inconclusive';
  }
  return 'inconclusive';
}

/**
 * Execute one allowlisted diagnostic through the existing trusted executor.
 * No model-authored command, shell string, path, or write request is accepted.
 */
export async function executeRepairDiagnostic({
  plan, executor, evaluator, baselineFiles, baselineDigest, baselineWorkspacePath = null, baselineDiagnostic = null,
  candidates = [], identity = {}, signal
} = {}) {
  const kind = plan?.kind;
  const operation = Object.hasOwn(REPAIR_DIAGNOSTIC_OPERATIONS, kind) ? REPAIR_DIAGNOSTIC_OPERATIONS[kind] : null;
  if (!operation || plan?.falsifiable !== true || !plan?.hypothesisId) {
    return Object.freeze({
      schema: REPAIR_DIAGNOSTIC_EXECUTOR_SCHEMA, status: 'not_run',
      reason: 'DIAGNOSTIC_PLAN_NOT_ALLOWLISTED', kind: clean(kind, 80), hypothesisId: clean(plan?.hypothesisId, 100)
    });
  }
  if (signal?.aborted) return Object.freeze({
    schema: REPAIR_DIAGNOSTIC_EXECUTOR_SCHEMA, status: 'not_run',
    reason: 'OWNER_CANCELLED', kind, hypothesisId: plan.hypothesisId
  });
  if (!Array.isArray(baselineFiles) || !baselineFiles.length || !DIGEST.test(baselineDigest ?? '') ||
      !DIGEST.test(evaluator?.sha256 ?? '')) {
    return Object.freeze({
      schema: REPAIR_DIAGNOSTIC_EXECUTOR_SCHEMA, status: 'not_run',
      reason: 'TRUSTED_DIAGNOSTIC_BASELINE_INVALID', kind, hypothesisId: plan.hypothesisId
    });
  }

  const boundIdentity = {
    artifactDigest: DIGEST.test(identity.artifactDigest ?? '') ? identity.artifactDigest : null,
    sourceDigest: DIGEST.test(identity.sourceDigest ?? '') ? identity.sourceDigest : null,
    evaluatorDigest: evaluator.sha256,
    planDigest: DIGEST.test(identity.planDigest ?? '') ? identity.planDigest : null,
    targetDigest: baselineDigest,
    sourceCommitSha: COMMIT.test(identity.sourceCommitSha ?? '') ? identity.sourceCommitSha.toLowerCase() : null,
    workspaceRevision: Number.isSafeInteger(identity.workspaceRevision) && identity.workspaceRevision >= 0
      ? identity.workspaceRevision : null
  };
  let evidence;
  let executionSource;
  try {
    if (operation.mode === 'runtime_adapter') {
      if (typeof executor?.diagnose !== 'function' ||
          !executor.diagnosticAdapter?.id || !DIGEST.test(executor.diagnosticAdapter?.sha256 ?? '') ||
          executor.diagnosticAdapter.enforcesDeadline !== true) {
        return Object.freeze({
          schema: REPAIR_DIAGNOSTIC_EXECUTOR_SCHEMA, status: 'not_run',
          reason: 'TRUSTED_RUNTIME_DIAGNOSTIC_ADAPTER_UNAVAILABLE',
          kind, hypothesisId: plan.hypothesisId, operationId: kind, risk: operation.risk,
          budgetMs: operation.budgetMs, baselineDigest, identity: boundIdentity
        });
      }
      const result = await executor.diagnose({
        schema: REPAIR_DIAGNOSTIC_EXECUTOR_SCHEMA,
        operationId: kind,
        adapter: { id: executor.diagnosticAdapter.id, sha256: executor.diagnosticAdapter.sha256 },
        budgetMs: operation.budgetMs,
        risk: operation.risk,
        baseline: {
          digest: baselineDigest,
          files: baselineFiles.map(({ path, content, sha256 }) => ({ path, content, sha256 }))
        },
        evaluator: { id: evaluator.id, sha256: evaluator.sha256 },
        identity: boundIdentity,
        candidates: candidates.map(candidate => ({
          id: candidate.id, patchSha256: candidate.patchSha256 ?? null,
          eligible: candidate.eligible === true, evaluation: candidate.evaluation ?? null
        })),
        signal
      });
      if (result?.adapterId !== executor.diagnosticAdapter.id ||
          result?.adapterSha256 !== executor.diagnosticAdapter.sha256 ||
          result?.deadlineEnforced !== true || !Number.isInteger(result?.elapsedMs) ||
          result.elapsedMs < 0 || result.elapsedMs > operation.budgetMs ||
          result?.operationId !== kind || result?.baselineDigest !== baselineDigest ||
          result?.evaluatorSha256 !== evaluator.sha256 ||
          canonicalJson(result?.identity ?? null) !== canonicalJson(boundIdentity) ||
          !['supports_hypothesis', 'refutes_hypothesis', 'inconclusive'].includes(result?.outcome) ||
          !result?.evidence || typeof result.evidence !== 'object' || Array.isArray(result.evidence)) {
        return Object.freeze({
          schema: REPAIR_DIAGNOSTIC_EXECUTOR_SCHEMA, status: 'unknown',
          reason: 'TRUSTED_RUNTIME_DIAGNOSTIC_RECEIPT_INVALID',
          kind, hypothesisId: plan.hypothesisId, operationId: kind,
          adapterId: executor.diagnosticAdapter.id, adapterSha256: executor.diagnosticAdapter.sha256,
          baselineDigest, identity: boundIdentity
        });
      }
      const detailCanonical = canonicalJson(result.evidence);
      if (Buffer.byteLength(detailCanonical, 'utf8') > 64 * 1024) {
        return Object.freeze({
          schema: REPAIR_DIAGNOSTIC_EXECUTOR_SCHEMA, status: 'unknown',
          reason: 'TRUSTED_RUNTIME_DIAGNOSTIC_EVIDENCE_TOO_LARGE',
          kind, hypothesisId: plan.hypothesisId, operationId: kind,
          adapterId: executor.diagnosticAdapter.id, adapterSha256: executor.diagnosticAdapter.sha256,
          baselineDigest, identity: boundIdentity
        });
      }
      evidence = {
        adapterId: executor.diagnosticAdapter.id,
        adapterSha256: executor.diagnosticAdapter.sha256,
        operationId: kind,
        outcome: result.outcome,
        elapsedMs: result.elapsedMs,
        detailSha256: sha256(detailCanonical),
        summary: clean(result.summary)
      };
      executionSource = 'pinned_runtime_diagnostic_adapter';
    } else {
      if (executor?.supportsBoundedDiagnostics !== true || typeof executor?.evaluate !== 'function') {
        return Object.freeze({
          schema: REPAIR_DIAGNOSTIC_EXECUTOR_SCHEMA, status: 'not_run',
          reason: 'TRUSTED_BOUNDED_EXECUTOR_UNAVAILABLE', kind, hypothesisId: plan.hypothesisId,
          operationId: kind, risk: operation.risk, budgetMs: operation.budgetMs,
          baselineDigest, identity: boundIdentity
        });
      }
      const reusableBaseline = baselineDiagnostic &&
        baselineDiagnostic.status !== 'not_run' &&
        baselineDiagnostic.baselineDigest === baselineDigest &&
        baselineDiagnostic.evaluatorSha256 === evaluator.sha256 &&
        !['repeatability_check', 'bounded_reproduction'].includes(kind);
      let normalized;
      if (reusableBaseline) {
        normalized = normalizedBaselineDiagnostic(baselineDiagnostic, evaluator.sha256);
        executionSource = 'pinned_baseline_evaluator_control';
      } else {
        const files = baselineFiles.map(({ path, content, sha256 }) => ({ path, content, sha256 }));
        const evaluation = await executor.evaluate({
          workspacePath: baselineWorkspacePath,
          workspaceFiles: files,
          candidateId: 'diagnostic-' + kind,
          evaluator: { id: evaluator.id, sha256: evaluator.sha256, command: evaluator.command },
          baseline: { digest: baselineDigest, files },
          candidate: { files },
          diagnostic: { schema: REPAIR_DIAGNOSTIC_EXECUTOR_SCHEMA, operationId: kind, budgetMs: operation.budgetMs },
          signal
        });
        normalized = normalizedEvaluation(evaluation, evaluator.sha256);
        executionSource = 'pinned_baseline_evaluator';
      }
      const outcome = outcomeFor(kind, normalized, baselineDiagnostic, candidates);
      evidence = { operationId: kind, outcome, evaluation: normalized };
    }
  } catch (error) {
    return Object.freeze({
      schema: REPAIR_DIAGNOSTIC_EXECUTOR_SCHEMA, status: signal?.aborted ? 'not_run' : 'unknown',
      reason: clean(error?.code ?? error?.message ?? error?.name ?? 'TRUSTED_DIAGNOSTIC_EXECUTION_FAILED'),
      kind, hypothesisId: plan.hypothesisId, operationId: kind,
      risk: operation.risk, budgetMs: operation.budgetMs,
      baselineDigest, identity: boundIdentity
    });
  }

  const evidenceSha256 = sha256(canonicalJson(evidence));
  const outcome = evidence.outcome;
  const experiment = {
    schema: REPAIR_DIAGNOSTIC_EXPERIMENT_SCHEMA,
    hypothesisId: plan.hypothesisId,
    kind,
    targetDigest: baselineDigest,
    evaluatorSha256: evaluator.sha256,
    identity: boundIdentity,
    executionSource,
    adapter: executionSource === 'pinned_runtime_diagnostic_adapter'
      ? { id: evidence.adapterId, sha256: evidence.adapterSha256 } : null,
    outcome,
    evidenceSha256
  };
  const experimentSha256 = sha256(canonicalJson(experiment));
  const observation = {
    source: 'trusted_repair_diagnostic',
    kind,
    // Execution completion is not a passing product test; keep the observation non-green.
    status: 'unknown',
    code: 'DIAGNOSTIC_' + outcome.toUpperCase(),
    executionStatus: 'completed',
    summary: 'Trusted diagnostic completed: ' + outcome,
    artifactDigest: boundIdentity.artifactDigest,
    sourceDigest: boundIdentity.sourceDigest,
    evaluatorDigest: boundIdentity.evaluatorDigest,
    planDigest: boundIdentity.planDigest,
    sourceCommitSha: boundIdentity.sourceCommitSha,
    workspaceRevision: boundIdentity.workspaceRevision
  };
  return Object.freeze({
    schema: REPAIR_DIAGNOSTIC_EXECUTOR_SCHEMA,
    status: outcome === 'inconclusive' ? 'inconclusive' : 'completed',
    executionStatus: 'completed',
    kind, hypothesisId: plan.hypothesisId,
    operationId: kind, risk: operation.risk, budgetMs: operation.budgetMs,
    executionSource, baselineDigest, evaluatorSha256: evaluator.sha256, identity: boundIdentity,
    outcome, evidence, evidenceSha256, experiment, experimentSha256, observation
  });
}
