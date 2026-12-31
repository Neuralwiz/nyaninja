import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const CHUNK = 48 * 1024;
const MAX_CHUNKS = 16;

function encodeUpdate(value) {
  try { return { value: validateValue(value) }; }
  catch (error) {
    if (error.message !== 'AGENT_IDEMPOTENCY_VALUE_TOO_LARGE' ||
        value.status !== 'completed' || value.output === undefined) throw error;
    const { output, ...header } = value;
    validateValue(header);
    let json = null;
    try { json = JSON.stringify(output); } catch { json = null; }
    const portable = typeof json === 'string' && json.length > 0;
    const bytes = portable ? new TextEncoder().encode(json) : new TextEncoder().encode(String(json ?? ''));
    // A completed observation must stay completed. Keep the record bounded and
    // retain a digest when the payload cannot be stored in full.
    if (!portable || bytes.length > CHUNK * MAX_CHUNKS) {
      return { value: { ...header, outputOmitted: true, outputBytes: bytes.length, outputDigest: digest(bytes) } };
    }
    if (!isDeepStrictEqual(JSON.parse(json), output)) {
      return { value: { ...header, outputOmitted: true, outputBytes: bytes.length, outputDigest: digest(bytes) } };
    }
    return { value: header, bytes, payload: { count: Math.ceil(bytes.length / CHUNK), sha: digest(bytes) } };
  }
}

const clone = value => structuredClone(value);
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const MAX_VALUE_BYTES = 64 * 1024;

function validateStorage(storage) {
  if (typeof storage?.transactionSync !== 'function' ||
      typeof storage?.kv?.get !== 'function' ||
      typeof storage?.kv?.put !== 'function') {
    throw new Error('AGENT_IDEMPOTENCY_DURABLE_STORAGE_INVALID');
  }
}

function validateKey(key) {
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(key)) {
    throw new Error('AGENT_IDEMPOTENCY_KEY_INVALID');
  }
  return key;
}

function validateValue(value) {
  if (!isRecord(value) || typeof value.status !== 'string' || value.status.length > 40) {
    throw new Error('AGENT_IDEMPOTENCY_VALUE_INVALID');
  }
  if (value.status === 'started' &&
      (typeof value.executionId !== 'string' || !value.executionId.trim() || value.executionId.length > 160 ||
       typeof value.leaseExpiresAt !== 'string' || !Number.isFinite(Date.parse(value.leaseExpiresAt)))) {
    throw new Error('AGENT_IDEMPOTENCY_EXECUTION_LEASE_INVALID');
  }
  if (value.executionId !== undefined &&
      (typeof value.executionId !== 'string' || !value.executionId.trim() || value.executionId.length > 160)) {
    throw new Error('AGENT_IDEMPOTENCY_EXECUTION_INVALID');
  }
  // Keep DO records bounded and JSON-portable across runtime restarts.
  let serialized;
  try {
    structuredClone(value);
    serialized = JSON.stringify(value);
  } catch {
    throw new Error('AGENT_IDEMPOTENCY_VALUE_INVALID');
  }
  if (typeof serialized !== 'string' || new TextEncoder().encode(serialized).byteLength > MAX_VALUE_BYTES) {
    throw new Error('AGENT_IDEMPOTENCY_VALUE_TOO_LARGE');
  }
  return value;
}

/**
 * Crash-safe tool-call idempotency in the existing per-project SQLite DO.
 * The internal version is advanced inside transactionSync; callers never choose it.
 */
export function createDurableObjectAgentIdempotencyStore({
  storage,
  prefix = 'nyaninja:agent-idempotency:'
} = {}) {
  validateStorage(storage);
  if (typeof prefix !== 'string' || !prefix.trim() || prefix.length > 180) {
    throw new Error('AGENT_IDEMPOTENCY_PREFIX_INVALID');
  }
  const keyOf = key => prefix + validateKey(key);

  return Object.freeze({
    async get(key) {
      const row = storage.kv.get(keyOf(key));
      if (!row?.payload) return row === undefined ? null : clone(row.value);
      const { count, sha } = row.payload;
      const corrupt = () => { throw new Error('AGENT_IDEMPOTENCY_RECORD_CORRUPT'); };
      if (!Number.isInteger(count) || count < 1 || count > MAX_CHUNKS) corrupt();
      const bytes = new Uint8Array(count * CHUNK);
      let length = 0;
      for (let i = 0; i < count; i++) {
        const part = storage.kv.get(keyOf(key) + ':output:' + i);
        if (!(part instanceof Uint8Array) || part.length > CHUNK) corrupt();
        bytes.set(part, length);
        length += part.length;
      }
      const data = bytes.subarray(0, length);
      if (digest(data) !== sha) corrupt();
      return { ...clone(row.value), output: JSON.parse(new TextDecoder().decode(data)) };
    },
    async create(key, value) {
      validateValue(value);
      storage.transactionSync(() => {
        const storageKey = keyOf(key);
        if (storage.kv.get(storageKey) !== undefined) {
          throw new Error('IDEMPOTENCY_ALREADY_EXISTS');
        }
        storage.kv.put(storageKey, { version: 1, value: clone(value) });
      });
    },
    async update(key, value) {
      const encoded = encodeUpdate(value);
      storage.transactionSync(() => {
        const storageKey = keyOf(key);
        const current = storage.kv.get(storageKey);
        if (current === undefined) throw new Error('IDEMPOTENCY_NOT_FOUND');
        if (!Number.isSafeInteger(current.version) || current.version < 1 || !isRecord(current.value)) {
          throw new Error('AGENT_IDEMPOTENCY_RECORD_CORRUPT');
        }
        const pendingHold = ['pending_approval', 'pending_input'].includes(current.value.status) &&
          value.status === 'started' && typeof value.executionId === 'string' && value.executionId.trim();
        const recoveredRetry = current.value.status === 'failed' &&
          current.value.reconciliation?.status === 'not_applied' &&
          value.status === 'started' && typeof value.executionId === 'string' && value.executionId.trim();
        const readTimeoutRetry = current.value.status === 'unknown' &&
          current.value.recoveryReason === 'READ_TIMEOUT_RETRYABLE' &&
          (!Number.isSafeInteger(current.value.readRetries) || current.value.readRetries < 1) &&
          value.status === 'started' && typeof value.executionId === 'string' && value.executionId.trim();
        if (!pendingHold && !recoveredRetry && !readTimeoutRetry && (typeof current.value.executionId !== 'string' ||
            current.value.executionId !== value.executionId)) {
          throw new Error('AGENT_IDEMPOTENCY_EXECUTION_MISMATCH');
        }
        const recoveryAlreadyApplied = current.value.status === 'unknown' && value.status === 'unknown';
        const evidenceBackedCompletion = current.value.status === 'unknown' && value.status === 'completed' &&
          isRecord(value.reconciliation) && value.reconciliation.status === 'completed' &&
          isRecord(value.reconciliation.evidence) && Object.keys(value.reconciliation.evidence).length > 0 &&
          Object.prototype.hasOwnProperty.call(value, 'output');
        const evidenceBackedAbsence = current.value.status === 'unknown' && value.status === 'failed' &&
          isRecord(value.reconciliation) && value.reconciliation.status === 'not_applied' &&
          isRecord(value.reconciliation.evidence) && Object.keys(value.reconciliation.evidence).length > 0;
        const holdAgain = current.value.status === 'started' &&
          ['pending_approval', 'pending_input'].includes(value.status) &&
          current.value.executionId === value.executionId;
        if (!pendingHold && !holdAgain && !recoveryAlreadyApplied && !evidenceBackedCompletion &&
            !evidenceBackedAbsence && !recoveredRetry && !readTimeoutRetry &&
            (current.value.status !== 'started' ||
             !['completed', 'unknown', 'failed', 'cancelled', 'blocked'].includes(value.status))) {
          throw new Error('AGENT_IDEMPOTENCY_TRANSITION_DENIED');
        }
        if (recoveryAlreadyApplied) return;
        // The manifest and all parts commit atomically after lease validation.
        if (encoded.payload) {
          for (let i = 0; i < encoded.payload.count; i++) {
            storage.kv.put(storageKey + ':output:' + i, encoded.bytes.slice(i * CHUNK, (i + 1) * CHUNK));
          }
        }
        storage.kv.put(storageKey, {
          version: current.version + 1,
          ...(encoded.payload ? { payload: encoded.payload } : {}),
          value: clone(encoded.value)
        });
      });
    },
    /** Owner erasure: tool-call records of the given runs (records written before runId was stored stay). */
    async eraseRuns(runIds) {
      const runs = new Set((Array.isArray(runIds) ? runIds : []).filter(id => typeof id === 'string' && id));
      let erased = 0;
      if (!runs.size) return { erased };
      storage.transactionSync(() => {
        for (const [rowKey, row] of Array.from(storage.kv.list({ prefix }))) {
          if (!runs.has(row?.value?.runId)) continue;
          if (row.payload) {
            for (let i = 0; i < MAX_CHUNKS; i++) storage.kv.delete(rowKey + ':output:' + i);
          }
          storage.kv.delete(rowKey); erased += 1;
        }
      });
      return { erased };
    }
  });
}

/** Remote adapter to the same project's RepairCoordinator Durable Object. */
export function createRemoteDurableObjectAgentIdempotencyStore({ coordinator } = {}) {
  if (typeof coordinator?.getAgentIdempotency !== 'function' ||
      typeof coordinator?.createAgentIdempotency !== 'function' ||
      typeof coordinator?.updateAgentIdempotency !== 'function') {
    throw new Error('AGENT_IDEMPOTENCY_COORDINATOR_INVALID');
  }
  return Object.freeze({
    async get(key) {
      return coordinator.getAgentIdempotency({ key });
    },
    async create(key, value) {
      return coordinator.createAgentIdempotency({ key, value });
    },
    async update(key, value) {
      return coordinator.updateAgentIdempotency({ key, value });
    }
  });
}
