/**
 * Shared in-flight budget and in-memory source cache for GitHub inspection.
 * A cache hit is never permission. Authorization is rechecked by the caller
 * before any cached private or public source is returned.
 */

export const MAX_PARALLEL_SOURCE_READS = 4;
export const MAX_SOURCE_CACHE_ENTRIES = 64;

export function createSourceReadBudget({ maxParallel = MAX_PARALLEL_SOURCE_READS } = {}) {
  if (!Number.isSafeInteger(maxParallel) || maxParallel < 1 || maxParallel > 16) {
    throw new Error('SOURCE_READ_BUDGET_INVALID');
  }
  let active = 0;
  let maxObserved = 0;
  const waiting = [];
  const run = async task => {
    while (active >= maxParallel) await new Promise(resolve => waiting.push(resolve));
    active += 1;
    maxObserved = Math.max(maxObserved, active);
    try {
      return await task();
    } finally {
      active -= 1;
      waiting.shift()?.();
    }
  };
  return Object.freeze({
    maxParallel,
    run,
    snapshot: () => Object.freeze({ active, waiting: waiting.length, maxObserved, maxParallel })
  });
}

export function rememberSourceCache(cache, key, value, limit = MAX_SOURCE_CACHE_ENTRIES) {
  if (!cache) return;
  if (cache.size >= limit && !cache.has(key)) {
    cache.delete(cache.keys().next().value);
  }
  cache.set(key, value);
}

const sourceCacheFlights = new WeakMap();

export function withCacheFlight(cache, key, load) {
  if (!cache) return Promise.resolve().then(load).then(value => ({ value, coalesced: false }));
  let flights = sourceCacheFlights.get(cache);
  if (!flights) {
    flights = new Map();
    sourceCacheFlights.set(cache, flights);
  }
  if (flights.has(key)) {
    return flights.get(key).then(value => ({ value, coalesced: true }));
  }
  const pending = Promise.resolve().then(load).finally(() => flights.delete(key));
  flights.set(key, pending);
  return pending.then(value => ({ value, coalesced: false }));
}

export function sourceCacheScope({ projectId = null, accountId = null, visibility = 'public' } = {}) {
  const project = typeof projectId === 'string' && projectId ? projectId : 'unscoped';
  const account = typeof accountId === 'string' && accountId ? accountId : 'none';
  return project + ':' + visibility + ':' + account;
}
