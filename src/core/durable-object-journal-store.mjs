const clone = value => structuredClone(value);

function validateStorage(storage) {
  if (typeof storage?.transactionSync !== 'function' ||
      typeof storage?.kv?.get !== 'function' ||
      typeof storage?.kv?.put !== 'function' ||
      typeof storage?.kv?.list !== 'function') {
    throw new Error('JOURNAL_DURABLE_OBJECT_STORAGE_INVALID');
  }
}

/**
 * Append-only RunJournal adapter over a SQLite-backed Durable Object KV store.
 * A separate prefix keeps journal receipts isolated from runner job state.
 */
export function createDurableObjectJournalStore({
  storage,
  prefix = 'nyaninja:journal:'
} = {}) {
  validateStorage(storage);
  if (typeof prefix !== 'string' || !prefix.trim() || prefix.length > 180) {
    throw new Error('JOURNAL_DURABLE_OBJECT_PREFIX_INVALID');
  }

  const keyOf = key => {
    if (typeof key !== 'string' || !key || key.length > 300) {
      throw new Error('JOURNAL_STORE_KEY_INVALID');
    }
    return prefix + key;
  };

  return Object.freeze({
    async append(key, value) {
      storage.transactionSync(() => {
        const storageKey = keyOf(key);
        if (storage.kv.get(storageKey) !== undefined) throw new Error('JOURNAL_APPEND_ONLY');
        storage.kv.put(storageKey, clone(value));
      });
    },
    async list(keyPrefix) {
      const entries = storage.kv.list({ prefix: keyOf(keyPrefix) });
      return [...entries.entries()]
        .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
        .map(([, value]) => clone(value));
    }
  });
}

/** Remote adapter for a RepairCoordinator Durable Object stub. */
export function createRemoteDurableObjectJournalStore({ coordinator } = {}) {
  if (typeof coordinator?.appendJournalEntry !== 'function' ||
      typeof coordinator?.listJournalEntries !== 'function') {
    throw new Error('JOURNAL_DURABLE_OBJECT_COORDINATOR_INVALID');
  }
  return Object.freeze({
    async append(key, value) {
      return coordinator.appendJournalEntry({ key, value });
    },
    async list(prefix) {
      return coordinator.listJournalEntries({ prefix });
    }
  });
}
