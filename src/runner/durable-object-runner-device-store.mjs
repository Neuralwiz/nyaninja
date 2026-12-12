import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const clone = value => structuredClone(value);
const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const DEVICE_CAPABILITIES = new Set(['source-repair']);

function safeDevice(device) {
  return Object.freeze({
    deviceId: device.deviceId, runnerId: device.runnerId,
    deviceName: device.deviceName, platform: device.platform,
    capabilities: [...device.capabilities], status: device.status,
    createdAt: device.createdAt, lastSeenAt: device.lastSeenAt ?? null,
    credentialVersion: device.credentialVersion, rotatedAt: device.rotatedAt ?? null,
    revokedAt: device.revokedAt ?? null
  });
}

/**
 * Device identity and one-time pairing credentials for the existing project
 * Runner Bridge. This is not a second runner or job store: it shares the
 * project's Durable Object SQLite transaction boundary.
 */
export function createDurableObjectRunnerDeviceStore({
  storage, prefix = 'nyaninja:runner-devices:', now = () => new Date()
} = {}) {
  if (typeof prefix !== 'string' || !prefix.trim() || prefix.length > 120 ||
      typeof storage?.transactionSync !== 'function' ||
      typeof storage?.kv?.get !== 'function' || typeof storage?.kv?.put !== 'function' ||
      typeof storage?.kv?.delete !== 'function' || typeof storage?.kv?.list !== 'function') {
    fail('RUNNER_DEVICE_STORAGE_INVALID');
  }
  const key = value => prefix + value;
  const time = () => now().toISOString();

  return Object.freeze({
    async createPairing({ projectId, ttlMs = 10 * 60_000 } = {}) {
      if (typeof projectId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(projectId)) fail('RUNNER_DEVICE_PROJECT_INVALID');
      if (!Number.isSafeInteger(ttlMs) || ttlMs < 60_000 || ttlMs > 15 * 60_000) fail('RUNNER_PAIRING_TTL_INVALID');
      const pairingCode = randomBytes(32).toString('base64url');
      const pairingId = randomUUID();
      const createdAt = time();
      const expiresAt = new Date(Date.parse(createdAt) + ttlMs).toISOString();
      const codeDigest = sha256(pairingCode);
      const record = {
        pairingId, projectId, codeDigest, status: 'pending',
        createdAt, expiresAt, consumedAt: null, deviceId: null, runnerId: null
      };
      storage.transactionSync(() => {
        storage.kv.put(key('pairing:' + codeDigest), record);
      });
      return Object.freeze({ pairingId, pairingCode, createdAt, expiresAt });
    },

    async completePairing({ projectId, pairingCode, deviceName, platform = 'linux', capabilities = ['source-repair'] } = {}) {
      if (typeof projectId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(projectId)) fail('RUNNER_DEVICE_PROJECT_INVALID');
      if (typeof pairingCode !== 'string' || !/^[A-Za-z0-9_-]{40,64}$/.test(pairingCode)) fail('RUNNER_PAIRING_CODE_INVALID');
      if (typeof deviceName !== 'string' || !deviceName.trim() || deviceName.trim().length > 80 ||
          /[\u0000-\u001f\u007f]/.test(deviceName)) fail('RUNNER_DEVICE_NAME_INVALID');
      if (platform !== 'linux') fail('RUNNER_DEVICE_PLATFORM_UNSUPPORTED');
      if (!Array.isArray(capabilities) || !capabilities.length || capabilities.length > DEVICE_CAPABILITIES.size ||
          capabilities.some(item => !DEVICE_CAPABILITIES.has(item)) ||
          new Set(capabilities).size !== capabilities.length) fail('RUNNER_DEVICE_CAPABILITIES_INVALID');

      const codeDigest = sha256(pairingCode);
      const createdAt = time();
      const deviceId = randomUUID();
      const runnerId = 'local-' + randomBytes(12).toString('hex');
      const credential = randomBytes(32).toString('base64url');
      const device = {
        deviceId, runnerId, projectId, deviceName: deviceName.trim(), platform,
        capabilities: [...capabilities].sort(), status: 'active',
        credentialDigest: sha256(credential), credentialVersion: 1,
        createdAt, lastSeenAt: null, rotatedAt: null, revokedAt: null
      };
      storage.transactionSync(() => {
        const pairingStorageKey = key('pairing:' + codeDigest);
        const pairing = storage.kv.get(pairingStorageKey);
        if (!pairing || pairing.projectId !== projectId) fail('RUNNER_PAIRING_CODE_INVALID');
        if (pairing.status !== 'pending' || pairing.consumedAt) fail('RUNNER_PAIRING_CODE_USED');
        if (Date.parse(pairing.expiresAt) <= Date.parse(createdAt)) fail('RUNNER_PAIRING_CODE_EXPIRED');
        const deviceStorageKey = key('device:' + runnerId);
        if (storage.kv.get(deviceStorageKey) !== undefined) fail('RUNNER_DEVICE_ID_COLLISION');
        storage.kv.put(deviceStorageKey, clone(device));
        storage.kv.put(pairingStorageKey, {
          ...pairing, status: 'consumed', consumedAt: createdAt, deviceId, runnerId
        });
      });
      return Object.freeze({ device: safeDevice(device), credential });
    },

    async authenticate({ runnerId, credential } = {}) {
      if (typeof runnerId !== 'string' || typeof credential !== 'string' ||
          !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(runnerId)) return null;
      const actual = Buffer.from(sha256(credential), 'hex');
      let authenticated = null;
      storage.transactionSync(() => {
        const storageKey = key('device:' + runnerId);
        const device = storage.kv.get(storageKey);
        if (!device || device.status !== 'active' || typeof device.credentialDigest !== 'string') return;
        const expected = Buffer.from(device.credentialDigest, 'hex');
        if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return;
        const updated = { ...device, lastSeenAt: time() };
        storage.kv.put(storageKey, updated);
        authenticated = safeDevice(updated);
      });
      return authenticated;
    },

    async rotateCredential({ runnerId } = {}) {
      if (typeof runnerId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(runnerId)) fail('RUNNER_DEVICE_ID_INVALID');
      const credential = randomBytes(32).toString('base64url');
      let updated;
      storage.transactionSync(() => {
        const storageKey = key('device:' + runnerId);
        const current = storage.kv.get(storageKey);
        if (!current) fail('RUNNER_DEVICE_NOT_FOUND');
        if (current.status !== 'active') fail('RUNNER_DEVICE_REVOKED');
        updated = {
          ...current, credentialDigest: sha256(credential),
          credentialVersion: current.credentialVersion + 1,
          rotatedAt: time()
        };
        storage.kv.put(storageKey, updated);
      });
      return Object.freeze({ device: safeDevice(updated), credential });
    },

    async revoke({ runnerId } = {}) {
      if (typeof runnerId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(runnerId)) fail('RUNNER_DEVICE_ID_INVALID');
      let updated;
      storage.transactionSync(() => {
        const storageKey = key('device:' + runnerId);
        const current = storage.kv.get(storageKey);
        if (!current) fail('RUNNER_DEVICE_NOT_FOUND');
        if (current.status === 'revoked') { updated = current; return; }
        updated = {
          ...current, status: 'revoked', credentialDigest: null,
          credentialVersion: current.credentialVersion + 1, revokedAt: time()
        };
        storage.kv.put(storageKey, updated);
      });
      return safeDevice(updated);
    },

    async list() {
      const entries = storage.kv.list({ prefix: key('device:') });
      return Array.from(entries, ([, device]) => safeDevice(device))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.runnerId.localeCompare(b.runnerId));
    }
  });
}
