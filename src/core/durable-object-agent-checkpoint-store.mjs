import { createHash } from 'node:crypto';

const fail = code => { throw new Error(code); };
const clone = value => structuredClone(value);
const RUN_ID = /^[A-Za-z0-9_-]{1,160}$/;
const MAX_CHECKPOINT_BYTES = 192 * 1024;
const MAX_CHECKPOINT_DEPTH = 32;
const MAX_CHECKPOINT_NODES = 30_000;

function validateStorage(storage) {
  if (typeof storage?.transactionSync !== 'function' ||
      typeof storage?.kv?.get !== 'function' ||
      typeof storage?.kv?.put !== 'function') fail('AGENT_CHECKPOINT_STORAGE_INVALID');
}

function validateRunId(runId) {
  if (typeof runId !== 'string' || !RUN_ID.test(runId)) fail('AGENT_CHECKPOINT_RUN_ID_INVALID');
  return runId;
}

function encodeCheckpoint(checkpoint, runId) {
  if (!checkpoint || typeof checkpoint !== 'object' || Array.isArray(checkpoint) ||
      checkpoint.schema !== 'nyaninja/agent-checkpoint/v1' ||
      checkpoint.runId !== runId ||
      !Number.isSafeInteger(checkpoint.sequence) || checkpoint.sequence < 1 ||
      !Number.isSafeInteger(checkpoint.nextStep) || checkpoint.nextStep < 1 ||
      typeof checkpoint.goalDigest !== 'string' || !/^[a-f0-9]{64}$/.test(checkpoint.goalDigest) ||
      !Array.isArray(checkpoint.messages) || checkpoint.messages.length > 256) {
    fail('AGENT_CHECKPOINT_VALUE_INVALID');
  }

  // Bound both structural complexity and serialized bytes before persisting.
  // This prevents a small-but-deep object from exhausting the Worker stack.
  const pending = [{ value: checkpoint, depth: 1 }];
  let nodes = 0;
  while (pending.length) {
    const current = pending.pop();
    if (++nodes > MAX_CHECKPOINT_NODES || current.depth > MAX_CHECKPOINT_DEPTH) {
      fail('AGENT_CHECKPOINT_STRUCTURE_TOO_COMPLEX');
    }
    if (current.value && typeof current.value === 'object') {
      for (const value of Object.values(current.value)) {
        if (value && typeof value === 'object') pending.push({ value, depth: current.depth + 1 });
      }
    }
  }

  let encoded;
  try { encoded = JSON.stringify(checkpoint); } catch { fail('AGENT_CHECKPOINT_VALUE_INVALID'); }
  if (typeof encoded !== 'string') fail('AGENT_CHECKPOINT_VALUE_INVALID');
  if (new TextEncoder().encode(encoded).byteLength > MAX_CHECKPOINT_BYTES) fail('AGENT_CHECKPOINT_VALUE_TOO_LARGE');
  let normalized;
  try { normalized = JSON.parse(encoded); } catch { fail('AGENT_CHECKPOINT_VALUE_INVALID'); }
  return { checkpoint: normalized, encoded };
}

function checkpointDigest(encoded) {
  return createHash('sha256').update(encoded).digest('hex');
}

/** Versioned, integrity-checked compare-and-swap checkpoints in project SQLite. */
export function createDurableObjectAgentCheckpointStore({
  storage, prefix = 'nyaninja:agent-checkpoint:'
} = {}) {
  validateStorage(storage);
  if (typeof prefix !== 'string' || !prefix.trim() || prefix.length > 180) fail('AGENT_CHECKPOINT_PREFIX_INVALID');
  const keyOf = runId => prefix + createHash('sha256').update(validateRunId(runId)).digest('hex');
  return Object.freeze({
    async get({ runId } = {}) {
      const row = storage.kv.get(keyOf(runId));
      if (row === undefined) return null;
      if (!Number.isSafeInteger(row.version) || row.version < 1) fail('AGENT_CHECKPOINT_RECORD_CORRUPT');
      const validated = encodeCheckpoint(row.checkpoint, runId);
      // Older records predate integrity digests. Keep them recoverable, but
      // expose their weaker trust level instead of silently calling them verified.
      if (row.checkpointDigest === undefined) {
        return { version: row.version, checkpoint: validated.checkpoint, integrity: 'legacy_unverified' };
      }
      if (typeof row.checkpointDigest !== 'string' ||
          !/^[a-f0-9]{64}$/.test(row.checkpointDigest) ||
          checkpointDigest(validated.encoded) !== row.checkpointDigest) {
        fail('AGENT_CHECKPOINT_INTEGRITY_MISMATCH');
      }
      return { version: row.version, checkpoint: validated.checkpoint, integrity: 'verified' };
    },
    async save({ runId, expectedVersion = 0, checkpoint } = {}) {
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) fail('AGENT_CHECKPOINT_VERSION_INVALID');
      const validated = encodeCheckpoint(checkpoint, runId);
      const value = validated.checkpoint;
      const digest = checkpointDigest(validated.encoded);
      let result;
      storage.transactionSync(() => {
        const key = keyOf(runId);
        const prior = storage.kv.get(key);
        const version = prior?.version ?? 0;
        if (version !== expectedVersion) {
          result = { saved: false, reason: 'AGENT_CHECKPOINT_VERSION_CONFLICT', version };
          return;
        }
        const nextVersion = version + 1;
        storage.kv.put(key, { version: nextVersion, checkpoint: value, checkpointDigest: digest });
        result = { saved: true, version: nextVersion, checkpointDigest: digest };
      });
      return result;
    },
    async clear({ runId, expectedVersion } = {}) {
      let cleared = false;
      storage.transactionSync(() => {
        const key = keyOf(runId);
        const prior = storage.kv.get(key);
        if (!prior || (expectedVersion !== undefined && prior.version !== expectedVersion)) return;
        storage.kv.delete(key);
        cleared = true;
      });
      return { cleared };
    }
  });
}

/** Remote adapter to the same project's RepairCoordinator Durable Object. */
export function createRemoteDurableObjectAgentCheckpointStore({ coordinator } = {}) {
  if (typeof coordinator?.getAgentCheckpoint !== 'function' ||
      typeof coordinator?.saveAgentCheckpoint !== 'function' ||
      typeof coordinator?.clearAgentCheckpoint !== 'function') {
    fail('AGENT_CHECKPOINT_COORDINATOR_INVALID');
  }
  return Object.freeze({
    get(input) { return coordinator.getAgentCheckpoint(input); },
    save(input) { return coordinator.saveAgentCheckpoint(input); },
    clear(input) { return coordinator.clearAgentCheckpoint(input); }
  });
}
