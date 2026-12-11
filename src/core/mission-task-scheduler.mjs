import { createHash, randomUUID } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { deriveTaskReadiness, selectReadyTasks, verifyCompiledMissionPlan } from './mission-task-graph.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const clone = value => structuredClone(value);
const fail = code => { throw new Error(code); };
const MAX_RESULT_BYTES = 64 * 1024;
const MAX_DEPENDENCY_INPUT_BYTES = 64 * 1024;
const MAX_RECONCILED_RETRIES = 2;
const DEFINITIVE_OWNER_PERMIT_REJECTIONS = new Set([
  'OWNER_PERMIT_NOT_FOUND',
  'OWNER_PERMIT_OWNER_MISMATCH',
  'OWNER_PERMIT_ACTION_MISMATCH',
  'OWNER_PERMIT_NOT_APPROVED',
  'OWNER_PERMIT_EXPIRED',
  'OWNER_PERMIT_NOT_PENDING'
]);
// These failures happen before the bound tool is invoked, so replay is safe and
// the task must be blocked rather than mislabeled as an ambiguous side effect.
const DEFINITIVE_PRE_EXECUTION_FAILURES = new Set([
  'MISSION_ISOLATED_WORKSPACE_EXECUTOR_UNAVAILABLE',
  'MISSION_TASK_WORKSPACE_STORE_REQUIRED',
  'MISSION_TASK_WORKSPACE_INTEGRATION_ADAPTERS_REQUIRED'
]);

function boundedRecord(value, code, maxBytes = MAX_RESULT_BYTES) {
  if (!isRecord(value) || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) fail(code);
  let encoded;
  try { encoded = canonicalJson(value); } catch { fail(code); }
  if (new TextEncoder().encode(encoded).byteLength > maxBytes) fail('MISSION_TASK_RESULT_TOO_LARGE');
  return JSON.parse(encoded);
}

function validateTaskReconciliation(input, envelope) {
  const proof = input.reconciliation;
  if (!isRecord(proof) || proof.schema !== 'nyaninja/task-reconciliation/v1' ||
      !['completed', 'not_executed', 'unknown'].includes(proof.outcome) ||
      proof.recoveryEnvelopeDigest !== envelope.digest ||
      proof.idempotencyKey !== envelope.idempotencyKey ||
      !isRecord(envelope.executionBinding?.verifierBinding) ||
      !isRecord(proof.verifier) ||
      canonicalJson(envelope.executionBinding.verifierBinding) !== canonicalJson(proof.verifier) ||
      typeof proof.verifier.id !== 'string' || !proof.verifier.id.trim() || proof.verifier.id.length > 64 ||
      typeof proof.verifier.version !== 'string' || !proof.verifier.version.trim() || proof.verifier.version.length > 64 ||
      !/^[a-f0-9]{64}$/.test(proof.verifier.evaluatorDigest ?? '') ||
      !isRecord(proof.evidence) ||
      Object.keys(proof.evidence).some(key => !['source', 'operationKey', 'observedStatus', 'authoritative', 'sourceDigest'].includes(key)) ||
      typeof proof.evidence.authoritative !== 'boolean' ||
      typeof proof.evidence.source !== 'string' || !proof.evidence.source.trim() || proof.evidence.source.length > 120 ||
      proof.evidence.operationKey !== envelope.idempotencyKey ||
      !['committed', 'absent', 'indeterminate'].includes(proof.evidence.observedStatus) ||
      (['completed', 'not_executed'].includes(proof.outcome) && proof.evidence.authoritative !== true) ||
      !/^[a-f0-9]{64}$/.test(proof.evidence.sourceDigest ?? '') ||
      !Number.isFinite(Date.parse(proof.observedAt ?? '')) ||
      !/^[a-f0-9]{64}$/.test(proof.evidenceDigest ?? '') ||
      (proof.outcome === 'completed' && (!/^[a-f0-9]{64}$/.test(proof.resultDigest ?? '') || !/^[a-f0-9]{64}$/.test(proof.verificationDigest ?? '')))) {
    fail('MISSION_TASK_RECONCILIATION_PROOF_INVALID');
  }
  const { evidenceDigest, ...body } = proof;
  if (digest(canonicalJson(body)) !== evidenceDigest ||
      (proof.outcome === 'completed' && proof.evidence.observedStatus !== 'committed') ||
      (proof.outcome === 'not_executed' && proof.evidence.observedStatus !== 'absent')) {
    fail('MISSION_TASK_RECONCILIATION_PROOF_INVALID');
  }
  if (proof.outcome === 'completed') {
    if (!isRecord(input.result) || digest(canonicalJson(input.result)) !== input.resultDigest ||
        !isRecord(input.verification) || input.verification.status !== 'passed' ||
        input.verification.resultDigest !== input.resultDigest ||
        proof.resultDigest !== input.resultDigest ||
        proof.verificationDigest !== digest(canonicalJson(input.verification)) ||
        input.verification.evaluatorDigest !== proof.verifier.evaluatorDigest ||
        !/^[a-f0-9]{64}$/.test(input.verification.evaluatorDigest ?? '')) {
      fail('MISSION_TASK_RECONCILIATION_RESULT_UNVERIFIED');
    }
  } else if (input.result !== undefined || input.verification !== undefined || input.resultDigest !== undefined ||
      proof.resultDigest !== undefined || proof.verificationDigest !== undefined) {
    fail('MISSION_TASK_RECONCILIATION_RESULT_UNEXPECTED');
  }
  return clone(proof);
}

function validateStore(store) {
  for (const method of ['getTaskStates', 'claimTask', 'settleTask']) {
    if (typeof store?.[method] !== 'function') fail('MISSION_TASK_STORE_INVALID');
  }
}

const DEFAULT_EXECUTION_BINDING = Object.freeze({
  schema: 'nyaninja/executor-binding/v1',
  kind: 'scheduler-adapter',
  id: 'mission-task-executor',
  version: '1'
});

/**
 * Immutable identity for one logical task operation. A new claim after a process
 * restart reuses this envelope; a changed plan, worker, capability or executor
 * binding produces a different idempotency key instead of replaying old effects.
 */
export function createMissionRecoveryEnvelope({ compiledPlan, task, executionBinding = DEFAULT_EXECUTION_BINDING } = {}) {
  if (!verifyCompiledMissionPlan(compiledPlan) || !isRecord(task) ||
      !compiledPlan.tasks.some(item => item.id === task.id && canonicalJson(item) === canonicalJson(task))) {
    fail('MISSION_RECOVERY_IDENTITY_INVALID');
  }
  const binding = boundedRecord(executionBinding, 'MISSION_RECOVERY_EXECUTOR_BINDING_INVALID', 8 * 1024);
  if (typeof binding.schema !== 'string' || binding.schema !== 'nyaninja/executor-binding/v1' ||
      typeof binding.kind !== 'string' || !binding.kind.trim() ||
      typeof binding.id !== 'string' || !binding.id.trim() ||
      typeof binding.version !== 'string' || !binding.version.trim()) {
    fail('MISSION_RECOVERY_EXECUTOR_BINDING_INVALID');
  }
  const worker = task.worker ? { id: task.worker.id, version: task.worker.version } : null;
  const capability = { id: task.capability.id, version: task.capability.version };
  const executorBinding = Object.fromEntries(Object.entries(binding).filter(([key]) => key !== 'verifierBinding'));
  const executionBindingDigest = digest(canonicalJson(executorBinding));
  const identity = {
    schema: 'nyaninja/mission-recovery-identity/v1',
    missionId: compiledPlan.missionId,
    projectId: compiledPlan.projectId,
    planDigest: compiledPlan.planDigest,
    taskId: task.id,
    worker,
    capability,
    executionBindingDigest
  };
  const idempotencyKey = 'task_' + digest(canonicalJson(identity)).slice(0, 40);
  const envelope = {
    ...identity,
    schema: 'nyaninja/mission-recovery-envelope/v1',
    executionBinding: binding,
    idempotencyKey
  };
  return Object.freeze({ ...envelope, digest: digest(canonicalJson(envelope)) });
}

export function verifyMissionRecoveryEnvelope(envelope, expected = {}) {
  if (!isRecord(envelope) || envelope.schema !== 'nyaninja/mission-recovery-envelope/v1' ||
      typeof envelope.missionId !== 'string' || typeof envelope.projectId !== 'string' ||
      !/^[a-f0-9]{64}$/.test(envelope.planDigest ?? '') ||
      typeof envelope.taskId !== 'string' || !isRecord(envelope.capability) ||
      typeof envelope.capability.id !== 'string' || typeof envelope.capability.version !== 'string' ||
      !(envelope.worker === null || (isRecord(envelope.worker) &&
        typeof envelope.worker.id === 'string' && typeof envelope.worker.version === 'string')) ||
      !isRecord(envelope.executionBinding) ||
      envelope.executionBinding.schema !== 'nyaninja/executor-binding/v1' ||
      typeof envelope.executionBinding.kind !== 'string' || !envelope.executionBinding.kind.trim() ||
      typeof envelope.executionBinding.id !== 'string' || !envelope.executionBinding.id.trim() ||
      typeof envelope.executionBinding.version !== 'string' || !envelope.executionBinding.version.trim() ||
      (envelope.executionBinding.capability != null &&
        canonicalJson(envelope.executionBinding.capability) !== canonicalJson(envelope.capability)) ||
      (Object.hasOwn(envelope.executionBinding, 'worker') &&
        canonicalJson(envelope.executionBinding.worker) !== canonicalJson(envelope.worker)) ||
      (envelope.executionBinding.verifierBinding != null &&
        (!isRecord(envelope.executionBinding.verifierBinding) ||
          typeof envelope.executionBinding.verifierBinding.id !== 'string' ||
          typeof envelope.executionBinding.verifierBinding.version !== 'string' ||
          !/^[a-f0-9]{64}$/.test(envelope.executionBinding.verifierBinding.evaluatorDigest ?? ''))) ||
      digest(canonicalJson(Object.fromEntries(Object.entries(envelope.executionBinding).filter(([key]) => key !== 'verifierBinding')))) !== envelope.executionBindingDigest ||
      !/^task_[a-f0-9]{40}$/.test(envelope.idempotencyKey ?? '') ||
      !/^[a-f0-9]{64}$/.test(envelope.digest ?? '')) return false;
  const { digest: suppliedDigest, ...body } = envelope;
  const identity = {
    schema: 'nyaninja/mission-recovery-identity/v1',
    missionId: body.missionId, projectId: body.projectId, planDigest: body.planDigest,
    taskId: body.taskId, worker: body.worker, capability: body.capability,
    executionBindingDigest: body.executionBindingDigest
  };
  return suppliedDigest === digest(canonicalJson(body)) &&
    body.idempotencyKey === 'task_' + digest(canonicalJson(identity)).slice(0, 40) &&
    Object.entries(expected).every(([key, value]) => canonicalJson(body[key]) === canonicalJson(value));
}

/**
 * Execute a compiled mission DAG through an atomic task-store adapter.
 * A task becomes a dependency only after its result is independently verified.
 * Ambiguous executor outcomes are persisted as unknown and are never replayed.
 */
export async function runMissionTaskGraph({
  compiledPlan, store, executeTask, verifyTask, signal = null, onEvent = null,
  authorizeTask, resolveExecutionBinding = null, now = () => Date.now(), maxRunMs = 15 * 60_000, taskTimeoutMs = 3 * 60_000,
  leaseGraceMs = 15_000, ownerId = 'operator'
} = {}) {
  if (!verifyCompiledMissionPlan(compiledPlan)) fail('MISSION_COMPILED_PLAN_INVALID');
  validateStore(store);
  if (typeof executeTask !== 'function' || typeof verifyTask !== 'function' || typeof authorizeTask !== 'function' || (resolveExecutionBinding !== null && typeof resolveExecutionBinding !== 'function')) fail('MISSION_TASK_ADAPTERS_REQUIRED');
  if (!Number.isSafeInteger(maxRunMs) || maxRunMs < 1 || maxRunMs > 60 * 60_000 ||
      !Number.isSafeInteger(taskTimeoutMs) || taskTimeoutMs < 1 || taskTimeoutMs > 15 * 60_000 ||
      !Number.isSafeInteger(leaseGraceMs) || leaseGraceMs < 1 || leaseGraceMs > 120_000 ||
      typeof ownerId !== 'string' || !ownerId.trim() || ownerId.length > 160) fail('MISSION_TASK_POLICY_INVALID');

  const startedAt = now();
  // Await async Mission observers so task transitions are persisted before execution advances.
  const emit = async event => {
    try { return await onEvent?.({ missionId: compiledPlan.missionId, projectId: compiledPlan.projectId, planDigest: compiledPlan.planDigest, ...event }); }
    catch (error) { if (event?.type === 'mission.task_handoff') throw error; /* Other evidence projections cannot replay a settled side effect. */ return null; }
  };
  const remaining = () => Math.max(0, maxRunMs - (now() - startedAt));
  let states = await store.getTaskStates({ missionId: compiledPlan.missionId, projectId: compiledPlan.projectId, planDigest: compiledPlan.planDigest });
  if (!isRecord(states)) fail('MISSION_TASK_STORE_STATE_INVALID');

  while (true) {
    if (signal?.aborted) return { status: 'cancelled', reason: 'OWNER_CANCELLED', taskStates: states };
    if (remaining() <= 0) return { status: 'blocked', reason: 'MISSION_RUN_BUDGET_EXHAUSTED', taskStates: states };

    const readiness = deriveTaskReadiness(compiledPlan, states);
    const unverified = readiness.find(item => item.status === 'needs_verification');
    if (unverified) return { status: 'needs_verification', reason: unverified.reason, taskStates: states, readiness };
    const terminalProblem = readiness.find(item => ['failed', 'cancelled', 'blocked', 'verification_failed', 'unknown'].includes(item.status));
    if (terminalProblem) return { status: terminalProblem.status === 'unknown' ? 'unknown' : 'blocked', reason: terminalProblem.reason || terminalProblem.status, taskStates: states, readiness };
    if (readiness.every(item => item.status === 'verified')) return { status: 'completed', taskStates: states, readiness };

    const activeCount = readiness.filter(item => item.status === 'running').length;
    const ready = selectReadyTasks(compiledPlan, states, activeCount);
    if (!ready.length) {
      if (readiness.some(item => item.status === 'running')) return { status: 'in_progress', reason: 'TASKS_OWNED_BY_ACTIVE_WORKER', taskStates: states, readiness };
      return { status: 'blocked', reason: 'MISSION_TASK_GRAPH_STALLED', taskStates: states, readiness };
    }

    await emit({ type: 'mission.tasks_ready', taskIds: ready });
    const outcomes = await Promise.all(ready.map(async taskId => {
      const task = compiledPlan.tasks.find(item => item.id === taskId);
      const dependencyResults = {};
      let dependencyInputBytes = 0;
      const requiredDependencyIds = [...new Set((task.context?.inputBindings ?? []).map(binding => binding.fromTaskId))];
      for (const dependencyId of requiredDependencyIds) {
        const dependency = states[dependencyId];
        if (dependency?.status !== 'completed' || dependency.verification?.status !== 'passed' ||
            !isRecord(dependency.result) || typeof dependency.resultDigest !== 'string' ||
            digest(canonicalJson(dependency.result)) !== dependency.resultDigest) {
          await emit({ type: 'mission.task_blocked', taskId, reason: 'DEPENDENCY_RESULT_NOT_VERIFIED_OR_INTEGRITY_INVALID' });
          return { taskId, claimed: false, status: 'blocked', reason: 'DEPENDENCY_RESULT_NOT_VERIFIED_OR_INTEGRITY_INVALID' };
        }
        const dependencyResult = boundedRecord(dependency.result, 'MISSION_DEPENDENCY_RESULT_INVALID');
        dependencyInputBytes += new TextEncoder().encode(canonicalJson(dependencyResult)).byteLength;
        if (dependencyInputBytes > MAX_DEPENDENCY_INPUT_BYTES) {
          await emit({ type: 'mission.task_blocked', taskId, reason: 'DEPENDENCY_INPUT_BUDGET_EXCEEDED' });
          return { taskId, claimed: false, status: 'blocked', reason: 'DEPENDENCY_INPUT_BUDGET_EXCEEDED' };
        }
        const sourceTask = compiledPlan.tasks.find(item => item.id === dependencyId);
        const verificationDigest = digest(canonicalJson(dependency.verification));
        const completedAt = dependency.completedAt ?? null;
        const sourceEvidenceDigest = digest(canonicalJson({
          schema: 'nyaninja/task-completion-evidence/v1',
          missionId: compiledPlan.missionId, projectId: compiledPlan.projectId,
          planDigest: compiledPlan.planDigest, taskId: dependencyId,
          worker: sourceTask?.worker ?? null, capability: sourceTask?.capability ?? null,
          resultDigest: dependency.resultDigest, verificationDigest, completedAt
        }));
        dependencyResults[dependencyId] = {
          result: dependencyResult,
          resultDigest: dependency.resultDigest,
          provenance: {
            schema: 'nyaninja/knowledge-handoff/v1',
            missionId: compiledPlan.missionId, projectId: compiledPlan.projectId,
            planDigest: compiledPlan.planDigest, taskId: dependencyId,
            worker: sourceTask?.worker ?? null, capability: sourceTask?.capability ?? null,
            resultDigest: dependency.resultDigest, verificationDigest, sourceEvidenceDigest,
            verificationStatus: 'passed', completedAt
          }
        };
      }
      const claimId = randomUUID();
      let authorization;
      try { authorization = await authorizeTask({ task: clone(task), dependencyResults: clone(dependencyResults), missionId: compiledPlan.missionId, projectId: compiledPlan.projectId, planDigest: compiledPlan.planDigest }); }
      catch { authorization = { allowed: false, reason: 'TASK_AUTHORIZATION_UNAVAILABLE' }; }
      const awaitingApproval = authorization?.reason === 'OWNER_APPROVAL_REQUIRED' ||
        (task.requiresApproval === true && authorization?.allowed === true && authorization?.approved !== true);
      if (!authorization?.allowed || (task.requiresApproval && authorization.approved !== true)) {
        const reason = awaitingApproval ? 'OWNER_APPROVAL_REQUIRED' : (authorization?.reason || 'TASK_POLICY_DENIED');
        await emit({ type: awaitingApproval ? 'mission.task_approval_required' : 'mission.task_authorization_blocked', taskId, reason, worker: task.worker ?? null, capability: task.capability });
        return { taskId, claimed: false, status: awaitingApproval ? 'awaiting_approval' : 'blocked', reason };
      }
      let executionBinding;
      try {
        executionBinding = resolveExecutionBinding
          ? await resolveExecutionBinding({ task: clone(task), missionId: compiledPlan.missionId, projectId: compiledPlan.projectId, planDigest: compiledPlan.planDigest })
          : DEFAULT_EXECUTION_BINDING;
      } catch {
        await emit({ type: 'mission.task_authorization_blocked', taskId, reason: 'MISSION_RECOVERY_EXECUTOR_BINDING_UNAVAILABLE' });
        return { taskId, claimed: false, status: 'blocked', reason: 'MISSION_RECOVERY_EXECUTOR_BINDING_UNAVAILABLE' };
      }
      const recoveryEnvelope = createMissionRecoveryEnvelope({ compiledPlan, task, executionBinding });
      const recoveryEnvelopeDigest = recoveryEnvelope.digest;
      const effectiveTaskTimeoutMs = Math.min(taskTimeoutMs, task.workerLimits?.maxExecutionMs ?? taskTimeoutMs);
      const taskStartedAtMs = now();
      const taskDeadlineMs = taskStartedAtMs + effectiveTaskTimeoutMs;
      const taskLeaseExpiresAtMs = taskDeadlineMs + leaseGraceMs;
      const claim = await store.claimTask({
        missionId: compiledPlan.missionId, projectId: compiledPlan.projectId,
        planDigest: compiledPlan.planDigest, taskId, claimId, ownerId, maxParallelism: compiledPlan.maxParallelism,
        ...(task.worker ? { workerId: task.worker.id, workerVersion: task.worker.version,
          maxWorkerParallelism: task.workerLimits?.maxParallelTasks ?? 1 } : {}),
        leaseExpiresAt: new Date(taskLeaseExpiresAtMs).toISOString(), recoveryEnvelope, now: taskStartedAtMs
      });
      if (!claim?.claimed) {
        await emit({ type: 'mission.task_claim_unavailable', taskId, reason: claim?.reason || 'CLAIM_UNAVAILABLE', worker: task.worker ?? null, capability: task.capability });
        return { taskId, claimed: false };
      }
      await emit({ type: 'mission.task_started', taskId, claimId, recoveryEnvelopeDigest, idempotencyKey: recoveryEnvelope.idempotencyKey, worker: task.worker ?? null, capability: task.capability });
      if (requiredDependencyIds.length) {
        const handoffProjection = await emit({
          type: 'mission.task_handoff', taskId, claimId, worker: task.worker ?? null, capability: task.capability,
          handoffs: requiredDependencyIds.map(dependencyId => ({ taskId: dependencyId, ...dependencyResults[dependencyId].provenance }))
        });
        for (const dependencyId of requiredDependencyIds) {
          const receiptHash = handoffProjection?.sourceReceiptHashes?.[dependencyId];
          if (typeof receiptHash === 'string' && /^[a-f0-9]{64}$/.test(receiptHash)) {
            dependencyResults[dependencyId].provenance.sourceReceiptHash = receiptHash;
          }
        }
      }
      const controller = new AbortController();
      let timer;
      const abortFromParent = () => controller.abort();
      if (signal?.aborted) controller.abort();
      else signal?.addEventListener('abort', abortFromParent, { once: true });
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => { controller.abort(); reject(new Error('MISSION_TASK_TIMEOUT')); }, Math.min(Math.max(0, taskDeadlineMs - now()), remaining()));
      });
      try {
        const execution = Promise.resolve().then(() => executeTask({
          task: clone(task), missionId: compiledPlan.missionId, projectId: compiledPlan.projectId,
          planDigest: compiledPlan.planDigest,
          taskId,
          claimId,
          dependencyResults,
          idempotencyKey: recoveryEnvelope.idempotencyKey,
          recoveryEnvelope: clone(recoveryEnvelope),
          signal: controller.signal
        }));
        const rawResult = await Promise.race([execution, timeout]);
        if (isRecord(rawResult) && rawResult.deferred === true) {
          if (typeof rawResult.runnerJobId !== 'string' || !/^[a-f0-9]{32}$/.test(rawResult.runnerJobId) ||
              typeof store.renewTaskLease !== 'function') fail('MISSION_TASK_DEFERRED_EXECUTION_INVALID');
          const deferredLeaseMs = Number.isSafeInteger(rawResult.leaseMs) ? rawResult.leaseMs : 5 * 60_000;
          if (deferredLeaseMs < 30_000 || deferredLeaseMs > 15 * 60_000) fail('MISSION_TASK_DEFERRED_LEASE_INVALID');
          const deferredLeaseExpiresAtMs = Math.min(taskLeaseExpiresAtMs, now() + deferredLeaseMs);
          if (deferredLeaseExpiresAtMs <= now()) fail('MISSION_TASK_DEFERRED_DEADLINE_EXCEEDED');
          await store.renewTaskLease({
            missionId: compiledPlan.missionId, projectId: compiledPlan.projectId,
            planDigest: compiledPlan.planDigest, taskId, claimId,
            leaseExpiresAt: new Date(deferredLeaseExpiresAtMs).toISOString(), now: now()
          });
          await emit({ type: 'mission.task_deferred', taskId, claimId, runnerJobId: rawResult.runnerJobId, recoveryEnvelopeDigest, idempotencyKey: recoveryEnvelope.idempotencyKey, worker: task.worker ?? null, capability: task.capability });
          return { taskId, claimed: true, deferred: true, runnerJobId: rawResult.runnerJobId, status: 'in_progress' };
        }
        const result = boundedRecord(rawResult, 'MISSION_TASK_RESULT_INVALID', task.workerLimits?.maxOutputBytes ?? MAX_RESULT_BYTES);
        const resultDigest = digest(canonicalJson(result));
        let verification;
        try {
          const rawVerification = await Promise.race([Promise.resolve().then(() => verifyTask({
            task: clone(task), result: clone(result), resultDigest,
            missionId: compiledPlan.missionId, projectId: compiledPlan.projectId,
            planDigest: compiledPlan.planDigest, recoveryEnvelope: clone(recoveryEnvelope), signal: controller.signal
          })), timeout]);
          if (!isRecord(rawVerification) || !['passed', 'failed', 'not_run'].includes(rawVerification.status)) {
            verification = { status: 'not_run', reason: 'VERIFIER_CONTRACT_INVALID' };
          } else if (rawVerification.resultDigest !== resultDigest) {
            verification = { status: 'not_run', reason: 'VERIFIER_RESULT_DIGEST_MISMATCH' };
          } else {
            verification = boundedRecord(rawVerification, 'MISSION_TASK_VERIFICATION_INVALID');
          }
        } catch (error) {
          verification = { status: 'not_run', reason: error?.message === 'MISSION_TASK_TIMEOUT' ? 'VERIFIER_TIMEOUT' : 'VERIFIER_UNAVAILABLE' };
        }
        await store.settleTask({
          missionId: compiledPlan.missionId, projectId: compiledPlan.projectId,
          planDigest: compiledPlan.planDigest, taskId, claimId,
          state: { status: 'completed', result, resultDigest, verification, recoveryEnvelope: clone(recoveryEnvelope), completedAt: new Date(now()).toISOString() }, now: now()
        });
        await emit({ type: 'mission.task_completed', taskId, verification: verification.status, resultDigest, recoveryEnvelopeDigest, idempotencyKey: recoveryEnvelope.idempotencyKey, worker: task.worker ?? null, capability: task.capability });
        return { taskId, claimed: true, status: 'completed', verification: verification.status };
      } catch (error) {
        // A definitive permit rejection happens before the bound tool is called:
        // record a terminal policy block, not an ambiguous external side effect.
        // Transport/storage failures remain unknown because consumption may have committed.
        const permitRejected = DEFINITIVE_OWNER_PERMIT_REJECTIONS.has(error?.message);
        const preExecutionRejected = DEFINITIVE_PRE_EXECUTION_FAILURES.has(error?.message);
        const definitiveRejection = permitRejected || preExecutionRejected;
        const reason = definitiveRejection ? error.message
          : error?.message === 'MISSION_TASK_TIMEOUT' ? 'TASK_TIMEOUT_OUTCOME_UNKNOWN' : 'TASK_EXECUTION_OUTCOME_UNKNOWN';
        try {
          await store.settleTask({
            missionId: compiledPlan.missionId, projectId: compiledPlan.projectId,
            planDigest: compiledPlan.planDigest, taskId, claimId,
            state: definitiveRejection
              ? { status: 'failed', reason, recoveryEnvelope: clone(recoveryEnvelope), observedAt: new Date(now()).toISOString() }
              : { status: 'unknown', reason, recoveryEnvelope: clone(recoveryEnvelope), observedError: String(error?.message || 'TASK_FAILED').slice(0, 240), observedAt: new Date(now()).toISOString() },
            now: now()
          });
        } catch {}
        await emit({ type: definitiveRejection ? 'mission.task_blocked' : 'mission.task_unknown', taskId, reason, recoveryEnvelopeDigest, idempotencyKey: recoveryEnvelope.idempotencyKey, worker: task.worker ?? null, capability: task.capability });
        return { taskId, claimed: true, status: definitiveRejection ? 'blocked' : 'unknown', reason };
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abortFromParent);
      }
    }));

    states = await store.getTaskStates({ missionId: compiledPlan.missionId, projectId: compiledPlan.projectId, planDigest: compiledPlan.planDigest });
    if (!outcomes.some(item => item.claimed)) {
      const approval = outcomes.find(item => item.status === 'awaiting_approval');
      if (approval) return { status: 'awaiting_approval', taskId: approval.taskId, reason: approval.reason, taskStates: states };
      const denied = outcomes.find(item => item.status === 'blocked');
      if (denied) return { status: 'blocked', taskId: denied.taskId, reason: denied.reason, taskStates: states };
      const currentReadiness = deriveTaskReadiness(compiledPlan, states);
      if (currentReadiness.some(item => item.status === 'running')) return { status: 'in_progress', reason: 'TASKS_OWNED_BY_ACTIVE_WORKER', taskStates: states, readiness: currentReadiness };
      return { status: 'blocked', reason: 'MISSION_TASK_CLAIM_CONTENTION', taskStates: states, readiness: currentReadiness };
    }
  }
}

/** Durable task leases in the existing per-project SQLite Durable Object. */
export function createDurableObjectMissionTaskStore({ storage, prefix = 'nyaninja:mission-tasks:' } = {}) {
  if (typeof storage?.transactionSync !== 'function' || typeof storage?.kv?.get !== 'function' ||
      typeof storage?.kv?.put !== 'function' || typeof storage?.kv?.list !== 'function') {
    fail('MISSION_TASK_DURABLE_STORAGE_INVALID');
  }
  if (typeof prefix !== 'string' || !prefix.trim() || prefix.length > 160) fail('MISSION_TASK_PREFIX_INVALID');
  const safePart = (value, max = 160) => {
    if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f]/.test(value)) fail('MISSION_TASK_IDENTITY_INVALID');
    return encodeURIComponent(value);
  };
  const identityPrefix = ({ projectId, missionId, planDigest }) => {
    if (!/^[a-f0-9]{64}$/.test(planDigest || '')) fail('MISSION_TASK_PLAN_DIGEST_INVALID');
    return prefix + safePart(projectId) + ':' + safePart(missionId) + ':' + planDigest + ':';
  };
  const rowKey = input => identityPrefix(input) + safePart(input.taskId, 64);
  const workerClaimsPrefix = input => 'nyaninja:mission-task-worker-claims:' + digest(prefix) + ':' +
    safePart(input.projectId) + ':' + safePart(input.workerId, 64) + ':' + safePart(input.workerVersion, 64) + ':';
  const workerClaimKey = input => workerClaimsPrefix(input) + safePart(input.missionId) + ':' +
    input.planDigest + ':' + safePart(input.taskId, 64);
  const workerClaimKeyForRow = row => row?.worker &&
    typeof row.projectId === 'string' && typeof row.missionId === 'string' &&
    typeof row.planDigest === 'string' && typeof row.taskId === 'string'
      ? workerClaimKey({
          projectId: row.projectId, missionId: row.missionId, planDigest: row.planDigest,
          taskId: row.taskId, workerId: row.worker.id, workerVersion: row.worker.version
        })
      : null;
  const expireWorkerIndex = (indexKey, index, now) => {
    if (typeof index?.taskKey === 'string') {
      const taskRow = storage.kv.get(index.taskKey);
      if (taskRow?.state?.status === 'running' && taskRow.claimId === index.claimId) {
        storage.kv.put(index.taskKey, { ...taskRow, state: {
          ...taskRow.state, status: 'unknown', reason: 'TASK_LEASE_EXPIRED_OUTCOME_UNKNOWN', observedAt: new Date(now).toISOString()
        } });
      }
    }
    storage.kv.delete(indexKey);
  };
  return Object.freeze({
    async getTaskStates(identity) {
      const rows = storage.kv.list({ prefix: identityPrefix(identity) });
      const states = {};
      for (const [, row] of rows) {
        if (row && typeof row.taskId === 'string' && isRecord(row.state)) states[row.taskId] = clone(row.state);
      }
      return states;
    },
    async claimTask(input) {
      const key = rowKey(input);
      if ((input.recoveryEnvelope !== undefined && !verifyMissionRecoveryEnvelope(input.recoveryEnvelope, { missionId: input.missionId, projectId: input.projectId, planDigest: input.planDigest, taskId: input.taskId })) ||
          typeof input.claimId !== 'string' || !input.claimId.trim() || input.claimId.length > 160 ||
          typeof input.ownerId !== 'string' || !input.ownerId.trim() || !Number.isInteger(input.maxParallelism) || input.maxParallelism < 1 || input.maxParallelism > 4 ||
          ((input.workerId === undefined) !== (input.workerVersion === undefined)) ||
          (input.workerId !== undefined && (typeof input.workerId !== 'string' || !/^[a-z][a-z0-9_-]{1,63}$/.test(input.workerId) || typeof input.workerVersion !== 'string' || !input.workerVersion.trim() || input.workerVersion.length > 64 || !Number.isInteger(input.maxWorkerParallelism) || input.maxWorkerParallelism < 1 || input.maxWorkerParallelism > 4)) ||
          !Number.isFinite(Date.parse(input.leaseExpiresAt)) ||
          !Number.isFinite(input.now)) fail('MISSION_TASK_CLAIM_INVALID');
      let result;
      storage.transactionSync(() => {
        const prior = storage.kv.get(key);
        const reconciledRetry = prior?.state?.status === 'pending' &&
          prior.state.reconciliation?.outcome === 'not_executed' &&
          (prior.state.recoveryAttempt ?? 0) < MAX_RECONCILED_RETRIES &&
          verifyMissionRecoveryEnvelope(prior.state.recoveryEnvelope, {
            missionId: input.missionId, projectId: input.projectId,
            planDigest: input.planDigest, taskId: input.taskId
          }) && input.recoveryEnvelope?.digest === prior.state.recoveryEnvelope.digest;
        if (prior !== undefined && !reconciledRetry) {
          if (prior.state?.status === 'running' && Date.parse(prior.state.leaseExpiresAt) <= input.now) {
            storage.kv.put(key, { ...prior, state: { ...prior.state, status: 'unknown', reason: 'TASK_LEASE_EXPIRED_OUTCOME_UNKNOWN', observedAt: new Date(input.now).toISOString() } });
            const priorWorkerKey = workerClaimKeyForRow(prior);
            if (priorWorkerKey) storage.kv.delete(priorWorkerKey);
            result = { claimed: false, reason: 'UNKNOWN' };
          } else result = { claimed: false, reason: String(prior.state?.status || 'EXISTS').toUpperCase() };
          return;
        }
        if (reconciledRetry && (prior.projectId !== input.projectId ||
            prior.missionId !== input.missionId || prior.planDigest !== input.planDigest ||
            (prior.worker?.id ?? null) !== (input.workerId ?? null) ||
            (prior.worker?.version ?? null) !== (input.workerVersion ?? null) ||
            prior.state.ownerId !== input.ownerId || prior.claimId === input.claimId)) {
          fail('MISSION_TASK_RECONCILIATION_IDENTITY_MISMATCH');
        }
        let active = 0;
        for (const [activeKey, row] of storage.kv.list({ prefix: identityPrefix(input) })) {
          if (activeKey === key || row?.state?.status !== 'running') continue;
          if (Date.parse(row.state.leaseExpiresAt) <= input.now) {
            storage.kv.put(activeKey, { ...row, state: { ...row.state, status: 'unknown', reason: 'TASK_LEASE_EXPIRED_OUTCOME_UNKNOWN', observedAt: new Date(input.now).toISOString() } });
            const expiredWorkerKey = workerClaimKeyForRow(row);
            if (expiredWorkerKey) storage.kv.delete(expiredWorkerKey);
          } else active += 1;
        }
        if (active >= input.maxParallelism) { result = { claimed: false, reason: 'PARALLELISM_LIMIT' }; return; }
        if (input.workerId) {
          let workerActive = 0;
          let workerLimit = input.maxWorkerParallelism;
          for (const [indexKey, index] of storage.kv.list({ prefix: workerClaimsPrefix(input) })) {
            const indexedTask = typeof index?.taskKey === 'string' ? storage.kv.get(index.taskKey) : null;
            if (index?.status !== 'running' || indexedTask?.state?.status !== 'running' || indexedTask.claimId !== index.claimId) {
              storage.kv.delete(indexKey);
              continue;
            }
            if (!Number.isFinite(Date.parse(index.leaseExpiresAt)) || Date.parse(index.leaseExpiresAt) <= input.now) {
              expireWorkerIndex(indexKey, index, input.now);
              continue;
            }
            workerActive += 1;
            if (Number.isInteger(index.maxWorkerParallelism)) workerLimit = Math.min(workerLimit, index.maxWorkerParallelism);
          }
          if (workerActive >= workerLimit) { result = { claimed: false, reason: 'BOT_PARALLELISM_LIMIT' }; return; }
        }
        const row = {
          ...(reconciledRetry ? prior : {}),
          projectId: input.projectId, missionId: input.missionId, planDigest: input.planDigest,
          taskId: input.taskId, claimId: input.claimId,
          ...(input.workerId ? { worker: { id: input.workerId, version: input.workerVersion, maxParallelTasks: input.maxWorkerParallelism } } : {}),
          state: {
            ...(reconciledRetry ? prior.state : {}),
            status: 'running', claimId: input.claimId, ownerId: input.ownerId,
            leaseExpiresAt: input.leaseExpiresAt,
            recoveryAttempt: (prior?.state?.recoveryAttempt ?? 0) + (reconciledRetry ? 1 : 0),
            ...(input.recoveryEnvelope ? { recoveryEnvelope: clone(input.recoveryEnvelope) } : {})
          }
        };
        storage.kv.put(key, row);
        if (input.workerId) storage.kv.put(workerClaimKey(input), {
          status: 'running', projectId: input.projectId, missionId: input.missionId,
          planDigest: input.planDigest, taskId: input.taskId, claimId: input.claimId,
          taskKey: key, maxWorkerParallelism: input.maxWorkerParallelism, leaseExpiresAt: input.leaseExpiresAt
        });
        result = { claimed: true };
      });
      return result;
    },
    async renewTaskLease(input) {
      const key = rowKey(input);
      if (typeof input.claimId !== 'string' || !Number.isFinite(input.now) ||
          !Number.isFinite(Date.parse(input.leaseExpiresAt)) || Date.parse(input.leaseExpiresAt) <= input.now) fail('MISSION_TASK_LEASE_RENEWAL_INVALID');
      let renewed = false;
      let leaseExpired = false;
      storage.transactionSync(() => {
        const current = storage.kv.get(key);
        if (!current || current.state?.status !== 'running' || current.claimId !== input.claimId) fail('MISSION_TASK_CLAIM_MISMATCH');
        if (Date.parse(current.state.leaseExpiresAt) <= input.now) {
          storage.kv.put(key, { ...current, state: { ...current.state, status: 'unknown', reason: 'TASK_LEASE_EXPIRED_OUTCOME_UNKNOWN', observedAt: new Date(input.now).toISOString() } });
          const workerKey = workerClaimKeyForRow(current);
          if (workerKey) storage.kv.delete(workerKey);
          leaseExpired = true;
          return;
        }
        storage.kv.put(key, { ...current, state: { ...current.state, leaseExpiresAt: input.leaseExpiresAt } });
        const workerKey = workerClaimKeyForRow(current);
        if (workerKey) {
          const index = storage.kv.get(workerKey);
          storage.kv.put(workerKey, {
            ...(index ?? {}), status: 'running', projectId: current.projectId, missionId: current.missionId,
            planDigest: current.planDigest, taskId: current.taskId, claimId: current.claimId,
            taskKey: key, maxWorkerParallelism: current.worker.maxParallelTasks ?? 1,
            leaseExpiresAt: input.leaseExpiresAt
          });
        }
        renewed = true;
      });
      if (leaseExpired) fail('MISSION_TASK_LEASE_EXPIRED');
      return { renewed };
    },
    async settleTask(input) {
      const key = rowKey(input);
      if (!isRecord(input.state) || !['completed', 'failed', 'unknown'].includes(input.state.status) ||
          typeof input.claimId !== 'string' || !Number.isFinite(input.now)) fail('MISSION_TASK_SETTLEMENT_INVALID');
      let settled = false;
      let leaseExpired = false;
      storage.transactionSync(() => {
        const current = storage.kv.get(key);
        if (!current || current.state?.status !== 'running' || current.claimId !== input.claimId) fail('MISSION_TASK_CLAIM_MISMATCH');
        if (Date.parse(current.state.leaseExpiresAt) <= input.now) {
          storage.kv.put(key, { ...current, state: { ...current.state, status: 'unknown', reason: 'TASK_LEASE_EXPIRED_OUTCOME_UNKNOWN', observedAt: new Date(input.now).toISOString() } });
          const workerKey = workerClaimKeyForRow(current);
          if (workerKey) storage.kv.delete(workerKey);
          leaseExpired = true;
          return;
        }
        storage.kv.put(key, { ...current, state: { ...current.state, ...clone(input.state), ...(current.state.recoveryEnvelope ? { recoveryEnvelope: current.state.recoveryEnvelope } : {}) } });
        const workerKey = workerClaimKeyForRow(current);
        if (workerKey) storage.kv.delete(workerKey);
        settled = true;
      });
      if (leaseExpired) fail('MISSION_TASK_LEASE_EXPIRED');
      return { settled };
    },
    /** Atomically resolve an UNKNOWN task only against its exact immutable recovery identity. */
    async reconcileTask(input) {
      const key = rowKey(input);
      if (!Number.isFinite(input.now) || typeof input.recoveryEnvelopeDigest !== 'string' ||
          !/^[a-f0-9]{64}$/.test(input.recoveryEnvelopeDigest)) fail('MISSION_TASK_RECONCILIATION_INPUT_INVALID');
      let outcome = null;
      storage.transactionSync(() => {
        const current = storage.kv.get(key);
        const envelope = current?.state?.recoveryEnvelope;
        if (!current ||
            !verifyMissionRecoveryEnvelope(envelope, {
              missionId: input.missionId, projectId: input.projectId,
              planDigest: input.planDigest, taskId: input.taskId
            }) || envelope.digest !== input.recoveryEnvelopeDigest) {
          fail('MISSION_TASK_RECONCILIATION_IDENTITY_MISMATCH');
        }
        const proof = validateTaskReconciliation(input, envelope);
        if (current.state.reconciliation?.evidenceDigest === proof.evidenceDigest) {
          outcome = { reconciled: false, reason: 'ALREADY_RECONCILED', status: current.state.status };
          return;
        }
        if (current.state?.status !== 'unknown') fail('MISSION_TASK_RECONCILIATION_STATE_INVALID');
        const base = { ...current.state, reconciliation: proof, reconciledAt: new Date(input.now).toISOString() };
        if (proof.outcome === 'completed') {
          storage.kv.put(key, {
            ...current,
            state: {
              ...base, status: 'completed', result: boundedRecord(input.result, 'MISSION_TASK_RECONCILIATION_RESULT_INVALID'),
              resultDigest: input.resultDigest, verification: boundedRecord(input.verification, 'MISSION_TASK_RECONCILIATION_VERIFICATION_INVALID'),
              completedAt: new Date(input.now).toISOString(), reason: null
            }
          });
        } else if (proof.outcome === 'not_executed') {
          const retryLimitReached = (current.state.recoveryAttempt ?? 0) >= MAX_RECONCILED_RETRIES;
          storage.kv.put(key, { ...current, state: {
            ...base, status: retryLimitReached ? 'failed' : 'pending',
            reason: retryLimitReached ? 'RECONCILED_RETRY_LIMIT_EXHAUSTED' : 'RECONCILED_SIDE_EFFECT_ABSENT'
          } });
        } else {
          storage.kv.put(key, { ...current, state: { ...base, status: 'unknown', reason: 'RECONCILIATION_INCONCLUSIVE' } });
        }
        const workerKey = workerClaimKeyForRow(current);
        if (workerKey) storage.kv.delete(workerKey);
        outcome = { reconciled: true, status: proof.outcome === 'not_executed'
          ? ((current.state.recoveryAttempt ?? 0) >= MAX_RECONCILED_RETRIES ? 'failed' : 'pending')
          : proof.outcome };
      });
      return outcome;
    },
    /**
     * Alarm-driven lease reconciliation. Expired claims become UNKNOWN, never queued
     * for replay: the task may have committed an external side effect before its worker died.
     * A durable cursor bounds each pass while ensuring large project histories are fully scanned.
     */
    async reconcileExpiredLeases({ now = Date.now(), limit = 1000 } = {}) {
      if (!Number.isFinite(now) || !Number.isInteger(limit) || limit < 1 || limit > 5000) {
        fail('MISSION_TASK_RECONCILIATION_INPUT_INVALID');
      }
      const cursorKey = 'nyaninja:mission-task-reconcile:' + digest(prefix);
      const cursor = storage.kv.get(cursorKey) ?? null;
      const rows = [...storage.kv.list({ prefix, ...(cursor ? { startAfter: cursor } : {}), limit })]
        .filter(([key]) => key !== cursorKey);
      let expired = 0;
      let nextLeaseExpiresAt = null;
      storage.transactionSync(() => {
        for (const [key, row] of rows) {
          if (row?.state?.status !== 'running') continue;
          const expiresAt = Date.parse(row.state.leaseExpiresAt);
          if (!Number.isFinite(expiresAt) || expiresAt <= now) {
            storage.kv.put(key, { ...row, state: {
              ...row.state, status: 'unknown', reason: 'TASK_LEASE_EXPIRED_OUTCOME_UNKNOWN',
              observedAt: new Date(now).toISOString()
            } });
            const workerKey = workerClaimKeyForRow(row);
            if (workerKey) storage.kv.delete(workerKey);
            expired++;
          } else if (nextLeaseExpiresAt === null || expiresAt < Date.parse(nextLeaseExpiresAt)) {
            nextLeaseExpiresAt = new Date(expiresAt).toISOString();
          }
        }
        if (rows.length >= limit) storage.kv.put(cursorKey, rows.at(-1)[0]);
        else storage.kv.delete(cursorKey);
      });
      return { expired, pendingScan: rows.length >= limit, nextLeaseExpiresAt };
    },
    /** Owner erasure: every task row of one Mission, for every plan it ever committed. */
    async eraseMission({ projectId, missionId } = {}) {
      const missionPrefix = prefix + safePart(projectId) + ':' + safePart(missionId) + ':';
      let erased = 0;
      const workerProjectPrefix = 'nyaninja:mission-task-worker-claims:' + digest(prefix) + ':' + safePart(projectId) + ':';
      storage.transactionSync(() => {
        for (const [taskRowKey] of Array.from(storage.kv.list({ prefix: missionPrefix }))) { storage.kv.delete(taskRowKey); erased += 1; }
        for (const [indexKey, index] of Array.from(storage.kv.list({ prefix: workerProjectPrefix }))) {
          if (index?.missionId === missionId) storage.kv.delete(indexKey);
        }
      });
      return { erased };
    }
  });
}

/** Remote adapter to the same project's existing RepairCoordinator Durable Object. */
export function createRemoteDurableObjectMissionTaskStore({ coordinator } = {}) {
  for (const method of ['getMissionTaskStates', 'claimMissionTask', 'settleMissionTask', 'reconcileMissionTask', 'renewMissionTaskLease']) {
    if (typeof coordinator?.[method] !== 'function') fail('MISSION_TASK_COORDINATOR_INVALID');
  }
  return Object.freeze({
    async getTaskStates(input) { return coordinator.getMissionTaskStates(input); },
    async claimTask(input) { return coordinator.claimMissionTask(input); },
    async settleTask(input) { return coordinator.settleMissionTask(input); },
    async reconcileTask(input) { return coordinator.reconcileMissionTask(input); },
    async renewTaskLease(input) { return coordinator.renewMissionTaskLease(input); }
  });
}

/** In-memory contract adapter for deterministic tests and local simulations only. */
export function createMemoryMissionTaskStore() {
  const rows = new Map();
  const keyOf = ({ projectId, missionId, planDigest, taskId }) => [projectId, missionId, planDigest, taskId].join(':');
  return Object.freeze({
    async getTaskStates(identity) {
      const prefix = [identity.projectId, identity.missionId, identity.planDigest].join(':') + ':';
      const result = {};
      for (const [key, row] of rows) if (key.startsWith(prefix)) result[row.taskId] = clone(row.state);
      return result;
    },
    async claimTask(input) {
      const key = keyOf(input);
      if (input.recoveryEnvelope !== undefined && !verifyMissionRecoveryEnvelope(input.recoveryEnvelope, { missionId: input.missionId, projectId: input.projectId, planDigest: input.planDigest, taskId: input.taskId })) fail('MISSION_TASK_RECOVERY_ENVELOPE_INVALID');
      const prior = rows.get(key);
      const reconciledRetry = prior?.state?.status === 'pending' &&
        prior.state.reconciliation?.outcome === 'not_executed' &&
        (prior.state.recoveryAttempt ?? 0) < MAX_RECONCILED_RETRIES &&
        verifyMissionRecoveryEnvelope(prior.state.recoveryEnvelope, {
          missionId: input.missionId, projectId: input.projectId,
          planDigest: input.planDigest, taskId: input.taskId
        }) && input.recoveryEnvelope?.digest === prior.state.recoveryEnvelope.digest;
      if (prior && !reconciledRetry) {
        if (prior.state.status === 'running' && Date.parse(prior.state.leaseExpiresAt) <= input.now) {
          prior.state = { ...prior.state, status: 'unknown', reason: 'TASK_LEASE_EXPIRED_OUTCOME_UNKNOWN' };
        }
        return { claimed: false, reason: prior.state.status.toUpperCase() };
      }
      if (reconciledRetry && ((prior.worker?.id ?? null) !== (input.workerId ?? null) ||
          (prior.worker?.version ?? null) !== (input.workerVersion ?? null) ||
          prior.state.ownerId !== input.ownerId || prior.claimId === input.claimId)) fail('MISSION_TASK_RECONCILIATION_IDENTITY_MISMATCH');
      const missionPrefix = [input.projectId, input.missionId, input.planDigest].join(':') + ':';
      const projectPrefix = input.projectId + ':';
      let active = 0;
      let workerActive = 0;
      let workerLimit = input.maxWorkerParallelism ?? 1;
      for (const [existingKey, row] of rows) {
        if (!existingKey.startsWith(projectPrefix) || row.state.status !== 'running') continue;
        if (Date.parse(row.state.leaseExpiresAt) <= input.now) row.state = { ...row.state, status: 'unknown', reason: 'TASK_LEASE_EXPIRED_OUTCOME_UNKNOWN' };
        else {
          if (existingKey.startsWith(missionPrefix)) active += 1;
          if (input.workerId && row.worker?.id === input.workerId && row.worker?.version === input.workerVersion) {
            workerActive += 1;
            workerLimit = Math.min(workerLimit, row.worker.maxParallelTasks ?? 1);
          }
        }
      }
      if (active >= input.maxParallelism) return { claimed: false, reason: 'PARALLELISM_LIMIT' };
      if (input.workerId && workerActive >= workerLimit) return { claimed: false, reason: 'BOT_PARALLELISM_LIMIT' };
      rows.set(key, {
        ...(reconciledRetry ? prior : {}),
        projectId: input.projectId, missionId: input.missionId, planDigest: input.planDigest,
        taskId: input.taskId, claimId: input.claimId,
        ...(input.workerId ? { worker: { id: input.workerId, version: input.workerVersion, maxParallelTasks: input.maxWorkerParallelism } } : {}),
        state: {
          ...(reconciledRetry ? prior.state : {}),
          status: 'running', claimId: input.claimId, ownerId: input.ownerId, leaseExpiresAt: input.leaseExpiresAt,
          recoveryAttempt: (prior?.state?.recoveryAttempt ?? 0) + (reconciledRetry ? 1 : 0),
          ...(input.recoveryEnvelope ? { recoveryEnvelope: clone(input.recoveryEnvelope) } : {})
        }
      });
      return { claimed: true };
    },
    async renewTaskLease(input) {
      const row = rows.get(keyOf(input));
      if (!row || row.state.status !== 'running' || row.claimId !== input.claimId) fail('MISSION_TASK_CLAIM_MISMATCH');
      if (Date.parse(row.state.leaseExpiresAt) <= input.now) {
        row.state = { ...row.state, status: 'unknown', reason: 'TASK_LEASE_EXPIRED_OUTCOME_UNKNOWN' };
        fail('MISSION_TASK_LEASE_EXPIRED');
      }
      row.state.leaseExpiresAt = input.leaseExpiresAt;
      return { renewed: true };
    },
    async reconcileTask(input) {
      const row = rows.get(keyOf(input));
      if (!Number.isFinite(input.now) || !row ||
          !verifyMissionRecoveryEnvelope(row.state.recoveryEnvelope, {
            missionId: input.missionId, projectId: input.projectId,
            planDigest: input.planDigest, taskId: input.taskId
          }) || row.state.recoveryEnvelope.digest !== input.recoveryEnvelopeDigest) {
        fail('MISSION_TASK_RECONCILIATION_IDENTITY_MISMATCH');
      }
      const proof = validateTaskReconciliation(input, row.state.recoveryEnvelope);
      if (row.state.reconciliation?.evidenceDigest === proof.evidenceDigest) {
        return { reconciled: false, reason: 'ALREADY_RECONCILED', status: row.state.status };
      }
      if (row.state.status !== 'unknown') fail('MISSION_TASK_RECONCILIATION_STATE_INVALID');
      const base = { ...row.state, reconciliation: proof, reconciledAt: new Date(input.now).toISOString() };
      if (proof.outcome === 'completed') {
        row.state = {
          ...base, status: 'completed', result: boundedRecord(input.result, 'MISSION_TASK_RECONCILIATION_RESULT_INVALID'),
          resultDigest: input.resultDigest, verification: boundedRecord(input.verification, 'MISSION_TASK_RECONCILIATION_VERIFICATION_INVALID'),
          completedAt: new Date(input.now).toISOString(), reason: null
        };
      } else if (proof.outcome === 'not_executed') {
        const retryLimitReached = (row.state.recoveryAttempt ?? 0) >= MAX_RECONCILED_RETRIES;
        row.state = { ...base, status: retryLimitReached ? 'failed' : 'pending',
          reason: retryLimitReached ? 'RECONCILED_RETRY_LIMIT_EXHAUSTED' : 'RECONCILED_SIDE_EFFECT_ABSENT' };
      } else {
        row.state = { ...base, status: 'unknown', reason: 'RECONCILIATION_INCONCLUSIVE' };
      }
      return { reconciled: true, status: row.state.status };
    },
    async settleTask(input) {
      const row = rows.get(keyOf(input));
      if (!row || row.state.status !== 'running' || row.claimId !== input.claimId) fail('MISSION_TASK_CLAIM_MISMATCH');
      if (Date.parse(row.state.leaseExpiresAt) <= input.now) {
        row.state = { ...row.state, status: 'unknown', reason: 'TASK_LEASE_EXPIRED_OUTCOME_UNKNOWN' };
        fail('MISSION_TASK_LEASE_EXPIRED');
      }
      row.state = { ...row.state, ...clone(input.state), ...(row.state.recoveryEnvelope ? { recoveryEnvelope: row.state.recoveryEnvelope } : {}) };
      row.claimId = input.claimId;
      return { settled: true };
    }
  });
}