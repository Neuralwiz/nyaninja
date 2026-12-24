import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { verifyResearchExperimentWorkEstimate } from './research-experiment-work-estimator.mjs';

const DEFAULT_BUDGET_WORK_UNITS = 25_000_000;
const DEFAULT_TTL_MS = 15 * 60_000;
const DEFAULT_MAX_RESERVATIONS = 2048;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const UUID = /^[a-f0-9-]{36}$/i;
const HASH = /^[a-f0-9]{64}$/;
const KEY_PREFIX = 'nyaninja:mission-compute-work:v1:';
const fail = code => { throw new Error(code); };
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const validUnits = value => Number.isSafeInteger(value) && value >= 0;

function normalizeFence(fence) {
  if (!fence || typeof fence !== 'object' || Array.isArray(fence)) fail('MISSION_WORK_FENCE_INVALID');
  for (const key of ['projectId', 'missionId', 'runId', 'attemptId']) {
    if (typeof fence[key] !== 'string' || !ID.test(fence[key])) fail('MISSION_WORK_FENCE_INVALID');
  }
  if (!Number.isSafeInteger(fence.generation) || fence.generation < 1 || !HASH.test(fence.planDigest ?? '')) {
    fail('MISSION_WORK_FENCE_INVALID');
  }
  return {
    projectId: fence.projectId, missionId: fence.missionId, runId: fence.runId,
    attemptId: fence.attemptId, generation: fence.generation, planDigest: fence.planDigest
  };
}

/**
 * Mission-scoped deterministic compute/work admission ledger.
 * Deliberately separate from model-cost accounting (micro-USD).
 *
 * A reservation is bound to the exact Mission run fence and a verified work
 * estimate. Expired reservations are conservatively charged at their reserved
 * amount with outcome "unknown": a crashed worker cannot prove it did no work.
 */
export function createDurableObjectMissionWorkBudgetStore({
  storage, budgetWorkUnits = DEFAULT_BUDGET_WORK_UNITS,
  reservationTtlMs = DEFAULT_TTL_MS, maxReservations = DEFAULT_MAX_RESERVATIONS,
  now = () => Date.now()
} = {}) {
  if (typeof storage?.transactionSync !== 'function' ||
      typeof storage?.kv?.get !== 'function' || typeof storage?.kv?.put !== 'function' ||
      !validUnits(budgetWorkUnits) || budgetWorkUnits < 1 ||
      !Number.isSafeInteger(reservationTtlMs) || reservationTtlMs < 30_000 ||
      reservationTtlMs > 24 * 60 * 60_000 ||
      !Number.isSafeInteger(maxReservations) || maxReservations < 1 || maxReservations > 10_000 ||
      typeof now !== 'function') {
    fail('MISSION_WORK_BUDGET_CONFIG_INVALID');
  }

  const keyFor = (projectId, missionId) => {
    if (typeof projectId !== 'string' || !ID.test(projectId) ||
        typeof missionId !== 'string' || !ID.test(missionId)) fail('MISSION_WORK_SCOPE_INVALID');
    return KEY_PREFIX + digest({ projectId, missionId });
  };
  const empty = () => ({
    schema: 'nyaninja/mission-compute-work/v1',
    budgetWorkUnits, spentWorkUnits: 0, reservedWorkUnits: 0, reservations: {}
  });
  const snapshot = record => ({
    budgetWorkUnits: record.budgetWorkUnits,
    spentWorkUnits: record.spentWorkUnits,
    reservedWorkUnits: record.reservedWorkUnits,
    remainingWorkUnits: Math.max(0, record.budgetWorkUnits - record.spentWorkUnits - record.reservedWorkUnits),
    exceeded: record.spentWorkUnits + record.reservedWorkUnits > record.budgetWorkUnits
  });
  const validateRecord = record => {
    if (record?.schema !== 'nyaninja/mission-compute-work/v1' ||
        !validUnits(record.budgetWorkUnits) || record.budgetWorkUnits < 1 ||
        !validUnits(record.spentWorkUnits) || !validUnits(record.reservedWorkUnits) ||
        !record.reservations || typeof record.reservations !== 'object' || Array.isArray(record.reservations)) {
      fail('MISSION_WORK_BUDGET_RECORD_INVALID');
    }
    let spent = 0, reserved = 0;
    for (const reservation of Object.values(record.reservations)) {
      if (!reservation || !validUnits(reservation.amountWorkUnits) ||
          !['reserved', 'settled'].includes(reservation.status)) fail('MISSION_WORK_BUDGET_RECORD_INVALID');
      if (reservation.status === 'reserved') reserved += reservation.amountWorkUnits;
      else {
        if (!validUnits(reservation.chargedWorkUnits) ||
            !['completed', 'failed', 'unknown'].includes(reservation.outcome)) fail('MISSION_WORK_BUDGET_RECORD_INVALID');
        spent += reservation.chargedWorkUnits;
      }
      if (!Number.isSafeInteger(spent) || !Number.isSafeInteger(reserved)) fail('MISSION_WORK_BUDGET_RECORD_INVALID');
    }
    if (spent !== record.spentWorkUnits || reserved !== record.reservedWorkUnits) {
      fail('MISSION_WORK_BUDGET_RECORD_INVALID');
    }
    return record;
  };
  const expire = (record, timestamp) => {
    let changed = false;
    for (const reservation of Object.values(record.reservations)) {
      if (reservation.status !== 'reserved' || !Number.isFinite(reservation.expiresAtMs) ||
          reservation.expiresAtMs > timestamp) continue;
      if (!Number.isSafeInteger(record.spentWorkUnits + reservation.amountWorkUnits)) {
        fail('MISSION_WORK_BUDGET_COUNTER_OVERFLOW');
      }
      record.reservedWorkUnits -= reservation.amountWorkUnits;
      record.spentWorkUnits += reservation.amountWorkUnits;
      reservation.status = 'settled';
      reservation.chargedWorkUnits = reservation.amountWorkUnits;
      reservation.outcome = 'unknown';
      reservation.settlementReason = 'MISSION_WORK_RESERVATION_EXPIRED_OUTCOME_UNKNOWN';
      reservation.settledAt = new Date(timestamp).toISOString();
      reservation.settlementDigest = digest({
        reservationId: reservation.reservationId,
        chargedWorkUnits: reservation.chargedWorkUnits,
        outcome: reservation.outcome
      });
      changed = true;
    }
    return changed;
  };
  const sameReservation = (existing, fence, estimate) =>
    existing.projectId === fence.projectId && existing.missionId === fence.missionId &&
    existing.runId === fence.runId && existing.attemptId === fence.attemptId &&
    existing.generation === fence.generation && existing.planDigest === fence.planDigest &&
    existing.adapterId === estimate.adapterId &&
    existing.estimateDigest === estimate.estimateDigest &&
    existing.amountWorkUnits === estimate.workUnits;

  return Object.freeze({
    reserve({ fence: rawFence, reservationId, estimate } = {}) {
      const fence = normalizeFence(rawFence);
      if (typeof reservationId !== 'string' || !UUID.test(reservationId)) fail('MISSION_WORK_RESERVATION_INVALID');
      if (!verifyResearchExperimentWorkEstimate(estimate)) fail('MISSION_WORK_ESTIMATE_INVALID');
      const key = keyFor(fence.projectId, fence.missionId);
      let result;
      storage.transactionSync(() => {
        const record = validateRecord(storage.kv.get(key) ?? empty());
        const timestamp = now();
        if (!Number.isFinite(timestamp)) fail('MISSION_WORK_CLOCK_INVALID');
        const expired = expire(record, timestamp);
        const existing = record.reservations[reservationId];
        if (existing) {
          if (!sameReservation(existing, fence, estimate)) fail('MISSION_WORK_RESERVATION_CONFLICT');
          if (expired) storage.kv.put(key, record);
          result = {
            reserved: existing.status === 'reserved', duplicate: true,
            reason: existing.status === 'reserved' ? null : 'MISSION_WORK_RESERVATION_ALREADY_SETTLED',
            budget: snapshot(record)
          };
          return;
        }
        if (Object.keys(record.reservations).length >= maxReservations) {
          if (expired) storage.kv.put(key, record);
          result = { reserved: false, duplicate: false, reason: 'MISSION_WORK_RESERVATION_CAP_REACHED', budget: snapshot(record) };
          return;
        }
        if (record.spentWorkUnits + record.reservedWorkUnits + estimate.workUnits > record.budgetWorkUnits) {
          if (expired) storage.kv.put(key, record);
          result = { reserved: false, duplicate: false, reason: 'MISSION_WORK_CEILING_EXCEEDED', budget: snapshot(record) };
          return;
        }
        record.reservations[reservationId] = {
          reservationId, projectId: fence.projectId, missionId: fence.missionId,
          runId: fence.runId, attemptId: fence.attemptId, generation: fence.generation,
          planDigest: fence.planDigest, adapterId: estimate.adapterId,
          estimateDigest: estimate.estimateDigest, amountWorkUnits: estimate.workUnits,
          status: 'reserved', createdAt: new Date(timestamp).toISOString(),
          expiresAt: new Date(timestamp + reservationTtlMs).toISOString(),
          expiresAtMs: timestamp + reservationTtlMs
        };
        record.reservedWorkUnits += estimate.workUnits;
        storage.kv.put(key, record);
        result = { reserved: true, duplicate: false, reason: null, budget: snapshot(record) };
      });
      return structuredClone(result);
    },

    settle({ fence: rawFence, reservationId, actualWorkUnits, outcome = 'completed' } = {}) {
      const fence = normalizeFence(rawFence);
      if (typeof reservationId !== 'string' || !UUID.test(reservationId) ||
          !['completed', 'failed', 'unknown'].includes(outcome) ||
          (actualWorkUnits !== undefined && !validUnits(actualWorkUnits)) ||
          (outcome !== 'unknown' && actualWorkUnits === undefined)) {
        fail('MISSION_WORK_SETTLEMENT_INVALID');
      }
      const key = keyFor(fence.projectId, fence.missionId);
      let result;
      storage.transactionSync(() => {
        const record = validateRecord(storage.kv.get(key));
        const reservation = record.reservations[reservationId];
        if (!reservation) fail('MISSION_WORK_RESERVATION_NOT_FOUND');
        if (!sameReservation(reservation, fence, {
          adapterId: reservation.adapterId, estimateDigest: reservation.estimateDigest,
          workUnits: reservation.amountWorkUnits
        })) fail('MISSION_WORK_RESERVATION_FENCE_MISMATCH');
        const timestamp = now();
        if (!Number.isFinite(timestamp)) fail('MISSION_WORK_CLOCK_INVALID');
        if (reservation.status === 'settled') {
          const requestedCharge = outcome === 'unknown'
            ? Math.max(reservation.amountWorkUnits, actualWorkUnits ?? 0) : actualWorkUnits;
          const requestedDigest = digest({ reservationId, chargedWorkUnits: requestedCharge, outcome });
          if (reservation.settlementDigest !== requestedDigest) fail('MISSION_WORK_SETTLEMENT_CONFLICT');
          result = { settled: false, duplicate: true, budget: snapshot(record) };
          return;
        }
        if (reservation.expiresAtMs <= timestamp) {
          expire(record, timestamp);
          storage.kv.put(key, record);
          result = { settled: false, duplicate: false, reason: 'MISSION_WORK_RESERVATION_EXPIRED', budget: snapshot(record) };
          return;
        }
        const chargedWorkUnits = outcome === 'unknown'
          ? Math.max(reservation.amountWorkUnits, actualWorkUnits ?? 0) : actualWorkUnits;
        if (!Number.isSafeInteger(record.spentWorkUnits + chargedWorkUnits)) {
          fail('MISSION_WORK_BUDGET_COUNTER_OVERFLOW');
        }
        record.reservedWorkUnits -= reservation.amountWorkUnits;
        record.spentWorkUnits += chargedWorkUnits;
        reservation.status = 'settled';
        reservation.chargedWorkUnits = chargedWorkUnits;
        reservation.outcome = outcome;
        reservation.settledAt = new Date(timestamp).toISOString();
        reservation.settlementDigest = digest({ reservationId, chargedWorkUnits, outcome });
        if (chargedWorkUnits > reservation.amountWorkUnits) {
          reservation.settlementReason = 'MISSION_WORK_ACTUAL_EXCEEDED_RESERVATION';
        }
        storage.kv.put(key, record);
        result = {
          settled: true, duplicate: false,
          overrun: chargedWorkUnits > reservation.amountWorkUnits,
          budget: snapshot(record)
        };
      });
      return structuredClone(result);
    },

    get({ projectId, missionId } = {}) {
      const key = keyFor(projectId, missionId);
      let result;
      storage.transactionSync(() => {
        const record = validateRecord(storage.kv.get(key) ?? empty());
        const timestamp = now();
        if (!Number.isFinite(timestamp)) fail('MISSION_WORK_CLOCK_INVALID');
        if (expire(record, timestamp)) storage.kv.put(key, record);
        result = snapshot(record);
      });
      return structuredClone(result);
    }
  });
}
