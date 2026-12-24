/**
 * One repository Mission through the persistent project laboratory.
 * Reuses injected execution, repair, journal and artifact adapters.
 * This is not a second Operator or scheduler.
 * Missing correctness, shutdown, restore or isolation evidence never becomes passed.
 */
export const LABORATORY_MISSION_SCHEMA = 'nyaninja/laboratory-mission/v1';
const SHA256 = /^[a-f0-9]{64}$/;

const STEPS = Object.freeze([
  'establish_baseline_world',
  'prepare_verified_environment',
  'execute_candidate_improvement',
  'independently_evaluate',
  'publish_verified_artifacts',
  'shutdown_execution_container',
  'restore_project_world',
  'restart_required_services',
  'reuse_eligible_computations',
  'continue_same_mission'
]);

function comparableBenchmark(cold, warm) {
  return Number.isFinite(cold?.durationMs) && Number.isFinite(warm?.durationMs) &&
    typeof cold?.operation === 'string' && cold.operation === warm.operation &&
    cold.operation.length > 0;
}

export async function runLaboratoryAcceptanceMission({ adapters, inject = {} } = {}) {
  if (!adapters || typeof adapters !== 'object') throw new Error('LABORATORY_ADAPTERS_REQUIRED');
  const started = Date.now();
  const receipts = [];
  const metrics = {
    coldMs: null,
    warmMs: null,
    installationMs: null,
    modelCalls: 0,
    cacheHits: 0,
    correctness: 'not_run',
    infrastructureCost: 'local_harness',
    cloudflareRuntime: 'not_run',
    recovery: 'not_run',
    comparableBenchmark: false
  };
  const record = (step, output) => {
    receipts.push(Object.freeze({ step, status: output?.status ?? 'unknown', output }));
    return output;
  };
  const fail = (step, reason, extra = {}) => ({
    schema: LABORATORY_MISSION_SCHEMA,
    status: 'failed',
    reason,
    step,
    receipts,
    metrics: { ...metrics, totalMs: Date.now() - started },
    ...extra
  });

  const baseline = record('establish_baseline_world', await adapters.establishBaselineWorld());
  if (baseline?.status !== 'ok') return fail('establish_baseline_world', baseline?.reason ?? 'BASELINE_WORLD_FAILED');

  const environment = record('prepare_verified_environment', await adapters.prepareVerifiedEnvironment());
  if (environment?.status !== 'ok') return fail('prepare_verified_environment', environment?.reason ?? 'ENVIRONMENT_FAILED');
  metrics.installationMs = environment.installationMs ?? null;

  const coldStarted = Date.now();
  const candidate = record('execute_candidate_improvement', await adapters.executeCandidateImprovement());
  if (candidate?.status !== 'ok') return fail('execute_candidate_improvement', candidate?.reason ?? 'CANDIDATE_FAILED');
  const coldMeasurement = candidate.benchmark ?? {
    operation: candidate.operation ?? 'candidate_build_test',
    durationMs: Date.now() - coldStarted
  };
  metrics.coldMs = coldMeasurement.durationMs;

  if (inject.verificationFailure === true) {
    const rejected = record('independently_evaluate', await adapters.independentlyEvaluate({ forceFailure: true }));
    return fail('independently_evaluate', rejected?.reason ?? 'LABORATORY_VERIFICATION_FAILED', {
      verificationRejected: true
    });
  }
  const evaluation = record('independently_evaluate', await adapters.independentlyEvaluate());
  if (evaluation?.status !== 'ok') return fail('independently_evaluate', evaluation?.reason ?? 'INDEPENDENT_EVALUATION_FAILED');
  if (evaluation.correctness !== 'passed' || evaluation.independent !== true || !SHA256.test(evaluation.evidenceDigest ?? '')) {
    metrics.correctness = evaluation.correctness === 'failed' ? 'failed' : 'not_run';
    return fail('independently_evaluate', 'LABORATORY_CORRECTNESS_EVIDENCE_MISSING');
  }
  metrics.correctness = 'passed';

  const published = record('publish_verified_artifacts', await adapters.publishVerifiedArtifacts());
  if (published?.status !== 'ok') return fail('publish_verified_artifacts', published?.reason ?? 'ARTIFACT_PUBLISH_FAILED');
  if (!SHA256.test(published.artifactDigest ?? published.artifact?.digest ?? '')) {
    return fail('publish_verified_artifacts', 'LABORATORY_ARTIFACT_EVIDENCE_MISSING');
  }

  const shutdown = record('shutdown_execution_container', await adapters.shutdownExecutionContainer());
  if (shutdown?.status !== 'ok') return fail('shutdown_execution_container', shutdown?.reason ?? 'SHUTDOWN_FAILED');
  if (shutdown.containerStopped !== true || shutdown.processesPreserved !== false) {
    return fail('shutdown_execution_container', 'LABORATORY_SHUTDOWN_EVIDENCE_MISSING');
  }

  if (inject.snapshotExpiration === true) {
    const expired = record('restore_project_world', await adapters.restoreProjectWorld({ snapshotExpired: true }));
    if (expired?.worldIdentityPreserved !== true) {
      return fail('restore_project_world', 'WORLD_IDENTITY_LOST_AFTER_SNAPSHOT_EXPIRATION');
    }
    if (expired.processesPreserved !== false || expired.filesystemRestored !== true) {
      return fail('restore_project_world', expired.processesPreserved === true
        ? 'UNEXPECTED_PROCESS_CHECKPOINT' : 'LABORATORY_RESTORE_EVIDENCE_MISSING');
    }
    metrics.recovery = 'snapshot_expiration_identity_preserved';
  } else {
    const restored = record('restore_project_world', await adapters.restoreProjectWorld());
    if (restored?.status !== 'ok') return fail('restore_project_world', restored?.reason ?? 'RESTORE_FAILED');
    if (restored.processesPreserved !== false) {
      return fail('restore_project_world', 'UNEXPECTED_PROCESS_CHECKPOINT');
    }
    if (restored.filesystemRestored !== true) {
      return fail('restore_project_world', 'LABORATORY_RESTORE_EVIDENCE_MISSING');
    }
    metrics.recovery = 'filesystem_restored_processes_restarted';
  }

  const wake = record('restart_required_services', await adapters.restartRequiredServices({
    processLoss: inject.processLoss === true || inject.snapshotExpiration !== true
  }));
  if (wake?.status !== 'ok') {
    return fail('restart_required_services', wake?.reason ?? 'WAKE_FAILED');
  }
  if (wake.authorizedRestart !== true || wake.processesPreserved !== false) {
    return fail('restart_required_services', wake.processesPreserved === true
      ? 'UNEXPECTED_PROCESS_CHECKPOINT' : 'LABORATORY_WAKE_EVIDENCE_MISSING');
  }

  const corrupted = record('reuse_eligible_computations', await adapters.reuseEligibleComputations({ corruptedCache: true }));
  if (corrupted?.reused === true) return fail('reuse_eligible_computations', 'CORRUPTED_CACHE_REUSED');
  if (corrupted?.rejected !== true && corrupted?.reused !== false) {
    return fail('reuse_eligible_computations', 'LABORATORY_CORRUPTED_CACHE_EVIDENCE_MISSING');
  }

  const warmStarted = Date.now();
  const reuse = record('reuse_eligible_computations', await adapters.reuseEligibleComputations());
  const warmMeasurement = reuse?.benchmark ?? {
    operation: reuse?.operation ?? coldMeasurement.operation,
    durationMs: Date.now() - warmStarted
  };
  metrics.warmMs = warmMeasurement.durationMs;
  metrics.cacheHits = reuse?.cacheHits ?? 0;
  metrics.comparableBenchmark = comparableBenchmark(coldMeasurement, warmMeasurement);
  if (reuse?.status !== 'ok') return fail('reuse_eligible_computations', reuse?.reason ?? 'REUSE_FAILED');
  if (metrics.comparableBenchmark !== true) {
    return fail('reuse_eligible_computations', 'LABORATORY_BENCHMARK_NOT_COMPARABLE');
  }

  const concurrent = record('continue_same_mission', await adapters.continueSameMission({ concurrent: true }));
  if (concurrent?.duplicatedSideEffects !== false || concurrent?.deduplicated !== true) {
    return fail('continue_same_mission', concurrent?.duplicatedSideEffects === true
      ? 'DUPLICATED_SIDE_EFFECTS' : 'LABORATORY_CONCURRENCY_EVIDENCE_MISSING');
  }

  const stale = record('continue_same_mission', await adapters.continueSameMission({ staleLease: true }));
  if (stale?.accepted !== false) return fail('continue_same_mission', 'STALE_LEASE_ACCEPTED');

  const continued = record('continue_same_mission', await adapters.continueSameMission());
  if (continued?.status !== 'ok') return fail('continue_same_mission', continued?.reason ?? 'CONTINUATION_FAILED');
  if (continued.sameMission !== true) return fail('continue_same_mission', 'LABORATORY_MISSION_CONTINUATION_MISSING');
  if (continued.duplicatedSideEffects !== false) return fail('continue_same_mission', 'DUPLICATED_SIDE_EFFECTS');

  return {
    schema: LABORATORY_MISSION_SCHEMA,
    status: 'passed',
    steps: STEPS,
    receipts,
    metrics: { ...metrics, totalMs: Date.now() - started },
    duplicatedSideEffects: false,
    localHarness: true,
    cloudflareRuntime: 'not_run'
  };
}
