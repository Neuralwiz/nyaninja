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
      const prefixKey = keyOf(keyPrefix);
      const rows = [];
      let startAfter = null;
      for (let page = 0; page < 20; page += 1) {
        const options = { prefix: prefixKey, limit: 1000 };
        if (startAfter !== null) options.startAfter = startAfter;
        const batch = Array.from(storage.kv.list(options));
        if (batch.length === 0) break;
        rows.push(...batch);
        if (batch.length < 1000) break;
        const lastKey = batch[batch.length - 1][0];
        if (typeof lastKey !== 'string' || lastKey === startAfter) throw new Error('JOURNAL_STORE_LIST_PAGINATION_INVALID');
        startAfter = lastKey;
      }
      if (rows.length >= 20000) throw new Error('JOURNAL_STORE_LIST_LIMIT_EXCEEDED');
      return rows
        .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
        .map(([, value]) => clone(value));
    },
    /**
     * The journal stays append-only for every writer. The one exception is the owner erasing a Mission:
     * that removes the whole hash chain of each run the Mission owned (never part of a chain, never
     * another run's entries; run IDs cannot contain ':').
     */
    async eraseRun(runId) {
      if (typeof runId !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(runId)) throw new Error('JOURNAL_RUN_ID_INVALID');
      let erased = 0;
      storage.transactionSync(() => {
        const prefixKey = keyOf('run:' + runId + ':');
        let startAfter = null;
        for (let page = 0; page < 20; page += 1) {
          const options = { prefix: prefixKey, limit: 1000 };
          if (startAfter !== null) options.startAfter = startAfter;
          const batch = Array.from(storage.kv.list(options));
          if (batch.length === 0) break;
          for (const [rowKey] of batch) { storage.kv.delete(rowKey); erased += 1; }
          if (batch.length < 1000) break;
          const lastKey = batch[batch.length - 1][0];
          if (typeof lastKey !== 'string' || lastKey === startAfter) throw new Error('JOURNAL_STORE_ERASURE_PAGINATION_INVALID');
          startAfter = lastKey;
        }
      });
      return { erased };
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
