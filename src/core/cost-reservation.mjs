/**
 * Per-run-attempt cost reservation and hard spend ceiling.
 * The hydrated run journal restores spend and pending reservations after a Worker restart.
 * Reservations are made before provider calls and reconciled against actual usage.
 * Pending reservations remain charged when a request has an unknown outcome.
 * All amounts are integer micro-USD.
 */
import { createHash, randomUUID } from 'node:crypto';

export const COST_CEILING_DEFAULT_MICRO_USD = 5_000_000;
export const COST_RESERVE_PER_STEP_MICRO_USD = 500_000;

const toMicro = usd => Math.round(Number(usd) * 1_000_000);
const fromMicro = micro => (micro / 1_000_000).toFixed(6);

export function createCostReservation({
  missionId, ceilingMicroUsd = COST_CEILING_DEFAULT_MICRO_USD,
  journal = null, onEvent = null
} = {}) {
  if (typeof missionId !== 'string' || !missionId.trim()) throw new Error('COST_RESERVATION_MISSION_REQUIRED');
  if (!Number.isSafeInteger(ceilingMicroUsd) || ceilingMicroUsd < 1) throw new Error('COST_CEILING_INVALID');
  if (journal != null && typeof journal.append !== 'function') throw new Error('COST_JOURNAL_INVALID');
  if (onEvent != null && typeof onEvent !== 'function') throw new Error('COST_EVENT_CALLBACK_INVALID');

  let reserved = 0;
  let spent = 0;
  const pending = new Map();
  const events = [];

  async function emit(kind, detail) {
    const event = {
      kind, missionId, reserved, spent,
      remaining: Math.max(0, ceilingMicroUsd - reserved),
      pendingReservations: pending.size, detail, at: new Date().toISOString()
    };
    events.push(event);
    if (journal?.append) {
      await journal.append({
        kind: 'cost',
        name: kind,
        status: kind === 'ceiling_breach' ? 'blocked' : 'ok',
        input: { missionId, reservationId: detail?.reservationId ?? null, estimateMicroUsd: detail?.estimateMicroUsd ?? null },
        output: {
          reserved, spent, remaining: event.remaining,
          pendingReservations: pending.size, detail,
          sha256: createHash('sha256').update(JSON.stringify(event)).digest('hex')
        }
      });
    }
    try { await onEvent?.(event); } catch { /* UI telemetry must not affect spend policy. */ }
    return event;
  }

  return {
    missionId,
    ceilingMicroUsd,
    get state() {
      return { reserved, spent, remaining: Math.max(0, ceilingMicroUsd - reserved), pendingReservations: pending.size };
    },

    async hydrate(entries = []) {
      if (!Array.isArray(entries)) throw new Error('COST_JOURNAL_ENTRIES_INVALID');
      reserved = 0;
      spent = 0;
      pending.clear();
      for (const entry of entries) {
        if (entry?.kind !== 'cost' || !['reserved', 'reconciled'].includes(entry.name)) continue;
        const detail = entry.output?.detail;
        if (!detail || typeof detail !== 'object') continue;
        const id = detail.reservationId;
        if (typeof id !== 'string' || !id) continue;
        if (entry.name === 'reserved') {
          const amount = detail.microUsd;
          if (!Number.isSafeInteger(amount) || amount < 1 || pending.has(id)) throw new Error('COST_JOURNAL_RECEIPT_INVALID');
          pending.set(id, amount);
          reserved += amount;
        } else {
          const estimate = pending.get(id);
          const actual = detail.microUsd;
          if (estimate === undefined || !Number.isSafeInteger(actual) || actual < 0) throw new Error('COST_JOURNAL_RECEIPT_INVALID');
          pending.delete(id);
          spent += actual;
          reserved = Math.max(spent, reserved - estimate + actual);
        }
      }
      return this.state;
    },

    async reserveOrAbort(estimateMicroUsd = COST_RESERVE_PER_STEP_MICRO_USD) {
      if (!Number.isSafeInteger(estimateMicroUsd) || estimateMicroUsd < 1) throw new Error('COST_RESERVATION_AMOUNT_INVALID');
      if (reserved + estimateMicroUsd > ceilingMicroUsd) {
        const event = await emit('ceiling_breach', { estimateMicroUsd, ceilingMicroUsd });
        const error = new Error('COST_CEILING_EXCEEDED');
        error.code = 'COST_CEILING_EXCEEDED';
        error.costEvent = event;
        throw error;
      }
      const reservationId = randomUUID();
      pending.set(reservationId, estimateMicroUsd);
      reserved += estimateMicroUsd;
      return { ...(await emit('reserved', { microUsd: estimateMicroUsd, reservationId })), reservationId };
    },

    async reconcile(actualMicroUsd, reservationId = null) {
      const actual = Number(actualMicroUsd);
      if (!Number.isSafeInteger(actual) || actual < 0) throw new Error('COST_RECONCILIATION_AMOUNT_INVALID');
      const id = reservationId ?? pending.keys().next().value;
      const estimate = pending.get(id);
      if (!id || estimate === undefined) throw new Error('COST_RESERVATION_NOT_FOUND');
      pending.delete(id);
      spent += actual;
      reserved = Math.max(spent, reserved - estimate + actual);
      return emit('reconciled', { microUsd: actual, delta: actual - estimate, reservationId: id });
    },

    abortReceipt(reason = 'COST_CEILING_EXCEEDED') {
      return {
        status: 'aborted', reason, cost: this.state,
        message: `Kostnadstak nått ($${fromMicro(ceilingMicroUsd)}). Körningen stoppad innan ytterligare modell-anrop.`
      };
    },

    events
  };
}

export function parseUsageToMicroUsd(usage) {
  if (!usage) return 0;
  if (typeof usage.cost_usd === 'number' && Number.isFinite(usage.cost_usd) && usage.cost_usd >= 0) return toMicro(usage.cost_usd);
  if (typeof usage.total_tokens === 'number' && Number.isSafeInteger(usage.total_tokens) && usage.total_tokens >= 0) {
    return Math.round(usage.total_tokens * 3);
  }
  return 0;
}
