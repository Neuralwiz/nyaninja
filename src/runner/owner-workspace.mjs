import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';

export const OWNER_WORKSPACE_COOKIE = 'nyaninja_workspace';
export const OWNER_WORKSPACE_DIRECTORY = 'owner-workspace-directory-v1';
export const OWNER_WORKSPACE_PREFIX = 'owner-workspace-v1:';

const WORKSPACE_ID = /^[a-f0-9]{32}$/;
const SESSION_ID = /^[a-f0-9]{16}$/;
const SECRET = /^[a-f0-9]{64}$/;
const PROJECT_ID = /^[a-f0-9]{32}$/;
const PROJECT_KEY = /^[a-f0-9]{64}$/;
const MISSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const PAIRING_CODE = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/;
const HASH = /^[a-f0-9]{64}$/;
const WORKSPACE_KEY = 'nyaninja:owner-workspace:v1';
const DIRECTORY_KEY = 'nyaninja:owner-workspace-directory:v1';
const MAX_PROJECTS = 64;
const MAX_SESSIONS = 16;
const PAIRING_TTL_MS = 10 * 60 * 1000;
const PAIRING_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const encoder = new TextEncoder();

function fail(code) { throw new Error(code); }

function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

function equalHex(left, right) {
  if (!HASH.test(left) || !HASH.test(right)) return false;
  const a = Buffer.from(left, 'hex');
  const b = Buffer.from(right, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

function vaultKey(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(value)) return null;
  const key = Buffer.from(value, 'base64');
  return key.length === 32 ? key : null;
}

function requireStorage(storage) {
  if (typeof storage?.transactionSync !== 'function' ||
      typeof storage?.kv?.get !== 'function' || typeof storage?.kv?.put !== 'function') {
    fail('OWNER_WORKSPACE_STORAGE_INVALID');
  }
}

function hex(bytes) {
  return [...bytes].map(value => value.toString(16).padStart(2, '0')).join('');
}

export function ownerWorkspaceCoordinatorName(workspaceId) {
  if (!WORKSPACE_ID.test(workspaceId ?? '')) fail('OWNER_WORKSPACE_ID_INVALID');
  return OWNER_WORKSPACE_PREFIX + workspaceId;
}

export function ownerWorkspaceCookieHeader(workspaceId, sessionId, sessionSecret) {
  if (!WORKSPACE_ID.test(workspaceId ?? '') || !SESSION_ID.test(sessionId ?? '') || !SECRET.test(sessionSecret ?? '')) {
    fail('OWNER_WORKSPACE_SESSION_INVALID');
  }
  return OWNER_WORKSPACE_COOKIE + '=' + workspaceId + '.' + sessionId + '.' + sessionSecret +
    '; Path=/; Max-Age=31536000; Secure; HttpOnly; SameSite=Strict';
}

export function ownerWorkspaceSessionFromRequest(request) {
  const cookieHeader = request?.headers?.get?.('cookie');
  if (cookieHeader == null) return null;
  if (typeof cookieHeader !== 'string' || cookieHeader.length > 8192) return null;
  let found = null;
  for (const part of cookieHeader.split(';')) {
    const index = part.indexOf('=');
    if (index < 0 || part.slice(0, index).trim() !== OWNER_WORKSPACE_COOKIE) continue;
    if (found !== null) return null;
    const value = part.slice(index + 1).trim();
    const match = /^([a-f0-9]{32})\.([a-f0-9]{16})\.([a-f0-9]{64})$/.exec(value);
    if (!match) return null;
    found = { workspaceId: match[1], sessionId: match[2], sessionSecret: match[3] };
  }
  return found;
}

function pairingCode() {
  const bytes = randomBytes(8);
  return [...bytes].map(value => PAIRING_ALPHABET[value % PAIRING_ALPHABET.length]).join('');
}

function cleanTitle(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
}

function encryptProjectKey(secret, workspaceId, projectId, projectKey) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', secret, iv);
  cipher.setAAD(encoder.encode('nyaninja/owner-workspace-project/v1|' + workspaceId + '|' + projectId));
  const ciphertext = Buffer.concat([cipher.update(projectKey, 'utf8'), cipher.final()]);
  return {
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64')
  };
}

function decryptProjectKey(secret, workspaceId, projectId, record) {
  const decipher = createDecipheriv('aes-256-gcm', secret, Buffer.from(record.iv, 'base64'));
  decipher.setAAD(encoder.encode('nyaninja/owner-workspace-project/v1|' + workspaceId + '|' + projectId));
  decipher.setAuthTag(Buffer.from(record.tag, 'base64'));
  const projectKey = Buffer.concat([
    decipher.update(Buffer.from(record.ciphertext, 'base64')), decipher.final()
  ]).toString('utf8');
  if (!PROJECT_KEY.test(projectKey)) fail('OWNER_WORKSPACE_PROJECT_KEY_INVALID');
  return projectKey;
}

function publicProject(project) {
  return {
    projectId: project.projectId,
    title: project.title,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt
  };
}

function snapshotOf(record, { includeKeys = false, secret = null } = {}) {
  const projects = record.projects.map(project => {
    const item = publicProject(project);
    if (includeKeys) item.projectKey = decryptProjectKey(secret, record.workspaceId, project.projectId, project.keyCipher);
    return item;
  });
  return {
    workspaceId: record.workspaceId,
    revision: record.revision,
    paired: record.sessions.length > 1 || record.pairCount > 0,
    projects,
    settings: { ...record.settings },
    active: { ...record.active },
    updatedAt: record.updatedAt
  };
}

function emptyDirectory() {
  return { schema: 'nyaninja/owner-workspace-directory/v1', pairing: {}, recovery: {} };
}

export function createOwnerWorkspaceDirectoryStore({ storage, now = () => Date.now() } = {}) {
  requireStorage(storage);
  const read = () => {
    const record = storage.kv.get(DIRECTORY_KEY);
    if (!record) return emptyDirectory();
    if (record.schema !== 'nyaninja/owner-workspace-directory/v1' ||
        !record.pairing || typeof record.pairing !== 'object' ||
        !record.recovery || typeof record.recovery !== 'object') {
      fail('OWNER_WORKSPACE_DIRECTORY_INVALID');
    }
    return record;
  };
  const prune = (record, at) => {
    const pairing = {};
    for (const [hash, item] of Object.entries(record.pairing)) {
      if (HASH.test(hash) && WORKSPACE_ID.test(item?.workspaceId ?? '') &&
          Number.isSafeInteger(item?.expiresAt) && item.expiresAt > at) {
        pairing[hash] = { workspaceId: item.workspaceId, expiresAt: item.expiresAt };
      }
    }
    const recovery = {};
    for (const [hash, workspaceId] of Object.entries(record.recovery)) {
      if (HASH.test(hash) && WORKSPACE_ID.test(workspaceId ?? '')) recovery[hash] = workspaceId;
    }
    return { schema: record.schema, pairing, recovery };
  };
  return Object.freeze({
    rememberRecovery({ recoverySha256, workspaceId } = {}) {
      if (!HASH.test(recoverySha256 ?? '') || !WORKSPACE_ID.test(workspaceId ?? '')) fail('OWNER_WORKSPACE_RECOVERY_INVALID');
      storage.transactionSync(() => {
        const record = prune(read(), now());
        record.recovery[recoverySha256] = workspaceId;
        storage.kv.put(DIRECTORY_KEY, record);
      });
    },
    lookupRecovery({ recoveryKey } = {}) {
      if (!SECRET.test(recoveryKey ?? '')) return null;
      const hash = sha256Hex('nyaninja:owner-workspace-recovery:v1:' + recoveryKey);
      const record = prune(read(), now());
      return record.recovery[hash] ?? null;
    },
    rememberPairing({ code, workspaceId, expiresAt } = {}) {
      if (!PAIRING_CODE.test(code ?? '') || !WORKSPACE_ID.test(workspaceId ?? '') ||
          !Number.isSafeInteger(expiresAt) || expiresAt <= now()) {
        fail('OWNER_WORKSPACE_PAIRING_INVALID');
      }
      const hash = sha256Hex('nyaninja:owner-workspace-pairing:v1:' + code);
      storage.transactionSync(() => {
        const record = prune(read(), now());
        for (const [existing, item] of Object.entries(record.pairing)) {
          if (item.workspaceId === workspaceId) delete record.pairing[existing];
        }
        record.pairing[hash] = { workspaceId, expiresAt };
        storage.kv.put(DIRECTORY_KEY, record);
      });
    },
    consumePairing({ code } = {}) {
      if (!PAIRING_CODE.test(code ?? '')) return null;
      const hash = sha256Hex('nyaninja:owner-workspace-pairing:v1:' + code);
      let workspaceId = null;
      storage.transactionSync(() => {
        const record = prune(read(), now());
        const item = record.pairing[hash];
        if (item && item.expiresAt > now()) workspaceId = item.workspaceId;
        delete record.pairing[hash];
        storage.kv.put(DIRECTORY_KEY, record);
      });
      return workspaceId;
    }
  });
}

export function createOwnerWorkspaceStore({ storage, encryptionKey, now = () => Date.now() } = {}) {
  requireStorage(storage);
  const secret = vaultKey(encryptionKey);
  const requireSecret = () => {
    if (!secret) fail('OWNER_WORKSPACE_VAULT_UNAVAILABLE');
    return secret;
  };
  const read = () => storage.kv.get(WORKSPACE_KEY) ?? null;
  const write = record => storage.kv.put(WORKSPACE_KEY, record);

  const authorizeRecord = (record, session) => {
    if (!record || record.schema !== 'nyaninja/owner-workspace/v1' || record.mergedInto) return null;
    if (!session || record.workspaceId !== session.workspaceId) return null;
    const digest = sha256Hex('nyaninja:owner-workspace-session:v1:' + session.sessionSecret);
    const found = record.sessions.find(item => item.sessionId === session.sessionId);
    if (!found || !equalHex(found.secretSha256, digest)) return null;
    return record;
  };

  return Object.freeze({
    available: Boolean(secret),

    create({ workspaceId } = {}) {
      requireSecret();
      if (!WORKSPACE_ID.test(workspaceId ?? '')) fail('OWNER_WORKSPACE_ID_INVALID');
      const sessionId = hex(randomBytes(8));
      const sessionSecret = hex(randomBytes(32));
      const recoveryKey = hex(randomBytes(32));
      const createdAt = new Date(now()).toISOString();
      const record = {
        schema: 'nyaninja/owner-workspace/v1',
        workspaceId,
        revision: 1,
        recoverySha256: sha256Hex('nyaninja:owner-workspace-recovery:v1:' + recoveryKey),
        sessions: [{
          sessionId,
          secretSha256: sha256Hex('nyaninja:owner-workspace-session:v1:' + sessionSecret),
          createdAt,
          lastSeenAt: createdAt
        }],
        projects: [],
        settings: { railOpen: false, updatedAt: createdAt },
        active: { projectId: null, missionId: null, updatedAt: createdAt },
        pairing: null,
        pairCount: 0,
        mergedInto: null,
        createdAt,
        updatedAt: createdAt
      };
      storage.transactionSync(() => {
        if (read()) fail('OWNER_WORKSPACE_ALREADY_EXISTS');
        write(record);
      });
      return { workspaceId, sessionId, sessionSecret, recoveryKey, recoverySha256: record.recoverySha256, snapshot: snapshotOf(record) };
    },

    authorize(session) {
      const record = authorizeRecord(read(), session);
      if (!record) return { authorized: false, reason: 'OWNER_WORKSPACE_SESSION_DENIED' };
      return { authorized: true, workspaceId: record.workspaceId, revision: record.revision };
    },

    read(session, { includeKeys = false } = {}) {
      const record = authorizeRecord(read(), session);
      if (!record) fail('OWNER_WORKSPACE_SESSION_DENIED');
      if (includeKeys) requireSecret();
      return snapshotOf(record, { includeKeys, secret });
    },

    projectKey(session, projectId) {
      if (!PROJECT_ID.test(projectId ?? '')) return null;
      const record = authorizeRecord(read(), session);
      if (!record) return null;
      const project = record.projects.find(item => item.projectId === projectId);
      if (!project) return null;
      return decryptProjectKey(requireSecret(), record.workspaceId, projectId, project.keyCipher);
    },

    claim(session, projects) {
      requireSecret();
      if (!Array.isArray(projects) || projects.length > MAX_PROJECTS) fail('OWNER_WORKSPACE_CLAIM_INVALID');
      const claimed = [];
      storage.transactionSync(() => {
        const record = authorizeRecord(read(), session);
        if (!record) fail('OWNER_WORKSPACE_SESSION_DENIED');
        const at = new Date(now()).toISOString();
        for (const item of projects) {
          if (!PROJECT_ID.test(item?.projectId ?? '') || !PROJECT_KEY.test(item?.projectKey ?? '')) {
            fail('OWNER_WORKSPACE_CLAIM_INVALID');
          }
          const title = cleanTitle(item.title);
          const createdAt = typeof item.createdAt === 'number' && Number.isSafeInteger(item.createdAt) && item.createdAt > 0
            ? new Date(item.createdAt).toISOString() : at;
          const existing = record.projects.find(project => project.projectId === item.projectId);
          if (existing) {
            const currentKey = decryptProjectKey(secret, record.workspaceId, item.projectId, existing.keyCipher);
            if (currentKey !== item.projectKey) fail('OWNER_WORKSPACE_PROJECT_KEY_CONFLICT');
            if (title && (!existing.title || (item.updatedAt && item.updatedAt >= Date.parse(existing.updatedAt || 0)))) {
              existing.title = title;
              existing.updatedAt = at;
            }
            claimed.push(existing.projectId);
            continue;
          }
          if (record.projects.length >= MAX_PROJECTS) fail('OWNER_WORKSPACE_PROJECT_LIMIT');
          record.projects.push({
            projectId: item.projectId,
            title,
            createdAt,
            updatedAt: at,
            keyCipher: encryptProjectKey(secret, record.workspaceId, item.projectId, item.projectKey)
          });
          claimed.push(item.projectId);
        }
        record.revision += 1;
        record.updatedAt = at;
        write(record);
      });
      return { claimed, snapshot: this.read(session, { includeKeys: true }) };
    },

    updateSettings(session, { railOpen, expectedRevision } = {}) {
      if (typeof railOpen !== 'boolean') fail('OWNER_WORKSPACE_SETTINGS_INVALID');
      storage.transactionSync(() => {
        const record = authorizeRecord(read(), session);
        if (!record) fail('OWNER_WORKSPACE_SESSION_DENIED');
        if (expectedRevision != null && expectedRevision !== record.revision) fail('OWNER_WORKSPACE_REVISION_CONFLICT');
        const at = new Date(now()).toISOString();
        record.settings = { railOpen, updatedAt: at };
        record.revision += 1;
        record.updatedAt = at;
        write(record);
      });
      return this.read(session, { includeKeys: true });
    },

    setActive(session, { projectId = null, missionId = null, expectedRevision } = {}) {
      if (projectId != null && !PROJECT_ID.test(projectId)) fail('OWNER_WORKSPACE_ACTIVE_INVALID');
      if (missionId != null && !MISSION_ID.test(missionId)) fail('OWNER_WORKSPACE_ACTIVE_INVALID');
      storage.transactionSync(() => {
        const record = authorizeRecord(read(), session);
        if (!record) fail('OWNER_WORKSPACE_SESSION_DENIED');
        if (expectedRevision != null && expectedRevision !== record.revision) fail('OWNER_WORKSPACE_REVISION_CONFLICT');
        if (projectId && !record.projects.some(project => project.projectId === projectId)) {
          fail('OWNER_WORKSPACE_PROJECT_UNKNOWN');
        }
        const at = new Date(now()).toISOString();
        record.active = { projectId, missionId, updatedAt: at };
        record.revision += 1;
        record.updatedAt = at;
        write(record);
      });
      return this.read(session, { includeKeys: true });
    },

    startPairing(session) {
      const code = pairingCode();
      const expiresAt = now() + PAIRING_TTL_MS;
      storage.transactionSync(() => {
        const record = authorizeRecord(read(), session);
        if (!record) fail('OWNER_WORKSPACE_SESSION_DENIED');
        record.pairing = {
          codeSha256: sha256Hex('nyaninja:owner-workspace-pairing:v1:' + code),
          expiresAt
        };
        write(record);
      });
      return { code, expiresAt, workspaceId: session.workspaceId };
    },

    exportForMerge(session) {
      const record = authorizeRecord(read(), session);
      if (!record) fail('OWNER_WORKSPACE_SESSION_DENIED');
      requireSecret();
      return {
        workspaceId: record.workspaceId,
        projects: record.projects.map(project => ({
          projectId: project.projectId,
          title: project.title,
          createdAt: project.createdAt,
          updatedAt: project.updatedAt,
          projectKey: decryptProjectKey(secret, record.workspaceId, project.projectId, project.keyCipher)
        })),
        settings: { ...record.settings },
        active: { ...record.active }
      };
    },

    absorb(session, incoming) {
      requireSecret();
      if (!incoming || !Array.isArray(incoming.projects)) fail('OWNER_WORKSPACE_MERGE_INVALID');
      storage.transactionSync(() => {
        const record = authorizeRecord(read(), session);
        if (!record) fail('OWNER_WORKSPACE_SESSION_DENIED');
        const at = new Date(now()).toISOString();
        for (const item of incoming.projects) {
          if (!PROJECT_ID.test(item?.projectId ?? '') || !PROJECT_KEY.test(item?.projectKey ?? '')) {
            fail('OWNER_WORKSPACE_MERGE_INVALID');
          }
          const existing = record.projects.find(project => project.projectId === item.projectId);
          if (existing) {
            const currentKey = decryptProjectKey(secret, record.workspaceId, item.projectId, existing.keyCipher);
            if (currentKey !== item.projectKey) fail('OWNER_WORKSPACE_PROJECT_KEY_CONFLICT');
            if (item.title && !existing.title) existing.title = cleanTitle(item.title);
            continue;
          }
          if (record.projects.length >= MAX_PROJECTS) fail('OWNER_WORKSPACE_PROJECT_LIMIT');
          record.projects.push({
            projectId: item.projectId,
            title: cleanTitle(item.title),
            createdAt: typeof item.createdAt === 'string' ? item.createdAt : at,
            updatedAt: at,
            keyCipher: encryptProjectKey(secret, record.workspaceId, item.projectId, item.projectKey)
          });
        }
        if (!record.active.projectId && incoming.active?.projectId &&
            record.projects.some(project => project.projectId === incoming.active.projectId)) {
          record.active = {
            projectId: incoming.active.projectId,
            missionId: MISSION_ID.test(incoming.active.missionId ?? '') ? incoming.active.missionId : null,
            updatedAt: at
          };
        }
        record.pairCount += 1;
        record.revision += 1;
        record.updatedAt = at;
        write(record);
      });
      return this.read(session, { includeKeys: true });
    },

    issueSession(workspaceId) {
      if (!WORKSPACE_ID.test(workspaceId ?? '')) fail('OWNER_WORKSPACE_ID_INVALID');
      const sessionId = hex(randomBytes(8));
      const sessionSecret = hex(randomBytes(32));
      storage.transactionSync(() => {
        const record = read();
        if (!record || record.workspaceId !== workspaceId || record.mergedInto) fail('OWNER_WORKSPACE_SESSION_DENIED');
        const at = new Date(now()).toISOString();
        record.sessions.push({
          sessionId,
          secretSha256: sha256Hex('nyaninja:owner-workspace-session:v1:' + sessionSecret),
          createdAt: at,
          lastSeenAt: at
        });
        if (record.sessions.length > MAX_SESSIONS) record.sessions = record.sessions.slice(-MAX_SESSIONS);
        record.pairCount += 1;
        record.revision += 1;
        record.updatedAt = at;
        write(record);
      });
      return { workspaceId, sessionId, sessionSecret };
    },

    markMerged(session, survivingWorkspaceId) {
      if (!WORKSPACE_ID.test(survivingWorkspaceId ?? '')) fail('OWNER_WORKSPACE_ID_INVALID');
      storage.transactionSync(() => {
        const record = authorizeRecord(read(), session);
        if (!record) fail('OWNER_WORKSPACE_SESSION_DENIED');
        if (record.workspaceId === survivingWorkspaceId) fail('OWNER_WORKSPACE_MERGE_INVALID');
        record.mergedInto = survivingWorkspaceId;
        record.sessions = [];
        record.updatedAt = new Date(now()).toISOString();
        write(record);
      });
    },

    rotateRecovery(session) {
      requireSecret();
      const recoveryKey = hex(randomBytes(32));
      let previous = null;
      storage.transactionSync(() => {
        const record = authorizeRecord(read(), session);
        if (!record) fail('OWNER_WORKSPACE_SESSION_DENIED');
        previous = record.recoverySha256;
        record.recoverySha256 = sha256Hex('nyaninja:owner-workspace-recovery:v1:' + recoveryKey);
        record.updatedAt = new Date(now()).toISOString();
        write(record);
      });
      return { recoveryKey, recoverySha256: sha256Hex('nyaninja:owner-workspace-recovery:v1:' + recoveryKey), previousRecoverySha256: previous };
    }
  });
}
