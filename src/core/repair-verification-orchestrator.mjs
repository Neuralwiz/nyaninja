import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

const CHECKS = Object.freeze(['project_build', 'compiled_artifact_browser_run', 'independent_verifier']);
const sha256 = value => createHash('sha256').update(value).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };

function evidenceDigest(value) {
  return sha256(canonicalJson(value));
}

function checkStatus(status) {
  return ['passed', 'failed', 'unknown', 'not_run'].includes(status) ? status : 'unknown';
}

function finalStatus(checks) {
  const statuses = checks.map(check => check.status);
  if (statuses.includes('failed')) return 'failed';
  if (statuses.includes('unknown')) return 'unknown';
  if (statuses.includes('not_run')) return 'not_run';
  return statuses.length === CHECKS.length && statuses.every(status => status === 'passed') ? 'passed' : 'unknown';
}

/**
 * Independently validates a persisted Mission delivery projection.
 * The caller supplies the digest stored beside the projection in the journal.
 * This is deliberately pure: it never upgrades missing or contradictory proof.
 */
export function verifyMissionDeliveryEvidence(delivery, expectedDigest, expected = {}) {
  const unknown = reason => ({ status: 'unknown', valid: false, reason });
  if (!isRecord(delivery) || delivery.schema !== 'nyaninja/mission-delivery-evidence/v1') {
    return unknown('MISSION_DELIVERY_SCHEMA_INVALID');
  }
  if (!/^[a-f0-9]{64}$/.test(expectedDigest ?? '') ||
      evidenceDigest(delivery) !== expectedDigest) {
    return unknown('MISSION_DELIVERY_DIGEST_MISMATCH');
  }
  for (const key of ['projectId', 'missionId']) {
    if (typeof delivery[key] !== 'string' || !delivery[key].trim()) return unknown('MISSION_DELIVERY_IDENTITY_INVALID');
    if (expected[key] != null && delivery[key] !== expected[key]) return unknown('MISSION_DELIVERY_IDENTITY_MISMATCH');
  }
  for (const key of ['actionDigest', 'capsuleSha256', 'snapshotDigest']) {
    if (!/^[a-f0-9]{64}$/.test(delivery[key] ?? '')) return unknown('MISSION_DELIVERY_' + key.toUpperCase() + '_INVALID');
  }
  if (delivery.planDigest != null && !/^[a-f0-9]{64}$/.test(delivery.planDigest)) return unknown('MISSION_DELIVERY_PLAN_DIGEST_INVALID');
  if (!Number.isSafeInteger(delivery.sourceRevision) || !Number.isSafeInteger(delivery.attempt) || delivery.attempt < 1) {
    return unknown('MISSION_DELIVERY_REVISION_OR_ATTEMPT_INVALID');
  }
  if (expected.sourceRevision != null && delivery.sourceRevision !== expected.sourceRevision) {
    return unknown('MISSION_DELIVERY_SOURCE_REVISION_MISMATCH');
  }
  if (!['verified', 'not_run', 'unknown', 'failed'].includes(delivery.runnerEvidenceStatus) ||
      !Array.isArray(delivery.runnerEvidence)) return unknown('MISSION_DELIVERY_RUNNER_EVIDENCE_INVALID');
  const hasRunnerPlanBinding = Array.isArray(delivery.plannedRunnerTaskIds);
  if (hasRunnerPlanBinding &&
      (delivery.plannedRunnerTaskIds.length > 64 ||
       delivery.plannedRunnerTaskIds.some(id => typeof id !== 'string' || !id.trim() || id.length > 160) ||
       new Set(delivery.plannedRunnerTaskIds).size !== delivery.plannedRunnerTaskIds.length ||
       delivery.plannedRunnerTaskIds.some((id, index, ids) => index > 0 && ids[index - 1] > id))) {
    return unknown('MISSION_DELIVERY_RUNNER_PLAN_INVALID');
  }
  if (hasRunnerPlanBinding && delivery.plannedRunnerTaskIds.length &&
      (typeof delivery.runId !== 'string' || !delivery.runId.trim() ||
       typeof delivery.attemptId !== 'string' || !delivery.attemptId.trim())) {
    return unknown('MISSION_DELIVERY_CURRENT_RUN_BINDING_MISSING');
  }
  if (delivery.runnerEvidenceStatus === 'unknown') return unknown('MISSION_DELIVERY_RUNNER_EVIDENCE_INCOMPLETE');
  if (delivery.runnerEvidenceStatus === 'failed') return { status: 'failed', valid: false, reason: 'MISSION_DELIVERY_RUNNER_FAILED' };
  if (delivery.runnerEvidence.length > 64 ||
      (delivery.runnerEvidenceStatus === 'not_run' &&
        (delivery.runnerEvidence.length !== 0 || (hasRunnerPlanBinding && delivery.plannedRunnerTaskIds.length !== 0)))) {
    return unknown('MISSION_DELIVERY_RUNNER_EVIDENCE_INVALID');
  }
  if (delivery.runnerEvidenceStatus === 'verified' &&
      (delivery.runnerEvidence.length < 1 ||
       (hasRunnerPlanBinding && delivery.runnerEvidence.length !== delivery.plannedRunnerTaskIds.length))) {
    return unknown('MISSION_DELIVERY_RUNNER_EVIDENCE_INCOMPLETE');
  }
  if (delivery.runnerEvidenceStatus === 'verified') {
    const taskIds = new Set(), jobIds = new Set(), activitySeqs = new Set(), settlementSeqs = new Set();
    for (const item of delivery.runnerEvidence) {
      if (!isRecord(item) ||
          typeof item.taskId !== 'string' || !item.taskId.trim() ||
          (hasRunnerPlanBinding && (!delivery.plannedRunnerTaskIds.includes(item.taskId) || taskIds.has(item.taskId))) ||
          !/^[a-f0-9]{64}$/.test(item.planDigest ?? '') ||
          typeof item.claimId !== 'string' || !item.claimId.trim() ||
          !/^[a-f0-9]{32}$/.test(item.runnerJobId ?? '') || jobIds.has(item.runnerJobId) ||
          !Number.isSafeInteger(item.runnerActivitySeq) || item.runnerActivitySeq < 1 || activitySeqs.has(item.runnerActivitySeq) ||
          !Number.isSafeInteger(item.taskSettlementSeq) || item.taskSettlementSeq <= item.runnerActivitySeq || settlementSeqs.has(item.taskSettlementSeq) ||
          typeof item.runId !== 'string' || !item.runId.trim() ||
          (hasRunnerPlanBinding && item.runId !== delivery.runId) ||
          item.missionFence?.missionId !== delivery.missionId ||
          item.missionFence?.runId !== item.runId ||
          typeof item.missionFence?.attemptId !== 'string' || !item.missionFence.attemptId.trim() ||
          (hasRunnerPlanBinding && item.missionFence.attemptId !== delivery.attemptId) ||
          item.planDigest !== delivery.planDigest ||
          !Number.isSafeInteger(item.missionFence?.generation) || item.missionFence.generation < 1 ||
          !/^[a-f0-9]{40,64}$/i.test(item.sourceCommitSha ?? '') ||
          !/^[a-f0-9]{64}$/.test(item.payloadDigest ?? '') ||
          !/^[a-f0-9]{64}$/.test(item.resultDigest ?? '') ||
          !/^[a-f0-9]{64}$/.test(item.receiptDigest ?? '') ||
          !/^[a-f0-9]{64}$/.test(item.artifactDigest ?? '') ||
          item.evidenceSchema !== 'nyaninja/runner-mission-evidence/v1' ||
          !/^runner_ev_[a-f0-9]{64}$/.test(item.evidenceId ?? '') ||
          typeof item.verifierId !== 'string' || !item.verifierId.trim() ||
          !/^[a-f0-9]{64}$/.test(item.evaluatorSha256 ?? '') ||
          !/^[a-f0-9]{64}$/.test(item.verifierEvidenceDigest ?? '') ||
          (item.attestationDigest != null && !/^[a-f0-9]{64}$/.test(item.attestationDigest)) ||
          (item.verifierProfileDigest != null && !/^[a-f0-9]{64}$/.test(item.verifierProfileDigest)) ||
          (item.attestationRequired === true && ![item.verifierProfileDigest, item.implementationSha256,
            item.environmentSha256, item.challengeDigest, item.attestationDigest].every(value => /^[a-f0-9]{64}$/.test(value ?? '')))) {
        return unknown('MISSION_DELIVERY_RUNNER_EVIDENCE_INVALID');
      }
      taskIds.add(item.taskId);
      jobIds.add(item.runnerJobId);
      activitySeqs.add(item.runnerActivitySeq);
      settlementSeqs.add(item.taskSettlementSeq);
    }
    if (hasRunnerPlanBinding &&
        (taskIds.size !== delivery.plannedRunnerTaskIds.length ||
         delivery.plannedRunnerTaskIds.some(id => !taskIds.has(id)))) {
      return unknown('MISSION_DELIVERY_RUNNER_TASK_COVERAGE_INVALID');
    }
  }
  if (!Array.isArray(delivery.checks) || delivery.checks.length !== CHECKS.length) {
    return unknown('MISSION_DELIVERY_CHECK_SET_INCOMPLETE');
  }
  const byId = new Map();
  for (const check of delivery.checks) {
    if (!isRecord(check) || !CHECKS.includes(check.id) || byId.has(check.id) ||
        !['passed', 'failed', 'unknown', 'not_run'].includes(check.status)) {
      return unknown('MISSION_DELIVERY_CHECK_INVALID');
    }
    byId.set(check.id, check);
  }
  if (CHECKS.some(id => !byId.has(id))) return unknown('MISSION_DELIVERY_CHECK_SET_INCOMPLETE');
  const build = byId.get('project_build');
  const browser = byId.get('compiled_artifact_browser_run');
  const verifier = byId.get('independent_verifier');
  if (build.status === 'passed' && (!/^[a-f0-9]{64}$/.test(build.artifactDigest ?? '') ||
      build.artifactDigest !== delivery.artifactDigest || build.evidenceDigest !== delivery.buildEvidenceDigest ||
      !/^[a-f0-9]{64}$/.test(build.evidenceDigest ?? ''))) {
    return unknown('MISSION_DELIVERY_BUILD_ARTIFACT_MISSING');
  }
  if (browser.status === 'passed' &&
      (build.status !== 'passed' || browser.artifactDigest !== build.artifactDigest ||
       browser.artifactDigest !== delivery.artifactDigest ||
       browser.evidenceDigest !== delivery.browserEvidenceDigest ||
       build.evidenceDigest !== delivery.buildEvidenceDigest ||
       browser.screenshotDigest !== delivery.browserScreenshotDigest ||
       !/^[a-f0-9]{64}$/.test(browser.screenshotDigest ?? '') ||
       !/^[a-f0-9]{64}$/.test(browser.evidenceDigest ?? ''))) {
    return unknown('MISSION_DELIVERY_BROWSER_ARTIFACT_BINDING_INVALID');
  }
  if (verifier.status === 'passed' &&
      (browser.status !== 'passed' || verifier.artifactDigest !== build.artifactDigest ||
       verifier.evidenceDigest !== delivery.verifierEvidenceDigest ||
       !/^[a-f0-9]{64}$/.test(verifier.verifierDigest ?? '') ||
       !/^[a-f0-9]{64}$/.test(verifier.verifierResultDigest ?? ''))) {
    return unknown('MISSION_DELIVERY_VERIFIER_BINDING_INVALID');
  }
  const checkStatusValue = finalStatus(CHECKS.map(id => byId.get(id)));
  const status = checkStatusValue === 'failed' || delivery.runnerEvidenceStatus === 'failed' ? 'failed'
    : delivery.runnerEvidenceStatus === 'unknown' ? 'unknown' : checkStatusValue;
  if (delivery.status !== status) return unknown('MISSION_DELIVERY_STATUS_MISMATCH');
  return { status, valid: status === 'passed', reason: status === 'passed' ? null : 'MISSION_DELIVERY_NOT_PASSED' };
}

function plannedRunnerTaskIds(mission) {
  return [...new Set((mission?.compiledPlan?.tasks ?? [])
    .filter(task => typeof task?.capability?.id === 'string' && task.capability.id.startsWith('runner.'))
    .map(task => task.id)
    .filter(taskId => typeof taskId === 'string' && taskId.trim() && taskId.length <= 160))]
    .sort();
}

function collectRunnerDeliveryEvidence(events, mission, projectId, missionId) {
  if (!Array.isArray(events)) return { status: 'unknown', items: [], reason: 'MISSION_RUNNER_EVIDENCE_UNAVAILABLE' };
  const expectedRunnerTaskIds = plannedRunnerTaskIds(mission);
  const expectedTaskSet = new Set(expectedRunnerTaskIds);
  const activeRunId = typeof mission?.lastAgentRun?.runId === 'string' ? mission.lastAgentRun.runId : null;
  const activeAttemptId = typeof mission?.lastAgentRun?.attemptId === 'string' ? mission.lastAgentRun.attemptId : null;
  if (expectedRunnerTaskIds.length && (!activeRunId || !activeAttemptId)) {
    return { status: 'unknown', items: [], reason: 'MISSION_RUNNER_CURRENT_RUN_BINDING_MISSING' };
  }
  const scoped = events.filter(event => event?.projectId === projectId && event?.missionId === missionId);
  const runners = new Map();
  const settlements = [];
  for (const event of scoped) {
    const payload = event?.payload;
    if (event.type === 'mission.runner_activity' &&
        payload?.missionTask?.planDigest === mission?.planDigest &&
        (!activeRunId || (payload.runId === activeRunId &&
          (!activeAttemptId || payload.missionFence?.attemptId === activeAttemptId)))) {
      const prior = runners.get(payload.jobId);
      if (!prior || (event.seq ?? 0) > (prior.seq ?? 0)) runners.set(payload.jobId, event);
    }
    if (event.type === 'mission.task_activity' && payload?.activity === 'task_completed' &&
        payload?.planDigest === mission?.planDigest &&
        typeof payload.runnerJobId === 'string' &&
        payload.evidenceSchema === 'nyaninja/runner-mission-evidence/v1' &&
        (!activeRunId || (payload.runId === activeRunId &&
          (!activeAttemptId || payload.missionRunFence?.attemptId === activeAttemptId)))) settlements.push(event);
  }
  if (!runners.size && !settlements.length) {
    return expectedRunnerTaskIds.length
      ? { status: 'unknown', items: [], reason: 'MISSION_RUNNER_EVIDENCE_MISSING' }
      : { status: 'not_run', items: [], reason: null };
  }
  if (runners.size > 64 || settlements.length > 64) return { status: 'unknown', items: [], reason: 'MISSION_RUNNER_EVIDENCE_LIMIT_EXCEEDED' };
  if (!runners.size || !settlements.length) return { status: 'unknown', items: [], reason: 'MISSION_RUNNER_SETTLEMENT_PAIR_MISSING' };
  const items = [];
  let failed = false;
  let bindingFailure = null;
  for (const [jobId, runnerEvent] of runners) {
    const runner = runnerEvent.payload;
    if (runner.state === 'failed') { failed = true; continue; }
    const settlementEvent = settlements.find(event => {
      const task = event.payload;
      return task.runnerJobId === jobId &&
        task.receiptDigest === runner.receiptDigest &&
        task.taskId === runner.missionTask?.taskId &&
        task.claimId === runner.missionTask?.claimId &&
        task.planDigest === runner.missionTask?.planDigest &&
        canonicalJson(task.missionRunFence) === canonicalJson(runner.missionFence) &&
        task.verificationStatus === runner.verification?.status &&
        task.verifierId === runner.verification?.verifierId &&
        task.evaluatorSha256 === runner.verification?.evaluatorSha256 &&
        task.evidenceDigest === runner.verification?.evidenceDigest &&
        task.evidenceSchema === 'nyaninja/runner-mission-evidence/v1' &&
        /^runner_ev_[a-f0-9]{64}$/.test(task.evidenceId ?? '');
    });
    const verification = runner.verification;
    let failure = null;
    if (!settlementEvent) failure = 'MISSION_RUNNER_TASK_SETTLEMENT_MISSING';
    else if (runner.state !== 'completed') failure = 'MISSION_RUNNER_STATE_NOT_COMPLETED';
    else if (!/^[a-f0-9]{64}$/.test(runner.payloadDigest ?? '')) failure = 'MISSION_RUNNER_PAYLOAD_DIGEST_INVALID';
    else if (!/^[a-f0-9]{40}$/i.test(runner.sourceCommitSha ?? '')) failure = 'MISSION_RUNNER_SOURCE_COMMIT_INVALID';
    else if (!/^[a-f0-9]{64}$/.test(runner.receiptDigest ?? '')) failure = 'MISSION_RUNNER_RECEIPT_DIGEST_INVALID';
    else if (!/^[a-f0-9]{64}$/.test(settlementEvent.payload.resultDigest ?? '')) failure = 'MISSION_RUNNER_RESULT_DIGEST_INVALID';
    else if (!/^[a-f0-9]{64}$/.test(settlementEvent.payload.artifactDigest ?? '')) failure = 'MISSION_RUNNER_ARTIFACT_DIGEST_INVALID';
    else if (verification?.status !== 'passed') failure = 'MISSION_RUNNER_VERIFICATION_NOT_PASSED';
    else if (!/^[a-f0-9]{64}$/.test(verification.evidenceDigest ?? '')) failure = 'MISSION_RUNNER_VERIFICATION_EVIDENCE_INVALID';
    else if (typeof verification.verifierId !== 'string' || !verification.verifierId.trim()) failure = 'MISSION_RUNNER_VERIFIER_ID_INVALID';
    else if (!/^[a-f0-9]{64}$/.test(verification.evaluatorSha256 ?? '')) failure = 'MISSION_RUNNER_EVALUATOR_DIGEST_INVALID';
    else if (verification.attestationRequired === true && [verification.verifierProfileDigest, verification.implementationSha256,
      verification.environmentSha256, verification.challengeDigest, verification.attestationDigest].some(value => !/^[a-f0-9]{64}$/.test(value ?? ''))) failure = 'MISSION_RUNNER_ATTESTATION_INCOMPLETE';
    else if (typeof runner.runId !== 'string' || !runner.runId.trim()) failure = 'MISSION_RUNNER_RUN_ID_INVALID';
    else if (runner.missionFence?.missionId !== missionId || runner.missionFence?.runId !== runner.runId ||
      typeof runner.missionFence?.attemptId !== 'string' || !runner.missionFence.attemptId.trim() ||
      runner.missionFence.attemptId.length > 160 || !Number.isSafeInteger(runner.missionFence?.generation) ||
      runner.missionFence.generation < 1) failure = 'MISSION_RUNNER_FENCE_INVALID';
    else if (!Number.isSafeInteger(runnerEvent.seq) || runnerEvent.seq < 1 ||
      !Number.isSafeInteger(settlementEvent.seq) || settlementEvent.seq <= runnerEvent.seq) failure = 'MISSION_RUNNER_EVENT_ORDER_INVALID';
    if (failure) { bindingFailure ??= failure; continue; }
    items.push({
      taskId: runner.missionTask.taskId,
      planDigest: runner.missionTask.planDigest,
      claimId: runner.missionTask.claimId,
      runnerJobId: jobId,
      runnerActivitySeq: runnerEvent.seq ?? null,
      taskSettlementSeq: settlementEvent.seq ?? null,
      runId: runner.runId,
      missionFence: runner.missionFence,
      sourceCommitSha: runner.sourceCommitSha,
      payloadDigest: runner.payloadDigest,
      resultDigest: settlementEvent.payload.resultDigest,
      receiptDigest: runner.receiptDigest,
      artifactDigest: settlementEvent.payload.artifactDigest,
      evidenceSchema: settlementEvent.payload.evidenceSchema,
      evidenceId: settlementEvent.payload.evidenceId,
      verifierId: verification.verifierId,
      evaluatorSha256: verification.evaluatorSha256,
      verifierEvidenceDigest: verification.evidenceDigest,
      attestationRequired: verification.attestationRequired === true,
      attestationDigest: verification.attestationDigest ?? null,
      verifierProfileDigest: verification.verifierProfileDigest ?? null,
      implementationSha256: verification.implementationSha256 ?? null,
      environmentSha256: verification.environmentSha256 ?? null,
      challengeDigest: verification.challengeDigest ?? null
    });
  }
  if (failed) return { status: 'failed', items, reason: 'MISSION_RUNNER_JOB_FAILED' };
  if (items.length !== runners.size || settlements.length !== runners.size) {
    return { status: 'unknown', items, reason: bindingFailure ?? (settlements.length !== runners.size ? 'MISSION_RUNNER_SETTLEMENT_COUNT_MISMATCH' : 'MISSION_RUNNER_SETTLEMENT_BINDING_INCOMPLETE') };
  }
  const taskIds = items.map(item => item.taskId);
  const uniqueTaskIds = new Set(taskIds);
  const missingPlannedTask = expectedRunnerTaskIds.some(taskId => !uniqueTaskIds.has(taskId));
  const duplicateTaskCoverage = uniqueTaskIds.size !== taskIds.length;
  const unplannedTask = taskIds.some(taskId => !expectedTaskSet.has(taskId));
  if (items.length !== expectedRunnerTaskIds.length || missingPlannedTask || duplicateTaskCoverage || unplannedTask) {
    return { status: 'unknown', items, reason: missingPlannedTask
      ? 'MISSION_RUNNER_PLANNED_TASK_EVIDENCE_MISSING'
      : duplicateTaskCoverage ? 'MISSION_RUNNER_TASK_COVERAGE_DUPLICATE'
      : unplannedTask || (items.length && !expectedRunnerTaskIds.length)
        ? 'MISSION_RUNNER_UNPLANNED_TASK_EVIDENCE'
        : 'MISSION_RUNNER_TASK_COVERAGE_INCOMPLETE' };
  }
  return { status: 'verified', items, reason: null };
}

function buildEvidenceSummary(result) {
  return {
    schema: result?.schema ?? null,
    mode: result?.mode ?? null,
    status: result?.status ?? null,
    workspaceRevision: result?.workspaceRevision ?? null,
    workspaceIntegrityStatus: result?.workspaceIntegrityStatus ?? 'unknown',
    artifactStatus: result?.artifactStatus ?? 'not_captured',
    artifactDigest: result?.artifactManifest?.artifactDigest ?? null,
    artifactWorkspaceRevision: result?.artifactManifest?.workspaceRevision ?? null,
    browserStatus: result?.browserStatus ?? 'not_run',
    browserArtifactDigest: result?.browserEvidence?.artifactDigest ?? null,
    browserErrorCount: result?.browserEvidence?.errorCount ?? null,
    browserScreenshotDigest: result?.browserEvidence?.screenshotDigest ?? null,
    reason: result?.reason ?? null
  };
}

/**
 * Runs the existing project_build pipeline against the exact repair revision,
 * then records its compiled-artifact Browser Run and a separately bound verifier.
 * The DO event stream remains the only source of truth; this module owns no queue.
 */
export function createRepairVerificationOrchestrator({
  coordinator, registry, verifier = null, verifierBinding = null, emit = null,
  assertExecutionFence = null,
  now = () => Date.now(), staleAfterMs = 5 * 60_000
} = {}) {
  if (typeof coordinator?.getMission !== 'function' ||
      typeof coordinator?.appendMissionEvent !== 'function' ||
      typeof coordinator?.getWorkspaceExecutionSnapshot !== 'function') fail('REPAIR_VERIFICATION_COORDINATOR_REQUIRED');
  if (typeof registry?.get !== 'function') fail('REPAIR_VERIFICATION_REGISTRY_REQUIRED');
  if (typeof now !== 'function' || !Number.isSafeInteger(staleAfterMs) || staleAfterMs < 30_000) fail('REPAIR_VERIFICATION_CONFIG_INVALID');

  const assertCurrentExecution = async () => {
    if (typeof assertExecutionFence === 'function') await assertExecutionFence();
  };
  const append = async (projectId, missionId, type, payload, idempotencyKey, attempt) => {
    await assertCurrentExecution();
    return coordinator.appendMissionEvent({
      projectId, missionId, type,
      actor: { kind: 'system', id: 'repair-verification-orchestrator' },
      correlationId: missionId,
      causationId: missionId,
      idempotencyKey,
      payload: { actionDigest: payload.actionDigest, capsuleSha256: payload.capsuleSha256, ...payload,
        ...(attempt == null ? {} : { attempt }) }
    });
  };

  return Object.freeze({
    async run({ projectId, missionId, signal = null } = {}) {
      if (typeof projectId !== 'string' || !projectId.trim() ||
          typeof missionId !== 'string' || !missionId.trim()) fail('REPAIR_VERIFICATION_MISSION_IDENTITY_REQUIRED');
      await assertCurrentExecution();
      let mission = await coordinator.getMission({ projectId, missionId });
      let state = mission?.repairVerification;
      if (!state || !['awaiting_verification', 'running'].includes(state.status)) {
        return { status: state?.status ?? 'not_required', missionId, skipped: true };
      }
      if (state.status === 'running' && now() - Date.parse(state.startedAt ?? '') < staleAfterMs) {
        return { status: 'running', missionId, attempt: state.attempt, resumed: false, skipped: true };
      }
      if (state.attempt >= 5) return { status: 'unknown', reason: 'REPAIR_VERIFICATION_ATTEMPT_LIMIT', missionId };

      const attempt = (state.attempt ?? 0) + 1;
      const base = {
        actionDigest: state.actionDigest, capsuleSha256: state.capsuleSha256,
        sourceRevision: state.sourceRevision, attempt
      };
      let snapshot = null, snapshotDigest = null, snapshotFailure = null;
      try {
        await assertCurrentExecution();
        snapshot = await coordinator.getWorkspaceExecutionSnapshot();
        if (!snapshot || !Array.isArray(snapshot.files) || !Number.isSafeInteger(snapshot.revision)) {
          snapshotFailure = 'REPAIR_VERIFICATION_SNAPSHOT_UNAVAILABLE';
        } else {
          const snapshotFiles = snapshot.files.map(file => {
            if (!isRecord(file) || typeof file.path !== 'string' || !/^[a-f0-9]{64}$/.test(file.sha256 ?? '')) {
              fail('REPAIR_VERIFICATION_SNAPSHOT_FILE_INVALID');
            }
            return {
              path: file.path, sha256: file.sha256,
              ...(Number.isSafeInteger(file.version) ? { version: file.version } : {})
            };
          }).sort((a, b) => a.path.localeCompare(b.path));
          snapshotDigest = sha256(canonicalJson({ revision: snapshot.revision, files: snapshotFiles }));
        }
      } catch (error) {
        snapshotFailure = /^[A-Z0-9_:-]{1,120}$/.test(String(error?.message ?? ''))
          ? String(error.message) : 'REPAIR_VERIFICATION_SNAPSHOT_UNAVAILABLE';
      }
      if (snapshotFailure) {
        snapshotDigest = sha256(canonicalJson({
          sourceRevision: state.sourceRevision, snapshotFailure
        }));
        await append(projectId, missionId, 'mission.repair_verification_started', {
          ...base, snapshotDigest
        }, 'repair-verification-start:' + state.actionDigest + ':' + attempt, attempt);
        const checks = [];
        for (const id of CHECKS) {
          const payload = {
            ...base, checkId: id, workspaceRevision: state.sourceRevision,
            status: 'unknown', reason: snapshotFailure
          };
          await append(projectId, missionId, 'mission.repair_check_recorded', payload,
            'repair-verification-check:' + state.actionDigest + ':' + id + ':' + attempt, attempt);
          checks.push({ id, status: 'unknown', reason: snapshotFailure });
        }
        const delivery = {
          schema: 'nyaninja/mission-delivery-evidence/v1',
          projectId, missionId, planDigest: mission.planDigest ?? null,
          plannedRunnerTaskIds: plannedRunnerTaskIds(mission),
          runId: mission.lastAgentRun?.runId ?? null, attemptId: mission.lastAgentRun?.attemptId ?? null,
          actionDigest: state.actionDigest,
          capsuleSha256: state.capsuleSha256, sourceRevision: state.sourceRevision,
          snapshotDigest, attempt, artifactDigest: null,
          buildEvidenceDigest: null, browserEvidenceDigest: null,
          browserScreenshotDigest: null, verifierEvidenceDigest: null,
          runnerEvidenceStatus: 'unknown', runnerEvidence: [],
          runnerEvidenceReason: 'MISSION_RUNNER_EVIDENCE_NOT_CHECKED_AFTER_SNAPSHOT_FAILURE',
          status: 'unknown', checks
        };
        const finalEvidence = evidenceDigest(delivery);
        await append(projectId, missionId, 'mission.repair_verification_completed', {
          ...base, evidenceDigest: finalEvidence, deliverySchema: delivery.schema,
          deliveryDigest: finalEvidence, delivery, deliveryStatus: delivery.status, status: 'unknown'
        }, 'repair-verification-complete:' + state.actionDigest + ':' + attempt, attempt);
        emit?.({ type: 'repair.verification_completed', missionId, attempt, status: 'unknown', reason: snapshotFailure });
        return { status: 'unknown', reason: snapshotFailure, missionId, attempt, snapshotDigest,
          checks, delivery, deliveryStatus: delivery.status, deliveryDigest: finalEvidence, finalEvidenceDigest: finalEvidence };
      }
      await append(projectId, missionId, 'mission.repair_verification_started', {
        ...base, snapshotDigest
      }, 'repair-verification-start:' + state.actionDigest + ':' + attempt, attempt);
      emit?.({ type: 'repair.verification_started', missionId, attempt, revision: snapshot.revision });

      const checks = [];
      const record = async (checkId, status, extra = {}) => {
        const cleanExtra = Object.fromEntries(Object.entries(extra).filter(([, value]) => value !== undefined));
        const payload = {
          ...base, checkId, workspaceRevision: state.sourceRevision,
          status: checkStatus(status), ...cleanExtra
        };
        await append(projectId, missionId, 'mission.repair_check_recorded', payload,
          'repair-verification-check:' + state.actionDigest + ':' + checkId + ':' + attempt, attempt);
        checks.push({ id: checkId, status: payload.status, ...cleanExtra });
        emit?.({ type: 'repair.verification_check', missionId, checkId, status: payload.status, reason: extra.reason ?? null });
      };

      if (snapshot.revision !== state.sourceRevision) {
        for (const id of CHECKS) await record(id, 'unknown', { reason: 'REPAIR_SOURCE_REVISION_CHANGED' });
      } else {
        const buildTool = registry.get('project_build');
        let buildResult = null;
        if (!buildTool || buildTool.availability !== true || typeof buildTool.execute !== 'function') {
          await record('project_build', 'not_run', { reason: 'PROJECT_BUILD_TOOL_UNAVAILABLE' });
          await record('compiled_artifact_browser_run', 'not_run', { reason: 'PROJECT_BUILD_TOOL_UNAVAILABLE' });
        } else {
          try {
            await assertCurrentExecution();
            buildResult = await buildTool.execute({ includeTests: true }, {
              signal, projectId, missionId,
              idempotencyKey: 'repair-verification-build:' + state.actionDigest + ':' + attempt
            });
          } catch (error) {
            buildResult = { status: 'unknown', reason: /^[A-Z0-9_:-]{1,120}$/.test(String(error?.message ?? ''))
              ? String(error.message) : 'PROJECT_BUILD_EXECUTION_UNKNOWN' };
          }
          const summary = buildEvidenceSummary(buildResult);
          const buildDigest = evidenceDigest(summary);
          const buildPassed = buildResult?.status === 'commands_passed' &&
            buildResult?.workspaceRevision === state.sourceRevision &&
            buildResult?.workspaceIntegrityStatus === 'verified' &&
            buildResult?.artifactStatus === 'captured' &&
            buildResult?.artifactManifest?.workspaceRevision === state.sourceRevision &&
            /^[a-f0-9]{64}$/.test(buildResult?.artifactManifest?.artifactDigest ?? '');
          const buildFailed = buildResult?.status === 'failed' || buildResult?.status === 'blocked' ||
            buildResult?.workspaceIntegrityStatus === 'failed';
          await record('project_build', buildPassed ? 'passed' : buildFailed ? 'failed' : 'unknown', {
            evidenceDigest: buildDigest,
            artifactDigest: buildResult?.artifactManifest?.artifactDigest ?? null,
            reason: buildPassed ? undefined : buildResult?.reason ?? 'PROJECT_BUILD_NOT_PROVEN'
          });

          const browserStatus = buildResult?.browserStatus;
          const artifactDigest = buildResult?.artifactManifest?.artifactDigest;
          const browserPassed = browserStatus === 'inspected' &&
            buildResult?.browserEvidence?.status === 'inspected' &&
            buildResult?.browserEvidence?.artifactDigest === artifactDigest &&
            /^[a-f0-9]{64}$/.test(artifactDigest ?? '') &&
            buildResult?.artifactManifest?.workspaceRevision === state.sourceRevision &&
            buildResult?.browserEvidence?.readyState === 'complete' &&
            buildResult?.browserEvidence?.screenshotCaptured === true &&
            /^[a-f0-9]{64}$/.test(buildResult?.browserEvidence?.screenshotDigest ?? '') &&
            Number.isSafeInteger(buildResult?.browserEvidence?.errorCount) &&
            buildResult.browserEvidence.errorCount === 0;
          const browserFailed = browserStatus === 'failed';
          const browserNotRun = browserStatus === 'not_run' || buildResult?.artifactStatus !== 'captured';
          await record('compiled_artifact_browser_run',
            browserPassed ? 'passed' : browserFailed ? 'failed' : browserNotRun ? 'not_run' : 'unknown',
            {
              ...(browserPassed || browserFailed ? { evidenceDigest: evidenceDigest({
                artifactDigest,
                status: buildResult?.browserEvidence?.status ?? null,
                errorCount: buildResult?.browserEvidence?.errorCount ?? null,
                readyState: buildResult?.browserEvidence?.readyState ?? null,
                title: buildResult?.browserEvidence?.title ?? null,
                screenshotDigest: buildResult?.browserEvidence?.screenshotDigest ?? null
              }) } : {}),
              ...(browserPassed ? { artifactDigest, screenshotDigest: buildResult.browserEvidence.screenshotDigest } : {}),
              ...(!browserPassed ? { reason: buildResult?.browserEvidence?.reason ?? 'COMPILED_ARTIFACT_BROWSER_RUN_NOT_PROVEN' } : {})
            });

          if (buildPassed && browserPassed && typeof verifier === 'function' &&
              isRecord(verifierBinding) && typeof verifierBinding.capabilityId === 'string') {
            const verifierInput = {
              build: summary,
              browser: buildResult.browserEvidence
            };
            // Bind the complete verifier input, not just the build summary: the browser
            // observation is independently meaningful evidence and must not be swappable.
            const resultDigest = evidenceDigest(verifierInput);
            const task = {
              id: 'repair-independent-verification',
              capability: { id: verifierBinding.capabilityId, version: verifierBinding.capabilityVersion },
              risk: 'read', permissions: [], context: { toolArguments: {} }
            };
            try {
              await assertCurrentExecution();
              const verified = await verifier({
                task, result: verifierInput,
                resultDigest, missionId, projectId, planDigest: state.actionDigest, signal
              });
              const valid = verified?.resultDigest === resultDigest &&
                /^[a-f0-9]{64}$/.test(verified?.evaluatorDigest ?? '');
              const status = valid ? checkStatus(verified.status) : 'unknown';
              await record('independent_verifier', status, {
                ...(status === 'passed' || status === 'failed' ? { evidenceDigest: evidenceDigest({
                  status: verified.status, resultDigest: verified.resultDigest,
                  evaluatorDigest: verified.evaluatorDigest,
                  reason: verified.reason ?? null, verifierId: verifierBinding.toolName
                }) } : {}),
                ...(status === 'passed' ? {
                  artifactDigest,
                  verifierId: verifierBinding.toolName,
                  verifierDigest: verified.evaluatorDigest,
                  verifierResultDigest: verified.resultDigest
                } : {}),
                ...(status !== 'passed' ? { reason: verified?.reason ?? 'INDEPENDENT_VERIFIER_NOT_PROVEN' } : {})
              });
            } catch {
              await record('independent_verifier', 'unknown', { reason: 'INDEPENDENT_VERIFIER_EXECUTION_UNKNOWN' });
            }
          } else {
            await record('independent_verifier', 'not_run', {
              reason: !buildPassed || !browserPassed ? 'UPSTREAM_VERIFICATION_NOT_PASSED' : 'INDEPENDENT_VERIFIER_NOT_CONFIGURED'
            });
          }
        }
      }

      const status = finalStatus(checks);
      let runnerEvidence = { status: 'unknown', items: [], reason: 'MISSION_RUNNER_EVIDENCE_UNAVAILABLE' };
      if (typeof coordinator.listMissionEvents === 'function') {
        try {
          const events = await coordinator.listMissionEvents({ projectId, missionId });
          runnerEvidence = collectRunnerDeliveryEvidence(events, mission, projectId, missionId);
        } catch {
          runnerEvidence = { status: 'unknown', items: [], reason: 'MISSION_RUNNER_EVIDENCE_UNAVAILABLE' };
        }
      }
      const delivery = {
        schema: 'nyaninja/mission-delivery-evidence/v1',
        projectId, missionId, planDigest: mission.planDigest ?? null,
        plannedRunnerTaskIds: plannedRunnerTaskIds(mission),
        runId: mission.lastAgentRun?.runId ?? null, attemptId: mission.lastAgentRun?.attemptId ?? null,
        actionDigest: state.actionDigest,
        capsuleSha256: state.capsuleSha256, sourceRevision: state.sourceRevision,
        snapshotDigest, attempt,
        artifactDigest: checks.find(check => check.id === 'project_build')?.artifactDigest ?? null,
        buildEvidenceDigest: checks.find(check => check.id === 'project_build')?.evidenceDigest ?? null,
        browserEvidenceDigest: checks.find(check => check.id === 'compiled_artifact_browser_run')?.evidenceDigest ?? null,
        browserScreenshotDigest: checks.find(check => check.id === 'compiled_artifact_browser_run')?.screenshotDigest ?? null,
        verifierEvidenceDigest: checks.find(check => check.id === 'independent_verifier')?.evidenceDigest ?? null,
        runnerEvidenceStatus: runnerEvidence.status,
        runnerEvidence: runnerEvidence.items,
        runnerEvidenceReason: runnerEvidence.reason,
        status: status === 'failed' || runnerEvidence.status === 'failed' ? 'failed'
          : runnerEvidence.status === 'unknown' ? 'unknown' : status,
        checks
      };
      let finalEvidence = evidenceDigest(delivery);
      const deliveryValidation = verifyMissionDeliveryEvidence(delivery, finalEvidence, {
        projectId, missionId, sourceRevision: state.sourceRevision
      });
      if (deliveryValidation.status !== delivery.status) {
        delivery.status = 'unknown';
        delivery.runnerEvidenceStatus = 'unknown';
        delivery.validationReason = deliveryValidation.reason ?? 'MISSION_DELIVERY_VALIDATION_FAILED';
        finalEvidence = evidenceDigest(delivery);
      }
      await append(projectId, missionId, 'mission.repair_verification_completed', {
        ...base, evidenceDigest: finalEvidence, deliverySchema: delivery.schema,
        deliveryDigest: finalEvidence, delivery, deliveryStatus: delivery.status, status
      }, 'repair-verification-complete:' + state.actionDigest + ':' + attempt, attempt);
      mission = await coordinator.getMission({ projectId, missionId });
      emit?.({ type: 'repair.verification_completed', missionId, attempt, status, deliveryStatus: delivery.status, reason: delivery.validationReason ?? null });
      return {
        status: delivery.status, verificationStatus: status, deliveryStatus: delivery.status,
        missionId, attempt, snapshotDigest, checks, delivery,
        deliveryDigest: finalEvidence, finalEvidenceDigest: finalEvidence
      };
    }
  });
}
