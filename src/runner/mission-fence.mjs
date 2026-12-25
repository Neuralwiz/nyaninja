/** Runner adapter over the core Mission fence. Settlement-specific rejection stays here. */
export { assertExpectedMissionFence } from '../core/mission-fence.mjs';

/** Only an explicit stale-generation rejection is terminal during deferred settlement. */
export function isDeferredTaskFenceRejection(error) {
  return error?.message === 'MISSION_RUN_DEFERRED_TASK_FENCE_REJECTED';
}
