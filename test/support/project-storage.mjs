/** In-memory stand-in for the DO storage API, shared across simulated restarts. */
export function projectStorage() {
  let rows = new Map();
  const kv = {
    get: key => structuredClone(rows.get(key)),
    put: (key, value) => rows.set(key, structuredClone(value)),
    delete: key => rows.delete(key),
    list({ prefix = '', startAfter = '', reverse = false, limit = Infinity } = {}) {
      const keys = [...rows.keys()].filter(key => key.startsWith(prefix) && key > startAfter).sort();
      return (reverse ? keys.reverse() : keys).slice(0,limit).map(key => [key,kv.get(key)]).values();
    }
  };
  return {
    kv, get: kv.get, delete: kv.delete, list: opts => new Map(kv.list(opts)),
    put(key, value) {
      if (typeof key === 'string') kv.put(key,value);
      else for (const [k,v] of Object.entries(key)) kv.put(k,v);
    },
    transactionSync(callback) {
      const prior = new Map(rows);
      try { return callback(); } catch (error) { rows = prior; throw error; }
    }
  };
}
