const clone = value => structuredClone(value);

/**
 * Durable Object SQLite-backed KV adapter.
 * Requires ctx.storage.kv and ctx.storage.transactionSync from a SQLite DO class.
 * Every conditional write is performed in one synchronous storage transaction.
 */
export function createDurableObjectRunnerStore({ storage, prefix = 'nyaninja:' } = {}) {
  if (typeof prefix !== 'string' || !prefix.trim() ||
      typeof storage?.transactionSync !== 'function' ||
      typeof storage?.kv?.get !== 'function' ||
      typeof storage?.kv?.put !== 'function' ||
      typeof storage?.kv?.delete !== 'function' ||
      typeof storage?.kv?.list !== 'function') {
    throw new Error('RUNNER_DURABLE_OBJECT_STORAGE_INVALID');
  }
  const keyOf = key => {
    if (typeof key !== 'string' || !key || key.length > 300) throw new Error('RUNNER_STORE_KEY_INVALID');
    return prefix + key;
  };

  return Object.freeze({
    async get(key) {
      const value = storage.kv.get(keyOf(key));
      return value === undefined ? null : clone(value);
    },
    async list(keyPrefix) {
      const entries = storage.kv.list({ prefix: keyOf(keyPrefix) });
      return Array.from(entries, ([, value]) => clone(value));
    },
    async putIfAbsent(key, value) {
      let result;
      storage.transactionSync(() => {
        const storageKey = keyOf(key);
        const existing = storage.kv.get(storageKey);
        if (existing !== undefined) {
          result = { created: false, value: clone(existing) };
          return;
        }
        storage.kv.put(storageKey, clone(value));
        result = { created: true, value: clone(value) };
      });
      return result;
    },
    async compareAndSwap(key, expectedVersion, value) {
      let swapped = false;
      storage.transactionSync(() => {
        const storageKey = keyOf(key);
        const current = storage.kv.get(storageKey);
        if (current === undefined || current.version !== expectedVersion) return;
        storage.kv.put(storageKey, clone(value));
        swapped = true;
      });
      return swapped;
    },
    async deleteIfVersion(key, expectedVersion) {
      let deleted = false;
      storage.transactionSync(() => {
        const storageKey = keyOf(key);
        const current = storage.kv.get(storageKey);
        if (current === undefined || current.version !== expectedVersion) return;
        storage.kv.delete(storageKey);
        deleted = true;
      });
      return deleted;
    }
  });
}
