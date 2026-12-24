/**
 * One repository Mission through the persistent project laboratory.
 * Reuses injected execution, repair, journal and artifact adapters.
 * This is not a second Operator or scheduler.
 */
export const LABORATORY_MISSION_SCHEMA = 'nyaninja/laboratory-mission/v1';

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
    recovery: 'not_run'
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

  const coldStarted = Date.now();
  const baseline = record('establish_baseline_world', await adapters.establishBaselineWorld());
  if (baseline?.status !== 'ok') return fail('establish_baseline_world', baseline?.reason ?? 'BASELINE_WORLD_FAILED');

  const environment = record('prepare_verified_environment', await adapters.prepareVerifiedEnvironment());
  if (environment?.status !== 'ok') return fail('prepare_verified_environment', environment?.reason ?? 'ENVIRONMENT_FAILED');
  metrics.installationMs = environment.installationMs ?? null;

  const candidate = record('execute_candidate_improvement', await adapters.executeCandidateImprovement());
  if (candidate?.status !== 'ok') return fail('execute_candidate_improvement', candidate?.reason ?? 'CANDIDATE_FAILED');
  metrics.coldMs = Date.now() - coldStarted;

  if (inject.verificationFailure === true) {
    const rejected = record('independently_evaluate', await adapters.independentlyEvaluate({ forceFailure: true }));
    return fail('independently_evaluate', rejected?.reason ?? 'LABORATORY_VERIFICATION_FAILED', {
      verificationRejected: true
    });
  }
  const evaluation = record('independently_evaluate', await adapters.independentlyEvaluate());
  if (evaluation?.status !== 'ok') return fail('independently_evaluate', evaluation?.reason ?? 'INDEPENDENT_EVALUATION_FAILED');
  metrics.correctness = evaluation.correctness ?? 'passed';

  const published = record('publish_verified_artifacts', await adapters.publishVerifiedArtifacts());
  if (published?.status !== 'ok') return fail('publish_verified_artifacts', published?.reason ?? 'ARTIFACT_PUBLISH_FAILED');

  const shutdown = record('shutdown_execution_container', await adapters.shutdownExecutionContainer());
  if (shutdown?.status !== 'ok') return fail('shutdown_execution_container', shutdown?.reason ?? 'SHUTDOWN_FAILED');

  if (inject.snapshotExpiration === true) {
    const expired = record('restore_project_world', await adapters.restoreProjectWorld({ snapshotExpired: true }));
    if (expired?.worldIdentityPreserved !== true) {
      return fail('restore_project_world', 'WORLD_IDENTITY_LOST_AFTER_SNAPSHOT_EXPIRATION');
    }
    metrics.recovery = 'snapshot_expiration_identity_preserved';
  } else {
    const restored = record('restore_project_world', await adapters.restoreProjectWorld());
    if (restored?.status !== 'ok') return fail('restore_project_world', restored?.reason ?? 'RESTORE_FAILED');
    metrics.recovery = restored.processesPreserved === false ? 'filesystem_restored_processes_restarted' : 'unexpected_process_checkpoint';
  }

  if (inject.processLoss === true || inject.snapshotExpiration !== true) {
    const wake = record('restart_required_services', await adapters.restartRequiredServices({
      processLoss: inject.processLoss === true
    }));
    if (wake?.status !== 'ok' && inject.snapshotExpiration !== true) {
      return fail('restart_required_services', wake?.reason ?? 'WAKE_FAILED');
    }
  }

  if (inject.corruptedCache === true) {
    const rejected = record('reuse_eligible_computations', await adapters.reuseEligibleComputations({ corruptedCache: true }));
    if (rejected?.reused === true) return fail('reuse_eligible_computations', 'CORRUPTED_CACHE_REUSED');
  }

  const warmStarted = Date.now();
  const reuse = record('reuse_eligible_computations', await adapters.reuseEligibleComputations());
  metrics.warmMs = Date.now() - warmStarted;
  metrics.cacheHits = reuse?.cacheHits ?? 0;
  if (reuse?.status !== 'ok') return fail('reuse_eligible_computations', reuse?.reason ?? 'REUSE_FAILED');

  if (inject.concurrentRequests === true) {
    const concurrent = record('continue_same_mission', await adapters.continueSameMission({ concurrent: true }));
    if (concurrent?.duplicatedSideEffects === true) {
      return fail('continue_same_mission', 'DUPLICATED_SIDE_EFFECTS');
    }
  }
  if (inject.staleLease === true) {
    const stale = record('continue_same_mission', await adapters.continueSameMission({ staleLease: true }));
    if (stale?.accepted === true) return fail('continue_same_mission', 'STALE_LEASE_ACCEPTED');
  }

  const continued = record('continue_same_mission', await adapters.continueSameMission());
  if (continued?.status !== 'ok') return fail('continue_same_mission', continued?.reason ?? 'CONTINUATION_FAILED');
  if (continued.duplicatedSideEffects === true) return fail('continue_same_mission', 'DUPLICATED_SIDE_EFFECTS');

  return {
    schema: LABORATORY_MISSION_SCHEMA,
    status: 'passed',
    steps: STEPS,
    receipts,
    metrics: { ...metrics, totalMs: Date.now() - started },
    duplicatedSideEffects: false
  };
}
