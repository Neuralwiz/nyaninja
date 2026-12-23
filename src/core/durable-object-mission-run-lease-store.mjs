import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

const fail = code => { throw new Error(code); };
const clone = value => structuredClone(value);
const MISSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const RUN_ID = /^[A-Za-z0-9_-]{1,160}$/;
const ATTEMPT_ID = /^[A-Za-z0-9_-]{1,160}$/;
const HOST_EPOCH = /^[A-Za-z0-9_-]{1,160}$/;
const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'unknown']);
const continuablePreviousRun = prior => Boolean(prior && (
  prior.status === 'completed' || (prior.status === 'unknown' && prior.interrupted === true)
));

function validTakeoverProof(proof, prior, missionId, now) {
  return Boolean(proof && typeof proof === 'object' && !Array.isArray(proof) &&
    proof.schema === 'nyaninja/live-run-termination-proof/v1' &&
    proof.missionId === missionId && (prior.hostEpoch == null || proof.previousHostEpoch === prior.hostEpoch) &&
    proof.previousRunId === prior.runId && proof.previousAttemptId === prior.attemptId &&
    proof.observedStatus === 'idle' && proof.hostObservedIdle === true &&
    typeof proof.nonce === 'string' && HOST_EPOCH.test(proof.nonce) &&
    Number.isSafeInteger(proof.observedAt) && proof.observedAt >= Date.parse(prior.updatedAt) &&
    proof.observedAt <= now + 5_000);
}

function validateStorage(storage) {
  if (typeof storage?.transactionSync !== 'function' ||
      typeof storage?.kv?.get !== 'function' ||
      typeof storage?.kv?.put !== 'function') fail('MISSION_RUN_LEASE_STORAGE_INVALID');
}

/** One active attempt per mission, persisted in the project's existing SQLite DO. */
export function createDurableObjectMissionRunLeaseStore({
  storage, prefix = 'nyaninja:mission-run-lease:', leaseMs = 120_000
} = {}) {
  validateStorage(storage);
  if (typeof prefix !== 'string' || !prefix.trim() || prefix.length > 180) fail('MISSION_RUN_LEASE_PREFIX_INVALID');
  if (!Number.isSafeInteger(leaseMs) || leaseMs < 10_000 || leaseMs > 20 * 60_000) fail('MISSION_RUN_LEASE_DURATION_INVALID');
  const keyOf = missionId => {
    if (typeof missionId !== 'string' || !MISSION_ID.test(missionId)) fail('MISSION_RUN_IDENTITY_INVALID');
    return prefix + createHash('sha256').update(missionId).digest('hex');
  };
  const validateInput = input => {
    if (!RUN_ID.test(input.runId || '') || !ATTEMPT_ID.test(input.attemptId || '') ||
        !Number.isFinite(input.now)) fail('MISSION_RUN_LEASE_INPUT_INVALID');
  };

  const continuationKeyOf = missionId =>
    prefix + 'continuation:' + createHash('sha256').update(missionId).digest('hex');
  const HASH = /^[a-f0-9]{64}$/;
  const CLAIM_ID = /^[A-Za-z0-9_-]{16,160}$/;
  const validateContinuationLimits = value => {
    if (!Number.isSafeInteger(value.maxWakeups) || value.maxWakeups < 1 || value.maxWakeups > 100 ||
        !Number.isSafeInteger(value.maxRunMs) || value.maxRunMs < 1_000 || value.maxRunMs > 15 * 60_000 ||
        !Number.isSafeInteger(value.maxToolCalls) || value.maxToolCalls < 1 || value.maxToolCalls > 500 ||
        !Number.isSafeInteger(value.maxModelCostMicroUsd) || value.maxModelCostMicroUsd < 0 ||
        value.maxModelCostMicroUsd > 100_000_000) fail('MISSION_CONTINUATION_LIMITS_INVALID');
  };
  return Object.freeze({
    /**
     * Persist an explicit owner opt-in for automatic continuation. The caller
     * must authenticate the owner before invoking this method; this store
     * makes the resulting authorization durable and plan-bound.
     */
    async authorizeContinuation(input = {}) {
      const { missionId, projectId, ownerId, authorizationId, planDigest, now } = input;
      if (!MISSION_ID.test(missionId || '') || !MISSION_ID.test(projectId || '') ||
          typeof ownerId !== 'string' || !ownerId.trim() || ownerId.length > 160 ||
          !CLAIM_ID.test(authorizationId || '') || !HASH.test(planDigest || '') ||
          input.enabled !== true || !Number.isSafeInteger(now) || now < 0 ||
          !Number.isSafeInteger(input.expiresAt) || input.expiresAt <= now ||
          input.expiresAt > now + 30 * 24 * 60 * 60_000) fail('MISSION_CONTINUATION_AUTHORIZATION_INVALID');
      validateContinuationLimits(input);
      const key = continuationKeyOf(missionId);
      const immutable = {
        schema: 'nyaninja/mission-autonomous-continuation-authorization/v1',
        missionId, projectId, ownerId, authorizationId, planDigest,
        enabled: true, expiresAt: input.expiresAt,
        maxWakeups: input.maxWakeups, maxRunMs: input.maxRunMs,
        maxToolCalls: input.maxToolCalls,
        maxModelCostMicroUsd: input.maxModelCostMicroUsd
      };
      let result;
      storage.transactionSync(() => {
        const prior = storage.kv.get(key);
        if (prior?.authorizationId === authorizationId) {
          if (prior.revokedAt != null || prior.expiresAt <= now || prior.enabled !== true) {
            result = { authorized: false, reason: 'MISSION_CONTINUATION_AUTHORIZATION_INACTIVE' };
            return;
          }
          const same = Object.keys(immutable).every(field => prior[field] === immutable[field]);
          if (!same) fail('MISSION_CONTINUATION_AUTHORIZATION_CONFLICT');
          result = { authorized: true, reused: true, authorization: clone(prior) };
          return;
        }
        if (prior?.enabled === true && prior.expiresAt > now && prior.revokedAt == null) {
          result = { authorized: false, reason: 'MISSION_CONTINUATION_AUTHORIZATION_ALREADY_ACTIVE' };
          return;
        }
        const authorization = {
          ...immutable, usedWakeups: 0, createdAt: now,
          version: (Number.isSafeInteger(prior?.version) ? prior.version : 0) + 1,
          claims: []
        };
        storage.kv.put(key, authorization);
        result = { authorized: true, reused: false, authorization: clone(authorization) };
      });
      return clone(result);
    },

    async getContinuationAuthorization({ missionId, now = Date.now() } = {}) {
      const row = storage.kv.get(continuationKeyOf(missionId));
      if (row === undefined) return null;
      const result = clone(row);
      if (result.enabled === true && result.expiresAt <= now && result.revokedAt == null) {
        result.effectiveStatus = 'expired';
      } else result.effectiveStatus = result.revokedAt != null ? 'revoked'
        : result.enabled ? 'enabled' : 'disabled';
      return result;
    },

    async eraseContinuation({ missionId } = {}) {
      if (!MISSION_ID.test(missionId || '') || typeof storage.kv?.delete !== 'function') {
        fail('MISSION_CONTINUATION_ERASURE_INVALID');
      }
      let erased = false;
      storage.transactionSync(() => {
        const key = continuationKeyOf(missionId);
        if (storage.kv.get(key) !== undefined) {
          storage.kv.delete(key);
          erased = true;
        }
      });
      return { erased };
    },

    async revokeContinuation({ missionId, authorizationId, ownerId, now = Date.now() } = {}) {
      if (typeof ownerId !== 'string' || !ownerId.trim() || !Number.isSafeInteger(now)) {
        fail('MISSION_CONTINUATION_REVOCATION_INVALID');
      }
      let result;
      storage.transactionSync(() => {
        const key = continuationKeyOf(missionId);
        const prior = storage.kv.get(key);
        if (!prior || prior.authorizationId !== authorizationId || prior.ownerId !== ownerId) {
          result = { revoked: false, reason: 'MISSION_CONTINUATION_AUTHORIZATION_NOT_FOUND' };
          return;
        }
        if (prior.revokedAt != null) {
          result = { revoked: true, reused: true };
          return;
        }
        storage.kv.put(key, { ...prior, enabled: false, revokedAt: now, version: prior.version + 1 });
        result = { revoked: true, reused: false };
      });
      return clone(result);
    },

    /**
     * Atomically consumes one authorized wakeup and advances the Mission run
     * generation. Repeated claim IDs return the original claim; a different
     * claim cannot race the same completed generation.
     */
    async assertContinuationClaim(input = {}) {
      const { missionId, authorizationId, claimId, runId, attemptId, generation, planDigest, now } = input;
      if (!MISSION_ID.test(missionId || '') || !CLAIM_ID.test(authorizationId || '') ||
          !CLAIM_ID.test(claimId || '') || !RUN_ID.test(runId || '') ||
          !ATTEMPT_ID.test(attemptId || '') || !Number.isSafeInteger(generation) ||
          generation < 1 || !HASH.test(planDigest || '') || !Number.isSafeInteger(now)) {
        fail('MISSION_CONTINUATION_CLAIM_INVALID');
      }
      const lease = storage.kv.get(keyOf(missionId));
      const authorization = storage.kv.get(continuationKeyOf(missionId));
      const claim = authorization?.claims?.find(item => item.claimId === claimId);
      if (!lease || lease.status !== 'running' || lease.missionId !== missionId ||
          lease.runId !== runId || lease.attemptId !== attemptId ||
          lease.generation !== generation || lease.continuationClaimId !== claimId ||
          lease.continuationAuthorizationId !== authorizationId ||
          lease.planDigest !== planDigest ||
          !Number.isSafeInteger(lease.continuationDeadlineAt) || lease.continuationDeadlineAt <= now ||
          Date.parse(lease.leaseExpiresAt) <= now ||
          !authorization || authorization.enabled !== true || authorization.revokedAt != null ||
          authorization.authorizationId !== authorizationId || authorization.planDigest !== planDigest ||
          !Number.isSafeInteger(authorization.expiresAt) || authorization.expiresAt <= now ||
          !claim || claim.runId !== runId || claim.attemptId !== attemptId ||
          claim.generation !== generation || claim.planDigest !== planDigest) {
        fail('MISSION_CONTINUATION_CLAIM_REJECTED');
      }
      return { valid: true, claim: clone(claim), leaseExpiresAt: lease.leaseExpiresAt };
    },

    async claimContinuation(input = {}) {
      const { missionId, projectId, authorizationId, planDigest, claimId,
        previousRunId, previousAttemptId, previousGeneration,
        runId, attemptId, hostEpoch, checkpoint, runnerSettlement, budget, now } = input;
      if (!MISSION_ID.test(missionId || '') || !MISSION_ID.test(projectId || '') ||
          !CLAIM_ID.test(claimId || '') || !HASH.test(planDigest || '') ||
          !RUN_ID.test(previousRunId || '') || !ATTEMPT_ID.test(previousAttemptId || '') ||
          !Number.isSafeInteger(previousGeneration) || previousGeneration < 1 ||
          !RUN_ID.test(runId || '') || !ATTEMPT_ID.test(attemptId || '') ||
          !Number.isSafeInteger(now) || now < 0 ||
          (hostEpoch != null && !HOST_EPOCH.test(hostEpoch))) {
        fail('MISSION_CONTINUATION_CLAIM_INVALID');
      }
      // Check the durable owner authorization before inspecting caller-supplied evidence.
      // The transactional check below remains authoritative and closes revocation/race windows;
      // this preflight only ensures an unauthorized request cannot learn checkpoint-validation
      // outcomes or be misreported as a malformed checkpoint.
      const currentAuthorization = storage.kv.get(continuationKeyOf(missionId));
      if (!currentAuthorization ||
          currentAuthorization.schema !== 'nyaninja/mission-autonomous-continuation-authorization/v1' ||
          currentAuthorization.enabled !== true || currentAuthorization.revokedAt != null ||
          currentAuthorization.authorizationId !== authorizationId ||
          currentAuthorization.projectId !== projectId ||
          currentAuthorization.planDigest !== planDigest ||
          currentAuthorization.expiresAt <= now) {
        return { claimed: false, reason: 'MISSION_CONTINUATION_NOT_AUTHORIZED' };
      }

      let checkpointValid = false;
      try {
        if (checkpoint?.schema === 'nyaninja/mission-continuation-checkpoint/v1' &&
            checkpoint.projectId === projectId && checkpoint.missionId === missionId &&
            checkpoint.integrity === 'digest_checked' &&
            checkpoint.runId === previousRunId && checkpoint.attemptId === previousAttemptId &&
            checkpoint.generation === previousGeneration && checkpoint.planDigest === planDigest &&
            Number.isSafeInteger(checkpoint.sequence) && checkpoint.sequence >= 1 &&
            HASH.test(checkpoint.digest || '') && HASH.test(checkpoint.taskStatesDigest || '')) {
          const { digest: checkpointDigest, ...checkpointBody } = checkpoint;
          checkpointValid = createHash('sha256').update(canonicalJson(checkpointBody)).digest('hex') === checkpointDigest;
        }
      } catch {}
      if (!checkpointValid) {
        return { claimed: false, reason: 'MISSION_CONTINUATION_CHECKPOINT_UNTRUSTED' };
      }
      const settlement = runnerSettlement;
      if (!settlement || !['reconciled', 'none'].includes(settlement.status) ||
          settlement.projectId !== projectId || settlement.missionId !== missionId ||
          settlement.planDigest !== planDigest || settlement.runId !== previousRunId ||
          settlement.attemptId !== previousAttemptId || settlement.generation !== previousGeneration ||
          (settlement.status === 'reconciled' && !HASH.test(settlement.receiptDigest || '')) ||
          (settlement.status === 'none' && settlement.receiptDigest != null)) {
        return { claimed: false, reason: 'MISSION_CONTINUATION_RUNNER_NOT_RECONCILED' };
      }
      if (!budget || !Number.isSafeInteger(budget.remainingRunMs) || budget.remainingRunMs < 0 ||
          !Number.isSafeInteger(budget.remainingToolCalls) || budget.remainingToolCalls < 0 ||
          !Number.isSafeInteger(budget.remainingModelCostMicroUsd) || budget.remainingModelCostMicroUsd < 0 ||
          typeof budget.requiresPaidModel !== 'boolean') {
        return { claimed: false, reason: 'MISSION_CONTINUATION_BUDGET_UNAVAILABLE' };
      }

      let result;
      storage.transactionSync(() => {
        const authKey = continuationKeyOf(missionId);
        const authorization = storage.kv.get(authKey);
        if (!authorization || authorization.schema !== 'nyaninja/mission-autonomous-continuation-authorization/v1' ||
            authorization.enabled !== true || authorization.revokedAt != null ||
            authorization.authorizationId !== authorizationId ||
            authorization.projectId !== projectId || authorization.planDigest !== planDigest ||
            authorization.expiresAt <= now) {
          result = { claimed: false, reason: 'MISSION_CONTINUATION_NOT_AUTHORIZED' };
          return;
        }
        const priorClaim = authorization.claims.find(item => item.claimId === claimId);
        if (priorClaim) {
          if (priorClaim.runId !== runId || priorClaim.attemptId !== attemptId ||
              priorClaim.previousGeneration !== previousGeneration ||
              priorClaim.checkpointDigest !== checkpoint.digest) {
            fail('MISSION_CONTINUATION_CLAIM_IDEMPOTENCY_CONFLICT');
          }
          result = { claimed: true, reused: true, ...clone(priorClaim) };
          return;
        }
        if (authorization.usedWakeups >= authorization.maxWakeups) {
          result = { claimed: false, reason: 'MISSION_CONTINUATION_WAKEUP_LIMIT' };
          return;
        }
        if (budget.remainingRunMs === 0 || budget.remainingToolCalls === 0 ||
            (budget.requiresPaidModel && budget.remainingModelCostMicroUsd === 0)) {
          result = { claimed: false, reason: 'MISSION_CONTINUATION_BUDGET_EXHAUSTED' };
          return;
        }
        if (budget.remainingRunMs > authorization.maxRunMs ||
            budget.remainingToolCalls > authorization.maxToolCalls ||
            budget.remainingModelCostMicroUsd > authorization.maxModelCostMicroUsd) {
          result = { claimed: false, reason: 'MISSION_CONTINUATION_BUDGET_EXCEEDS_AUTHORIZATION' };
          return;
        }
        const leaseKey = keyOf(missionId);
        const prior = storage.kv.get(leaseKey);
        if (!continuablePreviousRun(prior) || prior.runId !== previousRunId ||
            prior.attemptId !== previousAttemptId || prior.generation !== previousGeneration) {
          result = { claimed: false, reason: 'MISSION_CONTINUATION_PREVIOUS_RUN_FENCE_MISMATCH' };
          return;
        }
        if (prior.erasing === true) {
          result = { claimed: false, reason: 'MISSION_ERASURE_IN_PROGRESS' };
          return;
        }
        const generation = previousGeneration + 1;
        const effectiveRunMs = Math.min(authorization.maxRunMs, budget.remainingRunMs);
        // The persisted owner authorization is a hard wall-clock boundary, not just a
        // gate for creating the claim. A run may never outlive the authorization that
        // permitted it, even when its run/tool/model budgets have remaining capacity.
        const continuationDeadlineAt = Math.min(now + effectiveRunMs, authorization.expiresAt);
        if (continuationDeadlineAt <= now) {
          result = { claimed: false, reason: 'MISSION_CONTINUATION_NOT_AUTHORIZED' };
          return;
        }
        const leaseExpiresAt = new Date(Math.min(now + leaseMs, continuationDeadlineAt)).toISOString();
        const claim = {
          claimId, missionId, projectId, planDigest,
          previousRunId, previousAttemptId, previousGeneration,
          runId, attemptId, generation, checkpointDigest: checkpoint.digest,
          continuationDeadlineAt, remainingToolCalls: budget.remainingToolCalls,
          remainingModelCostMicroUsd: budget.remainingModelCostMicroUsd,
          runnerSettlementDigest: settlement.status === 'reconciled' ? settlement.receiptDigest : null,
          claimedAt: now, leaseExpiresAt
        };
        const nextLease = {
          schema: 'nyaninja/mission-run-lease/v3',
          missionId, runId, attemptId, generation, hostEpoch: hostEpoch ?? null,
          status: 'running', leaseExpiresAt, updatedAt: new Date(now).toISOString(),
          continuationClaimId: claimId, continuationAuthorizationId: authorizationId,
          continuationDeadlineAt, planDigest
        };
        authorization.usedWakeups += 1;
        authorization.claims = [...authorization.claims, claim].slice(-100);
        authorization.version += 1;
        storage.kv.put(authKey, authorization);
        storage.kv.put(leaseKey, nextLease);
        result = { claimed: true, reused: false, ...claim };
      });
      return clone(result);
    },

    async claim(input = {}) {
      validateInput(input);
      let result;
      storage.transactionSync(() => {
        const key = keyOf(input.missionId);
        const prior = storage.kv.get(key);
        if (prior?.status === 'erasing') {
          result = { claimed: false, reason: 'MISSION_ERASURE_IN_PROGRESS' };
          return;
        }
        // Repeated claims by the same live attempt are idempotent, but an expired lease is never
        // revived by identity alone: it needs the live host's epoch-bound termination proof.
        const sameOwner = prior?.status === 'running' && prior.runId === input.runId && prior.attemptId === input.attemptId &&
          Date.parse(prior.leaseExpiresAt) > input.now;
        if (sameOwner) {
          result = { claimed: true, leaseExpiresAt: prior.leaseExpiresAt, generation: prior.generation ?? 1, reused: true };
          return;
        }
        if (prior?.status === 'running' && !validTakeoverProof(input.takeoverProof, prior, input.missionId, input.now)) {
          result = { claimed: false, reason: 'MISSION_RUN_TERMINATION_UNPROVEN', leaseExpiresAt: prior.leaseExpiresAt, generation: prior.generation ?? 1 };
          return;
        }
        if (prior && prior.status !== 'running' && !TERMINAL.has(prior.status) && prior.status !== 'erasing') {
          result = { claimed: false, reason: 'MISSION_RUN_LEASE_STATE_INVALID' };
          return;
        }
        if (prior?.status === 'erasing') {
          result = { claimed: false, reason: 'MISSION_ERASURE_IN_PROGRESS' };
          return;
        }
        if (input.hostEpoch != null && (typeof input.hostEpoch !== 'string' || !HOST_EPOCH.test(input.hostEpoch))) {
          fail('MISSION_RUN_HOST_EPOCH_INVALID');
        }
        const generation = (prior?.generation ?? 0) + 1;
        const leaseExpiresAt = new Date(input.now + leaseMs).toISOString();
        storage.kv.put(key, {
          schema: 'nyaninja/mission-run-lease/v2',
          missionId: input.missionId, runId: input.runId, attemptId: input.attemptId,
          generation, hostEpoch: input.hostEpoch ?? null,
          takeoverProofNonce: input.takeoverProof?.nonce ?? null,
          status: 'running', leaseExpiresAt, updatedAt: new Date(input.now).toISOString()
        });
        result = { claimed: true, leaseExpiresAt, generation, reused: false, ...(prior?.status === 'running' ? { tookOverOrphan: true } : {}) };
      });
      return clone(result);
    },
    async heartbeat(input = {}) {
      validateInput(input);
      let renewed = false;
      storage.transactionSync(() => {
        const key = keyOf(input.missionId);
        const prior = storage.kv.get(key);
        if (!prior || prior.status !== 'running' || prior.runId !== input.runId ||
            prior.attemptId !== input.attemptId || prior.generation !== input.generation ||
            Date.parse(prior.leaseExpiresAt) <= input.now) return;
        const targetAt = Number.isSafeInteger(prior.continuationDeadlineAt)
          ? Math.min(input.now + leaseMs, prior.continuationDeadlineAt)
          : input.now + leaseMs;
        if (targetAt <= input.now) return;
        const leaseExpiresAt = new Date(targetAt).toISOString();
        storage.kv.put(key, { ...prior, leaseExpiresAt, updatedAt: new Date(input.now).toISOString() });
        renewed = true;
      });
      return { renewed };
    },
    /**
     * Reserve Mission erasure before touching dependent records. The durable
     * marker prevents a new chat run from starting while runner jobs and
     * mission-owned data are being removed. A failed erasure can be retried.
     */
    async beginErase({ missionId, now = Date.now() } = {}) {
      if (!Number.isFinite(now)) fail('MISSION_RUN_LEASE_INPUT_INVALID');
      let result;
      storage.transactionSync(() => {
        const key = keyOf(missionId);
        const prior = storage.kv.get(key);
        if (prior?.status === 'running') {
          result = { erasing: false, reason: Date.parse(prior.leaseExpiresAt) > now
            ? 'MISSION_RUN_ALREADY_ACTIVE' : 'MISSION_RUN_TERMINATION_UNPROVEN' };
          return;
        }
        if (prior?.status === 'erasing') {
          result = { erasing: true, reused: true };
          return;
        }
        storage.kv.put(key, {
          schema: 'nyaninja/mission-run-lease/v1',
          missionId, status: 'erasing', updatedAt: new Date(now).toISOString()
        });
        result = { erasing: true, reused: false };
      });
      return clone(result);
    },
    /** Forget the lease of an erased Mission. Refuses while an attempt still holds it. */
    async erase({ missionId, now = Date.now() } = {}) {
      let result;
      storage.transactionSync(() => {
        const key = keyOf(missionId);
        const prior = storage.kv.get(key);
        if (prior?.status === 'running') {
          result = { erased: false, reason: Date.parse(prior.leaseExpiresAt) > now
            ? 'MISSION_RUN_ALREADY_ACTIVE' : 'MISSION_RUN_TERMINATION_UNPROVEN' };
          return;
        }
        if (prior !== undefined) storage.kv.delete(key);
        result = { erased: true };
      });
      return result;
    },
    /**
     * A cut host may leave the Mission lease running. Continuation may settle that
     * interrupted generation as unknown only after the live host proved it is idle.
     * An expired lease alone is never enough to abandon or take over the run.
     */
    async abandonInterrupted(input = {}) {
      validateInput(input);
      if (!Number.isFinite(input.now)) fail('MISSION_RUN_LEASE_INPUT_INVALID');
      let result;
      storage.transactionSync(() => {
        const key = keyOf(input.missionId);
        const prior = storage.kv.get(key);
        if (!prior || prior.runId !== input.runId || prior.attemptId !== input.attemptId ||
            prior.generation !== input.generation) {
          result = { abandoned: false, reason: 'MISSION_CONTINUATION_PREVIOUS_RUN_FENCE_MISMATCH' };
          return;
        }
        if (prior.status === 'unknown' && prior.interrupted === true) {
          result = { abandoned: true, reused: true, status: 'unknown' };
          return;
        }
        if (prior.status !== 'running') {
          result = { abandoned: false, reason: 'MISSION_CONTINUATION_PREVIOUS_RUN_NOT_SETTLED', status: prior.status };
          return;
        }
        if (!validTakeoverProof(input.terminationProof, prior, input.missionId, input.now)) {
          result = {
            abandoned: false,
            reason: Date.parse(prior.leaseExpiresAt) > input.now
              ? 'MISSION_RUN_STILL_LIVE' : 'MISSION_RUN_TERMINATION_UNPROVEN',
            leaseExpiresAt: prior.leaseExpiresAt
          };
          return;
        }
        storage.kv.put(key, {
          ...prior, status: 'unknown', interrupted: true,
          settledAt: new Date(input.now).toISOString(),
          updatedAt: new Date(input.now).toISOString()
        });
        result = { abandoned: true, reused: false, status: 'unknown' };
      });
      return result;
    },
    async settle(input = {}) {
      validateInput(input);
      if (!['completed', 'failed', 'cancelled', 'unknown'].includes(input.status)) fail('MISSION_RUN_LEASE_SETTLEMENT_INVALID');
      let settled = false;
      storage.transactionSync(() => {
        const key = keyOf(input.missionId);
        const prior = storage.kv.get(key);
        if (!prior || prior.status !== 'running' || prior.runId !== input.runId ||
            prior.attemptId !== input.attemptId || prior.generation !== input.generation ||
            Date.parse(prior.leaseExpiresAt) <= input.now) return;
        storage.kv.put(key, {
          ...prior, status: input.status, settledAt: new Date(input.now).toISOString(),
          updatedAt: new Date(input.now).toISOString()
        });
        settled = true;
      });
      return { settled };
    },
    async assertFence(input = {}) {
      validateInput(input);
      const prior = storage.kv.get(keyOf(input.missionId));
      if (!prior || prior.status !== 'running' || prior.runId !== input.runId ||
          prior.attemptId !== input.attemptId || prior.generation !== input.generation ||
          Date.parse(prior.leaseExpiresAt) <= input.now) fail('MISSION_RUN_FENCE_REJECTED');
      return { valid: true, generation: prior.generation, leaseExpiresAt: prior.leaseExpiresAt };
    },
    // A Runner job may outlive the chat request that dispatched it. Permit only
    // the same completed generation to renew/settle that already-created task;
    // a new generation or any non-completed terminal state remains fenced out.
    async assertDeferredTaskFence(input = {}) {
      validateInput(input);
      const prior = storage.kv.get(keyOf(input.missionId));
      const sameOwner = prior && prior.missionId === input.missionId &&
        prior.runId === input.runId && prior.attemptId === input.attemptId &&
        prior.generation === input.generation;
      const active = sameOwner && prior.status === 'running' &&
        Date.parse(prior.leaseExpiresAt) > input.now;
      const completed = sameOwner && prior.status === 'completed' &&
        Number.isFinite(Date.parse(prior.settledAt));
      if (!active && !completed) fail('MISSION_RUN_DEFERRED_TASK_FENCE_REJECTED');
      return {
        valid: true, generation: prior.generation, settled: completed,
        leaseExpiresAt: prior.leaseExpiresAt ?? null
      };
    },
    async get({ missionId } = {}) {
      const row = storage.kv.get(keyOf(missionId));
      return row === undefined ? null : clone(row);
    }
  });
}

