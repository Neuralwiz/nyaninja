/**
 * Derived incremental index over authoritative memory sources.
 * The index is rebuildable from journals, project records, workspace files and
 * related stores. It is never a competing source of truth.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const INCREMENTAL_INDEX_SCHEMA = 'nyaninja/incremental-memory-index/v1';
export const MEMORY_TYPES = Object.freeze([
  'conversation', 'project', 'source', 'mission', 'method', 'association', 'self_model'
]);
export const INDEX_STATUSES = Object.freeze(['active', 'needs_reverification', 'tombstoned']);

const SHA256 = /^[a-f0-9]{64}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,191}$/;
const MEMORY_TYPE = new Set(MEMORY_TYPES);
const LIST_PAGE = 1000;
const fail = code => { throw new Error(code); };
const clone = value => structuredClone(value);
const digestValue = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const digestText = value => createHash('sha256').update(String(value ?? '')).digest('hex');

export function createMemoryIndexStorage() {
  let rows = new Map();
  return {
    kv: {
      get(key) {
        const value = rows.get(key);
        return value === undefined ? undefined : structuredClone(value);
      },
      put(key, value) { rows.set(key, structuredClone(value)); },
      delete(key) { return rows.delete(key); },
      list({ prefix = '', limit = null, startAfter = null } = {}) {
        let entries = [...rows.entries()]
          .filter(([key]) => key.startsWith(prefix))
          .sort(([left], [right]) => left.localeCompare(right));
        if (typeof startAfter === 'string') entries = entries.filter(([key]) => key > startAfter);
        if (Number.isSafeInteger(limit) && limit >= 0) entries = entries.slice(0, limit);
        return entries.map(([key, value]) => [key, structuredClone(value)])[Symbol.iterator]();
      }
    },
    transactionSync(callback) {
      const before = new Map([...rows.entries()].map(([key, value]) => [key, structuredClone(value)]));
      try { return callback(); } catch (error) {
        rows = before;
        throw error;
      }
    }
  };
}

function validateStorage(storage) {
  if (typeof storage?.transactionSync !== 'function' ||
      typeof storage?.kv?.get !== 'function' ||
      typeof storage?.kv?.put !== 'function' ||
      typeof storage?.kv?.delete !== 'function' ||
      typeof storage?.kv?.list !== 'function') {
    fail('INCREMENTAL_INDEX_STORAGE_INVALID');
  }
}

function listPrefix(storage, prefix) {
  const rows = [];
  let startAfter = null;
  for (let page = 0; page < 256; page += 1) {
    const options = { prefix, limit: LIST_PAGE };
    if (startAfter !== null) options.startAfter = startAfter;
    const batch = Array.from(storage.kv.list(options));
    if (!batch.length) break;
    rows.push(...batch);
    // Some test fakes ignore limit/startAfter and return the full prefix.
    if (batch.length !== LIST_PAGE) break;
    const lastKey = batch[batch.length - 1]?.[0];
    if (typeof lastKey !== 'string' || lastKey === startAfter) break;
    startAfter = lastKey;
  }
  return rows;
}

function requireId(value, code) {
  if (typeof value !== 'string' || !ID.test(value)) fail(code);
  return value;
}

function requireDigest(value, code) {
  if (typeof value !== 'string' || !SHA256.test(value)) fail(code);
  return value;
}

function requireRevision(value) {
  if (!Number.isSafeInteger(value) || value < 1) fail('INCREMENTAL_INDEX_REVISION_INVALID');
  return value;
}

function normalizeDependencies(dependencies) {
  if (dependencies == null) return [];
  if (!Array.isArray(dependencies) || dependencies.length > 64) fail('INCREMENTAL_INDEX_DEPENDENCIES_INVALID');
  return dependencies.map(item => {
    if (!item || typeof item !== 'object') fail('INCREMENTAL_INDEX_DEPENDENCY_INVALID');
    return {
      id: requireId(item.id, 'INCREMENTAL_INDEX_DEPENDENCY_ID_INVALID'),
      digest: item.digest == null ? null : requireDigest(item.digest, 'INCREMENTAL_INDEX_DEPENDENCY_DIGEST_INVALID'),
      revision: item.revision == null ? null : requireRevision(item.revision)
    };
  }).sort((left, right) => left.id.localeCompare(right.id));
}

function normalizeChange(change, fallbackSeq) {
  if (!change || typeof change !== 'object') fail('INCREMENTAL_INDEX_CHANGE_INVALID');
  const op = change.op == null || change.op === 'upsert' ? 'upsert' : change.op === 'delete' ? 'delete' : null;
  if (!op) fail('INCREMENTAL_INDEX_OP_INVALID');
  const memoryType = MEMORY_TYPE.has(change.memoryType) ? change.memoryType : null;
  if (!memoryType) fail('INCREMENTAL_INDEX_MEMORY_TYPE_INVALID');
  const id = requireId(change.id, 'INCREMENTAL_INDEX_ID_INVALID');
  const revision = requireRevision(change.revision);
  const seq = Number.isSafeInteger(change.seq) && change.seq > 0 ? change.seq : fallbackSeq;
  const digest = op === 'delete'
    ? (change.digest == null ? digestText('tombstone:' + memoryType + ':' + id + ':' + revision) : requireDigest(change.digest, 'INCREMENTAL_INDEX_DIGEST_INVALID'))
    : requireDigest(change.digest, 'INCREMENTAL_INDEX_DIGEST_INVALID');
  return {
    op, memoryType, id, revision, seq, digest,
    payload: op === 'upsert' ? clone(change.payload ?? null) : null,
    dependencies: normalizeDependencies(change.dependencies),
    text: typeof change.text === 'string' ? change.text.slice(0, 4_000) : '',
    authority: ['owner', 'verified', 'receipt', 'source', 'unverified', 'model'].includes(change.authority)
      ? change.authority : 'unverified',
    fromAuthoritativeRebuild: change.fromAuthoritativeRebuild === true
  };
}

function entryKey(prefix, memoryType, id) { return prefix + 'entry:' + memoryType + ':' + id; }
function tombstoneKey(prefix, memoryType, id) { return prefix + 'tombstone:' + memoryType + ':' + id; }
function depKey(prefix, upstreamId, dependentType, dependentId) {
  return prefix + 'dep:' + upstreamId + ':' + dependentType + ':' + dependentId;
}
function reverseDepPrefix(prefix, dependentType, dependentId) {
  return prefix + 'revdep:' + dependentType + ':' + dependentId + ':';
}

function emptyCheckpoint() {
  return {
    schema: INCREMENTAL_INDEX_SCHEMA,
    generation: 0,
    lastSeq: 0,
    applied: 0,
    reused: 0,
    invalidated: 0,
    tombstoned: 0,
    sourceDigest: digestValue({ empty: true }),
    updatedAt: null
  };
}

function snapshotBody(entries, tombstones) {
  return {
    entries: entries
      .map(entry => ({
        memoryType: entry.memoryType, id: entry.id, revision: entry.revision,
        digest: entry.digest, status: entry.status, dependencies: entry.dependencies
      }))
      .sort((left, right) => (left.memoryType + ':' + left.id).localeCompare(right.memoryType + ':' + right.id)),
    tombstones: tombstones
      .map(item => ({ memoryType: item.memoryType, id: item.id, revision: item.revision, digest: item.digest }))
      .sort((left, right) => (left.memoryType + ':' + left.id).localeCompare(right.memoryType + ':' + right.id))
  };
}

/**
 * @param {{ storage: object, prefix?: string, now?: () => number }} options
 */
export function createIncrementalMemoryIndex({
  storage,
  prefix = 'nyaninja:memory-index:',
  now = () => Date.now()
} = {}) {
  validateStorage(storage);
  if (typeof prefix !== 'string' || !prefix.trim() || prefix.length > 180) fail('INCREMENTAL_INDEX_PREFIX_INVALID');

  const checkpointKey = prefix + 'checkpoint';
  const batchKey = prefix + 'batch';

  const readCheckpoint = () => storage.kv.get(checkpointKey) ?? emptyCheckpoint();

  const readEntries = () => listPrefix(storage, prefix + 'entry:')
    .map(([, value]) => value)
    .filter(value => value?.schema === INCREMENTAL_INDEX_SCHEMA);

  const readTombstones = () => listPrefix(storage, prefix + 'tombstone:')
    .map(([, value]) => value)
    .filter(value => value?.schema === INCREMENTAL_INDEX_SCHEMA);

  const dependentsOf = upstreamId => listPrefix(storage, prefix + 'dep:' + upstreamId + ':')
    .map(([, value]) => value)
    .filter(Boolean);

  const clearDependencies = (memoryType, id) => {
    for (const [key] of listPrefix(storage, reverseDepPrefix(prefix, memoryType, id))) {
      const upstreamId = key.slice(reverseDepPrefix(prefix, memoryType, id).length);
      storage.kv.delete(key);
      storage.kv.delete(depKey(prefix, upstreamId, memoryType, id));
    }
  };

  const writeDependencies = (memoryType, id, dependencies) => {
    clearDependencies(memoryType, id);
    for (const dependency of dependencies) {
      storage.kv.put(depKey(prefix, dependency.id, memoryType, id), {
        upstreamId: dependency.id, memoryType, id,
        digest: dependency.digest, revision: dependency.revision
      });
      storage.kv.put(reverseDepPrefix(prefix, memoryType, id) + dependency.id, dependency.id);
    }
  };

  const markDependents = (upstreamId, reason) => {
    let invalidated = 0;
    const queue = [upstreamId];
    const seen = new Set();
    while (queue.length) {
      const current = queue.shift();
      if (seen.has(current)) continue;
      seen.add(current);
      for (const edge of dependentsOf(current)) {
        const key = entryKey(prefix, edge.memoryType, edge.id);
        const entry = storage.kv.get(key);
        if (!entry || entry.status === 'tombstoned') continue;
        if (entry.status !== 'needs_reverification') {
          storage.kv.put(key, {
            ...entry,
            status: 'needs_reverification',
            invalidationReason: reason,
            updatedAt: new Date(now()).toISOString()
          });
          invalidated += 1;
        }
        queue.push(edge.id);
      }
    }
    return invalidated;
  };

  const applyOne = (change, stats) => {
    const current = storage.kv.get(entryKey(prefix, change.memoryType, change.id));
    const tombstone = storage.kv.get(tombstoneKey(prefix, change.memoryType, change.id));

    if (change.seq <= (stats.lastSeqApplied ?? 0) && current && current.digest === change.digest &&
        current.revision === change.revision && change.op === 'upsert') {
      stats.reused += 1;
      return;
    }

    if (tombstone && change.revision <= tombstone.revision) {
      stats.rejected += 1;
      return;
    }
    if (tombstone && change.op === 'upsert' && change.fromAuthoritativeRebuild !== true &&
        change.revision <= tombstone.revision) {
      stats.rejected += 1;
      return;
    }
    if (current && change.revision < current.revision) {
      stats.rejected += 1;
      return;
    }
    if (current && change.revision === current.revision && current.digest === change.digest &&
        change.op === 'upsert' && current.status === 'active') {
      stats.reused += 1;
      return;
    }

    if (change.op === 'delete') {
      const tomb = {
        schema: INCREMENTAL_INDEX_SCHEMA,
        memoryType: change.memoryType,
        id: change.id,
        revision: change.revision,
        digest: change.digest,
        deletedAt: new Date(now()).toISOString()
      };
      storage.kv.put(tombstoneKey(prefix, change.memoryType, change.id), tomb);
      if (current) storage.kv.delete(entryKey(prefix, change.memoryType, change.id));
      clearDependencies(change.memoryType, change.id);
      stats.tombstoned += 1;
      stats.invalidated += markDependents(change.id, 'upstream_deleted');
      return;
    }

    if (tombstone && change.revision > tombstone.revision && change.fromAuthoritativeRebuild === true) {
      storage.kv.delete(tombstoneKey(prefix, change.memoryType, change.id));
    } else if (tombstone) {
      stats.rejected += 1;
      return;
    }

    const dependenciesUnchanged = current &&
      canonicalJson(current.dependencies ?? []) === canonicalJson(change.dependencies) &&
      current.digest === change.digest &&
      current.revision === change.revision;
    if (dependenciesUnchanged && current.status === 'active') {
      stats.reused += 1;
      return;
    }

    const entry = {
      schema: INCREMENTAL_INDEX_SCHEMA,
      memoryType: change.memoryType,
      id: change.id,
      revision: change.revision,
      digest: change.digest,
      status: 'active',
      payload: change.payload,
      dependencies: change.dependencies,
      text: change.text,
      authority: change.authority,
      tokenEstimate: Math.ceil((change.text || canonicalJson(change.payload ?? {})).length / 4),
      updatedAt: new Date(now()).toISOString()
    };
    storage.kv.put(entryKey(prefix, change.memoryType, change.id), entry);
    writeDependencies(change.memoryType, change.id, change.dependencies);
    stats.applied += 1;
    if (current && (current.digest !== change.digest || current.revision !== change.revision)) {
      stats.invalidated += markDependents(change.id, 'upstream_changed');
    }
  };

  const writeCheckpoint = (checkpoint) => {
    storage.kv.put(checkpointKey, checkpoint);
  };

  return Object.freeze({
    schema: INCREMENTAL_INDEX_SCHEMA,

    checkpoint() { return clone(readCheckpoint()); },

    snapshot() {
      const entries = readEntries();
      const tombstones = readTombstones();
      const body = snapshotBody(entries, tombstones);
      return {
        schema: INCREMENTAL_INDEX_SCHEMA,
        digest: digestValue(body),
        entries: clone(entries),
        tombstones: clone(tombstones),
        checkpoint: clone(readCheckpoint())
      };
    },

    applyChanges(changes, { batchSize = 64, interruptAfter = null } = {}) {
      if (!Array.isArray(changes)) fail('INCREMENTAL_INDEX_CHANGES_INVALID');
      const normalized = changes.map((change, index) => normalizeChange(change, index + 1));
      const stats = {
        applied: 0, reused: 0, rejected: 0, invalidated: 0, tombstoned: 0,
        writes: 0, lastSeqApplied: readCheckpoint().lastSeq
      };
      let processed = 0;
      for (let offset = 0; offset < normalized.length; offset += batchSize) {
        const batch = normalized.slice(offset, offset + batchSize);
        const batchStats = { applied: 0, reused: 0, rejected: 0, invalidated: 0, tombstoned: 0 };
        try {
          storage.transactionSync(() => {
            const checkpoint = readCheckpoint();
            stats.lastSeqApplied = checkpoint.lastSeq;
            for (const change of batch) {
              if (change.seq <= checkpoint.lastSeq) {
                const current = storage.kv.get(entryKey(prefix, change.memoryType, change.id));
                const tombstone = storage.kv.get(tombstoneKey(prefix, change.memoryType, change.id));
                if ((current && current.revision >= change.revision) ||
                    (tombstone && tombstone.revision >= change.revision)) {
                  batchStats.reused += 1;
                  continue;
                }
              }
              applyOne(change, batchStats);
              processed += 1;
              if (interruptAfter != null && processed >= interruptAfter) {
                fail('INCREMENTAL_INDEX_INTERRUPTED');
              }
            }
            const lastSeq = Math.max(checkpoint.lastSeq, batch.at(-1)?.seq ?? checkpoint.lastSeq);
            const snapshot = snapshotBody(readEntries(), readTombstones());
            writeCheckpoint({
              schema: INCREMENTAL_INDEX_SCHEMA,
              generation: checkpoint.generation + 1,
              lastSeq,
              applied: (checkpoint.applied ?? 0) + batchStats.applied,
              reused: (checkpoint.reused ?? 0) + batchStats.reused,
              invalidated: (checkpoint.invalidated ?? 0) + batchStats.invalidated,
              tombstoned: (checkpoint.tombstoned ?? 0) + batchStats.tombstoned,
              sourceDigest: digestValue(snapshot),
              updatedAt: new Date(now()).toISOString()
            });
            storage.kv.delete(batchKey);
          });
        } catch (error) {
          if (error?.message === 'INCREMENTAL_INDEX_INTERRUPTED') {
            storage.kv.put(batchKey, {
              schema: INCREMENTAL_INDEX_SCHEMA,
              interrupted: true,
              processed,
              lastSeq: readCheckpoint().lastSeq
            });
          }
          throw error;
        }
        stats.applied += batchStats.applied;
        stats.reused += batchStats.reused;
        stats.rejected += batchStats.rejected;
        stats.invalidated += batchStats.invalidated;
        stats.tombstoned += batchStats.tombstoned;
      }
      return { ...stats, checkpoint: clone(readCheckpoint()) };
    },

    resume(changes, options = {}) {
      const pending = storage.kv.get(batchKey);
      const checkpoint = readCheckpoint();
      const remaining = (Array.isArray(changes) ? changes : [])
        .filter(change => !Number.isSafeInteger(change?.seq) || change.seq > checkpoint.lastSeq);
      const result = this.applyChanges(remaining, options);
      return { ...result, resumedFrom: pending?.lastSeq ?? checkpoint.lastSeq };
    },

    rebuildFromSources(sources) {
      if (!Array.isArray(sources)) fail('INCREMENTAL_INDEX_SOURCES_INVALID');
      storage.transactionSync(() => {
        for (const [key] of listPrefix(storage, prefix)) storage.kv.delete(key);
      });
      const changes = sources.map((source, index) => ({
        ...source,
        op: source.op ?? (source.deleted === true ? 'delete' : 'upsert'),
        seq: source.seq ?? index + 1,
        fromAuthoritativeRebuild: true
      }));
      return this.applyChanges(changes, { batchSize: Math.max(1, changes.length) });
    },

    recall({ memoryType = null, query = '', limit = 20, includeInvalidated = false } = {}) {
      const needle = String(query ?? '').trim().toLocaleLowerCase('sv');
      const rows = readEntries()
        .filter(entry => (!memoryType || entry.memoryType === memoryType) &&
          (includeInvalidated || entry.status === 'active'))
        .map(entry => {
          const haystack = String(entry.text || canonicalJson(entry.payload ?? {})).toLocaleLowerCase('sv');
          const matched = !needle || haystack.includes(needle);
          return { entry, matched };
        })
        .filter(item => item.matched)
        .sort((left, right) => {
          const rank = authority => ({ owner: 0, verified: 1, receipt: 2, source: 3, unverified: 4, model: 5 }[authority] ?? 9);
          return rank(left.entry.authority) - rank(right.entry.authority) ||
            right.entry.revision - left.entry.revision;
        })
        .slice(0, Math.max(1, Math.min(10_000, limit)));
      return rows.map(item => clone(item.entry));
    },

    get(memoryType, id) {
      const tombstone = storage.kv.get(tombstoneKey(prefix, memoryType, id));
      if (tombstone) return { status: 'tombstoned', tombstone: clone(tombstone) };
      const entry = storage.kv.get(entryKey(prefix, memoryType, id));
      return entry ? clone(entry) : null;
    }
  });
}

export function sourceDigestOf(records) {
  return digestValue((Array.isArray(records) ? records : []).map(record => ({
    id: record.id, revision: record.revision, digest: record.digest, deleted: record.deleted === true
  })));
}

export function estimateTokens(text) {
  return Math.ceil(String(text ?? '').length / 4);
}
