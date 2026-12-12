import { createHash } from 'node:crypto';

const fail = code => { throw new Error(code); };
const clone = value => structuredClone(value);
const ID = /^[A-Za-z0-9_-]{1,160}$/;
const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'stopped']);

function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
}
const sha256 = value => createHash('sha256').update(value).digest('hex');

function validateStorage(storage) {
  if (typeof storage?.transactionSync !== 'function' ||
      typeof storage?.kv?.get !== 'function' ||
      typeof storage?.kv?.put !== 'function' ||
      typeof storage?.kv?.delete !== 'function') fail('MISSION_ATTEMPT_STORAGE_INVALID');
}
function validateId(value, code) {
  if (typeof value !== 'string' || !ID.test(value)) fail(code);
  return value;
}
function validateProof(proof, row, verifyTerminationProof) {
  if (!proof || typeof proof !== 'object' || Array.isArray(proof)) fail('MISSION_TERMINATION_PROOF_REQUIRED');
  if (proof.missionId !== row.missionId || proof.attemptId !== row.attemptId ||
      proof.generation !== row.generation || proof.ownerId !== row.ownerId ||
      !Number.isSafeInteger(proof.terminatedAt) || proof.terminatedAt < row.startedAt ||
      typeof proof.reason !== 'string' || !proof.reason.trim()) fail('MISSION_TERMINATION_PROOF_MISMATCH');
  let verified = false;
  try { verified = verifyTerminationProof(proof, clone(row)) === true; } catch {}
  if (!verified) fail('MISSION_TERMINATION_PROOF_INVALID');
  return sha256(canonical(proof));
}

/**
 * Atomic Mission attempt ownership for a Durable Object SQLite/KV storage instance.
 *
 * Lease expiry is deliberately NOT proof of process death. An active attempt can only
 * be superseded after a trusted termination proof has been verified and atomically
 * bound to the exact previous owner and fencing generation.
 */
export function createDurableObjectMissionAttemptStore({
  storage, prefix = 'nyaninja:mission-attempt:', now = () => Date.now(),
  verifyTerminationProof
} = {}) {
  validateStorage(storage);
  if (typeof prefix !== 'string' || !prefix.trim() || prefix.length > 180) fail('MISSION_ATTEMPT_PREFIX_INVALID');
  if (typeof now !== 'function' || typeof verifyTerminationProof !== 'function') fail('MISSION_ATTEMPT_VERIFIER_REQUIRED');
  const keyOf = missionId => prefix + sha256(validateId(missionId, 'MISSION_ID_INVALID'));
  const owns = (row, claim) => row?.status === 'active' &&
    row.attemptId === claim.attemptId && row.ownerId === claim.ownerId &&
    row.generation === claim.generation;

  return Object.freeze({
    async get({ missionId } = {}) {
      const row = storage.kv.get(keyOf(missionId));
      return row === undefined ? null : clone(row);
    },

    async acquire({ missionId, attemptId, ownerId, leaseMs = 30_000, expectedGeneration, terminationProof } = {}) {
      validateId(missionId, 'MISSION_ID_INVALID');
      validateId(attemptId, 'MISSION_ATTEMPT_ID_INVALID');
      validateId(ownerId, 'MISSION_OWNER_ID_INVALID');
      if (!Number.isSafeInteger(leaseMs) || leaseMs < 1_000 || leaseMs > 300_000) fail('MISSION_LEASE_DURATION_INVALID');
      const key = keyOf(missionId);
      const observed = storage.kv.get(key);
      let proofDigest = null;
      if (observed?.status === 'active') {
        if (!terminationProof) fail(observed.leaseExpiresAt <= now()
          ? 'MISSION_PREVIOUS_ATTEMPT_TERMINATION_UNPROVEN'
          : 'MISSION_ALREADY_OWNED');
        proofDigest = validateProof(terminationProof, observed, verifyTerminationProof);
      } else if (observed && !TERMINAL.has(observed.status)) {
        fail('MISSION_ATTEMPT_STATE_INVALID');
      }
      let result;
      storage.transactionSync(() => {
        const current = storage.kv.get(key);
        const generation = current?.generation ?? 0;
        if (generation !== (observed?.generation ?? 0) ||
            (current?.updatedAt ?? null) !== (observed?.updatedAt ?? null)) {
          result = { acquired: false, reason: 'MISSION_ATTEMPT_RACE', generation };
          return;
        }
        if (expectedGeneration !== undefined && expectedGeneration !== generation) {
          result = { acquired: false, reason: 'MISSION_ATTEMPT_GENERATION_CONFLICT', generation };
          return;
        }
        if (current?.status === 'active' && !proofDigest) {
          result = { acquired: false, reason: current.leaseExpiresAt <= now()
            ? 'MISSION_PREVIOUS_ATTEMPT_TERMINATION_UNPROVEN' : 'MISSION_ALREADY_OWNED', generation };
          return;
        }
        if (current?.status === 'active' && !terminationProof) {
          result = { acquired: false, reason: 'MISSION_TERMINATION_PROOF_REQUIRED', generation };
          return;
        }
        const at = now();
        const next = {
          schema: 'nyaninja/mission-attempt/v1', missionId, attemptId, ownerId,
          generation: generation + 1, status: 'active', startedAt: at,
          heartbeatAt: at, leaseExpiresAt: at + leaseMs, updatedAt: at,
          previousGeneration: generation || null,
          previousTerminationProofDigest: proofDigest
        };
        storage.kv.put(key, next);
        result = { acquired: true, claim: clone(next) };
      });
      return result;
    },

    async heartbeat({ missionId, attemptId, ownerId, generation, leaseMs = 30_000 } = {}) {
      const key = keyOf(missionId);
      if (!Number.isSafeInteger(leaseMs) || leaseMs < 1_000 || leaseMs > 300_000) fail('MISSION_LEASE_DURATION_INVALID');
      let result;
      storage.transactionSync(() => {
        const row = storage.kv.get(key);
        const claim = { attemptId, ownerId, generation };
        if (!owns(row, claim)) { result = { renewed: false, reason: 'MISSION_FENCE_REJECTED' }; return; }
        const at = now();
        const next = { ...row, heartbeatAt: at, leaseExpiresAt: at + leaseMs, updatedAt: at };
        storage.kv.put(key, next);
        result = { renewed: true, claim: clone(next) };
      });
      return result;
    },

    async assertFence({ missionId, attemptId, ownerId, generation } = {}) {
      const row = storage.kv.get(keyOf(missionId));
      if (!owns(row, { attemptId, ownerId, generation })) fail('MISSION_FENCE_REJECTED');
      return { valid: true, generation: row.generation, leaseExpiresAt: row.leaseExpiresAt };
    },

    async release({ missionId, attemptId, ownerId, generation, status = 'stopped', terminationProof } = {}) {
      if (!TERMINAL.has(status)) fail('MISSION_TERMINAL_STATUS_INVALID');
      const key = keyOf(missionId);
      const observed = storage.kv.get(key);
      if (!observed || !owns(observed, { attemptId, ownerId, generation })) {
        return { released: false, reason: 'MISSION_FENCE_REJECTED' };
      }
      const proofDigest = validateProof(terminationProof, observed, verifyTerminationProof);
      let result;
      storage.transactionSync(() => {
        const row = storage.kv.get(key);
        if (!owns(row, { attemptId, ownerId, generation }) || row.updatedAt !== observed.updatedAt) {
          result = { released: false, reason: 'MISSION_FENCE_REJECTED' };
          return;
        }
        const at = now();
        storage.kv.put(key, { ...row, status, endedAt: at, updatedAt: at, terminationProofDigest: proofDigest });
        result = { released: true, generation, status, terminationProofDigest: proofDigest };
      });
      return result;
    }
  });
}
