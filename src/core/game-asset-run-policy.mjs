const DEFAULT_MAX_OPERATIONS_PER_RUN = 12;
const DEFAULT_MAX_FAILED_OPERATIONS_PER_RUN = 6;
const HARD_MAX_OPERATIONS_PER_RUN = 12;
const HARD_MAX_FAILED_OPERATIONS_PER_RUN = 6;
const DEFAULT_GENERATION_RESERVATION_USD = 0.08;
const DEFAULT_EDIT_RESERVATION_USD = 0.09;
const HARD_MAX_ASSET_RESERVATION_USD = 2;

function boundedInteger(value, fallback, maximum) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = typeof value === 'number'
    ? value
    : typeof value === 'string' && /^(?:0|[1-9][0-9]*)$/.test(value)
      ? Number(value)
      : NaN;
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum) {
    throw new Error('GAME_ASSET_RUN_POLICY_INVALID');
  }
  return parsed;
}

function boundedUsd(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = typeof value === 'number'
    ? value
    : typeof value === 'string' && /^(?:0|[1-9][0-9]*)(?:\\.[0-9]{1,4})?$/.test(value)
      ? Number(value)
      : NaN;
  if (!Number.isFinite(parsed) || parsed < fallback || parsed > HARD_MAX_ASSET_RESERVATION_USD) {
    throw new Error('GAME_ASSET_RUN_POLICY_INVALID');
  }
  return Number(parsed.toFixed(4));
}

/**
 * Operator-owned per-live-run asset-operation limits.
 *
 * The durable project USD budget remains the primary spend boundary. These
 * smaller limits prevent a single run from churning through repeated image
 * generation/edit calls. Values can only tighten the compiled hard ceiling;
 * model output and project files never configure this policy.
 */
export function createGameAssetRunPolicy({
  maxOperationsPerRun,
  maxFailedOperationsPerRun,
  generationReservationUsd,
  editReservationUsd
} = {}) {
  return Object.freeze({
    maxOperationsPerRun: boundedInteger(
      maxOperationsPerRun, DEFAULT_MAX_OPERATIONS_PER_RUN, HARD_MAX_OPERATIONS_PER_RUN
    ),
    maxFailedOperationsPerRun: boundedInteger(
      maxFailedOperationsPerRun, DEFAULT_MAX_FAILED_OPERATIONS_PER_RUN, HARD_MAX_FAILED_OPERATIONS_PER_RUN
    ),
    generationReservationUsd: boundedUsd(generationReservationUsd, DEFAULT_GENERATION_RESERVATION_USD),
    editReservationUsd: boundedUsd(editReservationUsd, DEFAULT_EDIT_RESERVATION_USD)
  });
}

/**
 * Invalid optional configuration disables paid asset tools for this run
 * without taking down ordinary chat or other project capabilities.
 */
export function resolveGameAssetRunPolicy(input = {}) {
  try {
    return Object.freeze({ status: 'ready', ...createGameAssetRunPolicy(input) });
  } catch {
    return Object.freeze({
      status: 'invalid',
      reason: 'GAME_ASSET_RUN_POLICY_INVALID',
      maxOperationsPerRun: DEFAULT_MAX_OPERATIONS_PER_RUN,
      maxFailedOperationsPerRun: DEFAULT_MAX_FAILED_OPERATIONS_PER_RUN,
      generationReservationUsd: DEFAULT_GENERATION_RESERVATION_USD,
      editReservationUsd: DEFAULT_EDIT_RESERVATION_USD
    });
  }
}

/**
 * Reconcile a failed operation without conflating preflight/reservation failures
 * with a failed provider attempt. A returned asset consumes its slot even if
 * later storage work fails.
 */
export function reconcileGameAssetOperationFailure({
  operationCalls,
  failedOperationCalls,
  providerRequestStarted,
  providerReturnedAsset,
  providerOutcomeUnknown = false
} = {}) {
  if (!Number.isSafeInteger(operationCalls) || operationCalls < 1 ||
      !Number.isSafeInteger(failedOperationCalls) || failedOperationCalls < 0 ||
      typeof providerRequestStarted !== 'boolean' ||
      typeof providerReturnedAsset !== 'boolean' ||
      typeof providerOutcomeUnknown !== 'boolean') {
    throw new Error('GAME_ASSET_OPERATION_STATE_INVALID');
  }
  const retainOperationSlot = providerReturnedAsset || (providerRequestStarted && providerOutcomeUnknown);
  return Object.freeze({
    operationCalls: retainOperationSlot ? operationCalls : operationCalls - 1,
    failedOperationCalls: failedOperationCalls + (providerRequestStarted && !providerReturnedAsset ? 1 : 0)
  });
}
