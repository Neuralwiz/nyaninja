const clone = value => structuredClone(value);
const KEY = 'nyaninja:game-asset-budget:v1';

function validMoney(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1_000_000;
}

/**
 * Project-scoped spend ledger. Reservations are atomic with the aggregate so
 * concurrent chat runs cannot independently spend the same remaining budget.
 */
export function createDurableObjectGameAssetBudgetStore({
  storage, budgetUsd = 5, now = () => Date.now(), reservationTtlMs = 10 * 60_000
} = {}) {
  if (typeof storage?.transactionSync !== 'function' ||
      typeof storage?.kv?.get !== 'function' || typeof storage?.kv?.put !== 'function' ||
      !validMoney(budgetUsd) || typeof now !== 'function' ||
      !Number.isSafeInteger(reservationTtlMs) || reservationTtlMs < 90_000 || reservationTtlMs > 24 * 60 * 60_000) {
    throw new Error('GAME_ASSET_BUDGET_STORAGE_INVALID');
  }

  const expireUnknownReservations = (record, timestamp) => {
    let changed = false;
    for (const reservation of Object.values(record.reservations)) {
      const createdAtMs = Number.isFinite(reservation?.createdAtMs)
        ? reservation.createdAtMs : Date.parse(reservation?.createdAt ?? '');
      if (!reservation || reservation.status !== 'reserved' ||
          !Number.isFinite(createdAtMs) || timestamp - createdAtMs < reservationTtlMs) continue;
      record.reservedUsd = Math.max(0, Math.round((record.reservedUsd - reservation.amountUsd) * 1e6) / 1e6);
      record.spentUsd = Math.round((record.spentUsd + reservation.amountUsd) * 1e6) / 1e6;
      reservation.status = 'settled';
      reservation.actualCostUsd = reservation.amountUsd;
      reservation.costSource = 'conservative_estimate';
      reservation.outcome = 'unknown';
      reservation.settlementReason = 'RESERVATION_EXPIRED_OUTCOME_UNKNOWN';
      reservation.settledAt = new Date(timestamp).toISOString();
      changed = true;
    }
    return changed;
  };

  const budgetSnapshot = record => ({
    budgetUsd: record.budgetUsd, spentUsd: record.spentUsd, reservedUsd: record.reservedUsd,
    remainingUsd: Math.max(0, record.budgetUsd - record.spentUsd - record.reservedUsd),
    exceeded: record.spentUsd + record.reservedUsd > record.budgetUsd + 1e-9
  });

  return Object.freeze({
    reserve({ reservationId, amountUsd } = {}) {
      if (typeof reservationId !== 'string' || !/^[a-f0-9-]{36}$/.test(reservationId) ||
          !validMoney(amountUsd) || amountUsd <= 0) throw new Error('GAME_ASSET_BUDGET_RESERVATION_INVALID');
      let result;
      storage.transactionSync(() => {
        const record = storage.kv.get(KEY) ?? {
          schema: 'nyaninja/game-asset-budget/v1',
          budgetUsd,
          spentUsd: 0,
          reservedUsd: 0,
          reservations: {}
        };
        if (record.schema !== 'nyaninja/game-asset-budget/v1' ||
            !validMoney(record.budgetUsd) || !validMoney(record.spentUsd) ||
            !validMoney(record.reservedUsd) || !record.reservations ||
            typeof record.reservations !== 'object' || Array.isArray(record.reservations)) {
          throw new Error('GAME_ASSET_BUDGET_RECORD_INVALID');
        }
        const timestamp = now();
        if (!Number.isFinite(timestamp)) throw new Error('GAME_ASSET_BUDGET_CLOCK_INVALID');
        const expired = expireUnknownReservations(record, timestamp);
        const existing = record.reservations[reservationId];
        if (existing) {
          if (expired) storage.kv.put(KEY, record);
          result = { reserved: false, duplicate: true, reason: existing.status === 'reserved' ? 'GAME_ASSET_BUDGET_RESERVATION_DUPLICATE' : 'GAME_ASSET_BUDGET_RESERVATION_ALREADY_SETTLED', budget: {
            budgetUsd: record.budgetUsd, spentUsd: record.spentUsd, reservedUsd: record.reservedUsd,
            remainingUsd: Math.max(0, record.budgetUsd - record.spentUsd - record.reservedUsd)
          }};
          return;
        }
        const remainingUsd = record.budgetUsd - record.spentUsd - record.reservedUsd;
        if (amountUsd > remainingUsd + 1e-9) {
          if (expired) storage.kv.put(KEY, record);
          result = { reserved: false, duplicate: false, reason: 'GAME_ASSET_BUDGET_EXHAUSTED', budget: {
            budgetUsd: record.budgetUsd, spentUsd: record.spentUsd, reservedUsd: record.reservedUsd,
            remainingUsd: Math.max(0, remainingUsd)
          }};
          return;
        }
        record.reservations[reservationId] = {
          amountUsd, status: 'reserved', createdAt: new Date(timestamp).toISOString(),
          createdAtMs: timestamp, expiresAt: new Date(timestamp + reservationTtlMs).toISOString()
        };
        record.reservedUsd = Math.round((record.reservedUsd + amountUsd) * 1e6) / 1e6;
        result = { reserved: true, duplicate: false, reason: null, budget: {
          budgetUsd: record.budgetUsd, spentUsd: record.spentUsd, reservedUsd: record.reservedUsd,
          remainingUsd: Math.max(0, record.budgetUsd - record.spentUsd - record.reservedUsd)
        }};
        storage.kv.put(KEY, record);
      });
      return clone(result);
    },

    settle({ reservationId, actualCostUsd, costSource = 'provider', outcome = 'completed' } = {}) {
      if (typeof reservationId !== 'string' || !/^[a-f0-9-]{36}$/.test(reservationId) ||
          !validMoney(actualCostUsd) || !['provider','conservative_estimate'].includes(costSource) ||
          !['completed','failed','unknown'].includes(outcome)) throw new Error('GAME_ASSET_BUDGET_SETTLEMENT_INVALID');
      let result;
      storage.transactionSync(() => {
        const record = storage.kv.get(KEY);
        const reservation = record?.reservations?.[reservationId];
        if (!record || record.schema !== 'nyaninja/game-asset-budget/v1' || !reservation) {
          throw new Error('GAME_ASSET_BUDGET_RESERVATION_NOT_FOUND');
        }
        if (reservation.status === 'settled') {
          result = { settled: false, duplicate: true, budget: {
            budgetUsd: record.budgetUsd, spentUsd: record.spentUsd, reservedUsd: record.reservedUsd,
            remainingUsd: Math.max(0, record.budgetUsd - record.spentUsd - record.reservedUsd)
          }};
          return;
        }
        record.reservedUsd = Math.max(0, Math.round((record.reservedUsd - reservation.amountUsd) * 1e6) / 1e6);
        record.spentUsd = Math.round((record.spentUsd + actualCostUsd) * 1e6) / 1e6;
        reservation.status = 'settled';
        reservation.actualCostUsd = actualCostUsd;
        reservation.costSource = costSource;
        reservation.outcome = outcome;
        reservation.settledAt = new Date().toISOString();
        storage.kv.put(KEY, record);
        result = { settled: true, duplicate: false, budget: {
          budgetUsd: record.budgetUsd, spentUsd: record.spentUsd, reservedUsd: record.reservedUsd,
          remainingUsd: Math.max(0, record.budgetUsd - record.spentUsd - record.reservedUsd),
          exceeded: record.spentUsd + record.reservedUsd > record.budgetUsd + 1e-9
        }};
      });
      return clone(result);
    },

    get() {
      let snapshot;
      storage.transactionSync(() => {
        const record = storage.kv.get(KEY) ?? {
          schema: 'nyaninja/game-asset-budget/v1', budgetUsd, spentUsd: 0, reservedUsd: 0, reservations: {}
        };
        const timestamp = now();
        if (!Number.isFinite(timestamp)) throw new Error('GAME_ASSET_BUDGET_CLOCK_INVALID');
        if (expireUnknownReservations(record, timestamp)) storage.kv.put(KEY, record);
        snapshot = budgetSnapshot(record);
      });
      return clone(snapshot);
    }
  });
}
