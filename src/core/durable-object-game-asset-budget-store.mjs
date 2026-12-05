const clone = value => structuredClone(value);
const KEY = 'nyaninja:game-asset-budget:v1';

function validMoney(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1_000_000;
}

/**
 * Project-scoped spend ledger. Reservations are atomic with the aggregate so
 * concurrent chat runs cannot independently spend the same remaining budget.
 */
export function createDurableObjectGameAssetBudgetStore({ storage, budgetUsd = 5 } = {}) {
  if (typeof storage?.transactionSync !== 'function' ||
      typeof storage?.kv?.get !== 'function' || typeof storage?.kv?.put !== 'function' ||
      !validMoney(budgetUsd) || budgetUsd <= 0) {
    throw new Error('GAME_ASSET_BUDGET_STORAGE_INVALID');
  }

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
        const existing = record.reservations[reservationId];
        if (existing) {
          result = { reserved: existing.status === 'reserved', duplicate: true, reason: null, budget: {
            budgetUsd: record.budgetUsd, spentUsd: record.spentUsd, reservedUsd: record.reservedUsd,
            remainingUsd: Math.max(0, record.budgetUsd - record.spentUsd - record.reservedUsd)
          }};
          return;
        }
        const remainingUsd = record.budgetUsd - record.spentUsd - record.reservedUsd;
        if (amountUsd > remainingUsd + 1e-9) {
          result = { reserved: false, duplicate: false, reason: 'GAME_ASSET_BUDGET_EXHAUSTED', budget: {
            budgetUsd: record.budgetUsd, spentUsd: record.spentUsd, reservedUsd: record.reservedUsd,
            remainingUsd: Math.max(0, remainingUsd)
          }};
          return;
        }
        record.reservations[reservationId] = {
          amountUsd, status: 'reserved', createdAt: new Date().toISOString()
        };
        record.reservedUsd = Math.round((record.reservedUsd + amountUsd) * 1e6) / 1e6;
        storage.kv.put(KEY, record);
        result = { reserved: true, duplicate: false, reason: null, budget: {
          budgetUsd: record.budgetUsd, spentUsd: record.spentUsd, reservedUsd: record.reservedUsd,
          remainingUsd: Math.max(0, record.budgetUsd - record.spentUsd - record.reservedUsd)
        }};
      });
      return clone(result);
    },

    settle({ reservationId, actualCostUsd, costSource = 'provider', outcome = 'completed' } = {}) {
      if (typeof reservationId !== 'string' || !/^[a-f0-9-]{36}$/.test(reservationId) ||
          !validMoney(actualCostUsd) || !['provider','conservative_estimate'].includes(costSource) ||
          !['completed','failed'].includes(outcome)) throw new Error('GAME_ASSET_BUDGET_SETTLEMENT_INVALID');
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
      const record = storage.kv.get(KEY) ?? {
        schema: 'nyaninja/game-asset-budget/v1', budgetUsd, spentUsd: 0, reservedUsd: 0, reservations: {}
      };
      return {
        budgetUsd: record.budgetUsd, spentUsd: record.spentUsd, reservedUsd: record.reservedUsd,
        remainingUsd: Math.max(0, record.budgetUsd - record.spentUsd - record.reservedUsd)
      };
    }
  });
}
