const DEFAULT_BUDGET_MICRO_USD = 5_000_000;
const DEFAULT_RESERVATION_MICRO_USD = 150_000;
const DEFAULT_TTL_MS = 15 * 60_000;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const UUID = /^[a-f0-9-]{36}$/i;
const BOT_ID = /^[a-z][a-z0-9_-]{1,63}$/;
const KEY_PREFIX = 'nyaninja:mission-model-cost:v1:';

function validMicro(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000_000;
}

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
  const workerKeyFor = ({ workerId, workerVersion, workerBudgetMicroUsd } = {}) => {
    if (workerId === undefined && workerVersion === undefined && workerBudgetMicroUsd === undefined) return null;
    if (typeof workerId !== 'string' || !BOT_ID.test(workerId) ||
        typeof workerVersion !== 'string' || !workerVersion.trim() || workerVersion.length > 64 ||
        !validMicro(workerBudgetMicroUsd) || workerBudgetMicroUsd < 1) throw new Error('MISSION_COST_BOT_BUDGET_INVALID');
    return encodeURIComponent(workerId) + '@' + encodeURIComponent(workerVersion);
  };
  const empty = () => ({
    schema: 'nyaninja/mission-model-cost/v1', budgetMicroUsd,
    spentMicroUsd: 0, reservedMicroUsd: 0, reservations: {}, botTotals: {}
  });
  const snapshot = record => ({
    budgetMicroUsd: record.budgetMicroUsd,
    spentMicroUsd: record.spentMicroUsd,
    reservedMicroUsd: record.reservedMicroUsd,
    remainingMicroUsd: Math.max(0, record.budgetMicroUsd - record.spentMicroUsd - record.reservedMicroUsd),
    exceeded: record.spentMicroUsd + record.reservedMicroUsd > record.budgetMicroUsd,
    botBudgets: Object.fromEntries(Object.entries(record.botTotals ?? {}).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => [key, {
      budgetMicroUsd: value.budgetMicroUsd, spentMicroUsd: value.spentMicroUsd,
      reservedMicroUsd: value.reservedMicroUsd,
      remainingMicroUsd: Math.max(0, value.budgetMicroUsd - value.spentMicroUsd - value.reservedMicroUsd),
      exceeded: value.spentMicroUsd + value.reservedMicroUsd > value.budgetMicroUsd
    }]))
  });
  const validateRecord = record => {
    if (record?.schema !== 'nyaninja/mission-model-cost/v1' ||
        !validMicro(record.budgetMicroUsd) || !validMicro(record.spentMicroUsd) ||
        !validMicro(record.reservedMicroUsd) || !record.reservations ||
        typeof record.reservations !== 'object' || Array.isArray(record.reservations) ||
        (record.botTotals !== undefined && (!record.botTotals || typeof record.botTotals !== 'object' || Array.isArray(record.botTotals)))) {
      throw new Error('MISSION_COST_BUDGET_RECORD_INVALID');
    }
    record.botTotals ??= {};
    for (const [key, value] of Object.entries(record.botTotals)) {
      if (!key || !value || typeof value !== 'object' || Array.isArray(value) ||
          !validMicro(value.budgetMicroUsd) || value.budgetMicroUsd < 1 ||
          !validMicro(value.spentMicroUsd) || !validMicro(value.reservedMicroUsd)) throw new Error('MISSION_COST_BUDGET_RECORD_INVALID');
    }
    return record;
  };
  const botTotalsFor = (record, workerKey, workerBudgetMicroUsd) => {
    const current = record.botTotals[workerKey] ?? { budgetMicroUsd: workerBudgetMicroUsd, spentMicroUsd: 0, reservedMicroUsd: 0 };
    if (current.budgetMicroUsd !== workerBudgetMicroUsd) throw new Error('MISSION_COST_BOT_BUDGET_CONFLICT');
    return current;
  };
  const charge = (record, reservation, actualMicroUsd, timestamp, costSource, outcome, reason = null) => {
    record.reservedMicroUsd = Math.max(0, record.reservedMicroUsd - reservation.amountMicroUsd);
    record.spentMicroUsd += actualMicroUsd;
    if (reservation.workerKey) {
      const totals = botTotalsFor(record, reservation.workerKey, reservation.workerBudgetMicroUsd);
      totals.reservedMicroUsd = Math.max(0, totals.reservedMicroUsd - reservation.amountMicroUsd);
      totals.spentMicroUsd += actualMicroUsd;
      record.botTotals[reservation.workerKey] = totals;
    }
    reservation.status = 'settled';
    reservation.actualMicroUsd = actualMicroUsd;
    reservation.costSource = costSource;
    reservation.outcome = outcome;
    if (reason) reservation.reason = reason;
    reservation.settledAt = new Date(timestamp).toISOString();
  };
  const expire = (record, timestamp) => {
    let changed = false;
    for (const reservation of Object.values(record.reservations)) {
      if (reservation?.status !== 'reserved' || !Number.isFinite(reservation.expiresAtMs) || reservation.expiresAtMs > timestamp) continue;
      charge(record, reservation, reservation.amountMicroUsd, timestamp, 'conservative_estimate', 'unknown',
        'MODEL_RESERVATION_EXPIRED_OUTCOME_UNKNOWN');
      changed = true;
    }
    return changed;
  };

  return Object.freeze({
    reserve({ missionId, reservationId, amountMicroUsd = reservationMicroUsd, workerId, workerVersion, workerBudgetMicroUsd } = {}) {
      if (typeof reservationId !== 'string' || !UUID.test(reservationId) ||
          !validMicro(amountMicroUsd) || amountMicroUsd < 1 || amountMicroUsd > budgetMicroUsd) throw new Error('MISSION_COST_RESERVATION_INVALID');
      const workerKey = workerKeyFor({ workerId, workerVersion, workerBudgetMicroUsd });
      if (workerKey && amountMicroUsd > workerBudgetMicroUsd) {
        return { reserved: false, duplicate: false, reason: 'MISSION_COST_BOT_RESERVATION_EXCEEDS_BUDGET' };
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
          if (existing.amountMicroUsd !== amountMicroUsd || (existing.workerKey ?? null) !== workerKey ||
              (workerKey && existing.workerBudgetMicroUsd !== workerBudgetMicroUsd)) throw new Error('MISSION_COST_RESERVATION_CONFLICT');
          if (expired) storage.kv.put(key, record);
          result = { reserved: existing.status === 'reserved', duplicate: true,
            reason: existing.status === 'reserved' ? null : 'MISSION_COST_RESERVATION_ALREADY_SETTLED', budget: snapshot(record) };
          return;
        }
        if (record.spentMicroUsd + record.reservedMicroUsd + amountMicroUsd > record.budgetMicroUsd) {
          if (expired) storage.kv.put(key, record);
          result = { reserved: false, duplicate: false, reason: 'MISSION_COST_CEILING_EXCEEDED', budget: snapshot(record) };
          return;
        }
        let botTotals = null;
        if (workerKey) {
          botTotals = botTotalsFor(record, workerKey, workerBudgetMicroUsd);
          if (botTotals.spentMicroUsd + botTotals.reservedMicroUsd + amountMicroUsd > botTotals.budgetMicroUsd) {
            if (expired) storage.kv.put(key, record);
            result = { reserved: false, duplicate: false, reason: 'MISSION_COST_BOT_CEILING_EXCEEDED', budget: snapshot(record) };
            return;
          }
        }
        record.reservations[reservationId] = {
          amountMicroUsd, status: 'reserved', ...(workerKey ? { workerKey, workerBudgetMicroUsd } : {}),
          createdAt: new Date(timestamp).toISOString(),
          expiresAt: new Date(timestamp + reservationTtlMs).toISOString(),
          expiresAtMs: timestamp + reservationTtlMs
        };
        record.reservedMicroUsd += amountMicroUsd;
        if (workerKey) {
          botTotals.reservedMicroUsd += amountMicroUsd;
          record.botTotals[workerKey] = botTotals;
        }
        storage.kv.put(key, record);
        result = { reserved: true, duplicate: false, reason: null, budget: snapshot(record) };
      });
      return structuredClone(result);
    },

    settle({ missionId, reservationId, actualMicroUsd, costSource = 'provider', outcome = 'completed', workerId, workerVersion, workerBudgetMicroUsd } = {}) {
      if (typeof reservationId !== 'string' || !UUID.test(reservationId) || !validMicro(actualMicroUsd) ||
          !['provider', 'estimate', 'conservative_estimate'].includes(costSource) ||
          !['completed', 'failed', 'unknown'].includes(outcome)) throw new Error('MISSION_COST_SETTLEMENT_INVALID');
      const workerKey = workerKeyFor({ workerId, workerVersion, workerBudgetMicroUsd });
      const key = keyFor(missionId);
      let result;
      storage.transactionSync(() => {
        const record = validateRecord(storage.kv.get(key));
        const reservation = record.reservations[reservationId];
        if (!reservation) throw new Error('MISSION_COST_RESERVATION_NOT_FOUND');
        if ((reservation.workerKey ?? null) !== workerKey ||
            (workerKey && reservation.workerBudgetMicroUsd !== workerBudgetMicroUsd)) throw new Error('MISSION_COST_RESERVATION_WORKER_MISMATCH');
        const timestamp = now();
        if (!Number.isFinite(timestamp)) throw new Error('MISSION_COST_CLOCK_INVALID');
        if (reservation.status === 'settled') {
          result = { settled: false, duplicate: true, budget: snapshot(record) };
          return;
        }
        if (reservation.expiresAtMs <= timestamp) {
          expire(record, timestamp);
          storage.kv.put(key, record);
          result = { settled: false, duplicate: false, reason: 'MISSION_COST_RESERVATION_EXPIRED', budget: snapshot(record) };
          return;
        }
        charge(record, reservation, actualMicroUsd, timestamp, costSource, outcome);
        storage.kv.put(key, record);
        result = { settled: true, duplicate: false, budget: snapshot(record) };
      });
      return structuredClone(result);
    },

    get({ missionId, workerId, workerVersion, workerBudgetMicroUsd } = {}) {
      const workerKey = workerKeyFor({ workerId, workerVersion, workerBudgetMicroUsd });
      const key = keyFor(missionId);
      let result;
      storage.transactionSync(() => {
        const record = validateRecord(storage.kv.get(key) ?? empty());
        const timestamp = now();
        if (!Number.isFinite(timestamp)) throw new Error('MISSION_COST_CLOCK_INVALID');
        if (expire(record, timestamp)) storage.kv.put(key, record);
        result = snapshot(record);
        if (workerKey) result.selectedBotBudget = result.botBudgets[workerKey] ?? {
          budgetMicroUsd: workerBudgetMicroUsd, spentMicroUsd: 0, reservedMicroUsd: 0,
          remainingMicroUsd: workerBudgetMicroUsd, exceeded: false
        };
      });
      return structuredClone(result);
    }
  });
}