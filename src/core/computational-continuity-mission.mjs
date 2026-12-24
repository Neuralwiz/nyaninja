/**
 * Two-Mission computational continuity experiment on the existing laboratory.
 * Mission 1 constructs and verifies. Mission 2 reuses eligible computations
 * after container shutdown and filesystem restore. Tests still re-run.
 */
export const COMPUTATIONAL_CONTINUITY_MISSION_SCHEMA = 'nyaninja/computational-continuity-mission/v1';

const STEPS = Object.freeze([
  'mission_one_establish',
  'mission_one_install_build_test',
  'mission_one_independent_verify',
  'shutdown_execution_container',
  'restore_project_world',
  'wake_required_services',
  'mission_two_reuse',
  'mission_two_retest',
  'mission_two_independent_verify',
  'record_continuity_evidence'
]);

export async function runComputationalContinuityExperiment({ adapters, inject = {} } = {}) {
  if (!adapters || typeof adapters !== 'object') throw new Error('CONTINUITY_ADAPTERS_REQUIRED');
  const started = Date.now();
  const receipts = [];
  const metrics = {
    coldMs: null,
    restoredMs: null,
    installationMs: null,
    warmInstallationMs: null,
    modelCalls: 0,
    cacheHits: 0,
    correctness: 'not_run',
    infrastructureCost: 'local_harness',
    recovery: 'not_run',
    executionCost: 'local_harness'
  };
  const record = (step, output) => {
    receipts.push(Object.freeze({ step, status: output?.status ?? 'unknown', output }));
    return output;
  };
  const fail = (step, reason, extra = {}) => ({
    schema: COMPUTATIONAL_CONTINUITY_MISSION_SCHEMA,
    status: 'failed',
    reason,
    step,
    receipts,
    metrics: { ...metrics, totalMs: Date.now() - started },
    processesPreserved: false,
    ...extra
  });

  const coldStarted = Date.now();
  const established = record('mission_one_establish', await adapters.establishMissionOne());
  if (established?.status !== 'ok') return fail('mission_one_establish', established?.reason ?? 'MISSION_ONE_ESTABLISH_FAILED');

  const firstBuild = record('mission_one_install_build_test', await adapters.runMissionOneBuild());
  metrics.installationMs = firstBuild?.installationMs ?? null;
  if (firstBuild?.status !== 'ok') return fail('mission_one_install_build_test', firstBuild?.reason ?? 'MISSION_ONE_BUILD_FAILED');
  if (firstBuild?.testRan !== true) return fail('mission_one_install_build_test', 'MISSION_ONE_TEST_SKIPPED');

  const firstVerify = record('mission_one_independent_verify', await adapters.independentlyVerify({ mission: 1 }));
  if (firstVerify?.status !== 'ok') return fail('mission_one_independent_verify', firstVerify?.reason ?? 'MISSION_ONE_VERIFY_FAILED');
  metrics.coldMs = Date.now() - coldStarted;
  metrics.correctness = firstVerify.correctness ?? 'passed';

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
    if (restored.processesPreserved === true) {
      return fail('restore_project_world', 'FILESYSTEM_RESTORE_CLAIMED_PROCESS_MEMORY');
    }
    metrics.recovery = 'filesystem_restored_processes_restarted';
  }

  const wake = record('wake_required_services', await adapters.wakeRequiredServices({
    processLoss: inject.processLoss === true,
    incompatibleEnvironment: inject.incompatibleEnvironment === true
  }));
  if (inject.incompatibleEnvironment === true) {
    if (wake?.status === 'ok') return fail('wake_required_services', 'INCOMPATIBLE_ENVIRONMENT_ACCEPTED');
    return fail('wake_required_services', wake?.reason ?? 'INCOMPATIBLE_ENVIRONMENT', {
      incompatibleEnvironmentRejected: true
    });
  }
  if (wake?.status !== 'ok' && inject.snapshotExpiration !== true) {
    return fail('wake_required_services', wake?.reason ?? 'WAKE_FAILED');
  }

  if (inject.staleLease === true) {
    const stale = record('mission_two_reuse', await adapters.runMissionTwoReuse({ staleLease: true }));
    if (stale?.accepted === true) return fail('mission_two_reuse', 'STALE_LEASE_ACCEPTED');
  }

  if (inject.corruptedCache === true) {
    const corrupted = record('mission_two_reuse', await adapters.runMissionTwoReuse({ corruptedCache: true }));
    if (corrupted?.reused === true) return fail('mission_two_reuse', 'CORRUPTED_CACHE_REUSED');
  }

  if (inject.concurrentRequests === true) {
    const concurrent = record('mission_two_reuse', await adapters.runMissionTwoReuse({ concurrent: true }));
    if (concurrent?.duplicatedSideEffects === true) {
      return fail('mission_two_reuse', 'DUPLICATED_SIDE_EFFECTS');
    }
  }

  const warmStarted = Date.now();
  const reuse = record('mission_two_reuse', await adapters.runMissionTwoReuse());
  metrics.warmInstallationMs = reuse?.installationMs ?? null;
  metrics.cacheHits = reuse?.cacheHits ?? 0;
  if (reuse?.status !== 'ok') return fail('mission_two_reuse', reuse?.reason ?? 'MISSION_TWO_REUSE_FAILED');
  if ((reuse.cacheHits ?? 0) < 1) return fail('mission_two_reuse', 'SECOND_MISSION_DID_NOT_REUSE');

  const retest = record('mission_two_retest', await adapters.runMissionTwoRetest());
  if (retest?.status !== 'ok' || retest?.testRan !== true) {
    return fail('mission_two_retest', retest?.reason ?? 'MISSION_TWO_TEST_SKIPPED');
  }

  const secondVerify = record('mission_two_independent_verify', await adapters.independentlyVerify({ mission: 2 }));
  if (secondVerify?.status !== 'ok') {
    return fail('mission_two_independent_verify', secondVerify?.reason ?? 'MISSION_TWO_VERIFY_FAILED');
  }
  metrics.restoredMs = Date.now() - warmStarted;
  metrics.correctness = secondVerify.correctness ?? metrics.correctness;

  const integrity = record('record_continuity_evidence', await adapters.recordContinuityEvidence({
    metrics,
    inject
  }));
  if (integrity?.status !== 'ok') return fail('record_continuity_evidence', integrity?.reason ?? 'CONTINUITY_EVIDENCE_FAILED');
  if (integrity?.recoveryIntegrity?.status !== 'passed') {
    return fail('record_continuity_evidence', 'RECOVERY_INTEGRITY_FAILED');
  }

  return {
    schema: COMPUTATIONAL_CONTINUITY_MISSION_SCHEMA,
    status: 'passed',
    steps: STEPS,
    receipts,
    metrics: { ...metrics, totalMs: Date.now() - started },
    processesPreserved: false,
    secondMissionReused: (reuse?.cacheHits ?? 0) > 0,
    duplicatedSideEffects: false
  };
}
