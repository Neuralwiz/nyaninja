import { createHash, randomUUID } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

const clone = value => structuredClone(value);
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };
const sha256 = value => createHash('sha256').update(value).digest('hex');
const MAX_PERMIT_BYTES = 48 * 1024;
const MAX_PERMIT_LIFETIME_MS = 24 * 60 * 60 * 1000;

function validateStorage(storage) {
  if (typeof storage?.transactionSync !== 'function' ||
      typeof storage?.kv?.get !== 'function' ||
      typeof storage?.kv?.put !== 'function') fail('OWNER_PERMIT_DURABLE_STORAGE_INVALID');
}

function validateIdentity(value, code, max = 160) {
  if (typeof value !== 'string' || !value.trim() || value.length > max ||
      /[\u0000-\u001f\u007f]/.test(value)) fail(code);
  return value;
}

function normalizeAction(action) {
  if (!isRecord(action)) fail('OWNER_PERMIT_ACTION_INVALID');
  let encoded;
  try { encoded = canonicalJson(action); } catch { fail('OWNER_PERMIT_ACTION_INVALID'); }
  if (new TextEncoder().encode(encoded).byteLength > MAX_PERMIT_BYTES) fail('OWNER_PERMIT_ACTION_TOO_LARGE');
  return { action: JSON.parse(encoded), actionDigest: sha256(encoded) };
}

/**
 * Durable, single-use owner permits bound to one canonical action.
 * Authentication/ownership is deliberately enforced by the Worker before
 * calling approve(); this store enforces the immutable owner binding and CAS.
 */
export function createDurableObjectOwnerPermitStore({
  storage, prefix = 'nyaninja:owner-permits:', maxLifetimeMs = 30 * 60 * 1000
} = {}) {
  validateStorage(storage);
  if (typeof prefix !== 'string' || !prefix.trim() || prefix.length > 180) fail('OWNER_PERMIT_PREFIX_INVALID');
  if (!Number.isSafeInteger(maxLifetimeMs) || maxLifetimeMs < 1000 || maxLifetimeMs > MAX_PERMIT_LIFETIME_MS) {
    fail('OWNER_PERMIT_LIFETIME_INVALID');
  }
  const keyOf = permitId => {
    validateIdentity(permitId, 'OWNER_PERMIT_ID_INVALID', 80);
    if (!/^[A-Za-z0-9_-]{16,80}$/.test(permitId)) fail('OWNER_PERMIT_ID_INVALID');
    return prefix + permitId;
  };
  const validatePermit = row => {
    if (!isRecord(row) || row.schema !== 'nyaninja/owner-permit/v1' ||
        typeof row.permitId !== 'string' || typeof row.projectId !== 'string' ||
        typeof row.missionId !== 'string' || typeof row.ownerId !== 'string' ||
        !['pending', 'approved', 'consumed', 'denied', 'expired'].includes(row.status) ||
        !/^[a-f0-9]{64}$/.test(row.actionDigest || '') || !isRecord(row.action) ||
        !Number.isFinite(Date.parse(row.createdAt)) || !Number.isFinite(Date.parse(row.expiresAt))) {
      fail('OWNER_PERMIT_RECORD_CORRUPT');
    }
    return row;
  };

  return Object.freeze({
    async create(input = {}) {
      const projectId = validateIdentity(input.projectId, 'OWNER_PERMIT_PROJECT_INVALID', 32);
      if (!/^[a-f0-9]{32}$/.test(projectId)) fail('OWNER_PERMIT_PROJECT_INVALID');
      const missionId = validateIdentity(input.missionId, 'OWNER_PERMIT_MISSION_INVALID', 128);
      const ownerId = validateIdentity(input.ownerId, 'OWNER_PERMIT_OWNER_INVALID', 160);
      const { action, actionDigest } = normalizeAction(input.action);
      const now = Number.isFinite(input.now) ? input.now : Date.now();
      if (!Number.isFinite(now)) fail('OWNER_PERMIT_TIME_INVALID');
      const expiresAtMs = Math.min(
        Number.isFinite(input.expiresAt) ? input.expiresAt : now + maxLifetimeMs,
        now + maxLifetimeMs
      );
      if (expiresAtMs <= now) fail('OWNER_PERMIT_EXPIRY_INVALID');
      let permit = {
        schema: 'nyaninja/owner-permit/v1',
        permitId: input.permitId ?? randomUUID(),
        projectId, missionId, ownerId, action, actionDigest,
        status: 'pending',
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(expiresAtMs).toISOString(),
        approvedAt: null, approvedBy: null, consumedAt: null
      };
      const key = keyOf(permit.permitId);
      storage.transactionSync(() => {
        const prior = storage.kv.get(key);
        if (prior !== undefined) {
          const existing = validatePermit(prior.permit);
          if (!Number.isSafeInteger(prior.version) || prior.version < 1 ||
              existing.projectId !== projectId || existing.missionId !== missionId ||
              existing.ownerId !== ownerId || existing.actionDigest !== actionDigest ||
              canonicalJson(existing.action) !== canonicalJson(action)) fail('OWNER_PERMIT_ID_COLLISION');
          const expired = ['pending', 'approved', 'expired'].includes(existing.status) &&
            Date.parse(existing.expiresAt) <= now;
          if (!expired) {
            permit = existing;
            return;
          }
          // Re-open the same immutable action under its stable permit ID, but
          // erase the old approval so an expired approval can never execute.
          permit = {
            ...existing, status: 'pending', createdAt: new Date(now).toISOString(),
            expiresAt: new Date(expiresAtMs).toISOString(),
            approvedAt: null, approvedBy: null, consumedAt: null,
            previousExpiresAt: existing.expiresAt,
            renewalCount: (Number.isSafeInteger(existing.renewalCount) ? existing.renewalCount : 0) + 1
          };
          storage.kv.put(key, { version: prior.version + 1, permit });
          return;
        }
        storage.kv.put(key, { version: 1, permit });
      });
      return clone(permit);
    },

    async get({ permitId, projectId, ownerId, now = Date.now() } = {}) {
      const row = storage.kv.get(keyOf(permitId));
      if (row === undefined) return null;
      const permit = validatePermit(row.permit);
      if (permit.projectId !== projectId || permit.ownerId !== ownerId) return null;
      const result = clone(permit);
      if (['pending', 'approved'].includes(result.status) && Date.parse(result.expiresAt) <= now) result.status = 'expired';
      return result;
    },

    async approve({ permitId, projectId, missionId, ownerId, actionDigest, approvedBy, now = Date.now() } = {}) {
      validateIdentity(approvedBy, 'OWNER_PERMIT_APPROVER_INVALID', 160);
      if (!Number.isFinite(now)) fail('OWNER_PERMIT_TIME_INVALID');
      let result;
      storage.transactionSync(() => {
        const key = keyOf(permitId);
        const row = storage.kv.get(key);
        if (row === undefined) fail('OWNER_PERMIT_NOT_FOUND');
        const permit = validatePermit(row.permit);
        if (permit.projectId !== projectId || permit.missionId !== missionId || permit.ownerId !== ownerId) fail('OWNER_PERMIT_OWNER_MISMATCH');
        if (permit.actionDigest !== actionDigest) fail('OWNER_PERMIT_ACTION_MISMATCH');
        if (Date.parse(permit.expiresAt) <= now) fail('OWNER_PERMIT_EXPIRED');
        // HTTP retries and double-clicks from the same authenticated owner are
        // safe: return the original approval without advancing the durable version.
        // A different identity cannot silently take over an existing approval.
        if (permit.status === 'approved') {
          if (permit.approvedBy !== approvedBy) fail('OWNER_PERMIT_NOT_PENDING');
          result = permit;
          return;
        }
        if (permit.status !== 'pending') fail('OWNER_PERMIT_NOT_PENDING');
        const updated = {
          ...permit, status: 'approved', approvedAt: new Date(now).toISOString(),
          approvedBy
        };
        storage.kv.put(key, { version: row.version + 1, permit: updated });
        result = updated;
      });
      return clone(result);
    },

    /** The owner declines: a pending permit becomes denied and can never be approved or consumed. Idempotent for retries. */
    async deny({ permitId, projectId, missionId, ownerId, actionDigest, deniedBy, now = Date.now() } = {}) {
      validateIdentity(deniedBy, 'OWNER_PERMIT_APPROVER_INVALID', 160);
      if (!Number.isFinite(now)) fail('OWNER_PERMIT_TIME_INVALID');
      let result;
      storage.transactionSync(() => {
        const key = keyOf(permitId);
        const row = storage.kv.get(key);
        if (row === undefined) fail('OWNER_PERMIT_NOT_FOUND');
        const permit = validatePermit(row.permit);
        if (permit.projectId !== projectId || permit.missionId !== missionId || permit.ownerId !== ownerId) fail('OWNER_PERMIT_OWNER_MISMATCH');
        if (permit.actionDigest !== actionDigest) fail('OWNER_PERMIT_ACTION_MISMATCH');
        if (permit.status === 'denied') { result = permit; return; }
        if (permit.status !== 'pending') fail('OWNER_PERMIT_NOT_PENDING');
        const updated = { ...permit, status: 'denied', deniedAt: new Date(now).toISOString(), deniedBy };
        storage.kv.put(key, { version: row.version + 1, permit: updated });
        result = updated;
      });
      return clone(result);
    },

    async consume({ permitId, projectId, missionId, ownerId, action, actionDigest, now = Date.now() } = {}) {
      if (!Number.isFinite(now)) fail('OWNER_PERMIT_TIME_INVALID');
      const normalized = normalizeAction(action);
      if (normalized.actionDigest !== actionDigest) fail('OWNER_PERMIT_ACTION_MISMATCH');
      let result;
      storage.transactionSync(() => {
        const key = keyOf(permitId);
        const row = storage.kv.get(key);
        if (row === undefined) fail('OWNER_PERMIT_NOT_FOUND');
        const permit = validatePermit(row.permit);
        if (permit.projectId !== projectId || permit.missionId !== missionId || permit.ownerId !== ownerId) {
          fail('OWNER_PERMIT_OWNER_MISMATCH');
        }
        if (permit.actionDigest !== actionDigest || canonicalJson(permit.action) !== canonicalJson(normalized.action)) {
          fail('OWNER_PERMIT_ACTION_MISMATCH');
        }
        if (permit.status !== 'approved') fail('OWNER_PERMIT_NOT_APPROVED');
        if (Date.parse(permit.expiresAt) <= now) fail('OWNER_PERMIT_EXPIRED');
        const updated = { ...permit, status: 'consumed', consumedAt: new Date(now).toISOString() };
        storage.kv.put(key, { version: row.version + 1, permit: updated });
        result = updated;
      });
      return clone(result);
    },
    /** Owner erasure: every permit, in any state, that belongs to one Mission. */
    async eraseMission({ projectId, missionId } = {}) {
      let erased = 0;
      storage.transactionSync(() => {
        for (const [rowKey, row] of Array.from(storage.kv.list({ prefix }))) {
          if (row?.permit?.projectId !== projectId || row.permit.missionId !== missionId) continue;
          storage.kv.delete(rowKey); erased += 1;
        }
      });
      return { erased };
    }
  });
}
