/**
 * Per-Mission cost reservation and hard spend ceiling.
 *
 * Policy lives here, not in prompts. Before any xAI call the agent loop (or chat route)
 * must call reserveOrAbort. After a model receipt returns usage it calls reconcile.
 * The hard ceiling is absolute: once remaining budget is insufficient the run is aborted
 * with a structured receipt before the next model request is sent.
 *
 * All amounts are integer micro-USD (1e-6 USD) to avoid float issues.
 */
import { createHash } from 'node:crypto';

export const COST_CEILING_DEFAULT_MICRO_USD = 5_000_000; // $5.00
export const COST_RESERVE_PER_STEP_MICRO_USD = 150_000;   // $0.15 conservative reserve

const toMicro = usd => Math.round(Number(usd) * 1_000_000);
const fromMicro = micro => (micro / 1_000_000).toFixed(6);

export function createCostReservation({ missionId, ceilingMicroUsd = COST_CEILING_DEFAULT_MICRO_USD, journal = null } = {}) {
  if (!missionId) throw new Error('COST_RESERVATION_MISSION_REQUIRED');
  let reserved = 0;
  let spent = 0;
  const events = [];

  function emit(kind, detail) {
    const event = {
      kind,
      missionId,
      reserved,
      spent,
      remaining: Math.max(0, ceilingMicroUsd - reserved),
      detail,
      at: new Date().toISOString()
    };
    events.push(event);
    if (journal?.append) {
      journal.append({
        type: 'cost',
        kind,
        missionId,
        microUsd: detail?.microUsd ?? 0,
        reserved,
        spent,
        sha256: createHash('sha256').update(JSON.stringify(event)).digest('hex')
      });
    }
    return event;
  }

  return {
    missionId,
    ceilingMicroUsd,
    get state() { return { reserved, spent, remaining: Math.max(0, ceilingMicroUsd - reserved) }; },

    /** Call before every model request. Throws / returns abort if ceiling would be breached. */
    async reserveOrAbort(estimateMicroUsd = COST_RESERVE_PER_STEP_MICRO_USD) {
      if (reserved + estimateMicroUsd > ceilingMicroUsd) {
        const event = emit('ceiling_breach', { estimateMicroUsd, ceilingMicroUsd });
        const err = new Error('COST_CEILING_EXCEEDED');
        err.costEvent = event;
        throw err;
      }
      reserved += estimateMicroUsd;
      return emit('reserved', { microUsd: estimateMicroUsd });
    },

    /** Call after a model receipt with actual usage. Adjusts reservation to reality. */
    async reconcile(actualMicroUsd) {
      const actual = Math.max(0, Number(actualMicroUsd) || 0);
      spent += actual;
      // Release unused reserve or charge extra if under-reserved
      const delta = actual - COST_RESERVE_PER_STEP_MICRO_USD;
      reserved = Math.max(spent, reserved + delta);
      return emit('reconciled', { microUsd: actual, delta });
    },

    /** Hard abort receipt for the agent loop / Mission. */
    abortReceipt(reason = 'COST_CEILING_EXCEEDED') {
      return {
        status: 'aborted',
        reason,
        cost: this.state,
        message: `Kostnadstak nått ($${fromMicro(ceilingMicroUsd)}). Körningen stoppad innan ytterligare modell-anrop.`
      };
    },

    events
  };
}

export function parseUsageToMicroUsd(usage) {
  if (!usage) return 0;
  // Prefer provider-reported cost if present, else rough token estimate
  if (typeof usage.cost_usd === 'number') return toMicro(usage.cost_usd);
  if (typeof usage.total_tokens === 'number') return Math.round(usage.total_tokens * 3); // ~$0.003 / 1k tokens rough
  return 0;
}
