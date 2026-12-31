/**
 * Authoritative active-time and cost budget for one Operator run.
 * Checkpoint restore writes remaining time and spent cost back into this owner.
 */
export function createAgentRunBudget({
  policy,
  now = () => Date.now(),
  started = now()
} = {}) {
  if (!policy || typeof policy !== 'object') throw new Error('AGENT_BUDGET_POLICY_REQUIRED');
  let activeBudgetMs = policy.maxRunMs;
  let activeStartedAt = started;
  let runCostUsd = 0;
  let pausedAt = null;
  // Both limits constrain this run; zero remaining credit is a real limit.
  const effectiveCostLimit = () => {
    const limits = [];
    if (Number.isFinite(policy.maxRunCostUsd) && policy.maxRunCostUsd > 0) limits.push(policy.maxRunCostUsd);
    if (Number.isFinite(policy.remainingUsd)) limits.push(Math.max(0, policy.remainingUsd));
    return limits.length ? Math.min(...limits) : null;
  };

  return {
    remainingRunMs() {
      const elapsed = pausedAt == null ? now() - activeStartedAt : pausedAt - activeStartedAt;
      return Math.max(0, activeBudgetMs - elapsed);
    },
    restore({ remainingActiveMs = null, runCostUsd: restoredCost = null, integrity = null } = {}) {
      activeStartedAt = now();
      pausedAt = null;
      if (integrity !== 'legacy_unverified' && Number.isFinite(remainingActiveMs)) {
        activeBudgetMs = Math.max(0, Math.min(policy.maxRunMs, remainingActiveMs));
      }
      if (integrity !== 'legacy_unverified' && restoredCost !== undefined && restoredCost !== null) {
        if (!Number.isFinite(restoredCost) || restoredCost < 0) throw new Error('AGENT_CHECKPOINT_VALUE_INVALID');
        runCostUsd = restoredCost;
      }
    },
    addCost(costUsd) {
      if (Number.isFinite(costUsd) && costUsd > 0) runCostUsd += costUsd;
      return runCostUsd;
    },
    costUsd() {
      return runCostUsd;
    },
    exhaustedReason() {
      if (this.remainingRunMs() <= 0) return 'RUN_TIME_BUDGET';
      if (effectiveCostLimit() !== null && runCostUsd >= effectiveCostLimit()) return 'COST_CEILING_EXCEEDED';
      return null;
    },
    remainingUsd() {
      const limit = effectiveCostLimit();
      return limit === null ? null : Math.max(0, limit - runCostUsd);
    },
    pause() {
      if (pausedAt == null) pausedAt = now();
    },
    resume() {
      if (pausedAt == null) return 0;
      const pausedMs = Math.max(0, now() - pausedAt);
      activeStartedAt += pausedMs;
      pausedAt = null;
      return pausedMs;
    },
    excludePausedMs(pausedMs) {
      if (Number.isFinite(pausedMs) && pausedMs > 0) activeStartedAt += pausedMs;
    }
  };
}
