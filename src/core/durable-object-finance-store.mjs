const PREFIX = 'nyaninja:finance:';
const fail = code => { throw new Error(code); };
const clone = value => structuredClone(value);

export function createDurableObjectFinanceStore({ storage, prefix = PREFIX } = {}) {
  if (typeof storage?.kv?.get !== 'function' || typeof storage?.kv?.put !== 'function') {
    fail('FINANCE_STORE_INVALID');
  }
  const key = prefix + 'state';
  const empty = () => ({
    schema: 'nyaninja/finance-state/v1',
    watch: { enabled: false, intervalMs: 900_000, updatedAt: null },
    review: null,
    history: []
  });
  const load = () => {
    const current = storage.kv.get(key);
    if (!current) return empty();
    if (current.schema !== 'nyaninja/finance-state/v1') fail('FINANCE_STATE_INVALID');
    return clone(current);
  };
  const save = state => { storage.kv.put(key, clone(state)); return clone(state); };

  return Object.freeze({
    async get() { return load(); },
    async setWatch({ enabled, intervalMs = 900_000, now = new Date().toISOString() } = {}) {
      if (enabled !== true && enabled !== false) fail('FINANCE_WATCH_INVALID');
      if (!Number.isSafeInteger(intervalMs) || intervalMs < 60_000 || intervalMs > 86_400_000) fail('FINANCE_WATCH_INTERVAL_INVALID');
      const state = load();
      state.watch = { enabled, intervalMs, updatedAt: now };
      return save(state);
    },
    async saveReview(review) {
      if (!review || review.schema !== 'nyaninja/finance-review/v1' || typeof review.reviewDigest !== 'string') {
        fail('FINANCE_REVIEW_INVALID');
      }
      const state = load();
      state.review = clone(review);
      state.history = [{
        reviewDigest: review.reviewDigest,
        reviewedAt: review.reviewedAt,
        workspaceRevision: review.workspaceRevision ?? null,
        findings: review.metrics?.findings ?? 0,
        attention: review.metrics?.attention ?? 0
      }, ...state.history.filter(item => item.reviewDigest !== review.reviewDigest)].slice(0, 12);
      return save(state);
    }
  });
}
