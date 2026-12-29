import { createHash, randomUUID } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { deriveTaskReadiness, selectReadyTasks, verifyCompiledMissionPlan } from './mission-task-graph.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const clone = value => structuredClone(value);
const fail = code => { throw new Error(code); };
const MAX_RESULT_BYTES = 64 * 1024;
const MAX_DEPENDENCY_INPUT_BYTES = 64 * 1024;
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
  'MISSION_TASK_WORKSPACE_INTEGRATION_ADAPTERS_REQUIRED',
  // Deterministic Laboratory/product-source rejections with no ambiguous mutation.
  'PRODUCT_SOURCE_CHECKOUT_DIRTY',
  'PRODUCT_SOURCE_CHECKOUT_TIMEOUT',
  'PRODUCT_SOURCE_CHECKOUT_FAILED',
  'PRODUCT_SOURCE_IDENTITY_UNKNOWN',
  'PRODUCT_SOURCE_LEASE_UNREADABLE',
  'PRODUCT_SOURCE_RESUME_COMMIT_MISMATCH',
  'PRODUCT_SOURCE_MISSION_ID_REQUIRED',
  'PRODUCT_SOURCE_PROJECT_ID_REQUIRED',
  'LABORATORY_COMMIT_REQUIRED',
  'LABORATORY_COMMITTED_TASK_IDENTITY_REQUIRED',
  'LABORATORY_MISSION_IDENTITY_MISMATCH',
  'LABORATORY_COMMIT_UNCONFIRMED',
  'LABORATORY_CHECKOUT_IDENTITY_MISMATCH',
  'LABORATORY_CHECKOUT_MISSING',
  'LABORATORY_CONSTRUCT_INPUT_INVALID',
  'LABORATORY_WRITE_SCOPE_DENIED',
  'PROTECTED_PATH',
  'OUTSIDE_ALLOWED_WRITE_PATHS',
  'WRITE_SCOPE_EMPTY',
  'MISSION_TOOL_ARGUMENTS_INVALID',
  'TOOL_ARGUMENTS_INVALID'
]);
const OBSERVED_ERROR_CODE = /^[A-Z0-9_:-]{1,120}$/;

/** Keep unknown-task diagnostics fail-closed: codes pass through, other text becomes a digest. */
export function sanitizeObservedTaskError(error) {
  const raw = String(error?.message || error || 'TASK_FAILED');
  if (OBSERVED_ERROR_CODE.test(raw) || /^NON_CODE_ERROR:[a-f0-9]{12}$/.test(raw)) return raw;
  return 'NON_CODE_ERROR:' + digest(raw).slice(0, 12);
}

function boundedRecord(value, code) {
  if (!isRecord(value) || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) fail(code);
  let encoded;
  try { encoded = canonicalJson(value); } catch { fail(code); }
  if (new TextEncoder().encode(encoded).byteLength > MAX_RESULT_BYTES) fail('MISSION_TASK_RESULT_TOO_LARGE');
  return JSON.parse(encoded);
}

function verificationRetryDelayMs(state) {
  const retries = state?.verificationRetries ?? 0;
  const awaitingMissionVerification = state?.verification?.reason === 'RUNNER_SETTLEMENT_AWAITING_MISSION_VERIFICATION';
  return awaitingMissionVerification && retries === 0 && !state?.lastRecheckAt ? 0 : 30000 * 2 ** retries;
}

function retryable(state, at) {
  const retries = state?.verificationRetries ?? 0;
  const previous = Date.parse(state?.lastRecheckAt ?? state?.completedAt);
  const awaitingMissionVerification = state?.verification?.reason === 'RUNNER_SETTLEMENT_AWAITING_MISSION_VERIFICATION';
  const transient = ['VERIFIER_TIMEOUT', 'VERIFIER_UNAVAILABLE'].includes(state?.verification?.reason);
  const delayMs = verificationRetryDelayMs(state);
  if (!Number.isInteger(retries) || retries < 0 || !Number.isFinite(previous) ||
      !Number.isFinite(at) || at - previous < delayMs) return false;
  return state?.status === 'completed' && state.verification?.status === 'not_run' &&
    (transient || awaitingMissionVerification) &&
    (state.verificationRetries ?? 0) < 3 && typeof state.claimId === 'string' &&
    isRecord(state.result) && digest(canonicalJson(state.result)) === state.resultDigest &&
    (state.verification.resultDigest === undefined || state.verification.resultDigest === state.resultDigest);
}

function applyRecheck(row, input) {
  const state = row?.state;
  if (!retryable(state, input.now) || row.claimId !== input.claimId || state.claimId !== input.claimId ||
      state.resultDigest !== input.resultDigest || (state.verificationRetries ?? 0) !== input.expectedRetries)
    fail('MISSION_VERIFICATION_STATE_CHANGED');
  const verification = boundedRecord(input.verification, 'MISSION_TASK_VERIFICATION_INVALID');
  if (!['passed', 'failed', 'not_run'].includes(verification.status) || verification.resultDigest !== state.resultDigest)
    fail('MISSION_VERIFICATION_BINDING_INVALID');
  return { ...row, state: { ...state, verification, lastRecheckAt: new Date(input.now).toISOString(), verificationRetries: input.expectedRetries + 1 } };
}

const MAX_TASK_REOPENS = 2;

/**
 * Why an interrupted task may be dispatched again. A task cancelled before
 * dispatch never ran. An unknown task may run again only when the trusted
 * dispatcher proves its bound executor is a plain read. Unknown writes stay unknown.
 */
export function safeTaskReopenReason(task, state, isReobservableTask = null) {
  if (!isRecord(task) || !isRecord(state)) return null;
  if (state.status === 'cancelled' && state.reason === 'OWNER_CANCELLED_BEFORE_TASK_DISPATCH') {
    return 'cancelled_before_dispatch';
  }
  if (state.status === 'unknown' && task.risk === 'read' && !task.worker && task.requiresApproval !== true &&
      state.reason !== 'MISSION_RUN_FENCE_REJECTED' &&
      typeof isReobservableTask === 'function' && isReobservableTask(task) === true) {
    return 'unknown_read_reconcile';
  }
  return null;
}

function reopenedRow(row, input) {
  const state = row?.state;
  const reopens = Number.isSafeInteger(row?.reopens) ? row.reopens : 0;
  const allowed = (input.reason === 'cancelled_before_dispatch' && state?.status === 'cancelled' &&
      state.reason === 'OWNER_CANCELLED_BEFORE_TASK_DISPATCH') ||
    (input.reason === 'unknown_read_reconcile' && state?.status === 'unknown' &&
      state.reason !== 'MISSION_RUN_FENCE_REJECTED');
  if (!allowed || reopens >= MAX_TASK_REOPENS) return null;
  const priorClaimId = row.claimId ?? state.claimId ?? null;
  if ((input.expectedClaimId ?? null) !== priorClaimId) return null;
  return {
    taskId: input.taskId, claimId: null, reopens: reopens + 1,
    state: { status: 'pending', reopenedFrom: state.status, reopenReason: input.reason, priorClaimId }
  };
}

/** Reopen safely repeatable interrupted tasks of one committed plan. */
export async function reopenSafeMissionTasks({
  compiledPlan, store, isReobservableTask = null, missionFence = null, now = () => Date.now(), onReopened = null
} = {}) {
  if (typeof store?.reopenTask !== 'function' || !verifyCompiledMissionPlan(compiledPlan)) return [];
  const identity = { missionId: compiledPlan.missionId, projectId: compiledPlan.projectId, planDigest: compiledPlan.planDigest };
  const states = await store.getTaskStates(identity);
  if (!isRecord(states)) fail('MISSION_TASK_STORE_STATE_INVALID');
  const reopened = [];
  for (const task of compiledPlan.tasks) {
    const state = states[task.id];
    const reason = safeTaskReopenReason(task, state, isReobservableTask);
    if (!reason) continue;
    const result = await store.reopenTask({
      ...identity, taskId: task.id, reason, expectedClaimId: state.claimId ?? null, now: now(),
      ...(missionFence ? { missionFence } : {})
    });
    if (result?.reopened !== true) continue;
    const event = { type: 'mission.task_reopened', taskId: task.id, reason, claimId: state.claimId ?? null };
    reopened.push(event);
    await onReopened?.(event);
  }
  return reopened;
}

function validateStore(store) {
  for (const method of ['getTaskStates', 'claimTask', 'settleTask']) {
    if (typeof store?.[method] !== 'function') fail('MISSION_TASK_STORE_INVALID');
  }
}

function collectVerifiedDependencyResults(task, states) {
  const dependencyResults = {};
  let dependencyInputBytes = 0;
  const requiredDependencyIds = [...new Set((task.context?.inputBindings ?? []).map(binding => binding.fromTaskId))];
  for (const dependencyId of requiredDependencyIds) {
    const dependency = states[dependencyId];
    if (dependency?.status !== 'completed' || dependency.verification?.status !== 'passed' ||
        !isRecord(dependency.result) || typeof dependency.resultDigest !== 'string' ||
        digest(canonicalJson(dependency.result)) !== dependency.resultDigest) {
      return { ok: false, reason: 'DEPENDENCY_RESULT_NOT_VERIFIED_OR_INTEGRITY_INVALID' };
    }
    const dependencyResult = boundedRecord(dependency.result, 'MISSION_DEPENDENCY_RESULT_INVALID');
    dependencyInputBytes += new TextEncoder().encode(canonicalJson(dependencyResult)).byteLength;
    if (dependencyInputBytes > MAX_DEPENDENCY_INPUT_BYTES) {
      return { ok: false, reason: 'DEPENDENCY_INPUT_BUDGET_EXCEEDED' };
    }
    dependencyResults[dependencyId] = { result: dependencyResult, resultDigest: dependency.resultDigest };
  }
  return { ok: true, dependencyResults };
}

/**
 * Execute a compiled mission DAG through an atomic task-store adapter.
 * A task becomes a dependency only after its result is independently verified.
 * Ambiguous executor outcomes are persisted as unknown and are never replayed.
 */
export async function runMissionTaskGraph({
  compiledPlan, store, executeTask, verifyTask, signal = null, onEvent = null,
  authorizeTask, getConcurrencyBudget = null, now = () => Date.now(), maxRunMs = 15 * 60_000, taskTimeoutMs = 3 * 60_000,
  leaseGraceMs = 15_000, ownerId = 'operator', missionFence = null, assertMissionRunFence = null,
  isReobservableTask = null
} = {}) {
  if (!verifyCompiledMissionPlan(compiledPlan)) fail('MISSION_COMPILED_PLAN_INVALID');
  validateStore(store);
  if (typeof executeTask !== 'function' || typeof verifyTask !== 'function' || typeof authorizeTask !== 'function') fail('MISSION_TASK_ADAPTERS_REQUIRED');
  if (!Number.isSafeInteger(maxRunMs) || maxRunMs < 1 || maxRunMs > 60 * 60_000 ||
      !Number.isSafeInteger(taskTimeoutMs) || taskTimeoutMs < 1 || taskTimeoutMs > 15 * 60_000 ||
      !Number.isSafeInteger(leaseGraceMs) || leaseGraceMs < 1 || leaseGraceMs > 120_000 ||
      typeof ownerId !== 'string' || !ownerId.trim() || ownerId.length > 160) fail('MISSION_TASK_POLICY_INVALID');

  const startedAt = now();
  // Await async Mission observers so task transitions are persisted before execution advances.
  const emit = async event => {
    try { await onEvent?.({ missionId: compiledPlan.missionId, projectId: compiledPlan.projectId, planDigest: compiledPlan.planDigest, ...event }); }
    catch { /* Observability failure must never replay or invalidate a settled side effect. */ }
  };
  const remaining = () => Math.max(0, maxRunMs - (now() - startedAt));
  const identity = { missionId: compiledPlan.missionId, projectId: compiledPlan.projectId, planDigest: compiledPlan.planDigest };
  let states = await store.getTaskStates(identity);
  if (!isRecord(states)) fail('MISSION_TASK_STORE_STATE_INVALID');
  if (typeof isReobservableTask === 'function' && !signal?.aborted &&
      compiledPlan.tasks.some(task => safeTaskReopenReason(task, states[task.id], isReobservableTask))) {
    await assertMissionRunFence?.();
    await reopenSafeMissionTasks({ compiledPlan, store, isReobservableTask, missionFence, now, onReopened: emit });
    states = await store.getTaskStates(identity);
    if (!isRecord(states)) fail('MISSION_TASK_STORE_STATE_INVALID');
  }
  // In-flight claims count against the same plan ceiling even before their async
  // authorization/claim writes become visible in the durable store.
  const inFlight = new Map();
  const drainInFlight = async () => {
    if (inFlight.size) await Promise.allSettled([...inFlight.values()]);
    states = await store.getTaskStates(identity);
  };

  // Only retry work inherited from a previous invocation. Never replay the executor.
  const inherited = new Set(Object.keys(states).filter(id => retryable(states[id], startedAt)));
  while (true) {
    if (signal?.aborted || remaining() <= 0) {
      await drainInFlight();
      return signal?.aborted
        ? { status: 'cancelled', reason: 'OWNER_CANCELLED', taskStates: states }
        : { status: 'blocked', reason: 'MISSION_RUN_BUDGET_EXHAUSTED', taskStates: states };
    }

    const readiness = deriveTaskReadiness(compiledPlan, states);
    const unverified = readiness.find(item => item.status === 'needs_verification');
    if (unverified && inherited.delete(unverified.taskId) && typeof store.recheckTask === 'function' &&
        retryable(states[unverified.taskId], now()) && !readiness.some(row =>
          ['unknown', 'failed', 'cancelled', 'verification_failed', 'running'].includes(row.status))) {
      const taskId = unverified.taskId;
      const { result, resultDigest, claimId, verificationRetries = 0 } = states[taskId];
      const identity = { missionId: compiledPlan.missionId, projectId: compiledPlan.projectId, planDigest: compiledPlan.planDigest };
      await assertMissionRunFence?.();
      if (remaining() <= 0 || signal?.aborted) continue;
      const controller = new AbortController();
      const abort = () => controller.abort();
      signal?.addEventListener('abort', abort, { once: true });
      const timer = setTimeout(abort, Math.min(taskTimeoutMs, remaining()));
      let verification;
      try {
        const stopped = new Promise((_, reject) => {
          const stop = () => reject(new Error('TIMEOUT'));
          if (controller.signal.aborted) stop();
          else controller.signal.addEventListener('abort', stop, { once: true });
        });
        if (signal?.aborted) controller.abort();
        const raw = await Promise.race([Promise.resolve().then(() => {
          if (controller.signal.aborted) throw new Error('TIMEOUT');
          const task = compiledPlan.tasks.find(t => t.id === taskId);
          const collected = collectVerifiedDependencyResults(task, states);
          return verifyTask({ ...identity, task: clone(task),
            dependencyResults: clone(collected.ok ? collected.dependencyResults : {}),
            result: clone(result), resultDigest, claimId, signal: controller.signal });
        }), stopped]);
        verification = raw?.resultDigest === resultDigest && ['passed', 'failed', 'not_run'].includes(raw.status)
          ? boundedRecord(raw, 'MISSION_TASK_VERIFICATION_INVALID')
          : { status: 'not_run', reason: 'VERIFIER_CONTRACT_INVALID', resultDigest };
      } catch {
        verification = { status: 'not_run', reason: controller.signal.aborted ? 'VERIFIER_TIMEOUT' : 'VERIFIER_UNAVAILABLE', resultDigest };
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
      }
      await assertMissionRunFence?.();
      if (signal?.aborted || remaining() <= 0) continue;
      await store.recheckTask({ ...identity, taskId, claimId, resultDigest, expectedRetries: verificationRetries, now: now(),
        verification, ...(missionFence ? { missionFence } : {}) });
      await emit({ type: 'mission.task_reverified', taskId, resultDigest, verification: verification.status });
      states = await store.getTaskStates(identity);
      continue;
    }
    if (unverified) {
      // Do not return an unfinished graph while our own parallel tasks are still
      // settling; the next completed result may also become ready to verify.
      if (inFlight.size) { await Promise.race(inFlight.values()); states = await store.getTaskStates(identity); continue; }
      const state = states[unverified.taskId];
      const next = Date.parse(state.lastRecheckAt ?? state.completedAt) + verificationRetryDelayMs(state);
      const canRecheck = typeof store.recheckTask === 'function' && retryable(state, next);
      return { status: 'needs_verification', reason: unverified.reason, taskStates: states, readiness,
        ...(canRecheck ? { verificationTaskId: unverified.taskId, recheckEligibleAt: next } : {}) };
    }
    const terminalProblem = readiness.find(item => ['failed', 'cancelled', 'blocked', 'verification_failed', 'unknown'].includes(item.status));
    if (terminalProblem && inFlight.size) { await drainInFlight(); continue; }
    if (terminalProblem) return { status: terminalProblem.status === 'unknown' ? 'unknown' : 'blocked', reason: terminalProblem.reason || terminalProblem.status, taskStates: states, readiness };
    if (readiness.every(item => item.status === 'verified')) return { status: 'completed', taskStates: states, readiness };

    // A scheduled task may still be awaiting authorization or claim persistence.
    // Treat it as running for scheduling only: never present this optimistic row
    // to the verifier or use it as dependency evidence.
    const dispatchStates = { ...states };
    for (const id of inFlight.keys()) {
      if (!dispatchStates[id] || dispatchStates[id].status === 'pending') dispatchStates[id] = { status: 'running' };
    }
    const activeCount = deriveTaskReadiness(compiledPlan, dispatchStates).filter(item => item.status === 'running').length;
    // The compiled plan is the hard ceiling. A trusted runtime adapter may lower
    // the live budget as CPU, memory, runner slots or external model capacity change.
    // If telemetry is unavailable or malformed, fail conservatively.
    let effectiveParallelism = compiledPlan.maxParallelism;
    let budgetSource = 'compiled-plan';
    if (typeof getConcurrencyBudget === 'function') {
      try {
        const observed = await getConcurrencyBudget({
          missionId: compiledPlan.missionId, projectId: compiledPlan.projectId,
          planDigest: compiledPlan.planDigest, planMaxParallelism: compiledPlan.maxParallelism,
          activeTaskCount: activeCount, taskCount: compiledPlan.tasks.length
        });
        const requested = Number.isInteger(observed) ? observed : observed?.maxParallelism;
        if (!Number.isInteger(requested) || requested < 0 || requested > 4) {
          throw new Error('MISSION_CONCURRENCY_BUDGET_INVALID');
        }
        effectiveParallelism = Math.min(compiledPlan.maxParallelism, requested);
        budgetSource = isRecord(observed) && typeof observed.source === 'string'
          ? observed.source.slice(0, 64) : 'runtime-budget';
      } catch (error) {
        effectiveParallelism = 0;
        budgetSource = 'telemetry-unavailable';
        const errorMessage = String(error?.message ?? error ?? 'MISSION_CONCURRENCY_TELEMETRY_UNAVAILABLE').slice(0, 240);
        const errorCode = typeof error?.code === 'string' && error.code.trim()
          ? error.code.trim().slice(0, 64)
          : (typeof error?.message === 'string' && /^[A-Z][A-Z0-9_]{2,63}$/.test(error.message) ? error.message : null);
        await emit({
          type: 'mission.concurrency_budget_unavailable',
          planMaxParallelism: compiledPlan.maxParallelism,
          effectiveParallelism,
          error: errorMessage,
          ...(errorCode ? { code: errorCode } : {})
        });
      }
    }
    await emit({
      type: 'mission.concurrency_budget',
      planMaxParallelism: compiledPlan.maxParallelism,
      effectiveParallelism, activeTaskCount: activeCount, source: budgetSource
    });
    const ready = selectReadyTasks({ ...compiledPlan, maxParallelism: effectiveParallelism }, dispatchStates, activeCount);
    if (!ready.length) {
      if (inFlight.size) { await Promise.race(inFlight.values()); states = await store.getTaskStates(identity); continue; }
      if (effectiveParallelism === 0) return { status: 'in_progress', reason: 'NO_EXECUTION_CAPACITY', taskStates: states, readiness };
      if (readiness.some(item => item.status === 'running')) return { status: 'in_progress', reason: 'TASKS_OWNED_BY_ACTIVE_WORKER', taskStates: states, readiness };
      return { status: 'blocked', reason: 'MISSION_TASK_GRAPH_STALLED', taskStates: states, readiness };
    }

    await emit({ type: 'mission.tasks_ready', taskIds: ready });
    const launched = ready.map(taskId => {
      const execution = (async () => {
      const task = compiledPlan.tasks.find(item => item.id === taskId);
      const collected = collectVerifiedDependencyResults(task, states);
      if (!collected.ok) {
        await emit({ type: 'mission.task_blocked', taskId, reason: collected.reason });
        return { taskId, claimed: false, status: 'blocked', reason: collected.reason };
      }
      const dependencyResults = collected.dependencyResults;
      const claimId = randomUUID();
      let authorization;
      try { authorization = await authorizeTask({ task: clone(task), dependencyResults: clone(dependencyResults), missionId: compiledPlan.missionId, projectId: compiledPlan.projectId, planDigest: compiledPlan.planDigest }); }
      catch { authorization = { allowed: false, reason: 'TASK_AUTHORIZATION_UNAVAILABLE' }; }
      const awaitingApproval = authorization?.reason === 'OWNER_APPROVAL_REQUIRED' ||
        (task.requiresApproval === true && authorization?.allowed === true && authorization?.approved !== true);
      if (!authorization?.allowed || (task.requiresApproval && authorization.approved !== true)) {
        const reason = awaitingApproval ? 'OWNER_APPROVAL_REQUIRED' : (authorization?.reason || 'TASK_POLICY_DENIED');
        await emit({
          type: awaitingApproval ? 'mission.task_approval_required' : 'mission.task_authorization_blocked',
          taskId, reason,
          taskState: awaitingApproval ? 'awaiting_approval' : 'blocked',
          ...(Array.isArray(authorization?.argumentNames) ? { argumentNames: authorization.argumentNames.slice(0, 16) } : {}),
          ...(typeof authorization?.validationCode === 'string' ? { validationCode: authorization.validationCode.slice(0, 64) } : {}),
          ...(typeof authorization?.validationPath === 'string' ? { validationPath: authorization.validationPath.slice(0, 120) } : {})
        });
        return {
          taskId, claimed: false, status: awaitingApproval ? 'awaiting_approval' : 'blocked', reason,
          ...(Array.isArray(authorization?.argumentNames) ? { argumentNames: authorization.argumentNames.slice(0, 16) } : {})
        };
      }
      const claim = await store.claimTask({
        missionId: compiledPlan.missionId, projectId: compiledPlan.projectId,
        planDigest: compiledPlan.planDigest, taskId, claimId, ownerId, maxParallelism: effectiveParallelism,
        leaseExpiresAt: new Date(now() + taskTimeoutMs + leaseGraceMs).toISOString(), now: now(),
        ...(missionFence ? { missionFence } : {})
      });
      if (!claim?.claimed) {
        await emit({ type: 'mission.task_claim_unavailable', taskId, reason: claim?.reason || 'CLAIM_UNAVAILABLE' });
        return { taskId, claimed: false };
      }
      await emit({ type: 'mission.task_started', taskId, claimId });
      const controller = new AbortController();
      let timer;
      const abortFromParent = () => controller.abort();
      if (signal?.aborted) controller.abort();
      else signal?.addEventListener('abort', abortFromParent, { once: true });
      let rejectAborted;
      const aborted = new Promise((_, reject) => {
        rejectAborted = () => reject(new Error('MISSION_TASK_ABORTED'));
        if (controller.signal.aborted) rejectAborted();
        else controller.signal.addEventListener('abort', rejectAborted, { once: true });
      });
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('MISSION_TASK_TIMEOUT'));
          controller.abort();
        }, Math.min(taskTimeoutMs, remaining()));
      });
      let dispatched = false;
      try {
        const execution = Promise.resolve().then(async () => {
          if (controller.signal.aborted) throw new Error('MISSION_TASK_CANCELLED_BEFORE_EXECUTION');
          if (typeof assertMissionRunFence === 'function') await assertMissionRunFence();
          // The fence check is asynchronous: cancellation may have won the race while it was pending.
          if (controller.signal.aborted) throw new Error('MISSION_TASK_CANCELLED_BEFORE_EXECUTION');
          dispatched = true;
          return executeTask({
          task: clone(task), missionId: compiledPlan.missionId, projectId: compiledPlan.projectId,
          planDigest: compiledPlan.planDigest,
          taskId,
          claimId,
          dependencyResults,
          ...(missionFence ? { missionFence } : {}),
          ...(typeof assertMissionRunFence === 'function' ? { assertMissionRunFence } : {}),
          idempotencyKey: 'task_' + digest(compiledPlan.missionId + ':' + compiledPlan.planDigest + ':' + taskId).slice(0, 40),
          signal: controller.signal
          });
        });
        const rawResult = await Promise.race([execution, timeout, aborted]);
        if (controller.signal.aborted) throw new Error('MISSION_TASK_ABORTED');
        if (isRecord(rawResult) && rawResult.deferred === true) {
          if (typeof rawResult.runnerJobId !== 'string' || !/^[a-f0-9]{32}$/.test(rawResult.runnerJobId) ||
              typeof store.renewTaskLease !== 'function') fail('MISSION_TASK_DEFERRED_EXECUTION_INVALID');
          const deferredLeaseMs = Number.isSafeInteger(rawResult.leaseMs) ? rawResult.leaseMs : 5 * 60_000;
          if (deferredLeaseMs < 30_000 || deferredLeaseMs > 15 * 60_000) fail('MISSION_TASK_DEFERRED_LEASE_INVALID');
          await store.renewTaskLease({
            missionId: compiledPlan.missionId, projectId: compiledPlan.projectId,
            planDigest: compiledPlan.planDigest, taskId, claimId,
            leaseExpiresAt: new Date(now() + deferredLeaseMs).toISOString(), now: now(),
            ...(missionFence ? { missionFence } : {})
          });
          await emit({ type: 'mission.task_deferred', taskId, claimId, runnerJobId: rawResult.runnerJobId });
          return { taskId, claimed: true, deferred: true, runnerJobId: rawResult.runnerJobId, status: 'in_progress' };
        }
        if (controller.signal.aborted) throw new Error('MISSION_TASK_ABORTED');
        const result = boundedRecord(rawResult, 'MISSION_TASK_RESULT_INVALID');
        const resultDigest = digest(canonicalJson(result));
        let verification;
        // A transient verifier outage is not a reason to run the original tool again.
        // Retry only verification, under the same claim, result digest and deadline.
        for (let attempt = 1; attempt <= 2; attempt++) {
          try {
            const rawVerification = await Promise.race([Promise.resolve().then(async () => {
              if (controller.signal.aborted) throw new Error('MISSION_TASK_ABORTED');
              if (typeof assertMissionRunFence === 'function') await assertMissionRunFence();
              if (controller.signal.aborted) throw new Error('MISSION_TASK_ABORTED');
              return verifyTask({
                task: clone(task), result: clone(result), resultDigest,
                dependencyResults: clone(dependencyResults),
                missionId: compiledPlan.missionId, projectId: compiledPlan.projectId,
                planDigest: compiledPlan.planDigest, claimId, signal: controller.signal
              });
            }), timeout, aborted]);
            if (!isRecord(rawVerification) || !['passed', 'failed', 'not_run'].includes(rawVerification.status)) {
              verification = { status: 'not_run', reason: 'VERIFIER_CONTRACT_INVALID' };
            } else if (rawVerification.resultDigest !== resultDigest) {
              verification = { status: 'not_run', reason: 'VERIFIER_RESULT_DIGEST_MISMATCH' };
            } else {
              verification = boundedRecord(rawVerification, 'MISSION_TASK_VERIFICATION_INVALID');
            }
          } catch (error) {
            verification = { status: 'not_run', reason: error?.message === 'MISSION_TASK_TIMEOUT' ? 'VERIFIER_TIMEOUT'
              : error?.message === 'MISSION_RUN_FENCE_REJECTED' ? 'MISSION_RUN_FENCE_REJECTED'
              : controller.signal.aborted ? 'VERIFIER_CANCELLED'
              : error?.message === 'MISSION_TASK_VERIFICATION_INVALID' || error?.message === 'MISSION_TASK_RESULT_TOO_LARGE'
                ? 'VERIFIER_CONTRACT_INVALID' : 'VERIFIER_UNAVAILABLE' };
          }
          if (attempt === 2 || controller.signal.aborted || remaining() <= 0 ||
              verification.status !== 'not_run' || verification.reason !== 'VERIFIER_UNAVAILABLE') break;
          await emit({ type: 'mission.task_verification_retry', taskId, resultDigest, attempt: attempt + 1 });
        }
        await store.settleTask({
          missionId: compiledPlan.missionId, projectId: compiledPlan.projectId,
          planDigest: compiledPlan.planDigest, taskId, claimId,
          state: { status: 'completed', result, resultDigest, verification, completedAt: new Date(now()).toISOString() }, now: now(),
          ...(missionFence ? { missionFence } : {})
        });
        await emit({ type: 'mission.task_completed', taskId, claimId, verification: verification.status, resultDigest });
        return { taskId, claimed: true, status: 'completed', verification: verification.status };
      } catch (error) {
        // A definitive permit rejection happens before the bound tool is called:
        // record a terminal policy block, not an ambiguous external side effect.
        // Transport/storage failures remain unknown because consumption may have committed.
        const permitRejected = DEFINITIVE_OWNER_PERMIT_REJECTIONS.has(error?.message);
        const preExecutionRejected = DEFINITIVE_PRE_EXECUTION_FAILURES.has(error?.message);
        const cancelledBeforeExecution = error?.message === 'MISSION_TASK_CANCELLED_BEFORE_EXECUTION' ||
          (error?.message === 'MISSION_TASK_ABORTED' && !dispatched);
        const definitiveRejection = permitRejected || preExecutionRejected;
        const reason = cancelledBeforeExecution ? 'OWNER_CANCELLED_BEFORE_TASK_DISPATCH'
          : definitiveRejection ? error.message
          : error?.message === 'MISSION_TASK_TIMEOUT' ? 'TASK_TIMEOUT_OUTCOME_UNKNOWN'
          : error?.message === 'MISSION_TASK_ABORTED' ? 'TASK_CANCELLED_OUTCOME_UNKNOWN'
          : error?.message === 'MISSION_RUN_FENCE_REJECTED' ? 'MISSION_RUN_FENCE_REJECTED'
          : 'TASK_EXECUTION_OUTCOME_UNKNOWN';
        const observedError = sanitizeObservedTaskError(error);
        try {
          await store.settleTask({
            missionId: compiledPlan.missionId, projectId: compiledPlan.projectId,
            planDigest: compiledPlan.planDigest, taskId, claimId,
            state: cancelledBeforeExecution
              ? { status: 'cancelled', reason, observedAt: new Date(now()).toISOString() }
              : definitiveRejection
                ? { status: 'failed', reason, observedError, observedAt: new Date(now()).toISOString() }
                : { status: 'unknown', reason, observedError, observedAt: new Date(now()).toISOString() },
            now: now(), ...(missionFence ? { missionFence } : {})
          });
        } catch {}
        await emit({
          type: cancelledBeforeExecution ? 'mission.task_cancelled' : definitiveRejection ? 'mission.task_blocked' : 'mission.task_unknown',
          taskId, reason,
          ...(!cancelledBeforeExecution ? { observedError } : {})
        });
        return {
          taskId, claimed: true,
          status: cancelledBeforeExecution ? 'cancelled' : definitiveRejection ? 'blocked' : 'unknown',
          reason,
          ...(!cancelledBeforeExecution ? { observedError } : {})
        };
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abortFromParent);
        if (rejectAborted) controller.signal.removeEventListener('abort', rejectAborted);
      }
      })();
      const tracked = execution.finally(() => inFlight.delete(taskId));
      inFlight.set(taskId, tracked);
      return tracked;
    });
    // Refill a free slot as soon as one independently verified task settles.
    // A slow unrelated task must not hold back the next ready dependency.
    const outcomes = [await Promise.race([...inFlight.values(), ...launched])];
    states = await store.getTaskStates(identity);
    if (!outcomes.some(item => item.claimed)) {
      // A refused claim or approval check cannot busy-spin while another task
      // owns a slot. Wait for one real settlement before attempting admission again.
      if (inFlight.size) { await Promise.race(inFlight.values()); states = await store.getTaskStates(identity); continue; }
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

function assertMissionRunFenceInTransaction(storage, fence, prefix, { allowCompleted = false } = {}) {
  if (!fence || typeof fence.missionId !== 'string' || typeof fence.runId !== 'string' ||
      typeof fence.attemptId !== 'string' || !Number.isSafeInteger(fence.generation) || fence.generation < 1) {
    fail('MISSION_RUN_FENCE_REJECTED');
  }
  const lease = storage.kv.get(prefix + digest(fence.missionId));
  const sameOwner = lease && lease.missionId === fence.missionId && lease.runId === fence.runId &&
    lease.attemptId === fence.attemptId && lease.generation === fence.generation;
  const active = sameOwner && lease.status === 'running' &&
    Number.isFinite(Date.parse(lease.leaseExpiresAt)) && Date.parse(lease.leaseExpiresAt) > Date.now();
  const completed = allowCompleted && sameOwner && lease.status === 'completed' &&
    Number.isFinite(Date.parse(lease.settledAt));
  if (!active && !completed) fail('MISSION_RUN_FENCE_REJECTED');
}

/** Durable task leases in the existing per-project SQLite Durable Object. */
export function createDurableObjectMissionTaskStore({ storage, prefix = 'nyaninja:mission-tasks:', missionRunLeasePrefix = 'nyaninja:mission-run-lease:', requireMissionFence = false } = {}) {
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
      const expiresAt = Date.parse(input.leaseExpiresAt);
      if (typeof input.claimId !== 'string' || !input.claimId.trim() || input.claimId.length > 160 ||
          typeof input.ownerId !== 'string' || !input.ownerId.trim() || !Number.isInteger(input.maxParallelism) || input.maxParallelism < 1 || input.maxParallelism > 4 ||
          !Number.isFinite(expiresAt) || !Number.isFinite(input.now) ||
          expiresAt <= input.now || expiresAt > input.now + 20 * 60_000) fail('MISSION_TASK_CLAIM_INVALID');
      let result;
      storage.transactionSync(() => {
        if (requireMissionFence || input.missionFence) {
          if (input.missionFence?.missionId !== input.missionId) fail('MISSION_RUN_FENCE_REJECTED');
          assertMissionRunFenceInTransaction(storage, input.missionFence, missionRunLeasePrefix);
        }
        const prior = storage.kv.get(key);
        if (prior !== undefined && prior.state?.status !== 'pending') {
          if (prior.state?.status === 'running' && Date.parse(prior.state.leaseExpiresAt) <= input.now) {
            storage.kv.put(key, { ...prior, state: { status: 'unknown', reason: 'TASK_LEASE_EXPIRED_OUTCOME_UNKNOWN', observedAt: new Date(input.now).toISOString() } });
            result = { claimed: false, reason: 'UNKNOWN' };
          } else result = { claimed: false, reason: String(prior.state?.status || 'EXISTS').toUpperCase() };
          return;
        }
        let active = 0;
        for (const [activeKey, row] of storage.kv.list({ prefix: identityPrefix(input) })) {
          if (activeKey === key || row?.state?.status !== 'running') continue;
          if (Date.parse(row.state.leaseExpiresAt) <= input.now) {
            storage.kv.put(activeKey, { ...row, state: { status: 'unknown', reason: 'TASK_LEASE_EXPIRED_OUTCOME_UNKNOWN', observedAt: new Date(input.now).toISOString() } });
          } else active += 1;
        }
        if (active >= input.maxParallelism) { result = { claimed: false, reason: 'PARALLELISM_LIMIT' }; return; }
        storage.kv.put(key, { taskId: input.taskId, claimId: input.claimId, ...(prior?.reopens ? { reopens: prior.reopens } : {}), state: {
          status: 'running', claimId: input.claimId, ownerId: input.ownerId, leaseExpiresAt: input.leaseExpiresAt
        } });
        result = { claimed: true };
      });
      return result;
    },
    async renewTaskLease(input) {
      const key = rowKey(input);
      const expiresAt = Date.parse(input.leaseExpiresAt);
      if (typeof input.claimId !== 'string' || !Number.isFinite(input.now) ||
          !Number.isFinite(expiresAt) || expiresAt <= input.now ||
          expiresAt > input.now + 20 * 60_000) fail('MISSION_TASK_LEASE_RENEWAL_INVALID');
      let renewed = false;
      let leaseExpired = false;
      storage.transactionSync(() => {
        if (requireMissionFence || input.missionFence) {
          if (input.missionFence?.missionId !== input.missionId) fail('MISSION_RUN_FENCE_REJECTED');
          assertMissionRunFenceInTransaction(storage, input.missionFence, missionRunLeasePrefix, { allowCompleted: true });
        }
        const current = storage.kv.get(key);
        if (!current || current.state?.status !== 'running' || current.claimId !== input.claimId) fail('MISSION_TASK_CLAIM_MISMATCH');
        if (Date.parse(current.state.leaseExpiresAt) <= input.now) {
          storage.kv.put(key, { ...current, state: { status: 'unknown', reason: 'TASK_LEASE_EXPIRED_OUTCOME_UNKNOWN', observedAt: new Date(input.now).toISOString() } });
          leaseExpired = true;
          return;
        }
        storage.kv.put(key, { ...current, state: { ...current.state, leaseExpiresAt: input.leaseExpiresAt } });
        renewed = true;
      });
      if (leaseExpired) fail('MISSION_TASK_LEASE_EXPIRED');
      return { renewed };
    },
    async recheckTask(input) {
      const key = rowKey(input);
      storage.transactionSync(() => {
        if (requireMissionFence || input.missionFence) {
          if (input.missionFence?.missionId !== input.missionId) fail('MISSION_RUN_FENCE_REJECTED');
          assertMissionRunFenceInTransaction(storage, input.missionFence, missionRunLeasePrefix);
        }
        storage.kv.put(key, applyRecheck(storage.kv.get(key), requireMissionFence ? { ...input, now: Date.now() } : input));
      });
    },
    async reopenTask(input) {
      const key = rowKey(input);
      if (!Number.isFinite(input.now)) fail('MISSION_TASK_REOPEN_INVALID');
      let reopened = false;
      storage.transactionSync(() => {
        if (requireMissionFence || input.missionFence) {
          if (input.missionFence?.missionId !== input.missionId) fail('MISSION_RUN_FENCE_REJECTED');
          assertMissionRunFenceInTransaction(storage, input.missionFence, missionRunLeasePrefix);
        }
        const next = reopenedRow(storage.kv.get(key), input);
        if (!next) return;
        storage.kv.put(key, next);
        reopened = true;
      });
      return { reopened };
    },
    async settleTask(input) {
      const key = rowKey(input);
      if (!isRecord(input.state) || !['completed', 'failed', 'unknown', 'cancelled'].includes(input.state.status) ||
          (input.state.status === 'cancelled' && input.state.reason !== 'OWNER_CANCELLED_BEFORE_TASK_DISPATCH') ||
          typeof input.claimId !== 'string' || !Number.isFinite(input.now)) fail('MISSION_TASK_SETTLEMENT_INVALID');
      let settled = false;
      let leaseExpired = false;
      storage.transactionSync(() => {
        if (requireMissionFence || input.missionFence) {
          if (input.missionFence?.missionId !== input.missionId) fail('MISSION_RUN_FENCE_REJECTED');
          assertMissionRunFenceInTransaction(storage, input.missionFence, missionRunLeasePrefix, { allowCompleted: true });
        }
        const current = storage.kv.get(key);
        if (!current || current.state?.status !== 'running' || current.claimId !== input.claimId) fail('MISSION_TASK_CLAIM_MISMATCH');
        if (Date.parse(current.state.leaseExpiresAt) <= input.now) {
          storage.kv.put(key, { ...current, state: { status: 'unknown', reason: 'TASK_LEASE_EXPIRED_OUTCOME_UNKNOWN', observedAt: new Date(input.now).toISOString() } });
          leaseExpired = true;
          return;
        }
        // Preserve the claim identity in the state projection as well as the row envelope.
        // Downstream Runner evidence builders consume getTaskStates(), not raw storage rows.
        storage.kv.put(key, { taskId: input.taskId, claimId: input.claimId,
          ...(current.reopens ? { reopens: current.reopens } : {}),
          state: { ...clone(input.state), claimId: input.claimId } });
        settled = true;
      });
      if (leaseExpired) fail('MISSION_TASK_LEASE_EXPIRED');
      return { settled };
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
              status: 'unknown', reason: 'TASK_LEASE_EXPIRED_OUTCOME_UNKNOWN',
              observedAt: new Date(now).toISOString()
            } });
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
    async migratePlanDigest({ projectId, missionId, fromPlanDigest, toPlanDigest } = {}) {
      const fromPrefix = identityPrefix({ projectId, missionId, planDigest: fromPlanDigest });
      const toPrefix = identityPrefix({ projectId, missionId, planDigest: toPlanDigest });
      let copied = 0;
      storage.transactionSync(() => {
        for (const [, row] of storage.kv.list({ prefix: fromPrefix })) {
          if (!row || typeof row.taskId !== 'string') continue;
          storage.kv.put(toPrefix + safePart(row.taskId, 64), clone(row));
          copied += 1;
        }
      });
      return { copied };
    },
    /** Owner erasure: every task row of one Mission, for every plan it ever committed. */
    async eraseMission({ projectId, missionId } = {}) {
      const missionPrefix = prefix + safePart(projectId) + ':' + safePart(missionId) + ':';
      let erased = 0;
      storage.transactionSync(() => {
        for (const [rowKey] of Array.from(storage.kv.list({ prefix: missionPrefix }))) { storage.kv.delete(rowKey); erased += 1; }
      });
      return { erased };
    }
  });
}

/** Remote adapter to the same project's existing RepairCoordinator Durable Object. */
export function createRemoteDurableObjectMissionTaskStore({ coordinator } = {}) {
  for (const method of ['getMissionTaskStates', 'claimMissionTask', 'settleMissionTask', 'renewMissionTaskLease']) {
    if (typeof coordinator?.[method] !== 'function') fail('MISSION_TASK_COORDINATOR_INVALID');
  }
  return Object.freeze({
    async getTaskStates(input) { return coordinator.getMissionTaskStates(input); },
    async claimTask(input) { return coordinator.claimMissionTask(input); },
    ...(typeof coordinator.recheckMissionTask === 'function' ? {
      async recheckTask(input) { return coordinator.recheckMissionTask(input); }
    } : {}),
    ...(typeof coordinator.reopenMissionTask === 'function' ? {
      async reopenTask(input) { return coordinator.reopenMissionTask(input); }
    } : {}),
    async settleTask(input) { return coordinator.settleMissionTask(input); },
    async renewTaskLease(input) { return coordinator.renewMissionTaskLease(input); },
    ...(typeof coordinator.migrateMissionTaskPlanDigest === 'function' ? {
      async migratePlanDigest(input) { return coordinator.migrateMissionTaskPlanDigest(input); }
    } : {})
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
      const prior = rows.get(key);
      if (prior && prior.state.status !== 'pending') {
        if (prior.state.status === 'running' && Date.parse(prior.state.leaseExpiresAt) <= input.now) {
          prior.state = { status: 'unknown', reason: 'TASK_LEASE_EXPIRED_OUTCOME_UNKNOWN' };
        }
        return { claimed: false, reason: prior.state.status.toUpperCase() };
      }
      const prefix = [input.projectId, input.missionId, input.planDigest].join(':') + ':';
      let active = 0;
      for (const [existingKey, row] of rows) {
        if (!existingKey.startsWith(prefix) || row.state.status !== 'running') continue;
        if (Date.parse(row.state.leaseExpiresAt) <= input.now) row.state = { status: 'unknown', reason: 'TASK_LEASE_EXPIRED_OUTCOME_UNKNOWN' };
        else active += 1;
      }
      if (active >= input.maxParallelism) return { claimed: false, reason: 'PARALLELISM_LIMIT' };
      rows.set(key, { taskId: input.taskId, claimId: input.claimId, ...(prior?.reopens ? { reopens: prior.reopens } : {}), state: {
        status: 'running', claimId: input.claimId, ownerId: input.ownerId, leaseExpiresAt: input.leaseExpiresAt
      } });
      return { claimed: true };
    },
    async renewTaskLease(input) {
      const row = rows.get(keyOf(input));
      if (!row || row.state.status !== 'running' || row.claimId !== input.claimId) fail('MISSION_TASK_CLAIM_MISMATCH');
      if (Date.parse(row.state.leaseExpiresAt) <= input.now) {
        row.state = { status: 'unknown', reason: 'TASK_LEASE_EXPIRED_OUTCOME_UNKNOWN' };
        fail('MISSION_TASK_LEASE_EXPIRED');
      }
      row.state.leaseExpiresAt = input.leaseExpiresAt;
      return { renewed: true };
    },
    async recheckTask(input) {
      const key = keyOf(input);
      rows.set(key, applyRecheck(rows.get(key), input));
    },
    async migratePlanDigest({ projectId, missionId, fromPlanDigest, toPlanDigest } = {}) {
      let copied = 0;
      const fromPrefix = [projectId, missionId, fromPlanDigest].join(':') + ':';
      for (const [key, row] of [...rows.entries()]) {
        if (!key.startsWith(fromPrefix)) continue;
        rows.set([projectId, missionId, toPlanDigest, row.taskId].join(':'), clone(row));
        copied += 1;
      }
      return { copied };
    },
    async reopenTask(input) {
      const key = keyOf(input);
      const next = reopenedRow(rows.get(key), input);
      if (!next) return { reopened: false };
      rows.set(key, next);
      return { reopened: true };
    },
    async settleTask(input) {
      const row = rows.get(keyOf(input));
      if (!row || row.state.status !== 'running' || row.claimId !== input.claimId) fail('MISSION_TASK_CLAIM_MISMATCH');
      if (Date.parse(row.state.leaseExpiresAt) <= input.now) {
        row.state = { status: 'unknown', reason: 'TASK_LEASE_EXPIRED_OUTCOME_UNKNOWN' };
        fail('MISSION_TASK_LEASE_EXPIRED');
      }
      // Keep the scheduler-owned claim identity in the projected terminal state.
      // Runner settlement evidence is bound to this exact claim after reconciliation.
      row.state = { ...clone(input.state), claimId: input.claimId };
      row.claimId = input.claimId;
      return { settled: true };
    }
  });
}