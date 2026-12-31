const DEFAULT_BUDGET_MICRO_USD = 10_000_000;
const DEFAULT_RESERVATION_MICRO_USD = 150_000;
const DEFAULT_TTL_MS = 15 * 60_000;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const UUID = /^[a-f0-9-]{36}$/i;
const KEY_PREFIX = 'nyaninja:mission-model-cost:v1:';

function validMicro(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000_000;
}

/**
 * Mission-scoped, transactionally reserved model spend.
 * Expired reservations are charged at their reserved amount because a crashed
 * caller cannot prove that the provider did not process its request.
 */
export function createDurableObjectMissionCostBudgetStore({
  storage, budgetMicroUsd = DEFAULT_BUDGET_MICRO_USD,
  reservationMicroUsd = DEFAULT_RESERVATION_MICRO_USD,
  reservationTtlMs = DEFAULT_TTL_MS, now = () => Date.now()
} = {}) {
  if (typeof storage?.transactionSync !== 'function' ||
      typeof storage?.kv?.get !== 'function' || typeof storage?.kv?.put !== 'function' ||
      !validMicro(budgetMicroUsd) || budgetMicroUsd < 1 ||
      !validMicro(reservationMicroUsd) || reservationMicroUsd < 1 ||
      reservationMicroUsd > budgetMicroUsd ||
      !Number.isSafeInteger(reservationTtlMs) || reservationTtlMs < 30_000 ||
      reservationTtlMs > 24 * 60 * 60_000 || typeof now !== 'function') {
    throw new Error('MISSION_COST_BUDGET_CONFIG_INVALID');
  }

  const keyFor = missionId => {
    if (typeof missionId !== 'string' || !ID.test(missionId)) throw new Error('MISSION_COST_MISSION_ID_INVALID');
    return KEY_PREFIX + missionId;
  };
  const empty = () => ({
    schema: 'nyaninja/mission-model-cost/v1',
    budgetMicroUsd, spentMicroUsd: 0, reservedMicroUsd: 0, reservations: {}
  });
  const snapshot = record => ({
    budgetMicroUsd: record.budgetMicroUsd,
    spentMicroUsd: record.spentMicroUsd,
    reservedMicroUsd: record.reservedMicroUsd,
    uncertainSpentMicroUsd: Object.values(record.reservations).reduce((sum, item) => sum + (item?.status === 'settled' && item.costSource === 'conservative_estimate' ? item.actualMicroUsd : 0), 0),
    remainingMicroUsd: Math.max(0, record.budgetMicroUsd - record.spentMicroUsd - record.reservedMicroUsd),
    exceeded: record.spentMicroUsd + record.reservedMicroUsd > record.budgetMicroUsd
  });
  const validateRecord = record => {
    if (record?.schema !== 'nyaninja/mission-model-cost/v1' ||
        !validMicro(record.budgetMicroUsd) || !validMicro(record.spentMicroUsd) ||
        !validMicro(record.reservedMicroUsd) || (record.capMicroUsd !== undefined && (!validMicro(record.capMicroUsd) || record.capMicroUsd < 1)) || !record.reservations ||
        typeof record.reservations !== 'object' || Array.isArray(record.reservations)) {
      throw new Error('MISSION_COST_BUDGET_RECORD_INVALID');
    }
    return record;
  };
  const expire = (record, timestamp) => {
    let changed = false;
    for (const reservation of Object.values(record.reservations)) {
      if (reservation?.status !== 'reserved' || !Number.isFinite(reservation.expiresAtMs) ||
          reservation.expiresAtMs > timestamp) continue;
      record.reservedMicroUsd = Math.max(0, record.reservedMicroUsd - reservation.amountMicroUsd);
      record.spentMicroUsd += reservation.amountMicroUsd;
      reservation.status = 'settled';
      reservation.actualMicroUsd = reservation.amountMicroUsd;
      reservation.costSource = 'conservative_estimate';
      reservation.outcome = 'unknown';
      reservation.reason = 'MODEL_RESERVATION_EXPIRED_OUTCOME_UNKNOWN';
      reservation.settledAt = new Date(timestamp).toISOString();
      changed = true;
    }
    return changed;
  };

  return Object.freeze({
    reserve({ missionId, reservationId, amountMicroUsd = reservationMicroUsd } = {}) {
      if (typeof reservationId !== 'string' || !UUID.test(reservationId) ||
          !validMicro(amountMicroUsd) || amountMicroUsd < 1) {
        throw new Error('MISSION_COST_RESERVATION_INVALID');
      }
      const key = keyFor(missionId);
      let result;
      storage.transactionSync(() => {
        const record = validateRecord(storage.kv.get(key) ?? empty());
        const timestamp = now();
        if (!Number.isFinite(timestamp)) throw new Error('MISSION_COST_CLOCK_INVALID');
        const expired = expire(record, timestamp);
        const existing = record.reservations[reservationId];
        if (existing) {
          if (existing.amountMicroUsd !== amountMicroUsd) throw new Error('MISSION_COST_RESERVATION_CONFLICT');
          if (expired) storage.kv.put(key, record);
          // A repeated reservation id is never a fresh authorization to dispatch.
          result = {
            reserved: false, duplicate: true,
            reason: existing.status === 'reserved' ? 'MISSION_COST_RESERVATION_DUPLICATE' : 'MISSION_COST_RESERVATION_ALREADY_SETTLED',
            budget: snapshot(record)
          };
          return;
        }
        if (record.spentMicroUsd + record.reservedMicroUsd + amountMicroUsd > record.budgetMicroUsd) {
          if (expired) storage.kv.put(key, record);
          result = { reserved: false, duplicate: false, reason: 'MISSION_COST_CEILING_EXCEEDED', budget: snapshot(record) };
          return;
        }
        record.reservations[reservationId] = {
          amountMicroUsd, status: 'reserved',
          createdAt: new Date(timestamp).toISOString(),
          expiresAt: new Date(timestamp + reservationTtlMs).toISOString(),
          expiresAtMs: timestamp + reservationTtlMs
        };
        record.reservedMicroUsd += amountMicroUsd;
        storage.kv.put(key, record);
        result = { reserved: true, duplicate: false, reason: null, budget: snapshot(record) };
      });
      return structuredClone(result);
    },

    settle({ missionId, reservationId, actualMicroUsd, costSource, outcome = 'completed' } = {}) {
      const explicitProviderCost = costSource === 'provider';
      costSource ??= 'provider';
      if (typeof reservationId !== 'string' || !UUID.test(reservationId) ||
          !validMicro(actualMicroUsd) ||
          !['provider', 'estimate', 'conservative_estimate'].includes(costSource) ||
          !['completed', 'failed', 'unknown'].includes(outcome)) {
        throw new Error('MISSION_COST_SETTLEMENT_INVALID');
      }
      const key = keyFor(missionId);
      let result;
      storage.transactionSync(() => {
        const record = validateRecord(storage.kv.get(key));
        const reservation = record.reservations[reservationId];
        if (!reservation) throw new Error('MISSION_COST_RESERVATION_NOT_FOUND');
        const timestamp = now();
        if (!Number.isFinite(timestamp)) throw new Error('MISSION_COST_CLOCK_INVALID');
        const expiredNow = reservation.status === 'reserved' && reservation.expiresAtMs <= timestamp;
        if (expiredNow) {
          expire(record, timestamp);
          storage.kv.put(key, record);
        }
        if (reservation.status === 'settled') {
          // A timeout estimate is not final provider evidence. Reconcile once,
          // including upward corrections, without releasing an unknown charge.
          if (reservation.outcome === 'unknown' &&
              reservation.costSource === 'conservative_estimate' && explicitProviderCost &&
              outcome !== 'unknown') {
            record.spentMicroUsd += actualMicroUsd - reservation.actualMicroUsd;
            reservation.actualMicroUsd = actualMicroUsd;
            reservation.costSource = costSource;
            reservation.outcome = outcome;
            reservation.reason = 'MODEL_RESERVATION_RECONCILED';
            reservation.settledAt = new Date(timestamp).toISOString();
            storage.kv.put(key, record);
            result = { settled: true, duplicate: false, budget: snapshot(record) };
            return;
          }
          result = { settled: false, duplicate: !expiredNow, ...(expiredNow ? { reason: 'MISSION_COST_RESERVATION_EXPIRED' } : {}), budget: snapshot(record) };
          return;
        }
        record.reservedMicroUsd = Math.max(0, record.reservedMicroUsd - reservation.amountMicroUsd);
        record.spentMicroUsd += actualMicroUsd;
        reservation.status = 'settled';
        reservation.actualMicroUsd = actualMicroUsd;
        reservation.costSource = costSource;
        reservation.outcome = outcome;
        reservation.settledAt = new Date(timestamp).toISOString();
        storage.kv.put(key, record);
        result = { settled: true, duplicate: false, budget: snapshot(record) };
      });
      return structuredClone(result);
    },

    // An owner may lower a Mission ceiling. The cap is durable and cannot be raised again.
    cap({ missionId, capMicroUsd } = {}) {
      if (!validMicro(capMicroUsd) || capMicroUsd < 1) throw new Error('MISSION_COST_CAP_INVALID');
      const key = keyFor(missionId);
      let result;
      storage.transactionSync(() => {
        const record = validateRecord(storage.kv.get(key) ?? empty());
        record.capMicroUsd = Math.min(record.capMicroUsd ?? capMicroUsd, capMicroUsd);
        record.budgetMicroUsd = Math.min(record.budgetMicroUsd, record.capMicroUsd);
        storage.kv.put(key, record);
        result = snapshot(record);
      });
      return structuredClone(result);
    },

    get({ missionId } = {}) {
      const key = keyFor(missionId);
      let result;
      storage.transactionSync(() => {
        const record = validateRecord(storage.kv.get(key) ?? empty());
        const timestamp = now();
        if (!Number.isFinite(timestamp)) throw new Error('MISSION_COST_CLOCK_INVALID');
        if (expire(record, timestamp)) storage.kv.put(key, record);
        result = snapshot(record);
      });
      return structuredClone(result);
    },

    // An explicit owner message may open one more bounded slice when the next
    // reservation cannot fit. Autonomous continuation never calls this.
    continueOwnerRun({ missionId, grantKey } = {}) {
      if (typeof grantKey !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{7,159}$/.test(grantKey)) {
        throw new Error('MISSION_COST_GRANT_KEY_INVALID');
      }
      const key = keyFor(missionId);
      let result;
      storage.transactionSync(() => {
        const record = validateRecord(storage.kv.get(key) ?? empty());
        const timestamp = now();
        if (!Number.isFinite(timestamp)) throw new Error('MISSION_COST_CLOCK_INVALID');
        const expired = expire(record, timestamp);
        if (record.ownerGrantKey === grantKey) {
          if (expired) storage.kv.put(key, record);
          result = { raised: false, reason: 'MISSION_COST_OWNER_GRANT_USED', budget: snapshot(record) };
          return;
        }
        // Owner continuation may migrate an older ceiling, never accumulate new slices.
        const nextBudget = Math.min(Math.max(record.budgetMicroUsd, budgetMicroUsd), record.capMicroUsd ?? Infinity);
        if (nextBudget <= record.budgetMicroUsd) {
          if (expired) storage.kv.put(key, record);
          result = { raised: false, reason: 'MISSION_COST_CEILING_CAP', budget: snapshot(record) };
          return;
        }
        record.budgetMicroUsd = nextBudget;
        record.ownerGrantKey = grantKey;
        record.ownerRunGrants = (Number.isSafeInteger(record.ownerRunGrants) ? record.ownerRunGrants : 0) + 1;
        storage.kv.put(key, record);
        result = { raised: true, reason: null, budget: snapshot(record) };
      });
      return structuredClone(result);
    }
  });
}
